import test from 'node:test';
import assert from 'node:assert/strict';
import { generateCacheKey } from '../cache.js';
import { checkSandboxAvailable, cleanupPending, confirmRemoval, runInSandbox, stopSandboxes, verifyRunnerIdle } from '../sandbox.js';

test('cleanup retries when a container is still present and accepts verified absence', async () => {
  let calls = 0;
  await confirmRemoval('test', async ([cmd]) => {
    if (cmd === 'rm') throw new Error('concurrent removal');
    return { stdout: ++calls === 1 ? 'running' : '' };
  });
  assert.equal(calls, 2);
});

test('cleanup fails closed if Docker is unreachable', async () => {
  await assert.rejects(confirmRemoval('test', async () => { throw new Error(); }), { statusCode: 503, type: 'sandbox_unavailable' });
  assert.equal(cleanupPending(), true);
  await confirmRemoval('test', async () => ({}));
  assert.equal(cleanupPending(), false);
});

test('pre-cancelled jobs do not launch Docker', async () => {
  await assert.rejects(runInSandbox({ signal: AbortSignal.abort() }), { cancelled: true });
});

test('restart refuses an outstanding runner job without removing it', async () => {
  const calls = [];
  await assert.rejects(verifyRunnerIdle(async args => {
    calls.push(args);
    return { stdout: 'previous-job' };
  }), { statusCode: 503 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'ps');
  assert.match(calls[0].at(-1), /^label=org\.hardware-explorer\.sandbox=/);
  await verifyRunnerIdle(async () => ({ stdout: '' }));
});

test('elapsed aggregate deadline prevents launch', async () => {
  await assert.rejects(runInSandbox({ deadline: performance.now() - 1 }), { timeout: true });
});

test('cache identity includes the resolved sandbox image', () => {
  const key = sandboxImageId => generateCacheKey({ files: [], executor: 'sandbox', sandboxImageId });
  assert.notEqual(key('one'), key('two'));
  assert.notEqual(key('one'), key(undefined));
});

test('concurrent sandbox availability checks share a single bounded probe', async () => {
  let calls = 0;
  const inspect = async () => {
    ++calls;
    return { stdout: 'sha256:' + 'a'.repeat(64) };
  };
  const checks = await Promise.all([checkSandboxAvailable(inspect), checkSandboxAvailable(inspect)]);
  assert.deepEqual(checks, [true, true]);
  assert.equal(calls, 1);
});

test('cancellation during creation waits for the ID and never starts the job', async () => {
  const controller = new AbortController();
  const id = 'b'.repeat(64);
  const calls = [];
  const run = async args => {
    if (args[0] === 'image') return { stdout: 'sha256:' + 'a'.repeat(64) };
    calls.push(args);
    if (args[0] === 'create') {
      controller.abort();
      assert.equal(cleanupPending(), true);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(calls.length, 1);
      return { stdout: id + '\n' };
    }
    return { stdout: '' };
  };
  await assert.rejects(runInSandbox({ code: 'int main(void) {}', signal: controller.signal }, run),
    { cancelled: true });
  assert.deepEqual(calls.map(args => args[0]), ['create', 'rm']);
  assert.deepEqual(calls[1], ['rm', '-f', id]);
  assert.equal(cleanupPending(), false);
});

test('an unanswered create stays blocked after an empty listing until removal succeeds', async () => {
  let name;
  const run = async args => {
    if (args[0] === 'image') return { stdout: 'sha256:' + 'a'.repeat(64) };
    if (args[0] === 'create') name = args[args.indexOf('--name') + 1];
    if (args[0] === 'ps') return { stdout: '' };
    throw new Error('daemon not responding');
  };
  await assert.rejects(runInSandbox({ code: 'int main(void) {}' }, run), { statusCode: 503 });
  assert.equal(cleanupPending(), true);
  await confirmRemoval(name, async () => ({}));
  assert.equal(cleanupPending(), false);
});

test('shutdown retries unresolved removals after daemon recovery', async () => {
  await assert.rejects(confirmRemoval('pending', async () => { throw new Error(); }));
  const calls = [];
  await stopSandboxes(async args => calls.push(args));
  assert.deepEqual(calls, [['rm', '-f', 'pending']]);
  assert.equal(cleanupPending(), false);
});
