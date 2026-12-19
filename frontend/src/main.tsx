import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { SharedReport } from './components/RunReport'
import App from './App.tsx'

const report = new URLSearchParams(location.hash.slice(1)).get('report')
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {report === null ? <App /> : <SharedReport encoded={report} />}
  </StrictMode>,
)
