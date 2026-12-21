// Exercise the real runner with fixed child-process fixtures in place of Docker.
// This verifies the request and cleanup contract, never container isolation.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import test from 'node:test';
import fs from 'node:fs/promises';
import { checkAdmission, cleanupPending, retryCleanup, runInSandbox, shutdownTimeout, stopSandboxes } from '../sandbox.js';
import { runSandboxPlan } from './sandboxPlan.js';

const image = 'sha256:' + 'a'.repeat(64);
const code = 'int main() {}';

function fixture(program, started = () => {}) {
  const created = [];
  const removed = [];
  const sources = [];
  async function run(args) {
    if (args[0] === 'image') return { stdout: image };
    if (args[0] === 'rm') {
      assert.equal(cleanupPending(), true);
      removed.push(args[2]);
      return { stdout: args[2] };
    }
    assert.equal(args[0], 'create');
    created.push(args);
    const source = args[args.indexOf('-v') + 1].replace(/:\/workspace\/input\.c:ro$/, '');
    sources.push(source);
    assert.equal(readFileSync(source, 'utf8'), code);
    if (process.platform !== 'win32') {
      assert.equal(statSync(dirname(source)).mode & 0o077, 0);
      assert.equal(statSync(source).mode & 0o777, 0o444);
    }
    return { stdout: String(created.length).padStart(64, '0') };
  }
  function start(command, args) {
    assert.equal(command, 'docker');
    assert.deepEqual(args, ['start', '--attach', String(created.length).padStart(64, '0')]);
    if (typeof program === 'function') return program();
    const argsForRun = created.at(-1);
    const config = argsForRun[argsForRun.indexOf(image) + 3];
    const child = spawn(process.execPath, ['-e', program, config]);
    child.once('spawn', started);
    return child;
  }
  return { created, removed, sources, execute: options => runInSandbox(options, run, start) };
}

test('each comparison uses a distinct restricted container and private source', async () => {
  const runner = fixture(`process.stdout.write(JSON.stringify({
    profile: { id: process.argv[1] }, levels: { l1d: { hitRate: 0.5 } }, events: 2,
    traceCompleteness: { endMarker: true, limitReached: false, eventsEmitted: 2, eventsObserved: 2 }
  }))`);
  const report = await runSandboxPlan({ code }, ['intel', 'amd'], ['a', 'b:N=2'], null, () => {}, runner.execute);
  assert.deepEqual(report.failures, []);
  assert.equal(report.summary.length, 4);
  assert.equal(new Set(runner.sources).size, 4);
  for (const args of runner.created) {
    const after = flag => args[args.indexOf(flag) + 1];
    for (const flag of ['--pull=never', '--read-only', '--rm', '--cpu-quota=100000', '--pids-limit=50']) {
      assert.ok(args.includes(flag), flag);
    }
    assert.equal(after('--network'), 'none');
    assert.equal(after('--user'), '65532:65532');
    assert.equal(after('--security-opt'), 'no-new-privileges');
    assert.equal(after('--cap-drop'), 'ALL');
    assert.equal(after('--memory'), '512m');
    assert.equal(after('--memory-swap'), '512m');
    assert.match(after('-v'), /:\/workspace\/input\.c:ro$/);
    assert.equal(after(image), '/workspace/input.c');
  }
  assert.deepEqual(runner.created.map(a => a.includes('-DN=2')), [false, false, true, true]);
  assert.ok(runner.sources.every(path => !existsSync(dirname(path))));
});

test('stderr progress is framed and diagnostics are never forwarded as status messages', async () => {
  const stages = [];
  const runner = fixture(() => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
    queueMicrotask(() => {
      child.stderr.emit('data', 'Compiling private text\n{"type":"progress","sta');
      child.stderr.emit('data', 'ge":"running","message":"private"}\n{"type":"progress","stage":"other"}\n');
      child.stderr.emit('data', '{"type":"log","stage":"running"}\n{"type":"progress","stage":"processing"}\n');
      child.stderr.emit('data', '{"type":"progress","stage":"processing"}\n{"type":"progress","stage":"running"}\n');
      child.emit('close', 0);
    });
    return child;
  });
  await runner.execute({ code, onProgress: event => stages.push(event) });
  assert.deepEqual(stages, ['preparing', 'compiling', 'running', 'processing', 'done'].map(stage => ({ stage })));
});

for (const reason of ['timeout', 'cancelled', 'resourceLimit']) {
  test(reason + ' after attach removes the exact container and clears the source', async () => {
    const controller = new AbortController();
    let attached = false;
    const runner = fixture(reason === 'resourceLimit'
      ? 'process.stdout.write("12345");process.stderr.write("6789");' : 'setInterval(() => {}, 500)',
    () => {
      attached = true;
      if (reason === 'cancelled') controller.abort();
    });
    await assert.rejects(runner.execute({
      code, signal: controller.signal, timeout: reason === 'timeout' ? 500 : 5000, maxOutputBytes: 8,
    }), { [reason]: true });
    assert.equal(attached, true);
    assert.deepEqual(runner.removed, ['1'.padStart(64, '0')]);
    assert.ok(!existsSync(dirname(runner.sources[0])));
    assert.equal(cleanupPending(), false);
  });
}

test('client spawn failure cannot leave a container pending', async () => {
  const calls = [];
  const run = async ([cmd]) => {
    if (cmd === 'image') return { stdout: image };
    calls.push(cmd);
    throw Object.assign(new Error('missing client'), { syscall: 'spawn docker', code: 'ENOENT' });
  };
  await assert.rejects(runInSandbox({ code }, run), { statusCode: 503 });
  assert.deepEqual(calls, ['create']);
  assert.equal(cleanupPending(), false);
});

test('a failed source removal blocks admission until one shared retry succeeds', async t => {
  const remove = fs.rm;
  const runner = fixture('process.stdout.write("{}")');
  let attempts = 0;
  t.mock.method(fs, 'rm', async (...args) => {
    if (++attempts === 1) throw new Error('busy');
    await new Promise(resolve => setImmediate(resolve));
    return remove(...args);
  });
  await assert.rejects(runner.execute({ code }), { statusCode: 503 });
  assert.equal(cleanupPending(), true);
  assert.throws(checkAdmission, { statusCode: 503 });
  await Promise.all([retryCleanup(), retryCleanup()]);
  assert.equal(attempts, 2);
  assert.equal(existsSync(dirname(runner.sources[0])), false);
  checkAdmission();
});

test('shutdown waits for attached jobs to clean up and refuses new work', async () => {
  assert.ok(shutdownTimeout > 2000 * (1 + 2 * 2 * 2), 'allow create and two passes of removal checks')
  let stopped;
  const runner = fixture('setInterval(() => {}, 500)', () => { stopped = stopSandboxes(); });
  await assert.rejects(runner.execute({ code }), { cancelled: true });
  await stopped;
  assert.deepEqual(runner.removed, ['1'.padStart(64, '0')]);
  assert.equal(existsSync(dirname(runner.sources[0])), false);
  await assert.rejects(runner.execute({ code }), { statusCode: 503 });
  assert.equal(runner.created.length, 1);
});
