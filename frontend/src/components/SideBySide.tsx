import { HARDWARE_OPTIONS, OPT_LEVEL_OPTIONS } from '../constants/options'
import type { CacheResult } from '../types'
import { canCompare, coverageIssue, estimatedCycles, executionMetrics, l1Misses, memoryMisses } from '../utils/resultQuality'
import './SideBySide.css'

type Settings = { config: string; optLevel: string }

export function SplitSettings({ a, b, onA, onB, active, select }: {
  a: Settings; b: Settings; onA: (value: Settings) => void; onB: (value: Settings) => void
  active: 'A' | 'B'; select: (side: 'A' | 'B') => void
}) {
  return (
    <div className="pair-settings">
      {(['A', 'B'] as const).map(label => {
        const [settings, update] = label === 'A' ? [a, onA] : [b, onB]
        return (
          <div key={label} className={`pair-${label}`}>
            <button type="button" aria-pressed={active === label} onClick={() => select(label)}
              title={`Inspect ${label}`}>{label}</button>
            <select aria-label={`CPU ${label}`} value={settings.config}
              onChange={event => { update({ ...settings, config: event.target.value }); select(label) }}>
              {HARDWARE_OPTIONS.filter(o => o.value !== 'custom' || a.config === 'custom' || b.config === 'custom')
                .map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <select aria-label={`Optimization ${label}`} value={settings.optLevel}
              onChange={event => { update({ ...settings, optLevel: event.target.value }); select(label) }}>
              {OPT_LEVEL_OPTIONS.map(o => <option key={o.value} value={o.value} title={o.desc}>{o.label}</option>)}
            </select>
          </div>
        )
      })}
    </div>
  )
}

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 })

export function PairResults({ a, b }: { a: CacheResult; b: CacheResult }) {
  const cyclesA = estimatedCycles(a)
  const cyclesB = estimatedCycles(b)
  const comparable = canCompare(a, cyclesA) && canCompare(b, cyclesB)
  const issues = [a, b].map((result, i) => {
    const issue = coverageIssue(result) || (!canCompare(result, estimatedCycles(result)) && 'No cycle estimate')
    return issue ? `${i === 0 ? 'A' : 'B'} · ${issue}` : null
  }).filter(Boolean)
  const metricsA = executionMetrics(a)
  const metricsB = executionMetrics(b)
  const rows = [
    ['Estimated cycles', cyclesA, cyclesB],
    ['IPC', metricsA.ipc, metricsB.ipc],
    ['Mispredictions', metricsA.mispredicts, metricsB.mispredicts],
    ['L1 data misses', l1Misses(a), l1Misses(b)],
    ['Misses to memory', memoryMisses(a), memoryMisses(b)],
  ] as const
  return (
    <div className="pair-results" role="region" aria-label="Comparison results">
      {!comparable && <p role="status">Changes unavailable. {issues.join(' • ')}</p>}
      <table>
        <thead><tr><th scope="col">Metric</th><th scope="col">A</th><th scope="col">B</th><th scope="col">B − A</th></tr></thead>
        <tbody>
          {rows.map(([name, left, right]) => {
            if (left == null && right == null) return null
            const change = comparable && left != null && right != null ? right - left : null
            const pct = change != null && left ? Math.abs(change / left * 100) : null
            const sign = change && change > 0 ? '+' : ''
            const cycles = name === 'Estimated cycles'
            return (
              <tr key={name}>
                <th scope="row">{name}</th>
                <td>{left == null ? '—' : number.format(left)}</td>
                <td>{right == null ? '—' : number.format(right)}</td>
                <td className={cycles && change ? change < 0 ? 'fewer' : 'more' : ''}>
                  {change == null ? '—' : sign + number.format(change)}
                  {pct != null && change !== 0 && <span> ({sign || '−'}{pct.toFixed(1)}%)</span>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
