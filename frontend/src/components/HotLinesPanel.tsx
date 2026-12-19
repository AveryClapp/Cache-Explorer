import { formatPercent } from '../utils/formatting'
import { matchesEditorFile, sourceBasename, sourceLineKey } from '../utils/sourcePath'
import {
  LINE_METRICS,
  availableLineMetrics,
  formatMetricCount,
  lineMetricInfo,
  lineHeat,
  reportedTotal,
  type LineMetric,
} from '../utils/lineMetrics'
import type { HotLine, FileTab } from '../types'

interface HotLinesPanelProps {
  hotLines: HotLine[]
  baselineHotLines?: HotLine[]
  diffMode?: boolean
  files: FileTab[]
  selectedFile: string
  onFileChange: (file: string) => void
  metric: LineMetric
  onMetricChange: (metric: LineMetric) => void
  onJump: (id: string, line: number) => void
}

interface RankedLine extends HotLine {
  value: number
  delta?: number
  isNew?: boolean
}

export function HotLinesPanel({
  hotLines,
  baselineHotLines,
  diffMode,
  files,
  selectedFile,
  onFileChange,
  metric,
  onMetricChange,
  onJump,
}: HotLinesPanelProps) {
  const info = lineMetricInfo(metric)
  const metrics = availableLineMetrics(hotLines)
  const valueOf = (line: HotLine) => info.read(line) ?? 0
  // A miss on a line touched once is noise, not a hot spot.
  const counts = (line: HotLine) =>
    valueOf(line) > 0 && (metric === 'stallCycles' || metric === 'branchMispredictions' || line.hits + line.misses > 1)

  const significant = hotLines.filter(counts)
  const total = reportedTotal(hotLines, metric)

  // Only compare against a baseline that reports the same metric.
  const comparable = Boolean(diffMode && baselineHotLines?.some(line => info.read(line) !== undefined))
  const baselineLookup = new Map<string, HotLine>()
  if (comparable) {
    for (const line of baselineHotLines!) baselineLookup.set(sourceLineKey(line.file, line.line), line)
  }

  const matchedKeys = new Set<string>()
  const ranked: RankedLine[] = significant.map(line => {
    const key = sourceLineKey(line.file, line.line)
    const baseline = baselineLookup.get(key)
    const value = valueOf(line)
    if (baseline && valueOf(baseline) > 0) {
      matchedKeys.add(key)
      return { ...line, value, delta: value - valueOf(baseline) }
    }
    return { ...line, value, isNew: comparable }
  })

  const resolved = comparable
    ? baselineHotLines!.filter(line => counts(line) && !matchedKeys.has(sourceLineKey(line.file, line.line)))
    : []

  if (comparable) {
    // Regressions (new or grown lines) first, largest first.
    const regression = (line: RankedLine) => line.isNew ? line.value : Math.max(line.delta ?? 0, 0)
    ranked.sort((a, b) => regression(b) - regression(a) || b.value - a.value)
  } else {
    ranked.sort((a, b) => b.value - a.value)
  }

  if (ranked.length === 0 && metrics.length <= 1) return null

  const filter = significant.some(line => line.file === selectedFile) ? selectedFile : ''
  const filtered = ranked.filter(line => !filter || line.file === filter)
  const shown = filtered.slice(0, 10)
  const uniqueFiles = new Set(significant.map(line => line.file).filter(Boolean))

  const sources = new Map<FileTab, string[]>()

  return (
    <section className="hotlines-panel" aria-label="Hot lines">
      <div className="hotlines-heading">
        <h3>Hot lines</h3>
        {shown.length < filtered.length && <span>{shown.length} of {filtered.length}</span>}
        {metrics.length > 1 && (
          <label className="hotline-metric" title={info.hint}>
            <span>Rank by</span>
            <select
              value={metric}
              onChange={event => onMetricChange(event.target.value as LineMetric)}
              aria-label="Rank hot lines by"
            >
              {LINE_METRICS.filter(option => metrics.includes(option.id)).map(option => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </select>
          </label>
        )}
      </div>

      {!diffMode && shown.length > 0 && (
        <p className="hotline-caption">Percentages show each line’s share of {info.label.toLowerCase()} across all reported lines.</p>
      )}
      {uniqueFiles.size > 1 && (
        <div className="file-filter">
          <label htmlFor="hot-line-file-select">File</label>
          <select id="hot-line-file-select" value={filter} onChange={event => onFileChange(event.target.value)}>
            <option value="">All files</option>
            {Array.from(uniqueFiles).sort().map(file => (
              <option key={file} value={file}>{sourceBasename(file)}</option>
            ))}
          </select>
        </div>
      )}

      {shown.length === 0 ? (
        <div className="hotspots-empty">No line has {info.label.toLowerCase()} in this run.</div>
      ) : (
        <div className="hotspots">
          {shown.map(line => {
            const file = files.find(tab => matchesEditorFile(line.file, tab.name, files.length))
            if (file && !sources.has(file)) sources.set(file, file.code.split('\n'))
            const sourceLine = file && sources.get(file)?.[line.line - 1]?.trim()
            const share = line.value / total
            const classes = ['hotspot']
            if (!diffMode && share >= .5) classes.push('dominant')
            if (comparable && line.isNew) classes.push('hotspot-new')
            else if (comparable && (line.delta ?? 0) > 0) classes.push('hotspot-regression')

            const rate = metric === 'l1Misses' ? `, ${formatPercent(line.missRate)} miss rate` : ''
            const weight = `${formatPercent(share)} of ${info.label.toLowerCase()} on reported lines`
            const location = line.file ? `${sourceBasename(line.file)}:${line.line}` : `Line ${line.line}`

            return (
              <button
                type="button"
                key={sourceLineKey(line.file, line.line)}
                className={classes.join(' ')}
                title={`${location}: ${formatMetricCount(line.value, metric)} (${weight}${rate})`}
                aria-description={weight + rate}
                disabled={sourceLine === undefined}
                onClick={() => file && onJump(file.id, line.line)}
              >
                <span className="hotspot-track" aria-hidden="true">
                  <span className={diffMode ? 'low' : lineHeat(share)} style={{ width: `${share * 100}%` }} />
                </span>
                <span className="hotspot-location">{location}</span>
                <code className="hotspot-code">{sourceLine ?? ''}</code>
                <span className="hotspot-stats">
                  {comparable && line.isNew && <span className="hotspot-badge new">New</span>}
                  {formatMetricCount(line.value, metric)}
                  {!diffMode && <span className="hotspot-share" title={weight}>{formatPercent(share)}</span>}
                  {comparable && line.delta !== undefined && line.delta !== 0 && (
                    <span className={`hotspot-delta ${line.delta > 0 ? 'negative' : 'positive'}`}>
                      {line.delta > 0 ? '▲' : '▼'} {Math.abs(line.delta).toLocaleString()}
                    </span>
                  )}
                </span>
              </button>
            )
          })}
        </div>
      )}

      {resolved.length > 0 && (
        <details className="resolved-section">
          <summary className="resolved-header">
            <span className="resolved-icon">✓</span>
            {resolved.length} resolved hot line{resolved.length !== 1 ? 's' : ''}
          </summary>
          <div className="hotspots resolved">
            {resolved.slice(0, 5).map(line => (
              <div key={sourceLineKey(line.file, line.line)} className="hotspot hotspot-resolved">
                <span className="hotspot-location">
                  {line.file ? `${sourceBasename(line.file)}:${line.line}` : `Line ${line.line}`}
                </span>
                <span />
                <span className="hotspot-stats resolved">Was {formatMetricCount(valueOf(line), metric)}</span>
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  )
}
