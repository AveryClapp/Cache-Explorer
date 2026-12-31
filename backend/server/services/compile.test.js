import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { compileFlags, executeCompile, prepareCompile } from './compile.js';

const body = { code: 'int main(void) {return 0;}', config: 'custom', customConfig: { l3Size: 0 } };
const valid = { levels: {}, profile: { id: 'custom' }, events: 2,
  traceCompleteness: { endMarker: true, limitReached: false, eventsEmitted: 2, eventsObserved: 2 } };
const output = { stdout: JSON.stringify({ ...valid, cacheState: [1] }) };

test('sandbox runs require matching evidence, allowing intentional limits and trailerless Zig', async () => {
  const run = (fields, language = 'c') => executeCompile(prepareCompile({ ...body, language, limit: 2 }, true), {
    isolated: async () => ({ stdout: JSON.stringify({ ...valid, ...fields }) }),
  });
  await assert.rejects(run({ profile: { id: 'amd' } }), { type: 'profile_mismatch' });
  await assert.rejects(run({ prefetch: { policy: 'adaptive', degree: 4 } }), { type: 'profile_mismatch' });
  await assert.rejects(run({ capture: { sampleRate: 2, truncated: false } }), { type: 'incomplete_trace' });
  await assert.rejects(run({ capture: { sampleRate: 1, truncated: true } }), { type: 'incomplete_trace' });
  for (const bad of [{ traceCompleteness: null }, { events: 1 }, { events: 3 }])
    await assert.rejects(run(bad), { type: 'incomplete_trace' });
  await run({ traceCompleteness: { ...valid.traceCompleteness, eventsObserved: 3, limitReached: true } });
  await run({ traceCompleteness: null }, 'zig');
});

test('sandbox aliases must resolve to the requested profile', async () => {
  const run = (config, id) => executeCompile(prepareCompile({ code: body.code, config, limit: 2 }, true), {
    isolated: async () => ({ stdout: JSON.stringify({ ...valid, profile: { id } }) }),
  });
  await run('intel12', 'intel12');
  await run('intel', 'intel12');
  await run('intel12', 'intel');
  await assert.rejects(run('intel12', 'amd'), { type: 'profile_mismatch' });
});

test('CPU defaults preserve the native prefetch distance while explicit overrides stay explicit', () => {
  for (const prefetch of ['preset', 'none', 'adaptive']) {
    const args = compileFlags(prepareCompile({ code: body.code, config: 'intel', prefetch }, false));
    for (const flag of ['--prefetch', '--prefetch-degree']) assert.equal(args.includes(flag), prefetch !== 'preset');
  }
});

test('the sandbox exposes only the compiler built into its image', () => {
  assert.throws(() => prepareCompile({ ...body, compiler: 'host-clang' }, true), /compiler supplied by the image/);
  assert.equal(prepareCompile({ ...body, compiler: 'sandbox-default' }, true).compiler, null);
});

test('direct and sandbox plans preserve explicit zero and strip cache state', async () => {
  for (const sandbox of [true, false]) {
    const plan = prepareCompile(body, sandbox);
    const result = await executeCompile(plan, {
      direct: async (_, args) => {
        assert.equal(args[args.indexOf('--l3-size') + 1], '0');
        return output;
      },
      isolated: async options => {
        assert.deepEqual(options.cacheArgs, ['--l3-size', '0']);
        assert.equal(options.code, body.code);
        return output;
      },
    });
    assert.deepEqual(result, valid);
  }
});

test('a diagnostic or invalid stdout cannot be cached as a result', async () => {
  for (const stdout of ['', 'null', '{}', '{"error":"bad source","levels":{}}']) {
    let path;
    await assert.rejects(executeCompile(prepareCompile(body, false), {
      direct: async (_, [file]) => {
        path = file;
        return { stdout };
      },
    }), /bad source|No valid simulation result/);
    assert.ok(path && !existsSync(path));
  }
});

test('cancellation wins over a late result and releases the temporary project', async () => {
  const controller = new AbortController();
  let path;
  await assert.rejects(executeCompile(prepareCompile(body, false), {
    signal: controller.signal,
    direct: async (_, [file], { signal }) => {
      assert.equal(signal, controller.signal);
      path = file;
      controller.abort();
      return output;
    },
  }), { name: 'AbortError' });
  assert.ok(path && !existsSync(path));
});

test('small final state grids are exposed only for trusted local runs', async () => {
  for (const sandbox of [true, false]) {
    for (const n of [1, 4097]) {
      const cacheState = { l1d: [{ core: 0, sets: n, ways: 1, lines: Array(n).fill({ v: 0 }) }] };
      const fake = async () => ({ stdout: JSON.stringify({ ...valid, cacheState }) });
      const result = await executeCompile(prepareCompile(body, sandbox), { direct: fake, isolated: fake });
      assert.equal(Boolean(result.cacheState), !sandbox && n === 1);
    }
  }
});
