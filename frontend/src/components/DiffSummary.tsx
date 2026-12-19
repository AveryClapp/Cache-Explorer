import { formatRelativeChange } from '../utils/formatting'
import { canCompare, estimatedCycles, l1Misses, memoryMisses } from '../utils/resultQuality'
import type { CacheResult } from '../types'

interface DiffSummaryProps {
  result: CacheResult
  baselineResult: CacheResult
  baselineConfig?: string | null
}

function Row({ label, current, baseline }: { label: string; current: number | null; baseline: number | null }) {
  if (current == null || baseline == null) return null
  const diff = current - baseline
  const tone = diff === 0 ? 'same' : diff < 0 ? 'better' : 'worse'
  return (
    <tr>
      <th scope="row">{label}</th>
      <td>{baseline.toLocaleString()}</td>
      <td>{current.toLocaleString()}</td>
      <td className={`diff-change ${tone}`}>
        {diff === 0 ? '0%' : baseline === 0 ? `+${diff.toLocaleString()}` : formatRelativeChange(diff / baseline)}
      </td>
    </tr>
  )
}

export function DiffSummary({ result, baselineResult, baselineConfig }: DiffSummaryProps) {
  const configMismatch = baselineConfig && result.config && result.config !== baselineConfig
  const cyclesCur = estimatedCycles(result)
  const cyclesBase = estimatedCycles(baselineResult)
  if (!canCompare(result, cyclesCur) || !canCompare(baselineResult, cyclesBase)) {
    return <p className="diff-config-warning">Comparison unavailable. Both runs need a complete, unsampled trace and an execution estimate.</p>
  }
  const cyclesDiff = (cyclesCur! - cyclesBase!) / cyclesBase! * 100
  const improved = cyclesDiff < -2
  const degraded = cyclesDiff > 2

  return (
    <section className="diff-summary" aria-label="Compared with baseline">
      <h3 className={improved ? 'better' : degraded ? 'worse' : undefined}>
        {improved ? 'Fewer estimated cycles' : degraded ? 'More estimated cycles' : 'About the same as baseline'}
      </h3>
      {configMismatch && (
        <p className="diff-config-warning">CPU profile changed ({baselineConfig} → {result.config}). Differences include the hardware change.</p>
      )}
      <table aria-label="Change from baseline">
        <thead>
          <tr><th scope="col">Metric</th><th scope="col">Baseline</th><th scope="col">Current</th><th scope="col">Change</th></tr>
        </thead>
        <tbody>
          <Row label="Estimated cycles" current={cyclesCur} baseline={cyclesBase} />
          <Row label="L1 data misses" current={l1Misses(result)} baseline={l1Misses(baselineResult)} />
          <Row label="Misses to memory" current={memoryMisses(result)} baseline={memoryMisses(baselineResult)} />
        </tbody>
      </table>
    </section>
  )
}
