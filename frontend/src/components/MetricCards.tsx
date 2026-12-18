import { formatPercent } from '../utils/formatting'
import type { CacheResult, CacheStats } from '../types'

interface MetricCardsProps {
  result: CacheResult
  baselineResult?: CacheResult | null
  diffMode: boolean
}

// A low hit rate only matters when the level sees real traffic: L2 at 0% on
// 500 accesses out of 66K is noise. Lower levels are flagged when their misses
// reach 2% of all memory accesses.
function isConcerning(level: 'L1' | 'L2' | 'L3', stats: CacheStats, totalAccesses: number) {
  if (level === 'L1') return stats.hitRate < 0.9
  return stats.hitRate < 0.8 && totalAccesses > 0 && stats.misses / totalAccesses >= 0.02
}

// In a comparison, a level's hit rate can fall while its traffic (and cost)
// falls too, so the delta is shown as the change in misses: fewer is better.
function LevelRate({
  label,
  stats,
  baseline,
  totalAccesses,
}: {
  label: 'L1' | 'L2' | 'L3'
  stats: CacheStats
  baseline?: CacheStats | null
  totalAccesses: number
}) {
  const accesses = stats.hits + stats.misses
  const missDelta = baseline ? stats.misses - baseline.misses : 0
  return (
    <div
      className={`level-rate${accesses && isConcerning(label, stats, totalAccesses) ? ' concerning' : ''}`}
      title={`${stats.misses.toLocaleString()} misses of ${accesses.toLocaleString()} accesses`}
    >
      <dt>{label} hit rate</dt>
      <dd className="level-rate-value">{accesses ? formatPercent(stats.hitRate) : '—'}</dd>
      <dd className="level-rate-detail">
        <span>{stats.misses.toLocaleString()} misses</span>
        <span>{accesses.toLocaleString()} accesses</span>
        {baseline && missDelta !== 0 && (
          <span className={`level-rate-delta ${missDelta < 0 ? 'positive' : 'negative'}`}>
            {missDelta > 0 ? '+' : '−'}{Math.abs(missDelta).toLocaleString()}
          </span>
        )}
      </dd>
    </div>
  )
}

export function MetricCards({ result, baselineResult, diffMode }: MetricCardsProps) {
  const baseline = diffMode ? baselineResult : null
  const l1 = result.levels.l1d || result.levels.l1!
  const hasL3 = (result.cacheConfig?.l3?.sizeKB ?? 1) > 0
  const totalAccesses = l1.hits + l1.misses

  return (
    <dl className="level-rates">
      <LevelRate label="L1" stats={l1} totalAccesses={totalAccesses} baseline={baseline ? baseline.levels.l1d || baseline.levels.l1 : null} />
      <LevelRate label="L2" stats={result.levels.l2} totalAccesses={totalAccesses} baseline={baseline?.levels.l2} />
      {hasL3 && <LevelRate label="L3" stats={result.levels.l3} totalAccesses={totalAccesses} baseline={baseline?.levels.l3} />}
    </dl>
  )
}
