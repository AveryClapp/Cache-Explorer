import { useEffect, useRef } from 'react'
import { ComparisonProfiles } from './ComparisonProfiles'
import { ExportMenu } from './ExportMenu'
import { coverageIssue } from '../utils/resultQuality'
import { formatPercent } from '../utils/formatting'
import { formatTrustLabel, provenanceClass } from '../utils/provenance'
import type { CacheResult } from '../types'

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

export function BatchResultsModal({ source, settings, onEditSource, results, error, running, profiles, onToggleProfile, onRun, onExportCSV, onExportJSON }: BatchResultsModalProps) {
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
                  <th>Estimated cycles</th>
                  <th>L1D hit</th>
                  <th>Top source</th>
                  <th>Events</th>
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
