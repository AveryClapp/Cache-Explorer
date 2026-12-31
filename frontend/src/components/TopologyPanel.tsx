import { useState } from 'react'
import type { TopologyEvidence, CacheResult } from '../types'

export function TopologyPanel({ topology, coherence }: { topology?: TopologyEvidence; coherence?: CacheResult['coherence'] }) {
  if (!topology) return null
  const copies = topology.contention?.every(row => row.invalidatedCopies != null)
  return <section className="panel">
    <div className="panel-header"><h3 className="panel-title">Topology &amp; coherence</h3><span className="execution-badge">{topology.available ? 'Modeled' : 'Unavailable'}</span></div>
    <div className="panel-content">
      {!topology.available ? <p>{topology.reason}</p> : <>
        <p>{topology.activeCores} modeled {topology.activeCores === 1 ? 'core' : 'cores'} · L1 {topology.l1Scope} · L2 {topology.l2Scope} · L3 {topology.l3Scope}</p>
        {topology.threadMapping && <p>Thread mapping · {topology.threadMapping}</p>}
        {coherence?.modifiedForwards != null && <p>{coherence.invalidations} invalidating writes · {coherence.modifiedForwards} modified-data forwards on reads</p>}
        {!!topology.contention?.length && <details>
          <summary>Contended lines · ranked by {copies ? 'copies invalidated' : 'invalidating writes'} per access</summary>
          <p>Up to 12 retained lines. A store that invalidates several peer copies counts once. This can include true sharing.</p>
          {topology.contention.some(row => row.invalidatedCopiesByWriter) && <div className="report-scroll" tabIndex={0} role="region" aria-label="Contention by writing core">
            <table className="contention-map">
              <caption>Copies invalidated by writing core · shading shows share of row</caption>
              <thead><tr><th scope="col">Line</th>{topology.contention[0].byCore.map((_, i) =>
                <th key={i} scope="col">C{i}</th>)}</tr></thead>
              <tbody>{topology.contention.map(row => <tr key={row.address}>
                <th scope="row"><code>{row.address}</code></th>
                {row.invalidatedCopiesByWriter?.map((n, i) => <td key={i}
                  style={{ background: `color-mix(in srgb, var(--accent) ${30 * n / Math.max(1, row.invalidatedCopies ?? 0)}%, transparent)` }}>
                  {n.toLocaleString()}
                </td>)}
              </tr>)}</tbody>
            </table>
          </div>}
          {topology.contention.map(row => <details key={row.address}>
            <summary><code>{row.address}</code> · {((copies ? row.invalidatedCopies! : row.invalidatingWrites) / row.accesses).toFixed(2)} {copies ? 'copies' : 'invalidating writes'} per access
            </summary>
            <p>{row.invalidatingWrites} invalidating writes / {row.accesses} accesses ({(100*row.invalidatingWrites/row.accesses).toFixed(1)}%)</p>
            <div className="core-shares">{row.byCore.map((n, i) => n > 0 && <label key={i}>
              Core {i}<meter min={0} max={row.accesses} value={n} />{n.toLocaleString()} accesses
            </label>)}</div>
          </details>)}
        </details>}
        <details><summary>Coherence timeline · {topology.observedEvents || 0} observed cross-core events</summary>
          {topology.events?.length ? <CoherenceHistory events={topology.events} /> :
            <p>No cross-core snoops observed. Contention may still occur in other runs.</p>}
          {!!topology.omittedEvents && <p>{topology.omittedEvents} earlier events omitted. Only the latest 256 are retained.</p>}
        </details>
        <details><summary>Topology limits</summary>{topology.caveats?.map(note => <p key={note}>{note}</p>)}</details>
      </>}
    </div>
  </section>
}

function CoherenceHistory({ events }: { events: NonNullable<TopologyEvidence['events']> }) {
  const [selected, setSelected] = useState('')
  const addresses = [...new Set(events.map(event => event.address))]
  const address = addresses.includes(selected) ? selected : ''
  const rows = address ? events.filter(event => event.address === address) : events

  return <>
    <label className="coherence-line">Cache line
      <select value={address} onChange={e => setSelected(e.target.value)}>
        <option value="">All lines</option>
        {addresses.map(line => <option key={line}>{line}</option>)}
      </select>
    </label>
    <div className="report-scroll coherence-timeline" role="region" tabIndex={0} aria-label="Peer state changes">
      <table>
        <thead><tr><th>Event</th><th>From → to</th><th>Target L1</th></tr></thead>
        <tbody>{rows.map(event => <tr key={event.sequence}>
          <td>#{event.sequence} {event.type === 'invalidate-for-write' ? 'Invalidate' :
            event.type === 'read-shared' ? 'Read' : event.type === 'modified-data-forward' ? 'Forward' : event.type}
            {!address && <code>{event.address}</code>}
          </td>
          <td>{event.sourceCore} → {event.targetCore < 0 ? 'Memory' : event.targetCore}</td>
          <td>{event.targetBefore && event.targetAfter ? `${event.targetBefore} → ${event.targetAfter}` : '—'}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <div className="coherence-key">
      {['Modified', 'Exclusive', 'Shared', 'Invalid'].map(state =>
        <span key={state}><code>{state[0]}</code> {state}</span>)}
    </div>
    {rows.some(row => row.type === 'modified-data-forward') &&
      <p>A forward records the data transfer separately from the change in state.</p>}
  </>
}
