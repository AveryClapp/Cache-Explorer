interface PrefetchStats {
  policy: string
  issued: number
  useful: number
  accuracy: number
}

interface PrefetchStatsPanelProps {
  stats: PrefetchStats
}

export function PrefetchStatsPanel({ stats }: PrefetchStatsPanelProps) {
  return (
    <div className="panel">
      <div className="panel-header">
        <span className="panel-title">Prefetching ({stats.policy})</span>
      </div>
      <dl className="panel-content prefetch-stats">
        <div><dt>Issued</dt><dd>{stats.issued.toLocaleString()}</dd></div>
        <div><dt>Useful</dt><dd>{stats.useful.toLocaleString()}</dd></div>
        <div>
          <dt>Accuracy</dt>
          <dd className={stats.accuracy > 0.5 ? 'excellent' : stats.accuracy > 0.2 ? 'good' : 'warning'}>
            {(stats.accuracy * 100).toFixed(1)}%
          </dd>
        </div>
      </dl>
    </div>
  )
}
