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

export function BatchResultsModal({ results, error, running, profiles, onToggleProfile, onRun, onExportCSV, onExportJSON }: BatchResultsModalProps) {
  const total = profiles.length
  const showEmptyState = !running && results.length === 0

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
            <p>Run the same code on the selected CPU profiles.</p>
          </div>
          <div className="batch-modal-header-actions">
            <button className="btn-primary" onClick={onRun} disabled={running}>
              {running ? 'Comparing...' : results.length > 0 ? 'Run again' : 'Run comparison'}
            </button>
            {results.length > 0 && !running && <ExportMenu onExportCSV={onExportCSV} onExportJSON={onExportJSON} />}
          </div>
        </div>
        <div className="batch-modal-content">
          <ComparisonProfiles selected={profiles} onToggle={onToggleProfile} running={running} />
          {running && results.length < total && (
            <div className="batch-loading">
              <span className="loading-spinner" />
              Analyzing... ({results.length}/{total} complete)
            </div>
          )}
          {showEmptyState && (
            <div className={`batch-empty-state${error ? ' error' : ''}`} role={error ? 'alert' : 'status'}>
              <div className="batch-empty-title">{error ? 'No hardware results' : 'Ready to compare'}</div>
              <div className="batch-empty-desc">
                {error || 'Uses the current source and settings from Analyze.'}
              </div>
              <div className="batch-empty-meta">{total} {total === 1 ? 'profile' : 'profiles'} requested</div>
            </div>
          )}
          {!showEmptyState && error && <p role="alert">{error}</p>}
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
