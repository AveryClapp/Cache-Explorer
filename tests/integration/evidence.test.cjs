const { mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } = require('node:fs')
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
  for (const capture of [{ truncated: true }, { sampleRate: 4 }])
    assert.throws(() => validateTrace({ events: 20, traceCompleteness: complete, capture }))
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

test('sparse defaults apply only when the instrumentation group is absent', () => {
  const workload = { expectedRelationships: [
    { metric: 'advancedStats.atomic.loads', relationship: 'atomic > scalar', missingValue: 0 },
  ] }
  const atomic = { ok: true, result: { advancedStats: { atomic: { loads: 1 } } } }
  const passes = advancedStats => evaluateRelationships(workload, {
    atomic, scalar: { ok: true, result: { advancedStats } },
  })[0].passed
  assert.equal(passes({}), true)
  assert.equal(passes({ atomic: { loads: 0 } }), true)
  for (const value of [null, { atomic: {} }, { atomic: null }, { atomic: { loads: null } }]) {
    assert.equal(passes(value), false)
  }
})

test('false sharing requires explicit complete counts on both sides', () => {
  const workload = { expectedRelationships: [
    { metric: 'coherence.falseSharingEvents', relationship: 'packed > padded', missingValue: 0 },
  ] }
  const packed = { ok: true, result: { coherence: { falseSharingEvents: 1 } } }
  const passes = coherence => evaluateRelationships(workload, {
    packed, padded: { ok: true, result: { coherence } },
  })[0].passed
  assert.equal(passes({ falseSharingEvents: 0 }), true)
  for (const value of [undefined, {}, { falseSharingEvents: null }, { falseSharingEvents: 0, falseSharingLimited: true }]) {
    assert.equal(passes(value), false)
  }
})

test('HTML reports preserve literal text and disclose incomplete measurements', () => {
  const dir = mkdtempSync(join(tmpdir(), 'he report '))
  const input = join(dir, 'result file.json')
  const output = join(dir, 'report.html')
  const generate = (destination = output) => spawnSync('backend/scripts/cache-explore', [
    'report', '--json', input, '--title', "A/B & C's <test>", '-o', destination,
  ], { encoding: 'utf8' })
  try {
    writeFileSync(input, JSON.stringify({
      events: 10000, levels: { l1d: { hits: 9496, misses: 504, hitRate: 0.95 } },
      traceCompleteness: { endMarker: false }, coherence: { falseSharingLimited: true },
      suggestions: [{ message: 'i < n && j > 0', location: 'a & b.c:2' }],
    }))
    const result = generate()
    assert.equal(result.status, 0, result.stderr)
    const html = readFileSync(output, 'utf8')
    for (const text of ['A/B &amp; C&#x27;s &lt;test&gt;', 'partial history', 'Incomplete trace',
      'i &lt; n &amp;&amp; j &gt; 0', 'a &amp; b.c:2', 'width: 94.96%']) assert.ok(html.includes(text), text)
    const original = readFileSync(input)
    for (const target of [input, input + '/']) {
      assert.notEqual(generate(target).status, 0)
      assert.deepEqual(readFileSync(input), original)
    }
    writeFileSync(input, '{')
    assert.notEqual(generate().status, 0)
    assert.equal(readFileSync(output, 'utf8'), html)
    for (const [trace, label] of [['limited', 'Partial'], ['incomplete', 'Incomplete'], ['sampled', 'Sampled']]) {
      writeFileSync(input, JSON.stringify({ events: 3, provenance: { fidelity: { trace } } }))
      assert.equal(generate().status, 0)
      assert.ok(readFileSync(output, 'utf8').includes(label + ' trace'))
    }
  } finally {
    unlinkSync(input)
    unlinkSync(output)
    rmdirSync(dir)
  }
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

test('nested experiment coverage follows the least complete trace', () => {
  const run = (endMarker, eventsObserved) => ({ levels: {}, events: 1,
    traceCompleteness: { endMarker, eventsEmitted: 1, eventsObserved, limitReached: eventsObserved > 1 } })
  const variants = { a: { configs: { intel: run(true, 1), amd: run(true, 10) } }, b: { configs: { intel: run(false, 1) } } }
  const result = spawnSync('backend/scripts/cache-explore-enrich-json', [], {
    encoding: 'utf8', input: JSON.stringify({ variants }), env: { ...process.env, CACHE_EXPLORER_RESULT_KIND: 'hardware-experiment' },
  })
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(result.stdout)
  assert.equal(report.variants.a.provenance.fidelity.trace, 'limited')
  assert.equal(report.provenance.fidelity.trace, 'incomplete')
})
