import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { analyzeLatency, evaluateBudget, HEADER } from '../../frontend/src/latency/report.mjs'

const metadata = { baseline: 'A', candidate: 'B', runs: 3, eventsPerRun: 1000, warmup: 50,
  workload: 'test', host: 'host', build: 'compiler', clock: 'steady', order: 'AB/BA', boundary: 'event', concurrency: 'one' }
const bytes = text => Buffer.from(text, 'utf8')
function capture(pair, info = metadata) {
  const lines = ['# hardware-explorer-latency-v1 ' + JSON.stringify(info), HEADER]
  for (let r = 1; r <= info.runs; ++r) {
    for (let i = 1; i <= info.eventsPerRun; ++i) lines.push([r, i, ...pair(r, i)].join(','))
  }
  return bytes(lines.join('\r\n') + '\r\n')
}

test('opposite ordering separates quantile differences from quantiles of paired differences', async () => {
  const raw = capture((_, i) => [i, 1001 - i])
  const report = await analyzeLatency(raw)
  assert.equal(report.sha256, createHash('sha256').update(raw).digest('hex'))
  assert.deepEqual(report.runs[0].metrics.p99, { baseline: 990, candidate: 990, delta: 0, pairedDelta: 979, aboveRank: 10 })
  assert.equal(report.pooled.metrics['p99.9'], null)
  assert.equal(report.worst[0].event, 1)
  assert.equal(report.slower, 1500)
  assert.equal(evaluateBudget(report, 'p99.9', 4000).status, 'insufficient')
})

test('a single bad repeat fails even when the pooled p99 looks fine', async () => {
  const report = await analyzeLatency(capture((r, i) => [100, r === 2 && i <= 11 ? 150 : 99]))
  assert.equal(report.pooled.metrics.p99.candidate, 99)
  assert.equal(evaluateBudget(report, 'p99', 150, 5000).status, 'pass')
  assert.deepEqual(evaluateBudget(report, 'p99', 149, 4999).violations, [{ run: 2, regression: true, overBudget: true }])
  assert.throws(() => evaluateBudget(report, 'p99', 1.5))
  assert.throws(() => evaluateBudget(report, 'max', 500))
})

test('reject bad pairing, truncation and invalid values, preserve error denominators', async () => {
  for (const rows of ['1,1,5,6\n1,1,4,5', '1,2,3,4', '1,1,1,2\n3,1,1,2', '1,1,3,0', '1,1,1,', '1,1,1.2,3', '1,1,9007199254740992,1']) {
    await assert.rejects(analyzeLatency(bytes(HEADER + '\n' + rows)), /line/i)
  }
  await assert.rejects(analyzeLatency(capture(() => [1, 2]).subarray(0, -14)), /count|line/i)
  const truncated = capture(() => [50, 1000]).subarray(0, -3)
  await assert.rejects(analyzeLatency(truncated), /final newline/)
  const report = await analyzeLatency(capture((r, i) => i === 1 ? ['timeout', r === 1 ? 'error' : 2] : [3, 2]))
  assert.deepEqual(report.failures, { baseline: 3, candidate: 1, pairs: 3 })
  assert.equal(report.pooled.count, 2997)
  assert.equal(evaluateBudget(report, 'p50', 500).status, 'insufficient')
  const allFailed = await analyzeLatency(capture(() => ['error', 'timeout']))
  assert.equal(allFailed.pooled.metrics.max, null)
  assert.equal(allFailed.pooled.count, 0)
})

test('CLI gate exits distinguish regression, malformed input and insufficient evidence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'he-capture-'))
  const path = join(dir, 'timings.csv')
  const run = (...args) => spawnSync('backend/scripts/hardware-explore', ['latency', path, '--json', ...args], { encoding: 'utf8' })
  try {
    writeFileSync(path, capture(() => [1000, 1001]))
    assert.equal(run('--metric', 'p99').status, 0)
    assert.equal(run('--metric', 'bogus').status, 2)
    assert.equal(run('--budget-ns', '10000', '--evidence', 'iid').status, 0)
    assert.equal(run('--max-regression-bps', '10').status, 0)
    const regression = run('--max-regression-bps', '9')
    assert.equal(regression.status, 1)
    assert.equal(JSON.parse(regression.stdout).gate.violations.length, 3)
    assert.equal(run('--budget-ns', '-10').status, 2)
    assert.equal(run('--budget-ns', '9', '--budget-ns', '10000').status, 2)
    assert.equal(run('--budget-ns', '10000', '--metric', 'p99.9').status, 3)
    writeFileSync(path, HEADER + '\n1,1,200,301')
    assert.equal(run('--budget-ns', '10000').status, 3)
    writeFileSync(path, 'bad')
    assert.equal(run().status, 2)
  } finally { unlinkSync(path); rmdirSync(dir) }
})

test('a timeout cannot hide a violation in another repeat', async () => {
  const report = await analyzeLatency(capture((r, i) => [100, r === 1 ? 180 : r === 3 && i === 1 ? 'timeout' : 100]))
  const gate = evaluateBudget(report, 'p99', 150)
  assert.equal(gate.status, 'fail')
  assert.deepEqual(gate.violations.map(v => v.run), [1])
  assert.match(gate.reason, /Timeouts/)
})

test('empirical, independent-event and independent-run evidence have distinct thresholds', async () => {
  const borderline = await analyzeLatency(capture((_, i) => [100, i <= 10 ? 900 : 100]), 100)
  assert.equal(evaluateBudget(borderline, 'p99', 100).status, 'pass')
  assert.equal(evaluateBudget(borderline, 'p99', 100, null, 'iid').status, 'insufficient')
  for (const runs of [58, 59]) {
    const clean = await analyzeLatency(capture(() => [100, 100], { ...metadata, runs }), 100)
    assert.equal(evaluateBudget(clean, 'p99', 100, null, 'iid').status, 'pass')
    assert.equal(evaluateBudget(clean, 'p99', 100, null, 'runs').status, runs === 59 ? 'pass' : 'insufficient')
  }
})

test('promotion preserves earlier runs, exact signed deltas and the final pair without LF', async () => {
  const raw = bytes(`\ufeff${HEADER}\r\n1,1,90,2\r\n2,1,9007199254740991,1\r\n2,2,1,4294967297`)
  const report = await analyzeLatency(raw)
  assert.equal(report.runs[0].metrics.max.pairedDelta, -88)
  assert.equal(report.pooled.metrics.max.baseline, Number.MAX_SAFE_INTEGER)
  assert.equal(report.pooled.metrics.max.pairedDelta, 4294967296)
  assert.equal(report.sha256, createHash('sha256').update(raw).digest('hex'))
  for (const bad of ['err', 'timeou', 'timeoutx', '1,2', '01', '1e1', '1\u0000', '１']) {
    await assert.rejects(analyzeLatency(bytes(`${HEADER}\n1,1,2,${bad}`)), /Line 2/)
  }
})
