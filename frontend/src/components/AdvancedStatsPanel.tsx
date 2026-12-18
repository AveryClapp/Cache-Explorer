import type { AdvancedStats } from '../types'

function kilobytes(bytes: number) {
  return (bytes / 1024).toFixed(1) + ' KB'
}

function Stat({ label, value, warning }: { label: string, value: number | string, warning?: boolean }) {
  return (
    <div className={warning ? 'stat-row warning' : 'stat-row'}>
      <span>{label}:</span>
      <span>{value.toLocaleString()}</span>
    </div>
  )
}

export function AdvancedStatsPanel({ stats }: { stats: AdvancedStats }) {
  const { vector, atomic, memoryIntrinsics: memory, softwarePrefetch: prefetch } = stats
  return (
    <div className="panel">
      <div className="panel-header">
        <span className="panel-title">Advanced instrumentation</span>
      </div>
      <div className="panel-content">
        <div className="advanced-stats-grid">
          {vector && (
            <div className="advanced-stat-section">
              <h4>Vector/SIMD operations</h4>
              <Stat label="Loads" value={vector.loads} />
              <Stat label="Stores" value={vector.stores} />
              <Stat label="Bytes Loaded" value={kilobytes(vector.bytesLoaded)} />
              <Stat label="Bytes Stored" value={kilobytes(vector.bytesStored)} />
              {vector.crossLineAccesses > 0 && <Stat label="Cross-Line" value={vector.crossLineAccesses} warning />}
            </div>
          )}
          {atomic && (
            <div className="advanced-stat-section">
              <h4>Atomic operations</h4>
              <Stat label="Loads" value={atomic.loads} />
              <Stat label="Stores" value={atomic.stores} />
              {atomic.rmw > 0 && <Stat label="RMW (fetch_add, etc.)" value={atomic.rmw} />}
              {atomic.cmpxchg > 0 && <Stat label="CAS" value={atomic.cmpxchg} />}
            </div>
          )}
          {memory && (
            <div className="advanced-stat-section">
              <h4>Memory intrinsics</h4>
              {(['memcpy', 'memset', 'memmove'] as const).map(name => {
                const count = memory[`${name}Count`]
                if (!count) return null
                const size = kilobytes(memory[`${name}Bytes`])
                return <Stat key={name} label={name} value={`${count.toLocaleString()} (${size})`} />
              })}
            </div>
          )}
          {prefetch && (
            <div className="advanced-stat-section">
              <h4>Software prefetch</h4>
              <Stat label="Issued" value={prefetch.issued} />
              <Stat label="Useful" value={prefetch.useful} />
              <Stat label="Accuracy" value={(prefetch.accuracy * 100).toFixed(1) + '%'} />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
