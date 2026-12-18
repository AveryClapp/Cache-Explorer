import { useEffect, useLayoutEffect, useRef } from 'react'
import Editor, { DiffEditor, loader } from '@monaco-editor/react'
import type { Monaco } from '@monaco-editor/react'
import type { editor } from 'monaco-editor'
import * as monaco from 'monaco-editor/editor/editor.api.js'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import 'monaco-editor/features/register.all.js'
import 'monaco-editor/languages/definitions/cpp/register.js'
import 'monaco-editor/languages/definitions/rust/register.js'
import { FileManager } from './FileManager'
import type { ProjectFile } from './FileManager'
import type { Language, Stage } from '../types'
import { LANGUAGE_LABELS, STAGE_TEXT } from '../constants'

self.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
}
loader.config({ monaco })

interface EditorPanelProps {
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
    : 'Ready'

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
          {onToggleExamples && (
            <button
              type="button"
              className={`tab-bar-action${examplesOpen ? ' active' : ''}`}
              onClick={onToggleExamples}
              aria-expanded={examplesOpen}
              aria-controls="examples-sidebar"
            >
              Examples
            </button>
          )}
        </div>
      )}

      <div className="editor-container">
        {diffMode && baselineCode ? (
          <>
            <div className="diff-labels">
              <span className="diff-label baseline">Baseline</span>
              <span className="diff-label current">Current</span>
            </div>
            <DiffEditor
              key={activeFileId}
              height="calc(100% - 28px)"
              language={monacoLanguage}
              theme={theme === 'dark' ? 'vs-dark' : 'light'}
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
              options={{ minimap: { enabled: false }, fontSize: 13, readOnly: isReadOnly, originalEditable: false, renderSideBySide: true }}
            />
          </>
        ) : (
          <Editor
            path={modelPath}
            keepCurrentModel
            saveViewState={false}
            height="100%"
            language={monacoLanguage}
            theme={theme === 'dark' ? 'vs-dark' : 'light'}
            value={code}
            onChange={(value) => !isReadOnly && onCodeChange(value || '')}
            onMount={bindEditor}
            options={{ minimap: { enabled: false }, fontSize: 13, lineNumbers: 'on', scrollBeyondLastLine: false, glyphMargin: true, readOnly: isReadOnly }}
          />
        )}
      </div>

      {/* Status Bar */}
      {!isEmbedMode && (
        <div className="status-bar">
          <div className="status-bar-left">
            <span className={`status-item analysis-status${isLoading ? ' active' : ''}`}>
              <span className={`status-indicator ${isLoading ? 'running' : 'idle'}`} />
              <span className="status-text">{statusLabel}</span>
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
