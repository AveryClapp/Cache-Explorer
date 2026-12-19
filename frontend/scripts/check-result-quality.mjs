import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../src/utils/resultQuality.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText
const { assessExperiment, canCompare, executionMetrics } = await import('data:text/javascript,' + encodeURIComponent(js))

const engine = { available: true, pipeline: { ipc: 1.25 }, branchPrediction: { mispredictions: 0 } }
assert.deepEqual(executionMetrics({ subsystems: { execution: engine } }), { ipc: 1.25, mispredicts: 0 })
assert.equal(executionMetrics({ execution: engine }).ipc, 1.25)
assert.equal(executionMetrics({ execution: { ...engine, available: false } }).mispredicts, undefined)

const configs = ['intel', 'amd']
const baseline = { events: 25, traceCompleteness: { endMarker: true } }
const result = {
  variants: {
    a: { configs: { intel: baseline, amd: baseline } },
    b: { configs: { intel: baseline, amd: baseline } },
  },
  summary: [
    { variant: 'a', config: 'intel', estimatedCycles: 100 },
    { variant: 'a', config: 'amd', estimatedCycles: 100 },
    { variant: 'b', config: 'intel', estimatedCycles: 150 },
    { variant: 'b', config: 'amd', estimatedCycles: 25 },
  ],
}
const rank = () => assessExperiment(result, configs)
assert.equal(rank().overall.variant, 'b')
for (const run of [
  { events: 0 }, { error: 'failed' }, { traceCompleteness: { countMismatch: true } },
  { traceCompleteness: { limitReached: true } }, { traceCompleteness: { endMarker: false } },
  { provenance: { fidelity: { sampleRate: 100 } } }, { provenance: { fidelity: { cacheSegments: true } } },
]) {
  assert.equal(canCompare(run, 1), false)
  result.variants.b.configs.amd = run
  assert.equal(rank().overall, null)
  assert.deepEqual(rank().winners.map(row => row.config), ['intel'])
}
result.variants.b.configs.amd = baseline
for (const cycles of [null, 0, NaN, 50]) {
  result.summary[3].estimatedCycles = cycles
  assert.equal(rank().overall, null)
}
result.summary.pop()
assert.equal(rank().overall, null)
console.log('Result quality checks passed')
