import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { SharedReport } from './components/RunReport'
import App from './App.tsx'

const root = createRoot(document.getElementById('root')!)
function renderLocation() {
  const report = new URLSearchParams(location.hash.slice(1)).get('report')
  root.render(
    <StrictMode>
      {report === null ? <App /> : <SharedReport encoded={report} />}
    </StrictMode>,
  )
}
window.addEventListener('hashchange', renderLocation)
renderLocation()
