import type { CacheResult, FileTab, HotLine } from '../types'
import { canCompare, coverageIssue, estimatedCycles, executionMetrics, l1Misses, memoryMisses } from '../utils/resultQuality'

// Local-only. Keep separate from the serialized summary.
export type ReportSources = { files: FileTab[]; lines: HotLine[] }[]
export type Snapshot = { label: string; setup: string; quality: string; values: (number | null)[] }

export function snapshot(result: CacheResult, label: string, setup: string): Snapshot {
  const cycles = estimatedCycles(result)
  const engine = executionMetrics(result)
  const l1 = result.levels.l1d ?? result.levels.l1
  const rate = l1 && l1.hits + l1.misses > 0 ? l1.hitRate : null
  const fidelity = result.provenance?.fidelity
  if (fidelity?.prefetch === 'none') setup += ' · No prefetch'
  else if (fidelity?.prefetch) setup += ' · ' + fidelity.prefetch + (fidelity.prefetchDegree ? ' ×' + fidelity.prefetchDegree : '')
  if (result.cacheConfig && setup.startsWith('custom ')) {
    const { l1d, l2, l3 } = result.cacheConfig
    setup += ' · ' + [l1d, l2, l3].map(c => c?.sizeKB ? `${c.sizeKB}KiB/${c.assoc}w/${c.lineSize}B` : 'off').join(' · ')
  }
  const compiler = result.provenance?.toolchain?.compiler
  const version = compiler?.version?.match(/(?:clang|gcc|rustc|zig)(?: version)? [\d.]+/i)?.[0]
  if (version) setup += ' · ' + version
  if (fidelity) {
    setup += ' · 1:' + fidelity.sampleRate
    if (fidelity.eventLimit) setup += ' · cap ' + fidelity.eventLimit
  }
  const quality = coverageIssue(result) || (canCompare(result, cycles) ? 'Modeled' : 'No estimate')
  return { label, setup, quality, values: [cycles, rate == null ? null : rate * 100,
    l1Misses(result), memoryMisses(result), engine.ipc ?? null, engine.mispredicts ?? null] }
}
