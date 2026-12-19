import type { TimingStats } from '../types'
import { formatNumericDelta } from '../utils/formatting'

interface TimingDisplayProps {
  timing: TimingStats
  baselineTiming?: TimingStats | null
  diffMode?: boolean
}

export function TimingDisplay({ timing, baselineTiming, diffMode }: TimingDisplayProps) {
  const { breakdown, totalCycles, avgLatency } = timing
  const segments = [
    { key: 'l1', label: 'L1', cycles: breakdown.l1HitCycles },
    { key: 'l2', label: 'L2', cycles: breakdown.l2HitCycles },
    { key: 'l3', label: 'L3', cycles: breakdown.l3HitCycles },
    { key: 'mem', label: 'Memory', cycles: breakdown.memoryCycles },
    { key: 'tlb', label: 'TLB', cycles: breakdown.tlbMissCycles },
  ].filter(segment => segment.cycles > 0)
  const total = segments.reduce((sum, segment) => sum + segment.cycles, 0)

  const cyclesDelta = diffMode && baselineTiming ? formatNumericDelta(totalCycles, baselineTiming.totalCycles) : null

  return (
    <div className="timing-display">
      <div className="timing-header">
        <span className="timing-label">Summed access latency</span>
        <span className="timing-value">
          {totalCycles.toLocaleString()}
          {cyclesDelta && (
            <span className={`timing-delta ${cyclesDelta.isNeutral ? 'neutral' : cyclesDelta.isWorse ? 'worse' : 'better'}`}>
              {cyclesDelta.text}
            </span>
          )}
        </span>
        <span className="timing-unit" title="Latency of every access added up, before out-of-order overlap. Not the estimated run time.">cycles before overlap · {avgLatency.toFixed(1)} per access</span>
      </div>
      <div className="timing-bar">
        {segments.map(({ key, label, cycles }) => (
          <div key={key} className={`timing-segment ${key}`} style={{ width: `${cycles / total * 100}%` }}
            title={`${label}: ${cycles.toLocaleString()} cycles`} />
        ))}
      </div>
      <div className="timing-legend">
        {segments.map(({ key, label, cycles }) => (
          <span key={key} className="timing-legend-item">
            <span className={`timing-dot ${key}`} />{label} {(cycles / total * 100).toFixed(0)}%
          </span>
        ))}
      </div>
    </div>
  )
}
