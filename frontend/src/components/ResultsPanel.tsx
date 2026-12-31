import { coverageIssue } from '../utils/resultQuality'
import type { LineMetric } from '../utils/lineMetrics'
import type { FileTab } from '../types'
import type { CacheResult, ErrorResult, Stage } from '../types'
import { ErrorDisplay } from './ErrorDisplay'
import { MetricCards } from './MetricCards'
import { DiffSummary } from './DiffSummary'
import { BottleneckSummaryPanel } from './BottleneckSummaryPanel'
import { ResultProvenancePanel } from './ResultProvenancePanel'
import { TraceCompletenessNotice } from './TraceCompletenessNotice'
import { FalseSharingDisplay } from './FalseSharingDisplay'
import { HotLinesPanel } from './HotLinesPanel'
import { SuggestionsPanel } from './SuggestionsPanel'
import { LoadingState } from './LoadingState'
import { Icon } from './Icon'
import type { CustomCacheConfig } from '../types'
import { lazy, Suspense, useLayoutEffect, useRef, type ReactNode } from 'react'

const ReportDetails = lazy(() => import('./ReportDetails'))
const EmptyState = lazy(() => import('./EmptyState'))

// Resize the pane without re-rendering the report or the Monaco model.
function Pane({ mobile, hidden, children }: { mobile: boolean; hidden: boolean; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null)
  const handle = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = panel.current
    const grip = handle.current
    if (!el || !grip) return
    const observer = new ResizeObserver(() => {
      grip.setAttribute('aria-valuemax', String(window.innerWidth - 360))
      grip.setAttribute('aria-valuenow', String(el.offsetWidth))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [mobile])
  const resize = (pixels?: number) => {
    if (!panel.current) return
    const width = Math.max(340, Math.min(window.innerWidth - 360, pixels ?? 0))
    panel.current.style.width = pixels === undefined ? '' : `${width}px`
  }

  return (
    <div ref={panel} className={`results-panel${hidden ? ' mobile-hidden' : ''}`}>
      {!mobile && (
        <div ref={handle} className="pane-handle" role="separator" tabIndex={0}
          aria-label="Analysis pane width" aria-orientation="vertical" aria-valuemin={340}
          title="Drag or use arrow keys to resize. Double-click to reset."
          onDoubleClick={() => resize()}
          onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={e => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(window.innerWidth - e.clientX)
          }}
          onKeyDown={e => {
            if (e.key === 'Enter') resize()
            else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault()
              resize(panel.current!.offsetWidth + (e.key === 'ArrowLeft' ? 32 : -32))
            }
          }}
        />
      )}
      {children}
    </div>
  )
}

interface ResultsPanelProps {
  result: CacheResult | null
  baselineResult: CacheResult | null
  baselineConfig?: string | null
  error: ErrorResult | null
  isLoading: boolean
  stage: Stage
  longRunning: boolean
  diffMode: boolean
  outdated: boolean
  files: FileTab[]
  selectedHotLineFile: string
  onHotLineFileChange: (file: string) => void
  lineMetric: LineMetric
  onLineMetricChange: (metric: LineMetric) => void
  onJump: (id: string, line: number) => void
  setup: ReactNode
  actions: ReactNode
  targetSummary: string
  onSetup: () => void
  config: string
  customConfig: CustomCacheConfig
  onCompareCPUs?: () => void
  onOpenLab?: () => void
  onSplit?: () => void
  comparison?: ReactNode
  secondary: boolean
  isMobile: boolean
  mobilePane: 'editor' | 'results'
}

export function ResultsPanel({
  result,
  baselineResult,
  baselineConfig,
  error,
  isLoading,
  stage,
  longRunning,
  diffMode,
  outdated,
  files,
  selectedHotLineFile,
  onHotLineFileChange,
  lineMetric,
  onLineMetricChange,
  onJump,
  setup, actions,
  targetSummary,
  onSetup, config, customConfig,
  onCompareCPUs,
  onOpenLab,
  onSplit, comparison, secondary,
  isMobile,
  mobilePane,
}: ResultsPanelProps) {
  const scroll = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [result, error, isLoading])
  const comparable = !coverageIssue(result) && !coverageIssue(baselineResult)

  if (setup) return <Pane mobile={isMobile} hidden={false}>{setup}</Pane>

  return (
    <Pane mobile={isMobile} hidden={isMobile && mobilePane !== 'results'}>
      {actions && (
        <div className="results-header">
          <span className="results-title"><Icon name="chart" />{result ? "Results" : "Analysis"}</span>
          {actions}
        </div>
      )}
      <div className="results-scroll" ref={scroll}>
        {comparison}
        {error && <ErrorDisplay error={error} files={files} onJump={onJump} />}

        {result && (
          <>
            {/* Partial trace: abnormal exit or event limit */}
            <TraceCompletenessNotice completeness={result.traceCompleteness} />

            {/* Diff Summary Panel */}
            {diffMode && baselineResult && (
              <DiffSummary result={result} baselineResult={baselineResult} baselineConfig={baselineConfig} />
            )}

            {/* The answer first, then the numbers behind it */}
            {result.events === 0
              ? <p role="status">No events were recorded. Try running without sampling.</p>
              : result.summary && <BottleneckSummaryPanel files={files} onJump={onJump} summary={result.summary} execution={result.subsystems?.execution ?? result.execution} coverage={coverageIssue(result)} />}
            {!secondary && onCompareCPUs && onOpenLab && <div className="report-actions">
              {onSplit && <button className="text-action" onClick={onSplit}><Icon name="compare" />Split editor</button>}
              <button className="text-action" onClick={onCompareCPUs}><Icon name="cpu" />Compare CPUs</button>
              <button className="text-action" onClick={onOpenLab}><Icon name="tune" />Hardware Lab</button>
            </div>}

            {/* Source lines with the most misses: the primary answer */}
            <HotLinesPanel
              hotLines={result.hotLines}
              baselineHotLines={diffMode && baselineResult ? baselineResult.hotLines : undefined}
              diffMode={diffMode && comparable}
              files={files}
              selectedFile={selectedHotLineFile}
              onFileChange={onHotLineFileChange}
              metric={lineMetric}
              onMetricChange={onLineMetricChange}
              onJump={onJump}
            />

            <MetricCards result={result} baselineResult={baselineResult} diffMode={diffMode && comparable} />
            {result.suggestions && <SuggestionsPanel suggestions={result.suggestions} />}

            {result.coherence?.falseSharingLimited && (
              <p role="status" className="trace-completeness-notice warning">
                False sharing history reached its limit. Some shared lines and earlier accesses may be missing.
              </p>
            )}
            {result.coherence && result.coherence.falseSharingEvents > 0 && !result.falseSharing?.length && (
              <div className="panel warning">
                <div className="panel-header">
                  <span className="panel-title">Possible false sharing</span>
                  <span className="panel-badge">{result.coherence.falseSharingEvents}</span>
                </div>
              </div>
            )}

            {result.falseSharing && result.falseSharing.length > 0 && (
              <FalseSharingDisplay
                falseSharing={result.falseSharing}
                lineSize={result.cacheConfig?.l1d?.lineSize || 64}
              />
            )}

            <Suspense fallback={null}>
              <ReportDetails files={outdated ? [] : files} onJump={onJump} result={result} baselineResult={baselineResult} diffMode={diffMode && comparable} />
            </Suspense>

            {/* How this result was produced */}
            <ResultProvenancePanel result={result} />
          </>
        )}

        {isLoading && <LoadingState stage={stage} longRunning={longRunning} />}

        {!result && !error && !isLoading && (
          <Suspense fallback={null}>
            <EmptyState
              outdated={outdated}
              targetSummary={targetSummary}
              onSetup={onSetup} config={config} customConfig={customConfig}
              onCompareCPUs={onCompareCPUs}
              onOpenLab={onOpenLab}
              onSplit={onSplit} secondary={secondary}
            />
          </Suspense>
        )}
      </div>
    </Pane>
  )
}
