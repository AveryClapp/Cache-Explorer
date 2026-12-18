import type { FalseSharingEvent } from '../types'
import { sourceLineKey } from '../utils/sourcePath'

interface Props {
  falseSharing: FalseSharingEvent[]
  lineSize?: number
}

const colors = ['--accent', '--signal-warning', '--signal-excellent', '--signal-critical', '--signal-good']

export function FalseSharingDisplay({ falseSharing, lineSize = 64 }: Props) {
  if (!falseSharing.length) return null
  const threads = new Map<number, string>()
  const color = (id: number) => {
    if (!threads.has(id)) threads.set(id, `var(${colors[threads.size % colors.length]})`)
    return threads.get(id)
  }

  return (
    <section className="panel">
      <div className="panel-header">
        <span className="panel-title">Possible false sharing</span>
        <span className="panel-badge">{falseSharing.length}</span>
      </div>
      <div className="sharing-lines">
        <p>Threads touched different offsets in the same {lineSize}-byte line, including at least one write.
          Try aligning independently written fields to separate cache lines.</p>
        {falseSharing.slice(0, 5).map(report => {
          const compact = 'addr' in report
          const addr = compact ? report.addr : report.cacheLineAddr
          const count = compact ? report.accesses : report.accessCount
          const samples = compact ? [] : report.accesses
          const columns = Math.min(lineSize, 32)
          return (
            <div key={addr}>
              <div className="cache-line-header"><code>{addr}</code><span>{count.toLocaleString()} accesses</span></div>
              {samples.length > 0 && <>
                <div className="byte-grid" aria-hidden="true" style={{
                  gridTemplateColumns: `repeat(${columns}, 1fr)`,
                  gridTemplateRows: `repeat(${Math.ceil(lineSize / columns)}, 8px)`,
                }}>
                  {samples.map(a => (
                    <span key={a.threadId} title={`Thread ${a.threadId}, offset ${a.offset}`} style={{
                      gridColumn: a.offset % columns + 1, gridRow: Math.floor(a.offset / columns) + 1,
                      background: color(a.threadId),
                    }} />
                  ))}
                </div>
                {samples.map(a => (
                  <div className="sharing-sample" key={a.threadId} title={`${a.count} samples for this thread, first location shown`}>
                    <span style={{ borderColor: color(a.threadId) }}>Thread {a.threadId}</span>
                    <code title={a.file}>{sourceLineKey(a.file, a.line)}</code>
                    <span>{a.isWrite ? 'Write' : 'Read'} +{a.offset}</span>
                  </div>
                ))}
              </>}
            </div>
          )
        })}
        {falseSharing.length > 5 && <p>{falseSharing.length - 5} more lines in the JSON export</p>}
      </div>
    </section>
  )
}
