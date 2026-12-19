import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { SharedReport } from './components/RunReport'
import App from './App.tsx'

const root = createRoot(document.getElementById('root')!)
let workspaceStarted = false
function renderLocation() {
  const report = new URLSearchParams(location.hash.slice(1)).get('report')
  if (report === null) workspaceStarted = true
  root.render(
    <StrictMode>
      {workspaceStarted && <div hidden={report !== null} inert={report !== null}><App /></div>}
      {report !== null && <SharedReport encoded={report} returnToWorkspace={workspaceStarted} />}
    </StrictMode>,
  )
}
window.addEventListener('hashchange', renderLocation)
renderLocation()
