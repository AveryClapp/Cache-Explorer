import { useState, type ReactNode } from 'react'
import type { CacheResult } from '../types'
import type { SourceNavigation } from './AccessTimeline'
import { MemoryEvidencePanel } from './MemoryEvidencePanel'
import { TopologyPanel } from './TopologyPanel'
import { MemoryTiming } from './MemoryTiming'
import { PrefetchStatsPanel } from './PrefetchStatsPanel'
import { AdvancedStatsPanel } from './AdvancedStatsPanel'
import { ExecutionEnginePanel } from './ExecutionEnginePanel'
import { HardwareProfilePanel } from './HardwareProfilePanel'
import { LevelDetail, TLBDetail } from './CacheDetailComponents'
import { SourceAnnotationsPanel } from './SourceAnnotationsPanel'
import { CacheGrid } from './CacheGrid'

// Defer expensive tables and the cache grid until the reader asks for them.
function Section({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="report-section" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary><strong>{title}</strong><span>{hint}</span></summary>
      {open && <div className="result-detail-sections">{children}</div>}
    </details>
  )
}

interface Props extends SourceNavigation {
  result: CacheResult
  baselineResult?: CacheResult | null
  diffMode: boolean
}

export default function ReportDetails({ result, baselineResult, diffMode, ...navigation }: Props) {
  const [core, setCore] = useState(0)
  const execution = result.subsystems?.execution ?? result.execution
  const branch = execution?.available && execution.branchPrediction
  const annotations = result.sourceAnnotations?.filter(row => row.metrics.cycles > 0)
  const topology = result.subsystems?.topology
  return (
    <div className="report-sections">
      {(execution || result.advancedStats) && (
        <Section title="CPU execution" hint={branch && branch.total ? `${branch.mispredictions.toLocaleString()} branch mispredicts` : 'Pipeline and instructions'}>
          {execution && <ExecutionEnginePanel execution={execution} />}
          {result.advancedStats && <AdvancedStatsPanel stats={result.advancedStats} />}
        </Section>
      )}
      {!!annotations?.length && (
        <Section title="Source attribution" hint="Stalls by line and cause">
          <SourceAnnotationsPanel annotations={annotations} />
        </Section>
      )}
      {(result.subsystems?.memorySystem || result.subsystems?.cacheEvidence || result.prefetch) && (
        <Section title="Memory behavior" hint="Demand and miss causes">
          <MemoryEvidencePanel result={result} {...navigation} />
          {result.prefetch && <PrefetchStatsPanel stats={result.prefetch} />}
        </Section>
      )}
      <Section title="Cache and timing" hint="Latency and per-level counters">
        <MemoryTiming result={result} baselineResult={baselineResult} diffMode={diffMode} />
        <div className="details-grid">
          <LevelDetail name="L1 Data" stats={result.levels.l1d || result.levels.l1!} />
          {result.levels.l1i && <LevelDetail name="L1 Instruction" stats={result.levels.l1i} />}
          <LevelDetail name="L2" stats={result.levels.l2} />
          {(result.cacheConfig?.l3?.sizeKB ?? 0) > 0 && <LevelDetail name="L3" stats={result.levels.l3} />}
        </div>
        {result.tlb && (
          <div className="tlb-grid">
            <TLBDetail name="Data TLB" stats={result.tlb.dtlb} />
            <TLBDetail name="Instruction TLB" stats={result.tlb.itlb} />
          </div>
        )}
        {result.cacheState && (
          <div className="panel">
            <div className="panel-header">
              <span className="panel-title">L1 cache grid</span>
              <span className="panel-badge">Final State</span>
            </div>
            <CacheGrid cacheState={result.cacheState.l1d} selectedCore={core} onCoreChange={setCore} compact />
          </div>
        )}
      </Section>
      {(result.profile || topology) && (
        <Section title="Hardware model" hint={result.profile?.displayName || 'Topology and coherence'}>
          {result.profile && <HardwareProfilePanel profile={result.profile} cacheConfig={result.cacheConfig} />}
          <TopologyPanel topology={topology} coherence={result.coherence} />
        </Section>
      )}
    </div>
  )
}
