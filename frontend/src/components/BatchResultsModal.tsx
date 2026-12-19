import { capacity, presetLevels } from '../constants/options'
import { hardwareLabel } from '../constants'
import { useEffect, useRef } from 'react'
import { ComparisonProfiles, ExecutionCells, ExecutionHeaders } from './ComparisonProfiles'
import { ExportMenu } from './ExportMenu'
import { coverageIssue } from '../utils/resultQuality'
import { formatPercent } from '../utils/formatting'
import { formatTrustLabel, provenanceClass } from '../utils/provenance'
import type { CacheResult, HardwareProfile } from '../types'

interface BatchResult {
  config: string
  result: CacheResult
}

interface BatchResultsModalProps {
  source: string
  settings: string
  onEditSource: () => void
  results: BatchResult[]
  error?: string | null
  running: boolean
  models: HardwareProfile[]
  profiles: string[]
  onToggleProfile: (id: string) => void
  onRun: () => void
  onExportCSV?: () => void
  onExportJSON?: () => void
}

function formatHardwareName(config: string, result: CacheResult) {
  return result.profile?.displayName || config.charAt(0).toUpperCase() + config.slice(1)
}

function formatBottleneck(result: CacheResult) {
  return result.summary?.primaryBottleneck || 'unknown'
}

function formatCycles(result: CacheResult) {
  const cycles = result.summary?.estimatedCycles
  return cycles ? cycles.toLocaleString() : '-'
}

function formatTopSource(result: CacheResult) {
  const source = result.summary?.topSource
  if (!source) return '-'
  const file = source.file.split('/').pop() || source.file
  return `${file}:${source.line}`
}

function bottleneckClass(result: CacheResult) {
  const bottleneck = formatBottleneck(result).toLowerCase().replace(/[^a-z0-9_-]/g, '-')
  return `bottleneck-chip ${bottleneck}`
}

function ProfilePreview({ profiles, models }: { profiles: string[]; models: HardwareProfile[] }) {
  const rows = profiles.map(id => ({ id, levels: presetLevels(id) }))
  const largest = [0, 1, 2].map(i => Math.max(...rows.map(row => row.levels[i]?.sizeKB ?? 0)))
  return (
    <div className="profile-preview">
      <h2>Processor models</h2>
      <p>The same program runs on each model. Compare the execution core, branch predictor and memory hierarchy.</p>
      {models.length > 0 && (
        <table aria-label="Selected CPU models" className="core-comparison">
          <thead><tr><th>CPU profile</th><th>Issue width</th><th>Reorder window</th><th>Branch predictor</th><th>DRAM latency</th></tr></thead>
          <tbody>
            {profiles.map(id => {
              const model = models.find(profile => profile.id === id)?.details
              const core = model?.executionCore
              return (
                <tr key={id}>
                  <th scope="row">{hardwareLabel(id)}</th>
                  <td data-label="Issue width">{core ? `${core.issueWidth} per cycle` : '—'}</td>
                  <td data-label="Reorder window">{core ? `${core.robSize} instructions` : '—'}</td>
                  <td data-label="Branch predictor">{core?.branchPredictor ?? '—'}</td>
                  <td data-label="DRAM latency">{model?.memory ? `${model.memory.dramCycles} cycles` : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      <h2>Cache capacity</h2>
      <p>Bars compare the same cache level across CPUs.</p>
      <table aria-label="Selected CPU cache capacities">
        <thead>
          <tr><th>CPU profile</th><th className="tier-0">L1 data</th><th className="tier-1">L2</th><th className="tier-2">L3</th></tr>
        </thead>
        <tbody>
          {rows.map(({ id, levels }) => (
            <tr key={id}>
              <th scope="row">{hardwareLabel(id)}</th>
              {largest.map((max, i) => {
                const level = levels[i]
                return <td key={i}>
                  {level ? capacity(level.sizeKB) : '—'}
                  <div className={`tier-${i}`} aria-hidden="true">
                    {level && <span style={{ width: `${level.sizeKB / max * 100}%` }} />}
                  </div>
                </td>
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function BatchResultsModal({ models, source, settings, onEditSource, results, error, running, profiles, onToggleProfile, onRun, onExportCSV, onExportJSON }: BatchResultsModalProps) {
  const total = profiles.length
  const heading = useRef<HTMLHeadingElement>(null)
  const wasRunning = useRef(running)
  useEffect(() => {
    if (wasRunning.current && !running) heading.current?.focus()
    wasRunning.current = running
  }, [running])

  return (
    <section className="batch-modal-overlay product-surface-overlay" aria-labelledby="hardware-comparison-title">
      <div
        className="batch-modal product-surface-panel"
        role="region"
        aria-labelledby="hardware-comparison-title"
      >
        <div className="batch-modal-header">
          <div className="product-surface-title">
            <h1 className="batch-modal-title" id="hardware-comparison-title">Compare across CPUs</h1>
            <p className="comparison-source"><code>{source}</code> · {settings}{' '}
              <button className="source-jump" onClick={onEditSource}>Edit in Analyze</button>
            </p>
          </div>
          <div className="batch-modal-header-actions">
            <button className="btn-primary" onClick={onRun} disabled={running}>
              {running ? 'Comparing...' : results.length > 0 ? 'Run again' : 'Run comparison'}
            </button>
            {results.length > 0 && !running && <ExportMenu onExportCSV={onExportCSV} onExportJSON={onExportJSON} />}
          </div>
        </div>
        <div className="batch-modal-content">
          <ComparisonProfiles key={String(running)} selected={profiles} onToggle={onToggleProfile} running={running} />
          {!running && !error && !results.length && <ProfilePreview models={models} profiles={profiles} />}
          {running && results.length < total && (
            <div className="batch-loading" role="status">
              <span className="loading-spinner" />
              Analyzing... ({results.length}/{total} complete)
            </div>
          )}
          {!running && (error || results.length > 0) && (
            <h2 ref={heading} tabIndex={-1} className="comparison-heading">
              {results.length ? 'Comparison results' : 'No hardware results'}
            </h2>
          )}
          {error && <p role="alert">{error}</p>}
          {results.length > 0 && (
            <table className="batch-results-table">
              <thead>
                <tr>
                  <th>Hardware</th>
                  <th>Trust</th>
                  <th>Bottleneck</th>
                  <th className="numeric">Estimated cycles</th>
                  <ExecutionHeaders />
                  <th className="numeric">L1D hit</th>
                  <th>Top source</th>
                  <th className="numeric">Events</th>
                </tr>
              </thead>
              <tbody>
                {results.map(({ config, result: r }) => {
                  const issue = coverageIssue(r)
                  const l1 = r.levels.l1d || r.levels.l1
                  return (
                    <tr key={config}>
                      <td data-label="Hardware" className="config-name">{formatHardwareName(config, r)}</td>
                      <td data-label="Trust">
                        <span className={`provenance-inline ${issue ? 'directional' : provenanceClass(r.provenance)}`}>
                          {issue || formatTrustLabel(r.provenance)}
                        </span>
                      </td>
                      <td data-label="Bottleneck"><span className={bottleneckClass(r)}>{formatBottleneck(r)}</span></td>
                      <td data-label="Estimated cycles">{formatCycles(r)}</td>
                      <ExecutionCells result={r} />
                      <td data-label="L1D hit" className={l1 && l1.hitRate > 0.9 ? 'good' : 'warning'}>{l1 ? formatPercent(l1.hitRate) : '-'}</td>
                      <td data-label="Top source" className="source-cell" title={r.summary?.topSource ? `${r.summary.topSource.file}:${r.summary.topSource.line}` : undefined}>
                        {formatTopSource(r)}
                      </td>
                      <td data-label="Events">{r.events.toLocaleString()}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </section>
  )
}
