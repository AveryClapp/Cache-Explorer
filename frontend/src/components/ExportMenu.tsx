import { useDismissableDetails } from '../hooks/useDismissableDetails'

export function ExportMenu({ onExportJSON, onExportCSV, onCompare }: {
  onCompare?: () => void; onExportJSON?: () => void; onExportCSV?: () => void }) {
  const ref = useDismissableDetails()
  const run = (action?: () => void) => () => {
    if (ref.current) ref.current.open = false
    action?.()
  }
  if (!onExportCSV && !onExportJSON) return null
  return (
    <details ref={ref} className="export-menu">
      <summary className="btn btn-small">Export <span aria-hidden="true">▾</span></summary>
      <div className="popover-menu" role="menu">
        {onExportJSON && <button type="button" role="menuitem" className="popover-menu-item" onClick={run(onExportJSON)}>Download JSON</button>}
        {onExportCSV && <button type="button" role="menuitem" className="popover-menu-item" onClick={run(onExportCSV)}>Download CSV</button>}
        {onCompare && <button type="button" role="menuitem" className="popover-menu-item" onClick={run(onCompare)}>Compare &amp; share…</button>}
      </div>
    </details>
  )
}
