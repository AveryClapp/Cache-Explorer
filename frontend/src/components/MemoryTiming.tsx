import { TimingDisplay } from './TimingDisplay'
import { formatNumericDelta } from '../utils/formatting'
import type { CacheResult } from '../types'

interface MemoryTimingProps {
  result: CacheResult
  baselineResult?: CacheResult | null
  diffMode: boolean
}

export function MemoryTiming({ result, baselineResult, diffMode }: MemoryTimingProps) {
  const compareTiming = diffMode && !baselineResult?.provenance?.fidelity.cacheSegments && !result.provenance?.fidelity.cacheSegments
  const hasL3 = (result.cacheConfig?.l3?.sizeKB ?? 0) > 0
  const dramAccesses = hasL3 ? result.levels.l3.misses : result.levels.l2.misses
  const baselineDram = baselineResult
    ? ((baselineResult.cacheConfig?.l3?.sizeKB ?? 0) > 0
        ? baselineResult.levels.l3?.misses
        : baselineResult.levels.l2?.misses)
    : null
  const dramDelta = compareTiming && baselineDram != null ? formatNumericDelta(dramAccesses, baselineDram) : null

  return (
    <>
      <div className="stat-row">
        <span>DRAM accesses</span>
        <span>{dramAccesses.toLocaleString()}
          {dramDelta && !dramDelta.isNeutral && (
            <span className={`timing-delta ${dramDelta.isWorse ? 'worse' : 'better'}`}>{dramDelta.text}</span>
          )}
        </span>
      </div>
      {!!result.coherence?.peerFills && (
        <p>Latency unavailable. The model does not estimate transfer time between cores.</p>
      )}
      {result.timing && !result.provenance?.fidelity.cacheSegments && (
        <TimingDisplay
          timing={result.timing}
          baselineTiming={baselineResult?.timing}
          diffMode={compareTiming}
        />
      )}
    </>
  )
}
