import { matchesEditorFile, sourceLineKey } from '../utils/sourcePath'
import type { FileTab, BottleneckSummary } from '../types'

interface BottleneckSummaryPanelProps {
  files: FileTab[]
  onJump: (id: string, line: number) => void
  coverage: string | null
  summary: BottleneckSummary
}

function formatSubsystem(name: string) {
  const text = name.replace(/-/g, ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** The one-sentence answer: what dominates the estimated cycles, and where. */
export function BottleneckSummaryPanel({ summary, coverage, files, onJump }: BottleneckSummaryPanelProps) {
  const topSource = summary.topSource
  const file = topSource && files.find(f => matchesEditorFile(topSource.file, f.name, files.length))
  const dominated = summary.primaryBottleneck !== 'balanced'

  return (
    <section className={`result-lead ${summary.primaryBottleneck}`} aria-label="Primary bottleneck">
      <p className="result-lead-text">
        {summary.reason?.split(/(\d+(?:\.\d+)?%)/).map((part, i) => i % 2 ? <strong key={i}>{part}</strong> : part)}
        {dominated && topSource && (
          <> Most {summary.primaryBottleneck} stall cycles came from {file
            ? <button className="source-jump" onClick={() => onJump(file.id, topSource.line)}>{file.name}:{topSource.line}</button>
            : <code>{sourceLineKey(topSource.file, topSource.line)}</code>}.</>
        )}
      </p>
      <p className="result-lead-meta">
        <strong>{summary.estimatedCycles.toLocaleString()} estimated cycles</strong>
        <span aria-hidden="true"> · </span>
        {formatSubsystem(summary.primaryBottleneck)}
        <span aria-hidden="true"> · </span>
        {coverage ? `${coverage} trace` : `${summary.confidence} confidence`}
      </p>
    </section>
  )
}
