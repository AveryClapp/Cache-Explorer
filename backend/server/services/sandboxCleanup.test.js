import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmRemoval, runInSandbox } from '../sandbox.js';

test('cleanup retries when a container is still present and accepts verified absence', async () => {
  let calls = 0;
  await confirmRemoval('test', async ([cmd]) => {
    if (cmd === 'rm') throw new Error('concurrent removal');
    return { stdout: ++calls === 1 ? 'running' : '' };
  });
  assert.equal(calls, 2);
});

test('cleanup fails closed if Docker is unreachable', async () => {
  await assert.rejects(confirmRemoval('test', async () => { throw new Error(); }), /cleanup unavailable/);
  await confirmRemoval('test', async () => ({}));
});

test('pre-cancelled jobs do not launch Docker', async () => {
  await assert.rejects(runInSandbox({ signal: AbortSignal.abort() }), { cancelled: true });
});
