import { useRef, useState } from 'react'
import type { CacheEvidence } from '../types'

export function AccessTimeline({ evidence }: { evidence: CacheEvidence }) {
  const [index, setIndex] = useState(0)
  const svg = useRef<SVGSVGElement>(null)
  const { windows = [], addresses = [] } = evidence
  if (!windows.length) return null
  const selected = Math.min(index, windows.length - 1)
  const active = windows[selected]
  const start = selected * windows[0].accesses
  const width = 224 / windows.length
  const peak = Math.max(1, ...windows.flatMap(w => w.touches))
  const height = 52 + addresses.length * 11
  function save() {
    if (!svg.current) return
    const copy = svg.current.cloneNode(true) as SVGSVGElement
    const tokens = getComputedStyle(svg.current)
    for (const name of ['accent', 'text-secondary', 'signal-warning', 'border', 'panel']) {
      copy.style.setProperty('--' + name, tokens.getPropertyValue('--' + name))
    }
    const a = document.createElement('a')
    a.download = 'memory-timeline.svg'
    a.href = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml' }))
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  return <details>
    <summary>Access timeline · {windows.length} intervals</summary>
    <p>L1 data miss rate above. Brighter cells mark more touches to the first {addresses.length} distinct cache lines.</p>
    <svg ref={svg} viewBox={`0 0 360 ${height}`} width="100%" aria-label="Miss rate and demand accesses by line address">
      <rect width="360" height={height} fill="var(--panel)" />
      <g fontSize="10" fontFamily="monospace" fill="var(--text-secondary)">
        <text x="2" y="16">L1 misses %</text>
        {addresses.map((a, i) => <text x="2" y={58+i*11} key={a}>{a}</text>)}
      </g>
      {windows.map((w, i) => <g key={i} transform={`translate(${130+i*width},0)`} onClick={() => setIndex(i)}>
        <rect width={width} height={height} fill="var(--border)" opacity={i === selected ? 1 : 0.25}/>
        <rect y={42*(1-w.misses/w.accesses)} width={width-1} height={42*w.misses/w.accesses} fill="var(--signal-warning)" />
        {w.touches.map((n, row) => <rect key={row} y={49+row*11} width={width-1} height={10}
          fill="var(--accent)" opacity={Math.sqrt(n/peak)}><title>{addresses[row]} · {n} accesses</title></rect>)}
        {selected === i && <rect width={width} height={height} stroke="var(--text-secondary)" fill="none"/>}
      </g>)}
    </svg>
    <input type="range" aria-label="Access interval" min="0" max={windows.length-1} value={selected}
      onChange={e => setIndex(e.target.valueAsNumber)} />
    <p aria-live="polite">Accesses {start+1}–{start+active.accesses} · {active.misses} L1 misses ({(100*active.misses/active.accesses).toFixed(1)}%) · {active.fills} DRAM fills</p>
    <details>
      <summary>Addresses in interval {selected + 1}</summary>
      <table><thead><tr><th scope="col">Line base</th><th scope="col">Accesses</th></tr></thead>
        <tbody>{addresses.map((address, row) => <tr key={address}>
          <th scope="row"><code>{address}</code></th><td>{active.touches[row] ?? 0}</td>
        </tr>)}</tbody>
      </table>
    </details>
    <button className="btn btn-small" onClick={save}>Download SVG</button>
  </details>
}
