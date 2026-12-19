import { lazy, Suspense, useState } from 'react'
import { formatPercent } from '../utils/formatting'
import type { CacheResult, CacheStats } from '../types'

const CacheStack = lazy(() => import('./CacheStack').then(m => ({ default: m.CacheStack })))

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
    <tr className={accesses && isConcerning(label, stats, totalAccesses) ? 'concerning' : undefined}>
      <th scope="row" className={`tier-${Number(label[1]) - 1}`}>{label}</th>
      <td>{accesses.toLocaleString()}</td>
      <td>
        {stats.misses.toLocaleString()}
        {missDelta !== 0 && (
          <span className={`level-rate-delta ${missDelta < 0 ? 'positive' : 'negative'}`} title="Change in misses from baseline">
            {missDelta > 0 ? '+' : '−'}{Math.abs(missDelta).toLocaleString()}
          </span>
        )}
      </td>
      <td>
        {accesses > 0 && <span className="hit-track" aria-hidden="true"><span style={{ width: `${stats.hitRate * 100}%` }} /></span>}
        <span className="rate-value">{accesses ? formatPercent(stats.hitRate) : '—'}</span>
      </td>
    </tr>
  )
}

export function MetricCards({ result, baselineResult, diffMode }: MetricCardsProps) {
  const [expanded, setExpanded] = useState(false)
  const baseline = diffMode ? baselineResult : null
  const l1 = result.levels.l1d || result.levels.l1!
  const hasL3 = (result.cacheConfig?.l3?.sizeKB ?? 1) > 0
  const totalAccesses = l1.hits + l1.misses

  const levels = (['l1d', 'l2', 'l3'] as const).flatMap(key => {
    const config = result.cacheConfig?.[key]
    return config?.sizeKB ? [{ ...config, associativity: config.assoc,
      misses: (key === 'l1d' ? l1 : result.levels[key])?.misses }] : []
  })

  return (
    <section className="cache-traffic">
      <div className="target-heading">
        <h3>Cache traffic</h3>
        {levels.length > 0 && (
          <button className="text-action" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? 'Hide hierarchy' : 'Show hierarchy'}
          </button>
        )}
      </div>
      {expanded && <Suspense fallback={null}><CacheStack levels={levels} /></Suspense>}
      <table className="level-rates" aria-label="Cache traffic">
        <thead>
          <tr><th>Cache</th><th>Accesses</th><th>Misses</th><th>Hit rate</th></tr>
        </thead>
        <tbody>
          <LevelRate label="L1" stats={l1} totalAccesses={totalAccesses} baseline={baseline ? baseline.levels.l1d || baseline.levels.l1 : null} />
          <LevelRate label="L2" stats={result.levels.l2} totalAccesses={totalAccesses} baseline={baseline?.levels.l2} />
          {hasL3 && <LevelRate label="L3" stats={result.levels.l3} totalAccesses={totalAccesses} baseline={baseline?.levels.l3} />}
        </tbody>
      </table>
    </section>
  )
}
