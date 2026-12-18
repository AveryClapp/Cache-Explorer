import type { BottleneckSummary } from '../types'

interface BottleneckSummaryPanelProps {
  coverage: string | null
  summary: BottleneckSummary
}

function formatSubsystem(name: string) {
  const text = name.replace(/-/g, ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function formatLocation(file: string, line: number) {
  const name = file.split('/').pop() || file
  return `${name}:${line}`
}

/** The one-sentence answer: what dominates the estimated cycles, and where. */
export function BottleneckSummaryPanel({ summary, coverage }: BottleneckSummaryPanelProps) {
  const topSource = summary.topSource
  const dominated = summary.primaryBottleneck !== 'balanced'

  return (
    <section className={`result-lead ${summary.primaryBottleneck}`} aria-label="Primary bottleneck">
      <p className="result-lead-text">
        {summary.reason}
        {dominated && topSource && (
          <> Most {summary.primaryBottleneck} stall cycles came from <code>{formatLocation(topSource.file, topSource.line)}</code>.</>
        )}
      </p>
      <p className="result-lead-meta">
        {formatSubsystem(summary.primaryBottleneck)}
        <span aria-hidden="true"> · </span>
        {coverage ? `${coverage} trace` : `${summary.confidence} confidence`}
        <span aria-hidden="true"> · </span>
        {summary.estimatedCycles.toLocaleString()} estimated cycles
      </p>
    </section>
  )
}
