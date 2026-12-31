import { activeShares, rememberShare, revokeShare } from './utils/shares'
import { useProjectModels, useVim } from './hooks/useProjectModels'
import { useComparison, compareProfiles, postAnalysis, readApiFailureMessage, type ComparisonRow } from './hooks/useComparison'
import { lazy, Suspense, useState, useRef, useEffect, useEffectEvent, useLayoutEffect, useCallback, useMemo } from 'react'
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
import type { ProductArea } from './utils/productArea'
import { RunSetupButton, SettingsToolbar } from './components/SettingsToolbar'
import { EnvironmentStatus } from './components/EnvironmentStatus'
import { ExamplesSidebar } from './components/ExamplesSidebar'
import { snapshot } from './utils/snapshot'
import { ExportMenu } from './components/ExportMenu'
import { invalidCache, isApple, RUN_SHORTCUT_LABEL } from './constants/options'
import { Icon } from './components/Icon'
import { ResultsPanel } from './components/ResultsPanel'
import type { HotspotBundle } from './binary/hotspots'
import type { LatencySession } from './components/Latency'
import type { LabScenario } from './lab/scenario'

// Types
import type {
  CacheResult,
  HardwareExperimentResult,
  HardwareProfile,
  EnvironmentHealth,
  Language,
  FileTab,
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
  API_BASE,
  CONFIG_NAMES,
  HARDWARE_OPTIONS,
  defaultCustomConfig,
} from './constants'

// Hooks
import {
  useBaseline,
  useAnalysis,
} from './hooks'
import { PairResults, ReportSwitch, SplitSettings } from './components/SideBySide'
import { createFileTab, getFileExtension, sourcePayload } from './utils/file'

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
  lineHeat,
  reportedTotal,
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
const loadLatency = () => import('./components/Latency')
const RunReport = lazy(() => import('./components/RunReport').then(m => ({ default: m.RunReport })))
const Latency = lazy(loadLatency)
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
  if (area === 'latency') void loadLatency()
  if (area === 'lab') void loadHardwareLab()
}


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
  if (style.textContent !== css) style.textContent = css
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
const PRODUCT_AREAS = new Set<ProductArea>(['analyze', 'profiles', 'comparisons', 'workloads', 'experiments', 'binary', 'lab', 'latency'])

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

function cloneProject(files: FileTab[], config: string, optLevel: string, customConfig = defaultCustomConfig) {
  return { config, optLevel, customConfig, source: Object.fromEntries(files.map(f => [f.id, f.code])), dirty: false }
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
  // A remains the open project. B shares the file list but owns a snapshot of the text.
  const [copy, setCopy] = useState<ReturnType<typeof cloneProject> | null>(() =>
    !isEmbedMode && urlParams.get('view') === 'experiments' && !urlParams.has('s')
      ? cloneProject(files, 'educational', '-O0') : null)
  const trackModel = useProjectModels(files, !!copy)
  const [side, setSide] = useState<'A' | 'B'>('A')
  const [activeFileId, setActiveFileId] = useState<string>(() => files[0]?.id || '')
  const [mainFileId, setMainFileId] = useState<string>(() => files[0]?.id || '')

  // Derived state for current file
  const activeFile = files.find(f => f.id === activeFileId) || files[0]
  const code = activeFile?.code || ''
  const language = activeFile?.language || 'c'

  const [experimentVariantSources, setExperimentVariantSources] = useState<ExperimentVariantSource[] | null>(null)
  const [experimentVariantSourceLabel, setExperimentVariantSourceLabel] = useState<string | null>(null)

  // File management functions
  const updateActiveCode = useCallback((newCode: string) => {
    setFiles(prev => prev.map(f =>
      f.id === activeFileId ? { ...f, code: newCode } : f
    ))
    setExperimentVariants(null)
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

  const originalFiles = useRef(files)
  const closeFile = useCallback((id: string) => {
    if (files.length <= 1) return // Don't close last file
    const idx = files.findIndex(f => f.id === id)
    if (idx < 0) return
    const file = files[idx]
    const original = originalFiles.current.find(f => f.id === id)?.code ?? ''
    if (file.code !== original || (copy && copy.source[id] !== original)) {
      const scope = copy ? ' in both editors' : ''
      if (!window.confirm(`Close ${file.name}${scope} and discard unsaved edits?`)) return
    }
    const remaining = files.filter(f => f.id !== id)
    setFiles(remaining)
    if (copy) {
      const source = { ...copy.source }
      delete source[id]
      setCopy({ ...copy, source })
    }
    const next = remaining[Math.min(idx, remaining.length - 1)]
    if (id === activeFileId) setActiveFileId(next.id)
    if (id === mainFileId) setMainFileId(next.id)
  }, [files, activeFileId, mainFileId, copy])

  const renameFile = useCallback((id: string, name: string) => {
    setFiles(prev => prev.map(f =>
      f.id === id ? { ...f, name } : f
    ))
  }, [])

  // FileManager-compatible createFile callback
  const createFile = useCallback((name: string, language: Language) => {
    const newFile = createFileTab(name, '', language)
    setFiles(prev => [...prev, newFile])
    setCopy(prev => prev && { ...prev, source: { ...prev.source, [newFile.id]: '' } })
    setActiveFileId(newFile.id)
  }, [])

  const loadExampleByKey = useCallback((exampleKey: string) => {
    const example = EXAMPLES[exampleKey]
    if (!example) return false
    if ((copy?.dirty || files !== originalFiles.current) && !window.confirm('Replace your open files with this example? Unsaved edits will be lost.')) return false
    setCopy(null)
    setSide('A')
    setExamplesOpen(false)
    setExperimentVariants(null)
    setExperimentVariantSources(null)
    setExperimentVariantSourceLabel(null)

    if (example.files && example.files.length > 0) {
      const newFiles = example.files.map(file => ({
        ...createFileTab(file.name, file.code, file.language),
        isMain: file.isMain,
      }))
      const mainFile = newFiles.find(file => file.isMain) || newFiles[0]
      if (!mainFile) return
      originalFiles.current = newFiles
      setFiles(newFiles)
      setActiveFileId(mainFile.id)
      setMainFileId(mainFile.id)
      return true
    }

    const newFile = createFileTab(`main${getFileExtension(example.language)}`, example.code, example.language)
    originalFiles.current = [newFile]
    setFiles(originalFiles.current)
    setActiveFileId(newFile.id)
    setMainFileId(newFile.id)
    return true
  }, [files, copy?.dirty])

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
  const [compilerOverride, setCompilerOverride] = useState('')
  const [availableCompilers, setAvailableCompilers] = useState<string[]>([])
  const [defaultCompilerId, setDefaultCompilerId] = useState<string>('')
  // Discovering the server default must not invalidate a run already using it.
  const selectedCompiler = compilerOverride || defaultCompilerId
  const [environmentNotices, setEnvironmentNotices] = useState<string[]>([])
  const [environmentHealth, setEnvironmentHealth] = useState<EnvironmentHealth | null>(null)
  const [environmentHealthError, setEnvironmentHealthError] = useState<string | null>(null)
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try { return localStorage.getItem('cache-explorer-theme') === 'light' ? 'light' : 'dark' }
    catch { return 'dark' }
  })
  const [customConfig, setCustomConfig] = useState<CustomCacheConfig>(defaultCustomConfig)
  const [defines, setDefines] = useState<DefineEntry[]>([])
  const [exampleLangFilter, setExampleLangFilter] = useState<ExampleLangFilter>('all')
  // Examples are a picker, not a pane: closed until asked for.
  const [examplesOpen, setExamplesOpen] = useState(false)
  const [runSetupOpen, setRunSetupOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [sampleRate, setSampleRate] = useState(1)  // 1 = no sampling
  const [fastMode, setFastMode] = useState(false)  // false = full 3C tracking
  const [cacheSegments, setCacheSegments] = useState(false)
  const [requestedLimit, setEventLimit] = useState(1000000)  // Default 1M events
  const eventLimit = Math.min(requestedLimit || 2000000, 2000000)
  const runKey = useCallback((files: FileTab[], cpu = config, opt = optLevel, geometry = customConfig) => JSON.stringify([
    files, cpu, opt, prefetchPolicy, compilerOverride, cpu === 'custom' ? geometry : null,
    defines, sampleRate, fastMode, cacheSegments, eventLimit,
  ]), [config, optLevel, prefetchPolicy, compilerOverride, customConfig,
    defines, sampleRate, fastMode, cacheSegments, eventLimit])
  const runInputs = useMemo(() => runKey(files), [files, runKey])
  const primary = useAnalysis(runInputs)
  const otherFiles = useMemo(() => copy ? files.map(file => ({
    ...file, code: copy.source[file.id] ?? file.code,
  })) : files, [copy, files])
  const otherInputs = useMemo(() => copy ? runKey(otherFiles, copy.config, copy.optLevel, copy.customConfig) : null, [copy, otherFiles, runKey])
  const secondary = useAnalysis(otherInputs)
  const paired = primary.pair === secondary.pair && primary.result && secondary.result
    ? { a: primary.result, b: secondary.result } : null
  const showB = !!copy && side === 'B'
  const { result, error, outdated, longRunning } = showB ? secondary : primary
  const { stage, progress } = !copy || primary.stage !== 'idle' ? primary : secondary
  const isLoading = stage !== 'idle'
  const cancelAnalysis = () => { primary.cancelAnalysis(); secondary.cancelAnalysis() }

  // Use baseline hook for persistent comparison mode
  const {
    baseline,
    baselineResult,
    baselineConfig,
    diffMode,
    setDiffMode,
    setBaseline: setBaselineFromHook,
    clearBaseline: clearBaselineHook,
  } = useBaseline(files)
  // Match the source diff to the active tab, including after a hot-line jump.
  const [baselineFiles, setBaselineFiles] = useState<FileTab[]>([])
  const baselineCode = baselineFiles.find(file => file.name === activeFile.name)?.code ?? null
  // A fresh result while a baseline exists is a comparison: show it as one.
  const comparedResults = useRef(new WeakSet<CacheResult>())
  useEffect(() => {
    if (copy || !result || !baselineResult || result === baselineResult) return
    if (comparedResults.current.has(result)) return
    comparedResults.current.add(result)
    setDiffMode(true)
  }, [copy, result, baselineResult, setDiffMode])
  const [vimMode, setVimMode] = useState(false)  // Vim keybindings toggle
  const [reportOpen, setReportOpen] = useState(false)
  const [showCommandPalette, setShowCommandPalette] = useState(false)
  const [commandQuery, setCommandQuery] = useState('')
  const [selectedCommandIndex, setSelectedCommandIndex] = useState(0)
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.innerWidth <= 768)
  const [mobilePane, setMobilePane] = useState<'editor' | 'results'>('editor')
  const runningOnMobile = useRef(false)
  // On phones the results pane is hidden behind a toggle; show it when a run finishes.
  useEffect(() => {
    if (isLoading) {
      runningOnMobile.current = true
      return
    }
    if (isMobile && runningOnMobile.current && (result || error)) {
      setRunSetupOpen(false)
      setExamplesOpen(false)
      setMobilePane('results')
    }
    runningOnMobile.current = false
  }, [isMobile, result, error, isLoading])
  const [selectedHotLineFile, setSelectedHotLineFile] = useState<string>('')  // File filter for hot lines
  // One per-line metric drives both the hot-lines list and the editor gutter.
  const [preferredLineMetric, setPreferredLineMetric] = useState<LineMetric>(() => {
    try {
      const stored = localStorage.getItem(LINE_METRIC_STORAGE_KEY)
      return isLineMetric(stored) ? stored : 'stallCycles'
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
  const [requestedArea, setActiveProductArea] = useState<ProductArea>(productAreaFromLocation)
  const [binaryProfile, setBinaryProfile] = useState<HotspotBundle | null>(null)
  const [latency, setLatency] = useState<LatencySession | null>(null)
  const [labScenario, setLabScenario] = useState<LabScenario | null>(null)
  const [experimentVariants, setExperimentVariants] = useState<string | null>(null)
  const activeProductArea = isEmbedMode || (requestedArea === 'experiments' && experimentVariants === null) ? 'analyze' : requestedArea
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
  // JSON escapes literal line breaks. Join independent key parts without
  // serializing the full project again for each comparison mode.
  const batchKey = runInputs + '\n' + useMemo(() => JSON.stringify(runHardwareConfigIds), [runHardwareConfigIds])
  const experimentKey = batchKey + '\n' + useMemo(() => JSON.stringify([
    experimentVariants, experimentVariantSources,
  ]), [experimentVariants, experimentVariantSources])
  const { run: compare, value: batchResults = [], running: batchRunning, error: batchError } = useComparison<ComparisonRow[]>(batchKey)
  const { run: experiment, reset: resetExperiment, value: experimentResult, running: experimentRunning, error: experimentError } =
    useComparison<HardwareExperimentResult>(experimentKey)
  const commandInputRef = useRef<HTMLInputElement>(null)
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null)
  const otherEditor = useRef<editor.IStandaloneCodeEditor | null>(null)
  const reportEditor = showB ? otherEditor : editorRef
  const monacoRef = useRef<Monaco | null>(null)

  useEffect(() => {
    if (activeProductArea !== 'analyze') {
      setRunSetupOpen(false)
      setExamplesOpen(false)
    }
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
    const handlePopState = () => {
      setReportOpen(false)
      setActiveProductArea(productAreaFromLocation())
    }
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
    experimentVariants: experimentVariants ?? undefined,
    experimentVariantSources: experimentVariantSources ?? undefined,
    experimentVariantSourceLabel: experimentVariantSourceLabel ?? undefined,
  }), [
    activeFile?.name,
    cacheSegments,
    code,
    config,
    customConfig,
    defines,
    eventLimit,
    experimentVariants,
    experimentVariantSources,
    experimentVariantSourceLabel,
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
  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    try { localStorage.setItem('cache-explorer-theme', theme) } catch { /* storage is optional */ }
  }, [theme])

  useEffect(() => {
    try { localStorage.setItem(HARDWARE_RUN_SET_STORAGE_KEY, JSON.stringify(runHardwareConfigIds)) } catch { /* storage is optional */ }
  }, [runHardwareConfigIds])

  const addEnvironmentNotice = useCallback((notice: string) => {
    setEnvironmentNotices(prev => prev.includes(notice) ? prev : [...prev, notice])
  }, [])

  const traceSettings = [
    `${prefetchPolicy === 'none' ? 'no' : prefetchPolicy} prefetch`, `${formatCompactCount(eventLimit)} events`,
  ].join(', ')
  const runSettings = `${optLevel}, ${traceSettings}`
  const reportGeometry = showB ? copy.customConfig : customConfig
  const reportConfig = showB ? copy.config : config
  const reportOpt = showB ? copy.optLevel : optLevel
  const targetSummary = `${CONFIG_NAMES[reportConfig] || reportConfig} at ${reportOpt}, ${traceSettings}`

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
        setDefaultCompilerId(fallbackCompiler)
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
    setCompilerOverride(fallbackCompiler === defaultCompilerId ? '' : fallbackCompiler)
    addEnvironmentNotice(`Shared compiler "${missingCompiler}" is not available here; using ${fallbackCompiler}.`)
  }, [addEnvironmentNotice, availableCompilers, defaultCompilerId, selectedCompiler])

  const toggleTheme = useCallback(() => {
    setTheme(prev => prev === 'dark' ? 'light' : 'dark')
  }, [])

  const [editorVersion, setEditorVersion] = useState(0)
  const vimStatusRef = useVim(vimMode, editorRef, editorVersion)
  const otherVimStatusRef = useVim(vimMode, otherEditor, editorVersion)
  const [jump, setJump] = useState<{ id: string; line: number } | null>(null)
  useEffect(() => {
    if (!jump || jump.id !== activeFileId || !reportEditor.current) return
    const frame = requestAnimationFrame(() => {
      const editor = reportEditor.current
      if (!editor?.getModel()) return
      editor.layout()
      editor.setPosition({ lineNumber: jump.line, column: 1 })
      editor.revealLineInCenter(jump.line)
      editor.focus()
      setJump(null)
    })
    return () => cancelAnimationFrame(frame)
  }, [activeFileId, jump, editorVersion, reportEditor])

  const mountB = (editor: editor.IStandaloneCodeEditor, api: Monaco) => {
    trackModel(editor)
    otherEditor.current = editor
    monacoRef.current = api
    setEditorVersion(v => v + 1)
    editor.onDidDispose(() => { if (otherEditor.current === editor) otherEditor.current = null })
  }

  const handleEditorMount = (editor: editor.IStandaloneCodeEditor, monaco: Monaco) => {
    trackModel(editor)
    editorRef.current = editor
    setEditorVersion(v => v + 1)
    monacoRef.current = monaco
    editor.onDidDispose(() => {
      if (editorRef.current !== editor) return
      editorRef.current = null
    })
  }

  // Mobile detection - update on resize
  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth <= 768)
    }
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  function openCommands(query = '') {
    setRunSetupOpen(false)
    setExamplesOpen(false)
    setShowCommandPalette(true)
    setCommandQuery(query)
    setSelectedCommandIndex(0)
  }

  // Capture the exact shortcuts before Monaco consumes them as editor commands.
  const shortcut = useEffectEvent((e: KeyboardEvent) => {
    if (new URLSearchParams(location.hash.slice(1)).has('report') || document.querySelector('dialog.run-report[open]')) return
    const primary = isApple ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
    if (!primary || e.isComposing || e.altKey || e.shiftKey) return
    if (!isEmbedMode && e.code === 'KeyK') {
      openCommands()
    } else if (e.key === 'Enter' && activeProductArea === 'analyze' && !showCommandPalette
      && !(e.target instanceof Element && e.target.closest('[role="dialog"], dialog'))) {
      if (!isLoading && !e.repeat) runAnalysis()
    } else return
    e.preventDefault()
    e.stopPropagation()
  })
  useEffect(() => {
    const listener = (e: KeyboardEvent) => shortcut(e)
    window.addEventListener('keydown', listener, true)
    return () => window.removeEventListener('keydown', listener, true)
  }, [])

  useEffect(() => {
    if (!runSetupOpen && !examplesOpen) return
    const trigger = examplesOpen ? '[aria-controls="examples-sidebar"]' : '.run-setup-button'
    const panel = examplesOpen ? '#examples-sidebar' : '.settings-toolbar'
    if (examplesOpen) document.querySelector<HTMLButtonElement>('.sidebar-close')?.focus()
    else if (document.activeElement?.matches('.run-setup-button:focus-visible')) {
      document.querySelector<HTMLElement>('.settings-toolbar [role="combobox"]')?.focus()
    }
    const dismiss = (event: Event) => {
      if (event instanceof KeyboardEvent) {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        document.querySelector<HTMLButtonElement>(trigger)?.focus()
      } else if (runSetupOpen || (event.target instanceof Element && event.target.closest(`${trigger}, ${panel}`))) return
      setRunSetupOpen(false)
      setExamplesOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', dismiss)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', dismiss)
    }
  }, [examplesOpen, runSetupOpen])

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

        const lang = state.language || 'c'
        const newFiles = sharedFiles.length
          ? sharedFiles.map(file => ({ ...createFileTab(file.name, file.code, file.language), isMain: file.isMain }))
          : [createFileTab(`main${getFileExtension(lang)}`, state.code, lang)]
        const mainFile = newFiles.find(file => file.name === state.mainFileName)
          || newFiles.find(file => file.isMain) || newFiles[0]
        const active = newFiles.find(file => file.name === state.activeFileName) || mainFile
        originalFiles.current = newFiles
        setFiles(newFiles)
        setActiveFileId(active.id)
        setMainFileId(mainFile.id)
        const sharedConfig = state.config || 'educational'
        const restoredConfig = canonicalHardwareConfigId(sharedConfig)
        if (params.get('view') === 'experiments' && params.get('embed') !== 'true') {
          setCopy(state.experimentVariants ? null : cloneProject(newFiles, restoredConfig || 'educational', state.optLevel, { ...defaultCustomConfig, ...state.customConfig }))
          setSide('A')
        }
        if (restoredConfig) {
          setConfig(restoredConfig)
        } else {
          setConfig('educational')
          addEnvironmentNotice(`Shared CPU profile "${sharedConfig}" is not available here; using educational.`)
        }
        setOptLevel(state.optLevel)
        if (state.defines) setDefines(state.defines)
        if (state.prefetchPolicy) setPrefetchPolicy(state.prefetchPolicy)
        if (state.selectedCompiler) setCompilerOverride(state.selectedCompiler)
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
          if (Array.isArray(state.experimentVariantSources) && state.experimentVariantSources.length) {
            // The server prioritizes files over code. Review the same single-file
            // payload it will execute, never a separate display string from the URL.
            const sources = state.experimentVariantSources
            if (sources.every(v => typeof v?.id === 'string' && /^[\w.-]+$/.test(v.id) &&
                (v.defines === undefined || (Array.isArray(v.defines) && v.defines.every(d => typeof d === 'string'))) &&
                (v.files === undefined || (Array.isArray(v.files) && v.files.length === 1 && typeof v.files[0]?.code === 'string')) &&
                (v.code === undefined || typeof v.code === 'string'))) {
              setExperimentVariantSources(sources)
              setExperimentVariantSourceLabel(null)
            } else {
              setExperimentVariants(null)
              addEnvironmentNotice('Shared builds were invalid and have been skipped.')
            }
          }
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
    if (!window.confirm('Save all source files, variants and settings on this server? Anyone with the link and server access can read them. To revoke before reloading, use More → Manage shared links.')) return
    try {
      const response = await fetch(`${API_BASE}/shorten`, {
        method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: shareState }),
      })
      const data = await response.json()
      if (!response.ok) {
        throw new Error(readApiFailureMessage(data, 'Share service unavailable'))
      }

      rememberShare(data ?? {}, response)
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
    const monaco = monacoRef.current
    if (!monaco) return
    // Monaco keeps each tab's model alive. Clear this run's diagnostics on all of them.
    monaco.editor.removeAllMarkers('cache-explorer')
    const model = reportEditor.current?.getModel()
    if (!model || !error?.errors?.length) return
    const diagnostics = error.errors.filter(err => err.file
      ? matchesEditorFile(err.file, activeFile.name, files.length)
      : activeFileId === mainFileId)
    const markers: editor.IMarkerData[] = diagnostics.map(err => ({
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
  }, [error, reportEditor, activeFileId, activeFile.name, mainFileId, files.length, editorVersion])

  // Apply decorations for cache analysis results: a miss-count column beside
  // the line numbers, a tint on lines that own a real share of the misses, and
  // a hover with the per-line evidence.
  useEffect(() => {
    const editor = reportEditor.current
    const monaco = monacoRef.current
    if (!editor || !monaco || !result) return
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

    const total = reportedTotal(result.hotLines, lineMetric)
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
      const tint = diffMode ? 'low' : lineHeat(share)
      decorations.push({
        range: new monaco.Range(lineNumber, 1, lineNumber, 1),
        options: {
          isWholeLine: true,
          className: tint !== 'low' ? `line-${tint}` : undefined,
          firstLineDecorationClassName: current.value > 0
            ? `miss-gutter miss-gutter-${tint} miss-gutter-l${lineNumber}`
            : undefined,
          glyphMarginClassName: tint !== 'low' ? `glyph-${tint}` : 'glyph-info',
          glyphMarginHoverMessage: { value: current.hover.join('\n\n---\n\n') },
        },
      })
      if (current.value > 0) {
        gutterRules.push(`.monaco-editor .miss-gutter-l${lineNumber}::after{content:"${compactCount(current.value)}"}`)
      }
    }

    setMissGutterRules(gutterRules.join('\n'))
    const applied = editor.deltaDecorations([], decorations)
    return () => {
      if (!model.isDisposed()) model.deltaDecorations(applied, [])
      setMissGutterRules('')
    }
  }, [result, reportEditor, activeFile?.name, files.length, lineMetric, editorVersion, diffMode])

  const hardwareOptions = useMemo(() => {
    const payload: Record<string, unknown> = { optLevel }
    if (defines.length > 0) payload.defines = defines.filter(d => d.name.trim())
    if (prefetchPolicy !== 'none') payload.prefetch = prefetchPolicy
    if (sampleRate > 1) payload.sample = sampleRate
    payload.limit = eventLimit
    if (selectedCompiler) payload.compiler = selectedCompiler
    if (fastMode) payload.fast = true
    if (cacheSegments) payload.cacheSegments = true

    return payload
  }, [cacheSegments, defines, eventLimit, fastMode, optLevel, prefetchPolicy, sampleRate, selectedCompiler])
  const hardwarePayload = useMemo(() => ({ ...hardwareOptions, ...sourcePayload(files) }), [hardwareOptions, files])

  const issueA = config === 'custom' && invalidCache(customConfig)
  const issueB = copy?.config === 'custom' && invalidCache(copy.customConfig)
  const runIssue = copy && (issueA || issueB) ? `${issueA ? 'A' : 'B'} · ${issueA || issueB}` : issueA || ''
  const runAnalysis = () => {
    if (runIssue) { setSide(issueA ? 'A' : 'B'); setRunSetupOpen(true); return }
    setRunSetupOpen(false)
    setExamplesOpen(false)
    setSelectedHotLineFile('')
    // A shortcut can arrive before React commits Monaco's last edit. Submit and
    // identify the same snapshot so a fast run never compiles the previous text.
    function snapshot(source: FileTab[], instance: editor.IStandaloneCodeEditor | null) {
      const model = instance?.getModel()
      if (!model || model.uri.path !== `/${activeFileId}`) return source
      const text = model.getValue()
      return source.map(file => file.id === activeFileId ? { ...file, code: text } : file)
    }
    // Identical inputs alone do not establish that two measurements belong together.
    const pair = Symbol()
    function analyze(run: typeof primary, source: FileTab[], config: string, optLevel: string, customConfig: CustomCacheConfig) {
      void run.submit(source, {
        ...hardwareOptions, ...sourcePayload(source), config, optLevel, ...(config === 'custom' && { customConfig }),
      }, runKey(source, config, optLevel, customConfig), pair)
    }
    analyze(primary, snapshot(files, editorRef.current), config, optLevel, customConfig)
    if (copy) analyze(secondary, snapshot(otherFiles, otherEditor.current), copy.config, copy.optLevel, copy.customConfig)
  }

  const runBatchAnalysis = useCallback(() => {
    navigateProductArea('comparisons')
    void compare(compareProfiles(hardwarePayload, hardwareConfigsOrDefault(runHardwareConfigIds)))
  }, [compare, hardwarePayload, navigateProductArea, runHardwareConfigIds])

  const openComparisonWorkspace = useCallback(() => {
    navigateProductArea('comparisons')
  }, [navigateProductArea])

  function splitEditor() {
    setRunSetupOpen(false)
    setExamplesOpen(false)
    setMobilePane('editor')
    setDiffMode(false)
    setSide('A')
    if (!copy) setCopy(cloneProject(files, config, optLevel, customConfig))
    if (requestedArea !== 'analyze') navigateProductArea('analyze')
  }

  function closeSplit() {
    if (copy?.dirty && files.some(f => copy.source[f.id] !== f.code) && !window.confirm('Discard changes in B and keep A?')) return
    secondary.cancelAnalysis()
    if (primary.result) comparedResults.current.add(primary.result)
    setSide('A')
    setCopy(null)
    if (requestedArea === 'experiments') navigateProductArea('analyze', 'replace')
  }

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

  // Empty responses and errors are settled states. Only Refresh retries.
  const catalogRequested = useRef(false)
  useEffect(() => {
    if (activeProductArea !== 'workloads' || catalogRequested.current) return
    catalogRequested.current = true
    void loadWorkloads()
    void loadWorkloadHistory()
  }, [activeProductArea, loadWorkloadHistory, loadWorkloads])

  const updateIncludeStressWorkloads = useCallback((next: boolean) => {
    setIncludeStressWorkloads(next)
    setWorkloadVerification(null)
    void loadWorkloads(next)
  }, [loadWorkloads])

  const loadWorkload = useCallback((workload: WorkloadSnapshot) => {
    const sources = workload.sources
    if (!sources?.[workload.example] || workload.variants.some(v => !sources[v.example || workload.example])) {
      setWorkloadsError('This workload is missing its verified source. Refresh the catalog before running it.')
      return
    }
    if ((copy?.dirty || files !== originalFiles.current) && !window.confirm('Replace your open files with the workload source? Unsaved edits will be lost.')) return
    setCopy(null)
    setSide('A')
    const language = workload.language || 'c'
    const file = createFileTab(workload.example.split('/').pop()!, sources[workload.example], language)
    originalFiles.current = [file]
    setFiles(originalFiles.current)
    setActiveFileId(file.id)
    setMainFileId(file.id)
    setDefines([])
    setSampleRate(1)
    setCacheSegments(false)
    setFastMode(false)
    const workloadConfig = canonicalHardwareConfigId(workload.config) || 'educational'
    setConfig(workloadConfig)
    setSelectedHardwareProfileId(workloadConfig)
    setRunHardwareConfigIds([canonicalHardwareRunSetId(workload.config) || workloadConfig])
    setPrefetchPolicy((workload.prefetch as PrefetchPolicy | undefined) || 'preset')
    if (workload.optLevel) setOptLevel(workload.optLevel)
    if (typeof workload.limit === 'number') setEventLimit(workload.limit)
    setExperimentVariants(workload.variants.map(variant => {
      const defines = (variant.defines || []).join(',')
      return defines ? `${variant.id}:${defines}` : variant.id
    }).join('\n'))

    setExperimentVariantSources(workload.variants.map(v => ({
      id: v.id, language, code: sources[v.example || workload.example],
      optLevel: v.optLevel || workload.optLevel, limit: v.limit ?? workload.limit,
      prefetch: v.prefetch, defines: v.defines || [],
    })))
    setExperimentVariantSourceLabel(`Variant set ${workload.id}`)
    resetExperiment()
    navigateProductArea('experiments')
  }, [copy?.dirty, files, navigateProductArea, resetExperiment])

  const loadHardwareProfiles = useCallback(async () => {
    setHardwareProfilesLoading(true)
    setHardwareProfilesError(null)

    try {
      const response = await fetch(`${API_BASE}/profiles`)
      const data = await response.json()
      if (!response.ok || !Array.isArray(data.profiles) || !data.profiles.length) {
        setHardwareProfilesError(data.message || data.error || 'Failed to load profiles')
        return
      }

      const profiles = data.profiles as HardwareProfile[]
      setHardwareProfiles(profiles)
    } catch (err) {
      setHardwareProfilesError(err instanceof Error ? err.message : 'Failed to load profiles')
    } finally {
      setHardwareProfilesLoading(false)
    }
  }, [])

  // Previewing CPUs must never change the comparison set.
  useEffect(() => {
    if (activeProductArea !== 'profiles' || !hardwareProfiles.length) return
    const profiles = hardwareProfiles
    const canonicalIds = new Map<string, string>()
    for (const profile of profiles) {
      canonicalIds.set(profile.id, profile.id)
      for (const alias of profile.aliases || []) {
        canonicalIds.set(alias, profile.id)
      }
    }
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
  }, [activeProductArea, hardwareProfiles, config])

  const openHardwareExplorer = useCallback(() => {
    navigateProductArea('profiles')
  }, [navigateProductArea])

  useEffect(() => {
    if (activeProductArea !== 'profiles' && activeProductArea !== 'comparisons') return
    if (!hardwareProfilesError && hardwareProfiles.length === 0 && !hardwareProfilesLoading) void loadHardwareProfiles()
  }, [activeProductArea, hardwareProfiles.length, hardwareProfilesLoading, hardwareProfilesError, loadHardwareProfiles])

  const applyHardwareProfile = useCallback((profileId: string) => {
    setConfig(profileId)
    setPrefetchPolicy('preset')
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

  const runExperimentAnalysis = useCallback(() => {
    navigateProductArea('experiments')
    void experiment(async signal => {
      const variants = experimentVariantSources || parseExperimentVariants(experimentVariants ?? '')
      if (!variants.length) return { error: 'Add at least one variant' }
      const data = await postAnalysis('/experiment', {
        ...hardwarePayload, variants, configs: hardwareConfigsOrDefault(runHardwareConfigIds),
      }, signal)
      return data?.summary && data.variants
        ? { value: data }
        : { error: readApiFailureMessage(data, 'Variant comparison failed') }
    })
  }, [experiment, experimentVariantSources, experimentVariants, hardwarePayload, navigateProductArea, runHardwareConfigIds])

  const commands: CommandItem[] = !showCommandPalette ? [] : [
    // Actions (@)
    { id: 'run', icon: '@', label: copy ? 'Run both' : 'Run analysis', shortcut: RUN_SHORTCUT_LABEL, action: () => { if (!isLoading) runAnalysis() }, category: 'actions' },
    { id: 'share', icon: '@', label: copy ? 'Share source A' : 'Share / Copy link', action: () => { void handleShare() }, category: 'actions' },
    ...(copy ? [] : [
      { id: 'diff-baseline', icon: '@', label: 'Set as diff baseline', action: () => { if (primary.result) { setBaselineFromHook(primary.result, config, files, optLevel); setBaselineFiles(files) } }, category: 'actions' },
      { id: 'diff-toggle', icon: '@', label: diffMode ? 'Exit diff mode' : 'Enter diff mode', action: () => { if (baselineResult) setDiffMode(!diffMode) }, category: 'actions' },
      { id: 'diff-clear', icon: '@', label: 'Clear diff baseline', action: () => { clearBaselineHook(); setBaselineFiles([]) }, category: 'actions' },
    ] as CommandItem[]),
    ...activeShares().map(({ id, expiresAt }): CommandItem => ({
      id: 'revoke-' + id, icon: '@', category: 'actions',
      label: `Revoke shared link …${id.slice(-6)} · expires ${new Date(expiresAt).toLocaleDateString()}`,
      action: async () => {
        try {
          if (!await revokeShare(id)) throw new Error()
          addEnvironmentNotice('Shared link …' + id.slice(-6) + ' revoked.')
        } catch {
          addEnvironmentNotice('Could not confirm revocation. The link may have expired.')
        }
      },
    })),
    { id: 'export-json', icon: '@', label: 'Export results as JSON', action: () => result && exportAsJSON(result), category: 'actions' },
    { id: 'export-csv', icon: '@', label: 'Export results as CSV', action: () => result && exportAsCSV(result), category: 'actions' },
    { id: 'batch-analyze', icon: '@', label: copy ? 'Run A across CPUs' : 'Run this code across CPUs', action: runBatchAnalysis, category: 'actions' },
    { id: 'compare-cpus', icon: '@', label: 'Compare: across CPUs', action: openComparisonWorkspace, category: 'actions' },
    { id: 'hardware-experiment', icon: '@', label: copy ? 'Close split' : 'Split editor', action: copy ? closeSplit : splitEditor, category: 'actions' },
    { id: 'latency', icon: '@', label: 'Compare: measured latency', action: () => navigateProductArea('latency'), category: 'actions' },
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
    { id: 'limit-2m', icon: '*', label: 'Event limit: 2M (maximum)', action: () => setEventLimit(2000000), category: 'config' },
  ]

  // Command palette handlers
  const handleCommandSelect = useCallback((cmd: CommandItem) => {
    cmd.action()
    setShowCommandPalette(false)
  }, [])


  const openAnalyzeWorkspace = () => {
    navigateProductArea('analyze')
  }

  const reports = !result || outdated || isLoading || isEmbedMode ? undefined
    : copy && paired && !primary.outdated && !secondary.outdated
      ? [snapshot(paired.a, 'A', config + ' ' + optLevel), snapshot(paired.b, 'B', copy.config + ' ' + copy.optLevel)]
      : [snapshot(result, 'Current', reportConfig + ' ' + reportOpt)]
  const reportBaseline = !copy && diffMode && baselineResult && reports
    ? snapshot(baselineResult, 'Baseline', [baselineConfig, baseline?.optLevel ?? baselineResult.provenance?.source?.optLevel].filter(Boolean).join(' '))
    : undefined

  const resultActions = (
    <div className="results-actions">
      {result && <ExportMenu onCompare={reports ? () => setReportOpen(true) : undefined}
        onExportJSON={() => exportAsJSON(result)} onExportCSV={() => exportAsCSV(result)} />}
      {isEmbedMode && <button className="btn btn-small btn-primary" onClick={isLoading ? cancelAnalysis : runAnalysis}>
        {isLoading ? 'Cancel' : 'Run analysis'}
      </button>}
      {!copy && !isEmbedMode && <button className="btn btn-small" onClick={handleShare} title="Copy link">
        <Icon name="share" />{copied ? 'Copied!' : 'Share'}
      </button>}
    </div>
  )

  return (
    <div className={`app${isEmbedMode ? ' embed' : ''}`}>
      {!isEmbedMode && <a className="skip-link" href="#main-content">Skip to workspace</a>}

      {reportOpen && reports && activeProductArea === 'analyze' && <Suspense fallback={null}><RunReport
        current={reports} baseline={reportBaseline} selected={reports.length === 2 && showB ? 1 : 0}
        sources={copy && reports.length === 2 && paired ? [
          { files, lines: paired.a.hotLines }, { files: otherFiles, lines: paired.b.hotLines },
        ] : undefined}
        close={() => setReportOpen(false)} /></Suspense>}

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
          split={!!copy}
          hasBuilds={experimentVariants !== null}
          theme={theme}
          diffMode={!copy && diffMode}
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
          onSetBaseline={(r) => { setBaselineFromHook(r, config, files, optLevel); setBaselineFiles(files) }}
          onClearBaseline={() => { clearBaselineHook(); setBaselineFiles([]) }}
          onOpenAnalyze={openAnalyzeWorkspace}
          onNavigate={navigateProductArea}
          onExploreHardware={openHardwareExplorer}
          onOpenWorkloads={openWorkloadCatalog}
          onManageLinks={() => openCommands('Revoke shared link')}
          onPreloadProductArea={preloadProductArea}
          onRun={runAnalysis}
          runIssue={runIssue}
          onCancel={cancelAnalysis}
          runSetup={
            <RunSetupButton
              side={copy ? side : undefined}
              config={reportConfig}
              optLevel={reportOpt}
              prefetchPolicy={prefetchPolicy}
              eventLimit={eventLimit}
              sampleRate={sampleRate}
              fastMode={fastMode}
              open={runSetupOpen}
              onToggle={() => { setExamplesOpen(false); setRunSetupOpen(open => !open) }}
            />
          }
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
        <main id="main-content" className="product-workspace" tabIndex={-1}>
          <Suspense fallback={<div className="product-loading" role="status">Loading workspace…</div>}>
            {activeProductArea === 'binary' && <BinaryProfiles bundle={binaryProfile} onChange={setBinaryProfile} />}
            {activeProductArea === 'latency' && <Latency session={latency} onChange={setLatency} />}
            {activeProductArea === 'lab' && <HardwareLab files={files} config={config} payload={hardwarePayload} scenario={labScenario} onChange={setLabScenario} onOpenSource={openAnalyzeWorkspace} hosted={environmentHealth?.sandbox === 'enabled'} />}
            {activeProductArea === 'comparisons' && (
              <BatchResultsModal
                models={hardwareProfiles}
                source={files.map(file => file.name).join(', ')}
                settings={[selectedCompiler || defaultCompilerId, runSettings, `1:${sampleRate} sampling`,
                  fastMode && 'fast mode', cacheSegments && 'cached segments'].filter(Boolean).join(' · ')}
                onEditSource={openAnalyzeWorkspace}
                results={batchResults}
                error={batchError}
                running={batchRunning}
                profiles={hardwareConfigsOrDefault(runHardwareConfigIds)}
                onToggleProfile={toggleRunHardwareConfig}
                onRun={runBatchAnalysis}
                onExportCSV={() => exportBatchResultsAsCSV(batchResults)}
                onExportJSON={() => exportBatchResultsAsJSON(batchResults)}
              />
            )}

            {activeProductArea === 'experiments' && experimentVariants !== null && (
              <ExperimentResultsModal
                result={experimentResult ?? null}
                running={experimentRunning}
                error={experimentError}
                onOpenPair={splitEditor}
                onEditSource={openAnalyzeWorkspace}
                variantsText={experimentVariants}
                variantSourceLabel={experimentVariantSourceLabel}
                sources={experimentVariantSources}
                editorFiles={files}
                hardwareConfigIds={hardwareConfigsOrDefault(runHardwareConfigIds)}
                onToggleProfile={toggleRunHardwareConfig}
                onVariantsTextChange={setExperimentVariants}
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
                onCompareRunSet={runBatchAnalysis}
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
                onRefresh={() => void loadWorkloads()}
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
      {isMobile && !runSetupOpen && activeProductArea === 'analyze' && (
        <div className="mobile-tab-switcher">
          <button
            aria-pressed={mobilePane === 'editor'}
            className={mobilePane === 'editor' ? 'active' : ''}
            onClick={() => setMobilePane('editor')}
          >
            Code
          </button>
          <button
            aria-pressed={mobilePane === 'results'}
            className={mobilePane === 'results' ? 'active' : ''}
            onClick={() => setMobilePane('results')}
          >
            Results
          </button>
          {resultActions}
        </div>
      )}

      {(isEmbedMode || activeProductArea === 'analyze') && <main id="main-content" className={copy ? "workspace split" : "workspace"} tabIndex={-1}>
        {/* Sidebar - Example List */}
        {!isEmbedMode && examplesOpen && (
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
            onSplit={isEmbedMode ? undefined : copy ? closeSplit : splitEditor}
            split={copy ? {
              path: `inmemory://split/${activeFile.id}`,
              code: copy.source[activeFile.id] ?? code, showB, mount: mountB, select: setSide,
              update: text => setCopy(prev => prev && ({
                ...prev, dirty: true, source: { ...prev.source, [activeFile.id]: text },
              })),
              controls: <SplitSettings a={{ config, optLevel }} b={copy} active={side} select={setSide}
                onA={settings => { setConfig(settings.config); setOptLevel(settings.optLevel) }}
                onB={settings => setCopy(prev => prev && { ...prev, ...settings })} />,
            } : undefined}
            code={code}
            language={language}
            theme={theme}
            isReadOnly={isReadOnly}
            isEmbedMode={isEmbedMode}
            diffMode={!copy && diffMode}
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
            onToggleExamples={() => { setRunSetupOpen(false); setExamplesOpen(open => !open) }}
            gutterLabel={result ? lineMetricInfo(lineMetric).label : undefined}
            outdated={outdated}
            vimMode={vimMode}
            vimStatusRef={vimStatusRef}
            otherVimStatusRef={otherVimStatusRef}
            isMobile={isMobile}
            mobilePane={runSetupOpen ? 'results' : mobilePane}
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
          diffMode={!copy && diffMode}
          files={showB ? otherFiles : files}
          outdated={outdated}
          selectedHotLineFile={selectedHotLineFile}
          onHotLineFileChange={setSelectedHotLineFile}
          lineMetric={lineMetric}
          onLineMetricChange={updateLineMetric}
          onJump={(id, line) => {
            setActiveFileId(id)
            setMobilePane('editor')
            setJump({ id, line })
          }}
          actions={!isMobile && resultActions}
          setup={runSetupOpen && (
            <SettingsToolbar
              onClose={() => {
                setRunSetupOpen(false)
                document.querySelector<HTMLButtonElement>('.run-setup-button')?.focus()
              }}
              side={copy ? side : undefined}
              config={reportConfig}
              optLevel={reportOpt}
              prefetchPolicy={prefetchPolicy}
              customConfig={reportGeometry}
              eventLimit={eventLimit}
              sampleRate={sampleRate}
              fastMode={fastMode}
              cacheSegments={cacheSegments}
              onConfigChange={cpu => {
                if (showB) setCopy({ ...copy, config: cpu })
                else setConfig(cpu)
                if (!copy) setPrefetchPolicy(cpu === 'custom' ? 'none' : 'preset')
              }}
              onOptLevelChange={opt => showB ? setCopy({ ...copy, optLevel: opt }) : setOptLevel(opt)}
              onPrefetchChange={(p) => setPrefetchPolicy(p as PrefetchPolicy)}
              onCustomConfigChange={geometry => showB ? setCopy({ ...copy, customConfig: geometry }) : setCustomConfig(geometry)}
              onEventLimitChange={setEventLimit}
              onSampleRateChange={setSampleRate}
              onFastModeChange={setFastMode}
              onCacheSegmentsChange={setCacheSegments}
            />
          )}
          config={reportConfig}
          customConfig={reportGeometry}
          targetSummary={targetSummary}
          onSetup={() => { setRunSetupOpen(true); setExamplesOpen(false) }}
          onCompareCPUs={isEmbedMode ? undefined : openComparisonWorkspace}
          onOpenLab={isEmbedMode ? undefined : () => navigateProductArea('lab')}
          onSplit={copy || isEmbedMode ? undefined : splitEditor}
          secondary={showB}
          comparison={copy && (
            <>
              <ReportSwitch side={side} select={setSide}
                a={{ config, optLevel, customConfig, error: !!primary.error }}
                b={{ config: copy.config, optLevel: copy.optLevel, customConfig: copy.customConfig, error: !!secondary.error }} />
              {paired ? <PairResults {...paired} /> : !isLoading && !error && (
                <p className="pair-hint" role="status">{primary.error || secondary.error
                  ? `Check the error in report ${primary.error ? 'A' : 'B'}.`
                  : 'Run both to compare results.'}</p>
              )}
            </>
          )}
          isMobile={isMobile}
          mobilePane={mobilePane}
        />
      </main>}

    </div>
  )
}

export default App
