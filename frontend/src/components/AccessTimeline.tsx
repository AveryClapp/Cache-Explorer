import { useRef, useState } from 'react'
import type { CacheEvidence, CoreCacheState, FileTab } from '../types'
import { matchesEditorFile, sourceBasename } from '../utils/sourcePath'
import { csvRow, downloadText } from '../utils/export'

export interface SourceNavigation {
  files: FileTab[]
  onJump: (id: string, line: number) => void
}

function residency(address: string, size: number, cache: CoreCacheState) {
  if (!/^0x[0-9a-f]{1,16}$/i.test(address) || !size || !cache.sets) return '—'
  const line = BigInt(address) / BigInt(size)
  const set = Number(line % BigInt(cache.sets))
  const tag = '0x' + (line / BigInt(cache.sets)).toString(16)
  const hit = cache.lines.find(c => c.v === 1 && c.s === set && c.t?.toLowerCase() === tag)
  return `Set ${set} · ${hit ? 'way ' + hit.w : 'absent'}`
}

const cacheLevels = ['L1D', 'L2', 'L3']

function levels(mask?: number, ways?: number[]) {
  if (mask == null) return 'Unknown'
  return cacheLevels.flatMap((name, i) => mask & (1 << i) ? [ways && ways[i] >= 0 ? name + ' way ' + ways[i] : name] : []).join(' · ') || 'Absent'
}

type Interval = NonNullable<CacheEvidence['windows']>[number]

// Keep exact counts and the last physical sample. Never interpolate across
// an observed interval to manufacture a cache state at a requested cycle.
function groupIntervals(input: Interval[], target: number) {
  const groups: (Interval & { from: number; to: number })[] = []
  let boundary = 0
  input.forEach((w, i) => {
    const prior = groups.at(-1)
    if (!prior || !target || (prior.endCycles ?? 0) >= boundary) {
      boundary = (prior?.endCycles ?? 0) + target
      groups.push({ ...w, from: i, to: i + 1 })
    } else {
      groups[groups.length - 1] = {
        ...w, from: prior.from, to: i + 1,
        accesses: prior.accesses + w.accesses, misses: prior.misses + w.misses, fills: prior.fills + w.fills,
        touches: w.touches.map((count, row) => count + prior.touches[row]),
        lastSource: w.lastSource?.map((source, row) => w.touches[row] ? source : prior.lastSource?.[row] ?? null),
      }
    }
  })
  return groups
}

function duration(w: Interval, i: number, windows: Interval[]) {
  return (w.endCycles ?? NaN) - (i ? windows[i-1].endCycles ?? NaN : 0)
}

function rateText(rate: number) {
  return rate > 0 && rate < 0.005 ? rate.toPrecision(2) : rate.toFixed(2)
}

interface Props extends SourceNavigation { hasL3: boolean; coverage: string; evidence: CacheEvidence; cache?: CoreCacheState }
export function AccessTimeline({ evidence, cache, files, onJump, coverage, hasL3 }: Props) {
  const [index, setIndex] = useState(0)
  const [metric, setMetric] = useState('misses')
  const [target, setTarget] = useState(0)
  const [layer, setLayer] = useState(-1)
  const [cycles, setCycles] = useState(false)
  const [allLines, setAllLines] = useState(false)
  const [zoom, setZoom] = useState(false)
  const [exportError, setExportError] = useState(false)
  const svg = useRef<SVGSVGElement>(null)
  const { windows: samples = [], addresses = [] } = evidence
  const timed = samples.every(w => w.endCycles != null)
  const windows = groupIntervals(samples, timed ? target : 0)
  if (!windows.length) return null
  const selected = Math.min(index, windows.length - 1)
  const active = windows[selected]
  const costs = windows.map(duration)
  const hasCosts = costs.every(n => Number.isFinite(n) && n > 0)
  const elapsed = Number.isFinite(costs[selected]) && costs[selected] >= 0 ? costs[selected] : null
  const lineSize = evidence.lineSize ?? 0
  const rates = costs.map((n, i) => n > 0 && Number.isFinite(n) && lineSize > 0 ? windows[i].fills * lineSize / n : null)
  const canShowBandwidth = rates.some(rate => rate != null)
  const bandwidth = canShowBandwidth && metric === 'bandwidth'
  const start = windows.slice(0, selected).reduce((sum, w) => sum + w.accesses, 0)
  let unattributed = 0
  let unrepresented = active.misses
  const sources = (evidence.lines ?? []).flatMap(row => {
    const misses = row.intervalMisses?.slice(active.from, active.to).reduce((sum, n) => sum + n, 0)
    if (!misses) return []
    unrepresented -= misses
    if (!row.file || row.file === 'unknown' || !(row.line > 0)) {
      unattributed += misses
      return []
    }
    return [{ file: row.file, line: row.line, misses }]
  }).sort((a, b) => b.misses - a.misses)
  const missCount = (n: number) => n === 1 ? '1 miss' : n.toLocaleString() + ' misses'
  function saveCounts() {
    let offset = 0
    const rows = windows.map((w, i) => {
      const first = offset + 1
      offset += w.accesses
      return csvRow([first, offset, w.misses, w.fills, ...w.touches, coverage, w.endCycles ?? '',
        rates[i] ?? ''])
    })
    rows.unshift(csvRow(['First access', 'Last access', 'L1 misses', 'DRAM fills', ...addresses, 'Trace coverage', 'Estimated cycles through interval', 'Demand fill bytes per estimated cycle']))
    downloadText('access-intervals.csv', rows.join('\n'), 'text/csv')
  }
  const label = metric === 'hits' ? 'L1 hits' : metric === 'fills' ? 'DRAM fills' : 'L1 misses'
  const count = (w: Interval) => metric === 'hits' ? w.accesses - w.misses : metric === 'fills' ? w.fills : w.misses
  const values = windows.map((w, i) => bandwidth ? rates[i] ?? 0 : count(w) / w.accesses)
  // Preserve the recorded peak when grouping folds a burst into a quieter window.
  const ceiling = bandwidth ? Math.max(...values, ...samples.map((w, i) => {
    const cost = duration(w, i, samples)
    return cost > 0 ? w.fills * lineSize / cost : 0
  })) || 1 : 1
  const readout = (i: number) => bandwidth
    ? rates[i] == null ? 'Demand fill rate unavailable' : `Demand fills ${rateText(values[i])} bytes per estimated cycle`
    : `${label} ${(values[i] * 100).toFixed(1)}%`
  const announcement = `Interval ${selected+1} of ${windows.length}, ${readout(selected)}`
  const zoomed = zoom && windows.length > 1
  const span = zoomed ? Math.min(8, Math.ceil(windows.length / 2)) : windows.length
  const first = Math.max(0, Math.min(selected - Math.floor(span / 2), windows.length - span))
  const shown = windows.slice(first, first + span)
  const scaled = cycles && hasCosts
  const weights = scaled ? costs.slice(first, first + span) : shown.map(() => 1)
  const unit = 224 / weights.reduce((sum, n) => sum + n, 0)
  let edge = 0
  const columns = shown.map((w, i) => {
    const x = edge
    const width = weights[i] * unit
    edge += width
    return { w, x, width, bar: 42 * values[first+i] / ceiling, inner: width - Math.min(width / 4, 1) }
  })
  const layers = windows.some(w => w.resident) ? cacheLevels.slice(0, hasL3 ? 3 : 2) : []
  const level = layers[layer]
  const mapLabel = level ? level + ' residency' : 'Touches'
  const peak = Math.max(1, ...windows.flatMap(w => w.touches))
  const height = 68 + addresses.length * 11
  async function save(png: boolean) {
    if (!svg.current) return
    const copy = svg.current.cloneNode(true) as SVGSVGElement
    const tokens = getComputedStyle(svg.current)
    for (const name of ['accent', 'text-secondary', 'signal-warning', 'border', 'panel']) {
      copy.style.setProperty('--' + name, tokens.getPropertyValue('--' + name))
    }
    copy.setAttribute('width', '1080')
    copy.setAttribute('height', String(height * 3))
    const data = new XMLSerializer().serializeToString(copy)
    if (!png) return downloadText('memory-timeline.svg', data, 'image/svg+xml')
    const src = URL.createObjectURL(new Blob([data], { type: 'image/svg+xml' }))
    setExportError(false)
    try {
      const image = new Image()
      image.src = src
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const context = canvas.getContext('2d')
      if (!context) throw new Error()
      context.drawImage(image, 0, 0)
      const a = document.createElement('a')
      a.download = 'memory-timeline.png'
      a.href = canvas.toDataURL('image/png')
      a.click()
    } catch {
      setExportError(true)
    } finally {
      URL.revokeObjectURL(src)
    }
  }
  return <details>
    <summary>Access timeline · {windows.length} intervals</summary>
    <div className="report-controls">
      <label>Timeline metric
        <select value={metric === 'bandwidth' && !canShowBandwidth ? 'misses' : metric} onChange={e => setMetric(e.target.value)}>
          <option value="misses">L1 misses</option>
          <option value="hits">L1 hits</option>
          <option value="fills">DRAM fills</option>
          {canShowBandwidth && <option value="bandwidth">Demand fill bandwidth</option>}
        </select>
      </label>
      {timed && samples.length > 1 && <label>Interval target
        <select value={target} onChange={e => { setTarget(Number(e.target.value)); setIndex(0); setZoom(false) }}>
          <option value={0}>Recorded intervals</option>
          {[1000, 10000, 100000].map(n => <option key={n} value={n}>{n.toLocaleString()} cycles</option>)}
        </select>
      </label>}
      {hasCosts && windows.length > 1 && <label>Column width
        <select value={scaled ? 'cycles' : 'equal'} onChange={e => setCycles(e.target.value === 'cycles')}>
          <option value="equal">Equal intervals</option>
          <option value="cycles">Estimated cycles</option>
        </select>
      </label>}
      {!!layers.length && <label>Map
        <select value={level ? layer : -1} onChange={e => setLayer(Number(e.target.value))}>
          <option value={-1}>Touches</option>
          {layers.map((name, i) => <option key={name} value={i}>{name} residency</option>)}
        </select>
      </label>}
      {windows.length > 1 && <button className="btn btn-small" onClick={() => setZoom(!zoomed)}>
        {zoomed ? 'Show all intervals' : 'Zoom to selection'}
      </button>}
    </div>
    {timed && target > 0 && <p>Grouped through the first sample at or beyond each target. The last group can be shorter.</p>}
    <p><span aria-live="polite">Intervals {first+1}–{first+span} in demand order.{scaled && ' Width shows estimated cost.'}</span> First {addresses.length} distinct lines.
      {level ? ` Filled cells were present in ${level} at interval end. A dash means unknown.`
        : ' Brighter cells mark more touches.'}</p>
    <svg ref={svg} viewBox={`0 0 360 ${height}`} width="100%" aria-label={`${bandwidth ? 'Demand fill bytes per estimated cycle' : label + ' per access'} and ${mapLabel} by line address`}>
      <rect width="360" height={height} fill="var(--panel)" />
      <g fontSize="10" fontFamily="monospace" fill="var(--text-secondary)">
        <text x="2" y={height-4}>{mapLabel} · {coverage}</text>
        <text x="2" y="16">{bandwidth ? `0–${ceiling.toPrecision(3)} B/cycle` : label + ' %'}</text>
        <text x="2" y="32">Intervals {first+1}–{first+span}</text>
        {scaled && <text x="2" y="44">Width by cycles</text>}
        {addresses.map((a, i) => <text x="2" y={58+i*11} key={a}>{a}</text>)}
      </g>
      {columns.map(({ w, x, width, inner, bar }, i) => <g key={first+i} transform={`translate(${130+x},0)`} onClick={() => setIndex(first+i)}>
        <title>Interval {first+i+1} · {readout(first+i)} · {bandwidth ? w.fills + ' fills' : count(w)} / {w.accesses} accesses</title>
        <rect width={width} height={height-16} fill="var(--border)" opacity={first+i === selected ? 1 : 0.25}/>
        {bandwidth && rates[first+i] == null
          ? <line y1="21" y2="21" x2={inner} stroke="var(--text-secondary)" />
          : <rect y={42-bar} width={inner} height={bar} fill="var(--signal-warning)" />}
        {w.touches.map((n, row) => {
          const mask = w.resident?.[row]
          if (level && mask == null) return <line key={row} x1="0" x2={inner}
            y1={54+row*11} y2={54+row*11} stroke="var(--text-secondary)"><title>Unknown</title></line>
          const intensity = level ? Number(Boolean((mask ?? 0) & (1 << layer))) : Math.sqrt(n/peak)
          return <rect key={row} y={49+row*11} width={inner} height={10}
            fill="var(--accent)" opacity={intensity}><title>{addresses[row]} · {level ? levels(mask, w.ways?.[row]) : `${n} accesses`}</title></rect>
        })}
        {selected === first+i && <rect width={width} height={height-16} stroke="var(--text-secondary)" fill="none"/>}
      </g>)}
    </svg>
    <input key={target} type="range" aria-label="Access interval" aria-valuetext={announcement} min="0" max={windows.length-1} value={selected}
      onChange={e => setIndex(e.target.valueAsNumber)} />
    <p aria-live="polite">{announcement}. Accesses {start+1}–{start+active.accesses} · {active.misses} L1 {active.misses === 1 ? 'miss' : 'misses'} · {active.fills} DRAM {active.fills === 1 ? 'fill' : 'fills'}</p>
    {!!evidence.trailingCycles && selected === windows.length - 1 &&
      <p>{evidence.trailingCycles.toLocaleString()} estimated cycles after the last demand are included in the run total.</p>}
    {elapsed != null && <p>Interval cost {elapsed.toLocaleString()} estimated cycles · {active.endCycles?.toLocaleString()} cumulative</p>}
    {!bandwidth && rates[selected] != null && <p>Demand fills · {rateText(rates[selected])} bytes per estimated cycle</p>}
    {sources.length > 0 && <div className="interval-sources">
      <strong>Most misses among retained lines</strong>
      {sources.length > 3 && <button className="text-action" onClick={() => setAllLines(!allLines)}>
        {allLines ? 'Show top three' : 'Show all ' + sources.length + ' in this interval'}
      </button>}
      {sources.slice(0, allLines ? undefined : 3).map(({ file, line, misses }) => {
        const tab = files.find(t => matchesEditorFile(file, t.name, files.length))
        return <button key={file + ':' + line} className="text-action" disabled={!tab || !line}
          onClick={() => tab && onJump(tab.id, line)}>
          <code>{sourceBasename(file)}:{line}</code><span>{missCount(misses)}</span>
        </button>
      })}
    </div>}
    {unattributed > 0 && <p>No source location for {missCount(unattributed)}.</p>}
    {unrepresented > 0 && <p>The source summary omits {missCount(unrepresented)} in this interval.
      It retains up to 24 locations ranked across the whole run.</p>}
    <details>
      <summary>Addresses in interval {selected + 1}</summary>
      <div className="report-scroll" tabIndex={0} role="region" aria-label="Line residency">
      <table><thead><tr><th scope="col">Line base</th><th scope="col">Accesses</th>{active.resident && <th scope="col">At interval end</th>}{cache && <th scope="col">Final L1</th>}{active.lastSource && <th scope="col">Last touch</th>}</tr></thead>
        <tbody>{addresses.map((address, row) => {
          const id = active.lastSource?.[row]
          const site = id == null ? undefined : evidence.touchSources?.[id]
          const tab = site && site.line > 0 && files.find(t => matchesEditorFile(site.file, t.name, files.length))
          const dirty = active.dirtyL1 != null && !!(active.dirtyL1 & (1 << row))
          return <tr key={address}>
          <th scope="row"><code>{address}</code></th><td>{active.touches[row] ?? 0}</td>
          {active.resident && <td>{levels(active.resident[row], active.ways?.[row])}{dirty && ' · L1 dirty'}</td>}
          {cache && <td>{residency(address, evidence.lineSize ?? 0, cache)}</td>}
          {active.lastSource && <td>{site && site.line > 0 && site.file !== 'unknown'
            ? <button className="text-action" disabled={!tab} onClick={() => tab && onJump(tab.id, site.line)}>
              {sourceBasename(site.file)}:{site.line}</button> : '—'}</td>}
        </tr>})}</tbody>
      </table></div>
    </details>
    <p>Images cover visible intervals. CSV covers the full timeline. Both include sampled addresses.</p>
    <button className="btn btn-small" onClick={() => save(false)}>Download SVG</button>{' '}
    <button className="btn btn-small" onClick={() => save(true)}>Download PNG</button>{' '}
    {exportError && <p role="alert">Could not create PNG. Try SVG instead.</p>}
    <button className="btn btn-small" onClick={saveCounts}>Interval CSV</button>
  </details>
}
