import { useCallback, useEffect, useRef, useState } from 'react'
import { API_BASE, WS_URL } from '../constants'
import type { CacheResult, ErrorResult, FileTab, Stage } from '../types'
import { normalizeProgressMessage, useThrottledProgress } from './useThrottledProgress'

type Outcome = { result: CacheResult; error?: never } | { result?: never; error: ErrorResult }

function outcome(data: CacheResult & Partial<ErrorResult>): Outcome {
  if (data?.levels && !data.error) return { result: data }
  if (data?.error || data?.type) return { error: { ...data, type: data.type || 'server_error' } }
  return { error: { type: 'server_error', message: 'No valid simulation result received' } }
}

// One request owns its socket, its optional HTTP retry and its cancellation signal.
// Once the socket settles, a delayed close or error cannot affect a later run.
function stream(body: string, signal: AbortSignal, update: (stage: Stage, progress?: ReturnType<typeof normalizeProgressMessage>) => void) {
  return new Promise<Outcome | null>(resolve => {
    let socket: WebSocket
    try {
      socket = new WebSocket(WS_URL)
    } catch {
      resolve(null)
      return
    }
    let settled = false
    const abort = () => finish(null)
    function finish(value: Outcome | null) {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', abort)
      resolve(value)
      socket.close()
    }
    signal.addEventListener('abort', abort, { once: true })
    socket.onopen = () => { if (!settled) socket.send(body) }
    socket.onmessage = event => {
      if (settled) return
      let msg
      try {
        msg = JSON.parse(event.data)
      } catch {
        finish({ error: { type: 'server_error', message: 'Invalid analysis response' } })
        return
      }
      if (msg?.type === 'status') update(msg.stage)
      else if (msg?.type === 'progress') update('processing', normalizeProgressMessage(msg))
      else if (msg?.type === 'result') finish(outcome(msg.data))
      else if (msg?.type !== 'connected' && msg?.type !== 'warning') {
        finish({ error: { ...msg, type: msg?.errorType || (msg?.type === 'error' ? 'server_error' : msg?.type) || 'server_error' } })
      }
    }
    socket.onerror = socket.onclose = () => finish(null)
  })
}

export function useAnalysis(currentInputs: string | null) {
  const [completed, setCompleted] = useState<{ inputs: string; pair: symbol; value: Outcome } | null>(null)
  const [stage, setStage] = useState<Stage>('idle')
  const [longRunning, setLongRunning] = useState(false)
  const { progress, queueProgress, clearProgress } = useThrottledProgress()
  const active = useRef<AbortController | null>(null)

  const cancelAnalysis = useCallback(() => {
    active.current?.abort()
    active.current = null
    setStage('idle')
    setLongRunning(false)
    clearProgress()
  }, [clearProgress])

  useEffect(() => cancelAnalysis, [cancelAnalysis])
  useEffect(() => {
    if (currentInputs === null) {
      cancelAnalysis()
      setCompleted(null)
    }
  }, [currentInputs, cancelAnalysis])

  const submit = useCallback(async (files: FileTab[], payload: Record<string, unknown>, inputs: string, pair: symbol) => {
    cancelAnalysis()
    const invalid = files.every(file => !file.code.trim()) ? 'No code to analyze'
      : files.reduce((n, file) => n + file.code.length, 0) > 100000 ? 'Code too long (max 100KB total)' : null
    if (invalid) {
      setCompleted({ inputs, pair, value: { error: { type: 'validation_error', message: invalid } } })
      return
    }

    setCompleted(null)
    setStage('connecting')
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    const timer = setTimeout(() => setLongRunning(true), 10000)
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    try {
      const body = JSON.stringify(payload)
      let value = await stream(body, signal, (stage, latest) => {
        setStage(stage)
        if (latest) queueProgress(latest)
      })
      if (!value && !signal.aborted) {
        setStage('compiling')
        clearProgress()
        const response = await fetch(API_BASE + '/compile', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal,
        })
        value = outcome(await response.json())
      }
      if (value && !signal.aborted) setCompleted({ inputs, pair, value })
    } catch (err) {
      if (!signal.aborted) setCompleted({ inputs, pair, value: { error: {
        type: 'server_error', message: err instanceof Error ? err.message : 'Connection failed',
      } } })
    } finally {
      clearTimeout(timer)
      if (active.current === controller) cancelAnalysis()
    }
  }, [cancelAnalysis, clearProgress, queueProgress])

  const outdated = Boolean(completed && completed.inputs !== currentInputs)
  const current = outdated ? null : completed?.value
  return { pair: current ? completed?.pair : undefined, result: current?.result ?? null, error: current?.error ?? null, outdated, stage, progress, longRunning, submit, cancelAnalysis }
}
