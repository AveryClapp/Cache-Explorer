import { ExportMenu } from './ExportMenu'
import { assessExperiment, coverageIssue } from '../utils/resultQuality'
import { formatPercent, formatRelativeChange } from '../utils/formatting'
import { formatTrustLabel, provenanceClass } from '../utils/provenance'
import { ComparisonProfiles } from './ComparisonProfiles'
import type { ExperimentTemplate } from '../constants'
import type { CacheResult, HardwareExperimentResult } from '../types'

interface ExperimentResultsModalProps {
  result: HardwareExperimentResult | null
  running: boolean
  error: string | null
  variantsText: string
  variantSourceLabel?: string | null
  hardwareConfigIds: string[]
  onToggleProfile: (id: string) => void
  templates: ExperimentTemplate[]
  selectedTemplateId: string
  templatePending: boolean
  onVariantsTextChange: (value: string) => void
  onTemplateChange: (value: string) => void
  onApplyTemplate: () => void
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
  result,
  running,
  error,
  variantsText,
  variantSourceLabel,
  hardwareConfigIds,
  onToggleProfile,
  templates,
  selectedTemplateId,
  templatePending,
  onVariantsTextChange,
  onTemplateChange,
  onApplyTemplate,
  onRun,
  onExportCSV,
  onExportJSON,
}: ExperimentResultsModalProps) {
  const assessment = result && assessExperiment(result, hardwareConfigIds)
  const winners = assessment?.winners ?? []
  const overall = assessment?.overall
  const selectedTemplate = templates.find(template => template.id === selectedTemplateId)

  return (
    <section className="batch-modal-overlay product-surface-overlay" aria-labelledby="hardware-experiment-title">
      <div
        className="batch-modal experiment-modal product-surface-panel"
        role="region"
        aria-labelledby="hardware-experiment-title"
      >
        <div className="batch-modal-header">
          <div className="product-surface-title">
            <h1 className="batch-modal-title" id="hardware-experiment-title">Compare code variants</h1>
            <p>Compare source variants across the CPU profiles in your run set.</p>
          </div>
          <div className="batch-modal-header-actions">
            {result && !running && <ExportMenu onExportCSV={onExportCSV} onExportJSON={onExportJSON} />}
          </div>
        </div>
        <div className="batch-modal-content">
          {templates.length > 0 && (
            <details className="template-picker" key={String(templatePending)} open={templatePending}>
              <summary>{templatePending ? 'Choose a template' : 'Change template'}</summary>
              <div className="experiment-template-bar">
                <label className="experiment-field experiment-template-field">
                  <span>Template</span>
                  <select
                    disabled={running}
                    value={selectedTemplateId}
                    onChange={event => onTemplateChange(event.target.value)}
                    aria-label="Variant template"
                  >
                    {templates.map(template => (
                      <option value={template.id} key={template.id}>{template.name}</option>
                    ))}
                  </select>
                </label>
                <div className="experiment-template-desc">
                  {selectedTemplate?.description || ''}
                  {selectedTemplate?.verifiedWorkloadId && (
                    <span className="experiment-template-verified">
                      Workload fixture {selectedTemplate.verifiedWorkloadId}
                    </span>
                  )}
                </div>
                <button className="btn experiment-template-apply" onClick={onApplyTemplate} disabled={running || !selectedTemplate}>
                  Apply
                </button>
              </div>
            </details>
          )}

          <ComparisonProfiles selected={hardwareConfigIds} onToggle={onToggleProfile} running={running} />
          <div className="experiment-controls">
            <label className="experiment-field">
              <span className="experiment-field-heading">
                <span>Variants</span>
                {variantSourceLabel && <span className="experiment-source-chip">{variantSourceLabel}</span>}
              </span>
              <textarea
                readOnly={Boolean(variantSourceLabel)}
                value={variantsText}
                onChange={event => onVariantsTextChange(event.target.value)}
                spellCheck={false}
                rows={3}
                aria-label="Code variants"
              />
            </label>
            <button className="btn-primary experiment-run" onClick={onRun} disabled={running || templatePending}>
              {running ? 'Running...' : 'Run'}
            </button>
          </div>

          {templatePending && (
            <div className="experiment-setup-notice" role="status">
              Apply this template to load its matching source and run settings before comparing variants.
            </div>
          )}

          {error && <div className="experiment-error" role="alert">{error}</div>}

          {running && (
            <div className="batch-loading">
              <span className="loading-spinner" />
              Comparing variants…
            </div>
          )}

          {assessment && !overall && (
            <p className="experiment-setup-notice" role="status">
              {assessment.complete ? 'The lowest estimated totals are tied.' : 'No overall ranking. Every variant needs a complete, unsampled estimate on each selected CPU.'}
              {result?.failures?.map(f => ` ${f.variant} on ${f.config}: ${f.type}.`)}
            </p>
          )}
          {overall && (
            <div className="experiment-overall-winner">
              <span className="experiment-overall-label">Overall</span>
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
                  <th>Variant</th>
                  <th>Hardware</th>
                  <th>Trust</th>
                  <th>Bottleneck</th>
                  <th>Estimated cycles</th>
                  <th>Change vs {result.baselineVariant}</th>
                  <th>L1D hit</th>
                  <th>Top source</th>
                </tr>
              </thead>
              <tbody>
                {result.summary.map(row => {
                  const rowResult = resultForSummaryRow(result, row)
                  const issue = coverageIssue(rowResult)
                  const showDelta = assessment?.comparable.has(row.config)
                  return (
                    <tr key={`${row.variant}-${row.config}`}>
                      <td data-label="Variant" className="config-name">{row.variant}</td>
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
                        {showDelta ? formatDelta(row.cycleDelta, row.cycleDeltaPercent) : '—'}
                      </td>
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
