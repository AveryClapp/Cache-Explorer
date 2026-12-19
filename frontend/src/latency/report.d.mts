export const MAX_BYTES: number
export const HEADER: string
export const PERCENTILES: readonly ['p50', 'p95', 'p99', 'p99.9', 'max']
export type Percentile = typeof PERCENTILES[number]
interface Timing { baseline: number; candidate: number; delta: number }
interface Distribution {
  count: number
  metrics: Record<Percentile, (Timing & { pairedDelta: number; aboveRank: number }) | null>
}
export interface LatencyReport {
  schemaVersion: 1
  kind: 'paired-latency'
  unit: 'ns'
  method: 'nearest-rank'
  sha256: string
  metadata: (Record<'baseline' | 'candidate' | 'workload' | 'clock' | 'boundary' | 'host' | 'order' | 'build' | 'concurrency', string>
    & Record<'runs' | 'eventsPerRun' | 'warmup', number>) | null
  failures: { baseline: number; candidate: number; pairs: number }
  totalPairs: number
  pooled: Distribution
  runs: (Distribution & { failedPairs: number; exceeded?: number; budgetNs?: number })[]
  slower: number
  equal: number
  worst: (Timing & { run: number; event: number })[]
}
export function analyzeLatency(bytes: Uint8Array, budgetNs?: number): Promise<LatencyReport>
export function evaluateBudget(report: LatencyReport, metric: Percentile, budgetNs?: number, maxRegressionBps?: number, evidence?: 'empirical' | 'iid' | 'runs'): {
  evidence: 'empirical' | 'iid' | 'runs'
  metric: Percentile
  budgetNs: number | null
  maxRegressionBps: number | null
  status: 'insufficient' | 'pass' | 'fail'
  reason?: string
  violations: { run: number; overBudget: boolean; regression: boolean }[]
}
