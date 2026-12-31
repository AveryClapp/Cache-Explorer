// Exercise the HTTP boundary with a fixed Docker command fixture. No isolation
// claim is based on this test. The real-image suite lives in tests/integration.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

for (const scenario of ['cleanup delay', 'persistent job', 'failed replay']) {
  test(`hosted startup and multi-run admission with ${scenario}`,
  { skip: process.platform === 'win32', timeout: 20000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'hosted-start-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const log = join(dir, 'calls');
    await writeFile(join(dir, 'docker'), `#!/bin/sh
echo "$1" >> "$CALLS"
case "$1" in
  ps)
    if [ -f "$CALLS.started" ]; then
      if [ "$SCENARIO" = "persistent job" ] || { [ "$SCENARIO" = "cleanup delay" ] && [ ! -f "$CALLS.retried" ]; }; then
        echo busy
        : > "$CALLS.retried"
      fi
    fi ;;
  image) echo sha256:${'a'.repeat(64)} ;;
  create) echo ${'b'.repeat(64)} ;;
  start)
    : > "$CALLS.started"
    if [ "$SCENARIO" = "failed replay" ]; then echo '{}'; exit 0; fi
    echo '{"events":2,"profile":{"id":"educational"},"levels":{"l1d":{"hits":1,"misses":1}},"traceCompleteness":{"endMarker":true,"eventsEmitted":2,"eventsObserved":2,"limitReached":false}}' ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
    const probe = createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    const child = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: dir, CALLS: log, SCENARIO: scenario, HARDWARE_EXPLORER_EPHEMERAL: '1',
        HARDWARE_EXPLORER_DEPLOYMENT_MODE: 'hosted', HARDWARE_EXPLORER_ENABLE_SANDBOX: '1',
        HARDWARE_EXPLORER_PORT: String(port), HARDWARE_EXPLORER_HOST: '127.0.0.1' },
    });
    const finished = once(child, 'exit');
    t.after(async () => {
      if (child.exitCode === null) child.kill('SIGTERM');
      await finished;
    });
    let output = '';
    const listening = await new Promise((resolve, reject) => {
      const check = chunk => {
        output += chunk;
        if (output.includes('server running on')) resolve(true);
      };
      child.stdout.on('data', check);
      child.stderr.on('data', check);
      finished.then(() => resolve(false), reject);
    });
    const startup = (await readFile(log, 'utf8')).trim().split('\n');
    assert.deepEqual(startup.slice(0, 4), ['ps', 'image', 'create', 'start']);
    if (scenario !== 'cleanup delay') {
      assert.equal(listening, false, output);
      assert.equal(child.exitCode, 1);
      assert.match(output, scenario === 'persistent job' ? /Outstanding sandbox jobs/ : /Sandbox startup check/);
      return;
    }
    assert.equal(listening, true, output);
    assert.deepEqual(startup.slice(4), ['ps', 'ps']);
    for (const endpoint of ['compare', 'experiment']) {
      const body = { code: 'int main(void){return 0;}', configs: ['intel', 'amd'] };
      if (endpoint === 'experiment') body.variants = ['original', 'edited:N=2'];
      const response = await fetch(`http://127.0.0.1:${port}/${endpoint}`, {
        method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(3000),
      });
      assert.equal(response.status, 501, await response.text());
    }
    const calls = (await readFile(log, 'utf8')).trim().split('\n');
    assert.deepEqual(calls.filter(c => c === 'create' || c === 'start'), ['create', 'start']);
  });
}
