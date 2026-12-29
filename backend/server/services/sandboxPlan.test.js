import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { runSandboxPlan, sandboxPlanResponse, verifySandboxExecution } from './sandboxPlan.js';

const api = load(readFileSync(new URL('../openapi.yaml', import.meta.url), 'utf8'));
const { schemas, responses } = api.components;
const refName = schema => schema.$ref.split('/').pop();

function checkPlanContract(report) {
  if (report.summary.length) assert.deepEqual(sandboxPlanResponse(report), { status: 200, body: report });
  const schema = report.variants ? schemas.ExperimentResult : schemas.CompareResult;
  assert.equal(schema.properties.failures.$ref, '#/components/schemas/PlanFailures');
  const { required, properties } = schemas.PlanFailures.items;
  for (const failure of report.failures) {
    for (const field of required) assert.equal(typeof failure[field], 'string');
    assert.ok(schemas[refName(properties.type)].enum.includes(failure.type));
    if ('skipped' in failure) assert.equal(typeof failure.skipped, properties.skipped.type);
  }
  const fields = { ...schemas.HardwareCompareSummary.properties, ...schemas.HardwareExperimentSummary.allOf[1].properties };
  for (const row of report.summary) {
    for (const key of ['estimatedCycles', 'cycleDelta', 'cycleDeltaPercent']) {
      if (row[key] === null) assert.equal(fields[key].nullable, true, key);
    }
  }
}

const body = { code: 'int main() {}', defines: [{ name: 'COMMON', value: '1' }] };
const good = (cycles, id = 'amd') => ({ stdout: JSON.stringify({
  profile: { id },
  levels: { l1d: { hitRate: 0.5 } }, events: 100, summary: { estimatedCycles: cycles },
  traceCompleteness: { endMarker: true, limitReached: false, eventsEmitted: 100, eventsObserved: 100 },
}), stderr: '' });
const decorate = (result, options) => {
  result.provenance = { sandbox: options.sandbox, fidelity: {
    trace: options.sampleRate > 1 ? 'sampled' : 'full', cacheSegments: options.segmentCaching,
  } };
};

for (const route of ['/compare', '/experiment']) test(route + ' documents sandbox failures', async () => {
  const schemaAt = status => responses[refName(api.paths[route].post.responses[status])].content['application/json'].schema;
  assert.deepEqual(schemas[refName(schemaAt(501))].properties.type.enum, ['unsupported']);
  for (const expected of [422, 504]) {
    const report = await runSandboxPlan(body, ['amd'], route === '/experiment' ? ['base'] : null,
      null, decorate, async () => { throw { timeout: expected === 504 }; });
    checkPlanContract(report);
    const response = sandboxPlanResponse(report);
    assert.equal(response.status, expected);
    const schema = schemaAt(response.status);
    assert.ok((schema.oneOf ?? [schema]).some(item => refName(item) === 'FailedPlan'));
    for (const key of schemas.FailedPlan.required) assert.ok(key in response.body);
    assert.equal(response.body.type, report.failures[0].type);
  }
});

test('every variant/profile runs in isolation with one deadline and output budget', async () => {
  const calls = [];
  const result = await runSandboxPlan(body, ['intel', 'amd'], ['base', 'fast:X=3'], null, decorate, async options => {
    calls.push(options);
    return good(options.defines.length === 2 ? 80 : 100, options.config);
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
      if (++calls === 1) return good(50, 'intel');
      throw { [field]: true };
    });
    assert.equal(calls, 2);
    checkPlanContract(plan);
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
  checkPlanContract(result);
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

test('a cancelled last run cannot return a successful response', async () => {
  const controller = new AbortController();
  await assert.rejects(runSandboxPlan(body, ['intel'], undefined, controller.signal, decorate, async () => {
    controller.abort();
    return good(50);
  }), { statusCode: 499 });
});

function withTrailer(fields) {
  const data = JSON.parse(good(50).stdout);
  Object.assign(data.traceCompleteness, fields);
  return { stdout: JSON.stringify(data), stderr: 'unrelated diagnostic' };
}

test('inconsistent counts cannot establish a comparison even with a trailer', async () => {
  for (const end of [{ countMismatch: true }, { eventsEmitted: 98 }, { eventsObserved: 99 },
    { eventsObserved: 101 }, { limitReached: true }, { eventsObserved: 102, limitReached: true }]) {
    const report = await runSandboxPlan(body, ['intel'], undefined, null, decorate, async () => withTrailer(end));
    assert.equal(report.failures[0].type, 'incomplete_trace');
    assert.deepEqual(report.summary, []);
    assert.ok(!JSON.stringify(report).includes('unrelated diagnostic'));
  }
});

test('a consistent capped result remains visible without a cycle delta', async () => {
  const report = await runSandboxPlan({ ...body, limit: 100 }, ['amd'], ['base', 'alt'], null, decorate,
    async () => withTrailer({ eventsObserved: 130, limitReached: true }));
  checkPlanContract(report);
  assert.equal(report.summary.length, 2);
  assert.equal(report.summary[1].cycleDelta, null);
  assert.equal(report.provenance.fidelity.trace, 'limited');
});

for (const sampleRate of [1, 1000]) test(`empty trace at sample rate ${sampleRate} has no cycle delta`, async () => {
  const sample = JSON.parse(good(0).stdout);
  sample.events = sample.traceCompleteness.eventsObserved = sample.traceCompleteness.eventsEmitted = 0;
  const report = await runSandboxPlan({ ...body, sample: sampleRate }, ['amd'], ['base', 'alt'], null, decorate,
    async () => ({ stdout: JSON.stringify(sample), stderr: '' }));
  checkPlanContract(report);
  assert.deepEqual(report.failures, []);
  assert.equal(report.summary[1].cycleDelta, null);
  assert.equal(report.provenance.fidelity.trace, sampleRate === 1 ? 'full' : 'sampled');
});

test('profile identity is checked before provenance can replace it', async () => {
  let decorated = 0;
  const report = await runSandboxPlan(body, ['amd', 'intel'], undefined, null,
    (...args) => { decorated++; decorate(...args); }, async () => good(50));
  assert.equal(decorated, 1);
  assert.deepEqual(report.failures, [{ variant: 'baseline', config: 'intel', type: 'profile_mismatch' }]);
  assert.deepEqual(Object.keys(report.configs), ['amd']);
});


test('startup requires an actual nonempty matching sandbox replay', async () => {
  const data = { profile: { id: 'educational' }, events: 2, levels: { l1d: { hits: 1, misses: 1 } },
    traceCompleteness: { endMarker: true, eventsEmitted: 2, eventsObserved: 2, limitReached: false } };
  await verifySandboxExecution(async probe => {
    assert.equal(probe.config, 'educational');
    assert.ok(probe.eventLimit <= 4096 && probe.timeout <= 15000);
    return { stdout: JSON.stringify(data) };
  });
  for (const patch of [{ profile: { id: 'intel' } }, { levels: {} }, { events: 1 },
    { levels: { l1d: { hits: 0, misses: 0 } } }, { traceCompleteness: {} }, { error: 'compile' }]) {
    await assert.rejects(verifySandboxExecution(async () => ({ stdout: JSON.stringify({ ...data, ...patch }) })),
      /Sandbox startup check/);
  }
  await assert.rejects(verifySandboxExecution(async () => { throw new Error('private diagnostic'); }),
    { message: 'Sandbox startup check did not produce a complete educational trace.' });
});
