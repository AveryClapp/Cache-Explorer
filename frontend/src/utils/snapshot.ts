import type { CacheResult } from '../types'
import { canCompare, coverageIssue, estimatedCycles, executionMetrics, l1Misses, memoryMisses } from '../utils/resultQuality'

export type Snapshot = { label: string; setup: string; quality: string; values: (number | null)[] }

export function snapshot(result: CacheResult, label: string, setup: string): Snapshot {
  const cycles = estimatedCycles(result)
  const engine = executionMetrics(result)
  const rate = (result.levels.l1d ?? result.levels.l1)?.hitRate
  const quality = coverageIssue(result) || (canCompare(result, cycles) ? 'Modeled' : 'No estimate')
  return { label, setup, quality, values: [cycles, rate == null ? null : rate * 100,
    l1Misses(result), memoryMisses(result), engine.ipc ?? null, engine.mispredicts ?? null] }
}
