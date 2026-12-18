import { useEffect, useRef, useState } from 'react'
import { evaluateBudget, HEADER, PERCENTILES, type LatencyReport, type Percentile } from '../latency/report.mjs'
import { downloadJSON } from '../utils/export'
import './Latency.css'

export type LatencySession = { report: LatencyReport; metric: Percentile; limit: string; regression: string; paired: boolean }
type Props = { session: LatencySession | null; onChange: (value: LatencySession | null) => void }
const number = (n: number) => n.toLocaleString('en-US')
const signed = (n: number) => (n > 0 ? '+' : '') + number(n)
const rate = (n: number, total: number) => total ? (100 * n / total).toLocaleString('en-US', { maximumSignificantDigits: 3 }) + '%' : '—'

function Results({ session, onChange }: Props & { session: LatencySession }) {
  const { report, metric, limit, regression, paired } = session
  const { metadata, pooled, runs, failures } = report
  const demo = metadata?.clock === 'Generated'
  const peak = Math.max(1, ...runs.map(run => run.metrics[metric]?.candidate ?? 0))
  let gate: ReturnType<typeof evaluateBudget> | undefined
  let error: string | undefined
  if (limit || regression) {
    try {
      if (!/^\d*$/.test(limit) || !/^\d*$/.test(regression)) throw new Error('Enter limits using digits only.')
      gate = evaluateBudget(report, metric, limit ? Number(limit) : undefined, regression ? Number(regression) : undefined)
    } catch (e) { error = (e as Error).message }
  }
  const violations = new Set(gate?.violations.map(v => v.run))

  return <>
    <div className="latency-controls">
      <label>Percentile<select value={metric} onChange={e => onChange({ ...session, metric: e.target.value as Percentile })}>
        {PERCENTILES.filter(key => key !== 'max').map(key => <option key={key}>{key}</option>)}
      </select></label>
      <label>Budget (ns)<input inputMode="numeric" placeholder="Optional" value={limit} onChange={e => onChange({ ...session, limit: e.target.value })} /></label>
      <label title="100 basis points = 1%">Max increase (bp)<input inputMode="numeric" placeholder="100 bp = 1%" value={regression} onChange={e => onChange({ ...session, regression: e.target.value })} /></label>
      <button className="btn" disabled={Boolean(error)} onClick={() => downloadJSON('latency-report.json', { ...report, gate })}>Export JSON</button>
    </div>
    <div className="latency-status" role="status" data-state={error ? 'fail' : gate?.status}>
      {demo && <strong>Synthetic example · </strong>}
      {error || (gate?.status === 'insufficient' && gate.reason) || (gate
        ? gate.status === 'pass' ? `All ${runs.length} runs meet the ${metric} limits.`
          : `${metric} limit exceeded in ${violations.size} of ${runs.length} runs.`
        : pooled.count ? `${number(pooled.count)} successful pairs across ${runs.length} runs. ${rate(report.slower, pooled.count)} slower on the candidate.` : 'No successful pairs.')}
      {gate?.status === 'fail' && gate.reason && <> {gate.reason}</>}
    </div>
    {metadata && <p className="latency-identity">{metadata.baseline} → {metadata.candidate} · {metadata.workload} · {metadata.boundary}</p>}
    {!metadata && <p className="latency-warning">No capture metadata. Completeness is unknown and budget checks are unavailable.</p>}
    {failures.pairs > 0 && <p className="latency-warning">{number(failures.pairs)} pairs excluded due to timeouts or errors. Baseline {rate(failures.baseline, report.totalPairs)}, candidate {rate(failures.candidate, report.totalPairs)}. Successful pairs only.</p>}
    <div className="latency-grid">
      <section>
        <h2>All runs <small>ns per event</small></h2>
        <table aria-label="Pooled latency">
          <thead><tr><th>Rank</th><th>Baseline</th><th>Candidate</th><th>{paired ? 'Paired Δ' : 'Change'}</th></tr></thead>
          <tbody>{PERCENTILES.map(key => {
            const row = pooled.metrics[key]
            const delta = paired ? row?.pairedDelta : row?.delta
            return <tr key={key} className={key === metric ? 'selected' : ''}>
              <th scope="row">{key}</th>
              {row && delta != null ? <><td>{number(row.baseline)}</td><td>{number(row.candidate)}</td>
                <td className={delta > 0 ? 'slower' : ''}>{signed(delta)}</td></> : <td colSpan={3}>Too few pairs</td>}
            </tr>
          })}</tbody>
        </table>
        <label className="latency-paired"><input type="checkbox" checked={paired} onChange={e => onChange({ ...session, paired: e.target.checked })} />Rank the per-event differences</label>
        <p>{paired ? 'Paired Δ ranks candidate minus baseline for each event.' : 'Change subtracts the baseline percentile from the candidate percentile.'} Lower is better.</p>
      </section>
      <section>
        <h2>Each run <small>{metric} · ns per event</small></h2>
        <div className="latency-scroll">
          <table aria-label="Latency by run">
            <thead><tr><th>Run</th><th>Pairs</th><th>Baseline</th><th>Candidate</th></tr></thead>
            <tbody>{runs.map((run, i) => {
              const row = run.metrics[metric]
              return <tr key={i}>
                <th scope="row">{i + 1}{violations.has(i + 1) && <span className="slower"> · Fail</span>}</th>
                <td>{number(run.count)}</td>
                {row ? <><td>{number(row.baseline)}</td><td className="latency-bar"><span style={{ width: rate(row.candidate, peak) }} />{number(row.candidate)}</td></> : <td colSpan={2}>Too few pairs</td>}
              </tr>
            })}</tbody>
          </table>
        </div>
        <p>Limits are empirical and apply to every run. Each percentile needs at least ten observations above its rank. {pooled.metrics[metric] && `${number(pooled.metrics[metric].aboveRank)} above the pooled ${metric} rank.`}</p>
      </section>
    </div>
    <details><summary>Largest paired slowdowns</summary>
      {report.worst.length ? <table aria-label="Largest paired slowdowns">
        <thead><tr><th>Run / event</th><th>Baseline</th><th>Candidate</th><th>Δ ns</th></tr></thead>
        <tbody>{report.worst.map(row => <tr key={row.run + ':' + row.event}>
          <th scope="row">{row.run} / {row.event}</th><td>{number(row.baseline)}</td><td>{number(row.candidate)}</td><td>{signed(row.delta)}</td>
        </tr>)}</tbody>
      </table> : <p>No slower pairs recorded.</p>}
    </details>
    <details><summary>Capture details and SHA-256</summary>
      <dl>{Object.entries({ ...metadata, method: report.method, sha256: report.sha256 }).map(([name, value]) =>
        <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      <p>Capture details are supplied by the producer. The digest identifies the input bytes. Check measurement conditions before attributing a change to code.</p>
    </details>
  </>
}

export default function Latency({ session, onChange }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const worker = useRef<Worker | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => worker.current?.terminate(), [])
  function stop() {
    worker.current?.terminate()
    worker.current = null
    setBusy(false)
  }
  function load(file: File | 'demo') {
    stop()
    setError('')
    onChange(null)
    setBusy(true)
    const task = new Worker(new URL('../latency/worker.ts', import.meta.url), { type: 'module' })
    worker.current = task
    task.onmessage = ({ data }) => {
      if (worker.current !== task) return
      stop()
      if (data.error) setError(data.error)
      else onChange({ report: data.report, metric: 'p99', limit: '', regression: '', paired: false })
    }
    task.onerror = () => {
      if (worker.current !== task) return
      stop()
      setError('Could not process the capture. Try a smaller file or the local CLI.')
    }
    task.postMessage(file)
  }

  return <article className="latency">
    <header>
      <div><h1>Latency comparison</h1><p>Paired event timings from your own replay. Files stay in this browser tab.</p></div>
      <div className="latency-actions">
        {busy ? <button className="btn" onClick={stop}>Cancel</button> : <>
          {session ? <button className="btn" onClick={() => onChange(null)}>Clear</button>
            : <button className="btn" onClick={() => load('demo')}>Try example</button>}
          <button className="btn btn-primary" onClick={() => input.current?.click()}>Open CSV</button>
        </>}
        <input hidden type="file" ref={input} aria-label="Open latency CSV" accept=".csv,text/csv" onChange={e => {
          const file = e.target.files?.[0]
          if (file) load(file)
          e.target.value = ''
        }} />
      </div>
    </header>
    {busy && <p role="status">Checking pairs and ranking timings…</p>}
    {error && <p role="alert" className="latency-warning">{error}</p>}
    {session ? <Results session={session} onChange={onChange} /> : !busy && <section className="latency-start">
      <h2>Replay the same events on both builds</h2>
      <p>Use one row per event. Start runs and event IDs at 1. Enter positive integer nanoseconds, <code>timeout</code> or <code>error</code>.</p>
      <pre>{HEADER}{'\n'}1,1,203,177{'\n'}1,2,159,180</pre>
      <p>Up to 2 million pairs or 64 MiB. Use capture metadata for per-run budget checks.</p>
      <details><summary>Capture a local order-book example</summary>
        <p>Run these commands from the repository root, then open the CSV above. The example times a batch of 256 level updates per event.</p>
        <pre>c++ -std=c++17 -O3 benchmarks/latency/book.cpp -o book-replay{'\n'}./book-replay &gt; book.latency.csv{'\n'}backend/scripts/hardware-explore latency book.latency.csv --json</pre>
      </details>
    </section>}
  </article>
}
