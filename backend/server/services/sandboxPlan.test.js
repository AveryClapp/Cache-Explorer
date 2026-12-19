import assert from 'node:assert/strict';
import test from 'node:test';
import { runSandboxPlan } from './sandboxPlan.js';

const body = { code: 'int main() {}', defines: [{ name: 'COMMON', value: '1' }] };
const good = cycles => ({ stdout: JSON.stringify({
  levels: { l1d: { hitRate: 0.5 } }, events: 100, summary: { estimatedCycles: cycles },
  traceCompleteness: { endMarker: true, limitReached: false },
}), stderr: '' });
const decorate = (result, options) => {
  result.provenance = { sandbox: options.sandbox, fidelity: {
    trace: options.sampleRate > 1 ? 'sampled' : 'full', cacheSegments: options.segmentCaching,
  } };
};

test('every variant/profile runs in isolation with one deadline and output budget', async () => {
  const calls = [];
  const result = await runSandboxPlan(body, ['intel', 'amd'], ['base', 'fast:X=3'], null, decorate, async options => {
    calls.push(options);
    return good(options.defines.length === 2 ? 80 : 100);
  });
  assert.deepEqual(calls.map(o => o.config), ['intel', 'amd', 'intel', 'amd']);
  assert.deepEqual(calls[3].defines, ['COMMON=1', 'X=3']);
  assert.ok(calls[3].timeout <= calls[0].timeout);
  assert.ok(calls[3].maxOutputBytes < calls[0].maxOutputBytes);
  assert.equal(result.variants.fast.configs.amd.provenance.sandbox, true);
  assert.equal(result.summary[2].cycleDelta, -20);
});

test('oversized or invalid plans are rejected before any container starts', async () => {
  let calls = 0;
  await assert.rejects(runSandboxPlan({ ...body, compiler: 'host-clang' }, ['amd'], undefined,
    null, decorate, () => calls++), /Unsupported sandbox compiler/);
  for (const variants of [Array(65).fill('big'), ['x', 'x'], ['ok', 'bad:-flag'], [
    { id: 'first', defines: [] }, { id: 'second', defines: [], optLevel: 'wrong' },
  ]]) {
    await assert.rejects(runSandboxPlan(body, ['amd'], variants, null, decorate, () => calls++), { statusCode: 400 });
  }
  assert.equal(calls, 0);
});

for (const [field, type] of [['timeout', 'timeout'], ['resourceLimit', 'resource_limit']]) {
  test(type + ' stops further runs and retains previous results', async () => {
    let calls = 0;
    const plan = await runSandboxPlan(body, ['intel', 'amd', 'apple'], undefined, null, decorate, async () => {
      if (++calls === 1) return good(50);
      throw { [field]: true };
    });
    assert.equal(calls, 2);
    assert.deepEqual(plan.failures.map(f => Boolean(f.skipped)), [false, true]);
    assert.deepEqual(plan.failures.map(f => f.type), [type, type]);
    assert.deepEqual(Object.keys(plan.configs), ['intel']);
  });
}

test('cancellation reaches the executor and prevents new runs', async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(runSandboxPlan(body, ['intel', 'apple'], undefined, controller.signal, decorate, async o => {
    calls++;
    assert.equal(o.signal, controller.signal);
    controller.abort();
    throw { cancelled: true };
  }), { statusCode: 499 });
  assert.equal(calls, 1);
});

test('missing trailer excludes the run and baseline deltas', async () => {
  const variants = [{ id: 'base', code: 'base', defines: [] }, { id: 'alt', code: 'alt', defines: [] }];
  const result = await runSandboxPlan(body, ['amd'], variants, null, decorate,
    async o => o.code === 'base' ? { stdout: '{"levels":{}}', stderr: '' } : good(30));
  assert.equal(result.failures[0].type, 'incomplete_trace');
  assert.equal(result.provenance.fidelity.trace, 'incomplete');
  assert.equal(result.summary[0].cycleDelta, null);
});

test('sampled and segment-cached experiments retain estimates without definitive deltas', async () => {
  for (const options of [{ sample: 2 }, { cacheSegments: true }]) {
    const report = await runSandboxPlan({ ...body, ...options }, ['amd'], ['base', 'alt'], null, decorate, async () => good(50));
    assert.equal(report.summary[1].estimatedCycles, 50);
    assert.equal(report.summary[1].cycleDelta, null);
    assert.equal(report.provenance.fidelity.trace, options.sample ? 'sampled' : 'full');
  }
});
