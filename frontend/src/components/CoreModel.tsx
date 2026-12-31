import { useEffect, useState } from 'react'
import { API_BASE } from '../constants/config'
import type { HardwareProfile } from '../types'

export function CoreModel({ config }: { config: string }) {
  const [profile, setProfile] = useState<HardwareProfile>()
  useEffect(() => {
    if (config === 'custom') return
    const request = new AbortController()
    fetch(`${API_BASE}/profiles/${encodeURIComponent(config)}`, { signal: request.signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => { if (!request.signal.aborted && data?.id === config) setProfile(data) })
      .catch(() => { /* The editor also runs offline. */ })
    return () => request.abort()
  }, [config])
  const details = profile?.id === config ? profile.details : undefined
  const core = details?.executionCore
  if (!core || !details?.memory) return null
  return (
    <dl className="core-model">
      <div><dt>Issue width</dt><dd>{core.issueWidth} per cycle</dd></div>
      <div><dt>Reorder window</dt><dd>{core.robSize} instructions</dd></div>
      <div><dt>Branch predictor</dt><dd>{core.branchPredictor}</dd></div>
      <div><dt>DRAM latency</dt><dd>{details.memory.dramCycles} cycles</dd></div>
      {details.prefetch && <div><dt>Default prefetch</dt><dd>{details.prefetch.activePolicy}
        {details.prefetch.activePolicy !== 'none' && ' ×' + details.prefetch.activeDegree}</dd></div>}
    </dl>
  )
}
