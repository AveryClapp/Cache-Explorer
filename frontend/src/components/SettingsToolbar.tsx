import { useState, useEffect, useRef } from 'react'
import { Icon } from './Icon'
import { StyledSelect } from './StyledSelect'
import type { CustomCacheConfig } from '../types'
import {
  HARDWARE_OPTIONS,
  invalidCache,
  OPT_LEVEL_OPTIONS,
  PREFETCH_OPTIONS,
  LIMIT_OPTIONS,
  SAMPLE_OPTIONS,
  FAST_MODE_OPTIONS,
} from '../constants/options'

// Format number for display
const formatLimit = (n: number): string => {
  if (n === 0) return '0'
  if (n >= 1_000_000 && n % 1_000_000 === 0) return (n / 1_000_000) + 'M'
  if (n >= 1_000 && n % 1_000 === 0) return (n / 1_000) + 'K'
  return String(n)
}

// Parse shorthand like "10M", "500K", "2.5M", or plain numbers
const parseLimit = (input: string): number | null => {
  const s = input.trim().toUpperCase()
  if (!s) return null
  const match = s.match(/^(\d+\.?\d*)\s*(M|K|B)?$/)
  if (!match) return null
  const num = parseFloat(match[1])
  if (isNaN(num) || num < 0) return null
  const suffix = match[2]
  if (suffix === 'M') return Math.round(num * 1_000_000)
  if (suffix === 'K') return Math.round(num * 1_000)
  if (suffix === 'B') return Math.round(num * 1_000_000_000)
  return Math.round(num)
}

const PRESET_LIMITS = ['10000', '50000', '100000', '500000', '1000000', '2000000']
const labelOf = (options: { value: string; label: string }[], value: string) =>
  options.find(option => option.value === value)?.label

interface RunSetupButtonProps {
  side?: 'A' | 'B'
  config: string
  optLevel: string
  prefetchPolicy: string
  eventLimit: number
  sampleRate: number
  fastMode: boolean
  open: boolean
  onToggle: () => void
}

/** Header control: shows the CPU profile and opt level, opens the run setup panel. */
export function RunSetupButton({
  side,
  config,
  optLevel,
  prefetchPolicy,
  eventLimit,
  sampleRate,
  fastMode,
  open,
  onToggle,
}: RunSetupButtonProps) {
  const configLabel = labelOf(HARDWARE_OPTIONS, config) ?? config
  const optLabel = labelOf(OPT_LEVEL_OPTIONS, optLevel) ?? optLevel
  const details = [
    `Mode: ${labelOf(FAST_MODE_OPTIONS, String(fastMode)) ?? (fastMode ? 'Fast' : 'Full')}`,
    `Prefetch: ${labelOf(PREFETCH_OPTIONS, prefetchPolicy) ?? prefetchPolicy}`,
    `Sample: ${labelOf(SAMPLE_OPTIONS, String(sampleRate)) ?? `1:${sampleRate}`}`,
    `Limit: ${PRESET_LIMITS.includes(String(eventLimit)) ? labelOf(LIMIT_OPTIONS, String(eventLimit)) : formatLimit(eventLimit)}`,
  ]

  return (
    <button
      type="button"
      className={`run-setup-button${open ? ' active' : ''}`}
      onClick={onToggle}
      title={details.join('\n')}
      aria-label={`Run setup${side ? ' ' + side : ''}: ${configLabel}, ${optLabel}`}
      aria-expanded={open}
      aria-controls="settings-toolbar-advanced"
    >
      <Icon name="tune" />
      <span className="run-setup-token">{side && `${side} · `}{configLabel}</span>
      <span className="run-setup-separator" aria-hidden="true">·</span>
      <span className="run-setup-token">{optLabel}</span>
      <span className="run-setup-caret" aria-hidden="true">▾</span>
    </button>
  )
}

interface SettingsToolbarProps {
  side?: 'A' | 'B'
  onClose: () => void
  config: string
  optLevel: string
  prefetchPolicy: string
  customConfig: CustomCacheConfig
  eventLimit: number
  sampleRate: number
  fastMode: boolean
  cacheSegments: boolean
  onConfigChange: (c: string) => void
  onOptLevelChange: (o: string) => void
  onPrefetchChange: (p: string) => void
  onCustomConfigChange: (c: CustomCacheConfig) => void
  onEventLimitChange: (n: number) => void
  onSampleRateChange: (n: number) => void
  onFastModeChange: (f: boolean) => void
  onCacheSegmentsChange: (v: boolean) => void
}

/** Run settings occupy the analysis pane, keeping the source in view. */
export function SettingsToolbar({
  side,
  onClose,
  config,
  optLevel,
  prefetchPolicy,
  customConfig,
  eventLimit,
  sampleRate,
  fastMode,
  cacheSegments,
  onConfigChange,
  onOptLevelChange,
  onPrefetchChange,
  onCustomConfigChange,
  onEventLimitChange,
  onSampleRateChange,
  onFastModeChange,
  onCacheSegmentsChange,
}: SettingsToolbarProps) {
  const [customLimitMode, setCustomLimitMode] = useState(false)
  const [customLimitText, setCustomLimitText] = useState('')
  const customLimitRef = useRef<HTMLInputElement>(null)

  const isCustomLimit = !PRESET_LIMITS.includes(String(eventLimit))

  // Focus the custom input when entering custom mode
  useEffect(() => {
    if (customLimitMode && customLimitRef.current) {
      customLimitRef.current.focus()
    }
  }, [customLimitMode])

  const limitSelectValue = isCustomLimit ? 'custom' : String(eventLimit)

  return (
    <section className="settings-toolbar" aria-label="Run setup">
      <div className="results-header">
        <h2 className="results-title"><Icon name="tune" />Run setup{side && ` · ${side}`}</h2>
        <button className="text-action" onClick={onClose}>Done</button>
      </div>
      <div className="settings-toolbar-advanced run-setup-panel" id="settings-toolbar-advanced">
        <div className="toolbar-advanced-section run-target-section">
          <span className="toolbar-advanced-label">Processor and compiler</span>
          <div className="toolbar-run-controls">
            <div className="toolbar-group">
              <label>CPU profile</label>
              <StyledSelect
                label="CPU profile"
                value={config}
                options={HARDWARE_OPTIONS}
                onChange={onConfigChange}
              />
            </div>

            <div className="toolbar-group">
              <label>Optimization</label>
              <StyledSelect
                label="Optimization level"
                value={optLevel}
                options={OPT_LEVEL_OPTIONS}
                onChange={onOptLevelChange}
              />
            </div>
            <div className="toolbar-group">
              <label>Prefetch{side && ' (both)'}</label>
              <StyledSelect
                label="Prefetch policy"
                value={prefetchPolicy}
                options={PREFETCH_OPTIONS}
                onChange={onPrefetchChange}
              />
            </div>

          </div>
        </div>

        <div className="toolbar-advanced-section run-fidelity-section">
          <span className="toolbar-advanced-label">Trace and simulation{side && ' · both'}</span>
          <div className="toolbar-run-controls">
            <div className="toolbar-group">
              <label title="Fast mode disables 3C miss classification for ~3x speedup">Miss classification</label>
              <StyledSelect
                label="Simulation mode"
                value={String(fastMode)}
                options={FAST_MODE_OPTIONS}
                onChange={(v) => onFastModeChange(v === 'true')}
              />
            </div>

            <div className="toolbar-group">
              <label>Sample rate</label>
              <StyledSelect
                label="Sample rate"
                value={String(sampleRate)}
                options={SAMPLE_OPTIONS}
                onChange={(v) => onSampleRateChange(parseInt(v))}
              />
            </div>

            <div className="toolbar-group">
              <label>Event limit</label>
              {customLimitMode ? (
                <div className="limit-custom-input">
                  <input
                    ref={customLimitRef}
                    type="text"
                    placeholder="Max 2M"
                    value={customLimitText}
                    onChange={(e) => setCustomLimitText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        const parsed = parseLimit(customLimitText)
                        if (parsed !== null && parsed > 0) {
                          onEventLimitChange(parsed)
                          setCustomLimitMode(false)
                          setCustomLimitText('')
                        }
                      } else if (e.key === 'Escape') {
                        e.preventDefault()
                        setCustomLimitMode(false)
                        setCustomLimitText('')
                      }
                    }}
                    onBlur={() => {
                      const parsed = parseLimit(customLimitText)
                      if (parsed !== null && parsed > 0) {
                        onEventLimitChange(parsed)
                      }
                      setCustomLimitMode(false)
                      setCustomLimitText('')
                    }}
                    className="custom-limit"
                    aria-label="Custom event limit"
                  />
                </div>
              ) : (
                <StyledSelect
                  label="Event limit"
                  value={limitSelectValue}
                  options={isCustomLimit
                    ? LIMIT_OPTIONS.map(o => o.value === 'custom' ? { ...o, label: formatLimit(eventLimit) } : o)
                    : LIMIT_OPTIONS
                  }
                  onChange={(v) => {
                    if (v === 'custom') {
                      setCustomLimitMode(true)
                      setCustomLimitText('')
                    } else {
                      onEventLimitChange(parseInt(v))
                    }
                  }}
                />
              )}
            </div>
            <label className="loop-option">
              <input type="checkbox" checked={cacheSegments} onChange={e => onCacheSegmentsChange(e.target.checked)} />
              Reuse repeated loop segments
            </label>
            <p className="setup-note">Loop reuse speeds up simulation but disables CPU cycle estimates.</p>
          </div>
        </div>

        {config === 'custom' && (
          <div className="toolbar-advanced-section custom-cache-section">
            {invalidCache(customConfig) && <p className="cache-error" role="alert">{invalidCache(customConfig)}</p>}
            <span className="toolbar-advanced-label">Custom cache</span>
            <div className="toolbar-cache-config">
              <div className="cache-config-group">
                <span className="cache-config-title">Line size</span>
                <select aria-label="Cache line size" value={customConfig.lineSize} onChange={e => onCustomConfigChange({ ...customConfig, lineSize: parseInt(e.target.value) })}>
                  <option value={32}>32 B</option>
                  <option value={64}>64 B</option>
                  <option value={128}>128 B</option>
                </select>
              </div>
              <div className="cache-config-group">
                <span className="cache-config-title">L1 data</span>
                <select aria-label="L1 data size" value={customConfig.l1Size} onChange={e => onCustomConfigChange({ ...customConfig, l1Size: parseInt(e.target.value) })}>
                  <option value={8192}>8 KiB</option>
                  <option value={16384}>16 KiB</option>
                  <option value={32768}>32 KiB</option>
                  <option value={49152}>48 KiB</option>
                  <option value={65536}>64 KiB</option>
                </select>
                <select aria-label="L1 data associativity" value={customConfig.l1Assoc} onChange={e => onCustomConfigChange({ ...customConfig, l1Assoc: parseInt(e.target.value) })}>
                  <option value={4}>4-way</option>
                  <option value={8}>8-way</option>
                  <option value={12}>12-way</option>
                  <option value={16}>16-way</option>
                </select>
              </div>
              <div className="cache-config-group">
                <span className="cache-config-title">L2</span>
                <select aria-label="L2 size" value={customConfig.l2Size} onChange={e => onCustomConfigChange({ ...customConfig, l2Size: parseInt(e.target.value) })}>
                  <option value={131072}>128 KiB</option>
                  <option value={262144}>256 KiB</option>
                  <option value={524288}>512 KiB</option>
                  <option value={1048576}>1 MiB</option>
                  <option value={2097152}>2 MiB</option>
                </select>
                <select aria-label="L2 associativity" value={customConfig.l2Assoc} onChange={e => onCustomConfigChange({ ...customConfig, l2Assoc: parseInt(e.target.value) })}>
                  <option value={4}>4-way</option>
                  <option value={8}>8-way</option>
                  <option value={16}>16-way</option>
                </select>
              </div>
              <div className="cache-config-group">
                <span className="cache-config-title">L3</span>
                <select aria-label="L3 size" value={customConfig.l3Size} onChange={e => onCustomConfigChange({ ...customConfig, l3Size: parseInt(e.target.value) })}>
                  <option value={0}>None</option>
                  <option value={2097152}>2 MiB</option>
                  <option value={4194304}>4 MiB</option>
                  <option value={8388608}>8 MiB</option>
                  <option value={16777216}>16 MiB</option>
                  <option value={33554432}>32 MiB</option>
                </select>
                <select aria-label="L3 associativity" value={customConfig.l3Assoc} onChange={e => onCustomConfigChange({ ...customConfig, l3Assoc: parseInt(e.target.value) })} disabled={customConfig.l3Size === 0}>
                  <option value={8}>8-way</option>
                  <option value={12}>12-way</option>
                  <option value={16}>16-way</option>
                  <option value={20}>20-way</option>
                </select>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
