const { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { validateTrace, evaluateRelationships } = require('../../backend/scripts/cache-explore-workloads')

test('only complete traces and explicitly bounded prefixes can satisfy workload checks', () => {
  const complete = { endMarker: true, eventsEmitted: 20, eventsObserved: 20, limitReached: false }
  const limited = { ...complete, eventsObserved: 25, limitReached: true }
  const verify = (traceCompleteness, limit) => validateTrace({ events: 20, traceCompleteness }, limit)
  verify(complete)
  verify(limited, 20)
  for (const invalid of [undefined, limited, { ...complete, countMismatch: true }, { ...complete, eventsEmitted: 19 },
    { ...complete, endMarker: false }, { ...complete, eventsObserved: 25 }, { ...complete, eventsObserved: null }]) {
    assert.throws(() => verify(invalid))
  }
  assert.throws(() => verify(limited, 25))
  const checks = evaluateRelationships({
    expectedRelationships: [{ metric: 'events', relationship: 'a > b', missingValue: 0 }],
  }, { a: { ok: true, result: { events: 2 } }, b: { ok: false } })
  assert.equal(checks[0].passed, false)
})

test('misspelled CPU names fail before compile or execution, including in a comparison', () => {
  const source = 'examples/sequential.c'
  for (const args of [[source, '--config', 'intle14'], ['compare', source, '--configs', 'intel,intle14'],
    ['compare', source, '--configs', 'intel,intel'], [source, '--prefetch', 'netx']]) {
    const result = spawnSync('backend/scripts/cache-explore', args, { encoding: 'utf8' })
    assert.equal(result.status, 2, result.stderr)
    assert.match(result.stderr, /Unknown CPU preset|Duplicate CPU preset|Unknown prefetch policy/)
  }
})

test('program output cannot inject trace rows and CLI sampling takes precedence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'he-trace-'))
  const source = join(dir, 'noise.c')
  writeFileSync(source, `#include <stdio.h>
int main(void) {
  volatile int value = 0;
  for (int i = 0; i < 100; ++i) value += i;
  puts("L 0x12340 4 noise-in-output.c:12 T1");
  fputs("no newline", stdout);
  return 200;
}
`)
  function run(...args) {
    const cmd = spawnSync('backend/scripts/cache-explore', [...args, '--json'], {
      encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, HARDWARE_EXPLORER_SAMPLE_RATE: '10', HARDWARE_EXPLORER_MAX_EVENTS: '1' },
    })
    assert.equal(cmd.status, 0, cmd.stderr)
    return JSON.parse(cmd.stdout)
  }
  try {
    const direct = run(source, '--sample', '1')
    const sampled = run(source)
    assert.equal(sampled.provenance.fidelity.trace, 'sampled')
    assert.equal(sampled.events, Math.floor(direct.events / 10))
    const comparison = run('compare', source, '--configs', 'amd,intel', '--sample', '1')
    for (const report of [direct, comparison.configs.amd, comparison.configs.intel]) {
      assert.equal(report.provenance.fidelity.trace, 'full')
      assert.equal(report.traceCompleteness.endMarker, true)
      assert.equal(report.traceCompleteness.eventsEmitted, report.events)
      assert.equal(report.events, direct.events)
      assert.ok(report.events > 100)
    }
  } finally { unlinkSync(source); rmdirSync(dir) }
})
