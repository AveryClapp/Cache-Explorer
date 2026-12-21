// Requires the production sandbox image built by docker/build-image.sh.
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { runSandboxPlan } from '../../backend/server/services/sandboxPlan.js'
import { checkAdmission, cleanupPending, runInSandbox, verifyRunnerIdle } from '../../backend/server/sandbox.js'

const code = `
#include <stdio.h>
#ifndef COUNT
#error Missing COUNT
#endif
int main(void) {
  puts("ordinary stdout");
  puts("L 0x1000 8 noise.c:1 T1");
  volatile int sum = 0;
  for (int i = 0; i < COUNT; ++i) sum += i;
  return 200;
}`
const decorate = (data, options) => { data.sandbox = options.sandbox }

test('restart rejects outstanding jobs owned by this runner', async () => {
  const label = 'org.hardware-explorer.sandbox=' + (process.env.HARDWARE_EXPLORER_RUNNER_ID || 'default')
  const id = execFileSync('docker', ['create', '--label', label, 'cache-explorer-sandbox:latest'], { encoding: 'utf8' }).trim()
  try {
    await assert.rejects(verifyRunnerIdle(), { statusCode: 503 })
  } finally {
    execFileSync('docker', ['rm', id])
  }
  await verifyRunnerIdle()
})

test('the unprivileged sandbox can read input with a private host umask', async () => {
  const previous = process.umask(0o077)
  try {
    const result = await runInSandbox({ code, defines: ['COUNT=16'] })
    assert.ok(JSON.parse(result.stdout).traceCompleteness.endMarker)
  } finally {
    process.umask(previous)
  }
})

test('real containers honor variant defines and provide complete traces', async () => {
  const report = await runSandboxPlan({ code }, ['educational', 'intel'],
    ['small:COUNT=8', 'large:COUNT=128'], null, decorate)
  assert.deepEqual(report.failures, [])
  assert.equal(report.summary.length, 4)
  for (const config of ['educational', 'intel']) {
    const small = report.variants.small.configs[config]
    const large = report.variants.large.configs[config]
    assert.equal(small.traceCompleteness.endMarker, true)
    assert.ok(!small.traceCompleteness.countMismatch)
    assert.ok(small.events > 0 && small.events < large.events)
    assert.ok(large.sandbox)
  }
})

test('the program sees effective isolation and cgroup v2 limits', async () => {
  const result = await runInSandbox({ code: `
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <net/if.h>
#include <sys/statvfs.h>

static void require_limit(const char *path, const char *expected) {
  char line[64];
  FILE *f = fopen(path, "r");
  if (!f || !fgets(line, sizeof line, f) || strcmp(line, expected)) abort();
  fclose(f);
}

static int restricted_caps(unsigned long long effective, unsigned long long bounding) {
  return effective == 0 && bounding == 0;
}

int main(void) {
  if (geteuid() != 65532 || getegid() != 65532) abort();
  struct statvfs fs;
  if (statvfs("/", &fs) || !(fs.f_flag & ST_RDONLY)) abort();
  struct if_nameindex *interfaces = if_nameindex();
  if (!interfaces) abort();
  for (struct if_nameindex *it = interfaces; it->if_index; ++it)
    if (strcmp(it->if_name, "lo")) abort();
  if_freenameindex(interfaces);
  FILE *status = fopen("/proc/self/status", "r");
  char line[256];
  int restricted = 0;
  unsigned long long caps = 1, bounding = 1;
  if (!status) abort();
  while (fgets(line, sizeof line, status)) {
    sscanf(line, "NoNewPrivs: %d", &restricted);
    sscanf(line, "CapEff: %llx", &caps);
    sscanf(line, "CapBnd: %llx", &bounding);
  }
  fclose(status);
  if (!restricted || !restricted_caps(caps, bounding) || restricted_caps(0, 1)) abort();
  require_limit("/sys/fs/cgroup/memory.max", "536870912\\n");
  require_limit("/sys/fs/cgroup/memory.swap.max", "0\\n");
  require_limit("/sys/fs/cgroup/pids.max", "50\\n");
  require_limit("/sys/fs/cgroup/cpu.max", "100000 100000\\n");
  return 0;
}` })
  assert.equal(JSON.parse(result.stdout).traceCompleteness.endMarker, true)
  await verifyRunnerIdle()
})

test('output budget terminates a real sandbox and skips pending profiles', async () => {
  const report = await runSandboxPlan({ code }, ['educational', 'intel'], ['one:COUNT=8'],
    null, decorate, options => runInSandbox({ ...options, maxOutputBytes: 128 }))
  assert.deepEqual(report.failures.map(f => f.type), ['resource_limit', 'resource_limit'])
  assert.equal(report.failures[1].skipped, true)
  assert.deepEqual(report.summary, [])
})

test('inner sandbox deadline rejects partial output but exit status 124 is valid', async () => {
  const returned = await runInSandbox({ code: 'int main(void) { volatile int n = 124; return n; }' })
  assert.equal(JSON.parse(returned.stdout).traceCompleteness.endMarker, true)
  await assert.rejects(runInSandbox({
    code: 'int main(void) { volatile unsigned n = 0; for (;;) ++n; }',
    timeout: 35000, eventLimit: 50,
  }), error => error.timeout === true && error.exitCode === 124)
})

test('timeouts and user cancellation terminate a running container', async () => {
  const containers = () => execFileSync('docker', ['ps', '-aq', '--filter', 'name=^/hardware-explorer-'], { encoding: 'utf8' }).trim().split('\n')
  const before = new Set(containers())
  const options = { code: 'int main(void) { for (;;) {} }', eventLimit: 50 }
  await assert.rejects(runInSandbox({ ...options, timeout: 1500 }), err => err.timeout === true)
  const controller = new AbortController()
  let blocked = false
  const timer = setTimeout(() => {
    controller.abort()
    blocked = cleanupPending()
    assert.throws(checkAdmission, { statusCode: 503 })
  }, 1500)
  try {
    await assert.rejects(runInSandbox({ ...options, signal: controller.signal }), err => err.cancelled === true)
  } finally {
    clearTimeout(timer)
  }
  assert.ok(blocked)
  assert.equal(cleanupPending(), false)
  assert.deepEqual(containers().filter(id => id && !before.has(id)), [])
})
