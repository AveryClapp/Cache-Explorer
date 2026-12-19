import { useCallback, useEffect, useRef, useState } from 'react'
import { API_BASE } from '../constants'
import type { CacheResult } from '../types'

type Snapshot<T> = { value?: T; error?: string }
type Task<T> = (signal: AbortSignal, publish: (value: T) => void) => Promise<Snapshot<T>>

// Only the latest submission may publish rows. Keep them tied to the inputs
// that produced them, including when the user edits code during a request.
export function useComparison<T>(key: string) {
  const active = useRef<AbortController | null>(null)
  const [state, setState] = useState<Snapshot<T> & { key: string; running: boolean }>()
  const reset = useCallback(() => {
    active.current?.abort()
    setState(undefined)
  }, [])
  useEffect(() => () => active.current?.abort(), [])

  const run = useCallback(async (task: Task<T>) => {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    const update = (snapshot: Snapshot<T>, running = false) => {
      if (!signal.aborted) setState({ ...snapshot, key, running })
    }
    update({}, true)
    try {
      update(await task(signal, value => update({ value }, true)))
    } catch (err) {
      update({ error: err instanceof Error ? err.message : 'Comparison failed' })
    }
  }, [key])

  const current = state?.key === key ? state : undefined
  return { run, reset, running: !!current?.running, value: current?.value, error: current?.error ?? null }
}

export function readApiFailureMessage(data: unknown, fallback: string) {
  if (data && typeof data === 'object') {
    const candidate = data as { message?: unknown; error?: unknown; errors?: unknown }
    if (Array.isArray(candidate.errors)) {
      const first = candidate.errors.find(item => item?.severity === 'error') ?? candidate.errors[0]
      if (typeof first?.message === 'string') {
        const where = [first.file, first.line, first.column].filter(Boolean).join(':')
        return `${where || 'Compilation failed'} — ${first.message}`
      }
    }
    if (typeof candidate.message === 'string' && candidate.message.trim()) return candidate.message
    if (typeof candidate.error === 'string' && candidate.error.trim()) return candidate.error
  }
  return fallback
}

export async function postAnalysis(path: string, body: object, signal: AbortSignal) {
  const response = await fetch(API_BASE + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  })
  const data = await response.json()
  if (!response.ok) throw new Error(readApiFailureMessage(data, 'Comparison failed with HTTP ' + response.status))
  return data
}

export type ComparisonRow = { config: string; result: CacheResult }

export function compareProfiles(payload: Record<string, unknown>, configs: string[]): Task<ComparisonRow[]> {
  return async (signal, publish) => {
    const shared = !payload.files && (payload.language === 'c' || payload.language === 'cpp')
    const batch = shared ? await postAnalysis('/compare', { ...payload, configs }, signal) : null
    const value: ComparisonRow[] = []
    const missing: string[] = []
    let error: string | undefined
    for (const config of configs) {
      try {
        const result = shared ? batch?.configs?.[config] : await postAnalysis('/compile', { ...payload, config }, signal)
        if (!result?.levels || result.error) throw new Error(readApiFailureMessage(result, ''))
        value.push({ config, result })
        if (!shared) publish([...value])
      } catch (err) {
        signal.throwIfAborted()
        missing.push(config)
        if (!error && err instanceof Error) error = err.message
      }
    }
    if (missing.length && !error) error = 'No results for ' + missing.join(', ') + '. Check the run settings and try again.'
    return { value, error }
  }
}
