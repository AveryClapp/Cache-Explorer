import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { executeCompile, prepareCompile } from './compile.js';

const body = { code: 'int main(void) {return 0;}', config: 'custom', customConfig: { l3Size: 0 } };
const output = { stdout: '{"levels":{},"cacheState":[1]}' };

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
    assert.deepEqual(result, { levels: {} });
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
      const fake = async () => ({ stdout: JSON.stringify({ levels: {}, cacheState }) });
      const result = await executeCompile(prepareCompile(body, sandbox), { direct: fake, isolated: fake });
      assert.equal(Boolean(result.cacheState), !sandbox && n === 1);
    }
  }
});
