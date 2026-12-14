import { lazy, Suspense, useState, useRef, useEffect, useCallback, useMemo } from 'react'
import type { Monaco } from '@monaco-editor/react'
import type { editor } from 'monaco-editor'
import './styles/index.css'

// Components
import {
  type ProjectFile,
} from './components/FileManager'
import type { CommandItem } from './components/CommandPalette'
import type { ExampleLangFilter } from './components/ExamplesSidebar'
import { Header } from './components/Header'
import { isCompareArea, type ProductArea } from './utils/productArea'
import { CompareTabs } from './components/CompareTabs'
import { RunSetupButton, SettingsToolbar } from './components/SettingsToolbar'
import { EnvironmentStatus } from './components/EnvironmentStatus'
import { ExamplesSidebar } from './components/ExamplesSidebar'
import { ResultsPanel } from './components/ResultsPanel'
import type { HotspotBundle } from './binary/hotspots'
import type { LabScenario } from './lab/scenario'

// Types
import type {
  CacheResult,
  ErrorResult,
  HardwareExperimentResult,
  HardwareProfile,
  EnvironmentHealth,
  Language,
  FileTab,
  Stage,
  DefineEntry,
  CustomCacheConfig,
  PrefetchPolicy,
  ShareableState,
  ExperimentVariantSource,
  WorkloadSnapshot,
  WorkloadVerificationResponse,
  WorkloadHistoryResponse,
  HotLine,
} from './types'

// Constants
import {
  DEFAULT_EXAMPLE,
  EXAMPLES,
  EXPERIMENT_TEMPLATES,
  API_BASE,
  WS_URL,
  PREFETCH_DEFAULTS,
  CONFIG_NAMES,
  HARDWARE_OPTIONS,
  defaultCustomConfig,
} from './constants'

// Hooks
import {
  normalizeProgressMessage,
  useBaseline,
  useThrottledProgress,
} from './hooks'
import { createFileTab, getFileExtension } from './utils/file'

// Utilities
import { decodeState } from './utils/state'
import { matchesEditorFile } from './utils/sourcePath'
import {
  DEFAULT_LINE_METRIC,
  availableLineMetrics,
  formatMetricCount,
  isLineMetric,
  lineMetricInfo,
  lineMetricValue,
  type LineMetric,
} from './utils/lineMetrics'
import {
  exportAsJSON,
  exportAsCSV,
  exportBatchResultsAsCSV,
  exportBatchResultsAsJSON,
  exportExperimentAsCSV,
  exportExperimentAsJSON,
} from './utils/export'


const loadCommandPalette = () => import('./components/CommandPalette').then(module => ({ default: module.CommandPalette }))
const loadEditorPanel = () => import('./components/EditorPanel').then(module => ({ default: module.EditorPanel }))
const loadBatchResults = () => import('./components/BatchResultsModal').then(module => ({ default: module.BatchResultsModal }))
const loadExperimentResults = () => import('./components/ExperimentResultsModal').then(module => ({ default: module.ExperimentResultsModal }))
const loadHardwareExplorer = () => import('./components/HardwareExplorerModal').then(module => ({ default: module.HardwareExplorerModal }))
const loadWorkloadCatalog = () => import('./components/WorkloadCatalogModal').then(module => ({ default: module.WorkloadCatalogModal }))
const loadBinaryProfiles = () => import('./components/BinaryProfiles').then(module => ({ default: module.BinaryProfiles }))
const loadHardwareLab = () => import('./components/HardwareLab').then(module => ({ default: module.HardwareLab }))

const CommandPalette = lazy(loadCommandPalette)
const EditorPanel = lazy(loadEditorPanel)
const BatchResultsModal = lazy(loadBatchResults)
const ExperimentResultsModal = lazy(loadExperimentResults)
const HardwareExplorerModal = lazy(loadHardwareExplorer)
const WorkloadCatalogModal = lazy(loadWorkloadCatalog)
const BinaryProfiles = lazy(loadBinaryProfiles)
const HardwareLab = lazy(loadHardwareLab)

function preloadProductArea(area: ProductArea) {
  if (area === 'analyze') void loadEditorPanel()
  if (area === 'profiles') void loadHardwareExplorer()
  if (area === 'comparisons') void loadBatchResults()
  if (area === 'workloads') void loadWorkloadCatalog()
  if (area === 'experiments') void loadExperimentResults()
  if (area === 'binary') void loadBinaryProfiles()
  if (area === 'lab') void loadHardwareLab()
}

const RUN_SHORTCUT_LABEL = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘↵' : 'Ctrl+↵'

function compactCount(value: number) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 10_000) return `${Math.round(value / 1000)}k`
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`
  return String(value)
}

function formatShare(share: number) {
  return share >= 0.1 ? `${Math.round(share * 100)}%` : `${(share * 100).toFixed(1)}%`
}

// Per-line miss counts render through generated ::after rules so they sit in
// Monaco's line-decoration gutter next to the line numbers.
function setMissGutterRules(css: string) {
  const id = 'miss-gutter-rules'
  let style = document.getElementById(id)
  if (!style) {
    style = document.createElement('style')
    style.id = id
    document.head.appendChild(style)
  }
  style.textContent = css
}

function readApiFailureMessage(data: unknown, fallback: string) {
  if (data && typeof data === 'object') {
    const candidate = data as { message?: unknown; error?: unknown }
    if (typeof candidate.message === 'string' && candidate.message.trim()) return candidate.message
    if (typeof candidate.error === 'string' && candidate.error.trim()) return candidate.error
  }
  return fallback
}

const BATCH_HARDWARE_CONFIGS = ['educational', 'intel', 'amd', 'apple']
const HARDWARE_RUN_SET_STORAGE_KEY = 'cache-explorer-hardware-run-set'
const HARDWARE_OPTION_VALUES = new Set(HARDWARE_OPTIONS.map(option => option.value))
const HARDWARE_RUN_SET_VALUES = new Set(HARDWARE_OPTIONS.map(option => option.value).filter(value => value !== 'custom'))
const HARDWARE_CONFIG_ALIASES: Record<string, string> = {
  intel12: 'intel',
  sapphire: 'xeon8488c',
  zen4: 'amd',
  m1: 'apple',
  graviton3: 'graviton',
  raspberry: 'rpi4',
}
const STRESS_WORKLOAD_VARIANT_TIMEOUT_MS = 30000
const LINE_METRIC_STORAGE_KEY = 'cache-explorer-line-metric'
const PRODUCT_AREAS = new Set<ProductArea>(['analyze', 'profiles', 'comparisons', 'workloads', 'experiments', 'binary', 'lab'])

function productAreaFromLocation(): ProductArea {
  if (typeof window === 'undefined') return 'analyze'
  const area = new URLSearchParams(window.location.search).get('view') as ProductArea | null
  return area && PRODUCT_AREAS.has(area) ? area : 'analyze'
}

function hardwareConfigsOrDefault(configs: string[]) {
  return sanitizeHardwareRunSet(configs).configs
}

function canonicalHardwareConfigId(value: unknown) {
  if (typeof value !== 'string') return null
  const profileId = value.trim()
  if (!profileId) return null
  if (HARDWARE_OPTION_VALUES.has(profileId)) return profileId
  const alias = HARDWARE_CONFIG_ALIASES[profileId]
  return alias && HARDWARE_OPTION_VALUES.has(alias) ? alias : null
}

function canonicalHardwareRunSetId(value: unknown) {
  const profileId = canonicalHardwareConfigId(value)
  return profileId && HARDWARE_RUN_SET_VALUES.has(profileId) ? profileId : null
}

function formatQuotedList(items: string[]) {
  return items.map(item => `"${item}"`).join(', ')
}

function sanitizeHardwareRunSet(value: unknown) {
  const rawItems = Array.isArray(value) ? value : []
  const configs: string[] = []
  const missing: string[] = []

  for (const item of rawItems) {
    if (typeof item !== 'string' || !item.trim()) continue
    const canonical = canonicalHardwareRunSetId(item)
    if (canonical) {
      if (!configs.includes(canonical)) configs.push(canonical)
    } else if (!missing.includes(item.trim())) {
      missing.push(item.trim())
    }
  }

  return {
    configs: configs.length > 0 ? configs : BATCH_HARDWARE_CONFIGS,
    missing,
  }
}

function readStoredHardwareRunSet() {
  if (typeof window === 'undefined') return BATCH_HARDWARE_CONFIGS
  try {
    const raw = localStorage.getItem(HARDWARE_RUN_SET_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    return sanitizeHardwareRunSet(parsed).configs
  } catch {
    return BATCH_HARDWARE_CONFIGS
  }
}

function parseExperimentVariants(value: string) {
  return value
    .split(/\r?\n/)
    .map(variant => variant.trim())
    .filter(Boolean)
}

function formatCompactCount(value: number) {
  if (value >= 1_000_000 && value % 1_000_000 === 0) return `${value / 1_000_000}M`
  if (value >= 1_000 && value % 1_000 === 0) return `${value / 1_000}K`
  return value.toLocaleString()
}

function App() {
  // Embed mode detection from URL params
  const urlParams = new URLSearchParams(window.location.search)
  const isEmbedMode = urlParams.get('embed') === 'true'
  const isReadOnly = urlParams.get('readonly') === 'true'

  // Multi-file state - use files array instead of single code
  const [files, setFiles] = useState<FileTab[]>(() => [
    createFileTab('main.c', DEFAULT_EXAMPLE, 'c')
  ])
  const [activeFileId, setActiveFileId] = useState<string>(() => files[0]?.id || '')
  const [mainFileId, setMainFileId] = useState<string>(() => files[0]?.id || '')

  // Derived state for current file
  const activeFile = files.find(f => f.id === activeFileId) || files[0]
  const code = activeFile?.code || ''
  const language = activeFile?.language || 'c'

  // File management functions
  const updateActiveCode = useCallback((newCode: string) => {
    setFiles(prev => prev.map(f =>
      f.id === activeFileId ? { ...f, code: newCode } : f
    ))
    setExperimentVariantSources(null)
    setExperimentVariantSourceLabel(null)
  }, [activeFileId])

  const updateActiveLanguage = useCallback((newLang: Language) => {
    setFiles(prev => prev.map(f => {
      if (f.id !== activeFileId) return f
      // Update extension if name has one
      const ext = getFileExtension(newLang)
      const baseName = f.name.replace(/\.(c|cpp|rs)$/, '')
      return { ...f, language: newLang, name: baseName + ext }
    }))
  }, [activeFileId])

  const closeFile = useCallback((id: string) => {
    if (files.length <= 1) return // Don't close last file
    const idx = files.findIndex(f => f.id === id)
    setFiles(prev => prev.filter(f => f.id !== id))
    // If closing active file, switch to adjacent
    if (id === activeFileId) {
      const newIdx = Math.min(idx, files.length - 2)
      const newActive = files.filter(f => f.id !== id)[newIdx]
      if (newActive) setActiveFileId(newActive.id)
    }
  }, [files, activeFileId])

  const renameFile = useCallback((id: string, name: string) => {
    setFiles(prev => prev.map(f =>
      f.id === id ? { ...f, name } : f
    ))
  }, [])

  // FileManager-compatible createFile callback
  const createFile = useCallback((name: string, language: Language) => {
    const newFile = createFileTab(name, '', language)
    setFiles(prev => [...prev, newFile])
    setActiveFileId(newFile.id)
  }, [])

  const loadExampleByKey = useCallback((exampleKey: string) => {
    const example = EXAMPLES[exampleKey]
    if (!example) return
    setExperimentVariantSources(null)
    setExperimentVariantSourceLabel(null)

    if (example.files && example.files.length > 0) {
      const newFiles = example.files.map(file => ({
        ...createFileTab(file.name, file.code, file.language),
        isMain: file.isMain,
      }))
      const mainFile = newFiles.find(file => file.isMain) || newFiles[0]
      if (!mainFile) return
      setFiles(newFiles)
      setActiveFileId(mainFile.id)
      setMainFileId(mainFile.id)
      return
    }

    const newFile = createFileTab(`main${getFileExtension(example.language)}`, example.code, example.language)
    setFiles([newFile])
    setActiveFileId(newFile.id)
    setMainFileId(newFile.id)
  }, [])

  // Convert files to ProjectFile format for FileManager
  const projectFiles: ProjectFile[] = useMemo(() =>
    files.map(f => ({
      id: f.id,
      name: f.name,
      code: f.code,
      language: f.language,
      isMain: f.id === mainFileId
    }))
  , [files, mainFileId])

  const [config, setConfig] = useState('educational')
  const [optLevel, setOptLevel] = useState('-O0')
  const [prefetchPolicy, setPrefetchPolicy] = useState<PrefetchPolicy>('none')
  const [selectedCompiler, setSelectedCompiler] = useState<string>('')
  const [availableCompilers, setAvailableCompilers] = useState<string[]>([])
  const [defaultCompilerId, setDefaultCompilerId] = useState<string>('')
  const [environmentNotices, setEnvironmentNotices] = useState<string[]>([])
  const [environmentHealth, setEnvironmentHealth] = useState<EnvironmentHealth | null>(null)
  const [environmentHealthError, setEnvironmentHealthError] = useState<string | null>(null)
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('cache-explorer-theme')
      if (saved === 'light' || saved === 'dark') return saved
    }
    return 'dark'
  })
  const [result, setResult] = useState<CacheResult | null>(null)
  const [stage, setStage] = useState<Stage>('idle')
  const [error, setError] = useState<ErrorResult | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const abortControllerRef = useRef<AbortController | null>(null)
  const longRunTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const analysisActiveRef = useRef(false)
  const fallbackStartedRef = useRef(false)
  const [customConfig, setCustomConfig] = useState<CustomCacheConfig>(defaultCustomConfig)
  const [defines, setDefines] = useState<DefineEntry[]>([])
  const [exampleLangFilter, setExampleLangFilter] = useState<ExampleLangFilter>('all')
  // Examples are a picker, not a pane: closed until asked for.
  const [examplesOpen, setExamplesOpen] = useState(false)
  const [runSetupOpen, setRunSetupOpen] = useState(false)
  // A custom cache needs its size controls in view.
  useEffect(() => {
    if (config === 'custom') setRunSetupOpen(true)
  }, [config])
  const [copied, setCopied] = useState(false)
  const [showDetails, setShowDetails] = useState(false)
  const [sampleRate, setSampleRate] = useState(1)  // 1 = no sampling
  const [fastMode, setFastMode] = useState(false)  // false = full 3C tracking
  const [cacheSegments, setCacheSegments] = useState(false)
  const [eventLimit, setEventLimit] = useState(1000000)  // Default 1M events
  const [longRunning, setLongRunning] = useState(false)
  const { progress, queueProgress, clearProgress } = useThrottledProgress()

  // Use baseline hook for persistent comparison mode
  const {
    baselineResult,
    baselineConfig,
    diffMode,
    setDiffMode,
    setBaseline: setBaselineFromHook,
    clearBaseline: clearBaselineHook,
  } = useBaseline(files)
  const [baselineCode, setBaselineCode] = useState<string | null>(null)
  // A fresh result while a baseline exists is a comparison: show it as one.
  const comparedResultRef = useRef<CacheResult | null>(null)
  useEffect(() => {
    if (!result || !baselineResult || result === baselineResult) return
    if (comparedResultRef.current === result) return
    comparedResultRef.current = result
    setDiffMode(true)
  }, [result, baselineResult, setDiffMode])
  const [vimMode, setVimMode] = useState(false)  // Vim keybindings toggle
  const [showCommandPalette, setShowCommandPalette] = useState(false)
  const [commandQuery, setCommandQuery] = useState('')
  const [selectedCommandIndex, setSelectedCommandIndex] = useState(0)
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.innerWidth < 768)
  const [mobilePane, setMobilePane] = useState<'editor' | 'results'>('editor')
  // On phones the results pane is hidden behind a toggle; show it when a run finishes.
  useEffect(() => {
    if (isMobile && (result || error)) setMobilePane('results')
  }, [isMobile, result, error])
  const [selectedHotLineFile, setSelectedHotLineFile] = useState<string>('')  // File filter for hot lines
  // One per-line metric drives both the hot-lines list and the editor gutter.
  const [preferredLineMetric, setPreferredLineMetric] = useState<LineMetric>(() => {
    try {
      const stored = localStorage.getItem(LINE_METRIC_STORAGE_KEY)
      return isLineMetric(stored) ? stored : DEFAULT_LINE_METRIC
    } catch {
      return DEFAULT_LINE_METRIC
    }
  })
  const lineMetric: LineMetric = result && availableLineMetrics(result.hotLines).includes(preferredLineMetric)
    ? preferredLineMetric
    : DEFAULT_LINE_METRIC
  const updateLineMetric = useCallback((metric: LineMetric) => {
    setPreferredLineMetric(metric)
    try { localStorage.setItem(LINE_METRIC_STORAGE_KEY, metric) } catch { /* per-viewer convenience only */ }
  }, [])
  const [batchResults, setBatchResults] = useState<{config: string; result: CacheResult}[]>([])
  const [batchError, setBatchError] = useState<string | null>(null)
  const [activeProductArea, setActiveProductArea] = useState<ProductArea>(productAreaFromLocation)
  const [binaryProfile, setBinaryProfile] = useState<HotspotBundle | null>(null)
  const [labScenario, setLabScenario] = useState<LabScenario | null>(null)
  const [batchRunning, setBatchRunning] = useState(false)
  const [experimentResult, setExperimentResult] = useState<HardwareExperimentResult | null>(null)
  const [experimentRunning, setExperimentRunning] = useState(false)
  const [experimentError, setExperimentError] = useState<string | null>(null)
  const [experimentVariants, setExperimentVariants] = useState('direct\ntiled:RUN_TILED=1')
  const [experimentVariantSources, setExperimentVariantSources] = useState<ExperimentVariantSource[] | null>(null)
  const [experimentVariantSourceLabel, setExperimentVariantSourceLabel] = useState<string | null>(null)
  const [selectedExperimentTemplateId, setSelectedExperimentTemplateId] = useState(EXPERIMENT_TEMPLATES[0]?.id || '')
  const [experimentTemplatePending, setExperimentTemplatePending] = useState(true)
  const [hardwareProfiles, setHardwareProfiles] = useState<HardwareProfile[]>([])
  const [hardwareProfilesLoading, setHardwareProfilesLoading] = useState(false)
  const [hardwareProfilesError, setHardwareProfilesError] = useState<string | null>(null)
  const [selectedHardwareProfileId, setSelectedHardwareProfileId] = useState('')
  const [runHardwareConfigIds, setRunHardwareConfigIds] = useState<string[]>(readStoredHardwareRunSet)
  const [includeStressWorkloads, setIncludeStressWorkloads] = useState(false)
  const [workloads, setWorkloads] = useState<WorkloadSnapshot[]>([])
  const [workloadsLoading, setWorkloadsLoading] = useState(false)
  const [workloadsVerifying, setWorkloadsVerifying] = useState(false)
  const [workloadsError, setWorkloadsError] = useState<string | null>(null)
  const [workloadVerification, setWorkloadVerification] = useState<WorkloadVerificationResponse | null>(null)
  const [workloadHistory, setWorkloadHistory] = useState<WorkloadHistoryResponse | null>(null)
  const [workloadHistoryLoading, setWorkloadHistoryLoading] = useState(false)
  const [workloadHistoryError, setWorkloadHistoryError] = useState<string | null>(null)
  const [batchTotal, setBatchTotal] = useState(BATCH_HARDWARE_CONFIGS.length)
  const commandInputRef = useRef<HTMLInputElement>(null)
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null)
  const monacoRef = useRef<Monaco | null>(null)
  const decorationsRef = useRef<string[]>([])  // For hover/miss decorations
  const vimStatusRef = useRef<HTMLDivElement>(null)
  const vimModeRef = useRef<{ dispose: () => void } | null>(null)

  const [compareArea, setCompareArea] = useState<ProductArea>(() => {
    const initial = productAreaFromLocation()
    return isCompareArea(initial) ? initial : 'comparisons'
  })
  useEffect(() => {
    if (isCompareArea(activeProductArea)) setCompareArea(activeProductArea)
  }, [activeProductArea])

  const navigateProductArea = useCallback((area: ProductArea, historyMode: 'push' | 'replace' = 'push') => {
    setActiveProductArea(area)
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    if (area === 'analyze') url.searchParams.delete('view')
    else url.searchParams.set('view', area)
    window.history[historyMode === 'replace' ? 'replaceState' : 'pushState']({}, '', url)
  }, [])

  useEffect(() => {
    const handlePopState = () => setActiveProductArea(productAreaFromLocation())
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  const shareState = useMemo<ShareableState>(() => ({
    code,
    config,
    optLevel,
    language,
    files: files.map(file => ({
      name: file.name,
      code: file.code,
      language: file.language,
      isMain: file.id === mainFileId,
    })),
    activeFileName: activeFile?.name,
    mainFileName: files.find(file => file.id === mainFileId)?.name,
    defines,
    prefetchPolicy,
    selectedCompiler: selectedCompiler || undefined,
    sampleRate,
    eventLimit,
    fastMode,
    cacheSegments,
    customConfig: config === 'custom' ? customConfig : undefined,
    runHardwareConfigIds,
    experimentVariants,
  }), [
    activeFile?.name,
    cacheSegments,
    code,
    config,
    customConfig,
    defines,
    eventLimit,
    experimentVariants,
    fastMode,
    files,
    language,
    mainFileId,
    optLevel,
    prefetchPolicy,
    runHardwareConfigIds,
    sampleRate,
    selectedCompiler,
  ])

  // Theme sync
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    localStorage.setItem('cache-explorer-theme', theme)
  }, [theme])

  useEffect(() => {
    localStorage.setItem(HARDWARE_RUN_SET_STORAGE_KEY, JSON.stringify(runHardwareConfigIds))
  }, [runHardwareConfigIds])

  const addEnvironmentNotice = useCallback((notice: string) => {
    setEnvironmentNotices(prev => prev.includes(notice) ? prev : [...prev, notice])
  }, [])

  const targetSummary = useMemo(() => {
    const hardwareName = CONFIG_NAMES[config] || config
    const prefetchLabel = prefetchPolicy === 'none' ? 'no prefetch' : `${prefetchPolicy} prefetch`
    const limitLabel = eventLimit > 0 ? `${formatCompactCount(eventLimit)} events` : 'full trace'
    return `${hardwareName} / ${optLevel} / ${prefetchLabel} / ${limitLabel}`
  }, [config, eventLimit, optLevel, prefetchPolicy])

  // Fetch default compiler on mount
  useEffect(() => {
    fetch(`${API_BASE}/api/compilers`)
      .then(res => res.json())
      .then(data => {
        const compilerIds = Array.isArray(data.compilers)
          ? data.compilers
              .map((compiler: { id?: unknown }) => compiler.id)
              .filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
          : []
        const fallbackCompiler = typeof data.default === 'string' && data.default.length > 0
          ? data.default
          : compilerIds[0] || ''

        setAvailableCompilers(compilerIds)
        if (fallbackCompiler) {
          setDefaultCompilerId(fallbackCompiler)
          setSelectedCompiler(prev => prev || fallbackCompiler)
        }
      })
      .catch(err => {
        console.warn('Failed to fetch compilers:', err)
      })
  }, [])

  useEffect(() => {
    let cancelled = false
    fetch(`${API_BASE}/health`)
      .then(async response => {
        const data = await response.json()
        if (cancelled) return
        if (response.ok && data.status) {
          setEnvironmentHealth(data as EnvironmentHealth)
          setEnvironmentHealthError(null)
        } else {
          setEnvironmentHealth(null)
          setEnvironmentHealthError(data.message || data.error || `Health check failed (${response.status})`)
        }
      })
      .catch(err => {
        if (cancelled) return
        setEnvironmentHealth(null)
        setEnvironmentHealthError(err instanceof Error ? err.message : 'Health check unavailable')
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!selectedCompiler || availableCompilers.length === 0) return
    if (availableCompilers.includes(selectedCompiler)) return

    const fallbackCompiler = defaultCompilerId && availableCompilers.includes(defaultCompilerId)
      ? defaultCompilerId
      : availableCompilers[0]
    if (!fallbackCompiler || fallbackCompiler === selectedCompiler) return

    const missingCompiler = selectedCompiler
    setSelectedCompiler(fallbackCompiler)
    addEnvironmentNotice(`Shared compiler "${missingCompiler}" is not available here; using ${fallbackCompiler}.`)
  }, [addEnvironmentNotice, availableCompilers, defaultCompilerId, selectedCompiler])

  const toggleTheme = useCallback(() => {
    setTheme(prev => prev === 'dark' ? 'light' : 'dark')
  }, [])

  const handleEditorMount = (editor: editor.IStandaloneCodeEditor, monaco: Monaco) => {
    editorRef.current = editor
    monacoRef.current = monaco
    // Monaco swallows Cmd/Ctrl+K, so bind the command palette inside the editor too.
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, () => {
      setShowCommandPalette(true)
      setCommandQuery('')
      setSelectedCommandIndex(0)
    })
  }

  useEffect(() => {
    let cancelled = false
    if (vimMode && editorRef.current && vimStatusRef.current) {
      const editorInstance = editorRef.current
      const statusNode = vimStatusRef.current
      import('monaco-vim')
        .then(({ initVimMode }) => {
          if (cancelled || editorRef.current !== editorInstance || vimStatusRef.current !== statusNode) return
          vimModeRef.current?.dispose()
          vimModeRef.current = initVimMode(editorInstance, statusNode)
        })
        .catch(err => {
          console.warn('Failed to initialize Vim mode:', err)
        })
    } else if (vimModeRef.current) {
      vimModeRef.current.dispose()
      vimModeRef.current = null
    }
    return () => {
      cancelled = true
      if (vimModeRef.current) {
        vimModeRef.current.dispose()
        vimModeRef.current = null
      }
    }
  }, [vimMode])

  // Mobile detection - update on resize
  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth < 768)
    }
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Cmd+K to open command palette
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault()
        setShowCommandPalette(true)
        setCommandQuery('')
        setSelectedCommandIndex(0)
      }
      // Ctrl/Cmd + Enter to run
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault()
        if (stage === 'idle' && activeProductArea === 'analyze') runAnalysis()
      }
      // Escape to close command palette
      if (e.key === 'Escape') {
        setShowCommandPalette(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  })

  // Load state from URL on mount
  useEffect(() => {
    const loadState = async () => {
      const params = new URLSearchParams(window.location.search)
      const shortId = params.get('s')

      // Helper to apply loaded state to the first file
      const applyState = (state: ShareableState) => {
        const sharedFiles = Array.isArray(state.files)
          ? state.files.filter(file => file.name && typeof file.code === 'string' && file.language)
          : []

        if (sharedFiles.length > 0) {
          const newFiles = sharedFiles.map(file => ({
            ...createFileTab(file.name, file.code, file.language),
            isMain: file.isMain,
          }))
          const mainFile = newFiles.find(file => file.name === state.mainFileName)
            || newFiles.find(file => file.isMain)
            || newFiles[0]
          const active = newFiles.find(file => file.name === state.activeFileName) || mainFile

          setFiles(newFiles)
          setActiveFileId(active.id)
          setMainFileId(mainFile.id)
        } else {
          const lang = state.language || 'c'
          const newFile = createFileTab(`main${getFileExtension(lang)}`, state.code, lang)
          setFiles([newFile])
          setActiveFileId(newFile.id)
          setMainFileId(newFile.id)
        }
        const sharedConfig = state.config || 'educational'
        const restoredConfig = canonicalHardwareConfigId(sharedConfig)
        if (restoredConfig) {
          setConfig(restoredConfig)
        } else {
          setConfig('educational')
          addEnvironmentNotice(`Shared CPU profile "${sharedConfig}" is not available here; using educational.`)
        }
        setOptLevel(state.optLevel)
        if (state.defines) setDefines(state.defines)
        if (state.prefetchPolicy) setPrefetchPolicy(state.prefetchPolicy)
        if (state.selectedCompiler) setSelectedCompiler(state.selectedCompiler)
        if (typeof state.sampleRate === 'number') setSampleRate(state.sampleRate)
        if (typeof state.eventLimit === 'number') setEventLimit(state.eventLimit)
        if (typeof state.fastMode === 'boolean') setFastMode(state.fastMode)
        if (typeof state.cacheSegments === 'boolean') setCacheSegments(state.cacheSegments)
        if (state.customConfig) setCustomConfig({ ...defaultCustomConfig, ...state.customConfig })
        if (Array.isArray(state.runHardwareConfigIds)) {
          const { configs, missing } = sanitizeHardwareRunSet(state.runHardwareConfigIds)
          setRunHardwareConfigIds(configs)
          if (missing.length > 0) {
            addEnvironmentNotice(`Shared hardware run set skipped unavailable profiles ${formatQuotedList(missing)}.`)
          }
        }
        if (state.experimentVariants) {
          setExperimentVariants(state.experimentVariants)
          setExperimentTemplatePending(false)
        }
      }

      if (shortId) {
        try {
          const response = await fetch(`${API_BASE}/s/${shortId}`)
          const data = await response.json()
          if (data.state) {
            applyState(data.state)
            return
          }
        } catch { /* ignore */ }
      }

      const hash = window.location.hash.slice(1)
      if (hash) {
        const saved = decodeState(hash)
        if (saved) {
          applyState(saved)
        }
      }
    }
    loadState()
  }, [addEnvironmentNotice])

  const handleShare = useCallback(async () => {
    try {
      const response = await fetch(`${API_BASE}/shorten`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: shareState }),
      })
      const data = await response.json()
      if (!response.ok || !data.id) {
        throw new Error(readApiFailureMessage(data, 'Share service unavailable'))
      }

      const url = `${window.location.origin}${window.location.pathname}?s=${data.id}`
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (err) {
      addEnvironmentNotice(
        `${err instanceof Error ? err.message : 'Share service unavailable'}. Source was not placed in the URL.`,
      )
    }
  }, [addEnvironmentNotice, shareState])

  // Apply error markers (red squiggles) for compile errors
  useEffect(() => {
    if (!editorRef.current || !monacoRef.current) return

    const monaco = monacoRef.current
    const editor = editorRef.current
    const model = editor.getModel()
    if (!model) return

    // Clear existing markers
    monaco.editor.setModelMarkers(model, 'cache-explorer', [])

    if (!error || !error.errors || error.errors.length === 0) return

    // Create markers for each error
    const markers: editor.IMarkerData[] = error.errors.map(err => ({
      severity: err.severity === 'error'
        ? monaco.MarkerSeverity.Error
        : monaco.MarkerSeverity.Warning,
      message: err.message + (err.suggestion ? `\n\nHint: ${err.suggestion}` : ''),
      startLineNumber: err.line,
      startColumn: err.column,
      endLineNumber: err.line,
      // Estimate end column: find the end of the problematic token/line
      endColumn: err.column + (err.sourceLine
        ? Math.min(20, err.sourceLine.length - err.column + 1)
        : 10),
      source: 'Hardware Explorer'
    }))

    monaco.editor.setModelMarkers(model, 'cache-explorer', markers)
  }, [error])

  // Apply decorations for cache analysis results: a miss-count column beside
  // the line numbers, a tint on lines that own a real share of the misses, and
  // a hover with the per-line evidence.
  useEffect(() => {
    const editor = editorRef.current
    const monaco = monacoRef.current
    if (!editor || !monaco || !result) {
      if (editor && decorationsRef.current.length > 0) {
        decorationsRef.current = editor.deltaDecorations(decorationsRef.current, [])
      }
      editor?.updateOptions({ lineDecorationsWidth: 10 })
      setMissGutterRules('')
      return
    }
    const model = editor.getModel()
    if (!model) return

    const editorFileName = activeFile?.name || ''
    const lineCount = model.getLineCount()
    const inRange = (lineNumber: number) => lineNumber > 0 && lineNumber <= lineCount
    const metricLabel = lineMetricInfo(lineMetric).label.toLowerCase()
    const valueOf = (line: HotLine) => lineMetricValue(line, lineMetric)
    const hotLines = result.hotLines.filter(line =>
      valueOf(line) > 0 && inRange(line.line) && matchesEditorFile(line.file, editorFileName, files.length))
    const annotations = (result.sourceAnnotations || []).filter(annotation =>
      annotation.severity !== 'low' && inRange(annotation.line) &&
      matchesEditorFile(annotation.file, editorFileName, files.length))

    const total = result.hotLines.reduce((sum, line) => sum + valueOf(line), 0) || 1
    const byLine = new Map<number, { value: number; hover: string[] }>()
    const entry = (lineNumber: number) => {
      let current = byLine.get(lineNumber)
      if (!current) {
        current = { value: 0, hover: [] }
        byLine.set(lineNumber, current)
      }
      return current
    }

    for (const line of hotLines) {
      const current = entry(line.line)
      const value = valueOf(line)
      current.value += value
      const accesses = line.hits + line.misses
      const evidence = [
        `${accesses.toLocaleString()} accesses, ${(line.missRate * 100).toFixed(1)}% L1 miss rate`,
        lineMetric !== 'memoryMisses' && line.memoryMisses ? formatMetricCount(line.memoryMisses, 'memoryMisses') + ' to memory' : '',
        lineMetric !== 'stallCycles' && line.stallCycles ? `${line.stallCycles.toLocaleString()} stall cycles` : '',
        lineMetric !== 'branchMispredictions' && line.branchMispredictions ? formatMetricCount(line.branchMispredictions, 'branchMispredictions') : '',
      ].filter(Boolean).join(' · ')
      current.hover.push(
        `**${value.toLocaleString()} ${metricLabel}** · ${formatShare(value / total)} of the total on hot lines\n\n${evidence}`,
      )
    }
    for (const annotation of annotations) {
      entry(annotation.line).hover.push(
        `**${annotation.label}**\n\n${annotation.detail}\n\n${annotation.metrics.cycles.toLocaleString()} estimated cycles`,
      )
    }

    const decorations: editor.IModelDeltaDecoration[] = []
    const gutterRules: string[] = []
    for (const [lineNumber, current] of byLine) {
      const share = current.value / total
      const tint = share >= 0.25 ? 'bad' : share >= 0.05 ? 'warn' : undefined
      decorations.push({
        range: new monaco.Range(lineNumber, 1, lineNumber, 1),
        options: {
          isWholeLine: true,
          className: tint ? `line-${tint}` : undefined,
          linesDecorationsClassName: current.value > 0
            ? `miss-gutter miss-gutter-${tint || 'low'} miss-gutter-l${lineNumber}`
            : undefined,
          glyphMarginClassName: tint ? `glyph-${tint}` : 'glyph-info',
          glyphMarginHoverMessage: { value: current.hover.join('\n\n---\n\n') },
        },
      })
      if (current.value > 0) {
        gutterRules.push(`.monaco-editor .miss-gutter-l${lineNumber}::after{content:"${compactCount(current.value)}"}`)
      }
    }

    editor.updateOptions({ lineDecorationsWidth: gutterRules.length > 0 ? 48 : 10 })
    setMissGutterRules(gutterRules.join('\n'))
    decorationsRef.current = editor.deltaDecorations(decorationsRef.current, decorations)
  }, [result, activeFile?.name, files.length, lineMetric])

  const cancelAnalysis = useCallback(() => {
    analysisActiveRef.current = false
    fallbackStartedRef.current = false
    if (wsRef.current) {
      wsRef.current.close()
      wsRef.current = null
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
    if (longRunTimeoutRef.current) {
      clearTimeout(longRunTimeoutRef.current)
      longRunTimeoutRef.current = null
    }
    setStage('idle')
    setLongRunning(false)
    clearProgress()
  }, [clearProgress])

  const runAnalysis = () => {
    // Input validation - check total size across all files
    const totalSize = files.reduce((sum, f) => sum + f.code.length, 0)
    if (totalSize > 100000) {
      setError({ type: 'validation_error', message: 'Code too long (max 100KB total)', suggestion: 'Try smaller programs or use sampling' })
      return
    }
    if (files.every(f => f.code.trim().length === 0)) {
      setError({ type: 'validation_error', message: 'No code to analyze', suggestion: 'Write or paste some code first' })
      return
    }

    // Cancel any ongoing analysis
    cancelAnalysis()

    analysisActiveRef.current = true
    fallbackStartedRef.current = false
    setStage('connecting')
    setError(null)
    setResult(null)
    setLongRunning(false)
    clearProgress()

    // Set long-running warning after 10 seconds
    longRunTimeoutRef.current = setTimeout(() => setLongRunning(true), 10000)

    const ws = new WebSocket(WS_URL)
    wsRef.current = ws

    ws.onopen = () => {
      const payload: Record<string, unknown> = { config, optLevel }
      // Send files array for multi-file support, single code for backward compatibility
      if (files.length === 1) {
        payload.code = files[0].code
        payload.language = files[0].language
      } else {
        payload.files = files.map(f => ({ name: f.name, code: f.code, language: f.language }))
        payload.language = files[0].language // Primary language for compilation
      }
      if (config === 'custom') payload.customConfig = customConfig
      if (defines.length > 0) payload.defines = defines.filter(d => d.name.trim())
      if (prefetchPolicy !== 'none') payload.prefetch = prefetchPolicy
      if (sampleRate > 1) payload.sample = sampleRate
      payload.limit = eventLimit
      if (selectedCompiler) payload.compiler = selectedCompiler
      if (fastMode) payload.fast = true
      if (cacheSegments) payload.cacheSegments = true
      ws.send(JSON.stringify(payload))
    }

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data)
      if (msg.type === 'status') setStage(msg.stage as Stage)
      else if (msg.type === 'progress' && msg.eventsProcessed !== undefined) {
        queueProgress(normalizeProgressMessage(msg))
        setStage('processing')
      } else if (msg.type === 'result') {
        if (longRunTimeoutRef.current) {
          clearTimeout(longRunTimeoutRef.current)
          longRunTimeoutRef.current = null
        }
        setLongRunning(false)
        clearProgress()
        setResult(msg.data as CacheResult)
        analysisActiveRef.current = false
        fallbackStartedRef.current = false
        setStage('idle')
        wsRef.current = null
        ws.close()
      } else if (msg.type === 'error' || msg.type?.includes('error') || msg.errors) {
        if (longRunTimeoutRef.current) {
          clearTimeout(longRunTimeoutRef.current)
          longRunTimeoutRef.current = null
        }
        setLongRunning(false)
        clearProgress()
        setError(msg as ErrorResult)
        analysisActiveRef.current = false
        fallbackStartedRef.current = false
        setStage('idle')
        wsRef.current = null
        ws.close()
      }
    }

    ws.onerror = () => fallbackToHttp()
    ws.onclose = (e) => { if (!e.wasClean && analysisActiveRef.current) fallbackToHttp() }

    const fallbackToHttp = async () => {
      if (fallbackStartedRef.current || !analysisActiveRef.current) return
      fallbackStartedRef.current = true
      const currentWs = wsRef.current
      wsRef.current = null
      if (currentWs) {
        try {
          currentWs.close()
        } catch {
          // Ignore sockets that are already closing.
        }
      }
      setStage('compiling')
      clearProgress()

      // Create abort controller for HTTP request
      const controller = new AbortController()
      abortControllerRef.current = controller

      try {
        const payload: Record<string, unknown> = { config, optLevel }
        // Send files array for multi-file support, single code for backward compatibility
        if (files.length === 1) {
          payload.code = files[0].code
          payload.language = files[0].language
        } else {
          payload.files = files.map(f => ({ name: f.name, code: f.code, language: f.language }))
          payload.language = files[0].language
        }
        if (config === 'custom') payload.customConfig = customConfig
        if (defines.length > 0) payload.defines = defines.filter(d => d.name.trim())
        if (prefetchPolicy !== 'none') payload.prefetch = prefetchPolicy
        if (sampleRate > 1) payload.sample = sampleRate
        payload.limit = eventLimit
        if (selectedCompiler) payload.compiler = selectedCompiler
        if (fastMode) payload.fast = true
        if (cacheSegments) payload.cacheSegments = true

        const response = await fetch(`${API_BASE}/compile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        })
        const data = await response.json()

        if (data.type || data.error) setError(data as ErrorResult)
        else if (data.levels) setResult(data as CacheResult)
        else setError({ type: 'unknown_error', message: 'Unexpected response' })
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          // Request was cancelled - don't set error
          return
        }
        setError({ type: 'server_error', message: err instanceof Error ? err.message : 'Connection failed' })
      } finally {
        abortControllerRef.current = null
        analysisActiveRef.current = false
        fallbackStartedRef.current = false
        if (longRunTimeoutRef.current) {
          clearTimeout(longRunTimeoutRef.current)
          longRunTimeoutRef.current = null
        }
        setLongRunning(false)
        clearProgress()
        setStage('idle')
      }
    }
  }

  const isLoading = stage !== 'idle'

  const makeHardwarePayload = useCallback(() => {
    const payload: Record<string, unknown> = {
      optLevel,
    }

    if (files.length === 1) {
      payload.code = files[0].code
      payload.language = files[0].language
    } else {
      payload.files = files.map(f => ({ name: f.name, code: f.code, language: f.language }))
      payload.language = files[0].language
    }

    if (defines.length > 0) payload.defines = defines.filter(d => d.name.trim())
    if (prefetchPolicy !== 'none') payload.prefetch = prefetchPolicy
    if (sampleRate > 1) payload.sample = sampleRate
    payload.limit = eventLimit
    if (selectedCompiler) payload.compiler = selectedCompiler
    if (fastMode) payload.fast = true
    if (cacheSegments) payload.cacheSegments = true

    return payload
  }, [cacheSegments, defines, eventLimit, fastMode, files, optLevel, prefetchPolicy, sampleRate, selectedCompiler])

  // Batch analysis - compare same code across multiple hardware presets
  const runBatchAnalysis = useCallback(async () => {
    const configsToRun = hardwareConfigsOrDefault(runHardwareConfigIds)
    setBatchResults([])
    setBatchError(null)
    setBatchRunning(true)
    setBatchTotal(configsToRun.length)
    navigateProductArea('comparisons')
    let successfulResults = 0
    let failureMessage: string | null = null

    const canUseCompareEndpoint =
      files.length === 1 && (files[0].language === 'c' || files[0].language === 'cpp')

    if (canUseCompareEndpoint) {
      try {
        const response = await fetch(`${API_BASE}/compare`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...makeHardwarePayload(),
            configs: configsToRun,
          }),
        })
        const data = await response.json()

        if (response.ok && data.configs) {
          const nextResults = configsToRun
            .filter(cfg => data.configs[cfg])
            .map(cfg => ({ config: cfg, result: data.configs[cfg] as CacheResult }))
          setBatchResults(nextResults)
          setBatchRunning(false)
          if (nextResults.length === 0) {
            setBatchError('Hardware comparison returned no profile results.')
          }
          return
        }
        failureMessage = readApiFailureMessage(data, `Hardware comparison failed with HTTP ${response.status}`)
      } catch (err) {
        failureMessage = err instanceof Error ? err.message : 'Hardware comparison request failed'
        // Fall back to per-config analysis below.
      }
    }

    for (const cfg of configsToRun) {
      try {
        const payload = {
          ...makeHardwarePayload(),
          config: cfg,
        }

        const response = await fetch(`${API_BASE}/compile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        })
        const data = await response.json()
        if (response.ok && data.levels) {
          successfulResults += 1
          setBatchResults(prev => [...prev, { config: cfg, result: data as CacheResult }])
        } else if (!failureMessage) {
          failureMessage = readApiFailureMessage(data, `No result returned for ${cfg}.`)
        }
      } catch (err) {
        if (!failureMessage) {
          failureMessage = err instanceof Error ? err.message : `No result returned for ${cfg}.`
        }
        // Skip failed configs
      }
    }
    setBatchRunning(false)
    if (successfulResults === 0) {
      setBatchError(failureMessage || `No hardware comparison results were produced for ${configsToRun.length} profiles.`)
    }
  }, [files, makeHardwarePayload, navigateProductArea, runHardwareConfigIds])

  const openComparisonWorkspace = useCallback(() => {
    navigateProductArea('comparisons')
  }, [navigateProductArea])

  const openExperimentModal = useCallback(() => {
    navigateProductArea('experiments')
  }, [navigateProductArea])

  const loadWorkloads = useCallback(async (includeStress = includeStressWorkloads) => {
    setWorkloadsLoading(true)
    setWorkloadsError(null)
    try {
      const params = includeStress ? '?includeStress=1' : ''
      const response = await fetch(`${API_BASE}/api/workloads${params}`)
      const data = await response.json()
      if (!response.ok || !Array.isArray(data.workloads)) {
        setWorkloadsError(data.message || data.error || 'Failed to load workloads')
        return
      }
      setWorkloads(data.workloads as WorkloadSnapshot[])
    } catch (err) {
      setWorkloadsError(err instanceof Error ? err.message : 'Failed to load workloads')
    } finally {
      setWorkloadsLoading(false)
    }
  }, [includeStressWorkloads])

  const verifyWorkloads = useCallback(async (includeStress = includeStressWorkloads) => {
    setWorkloadsVerifying(true)
    setWorkloadsError(null)
    try {
      const params = new URLSearchParams()
      if (includeStress) {
        params.set('includeStress', '1')
        params.set('variantTimeoutMs', String(STRESS_WORKLOAD_VARIANT_TIMEOUT_MS))
      }
      const query = params.toString() ? `?${params.toString()}` : ''
      const response = await fetch(`${API_BASE}/api/workloads/verify${query}`)
      const data = await response.json()
      if (!response.ok || !data.summary || !Array.isArray(data.workloads)) {
        setWorkloadsError(data.message || data.error || 'Failed to verify workloads')
        return
      }
      setWorkloadVerification(data as WorkloadVerificationResponse)
    } catch (err) {
      setWorkloadsError(err instanceof Error ? err.message : 'Failed to verify workloads')
    } finally {
      setWorkloadsVerifying(false)
    }
  }, [includeStressWorkloads])

  const loadWorkloadHistory = useCallback(async () => {
    setWorkloadHistoryLoading(true)
    setWorkloadHistoryError(null)
    try {
      const response = await fetch(`${API_BASE}/api/workloads/history`)
      const data = await response.json()
      if (!response.ok) {
        setWorkloadHistoryError(data.message || data.error || 'Failed to load workload history')
        return
      }
      setWorkloadHistory(data as WorkloadHistoryResponse)
    } catch (err) {
      setWorkloadHistoryError(err instanceof Error ? err.message : 'Failed to load workload history')
    } finally {
      setWorkloadHistoryLoading(false)
    }
  }, [])

  const openWorkloadCatalog = useCallback(() => {
    navigateProductArea('workloads')
  }, [navigateProductArea])

  useEffect(() => {
    if (activeProductArea !== 'workloads') return
    if (workloads.length === 0 && !workloadsLoading) void loadWorkloads()
    if (!workloadHistory && !workloadHistoryLoading) void loadWorkloadHistory()
  }, [activeProductArea, loadWorkloadHistory, loadWorkloads, workloadHistory, workloadHistoryLoading, workloads.length, workloadsLoading])

  const updateIncludeStressWorkloads = useCallback((next: boolean) => {
    setIncludeStressWorkloads(next)
    setWorkloadVerification(null)
    void loadWorkloads(next)
  }, [loadWorkloads])

  const exampleKeyForPath = useCallback((examplePath: string) => {
    const base = examplePath.split('/').pop()?.replace(/\.(c|cpp|cc|cxx|rs|zig)$/, '')
    if (!base) return null
    if (Object.prototype.hasOwnProperty.call(EXAMPLES, base)) return base
    if (base === 'cache_blocking' && EXAMPLES.blocking) return 'blocking'
    return null
  }, [])

  const exampleForPath = useCallback((examplePath: string) => {
    const key = exampleKeyForPath(examplePath)
    return key ? EXAMPLES[key] : null
  }, [exampleKeyForPath])

  const sourceVariantsForWorkload = useCallback((workload: WorkloadSnapshot): ExperimentVariantSource[] | null => {
    const needsStructuredVariants = workload.variants.some(variant =>
      (variant.example && variant.example !== workload.example)
      || Boolean(variant.prefetch)
      || Boolean(variant.optLevel)
      || typeof variant.limit === 'number'
    )
    if (!needsStructuredVariants) return null

    const sourceVariants = workload.variants.map(variant => {
      const example = exampleForPath(variant.example || workload.example)
      if (!example) return null

      const source: ExperimentVariantSource = {
        id: variant.id,
        language: example.language,
        optLevel: variant.optLevel || workload.optLevel,
        limit: variant.limit ?? workload.limit,
        prefetch: variant.prefetch,
        defines: variant.defines || [],
      }
      if (example.files && example.files.length > 0) {
        source.files = example.files
      } else {
        source.code = example.code
      }
      return source
    })

    if (sourceVariants.some(variant => !variant)) return null
    return sourceVariants as ExperimentVariantSource[]
  }, [exampleForPath])

  const loadWorkload = useCallback((workload: WorkloadSnapshot) => {
    const exampleKey = exampleKeyForPath(workload.example)
    if (exampleKey) loadExampleByKey(exampleKey)
    const workloadConfig = canonicalHardwareConfigId(workload.config) || 'educational'
    setConfig(workloadConfig)
    setSelectedHardwareProfileId(workloadConfig)
    setRunHardwareConfigIds([canonicalHardwareRunSetId(workload.config) || workloadConfig])
    setPrefetchPolicy((workload.prefetch as PrefetchPolicy | undefined) || PREFETCH_DEFAULTS[workloadConfig] || PREFETCH_DEFAULTS[workload.config] || 'none')
    if (workload.optLevel) setOptLevel(workload.optLevel)
    if (typeof workload.limit === 'number') setEventLimit(workload.limit)
    setExperimentVariants(workload.variants.map(variant => {
      const defines = (variant.defines || []).join(',')
      return defines ? `${variant.id}:${defines}` : variant.id
    }).join('\n'))

    const sourceVariants = sourceVariantsForWorkload(workload)
    if (sourceVariants) {
      setExperimentVariantSources(sourceVariants)
      setExperimentVariantSourceLabel(`Variant set ${workload.id}`)
    } else {
      setExperimentVariantSources(null)
      setExperimentVariantSourceLabel(null)
    }
    setExperimentResult(null)
    setExperimentError(null)
    setExperimentTemplatePending(false)
    navigateProductArea('experiments')
  }, [exampleKeyForPath, loadExampleByKey, navigateProductArea, sourceVariantsForWorkload])

  const applyExperimentTemplate = useCallback(() => {
    const template = EXPERIMENT_TEMPLATES.find(item => item.id === selectedExperimentTemplateId)
    if (!template) return

    setExperimentVariants(template.variants.join('\n'))
    setExperimentVariantSources(null)
    setExperimentVariantSourceLabel(null)
    if (template.exampleKey) loadExampleByKey(template.exampleKey)
    if (template.optLevel) setOptLevel(template.optLevel)
    if (template.prefetchPolicy) setPrefetchPolicy(template.prefetchPolicy)
    if (typeof template.eventLimit === 'number') setEventLimit(template.eventLimit)
    if (typeof template.fastMode === 'boolean') setFastMode(template.fastMode)
    if (typeof template.cacheSegments === 'boolean') setCacheSegments(template.cacheSegments)
    setExperimentResult(null)
    setExperimentError(null)
    setExperimentTemplatePending(false)
  }, [loadExampleByKey, selectedExperimentTemplateId])

  const loadHardwareProfiles = useCallback(async () => {
    setHardwareProfilesLoading(true)
    setHardwareProfilesError(null)

    try {
      const response = await fetch(`${API_BASE}/profiles`)
      const data = await response.json()
      if (!response.ok || !Array.isArray(data.profiles)) {
        setHardwareProfilesError(data.message || data.error || 'Failed to load profiles')
        return
      }

      const profiles = data.profiles as HardwareProfile[]
      const canonicalIds = new Map<string, string>()
      for (const profile of profiles) {
        canonicalIds.set(profile.id, profile.id)
        for (const alias of profile.aliases || []) {
          canonicalIds.set(alias, profile.id)
        }
      }
      setHardwareProfiles(profiles)
      setRunHardwareConfigIds(prev => {
        const normalized = Array.from(new Set(
          prev.map(profileId => canonicalIds.get(profileId)).filter((profileId): profileId is string => Boolean(profileId))
        ))
        if (normalized.length > 0) return normalized

        const defaults = BATCH_HARDWARE_CONFIGS.filter(profileId => canonicalIds.has(profileId))
        return defaults.length > 0 ? defaults : profiles.slice(0, 1).map(profile => profile.id)
      })
      setSelectedHardwareProfileId(prev => {
        const normalized = canonicalIds.get(prev)
        if (normalized) return normalized
        return profiles.find(profile => profile.id === config)?.id || profiles[0]?.id || ''
      })
    } catch (err) {
      setHardwareProfilesError(err instanceof Error ? err.message : 'Failed to load profiles')
    } finally {
      setHardwareProfilesLoading(false)
    }
  }, [config])

  const openHardwareExplorer = useCallback(() => {
    navigateProductArea('profiles')
  }, [navigateProductArea])

  useEffect(() => {
    if (activeProductArea !== 'profiles') return
    if (hardwareProfiles.length === 0 && !hardwareProfilesLoading) void loadHardwareProfiles()
  }, [activeProductArea, hardwareProfiles.length, hardwareProfilesLoading, loadHardwareProfiles])

  const applyHardwareProfile = useCallback((profileId: string) => {
    setConfig(profileId)
    setPrefetchPolicy(PREFETCH_DEFAULTS[profileId] || 'none')
    setSelectedHardwareProfileId(profileId)
    setRunHardwareConfigIds(prev => prev.includes(profileId) ? prev : [...prev, profileId])
  }, [])

  const toggleRunHardwareConfig = useCallback((profileId: string) => {
    setRunHardwareConfigIds(prev => {
      if (!prev.includes(profileId)) return [...prev, profileId]
      if (prev.length === 1) return prev
      return prev.filter(id => id !== profileId)
    })
  }, [])

  const compareHardwareRunSet = useCallback(() => {
    void runBatchAnalysis()
  }, [runBatchAnalysis])

  const openExperimentFromExplorer = useCallback(() => {
    navigateProductArea('experiments')
  }, [navigateProductArea])

  const runExperimentAnalysis = useCallback(async () => {
    if (experimentTemplatePending) {
      setExperimentError('Apply the selected template before running this experiment')
      return
    }

    const variants = experimentVariantSources || parseExperimentVariants(experimentVariants)
    if (variants.length === 0) {
      setExperimentError('Add at least one variant')
      return
    }

    setExperimentResult(null)
    setExperimentError(null)
    setExperimentRunning(true)
    navigateProductArea('experiments')

    try {
      const response = await fetch(`${API_BASE}/experiment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...makeHardwarePayload(),
          variants,
          configs: hardwareConfigsOrDefault(runHardwareConfigIds),
        }),
      })
      const data = await response.json()

      if (response.ok && data.summary && data.variants) {
        setExperimentResult(data as HardwareExperimentResult)
      } else {
        setExperimentError(data.message || data.error || 'Experiment failed')
      }
    } catch (err) {
      setExperimentError(err instanceof Error ? err.message : 'Experiment failed')
    } finally {
      setExperimentRunning(false)
    }
  }, [experimentTemplatePending, experimentVariantSources, experimentVariants, makeHardwarePayload, navigateProductArea, runHardwareConfigIds])

  const commands: CommandItem[] = [
    // Actions (@)
    { id: 'run', icon: '@', label: 'Run analysis', shortcut: RUN_SHORTCUT_LABEL, action: () => { if (!isLoading) runAnalysis() }, category: 'actions' },
    { id: 'share', icon: '@', label: 'Share / Copy link', action: () => { void handleShare() }, category: 'actions' },
    { id: 'diff-baseline', icon: '@', label: 'Set as diff baseline', action: () => { if (result) { setBaselineFromHook(result, config, files); setBaselineCode(code) } }, category: 'actions' },
    { id: 'diff-toggle', icon: '@', label: diffMode ? 'Exit diff mode' : 'Enter diff mode', action: () => { if (baselineResult) setDiffMode(!diffMode) }, category: 'actions' },
    { id: 'diff-clear', icon: '@', label: 'Clear diff baseline', action: () => { clearBaselineHook(); setBaselineCode(null) }, category: 'actions' },
    { id: 'export-json', icon: '@', label: 'Export results as JSON', action: () => result && exportAsJSON(result), category: 'actions' },
    { id: 'export-csv', icon: '@', label: 'Export results as CSV', action: () => result && exportAsCSV(result), category: 'actions' },
    { id: 'batch-analyze', icon: '@', label: 'Run this code across CPUs', action: runBatchAnalysis, category: 'actions' },
    { id: 'compare-cpus', icon: '@', label: 'Compare: across CPUs', action: openComparisonWorkspace, category: 'actions' },
    { id: 'hardware-experiment', icon: '@', label: 'Compare: code variants', action: openExperimentModal, category: 'actions' },
    { id: 'hardware-lab', icon: '@', label: 'Compare: Hardware Lab', action: () => navigateProductArea('lab'), category: 'actions' },
    { id: 'hardware-explorer', icon: '@', label: 'Open CPU profiles', action: openHardwareExplorer, category: 'actions' },
    { id: 'workloads', icon: '@', label: 'Open verified workloads', action: openWorkloadCatalog, category: 'actions' },
    { id: 'binary', icon: '@', label: 'Open binary profiles', action: () => navigateProductArea('binary'), category: 'actions' },
    // Settings (:)
    { id: 'vim', icon: ':', label: vimMode ? 'Disable Vim mode' : 'Enable Vim mode', action: () => setVimMode(!vimMode), category: 'settings' },
    { id: 'lang-c', icon: ':', label: 'Language: C', action: () => updateActiveLanguage('c'), category: 'settings' },
    { id: 'lang-cpp', icon: ':', label: 'Language: C++', action: () => updateActiveLanguage('cpp'), category: 'settings' },
    { id: 'lang-rust', icon: ':', label: 'Language: Rust', action: () => updateActiveLanguage('rust'), category: 'settings' },
    // Config (*)
    { id: 'sampling-none', icon: '*', label: 'Sampling: All events', action: () => setSampleRate(1), category: 'config' },
    { id: 'sampling-10', icon: '*', label: 'Sampling: 1:10', action: () => setSampleRate(10), category: 'config' },
    { id: 'sampling-100', icon: '*', label: 'Sampling: 1:100', action: () => setSampleRate(100), category: 'config' },
    { id: 'limit-1m', icon: '*', label: 'Event limit: 1M', action: () => setEventLimit(1000000), category: 'config' },
    { id: 'limit-5m', icon: '*', label: 'Event limit: 5M', action: () => setEventLimit(5000000), category: 'config' },
    { id: 'limit-none', icon: '*', label: 'Event limit: None', action: () => setEventLimit(0), category: 'config' },
  ]

  // Command palette handlers
  const handleCommandSelect = useCallback((cmd: CommandItem) => {
    cmd.action()
    setShowCommandPalette(false)
  }, [])


  const openAnalyzeWorkspace = () => {
    navigateProductArea('analyze')
  }

  return (
    <div className={`app${isEmbedMode ? ' embed' : ''}`}>
      {!isEmbedMode && <a className="skip-link" href="#main-content">Skip to workspace</a>}

      {/* Command Palette - hidden in embed mode */}
      {!isEmbedMode && showCommandPalette && (
        <Suspense fallback={null}>
          <CommandPalette
            isOpen={showCommandPalette}
            query={commandQuery}
            selectedIndex={selectedCommandIndex}
            onQueryChange={query => { setCommandQuery(query); setSelectedCommandIndex(0) }}
            onSelect={handleCommandSelect}
            onClose={() => setShowCommandPalette(false)}
            onSelectIndex={setSelectedCommandIndex}
            inputRef={commandInputRef}
            commands={commands}
          />
        </Suspense>
      )}

      {/* Header - hidden in embed mode */}
      {!isEmbedMode && (
        <Header
          activeProductArea={activeProductArea}
          compareArea={compareArea}
          theme={theme}
          diffMode={diffMode}
          baselineResult={baselineResult}
          result={result}
          isLoading={isLoading}
          stage={stage}
          environmentHealth={environmentHealth}
          environmentHealthError={environmentHealthError}
          selectedCompiler={selectedCompiler}
          compilerCount={availableCompilers.length}
          onToggleTheme={toggleTheme}
          onSetDiffMode={setDiffMode}
          onSetBaseline={(r) => { setBaselineFromHook(r, config, files); setBaselineCode(code) }}
          onClearBaseline={() => { clearBaselineHook(); setBaselineCode(null) }}
          onOpenAnalyze={openAnalyzeWorkspace}
          onNavigate={navigateProductArea}
          onExploreHardware={openHardwareExplorer}
          onOpenWorkloads={openWorkloadCatalog}
          onPreloadProductArea={preloadProductArea}
          onRun={runAnalysis}
          onCancel={cancelAnalysis}
          runSetup={
            <RunSetupButton
              config={config}
              optLevel={optLevel}
              prefetchPolicy={prefetchPolicy}
              eventLimit={eventLimit}
              sampleRate={sampleRate}
              fastMode={fastMode}
              open={runSetupOpen}
              onToggle={() => setRunSetupOpen(open => !open)}
            />
          }
        />
      )}

      {/* Run setup panel, opened from the header */}
      {!isEmbedMode && activeProductArea === 'analyze' && runSetupOpen && (
        <SettingsToolbar
          config={config}
          optLevel={optLevel}
          prefetchPolicy={prefetchPolicy}
          customConfig={customConfig}
          eventLimit={eventLimit}
          sampleRate={sampleRate}
          fastMode={fastMode}
          cacheSegments={cacheSegments}
          onConfigChange={(c) => {
            setConfig(c)
            setPrefetchPolicy(PREFETCH_DEFAULTS[c] || 'none')
          }}
          onOptLevelChange={setOptLevel}
          onPrefetchChange={(p) => setPrefetchPolicy(p as PrefetchPolicy)}
          onCustomConfigChange={setCustomConfig}
          onEventLimitChange={setEventLimit}
          onSampleRateChange={setSampleRate}
          onFastModeChange={setFastMode}
          onCacheSegmentsChange={setCacheSegments}
        />
      )}

      {environmentNotices.length > 0 && !isEmbedMode && (
        <div className="environment-notices" role="status" aria-live="polite">
          {environmentNotices.map(notice => (
            <div className="environment-notice" key={notice}>
              <span className="environment-notice-icon">!</span>
              <span>{notice}</span>
            </div>
          ))}
        </div>
      )}

      {!isEmbedMode && activeProductArea !== 'analyze' && (
        <main id="main-content" className={`product-workspace${isCompareArea(activeProductArea) ? ' has-tabs' : ''}`} tabIndex={-1}>
          {isCompareArea(activeProductArea) && (
            <CompareTabs active={activeProductArea} onNavigate={navigateProductArea} onPreload={preloadProductArea} />
          )}
          <Suspense fallback={<div className="product-loading" role="status">Loading workspace…</div>}>
            {activeProductArea === 'binary' && <BinaryProfiles bundle={binaryProfile} onChange={setBinaryProfile} />}
            {activeProductArea === 'lab' && <HardwareLab files={files} config={config} payload={makeHardwarePayload()} scenario={labScenario} onChange={setLabScenario} onOpenSource={openAnalyzeWorkspace} hosted={environmentHealth?.sandbox === 'enabled'} />}
            {activeProductArea === 'comparisons' && (
              <BatchResultsModal
                results={batchResults}
                error={batchError}
                running={batchRunning}
                total={batchTotal}
                onRun={() => { void runBatchAnalysis() }}
                onExportCSV={() => exportBatchResultsAsCSV(batchResults)}
                onExportJSON={() => exportBatchResultsAsJSON(batchResults)}
              />
            )}

            {activeProductArea === 'experiments' && (
              <ExperimentResultsModal
                result={experimentResult}
                running={experimentRunning}
                error={experimentError}
                variantsText={experimentVariants}
                variantSourceLabel={experimentVariantSourceLabel}
                hardwareConfigIds={hardwareConfigsOrDefault(runHardwareConfigIds)}
                templates={EXPERIMENT_TEMPLATES}
                selectedTemplateId={selectedExperimentTemplateId}
                templatePending={experimentTemplatePending}
                onVariantsTextChange={(value) => {
                  setExperimentVariants(value)
                  setExperimentVariantSources(null)
                  setExperimentVariantSourceLabel(null)
                  setExperimentTemplatePending(false)
                }}
                onTemplateChange={(value) => {
                  setSelectedExperimentTemplateId(value)
                  setExperimentTemplatePending(true)
                  setExperimentResult(null)
                  setExperimentError(null)
                }}
                onApplyTemplate={applyExperimentTemplate}
                onRun={runExperimentAnalysis}
                onExportCSV={() => experimentResult && exportExperimentAsCSV(experimentResult)}
                onExportJSON={() => experimentResult && exportExperimentAsJSON(experimentResult)}
              />
            )}

            {activeProductArea === 'profiles' && (
              <HardwareExplorerModal
                profiles={hardwareProfiles}
                selectedId={selectedHardwareProfileId}
                activeId={config}
                runConfigIds={runHardwareConfigIds}
                loading={hardwareProfilesLoading}
                error={hardwareProfilesError}
                onSelect={setSelectedHardwareProfileId}
                onApply={applyHardwareProfile}
                onToggleRunConfig={toggleRunHardwareConfig}
                onCompareRunSet={compareHardwareRunSet}
                onOpenExperiment={openExperimentFromExplorer}
                onRefresh={loadHardwareProfiles}
              />
            )}

            {activeProductArea === 'workloads' && (
              <WorkloadCatalogModal
                workloads={workloads}
                verification={workloadVerification}
                history={workloadHistory}
                includeStress={includeStressWorkloads}
                loading={workloadsLoading}
                verifying={workloadsVerifying}
                error={workloadsError}
                historyLoading={workloadHistoryLoading}
                historyError={workloadHistoryError}
                onRefresh={loadWorkloads}
                onVerify={verifyWorkloads}
                onRefreshHistory={loadWorkloadHistory}
                onIncludeStressChange={updateIncludeStressWorkloads}
                onLoadWorkload={loadWorkload}
              />
            )}
          </Suspense>
        </main>
      )}

      {/* Copied Toast */}
      {copied && (
        <div className="toast">Link copied!</div>
      )}

      {/* Mobile Tab Switcher */}
      {isMobile && !isEmbedMode && activeProductArea === 'analyze' && (
        <div className="mobile-tab-switcher">
          <button
            className={mobilePane === 'editor' ? 'active' : ''}
            onClick={() => setMobilePane('editor')}
          >
            Code
          </button>
          <button
            className={mobilePane === 'results' ? 'active' : ''}
            onClick={() => setMobilePane('results')}
          >
            Results
          </button>
        </div>
      )}

      {(isEmbedMode || activeProductArea === 'analyze') && <main id="main-content" className="workspace" tabIndex={-1}>
        {/* Sidebar - Example List */}
        {!isEmbedMode && !isMobile && examplesOpen && (
          <ExamplesSidebar
            onClose={() => setExamplesOpen(false)}
            langFilter={exampleLangFilter}
            onLangFilterChange={setExampleLangFilter}
            currentCode={files[0]?.code || ''}
            onLoadExample={loadExampleByKey}
          />
        )}

        <Suspense fallback={<div className="editor-area editor-loading" role="status">Loading code editor...</div>}>
          <EditorPanel
            code={code}
            language={language}
            theme={theme}
            isReadOnly={isReadOnly}
            isEmbedMode={isEmbedMode}
            diffMode={diffMode}
            baselineCode={baselineCode}
            files={projectFiles}
            activeFileId={activeFileId}
            onFileSelect={setActiveFileId}
            onFileCreate={createFile}
            onFileDelete={closeFile}
            onFileRename={renameFile}
            onSetMainFile={setMainFileId}
            onCodeChange={updateActiveCode}
            onEditorMount={handleEditorMount}
            isLoading={isLoading}
            stage={stage}
            progress={progress}
            environment={
              <EnvironmentStatus
                className="status-item"
                health={environmentHealth}
                error={environmentHealthError}
                selectedCompiler={selectedCompiler}
                compilerCount={availableCompilers.length}
              />
            }
            examplesOpen={examplesOpen}
            onToggleExamples={!isMobile ? () => setExamplesOpen(open => !open) : undefined}
            vimMode={vimMode}
            vimStatusRef={vimStatusRef}
            isMobile={isMobile}
            mobilePane={mobilePane}
          />
        </Suspense>

        <ResultsPanel
          result={result}
          baselineResult={baselineResult}
          baselineConfig={baselineConfig}
          error={error}
          isLoading={isLoading}
          stage={stage}
          longRunning={longRunning}
          diffMode={diffMode}
          showDetails={showDetails}
          onToggleDetails={() => setShowDetails(!showDetails)}
          code={code}
          selectedHotLineFile={selectedHotLineFile}
          onHotLineFileChange={setSelectedHotLineFile}
          lineMetric={lineMetric}
          onLineMetricChange={updateLineMetric}
          editorRef={editorRef}
          copied={copied}
          onShare={handleShare}
          onExportJSON={() => result && exportAsJSON(result)}
          onExportCSV={() => result && exportAsCSV(result)}
          targetSummary={targetSummary}
          onRun={runAnalysis}
          onOpenHardware={openHardwareExplorer}
          onOpenWorkloads={openWorkloadCatalog}
          onOpenExperiment={openExperimentModal}
          isMobile={isMobile}
          mobilePane={mobilePane}
        />
      </main>}

    </div>
  )
}

export default App
