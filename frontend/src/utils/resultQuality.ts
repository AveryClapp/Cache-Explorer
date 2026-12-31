import type { CacheResult, HardwareExperimentResult, ExperimentSummaryRow } from '../types'

export function executionMetrics(result?: CacheResult) {
  const engine = result?.subsystems?.execution ?? result?.execution
  return {
    ipc: engine?.available ? engine.pipeline?.ipc : undefined,
    mispredicts: engine?.available ? engine.branchPrediction?.mispredictions : undefined,
  }
}

export function coverageIssue(result?: CacheResult | null) {
  if (!result || 'error' in result) return 'Failed'
  const trace = result.traceCompleteness
  const fidelity = result.provenance?.fidelity
  if (trace?.countMismatch || trace?.endMarker === false || fidelity?.trace === 'incomplete') return 'Incomplete'
  if (result.events === 0) return 'Empty'
  if (trace?.limitReached || fidelity?.trace === 'limited') return 'Limited'
  if (fidelity?.sampleRate && fidelity.sampleRate > 1) return 'Sampled'
  if (fidelity?.trace === 'sampled') return 'Sampled'
  if (fidelity && fidelity.trace !== 'full') return 'Unverified'
  return null
}

export function canCompare(result: CacheResult | undefined, cycles?: number | null) {
  return !coverageIssue(result) && !result?.provenance?.fidelity.cacheSegments &&
    typeof cycles === 'number' && Number.isFinite(cycles) && cycles > 0
}

export function assessExperiment(result: HardwareExperimentResult, configs: string[]) {
  const variants = Object.keys(result.variants)
  const winners: ExperimentSummaryRow[] = []
  const comparable = new Set<string>()
  const totals = new Map(variants.map(name => [name, 0]))
  for (const config of configs) {
    const rows = result.summary.filter(row => row.config === config)
    if (rows.length !== variants.length || variants.length < 2 ||
        new Set(rows.map(row => row.variant)).size !== variants.length ||
        !rows.every(row => canCompare(result.variants[row.variant]?.configs[config], row.estimatedCycles))) continue
    comparable.add(config)
    for (const row of rows) totals.set(row.variant, totals.get(row.variant)! + row.estimatedCycles!)
    rows.sort((a, b) => a.estimatedCycles! - b.estimatedCycles!)
    if (rows[0].estimatedCycles !== rows[1].estimatedCycles) winners.push(rows[0])
  }
  const complete = configs.length > 0 && comparable.size === configs.length && !result.failures?.length
  const ranked = [...totals].sort((a, b) => a[1] - b[1])
  const overall = complete && ranked.length > 1 && ranked[0][1] !== ranked[1][1]
    ? { variant: ranked[0][0], cycles: ranked[0][1] } : null
  return { winners, overall, comparable, complete }
}

// The same "estimated cycles" number the bottleneck card shows, so the two
// panels never disagree.
export function estimatedCycles(result: CacheResult): number | null {
  return result.summary?.estimatedCycles
    ?? (result.subsystems?.execution ?? result.execution)?.pipeline?.cycles
    ?? null
}

export function l1Misses(result: CacheResult) {
  return (result.levels.l1d || result.levels.l1)?.misses ?? 0
}

export function memoryMisses(result: CacheResult) {
  const l3 = result.levels.l3
  return (result.cacheConfig?.l3?.sizeKB ?? 0) > 0 && l3 ? l3.misses : result.levels.l2.misses
}
