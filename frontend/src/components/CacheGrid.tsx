import { useMemo, useState } from 'react'
import './CacheGrid.css'

export interface CacheLineState {
  s: number      // set
  w: number      // way
  v: number      // valid (0 or 1)
  t?: string     // tag (hex string)
  st?: string    // MESI state: M, E, S, I
  d?: number     // dirty bit
}

const lineTag = (line: CacheLineState) => '0x' + (line.t ?? '0').replace(/^0x/i, '')
const isDirty = (line: CacheLineState) => line.d == null ? line.st === 'M' : !!line.d

export interface CoreCacheState {
  core: number
  sets: number
  ways: number
  lines: CacheLineState[]
}

interface CacheGridProps {
  cacheState: CoreCacheState[]
  selectedCore?: number
  onCoreChange?: (core: number) => void
  highlightAddress?: number  // address to highlight
  compact?: boolean
}

const MESI_COLORS: Record<string, string> = {
  M: 'var(--signal-critical)', E: 'var(--signal-excellent)',
  S: 'var(--signal-info)', I: 'var(--border-strong)',
}

export function CacheGrid({
  cacheState,
  selectedCore = 0,
  onCoreChange,
  highlightAddress,
  compact = false
}: CacheGridProps) {
  const [offset, setOffset] = useState(0)
  const [hoveredLine, setHoveredLine] = useState<CacheLineState | null>(null)
  const [tooltipPos, setTooltipPos] = useState({ x: 0, y: 0 })

  // Get the current core's cache state
  const currentCore = useMemo(() => {
    return cacheState.find(c => c.core === selectedCore) || cacheState[0]
  }, [cacheState, selectedCore])

  // Build grid from lines array
  const grid = useMemo(() => {
    if (!currentCore) return []

    const { sets, ways, lines } = currentCore
    const gridData: (CacheLineState | null)[][] = []

    // Initialize grid with nulls
    for (let set = 0; set < sets; set++) {
      gridData[set] = Array(ways).fill(null)
    }

    // Fill in from lines array
    for (const line of lines) {
      if (line.s < sets && line.w < ways) {
        gridData[line.s][line.w] = line
      }
    }

    return gridData
  }, [currentCore])

  // Calculate which lines to highlight based on address
  const highlightedSet = useMemo(() => {
    if (highlightAddress === undefined || !currentCore) return -1
    // Calculate set index from address (assuming 64-byte cache lines)
    const lineSize = 64
    const lineAddr = Math.floor(highlightAddress / lineSize)
    return lineAddr % currentCore.sets
  }, [highlightAddress, currentCore])

  const handleMouseEnter = (
    e: React.MouseEvent,
    line: CacheLineState | null
  ) => {
    if (line) {
      setHoveredLine(line)
      setTooltipPos({ x: e.clientX, y: e.clientY })
    }
  }

  const handleMouseLeave = () => {
    setHoveredLine(null)
  }

  if (!currentCore) {
    return <div className="cache-grid-empty">No cache state available</div>
  }

  const { sets, ways } = currentCore

  const step = compact ? 16 : sets
  const start = offset >= sets ? 0 : offset
  const end = Math.min(start + step, sets)

  return (
    <div className={`cache-grid-container ${compact ? 'compact' : ''}`}>
      {/* Core selector for multi-core */}
      {cacheState.length > 1 && (
        <div className="core-selector">
          <label>Core:</label>
          <select aria-label="L1 data cache core"
            value={selectedCore}
            onChange={e => { setOffset(0); onCoreChange?.(Number(e.target.value)) }}
          >
            {cacheState.map((c) => (
              <option key={c.core} value={c.core}>
                Core {c.core}
              </option>
            ))}
          </select>
        </div>
      )}

      {sets > step && <div className="set-pages">
        <button className="btn btn-small" disabled={!start} onClick={() => setOffset(start-step)}>Previous</button>
        <span aria-live="polite">Sets {start}–{end-1} of {sets}</span>
        <button className="btn btn-small" disabled={end === sets} onClick={() => setOffset(end)}>Next</button>
      </div>}
      <div className="cache-grid-header">
        <div className="set-label">Set</div>
        {Array.from({ length: ways }, (_, w) => (
          <div key={w} className="way-label">
            Way {w}
          </div>
        ))}
      </div>

      {/* Grid body */}
      <div className="cache-grid-body">
        {grid.slice(start, end).map((row, index) => (
          <div
            key={start + index}
            className={`cache-grid-row ${start + index === highlightedSet ? 'highlighted' : ''}`}
          >
            <div className="set-index">{start + index}</div>
            {row.map((line, way) => {
              const state = line?.st || 'I'
              const colors = MESI_COLORS[state] || MESI_COLORS.I
              const isValid = line?.v === 1

              return (
                <div
                  key={way}
                  tabIndex={isValid ? 0 : undefined}
                  role="img"
                  aria-label={`Set ${start+index}, way ${way}, ${state}${isValid ? `, tag ${lineTag(line)}, ${isDirty(line) ? 'dirty' : 'clean'}` : ''}`}
                  onFocus={e => {
                    const box = e.currentTarget.getBoundingClientRect()
                    setHoveredLine(line)
                    setTooltipPos({ x: box.x, y: box.bottom })
                  }}
                  onBlur={handleMouseLeave}
                  className={`cache-cell ${isValid ? 'valid' : 'invalid'}`}
                  style={{
                    backgroundColor: isValid ? `color-mix(in srgb, ${colors} 20%, transparent)` : 'transparent',
                    borderColor: colors,
                  }}
                  onMouseEnter={(e) => handleMouseEnter(e, line)}
                  onMouseLeave={handleMouseLeave}
                >
                  {isValid ? state : '·'}
                </div>
              )
            })}
          </div>
        ))}

      </div>

      {/* Legend */}
      <div className="mesi-legend">
        <span className="legend-title">MESI States:</span>
        {Object.entries(MESI_COLORS).map(([state, colors]) => (
          <span
            key={state}
            className="legend-item"
            style={{ borderColor: colors }}
          >
            {state} = {state === 'M' ? 'Modified' : state === 'E' ? 'Exclusive' : state === 'S' ? 'Shared' : 'Invalid'}
          </span>
        ))}
      </div>

      {/* Tooltip */}
      {hoveredLine && (
        <div
          className="cache-tooltip"
          ref={tip => {
            if (!tip) return
            const offset = (at: number, space: number) => Math.max(4, Math.min(at + 10, space - 4)) + 'px'
            tip.style.left = offset(tooltipPos.x, window.innerWidth - tip.offsetWidth)
            tip.style.top = offset(tooltipPos.y, window.innerHeight - tip.offsetHeight)
          }}
        >
          <div className="tooltip-row">
            <strong>Set:</strong> {hoveredLine.s}
          </div>
          <div className="tooltip-row">
            <strong>Way:</strong> {hoveredLine.w}
          </div>
          <div className="tooltip-row">
            <strong>State:</strong> {hoveredLine.st || 'I'} (
            {hoveredLine.st === 'M'
              ? 'Modified'
              : hoveredLine.st === 'E'
              ? 'Exclusive'
              : hoveredLine.st === 'S'
              ? 'Shared'
              : 'Invalid'}
            )
          </div>
          {hoveredLine.t && (
            <div className="tooltip-row">
              <strong>Tag:</strong> {lineTag(hoveredLine)}
            </div>
          )}
          {hoveredLine.v === 1 && (
            <div className="tooltip-row">
              <strong>Dirty:</strong> {isDirty(hoveredLine) ? 'Yes' : 'No'}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default CacheGrid
