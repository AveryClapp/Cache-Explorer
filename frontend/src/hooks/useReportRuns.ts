import { useEffect, useRef, useState } from 'react'
import type { Snapshot } from '../utils/snapshot'

const key = 'hardware-explorer-summaries-v1'
export const metrics = ['Estimated cycles', 'L1 hit rate (%)', 'L1 data misses', 'Misses to memory', 'IPC', 'Mispredictions']

export function read(value: string | null): Snapshot[] {
  if (!value || value.length > 12000) return []
  try {
    const data = JSON.parse(value)
    if (!Array.isArray(data) || data.length > 8) return []
    if (!data.every(r => r && [r.label, r.setup, r.quality].every(s => typeof s === 'string' && s.length <= 256)
      && Array.isArray(r.values) && r.values.length === metrics.length
      && r.values.every((n: unknown) => n === null || Number.isFinite(n)))) return []
    return data.map(({ label, setup, quality, values }) => ({ label, setup, quality, values }))
  } catch { return [] }
}

// Keep older saved labels distinct from the reserved names in all three modes.
const reserved = ['A', 'B', 'Baseline', 'Current']
function load(fallback: Snapshot[] = []) {
  try {
    const names = new Set(reserved)
    return read(localStorage.getItem(key)).slice(0, 6).map(run => {
      let label = run.label
      for (let n = 2; names.has(label); n++) label = run.label.slice(0, 40) + ' (' + n + ')'
      names.add(label)
      return { ...run, label }
    })
  } catch { return fallback }
}

export function useReportRuns(current: Snapshot[], baseline?: Snapshot) {
  const [saved, setSaved] = useState(() => load())
  const [included, setIncluded] = useState<string[]>([])
  const [reference, setReference] = useState(current[0].label)
  const [message, setMessage] = useState('')
  const ephemeral = useRef(false)
  const choices = baseline ? [baseline, ...saved] : saved
  const selected = choices.filter(r => included.includes(r.label))
  const visible = [...current, ...selected]
  const base = visible.find(r => r.label === reference) ?? current[0]
  const runs = [base, ...visible.filter(r => r !== base)]

  function reset(next: Snapshot[]) {
    setReference('')
    setIncluded([])
    setSaved(next)
  }
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key !== null && event.key !== key) return
      if (ephemeral.current) return
      reset(load())
      setMessage('Saved runs changed in another tab. Select the runs to include again.')
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  function save(next: Snapshot[]) {
    const latest = ephemeral.current ? saved : load(saved)
    if (JSON.stringify(latest) !== JSON.stringify(saved)) {
      reset(latest)
      setMessage('Saved runs changed. Review the selection and try again.')
      return
    }
    setSaved(next)
    if (ephemeral.current) return
    try {
      localStorage.setItem(key, JSON.stringify(next))
      setMessage(next.length ? 'Saved runs updated.' : 'Saved runs cleared.')
    } catch {
      ephemeral.current = true
      setMessage('Storage unavailable. Changes last only while this report is open.')
    }
  }

  function pin(run: Snapshot) {
    const names = new Set([...reserved, ...saved.map(r => r.label)])
    let number = 1
    while (names.has('Run ' + number)) number++
    const label = window.prompt('Name this run', 'Run ' + number)?.trim().slice(0, 40)
    if (!label || saved.length >= 6) return
    if (names.has(label)) return setMessage('That name is in use. Choose a different name.')
    save([...saved, { ...run, label }])
  }
  function toggle(name: string) {
    if (name === base.label) setReference(current[0].label)
    setIncluded(included.includes(name) ? included.filter(n => n !== name) : [...included, name])
  }
  function remove(name?: string) {
    const removed = saved.filter(r => !name || r.label === name).map(r => r.label)
    if (removed.includes(base.label)) setReference(current[0].label)
    setIncluded(included.filter(n => !removed.includes(n)))
    save(saved.filter(r => !removed.includes(r.label)))
  }
  return { saved, choices, visible, runs, trend: [...selected, ...current], setReference, pin, toggle, remove, message, setMessage }
}
