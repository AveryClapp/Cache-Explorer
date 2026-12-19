import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Editor, { DiffEditor, loader } from '@monaco-editor/react'
import type { Monaco } from '@monaco-editor/react'
import type { editor } from 'monaco-editor'
import * as monaco from 'monaco-editor/editor/editor.api.js'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import 'monaco-editor/features/register.all.js'
import 'monaco-editor/languages/definitions/cpp/register.js'
import 'monaco-editor/languages/definitions/rust/register.js'
import { Icon } from './Icon'
import { FileManager } from './FileManager'
import type { ProjectFile } from './FileManager'
import type { Language, Stage } from '../types'
import { LANGUAGE_LABELS, STAGE_TEXT } from '../constants'

self.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
}
loader.config({ monaco })

// Resolve Monaco's palette from the same theme as the surrounding panels.
function setWorkbenchTheme(dark: boolean) {
  const css = getComputedStyle(document.documentElement)
  const ink = (token: string) => css.getPropertyValue('--' + token).trim()
  monaco.editor.defineTheme('hardware', {
    base: dark ? 'vs-dark' : 'vs', inherit: true,
    rules: [
      ['comment', 'text-muted'], ['keyword', 'silicon'], ['keyword.directive', 'silicon'],
      ['string', 'signal-good'], ['number', 'signal-warning'], ['type', 'signal-info'],
      ['identifier', 'text-primary'], ['delimiter', 'text-secondary'],
    ].map(([token, name]) => ({ token, foreground: ink(name).slice(1) })),
    colors: {
      'editor.background': ink('void'), 'editor.foreground': ink('text-primary'),
      'editorLineNumber.foreground': ink('text-muted'), 'editorLineNumber.activeForeground': ink('accent'),
      'editor.lineHighlightBackground': ink('surface'), 'editor.lineHighlightBorder': ink('surface'),
      'editorCursor.foreground': ink('accent'), 'editor.selectionBackground': ink('accent') + '40',
      'editorIndentGuide.background1': ink('border'), 'editorIndentGuide.activeBackground1': ink('border-strong'),
    },
  })
  monaco.editor.setTheme('hardware')
}

// The workspace owns A's model and undo history. The split owns B's model.
function SplitEditor({ code, path, language, options, bind, onChange, split }: {
  code: string; path: string; language: string; options: editor.IStandaloneEditorConstructionOptions
  bind: EditorPanelProps['onEditorMount']; onChange: (code: string) => void; split: SplitProps
}) {
  const [initial] = useState({ a: code, b: split.code })
  const instance = useRef<editor.IStandaloneDiffEditor | null>(null)
  useLayoutEffect(() => () => {
    const diff = instance.current
    const models = diff?.getModel()
    diff?.setModel(null)
    models?.modified.dispose()
    instance.current = null
  }, [])
  const handlers = useRef({ onChange, split })
  useLayoutEffect(() => { handlers.current = { onChange, split } })
  return (
    <DiffEditor language={language} theme="hardware"
      original={initial.a} originalModelPath={path} keepCurrentOriginalModel keepCurrentModifiedModel modified={initial.b}
      options={{ ...options, originalEditable: !options.readOnly, renderSideBySide: true,
        diffWordWrap: 'on', fontSize: 13, lineHeight: 21, folding: false,
        renderOverviewRuler: false, renderGutterMenu: false, glyphMargin: false,
        scrollbar: { verticalScrollbarSize: 8 },
        renderSideBySideInlineBreakpoint: 0, enableSplitViewResizing: false,
        originalAriaLabel: 'Source A', modifiedAriaLabel: 'Source B' }}
      onMount={(diff, api) => {
        instance.current = diff
        const left = diff.getOriginalEditor()
        const right = diff.getModifiedEditor()
        bind(left, api)
        split.mount(right, api)
        left.onDidFocusEditorText(() => handlers.current.split.select('A'))
        right.onDidFocusEditorText(() => handlers.current.split.select('B'))
        left.onDidChangeModelContent(() => handlers.current.onChange(left.getValue()))
        right.onDidChangeModelContent(() => handlers.current.split.update(right.getValue()))
      }} />
  )
}

interface SplitProps {
  code: string
  showB: boolean
  select: (side: 'A' | 'B') => void
  controls: React.ReactNode
  update: (code: string) => void
  mount: EditorPanelProps['onEditorMount']
}

interface EditorPanelProps {
  split?: SplitProps
  onSplit?: () => void
  // Editor state
  code: string
  language: Language
  theme: 'dark' | 'light'
  isReadOnly: boolean
  isEmbedMode: boolean

  // Diff mode
  diffMode: boolean
  baselineCode: string | null

  // File management
  files: ProjectFile[]
  activeFileId: string
  onFileSelect: (id: string) => void
  onFileCreate: (name: string, language: Language) => void
  onFileDelete: (id: string) => void
  onFileRename: (id: string, name: string) => void
  onSetMainFile: (id: string) => void

  // Editor callbacks
  onCodeChange: (code: string) => void
  onEditorMount: (editor: editor.IStandaloneCodeEditor, monaco: Monaco) => void

  // Status bar
  gutterLabel?: string
  outdated: boolean
  isLoading: boolean
  stage: Stage
  progress: { eventsProcessed: number; eventsTotal: number } | null
  /** Right side of the status bar: backend health and compiler. */
  environment?: React.ReactNode
  vimMode: boolean
  vimStatusRef: React.RefObject<HTMLDivElement | null>

  // Examples drawer
  examplesOpen?: boolean
  onToggleExamples?: () => void

  // Mobile
  isMobile: boolean
  mobilePane: 'editor' | 'results'
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M'
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K'
  return String(n)
}

function clampPercent(value: number) {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, value))
}

export function EditorPanel({
  split, onSplit,
  code,
  language,
  theme,
  isReadOnly,
  isEmbedMode,
  diffMode,
  baselineCode,
  files,
  activeFileId,
  onFileSelect,
  onFileCreate,
  onFileDelete,
  onFileRename,
  onSetMainFile,
  onCodeChange,
  onEditorMount,
  gutterLabel,
  outdated,
  isLoading,
  stage,
  progress,
  environment,
  vimMode,
  vimStatusRef,
  examplesOpen = false,
  onToggleExamples,
  isMobile,
  mobilePane,
}: EditorPanelProps) {
  useEffect(() => { setWorkbenchTheme(theme === 'dark') }, [theme])

  // Keep the metric column in place across idle, loading and completed runs.
  const options = useMemo<editor.IStandaloneEditorConstructionOptions>(() => ({
    minimap: { enabled: false }, fontFamily: '"IBM Plex Mono", Menlo, monospace',
    fontSize: isMobile ? 13 : 14, lineHeight: isMobile ? 21 : 23, readOnly: isReadOnly,
    lineNumbersMinChars: 2, lineDecorationsWidth: isMobile ? 38 : 42,
    showFoldingControls: isMobile ? 'never' : 'mouseover',
    scrollBeyondLastLine: false, glyphMargin: !isMobile, padding: { top: 18, bottom: 12 },
    wordWrap: isMobile ? 'on' : 'off', wrappingIndent: 'same',
  }), [isMobile, isReadOnly])

  // Each open tab owns one undo stack. Dispose closed files after Monaco
  // switches models, and release the rest when leaving the workspace.
  const modelPath = `inmemory://workspace/${activeFileId}`
  const models = useRef(new Map<string, editor.ITextModel>())
  const views = useRef(new WeakMap<editor.ITextModel, editor.ICodeEditorViewState>())
  function bindEditor(instance: editor.IStandaloneCodeEditor, api: Monaco) {
    const remember = () => {
      const model = instance.getModel()
      if (!model) return
      models.current.set(model.uri.path.slice(1), model)
      const state = views.current.get(model)
      if (state) instance.restoreViewState(state)
    }
    remember()
    instance.onWillChangeModel(() => {
      const model = instance.getModel()
      const state = instance.saveViewState()
      if (model && state) views.current.set(model, state)
    })
    instance.onDidChangeModel(remember)
    onEditorMount(instance, api)
  }
  useEffect(() => {
    const open = models.current
    return () => {
      for (const model of open.values()) model.dispose()
      open.clear()
    }
  }, [])
  useEffect(() => {
    for (const [id, model] of models.current) {
      if (!files.some(file => file.id === id)) {
        model.dispose()
        models.current.delete(id)
      }
    }
  }, [files])
  const diffRef = useRef<editor.IStandaloneDiffEditor | null>(null)
  const showingDiff = Boolean(diffMode && baselineCode)
  useLayoutEffect(() => () => {
    // Only the baseline belongs to the diff. The edited model stays with its tab.
    const diff = diffRef.current
    if (!diff) return
    const models = diff.getModel()
    diff.setModel(null)
    models?.original.dispose()
    diffRef.current = null
  }, [showingDiff, activeFileId])
  const monacoLanguage = language === 'cpp' ? 'cpp' : language === 'rust' ? 'rust' : language === 'zig' ? 'rust' : 'c'
  const processedEvents = Math.max(0, progress?.eventsProcessed ?? 0)
  const totalEvents = Math.max(0, progress?.eventsTotal ?? 0)
  const hasProgress = Boolean(progress)
  const hasTotal = totalEvents > 0
  const displayProcessedEvents = hasTotal
    ? stage === 'done'
      ? totalEvents
      : Math.min(processedEvents, totalEvents)
    : processedEvents
  const progressPct = hasTotal ? clampPercent((displayProcessedEvents / totalEvents) * 100) : 0
  const statusLabel = isLoading
    ? hasTotal
      ? `${STAGE_TEXT[stage] || 'Simulating...'} ${formatCount(displayProcessedEvents)} / ${formatCount(totalEvents)} events (${Math.round(progressPct)}%)`
      : hasProgress
        ? `${STAGE_TEXT[stage] || 'Simulating...'} ${formatCount(displayProcessedEvents)} events`
        : STAGE_TEXT[stage]
    : outdated ? 'Run again to update results' : 'Ready'

  return (
    <div className={`editor-area${isMobile && mobilePane !== 'editor' ? ' mobile-hidden' : ''}`}>
      {/* Tab Bar */}
      {!isEmbedMode && (
        <div className="tab-bar">
          <FileManager
            files={files}
            activeFileId={activeFileId}
            onFileSelect={onFileSelect}
            onFileCreate={onFileCreate}
            onFileDelete={onFileDelete}
            onFileRename={onFileRename}
            onSetMainFile={onSetMainFile}
          />
          {gutterLabel && !isMobile && (
            <span className="gutter-label" title="Values beside each source line follow the hot-line ranking">Gutter: {gutterLabel}</span>
          )}
          {onSplit && (
            <button type="button" className={`tab-bar-action split-action${split ? ' active' : ''}`}
              onClick={onSplit} aria-pressed={!!split} title={split ? 'Close B and keep A' : 'Clone source and settings to compare side by side'}>
              <Icon name="compare" />{split ? 'Close split' : 'Split'}
            </button>
          )}
          {onToggleExamples && (
            <button
              type="button"
              className={`tab-bar-action${examplesOpen ? ' active' : ''}`}
              onClick={onToggleExamples}
              aria-expanded={examplesOpen}
              aria-controls="examples-sidebar"
            >
              <Icon name="book" /> Examples
            </button>
          )}
        </div>
      )}

      {split?.controls}
      <div className="editor-container">
        {split && !isMobile ? (
          <SplitEditor key={modelPath} code={code} path={modelPath} language={monacoLanguage} options={options}
            bind={bindEditor} onChange={onCodeChange} split={split} />
        ) : split?.showB ? (
          <Editor key={`b-${activeFileId}`} language={monacoLanguage} theme="hardware" value={split.code}
            onChange={value => split.update(value ?? '')} onMount={split.mount} options={options} />
        ) : diffMode && baselineCode ? (
          <>
            <div className="diff-labels">
              <span className="diff-label baseline">Baseline</span>
              <span className="diff-label current">Current</span>
            </div>
            <DiffEditor
              key={activeFileId}
              height="calc(100% - 28px)"
              language={monacoLanguage}
              theme="hardware"
              keepCurrentOriginalModel
              keepCurrentModifiedModel
              original={baselineCode}
              modifiedModelPath={modelPath}
              modified={code}
              onMount={(editor, monaco) => {
                diffRef.current = editor
                const modifiedEditor = editor.getModifiedEditor()
                bindEditor(modifiedEditor, monaco)
                modifiedEditor.onDidChangeModelContent(() => {
                  const newValue = modifiedEditor.getValue()
                  onCodeChange(newValue)
                })
              }}
              options={options}
            />
          </>
        ) : (
          <Editor
            path={modelPath}
            keepCurrentModel
            saveViewState={false}
            height="100%"
            language={monacoLanguage}
            theme="hardware"
            value={code}
            onChange={(value) => !isReadOnly && onCodeChange(value || '')}
            onMount={bindEditor}
            options={options}
          />
        )}
      </div>

      {/* Status Bar */}
      {!isEmbedMode && (
        <div className="status-bar">
          <div className="status-bar-left">
            <span className={`status-item analysis-status${isLoading ? ' active' : ''}`}>
              <span className={`status-indicator ${isLoading ? 'running' : 'idle'}`} />
              <span className="status-text" role={outdated ? "status" : undefined}>{statusLabel}</span>
              {isLoading && hasProgress && (
                <span
                  className={`analysis-progress${hasTotal ? '' : ' indeterminate'}`}
                  aria-label={hasTotal ? `Analysis progress ${Math.round(progressPct)} percent` : 'Analysis progress'}
                  aria-valuemin={hasTotal ? 0 : undefined}
                  aria-valuemax={hasTotal ? 100 : undefined}
                  aria-valuenow={hasTotal ? Math.round(progressPct) : undefined}
                  role={hasTotal ? 'progressbar' : 'status'}
                >
                  <span
                    className="analysis-progress-fill"
                    style={hasTotal
                      ? {
                          width: `${progressPct}%`,
                          minWidth: progressPct > 0 ? '2px' : undefined,
                        }
                      : undefined
                    }
                  />
                </span>
              )}
            </span>
            <span className="status-item">{LANGUAGE_LABELS[language]}</span>
          </div>
          <div className="status-bar-right">
            {vimMode && <span className="status-item">VIM</span>}
            {environment}
          </div>
        </div>
      )}
      {vimMode && !isEmbedMode && <div ref={vimStatusRef} className="vim-status-bar" />}
    </div>
  )
}
