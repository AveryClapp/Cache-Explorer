import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'

const SharedReport = lazy(() => import('./components/RunReport').then(m => ({ default: m.SharedReport })))
const root = createRoot(document.getElementById('root')!)
let workspaceStarted = false
function renderLocation() {
  const report = new URLSearchParams(location.hash.slice(1)).get('report')
  if (report === null) workspaceStarted = true
  // A modal in the top layer still blocks interaction when its parent is hidden.
  else document.querySelector<HTMLDialogElement>('dialog.run-report[open]')?.close()
  root.render(
    <StrictMode>
      {workspaceStarted && <div hidden={report !== null} inert={report !== null}><App /></div>}
      {report !== null && <Suspense fallback={<p>Opening report…</p>}>
        <SharedReport key={report} encoded={report} returnToWorkspace={workspaceStarted} />
      </Suspense>}
    </StrictMode>,
  )
}
window.addEventListener('hashchange', renderLocation)
renderLocation()
