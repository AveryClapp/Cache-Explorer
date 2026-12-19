import type { TraceCompleteness } from '../types'

interface TraceCompletenessNoticeProps {
  completeness?: TraceCompleteness
}

/** Warns when the analyzed trace is partial: an abnormal exit or a hit event limit. */
export function TraceCompletenessNotice({ completeness }: TraceCompletenessNoticeProps) {
  if (!completeness) return null
  const abnormalExit = completeness.endMarker === false
  const limitReached = completeness.limitReached === true
  if (completeness.countMismatch) {
    return <div role="status" className="trace-completeness-notice warning">Trace incomplete. The recorded and processed event counts differ.</div>
  }
  if (!abnormalExit && !limitReached) return null

  return (
    <div className="trace-completeness-notices" role="status">
      {abnormalExit && (
        <div className="trace-completeness-notice warning">
          <span className="trace-completeness-icon" aria-hidden="true">!</span>
          <span>
            The end of the trace is missing. Results cover only the events received.
          </span>
        </div>
      )}
      {limitReached && (
        <div className="trace-completeness-notice info">
          <span className="trace-completeness-icon" aria-hidden="true">i</span>
          <span>
            Event limit reached. {completeness.eventsEmitted != null && completeness.eventsObserved != null &&
              `Analyzed the first ${completeness.eventsEmitted.toLocaleString()} of ${completeness.eventsObserved.toLocaleString()} events.`}
          </span>
        </div>
      )}
    </div>
  )
}
