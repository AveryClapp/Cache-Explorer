import { HARDWARE_OPTIONS, OPT_LEVEL_OPTIONS } from '../constants/options'
import type { CacheResult, CustomCacheConfig } from '../types'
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
        const [{ config, optLevel }, update] = label === 'A' ? [a, onA] : [b, onB]
        return (
          <div key={label} className={`pair-${label}`}>
            <button type="button" aria-pressed={active === label} onClick={() => select(label)}
              title={`Inspect ${label}`}><span>Edit </span>{label}</button>
            <select aria-label={`CPU ${label}`} value={config}
              onChange={event => { update({ optLevel, config: event.target.value }); select(label) }}>
              {HARDWARE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <select aria-label={`Optimization ${label}`} value={optLevel}
              onChange={event => { update({ config, optLevel: event.target.value }); select(label) }}>
              {OPT_LEVEL_OPTIONS.map(o => <option key={o.value} value={o.value} title={o.desc}>{o.label}</option>)}
            </select>
          </div>
        )
      })}
    </div>
  )
}

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 })

type Report = Settings & { error: boolean; customConfig: CustomCacheConfig }

function customLabel(cache: CustomCacheConfig, other: Report) {
  const differences = (['l1', 'l2', 'l3'] as const).flatMap(level => {
    const size = cache[`${level}Size`]
    const ways = cache[`${level}Assoc`]
    const parts = []
    if (size !== other.customConfig[`${level}Size`]) parts.push(size ? `${size / 1024} KiB` : 'off')
    if (size && ways !== other.customConfig[`${level}Assoc`]) parts.push(`${ways}-way`)
    return parts.length ? [`${level.toUpperCase()} ${parts.join(' ')}`] : []
  })
  if (cache.lineSize !== other.customConfig.lineSize) differences.push(`${cache.lineSize} B lines`)
  return other.config === 'custom' && differences.length ? differences.join(' · ') : 'Custom'
}

export function ReportSwitch({ side, select, a, b }: {
  side: 'A' | 'B'; select: (side: 'A' | 'B') => void
  a: Report; b: Report
}) {
  return (
    <div className="report-switch" role="group" aria-label="Inspect report">
      {(['A', 'B'] as const).map(label => {
        const { config, optLevel, error, customConfig } = label === 'A' ? a : b
        const profile = config === 'custom'
          ? customLabel(customConfig, label === 'A' ? b : a)
          : HARDWARE_OPTIONS.find(o => o.value === config)?.label ?? config
        return (
          <button key={label} aria-pressed={side === label} onClick={() => select(label)}
            aria-label={`Report ${label}${error ? ' · Error' : ''}`} aria-describedby={`report-config-${label}`}>
            Report {label}{error && ' · Error'}
            <span id={`report-config-${label}`}>{profile} · {optLevel}</span>
          </button>
        )
      })}
    </div>
  )
}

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
