// Cache Explorer Type Definitions
// Single source of truth for all TypeScript interfaces

// =============================================================================
// CACHE STATISTICS
// =============================================================================

export interface CacheStats {
  hits: number
  misses: number
  hitRate: number
  writebacks: number
  // 3C miss classification (only available when fast mode is disabled)
  compulsory?: number  // Cold misses - first access ever
  capacity?: number    // Working set exceeds cache size
  conflict?: number    // Limited associativity caused eviction
}

export interface TLBStats {
  hits: number
  misses: number
  hitRate: number
}

export interface TLBHierarchyStats {
  dtlb: TLBStats
  itlb: TLBStats
}

export interface CoherenceStats {
  invalidations: number
  modifiedForwards?: number
  peerFills?: number
  falseSharingEvents: number
  falseSharingLimited?: boolean
}

export interface PrefetchStats {
  policy: string
  degree: number
  issued: number
  useful: number
  accuracy: number
}

// =============================================================================
// ADVANCED INSTRUMENTATION STATS
// =============================================================================

export interface SoftwarePrefetchStats {
  issued: number
  useful: number
  accuracy: number
}

export interface VectorStats {
  loads: number
  stores: number
  bytesLoaded: number
  bytesStored: number
  crossLineAccesses: number
}

export interface AtomicStats {
  loads: number
  stores: number
  rmw: number
  cmpxchg: number
}

export interface MemoryIntrinsicStats {
  memcpyCount: number
  memcpyBytes: number
  memsetCount: number
  memsetBytes: number
  memmoveCount: number
  memmoveBytes: number
}

export interface AdvancedStats {
  softwarePrefetch?: SoftwarePrefetchStats
  vector?: VectorStats
  atomic?: AtomicStats
  memoryIntrinsics?: MemoryIntrinsicStats
}

// =============================================================================
// HARDWARE PROFILE
// =============================================================================

export interface HardwareProfile {
  id: string
  aliases?: string[]
  displayName: string
  vendor: string
  architecture: string
  class: string
  modelConfidence: string
  labOverrides?: Record<string, string>
  modelCoverage?: Record<string, string>
  modelContract?: HardwareModelContract
  validation?: {
    source: string
    confidence: string
    caveats: string[]
  }
  notes?: string
  details?: HardwareProfileDetails
}

export interface EnvironmentHealth {
  status: 'healthy' | 'degraded' | 'unhealthy' | string
  sandbox?: 'enabled' | 'disabled' | string
  mode?: 'production' | 'development' | string
  version?: string
  checks?: Record<string, 'ok' | 'error' | string>
  database?: string
  uptime?: number
  timestamp?: string
}

export type HardwareModelStatus =
  | 'calibrated'
  | 'modeled'
  | 'estimated'
  | 'conditional'
  | 'metadata-only'
  | 'unsupported'
  | string

export interface HardwareModelStatusTerm {
  label: string
  description: string
}

export interface HardwareModelContractField {
  subsystem: string
  status: HardwareModelStatus
  drivesSimulation: boolean
  resultSurface: string[]
  description: string
  caveats?: string[]
}

export interface HardwareModelContract {
  version: number
  statusTerms: Record<string, HardwareModelStatusTerm>
  fields: Record<string, HardwareModelContractField>
}

export interface HardwareProfileCacheLevel {
  sizeKB: number
  associativity: number
  lineSize: number
  sets: number
  replacement: string
  writePolicy: string
}

export interface HardwareProfileDetails {
  cache: {
    inclusion: string
    effectiveInclusion?: string
    levels: {
      l1d: HardwareProfileCacheLevel
      l1i: HardwareProfileCacheLevel
      l2: HardwareProfileCacheLevel
      l3: HardwareProfileCacheLevel
    }
  }
  tlb: {
    dtlb: { entries: number; associativity: number; pageSize: number }
    itlb: { entries: number; associativity: number; pageSize: number }
  }
  prefetch: {
    activePolicy: string
    activeDegree: number
    l1Stream: boolean
    l1Stride: boolean
    l1Degree: number
    l2Stream: boolean
    l2Adjacent: boolean
    l2Degree: number
    l2Streams: number
    l2MaxDistance: number
    l3Prefetch: boolean
    pointerPrefetch: boolean
    dynamicDegree: boolean
  }
  executionCore: {
    model: string
    issueWidth: number
    robSize: number
    hideableCycles: number
    branchMispredictPenalty: number
    branchPredictor: string
    branchPredictorEntries: number
    vectorBits?: number
    vectorIsa?: string
    loadPorts?: number
    storePorts?: number
    integerPipelines?: number
    fpPipelines?: number
  }
  memory: {
    l1HitCycles: number
    l2HitCycles: number
    l3HitCycles: number
    dramCycles: number
    tlbMissPenaltyCycles: number
    l1BandwidthBytesPerCycle?: number
    l2BandwidthBytesPerCycle?: number
    l3BandwidthBytesPerCycle?: number
    dramBandwidthGBs?: number
    maxMemoryLevelParallelism?: number
    assumedMlp?: number
    assumedBandwidthBytesPerCycle?: number
  }
  topology: {
    activeCores: number
    l1Scope: string
    l2Scope: string
    l3Scope: string
    coherence: string
  }
}

// =============================================================================
// EXECUTION ENGINE STATS
// =============================================================================

export interface PipelineBreakdown {
  baseCycles: number
  frontendStallCycles: number
  l2StallCycles: number
  l3StallCycles: number
  dramStallCycles: number
  branchStallCycles: number
  memoryStallCycles: number
}

export interface PipelineExecutionStats {
  instructions: number
  cycles: number
  ipc: number
  cpi: number
  breakdown: PipelineBreakdown
}

export interface HotBranch {
  file: string
  line: number
  total: number
  mispredictions: number
  mispredictionRate: number
}

export interface BranchPredictionStats {
  total: number
  correct: number
  mispredictions: number
  accuracy: number
  mispredictionRate: number
  hotBranches: HotBranch[]
}

export interface ExecutionStats {
  available: boolean
  model?: 'estimated'
  reason?: string
  pipeline?: PipelineExecutionStats
  branchPrediction?: BranchPredictionStats
}

export interface BottleneckSummary {
  primaryBottleneck: 'memory' | 'branch' | 'frontend' | 'cache' | 'balanced' | string
  estimatedCycles: number
  bottleneckShare: number
  confidence: 'high' | 'medium' | 'low' | string
  reason: string
  topSource: {
    file: string
    line: number
    subsystem: string
    cycles: number
  } | null
}

export interface SourceAnnotation {
  subsystem: 'memory' | 'branch' | 'frontend' | 'cache' | string
  severity: 'high' | 'medium' | 'low' | string
  file: string
  line: number
  label: string
  detail: string
  metrics: {
    cycles: number
    totalSourceStallCycles?: number
    share: number
    misses: number
    branchMispredictions: number
  }
}

export interface HardwareSubsystems {
  execution?: ExecutionStats
  memorySystem?: MemorySystemEvidence
  cacheEvidence?: CacheEvidence
  topology?: TopologyEvidence
}

export interface MemorySystemEvidence {
  available: boolean; reason?: string; model?: string
  demandAccesses?: number; dramDemandFills?: number; dramDemandFillBytes?: number
  assumedMlp?: number; assumedBandwidthBytesPerCycle?: number; bandwidthServiceCycles?: number
  loadFills?: number; storeFills?: number; pressureWithoutDramStalls?: number | null
  pressureAvailable?: boolean; bandwidthPressure?: number | null
  saturationWarning?: boolean; classification?: string; caveats?: string[]
}
export interface CacheEvidenceLine {
  transitions?: number[]
  recentTransitions?: number[]
  intervalMisses?: number[]
  file: string; line: number; accesses: number; misses: number; dramFills: number; tlbMisses: number
  compulsory: number; capacity: number; conflict: number; unclassified: number
  sample: { address: string; set: number; tag: string; hitLevel: number; missClass: string; prefetched: boolean
    strideBytes: number | null; reuseGapAccesses: number | null
    competitor: { address: string; file: string; line: number } | null }
}
export interface CacheEvidence {
  touchSources?: { file: string; line: number }[]
  trailingCycles?: number
  windows?: { accesses: number; misses: number; fills: number; touches: number[]; dirtyL1?: number; lastSource?: (number | null)[]; resident?: number[]; ways?: number[][]; endCycles?: number }[]
  addresses?: string[]
  available: boolean; reason?: string; model?: string; lineSize?: number
  omittedSourceAccesses?: number; coverage?: string; caveats?: string[]; lines?: CacheEvidenceLine[]
}
export interface TopologyEvidence {
  contention?: { address: string; invalidatingWrites: number; accesses: number; byCore: number[]; invalidatedCopies?: number; invalidatedCopiesByWriter?: number[] }[]
  available: boolean; reason?: string; activeCores?: number; l1Scope?: string; l2Scope?: string; l3Scope?: string
  threadMapping?: string; caveats?: string[]; observedEvents?: number; omittedEvents?: number
  events?: { sequence: number; type: string; address: string; sourceCore: number; targetCore: number; targetBefore?: string; targetAfter?: string }[]
}

// =============================================================================
// TIMING STATS
// =============================================================================

export interface TimingBreakdown {
  l1HitCycles: number
  l2HitCycles: number
  l3HitCycles: number
  memoryCycles: number
  tlbMissCycles: number
}

export interface LatencyConfig {
  l1Hit: number
  l2Hit: number
  l3Hit: number
  memory: number
  tlbMissPenalty: number
}

export interface TimingStats {
  totalCycles: number
  avgLatency: number
  breakdown: TimingBreakdown
  latencyConfig: LatencyConfig
}

// =============================================================================
// HOT LINES & FALSE SHARING
// =============================================================================

export interface HotLine {
  file: string
  line: number
  hits: number
  /** L1 misses */
  misses: number
  missRate: number
  /** Accesses that missed every cache level */
  memoryMisses?: number
  /** Estimated stall cycles; absent when the execution model is off */
  stallCycles?: number
  branchMispredictions?: number
  threads?: number
}

export interface FalseSharingAccess {
  threadId: number
  offset: number
  isWrite: boolean
  file: string
  line: number
  count: number
}

// Streaming frames contain counts only. Batch output adds thread samples.
export type FalseSharingEvent = { addr: string; accesses: number } | {
  cacheLineAddr: string
  accessCount: number
  accesses: FalseSharingAccess[]
}

// =============================================================================
// CACHE CONFIGURATION
// =============================================================================

export interface CacheLevelConfig {
  sizeKB: number
  assoc: number
  lineSize: number
  sets: number
}

export interface CacheConfig {
  l1d: CacheLevelConfig
  l1i: CacheLevelConfig
  l2: CacheLevelConfig
  l3: CacheLevelConfig
}

export interface CustomCacheConfig {
  l1Size: number
  l1Assoc: number
  lineSize: number
  l2Size: number
  l2Assoc: number
  l3Size: number
  l3Assoc: number
}

// =============================================================================
// CACHE STATE (FOR VISUALIZATION)
// =============================================================================

export interface CacheLineState {
  s: number      // set
  w: number      // way
  v: number      // valid (0 or 1)
  t?: string     // tag (hex string)
  st?: string    // state: M, E, S, I
}

export interface CoreCacheState {
  core: number
  sets: number
  ways: number
  lines: CacheLineState[]
}

export interface CacheState {
  l1d: CoreCacheState[]
}

export interface ResultToolchainBinary {
  path?: string
  exists?: boolean
  sizeBytes?: number
  mtimeMs?: number
  sha256?: string
}

export interface ResultToolchain {
  cacheExplorer?: {
    cli?: string
    projectRoot?: string
    git?: {
      commit?: string
      dirty?: boolean
    }
  }
  compiler?: {
    command?: string
    path?: string
    version?: string
    optLevel?: string
    defines?: string[]
    includes?: string[]
  }
  instrumentationPass?: ResultToolchainBinary
  runtime?: ResultToolchainBinary
  simulator?: ResultToolchainBinary
}

export interface ResultSourceProvenance {
  path?: string
  language?: string
  config?: string
  configs?: string[]
  variants?: string[]
  optLevel?: string
  defines?: string[]
  includes?: string[]
}

export interface ResultProvenance {
  resultKind: string
  executor: 'sandbox' | 'direct-dev' | string
  cached?: boolean
  hardwareProfile?: {
    id: string
    displayName: string
    modelConfidence: string
    validationConfidence: string
  }
  configs?: string[]
  variants?: string[]
  fidelity: {
    trace: 'full' | 'sampled' | string
    sampleRate: number
    eventLimit?: number
    eventLimits?: number[]
    fastMode: boolean
    cacheSegments: boolean
    prefetch: string
    requestedPrefetch?: string
    prefetchDegree?: number
  }
  source?: ResultSourceProvenance
  toolchain?: ResultToolchain
  caveats: string[]
}

// =============================================================================
// ANALYSIS RESULTS
// =============================================================================

export interface CacheResult {
  config: string
  provenance?: ResultProvenance
  profile?: HardwareProfile
  summary?: BottleneckSummary
  sourceAnnotations?: SourceAnnotation[]
  subsystems?: HardwareSubsystems
  events: number
  multicore?: boolean
  cores?: number
  threads?: number
  cacheConfig?: CacheConfig
  levels: {
    l1?: CacheStats
    l1d?: CacheStats
    l1i?: CacheStats
    l2: CacheStats
    l3: CacheStats
  }
  coherence?: CoherenceStats
  hotLines: HotLine[]
  falseSharing?: FalseSharingEvent[]
  suggestions?: OptimizationSuggestion[]
  prefetch?: PrefetchStats
  cacheState?: CacheState
  tlb?: TLBHierarchyStats
  timing?: TimingStats
  advancedStats?: AdvancedStats
  execution?: ExecutionStats
  traceCompleteness?: TraceCompleteness
}

// Reported only for LLVM-runtime traces (cache-sim --expect-trace-end).
export interface TraceCompleteness {
  // False when the program crashed or was killed before the runtime wrote
  // its end-of-trace trailer; results cover only the events traced so far.
  endMarker: boolean
  // True when the event limit cut the trace off.
  limitReached: boolean
  countMismatch?: boolean
  eventsEmitted: number
  eventsObserved: number
}

export interface ExperimentHitRates {
  l1d?: number | null
  l2?: number | null
  l3?: number | null
}

export interface ExperimentSummaryRow {
  variant: string
  variantSpec: string
  config: string
  profile?: HardwareProfile
  primaryBottleneck: string
  estimatedCycles: number | null
  cycleDelta: number | null
  cycleDeltaPercent: number | null
  confidence?: string
  bottleneckShare?: number | null
  topSource?: {
    file: string
    line: number
    subsystem?: string
  } | null
  hitRates?: ExperimentHitRates
  events?: number
}

export interface HardwareExperimentResult {
  failures?: { variant: string; config: string; type: string }[]
  source: string
  baselineVariant: string
  provenance?: ResultProvenance
  summary: ExperimentSummaryRow[]
  variants: Record<string, {
    source: string
    summary: unknown[]
    configs: Record<string, CacheResult>
  }>
}

export interface WorkloadVariant {
  id: string
  example?: string
  optLevel?: string
  config?: string
  limit?: number
  prefetch?: string
  defines?: string[]
}

export interface WorkloadRelationship {
  metric: string
  relationship: string
  lastObserved?: Record<string, number>
}

export interface WorkloadFileIdentity {
  path: string
  exists: boolean
  sizeBytes?: number
  mtimeMs?: number
  sha256?: string
  error?: string
}

export interface WorkloadIdentity {
  manifestPath: string
  manifestSha256: string
  sourceFiles: Record<string, WorkloadFileIdentity>
}

export interface WorkloadSnapshot {
  sources?: Record<string, string>
  id: string
  description: string
  identity?: WorkloadIdentity
  stress?: boolean
  tags?: string[]
  example: string
  language?: Language
  optLevel?: string
  config: string
  limit?: number
  prefetch?: string
  variants: WorkloadVariant[]
  expectedRelationships: WorkloadRelationship[]
}

export interface WorkloadVerificationCheck {
  metric: string
  relationship: string
  leftVariant: string
  rightVariant: string
  operator: string
  leftValue?: number
  rightValue?: number
  passed: boolean
  error?: string
}

export interface WorkloadVerificationRun {
  ok: boolean
  durationMs: number
  timeout?: boolean
  error?: string
  summary?: {
    events?: number
    estimatedCycles?: number
    primaryBottleneck?: string
    hitRates?: ExperimentHitRates
  }
  provenance?: ResultProvenance
}

export interface WorkloadVerificationResult {
  id: string
  description: string
  identity?: WorkloadIdentity
  ok: boolean
  durationMs: number
  variants: Record<string, WorkloadVerificationRun>
  checks: WorkloadVerificationCheck[]
}

export interface WorkloadVerificationResponse {
  ok: boolean
  summary: {
    ok: boolean
    workloads: number
    passed: number
    failed: number
    durationMs: number
  }
  workloads: WorkloadVerificationResult[]
}

export interface WorkloadHistoryGit {
  sha?: string | null
  ref?: string | null
  runId?: string | null
}

export interface WorkloadHistoryFile {
  file: string
  generatedAt?: string
  ok?: boolean
  passed?: number
  failed?: number
  durationMs?: number
  git?: WorkloadHistoryGit
}

export interface WorkloadHistoryLatest {
  file: string
  generatedAt?: string
  git?: WorkloadHistoryGit
  summary?: {
    ok?: boolean
    workloads?: number
    passed?: number
    failed?: number
    durationMs?: number
  }
}

export interface WorkloadHistoryFailure {
  workload: string
  metric: string
  relationship: string
  leftValue?: number
  rightValue?: number
}

export interface WorkloadHistorySlowWorkload {
  id: string
  ok: boolean
  durationMs: number
  checks: number
  variants: number
}

export interface WorkloadHistoryDurationDelta {
  id: string
  durationMs: number
  previousDurationMs: number
  deltaMs: number
  deltaPct: number | null
}

export interface WorkloadHistoryResponse {
  available: boolean
  reason?: 'not_configured' | 'not_found' | string
  message?: string
  source?: 'local' | 'dashboard' | string
  path?: string
  url?: string
  files?: WorkloadHistoryFile[]
  latest?: WorkloadHistoryLatest | null
  failures?: WorkloadHistoryFailure[]
  slowestWorkloads?: WorkloadHistorySlowWorkload[]
  durationDeltas?: WorkloadHistoryDurationDelta[]
}

export interface ExperimentVariantSource {
  id: string
  code?: string
  files?: Array<{
    name: string
    code: string
    language: Language
    isMain?: boolean
  }>
  language?: Language
  optLevel?: string
  limit?: number
  prefetch?: string
  defines?: string[]
}

export interface OptimizationSuggestion {
  type: string
  severity: 'high' | 'medium' | 'low'
  location: string
  message: string
  fix: string
}

// =============================================================================
// ERROR HANDLING
// =============================================================================

export interface CompileError {
  file?: string
  line: number
  column: number
  severity: 'error' | 'warning'
  message: string
  suggestion?: string
  notes?: string[]
  sourceLine?: string
  caret?: string
}

export interface ErrorResult {
  type: 'compile_error' | 'linker_error' | 'runtime_error' | 'timeout' | 'unknown_error' | 'validation_error' | 'server_error' | 'rate_limit'
  errors?: CompileError[]
  summary?: string
  message?: string
  suggestion?: string
  retryAfter?: number
  raw?: string
  error?: string
}

// =============================================================================
// FILES & EDITOR
// =============================================================================

export type Language = 'c' | 'cpp' | 'zig' | 'rust'

export interface FileTab {
  id: string
  name: string
  code: string
  language: Language
  isMain?: boolean
}

export interface ExampleFile {
  name: string
  code: string
  language: Language
  isMain?: boolean
}

export interface Example {
  name: string
  code: string
  description: string
  language: Language
  files?: ExampleFile[]  // Optional multi-file support
}

// =============================================================================
// UI STATE
// =============================================================================

export type Stage = 'idle' | 'connecting' | 'preparing' | 'compiling' | 'running' | 'processing' | 'done'

export type Theme = 'dark' | 'light'

export type PrefetchPolicy = 'preset' | 'none' | 'next' | 'next-line' | 'stream' | 'stride' | 'adaptive' | 'intel'

export interface DefineEntry {
  name: string
  value: string
}

export interface ShareableFileState {
  name: string
  code: string
  language: Language
  isMain?: boolean
}

export interface ShareableState {
  code: string
  config: string
  optLevel: string
  language?: Language
  files?: ShareableFileState[]
  activeFileName?: string
  mainFileName?: string
  defines?: DefineEntry[]
  prefetchPolicy?: PrefetchPolicy
  selectedCompiler?: string
  sampleRate?: number
  eventLimit?: number
  fastMode?: boolean
  cacheSegments?: boolean
  customConfig?: CustomCacheConfig
  runHardwareConfigIds?: string[]
  experimentVariants?: string
  experimentVariantSources?: ExperimentVariantSource[]
  experimentVariantSourceLabel?: string
}

// =============================================================================
// UI COMPONENTS
// =============================================================================

export interface SelectOption {
  value: string
  label: string
  group?: string
  desc?: string
}

export interface Compiler {
  id: string
  name: string
  version: string
  major: number
  path: string
  source: string
  default?: boolean
}
