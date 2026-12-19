import { CoreModel } from './CoreModel'
import type { CustomCacheConfig } from '../types'
import { customLevels, presetLevels, invalidCache } from '../constants/options'
import { CacheStack } from './CacheStack'
import { Icon } from './Icon'

interface EmptyStateProps {
  outdated: boolean
  config: string
  customConfig: CustomCacheConfig
  targetSummary: string
  onSetup: () => void
  onCompareCPUs?: () => void
  onOpenLab?: () => void
  secondary: boolean
  onSplit?: () => void
}

export default function EmptyState({
  outdated, config, customConfig, targetSummary, onSetup,
  onCompareCPUs, onOpenLab, onSplit, secondary,
}: EmptyStateProps) {
  const levels = config === 'custom' ? customLevels(customConfig) : presetLevels(config)
  const issue = config === 'custom' && invalidCache(customConfig)
  return (
    <div className="empty-state">
      <div className="target-heading">
        <h2>{config === 'custom' ? 'Custom cache' : 'Processor model'}</h2>
        <button className="text-action" onClick={onSetup}><Icon name="tune" />Configure</button>
      </div>
      <p className="empty-state-target">{targetSummary}</p>
      <CoreModel config={config} />
      <CacheStack levels={levels} />
      {issue && <p role="alert" className="cache-error">{issue}</p>}
      {outdated && <p className="rerun-note" role="status">Code or settings changed. Run again to update the results.</p>}
      {!secondary && onCompareCPUs && onOpenLab && <nav className="empty-state-links" aria-label="Explore performance">
        <button className="empty-state-link" onClick={onOpenLab}>
          <Icon name="tune" /><strong>Hardware Lab</strong><span>Change issue width, prediction or memory latency.</span>
        </button>
        <button className="empty-state-link" onClick={onCompareCPUs}>
          <Icon name="cpu" /><strong>Compare CPUs</strong><span>Run this source on multiple processor models.</span>
        </button>
        {onSplit && <button className="empty-state-link" onClick={onSplit}>
          <Icon name="compare" /><strong>Split editor</strong><span>Compare code, CPU models or optimization flags.</span>
        </button>}
      </nav>}
    </div>
  )
}
