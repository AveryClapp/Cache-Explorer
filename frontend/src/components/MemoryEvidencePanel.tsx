import { useState } from 'react'
import { AccessTimeline, type SourceNavigation } from './AccessTimeline'
import { coverageIssue } from '../utils/resultQuality'
import type { CacheResult, CacheEvidenceLine } from '../types'

const location = (file: string, line: number) => `${file.split(/[/\\]/).pop() || '(unattributed)'}:${line}`

// Same order as LineEvidence.transitions in the native report.
const patterns = [
  ['same line', 'Most accesses stay within one cache line. Inspect reuse before changing the layout.'],
  ['forward', 'Mostly contiguous forward reads or writes. Inspect prefetch coverage before changing the traversal.'],
  ['reverse', 'Mostly contiguous reverse steps. Compare against a forward traversal if dependencies permit.'],
  ['repeated stride', 'Repeated strides dominate. Try making the contiguous dimension the inner loop and check misses in Split.'],
  ['other', ''],
]

function AccessPattern({ row, fullTrace }: { row: CacheEvidenceLine; fullTrace: boolean }) {
  const [recent, setRecent] = useState(false)
  // Unattributed events can combine unrelated instruction streams.
  if (!row.file || row.file === 'unknown' || row.line <= 0) return null
  const limited = recent && row.recentTransitions?.length === patterns.length
  const counts = limited ? row.recentTransitions : row.transitions
  const total = limited ? 999 : row.accesses - 1
  if (!counts || total < 1 || counts.length !== patterns.length || counts.reduce((a, b) => a+b, 0) !== total) return null
  const dominant = counts.findIndex(n => n > total / 2)
  return <>
    {row.recentTransitions && <label><input type="checkbox" checked={recent} onChange={e => setRecent(e.target.checked)} /> Last 1,000 accesses here</label>}
    <p>Successive cache lines here · {counts.flatMap((n, i) =>
      n ? [patterns[i][0] + ' ' + (n * 100 / total).toFixed(1) + '%'] : []).join(' · ')}</p>
    {fullTrace && row.accesses >= 16 && dominant >= 0 && patterns[dominant][1] && <p>{patterns[dominant][1]}</p>}
  </>
}

export function MemoryEvidencePanel({ result, ...navigation }: { result: CacheResult } & SourceNavigation) {
  const fidelity = result.provenance?.fidelity
  const issue = coverageIssue(result)
  const fullTrace = !issue && fidelity?.trace === 'full' && fidelity.sampleRate === 1 && !fidelity.cacheSegments
  const coverage = (issue ?? (fullTrace ? 'Full' : 'Unverified')) +
    (fidelity?.sampleRate ? ` · 1:${fidelity.sampleRate}` : '') + (fidelity?.cacheSegments ? ' · Segments' : '')
  const memory = result.subsystems?.memorySystem
  const evidence = result.subsystems?.cacheEvidence
  if (!memory && !evidence) return null
  return <section className="panel">
    <div className="panel-header"><h3 className="panel-title">Memory evidence</h3><span className="execution-badge">Modeled / estimated</span></div>
    <div className="panel-content">
      {memory?.available ? <>
        <p>{memory.dramDemandFillBytes?.toLocaleString()} bytes of demand DRAM fills. {memory.pressureAvailable
          ? `Estimated demand pressure: ${((memory.bandwidthPressure || 0) * 100).toFixed(1)}% of the assumed service capacity.`
          : 'Bandwidth pressure unavailable: the trace has no instruction-count basis.'}</p>
        {memory.pressureAvailable && memory.bandwidthPressure != null && memory.assumedBandwidthBytesPerCycle &&
          <p>Modeled demand <strong>{(memory.bandwidthPressure * memory.assumedBandwidthBytesPerCycle).toLocaleString(undefined, { maximumSignificantDigits: 3 })}</strong> of {memory.assumedBandwidthBytesPerCycle} assumed bytes per cycle.</p>}
        {memory.loadFills != null && memory.storeFills != null && <p>
          Loads triggered {memory.loadFills.toLocaleString()} fills and stores triggered {memory.storeFills.toLocaleString()}.
        </p>}
        {memory.pressureWithoutDramStalls != null && <details>
          <summary>Demand without DRAM stalls</summary>
          Holding traffic fixed and subtracting exposed DRAM stalls from estimated cycles would require
          {' '}{(memory.pressureWithoutDramStalls * 100).toLocaleString(undefined, { maximumSignificantDigits: 3 })}%
          of assumed capacity. This sensitivity check cannot establish actual saturation.
        </details>}
        <p>The model assumes {memory.assumedMlp} independent misses can overlap. It excludes prefetches and dirty writebacks.</p>
        {memory.pressureAvailable && memory.classification === 'bandwidth-pressure' &&
          <p>High demand (at least 80% of assumed capacity). Try blocking to reuse loaded lines, then check “Misses to memory” in Split. That count may include instruction fetches.</p>}
        {memory.pressureAvailable && memory.classification === 'latency-pressure' &&
          <p>Latency dominates. Test prefetching on regular streams and check whether misses and estimated cycles both fall.</p>}
        {memory.saturationWarning && <p role="status">Demand exceeds the assumed bandwidth capacity. The latency-only cycle estimate is below the demand service floor.</p>}
      </> : <p>{memory?.reason}</p>}
      {evidence?.available ? <>
        <AccessTimeline {...navigation} hasL3={!!result.cacheConfig?.l3?.sizeKB} coverage={coverage} evidence={evidence}
          cache={result.cacheState?.l1d.length === 1 ? result.cacheState.l1d[0] : undefined} />
        <h4>Why did this line miss?</h4>
        <p>{evidence.coverage} Addresses below are cache-line bases ({evidence.lineSize} bytes).</p>
        {evidence.lines?.map(row => <details key={`${row.file}:${row.line}`} className="memory-evidence-row">
          <summary>{location(row.file, row.line)} · {row.misses.toLocaleString()} L1 misses / {row.accesses.toLocaleString()} accesses</summary>
          <AccessPattern row={row} fullTrace={fullTrace} />
          <p>Observed sample: {row.sample.address}, set {row.sample.set}, tag {row.sample.tag}. Served by {['', 'L1', 'L2', 'L3', 'DRAM', 'victim buffer'][row.sample.hitLevel]}; {row.sample.missClass}.</p>
          <p>Stride: {row.sample.strideBytes === null ? 'unknown' : `${row.sample.strideBytes} bytes`}. Reuse gap: {row.sample.reuseGapAccesses === null ? 'not in bounded history' : `${row.sample.reuseGapAccesses} intervening accesses`}. Useful hardware prefetch on this access: {row.sample.prefetched ? 'yes' : 'no'}.</p>
          <p>{row.compulsory} compulsory, {row.capacity} capacity-heuristic, {row.conflict} conflict-heuristic, {row.unclassified} unclassified misses. DTLB misses: {row.tlbMisses}.</p>
          {row.sample.competitor && <p>Previously observed in the same set: {row.sample.competitor.address} at {location(row.sample.competitor.file, row.sample.competitor.line)}. This is not proof of eviction causality.</p>}
        </details>)}
        {!!evidence.omittedSourceAccesses && <p>{evidence.omittedSourceAccesses.toLocaleString()} source accesses omitted from the bounded explanation sample.</p>}
        <details><summary>Evidence limits</summary>{[...(memory?.caveats || []), ...(evidence.caveats || [])].map(note => <p key={note}>{note}</p>)}</details>
      </> : <p>{evidence?.reason}</p>}
    </div>
  </section>
}
