import { useEffect, useRef, useState } from 'react'
import { sourceBasename } from '../utils/sourcePath'
import type { Snapshot, ReportSources } from '../utils/snapshot'
import { csvRow, downloadText } from '../utils/export'

const key = 'hardware-explorer-summaries-v1'
const metrics = ['Estimated cycles', 'L1 hit rate (%)', 'L1 data misses', 'Misses to memory', 'IPC', 'Mispredictions']

function read(value: string | null): Snapshot[] {
  if (!value || value.length > 12000) return []
  try {
    const data = JSON.parse(value)
    if (!Array.isArray(data) || data.length > 8) return []
    if (!data.every(r => r && [r.label, r.setup, r.quality].every(s => typeof s === 'string' && s.length <= 128)
      && Array.isArray(r.values) && r.values.length === metrics.length
      && r.values.every((n: unknown) => n === null || Number.isFinite(n)))) return []
    return data.map(({ label, setup, quality, values }) => ({ label, setup, quality, values }))
  } catch { return [] }
}

function load(fallback: Snapshot[] = []) {
  try { return read(localStorage.getItem(key)).slice(0, 6) } catch { return fallback }
}

// Preserve visible punctuation without introducing links, mentions or table cells.
function markdownCell(value: string) {
  return value.replace(/[\r\n]+/g, ' ').replace(/[\\`*_~[\]<>|&@#!]/g,
    char => '&#' + char.charCodeAt(0) + ';')
}

function table(runs: Snapshot[]) {
  const first = runs[0]
  return [
    ['Metric', ...runs.map(r => r.label)],
    ['Setup', ...runs.map(r => r.setup)],
    ['Coverage', ...runs.map(r => r.quality)],
    ...metrics.map((name, i) => [name, ...runs.map((r, j) => {
      const n = r.values[i], base = first.values[i]
      if (n == null) return '—'
      const value = String(+n.toFixed(3))
      if (!j || base == null || first.quality !== 'Modeled' || r.quality !== 'Modeled') return value
      const d = +(n - base).toFixed(3)
      return value + ' (' + (d > 0 ? '+' : '') + d + ')'
    })]),
  ]
}

function Sheet({ runs }: { runs: Snapshot[] }) {
  const peak = Math.max(...runs.map(r => r.quality === 'Modeled' ? r.values[0] ?? 0 : 0))
  return <article>
    <h2>Run comparison</h2>
    <p>Simulator estimates. Changes in parentheses are relative to {runs[0].label}. Rate changes use percentage points.</p>
    <div className="report-scroll" role="region" tabIndex={0} aria-label="Run metrics"><table><tbody>
      {table(runs).map(([metric, ...cells], i) => <tr key={metric}>
        <th scope="row">{metric}</th>
        {cells.map((text, j) => i === 0 ? <th key={j} scope="col">{text}</th> : <td key={j}>{text}
          {i === 3 && peak > 0 && runs[j].quality === 'Modeled' &&
            <meter aria-label="Cycles relative to largest estimate" min="0" max={peak} value={runs[j].values[0] ?? 0} />}
        </td>)}
      </tr>)}
    </tbody></table></div>
    <p>Missing or partial estimates have no deltas. Different settings or workloads can affect the comparison.</p>
  </article>
}

export function SharedReport({ encoded, returnToWorkspace }: { encoded: string; returnToWorkspace: boolean }) {
  const runs = read(encoded)
  return <main className="run-report shared-report">
    <p>Shared snapshot · Unverified values supplied by the link author</p>
    {runs.length ? <Sheet runs={runs} /> : <p>Invalid or expired report format.</p>}
    {returnToWorkspace ? <a href="#">Return to workspace</a>
      : <a href={location.pathname}>Open Hardware Explorer</a>}
  </main>
}

// Bound work to a linear scan. A single changed span may include unchanged lines.
function changedSpan(before: string, after: string) {
  const a = before.split('\n'), b = after.split('\n')
  let start = 0, tail = 0
  const length = Math.min(a.length, b.length)
  while (start < length && a[start] === b[start]) start++
  while (tail < length - start && a[a.length - tail - 1] === b[b.length - tail - 1]) tail++
  const block = (lines: string[], prefix: string) => lines.slice(start, lines.length - tail)
    .map((line, i) => `${prefix} ${i + start + 1}  ${line}`)
  return [...block(a, '−'), ...block(b, '+')].join('\n')
}

function SourceAppendix({ sources }: { sources: ReportSources }) {
  const changes = sources[0].files.map((a, i) => {
    const b = sources[1].files[i]
    if (a.code === b.code) return null
    return <section key={a.id}><h4>{sourceBasename(a.name)}</h4>
      <pre>{changedSpan(a.code, b.code)}</pre></section>
  })
  return <section>
    <h3>Current split · source appendix</h3>
    <p>Up to five reported lines per run by L1 misses. See the coverage row for trace limits.</p>
    {sources.map(({ lines }, i) => {
      const top = [...(lines ?? [])].filter(l => l.misses > 0).sort((a, b) => b.misses - a.misses).slice(0, 5)
      return <section key={i}>
        <h4>Run {i ? 'B' : 'A'}</h4>
        {top.length ? <ol>{top.map(({ file, line, misses }, j) =>
          <li key={j}>{sourceBasename(file)}:{line} · {misses.toLocaleString()} misses</li>)}</ol> : <p>No hot lines reported.</p>}
      </section>
    })}
    {changes.some(Boolean) ? <><p>Changed spans from A (−) to B (+). Unchanged lines within a span are included.</p>{changes}</> : <p>Identical source.</p>}
  </section>
}

export function RunReport({ current, selected, close, sources }: {
  sources?: ReportSources
  current: Snapshot[]; selected: number; close: () => void
}) {
  const [saved, setSaved] = useState(() => load())
  const ephemeral = useRef(false)
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key !== null && event.key !== key) return
      ephemeral.current = false
      setSaved(load())
      setMessage('Saved runs updated in another tab.')
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  const [includeSource, setIncludeSource] = useState(false)
  const [message, setMessage] = useState('')
  const sheet = useRef<HTMLDivElement>(null)
  const runs = [...saved, ...current]
  function save(next: Snapshot[]) {
    setSaved(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
      ephemeral.current = false
      setMessage(next.length ? 'Saved on this device.' : 'Saved runs cleared.')
    } catch { ephemeral.current = true; setMessage('Storage unavailable. Changes last only while this report is open.') }
  }
  function pin() {
    const label = window.prompt('Name this run', 'Run ' + (saved.length + 1))?.trim()
    if (!label) return
    const latest = ephemeral.current ? saved : load(saved)
    if (latest.length >= 6) { setSaved(latest); return }
    save([...latest, { ...current[selected], label: label.slice(0, 40) }])
  }
  async function copy(markdown: boolean) {
    const latest = ephemeral.current ? saved : load(saved)
    if (JSON.stringify(latest) !== JSON.stringify(saved)) {
      setSaved(latest)
      setMessage('Saved runs changed. Check the columns and copy again.')
      return
    }
    const rows = table(runs)
    if (markdown) rows.splice(1, 0, rows[0].map(() => '---'))
    const text = markdown ? 'Simulator estimates · changes from first column\n\n' + rows.map(row =>
      '| ' + row.map(markdownCell).join(' | ') + ' |').join('\n')
      : location.origin + location.pathname + '#report=' + encodeURIComponent(JSON.stringify(runs))
    try {
      await navigator.clipboard.writeText(text)
      setMessage(markdown ? 'Markdown copied.' : 'View-only link copied. Anyone with it can read the summary.')
    } catch { setMessage('Clipboard unavailable. Download a report instead.') }
  }
  function html() {
    const content = sheet.current!.innerHTML
    downloadText('comparison.html', `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Hardware Explorer comparison</title><style>body{font:1rem system-ui;margin:3%}table{border-collapse:collapse;width:100%}
th,td{text-align:right;padding:.6em;border-bottom:1px solid;overflow-wrap:anywhere}th:first-child{text-align:left}meter{display:block;width:100%}pre{white-space:pre-wrap;overflow-wrap:anywhere}
@media print{@page{size:landscape}body{font-size:9pt}}</style><body>Hardware Explorer · ${new Date().toISOString()}${content}</body></html>`, 'text/html')
  }
  return <dialog className="run-report" aria-label="Run comparison" ref={el => { if (el && !el.open) el.showModal() }} onClose={close}>
    <div ref={sheet}>
      <Sheet runs={runs} />
      {sources && includeSource && <SourceAppendix sources={sources} />}
    </div>
    {sources && <label className="report-opt-in">
      <input type="checkbox" checked={includeSource} onChange={e => setIncludeSource(e.target.checked)} />
      Include source changes and hot lines in local HTML only
    </label>}
    <div className="report-controls">
      <button className="btn" disabled={saved.length >= 6} onClick={pin}>Save {current[selected].label}</button>
      {saved.length > 0 && <button className="btn" onClick={() => save([])}>Clear saved runs</button>}
      <button className="btn" onClick={html}>HTML for print / PDF</button>
      <button className="btn" onClick={() => downloadText('comparison.csv', table(runs).map(csvRow).join('\n'), 'text/csv')}>CSV</button>
      <button className="btn" onClick={() => copy(true)}>Copy Markdown</button>
      <button className="btn" onClick={() => copy(false)}>Copy report link</button>
      <button className="btn" onClick={close}>Done</button>
    </div>
    <p role="status">{message || 'Up to six saved summaries. Links contain summary labels, settings and metrics only. They do not expire.'}</p>
  </dialog>
}
