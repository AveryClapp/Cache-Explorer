import { useState } from 'react'
import { ExportMenu } from './ExportMenu'
import { assessExperiment, coverageIssue } from '../utils/resultQuality'
import { formatPercent, formatRelativeChange } from '../utils/formatting'
import { formatTrustLabel, provenanceClass } from '../utils/provenance'
import { ComparisonProfiles, ExecutionCells, ExecutionHeaders } from './ComparisonProfiles'
import type { CacheResult, ExperimentVariantSource, HardwareExperimentResult } from '../types'

interface ExperimentResultsModalProps {
  result: HardwareExperimentResult | null
  running: boolean
  error: string | null
  onOpenPair: () => void
  onEditSource: () => void
  variantsText: string
  sources: ExperimentVariantSource[] | null
  editorFiles: { code: string }[]
  variantSourceLabel?: string | null
  hardwareConfigIds: string[]
  onToggleProfile: (id: string) => void
  onVariantsTextChange: (value: string) => void
  onRun: () => void
  onExportCSV?: () => void
  onExportJSON?: () => void
}

function formatCycles(value: number | null | undefined) {
  return typeof value === 'number' ? value.toLocaleString() : '-'
}

function formatDelta(value: number | null | undefined, percent: number | null | undefined) {
  if (typeof value !== 'number') return '-'
  if (value === 0) return '0'
  const pct = typeof percent === 'number' ? ` (${formatRelativeChange(percent)})` : ''
  return `${value > 0 ? '+' : ''}${value.toLocaleString()}${pct}`
}

function formatTopSource(row: HardwareExperimentResult['summary'][number]) {
  if (!row.topSource) return '-'
  const file = row.topSource.file.split('/').pop() || row.topSource.file
  return `${file}:${row.topSource.line}`
}

function deltaClass(value: number | null | undefined) {
  if (typeof value !== 'number' || value === 0) return 'neutral'
  return value < 0 ? 'good' : 'warning'
}

function bottleneckClass(value: string) {
  const bottleneck = value.toLowerCase().replace(/[^a-z0-9_-]/g, '-')
  return `bottleneck-chip ${bottleneck}`
}

function resultForSummaryRow(result: HardwareExperimentResult, row: HardwareExperimentResult['summary'][number]): CacheResult | undefined {
  return result.variants[row.variant]?.configs[row.config]
}

export function ExperimentResultsModal({
  result, running, error, onOpenPair, onEditSource, variantsText, variantSourceLabel, sources, editorFiles,
  hardwareConfigIds, onToggleProfile, onVariantsTextChange, onRun, onExportCSV, onExportJSON,
}: ExperimentResultsModalProps) {
  const assessment = result && assessExperiment(result, hardwareConfigIds)
  const winners = assessment?.winners ?? []
  const overall = assessment?.overall
  // Keep each CPU’s baseline and alternative together.
  const rows = result?.summary.slice().sort((a, b) => hardwareConfigIds.indexOf(a.config) - hardwareConfigIds.indexOf(b.config))
  const builds = sources?.map(v => v.defines?.length ? `${v.id}:${v.defines.join(',')}` : v.id)
    ?? variantsText.split('\n').map(line => line.trim()).filter(Boolean)
  const [reviewed, setReviewed] = useState<Set<string>>(() => new Set())
  const review = new Map<string, string[]>()
  if (!variantSourceLabel) {
    const fromEditor: string[] = []
    for (const v of sources ?? []) {
      const code = v.files?.[0].code ?? v.code
      if (code === undefined) fromEditor.push(v.id)
      else review.set(code, [...(review.get(code) ?? []), v.id])
    }
    if (!sources || fromEditor.length) {
      for (const { code } of editorFiles)
        review.set(code, [...(review.get(code) ?? []), ...(sources ? fromEditor : ['Shared editor'])])
    }
  }
  const pending = [...review.keys()].some(code => !reviewed.has(code))

  return (
    <section className="batch-modal-overlay product-surface-overlay" aria-labelledby="hardware-experiment-title">
      <div
        className="batch-modal experiment-modal product-surface-panel"
        role="region"
        aria-labelledby="hardware-experiment-title"
      >
        <div className="batch-modal-header">
          <div className="product-surface-title">
            <h1 className="batch-modal-title" id="hardware-experiment-title">{variantSourceLabel ? 'Workload comparison' : 'Shared comparison'}</h1>
            <p>Compare implementations on the same CPU models. The first build is the baseline for each processor.</p>
          </div>
          <div className="batch-modal-header-actions">
            {result && !running && <ExportMenu onExportCSV={onExportCSV} onExportJSON={onExportJSON} />}
          </div>
        </div>
        <div className="batch-modal-content">
          <div className="build-source">
            <strong>{variantSourceLabel || (sources ? 'Shared builds' : 'Build definitions')}</strong>
            <button className="text-action" disabled={running} onClick={onEditSource}>View in Analyze</button>
            <button className="text-action" disabled={running} onClick={onOpenPair}>Split editor</button>
          </div>
          {sources ? (
            <div className="build-list">{builds.map(line => <code key={line}>{line}</code>)}</div>
          ) : (
            <label className="experiment-field">
              One build per line, with optional definitions like mask:USE_MASK=1
              <textarea value={variantsText} onChange={event => onVariantsTextChange(event.target.value)} disabled={running}
                spellCheck={false} rows={3} aria-label="Build definitions" />
            </label>
          )}
          {[...review].map(([code, ids], i) => (
            <details key={i} className="build-review">
              <summary>{reviewed.has(code) ? 'Reviewed' : 'Review source'} · {ids.join(', ')}</summary>
              <pre tabIndex={0}>{code}</pre>
              <label><input type="checkbox" checked={reviewed.has(code)} onChange={event => {
                const next = new Set(reviewed)
                if (event.target.checked) next.add(code)
                else next.delete(code)
                setReviewed(next)
              }} /> I reviewed this shared source and trust it to run</label>
            </details>
          ))}
          <ComparisonProfiles selected={hardwareConfigIds} onToggle={onToggleProfile} running={running} />
          <div className="build-footer">
            <p>{builds.length} {builds.length === 1 ? 'build' : 'builds'} × {hardwareConfigIds.length} {hardwareConfigIds.length === 1 ? 'CPU profile' : 'CPU profiles'}
              {builds[0] && <> · Baseline <code>{builds[0].split(':')[0]}</code></>}</p>
            <button className="btn-primary experiment-run" onClick={onRun} disabled={running || pending || !builds.length}>
              {running ? 'Comparing…' : builds.length === 1 ? 'Run single build' : 'Compare builds'}
            </button>
          </div>
          {error && <div className="experiment-error" role="alert">{error}</div>}

          {running && (
            <div className="batch-loading">
              <span className="loading-spinner" />
              Running each build on the selected CPU models…
            </div>
          )}

          {assessment && !overall && (
            <p className="experiment-setup-notice" role="status">
              {builds.length === 1 ? 'Add another build under Build definitions to see changes against this baseline.' : assessment.complete ? 'The lowest estimated totals are tied.' : 'No overall ranking. Every build needs a complete, unsampled estimate on each selected CPU.'}
              {result?.failures?.map(f => ` ${f.variant} on ${f.config}: ${f.type}.`)}
            </p>
          )}
          {overall && (
            <div className="experiment-overall-winner">
              <span className="experiment-overall-label">Lowest total across CPUs</span>
              <span className="experiment-overall-variant">{overall.variant}</span>
              <span className="experiment-overall-cycles">{formatCycles(overall.cycles)} cycles</span>
            </div>
          )}

          {winners.length > 0 && (
            <div className="experiment-winners">
              {winners.map(row => (
                <div className="experiment-winner-row" key={row.config}>
                  <span className="experiment-winner-hardware">{row.profile?.displayName || row.config}</span>
                  <span className="experiment-winner-variant">{row.variant}</span>
                  <span className={deltaClass(row.cycleDelta)}>
                    {formatDelta(row.cycleDelta, row.cycleDeltaPercent)}
                  </span>
                </div>
              ))}
            </div>
          )}

          {result && result.summary.length > 0 && (
            <table className="batch-results-table experiment-results-table">
              <thead>
                <tr>
                  <th>Build</th>
                  <th>Hardware</th>
                  <th>Trust</th>
                  <th>Bottleneck</th>
                  <th className="numeric">Estimated cycles</th>
                  <th className="numeric">Change vs {result.baselineVariant}</th>
                  <ExecutionHeaders />
                  <th className="numeric">L1D hit</th>
                  <th>Top source</th>
                </tr>
              </thead>
              <tbody>
                {rows?.map(row => {
                  const rowResult = resultForSummaryRow(result, row)
                  const issue = coverageIssue(rowResult)
                  const showDelta = assessment?.comparable.has(row.config)
                  return (
                    <tr key={`${row.variant}-${row.config}`} className={row.variant === result.baselineVariant ? 'baseline-build' : undefined}>
                      <td data-label="Build" className="config-name">{row.variant}</td>
                      <td data-label="Hardware">{row.profile?.displayName || row.config}</td>
                      <td data-label="Trust">
                        <span className={`provenance-inline ${issue ? 'directional' : provenanceClass(rowResult?.provenance)}`}>
                          {issue || formatTrustLabel(rowResult?.provenance)}
                        </span>
                      </td>
                      <td data-label="Bottleneck">
                        {row.primaryBottleneck && row.primaryBottleneck !== 'unknown'
                          ? <span className={bottleneckClass(row.primaryBottleneck)}>{row.primaryBottleneck}</span>
                          : <span title="The execution model is off for this run (loop caching skips events), so there is no bottleneck estimate.">Not estimated</span>}
                      </td>
                      <td data-label="Estimated cycles">{row.estimatedCycles ? formatCycles(row.estimatedCycles) : '—'}</td>
                      <td data-label="Change vs baseline" className={deltaClass(showDelta ? row.cycleDelta : null)}>
                        {row.variant === result.baselineVariant ? 'Baseline' : showDelta ? formatDelta(row.cycleDelta, row.cycleDeltaPercent) : '—'}
                      </td>
                      <ExecutionCells result={rowResult} />
                      <td data-label="L1D hit">{typeof row.hitRates?.l1d === 'number' ? formatPercent(row.hitRates.l1d) : '-'}</td>
                      <td data-label="Top source" className="source-cell" title={row.topSource ? `${row.topSource.file}:${row.topSource.line}` : undefined}>
                        {formatTopSource(row)}
                      </td>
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
