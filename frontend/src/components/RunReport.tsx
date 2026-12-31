import { API_BASE } from '../constants/config'
import { rememberShare } from '../utils/shares'
import { Fragment, useEffect, useRef, useState } from 'react'
import { useMonaco, type Monaco } from '@monaco-editor/react'
import type { FileTab } from '../types'
import { metrics, read, useReportRuns } from '../hooks/useReportRuns'
import { sourceBasename } from '../utils/sourcePath'
import type { Snapshot, ReportSources } from '../utils/snapshot'
import { csvRow, downloadText } from '../utils/export'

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

function peakCycles(runs: Snapshot[]) {
  return Math.max(...runs.map(r => r.quality === 'Modeled' ? r.values[0] ?? 0 : 0))
}

function CycleTrend({ runs }: { runs: Snapshot[] }) {
  const peak = peakCycles(runs)
  if (!peak) return null
  return <details className="report-trend">
    <summary>Estimated cycles in save order, then active runs</summary>
    {runs.map((r, i) => {
      const cycles = r.quality === 'Modeled' ? r.values[0] : null
      return <label key={i}>{r.label}
        {cycles == null ? <span /> : <meter min={0} max={peak} value={cycles} />}
        <span>{cycles?.toLocaleString() ?? '—'}</span>
      </label>
    })}
  </details>
}

function Sheet({ runs }: { runs: Snapshot[] }) {
  const peak = peakCycles(runs)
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
  const stored = /^stored-([0-9a-f]{32})$/.exec(encoded)?.[1]
  const [remote, setRemote] = useState<string>()
  useEffect(() => {
    if (!stored) return
    const controller = new AbortController()
    fetch(`${API_BASE}/api/s/${stored}`, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error()
      const { data } = await response.json()
      setRemote(JSON.stringify(data?.summary ?? []))
    }).catch(() => { if (!controller.signal.aborted) setRemote('') })
    return () => controller.abort()
  }, [stored])
  const opening = stored && remote === undefined
  const runs = read(stored ? remote ?? '' : encoded)
  return <main className="run-report shared-report">
    <p>Shared snapshot · Unverified values supplied by the link author</p>
    {opening ? <p role="status">Opening report…</p> : runs.length ? <Sheet runs={runs} /> : <p>Invalid or expired report format.</p>}
    {returnToWorkspace ? <a href="#">Return to workspace</a>
      : <a href={location.pathname}>Open Hardware Explorer</a>}
  </main>
}

// Bound work to a linear scan. A single changed span may include unchanged lines.
function changedSpan(before: FileTab, after: FileTab, monaco: Monaco | null) {
  const a = before.code.split('\n'), b = after.code.split('\n')
  let start = 0, tail = 0
  const length = Math.min(a.length, b.length)
  while (start < length && a[start] === b[start]) start++
  while (tail < length - start && a[a.length - tail - 1] === b[b.length - tail - 1]) tail++
  // Reuse the editor grammar for small patches. Always render source as text.
  const highlight = before.code.length + after.code.length <= 32768
  function block(file: FileTab, lines: string[], sign: string) {
    const tokens: { offset: number; type: string }[][] | undefined = highlight && file.language !== 'zig' ? monaco?.editor.tokenize(file.code, file.language) : undefined
    const span = lines.slice(start, lines.length - tail)
    if (!tokens) return span.map((line, i) => `${sign} ${i + start + 1}  ${line}\n`).join('')
    return span.map((line, i) => {
      const parts = tokens[start + i]
      return <Fragment key={i}>
        {sign} {start + i + 1}{'  '}{parts?.length ? parts.map(({ offset, type }, j) => {
          const kind = type.split('.')[0]
          const text = line.slice(offset, parts[j+1]?.offset)
          return ['keyword', 'type', 'number', 'string', 'comment'].includes(kind)
            ? <span className={`syntax-${kind}`} key={j}>{text}</span> : text
        }) : line}{'\n'}
      </Fragment>
    })
  }
  return <>{block(before, a, '−')}{block(after, b, '+')}</>
}

function SourceAppendix({ sources, reverse }: { sources: ReportSources; reverse: boolean }) {
  const monaco = useMonaco()
  const names = reverse ? ['B', 'A'] : ['A', 'B']
  if (reverse) sources = [sources[1], sources[0]]
  const changes = sources[0].files.map((a, i) => {
    const b = sources[1].files[i]
    if (a.code === b.code) return null
    return <section key={a.id}><h4>{sourceBasename(a.name)}</h4>
      <pre>{changedSpan(a, b, monaco)}</pre></section>
  })
  return <section>
    <h3>Current split · source appendix</h3>
    <p>Up to five reported lines per run by L1 misses. See the coverage row for trace limits.</p>
    {sources.map(({ lines }, i) => {
      const top = [...(lines ?? [])].filter(l => l.misses > 0).sort((a, b) => b.misses - a.misses).slice(0, 5)
      return <section key={i}>
        <h4>Run {names[i]}</h4>
        {top.length ? <ol>{top.map(({ file, line, misses }, j) =>
          <li key={j}>{sourceBasename(file)}:{line} · {misses.toLocaleString()} misses</li>)}</ol> : <p>No hot lines reported.</p>}
      </section>
    })}
    {changes.some(Boolean) ? <><p>Changed spans from {names[0]} (−) to {names[1]} (+). Unchanged lines within a span are included.</p>{changes}</> : <p>Identical source.</p>}
  </section>
}

export function RunReport({ current, selected, close, sources, baseline }: {
  baseline?: Snapshot
  sources?: ReportSources
  current: Snapshot[]; selected: number; close: () => void
}) {
  const { saved, choices, visible, runs, trend, setReference, pin, toggle, remove, message, setMessage } = useReportRuns(current, baseline)
  const base = runs[0].label
  const [includeSource, setIncludeSource] = useState(false)
  const [numbered, setNumbered] = useState(true)
  const sheet = useRef<HTMLDivElement>(null)
  async function copy(markdown: boolean) {
    const shared = saved.length && numbered ? runs.map((r, i) => ({ ...r, label: 'Run ' + (i + 1) })) : runs
    const rows = table(shared)
    if (markdown) rows.splice(1, 0, rows[0].map(() => '---'))
    const text = markdown ? 'Simulator estimates · changes from first column\n\n' + rows.map(row =>
      '| ' + row.map(markdownCell).join(' | ') + ' |').join('\n')
      : location.origin + location.pathname + '#report=' + encodeURIComponent(JSON.stringify(shared))
    try {
      await navigator.clipboard.writeText(text)
      setMessage(markdown ? 'Markdown copied.' : 'View-only link copied. Anyone with it can read the summary.')
    } catch { setMessage('Clipboard unavailable. Download a report instead.') }
  }
  const [uploading, setUploading] = useState(false)
  async function upload() {
    if (!window.confirm('Upload numbered summaries, settings and metrics to this server? Anyone with the link can read them. To revoke before reloading, close the report and use More → Manage shared links.')) return
    setUploading(true)
    try {
      const summary = runs.map(({ setup, quality, values }, i) => ({ label: 'Run ' + (i + 1), setup, quality, values }))
      if (!read(JSON.stringify(summary)).length) throw new Error()
      const response = await fetch(API_BASE + '/api/share', {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: { summary } }),
      })
      if (!response.ok) throw new Error()
      const { code, expiresAt, revokeToken } = await response.json() ?? {}
      try { rememberShare({ id: code, expiresAt, revokeToken }, response) }
      catch { setMessage('The server may have stored the upload, but revocation is unavailable. No link was copied.'); return }
      const link = location.origin + location.pathname + '#report=stored-' + code
      try {
        await navigator.clipboard.writeText(link)
        setMessage('View-only link copied. Expires ' + new Date(expiresAt).toLocaleString() + '.')
      } catch {
        setMessage('Clipboard unavailable. Revoke …' + code.slice(-6) + ' under More → Manage shared links.')
      }
    } catch { setMessage('Could not confirm an expiring link. Check server availability.') }
    finally { setUploading(false) }
  }
  function html() {
    const content = sheet.current!.innerHTML
    return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Hardware Explorer comparison</title><style>body{font:1rem system-ui;margin:3%}table{border-collapse:collapse;width:100%}
th,td{text-align:right;padding:.6em;border-bottom:1px solid;overflow-wrap:anywhere}th:first-child{text-align:left}meter{display:block;width:100%}pre{white-space:pre-wrap;overflow-wrap:anywhere}
.syntax-keyword,.syntax-type{font-weight:bold}.syntax-comment{font-style:italic}.syntax-string,.syntax-number{text-decoration:underline}
@media print{@page{size:landscape}body{font-size:9pt}}</style><body>Hardware Explorer · ${new Date().toISOString()}${content}</body></html>`
  }
  function print() {
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox', 'allow-modals allow-same-origin')
    frame.setAttribute('aria-hidden', 'true')
    frame.tabIndex = -1
    frame.style.cssText = 'position:fixed;inset:0;opacity:0;pointer-events:none;border:none'
    frame.title = 'Printable comparison'
    frame.onload = () => {
      const view = frame.contentWindow
      if (!view) return
      view.addEventListener('afterprint', () => frame.remove(), { once: true })
      view.print()
    }
    frame.srcdoc = html()
    document.body.append(frame)
    setTimeout(() => frame.remove(), 60000)
  }

  return <dialog className="run-report" aria-label="Run comparison" ref={el => { if (el && !el.open) el.showModal() }} onClose={close}>
    <div className="report-controls report-toolbar">
      {runs.length > 1 && <label>Reference <select value={base} onChange={e => setReference(e.target.value)}>
        {visible.map(r => <option key={r.label} value={r.label}>{r.label}</option>)}
      </select></label>}
      <button className="btn report-done" onClick={close}>Done</button>
      {saved.some(r => r.label === base) && <button className="btn" onClick={() => remove(base)}>Remove reference</button>}
    </div>
    {choices.length > 0 && <div className="saved-choices" role="group" aria-label="Saved runs">
      Include in comparison and exports
      {choices.map(r => <label key={r.label}>
        <input type="checkbox" checked={visible.includes(r)} onChange={() => toggle(r.label)} />
        {r.label}
      </label>)}
    </div>}
    <div ref={sheet}>
      <Sheet runs={runs} />
      {sources && includeSource && <SourceAppendix sources={sources} reverse={base === 'B'} />}
    </div>
    {runs.length > current.length && <CycleTrend runs={trend} />}
    {sources && <label className="report-opt-in">
      <input type="checkbox" checked={includeSource} onChange={e => setIncludeSource(e.target.checked)} />
      Include source changes and hot lines in local HTML and print only
    </label>}
    {saved.length > 0 && <label className="report-opt-in">
      <input type="checkbox" checked={numbered} onChange={e => setNumbered(e.target.checked)} />
      Replace run names with numbers in links and Markdown
    </label>}
    <div className="report-controls">
      <button className="btn" disabled={saved.length >= 6} onClick={() => pin(current[selected])}>Save {current[selected].label}</button>
      {saved.length > 0 && <button className="btn" onClick={() => remove()}>Clear saved runs</button>}
      <button className="btn" onClick={() => downloadText('comparison.html', html(), 'text/html')}>HTML</button>
      <button className="btn" onClick={print}>Print / PDF</button>
      <button className="btn" onClick={() => downloadText('comparison.csv', table(runs).map(csvRow).join('\n'), 'text/csv')}>CSV</button>
      <button className="btn" onClick={() => copy(true)}>Copy Markdown</button>
      <button className="btn" onClick={() => copy(false)}>Copy report link</button>
      <button className="btn" disabled={uploading} onClick={upload}>Upload expiring summary</button>
    </div>
    <p role="status">{message || 'Up to six saved summaries. Copied links embed the summary permanently. Upload stores numbered summaries on this server.'}</p>
  </dialog>
}
