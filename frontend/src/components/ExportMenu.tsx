import { useState } from 'react'
import type { Snapshot, ReportSources } from '../utils/snapshot'
import { RunReport } from './RunReport'
import { useDismissableDetails } from '../hooks/useDismissableDetails'

export function ExportMenu({ onExportJSON, onExportCSV, reports, sources, selected = 0 }: {
  reports?: Snapshot[]; sources?: ReportSources; selected?: number; onExportJSON?: () => void; onExportCSV?: () => void }) {
  const [open, setOpen] = useState(false)
  const ref = useDismissableDetails()
  const run = (action?: () => void) => () => {
    if (ref.current) ref.current.open = false
    action?.()
  }
  if (!onExportCSV && !onExportJSON) return null
  return (
    <><details ref={ref} className="export-menu">
      <summary className="btn btn-small">Export <span aria-hidden="true">▾</span></summary>
      <div className="popover-menu" role="menu">
        {onExportJSON && <button type="button" role="menuitem" className="popover-menu-item" onClick={run(onExportJSON)}>Download JSON</button>}
        {onExportCSV && <button type="button" role="menuitem" className="popover-menu-item" onClick={run(onExportCSV)}>Download CSV</button>}
        {reports && <button type="button" role="menuitem" className="popover-menu-item" onClick={run(() => setOpen(true))}>Compare &amp; share…</button>}
      </div>
    </details>
    {open && reports && <RunReport current={reports} sources={sources} selected={selected} close={() => setOpen(false)} />}</>
  )
}
