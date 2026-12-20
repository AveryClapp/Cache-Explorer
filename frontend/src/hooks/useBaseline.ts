import { useState, useCallback } from 'react'
import type { CacheResult } from '../types'

interface Baseline {
  timestamp: number
  optLevel?: string
  sourceHash: string
  config: string
  result: CacheResult
}

const STORAGE_KEY = 'cache-explorer-baseline'

function hashFiles(files: { name: string }[]): string {
  return files.map(f => f.name).sort().join('|')
}

export function useBaseline(currentFiles: { name: string }[]) {
  const [baseline, setInMemory] = useState<Baseline | null>(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY)
      if (stored) {
        const parsed = JSON.parse(stored) as Baseline
        // Only restore if file set matches
        if (parsed.sourceHash === hashFiles(currentFiles)) {
          return parsed
        }
      }
    } catch {
      // The browser may block storage or have an unreadable saved result.
    }
    return null
  })

  const [diffMode, setDiffMode] = useState(false)

  const setBaseline = useCallback((next: Baseline | null) => {
    setInMemory(next)
    try {
      if (next) localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      else localStorage.removeItem(STORAGE_KEY)
    } catch {
      // Comparisons still work in memory when storage is blocked or full.
    }
  }, [])

  const setBaselineResult = useCallback((result: CacheResult, config: string, files: { name: string }[], optLevel: string) => {
    setBaseline({
      timestamp: Date.now(),
      optLevel,
      sourceHash: hashFiles(files),
      config,
      result,
    })
  }, [setBaseline])

  const clearBaseline = useCallback(() => {
    setBaseline(null)
    setDiffMode(false)
  }, [setBaseline])

  // Check if current file set matches baseline
  const baselineValid = baseline ? baseline.sourceHash === hashFiles(currentFiles) : false

  return {
    baseline: baselineValid ? baseline : null,
    baselineResult: baselineValid ? baseline?.result ?? null : null,
    baselineConfig: baselineValid ? baseline?.config ?? null : null,
    baselineTimestamp: baselineValid ? baseline?.timestamp ?? null : null,
    diffMode,
    setDiffMode,
    setBaseline: setBaselineResult,
    clearBaseline,
  }
}
