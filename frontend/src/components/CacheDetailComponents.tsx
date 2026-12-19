import type { ReactNode } from 'react'
import type { CacheStats, TLBStats } from '../types'
import { formatPercent } from '../utils/formatting'

const categories = [
  ['compulsory', 'Cold'],
  ['capacity', 'Capacity'],
  ['conflict', 'Conflict'],
] as const

function MissBreakdown({ stats }: { stats: CacheStats }) {
  const counts = categories.map(([key, label]) => ({ key, label, value: stats[key] ?? 0 }))
  const total = counts.reduce((sum, item) => sum + item.value, 0)
  if (!total) return null
  const parts = counts.filter(item => item.value > 0).map(({ key, label, value }) => {
    const share = value / total * 100
    return { key, label, count: value.toLocaleString(), share, percent: `${share.toFixed(1)}%` }
  })
  return (
    <div className="level-3c">
      <div className="level-3c-header">Miss breakdown</div>
      <div className="level-3c-bar">
        {parts.map(({ key, label, count, share, percent }) => (
          <div key={key} className={`level-3c-segment ${key}`} style={{ width: `${share}%` }}
            title={`${label}: ${count} (${percent})`} />
        ))}
      </div>
      <div className="level-3c-details">
        {parts.map(({ key, label, count, percent }) => (
          <div key={key} className="level-3c-item">
            <span className={`dot ${key}`} />
            <span className="label">{label}</span>
            <span className="value">{count}</span>
            <span className="percent">{percent}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function Detail({ name, stats, tlb, children }: {
  name: string
  stats: TLBStats
  tlb?: boolean
  children?: ReactNode
}) {
  const tone = stats.hitRate > (tlb ? 0.95 : 0.9) ? 'good' : stats.hitRate > (tlb ? 0.85 : 0.7) ? 'ok' : 'bad'
  return (
    <div className={tlb ? 'level-detail tlb-detail' : 'level-detail'}>
      <div className="level-header">{name}</div>
      <div className="level-row"><span>Hits</span><span className="mono">{stats.hits.toLocaleString()}</span></div>
      <div className="level-row"><span>Misses</span><span className="mono">{stats.misses.toLocaleString()}</span></div>
      <div className="level-row"><span>Hit Rate</span><span className={`mono ${tone}`}>{formatPercent(stats.hitRate)}</span></div>
      {children}
    </div>
  )
}

export function LevelDetail({ name, stats }: { name: string, stats: CacheStats }) {
  return <Detail name={name} stats={stats}><MissBreakdown stats={stats} /></Detail>
}

export function TLBDetail({ name, stats }: { name: string, stats: TLBStats }) {
  return stats.hits + stats.misses === 0 ? null : <Detail name={name} stats={stats} tlb />
}
