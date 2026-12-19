import { matchesEditorFile, sourceLineKey } from '../utils/sourcePath'
import type { FileTab, BottleneckSummary, ExecutionStats } from '../types'

interface BottleneckSummaryPanelProps {
  files: FileTab[]
  onJump: (id: string, line: number) => void
  coverage: string | null
  execution?: ExecutionStats
  summary: BottleneckSummary
}

function formatSubsystem(name: string) {
  const text = name.replace(/-/g, ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function CycleBreakdown({ execution }: { execution: ExecutionStats }) {
  const pipeline = execution.pipeline
  const b = pipeline?.breakdown
  if (!pipeline || !b) return null
  const parts = [
    { label: 'Base', key: 'base', cycles: b.baseCycles },
    { label: 'Front end', key: 'frontend', cycles: b.frontendStallCycles },
    { label: 'Memory', key: 'memory', cycles: b.memoryStallCycles },
    { label: 'Branches', key: 'branch', cycles: b.branchStallCycles },
  ]
  const total = parts.reduce((sum, p) => sum + p.cycles, 0)
  if (!total) return null
  return (
    <figure className="cycle-breakdown">
      <figcaption>
        <strong>Estimated cycle breakdown</strong>
        <span title="Estimated instructions per cycle">{pipeline.ipc.toFixed(2)} IPC</span>
      </figcaption>
      <div className="execution-bar" aria-hidden="true">
        {parts.map(({ key, cycles }) => <span className={`execution-segment ${key}`} key={key} style={{ width: `${cycles / total * 100}%` }} />)}
      </div>
      <dl className="execution-legend">
        {parts.map(({ key, label, cycles }) => (
          <div key={key} title={`${(cycles / total * 100).toFixed(2)}% of modeled cycles`}>
            <dt><span className={`execution-dot ${key}`} />{label}</dt>
            <dd>{cycles.toLocaleString()}</dd>
          </div>
        ))}
      </dl>
    </figure>
  )
}

/** The one-sentence answer: what dominates the estimated cycles, and where. */
export function BottleneckSummaryPanel({ summary, execution, coverage, files, onJump }: BottleneckSummaryPanelProps) {
  const topSource = summary.topSource
  const file = topSource && files.find(f => matchesEditorFile(topSource.file, f.name, files.length))
  const dominated = summary.primaryBottleneck !== 'balanced'

  return (
    <section className={`result-lead ${summary.primaryBottleneck}`} aria-label="Primary bottleneck">
      <div className="result-lead-meta">
        <p><strong>{summary.estimatedCycles.toLocaleString()}</strong> estimated cycles</p>
        <span>{coverage ? `${coverage} trace` : `${summary.confidence} confidence`}</span>
      </div>
      <p className="result-lead-text">
        {summary.reason || `${formatSubsystem(summary.primaryBottleneck)} bottleneck`}
        {dominated && topSource && (
          <span className="result-source">Top {summary.primaryBottleneck} stall source {file
            ? <button className="source-jump" onClick={() => onJump(file.id, topSource.line)}>{file.name}:{topSource.line}</button>
            : <code>{sourceLineKey(topSource.file, topSource.line)}</code>}</span>
        )}
      </p>
      {execution?.available && <CycleBreakdown execution={execution} />}
    </section>
  )
}
