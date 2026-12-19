#!/bin/bash
# Integration test: structured /experiment variants with per-variant source code.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
PORT="${CACHE_EXPLORER_TEST_PORT:-$(node -e '
  const server = require("node:net").createServer();
  server.listen(0, "127.0.0.1", () => {
    console.log(server.address().port);
    server.close();
  });
')}"
SERVER_LOG="$(mktemp /tmp/cache-explorer-structured-experiment.XXXXXX.log)"

cleanup() {
  if [[ -n "${SERVER_PID:-}" ]]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  rm -f "$SERVER_LOG"
}
trap cleanup EXIT

echo "========================================"
echo "  Structured Experiment Tests"
echo "========================================"
echo ""

echo -n "Test: backend accepts per-variant source experiments... "
(
  cd "$PROJECT_ROOT/backend/server"
  export HARDWARE_EXPLORER_HOST=127.0.0.1 HARDWARE_EXPLORER_PORT="$PORT" HARDWARE_EXPLORER_EPHEMERAL=1
  exec node server.js > "$SERVER_LOG" 2>&1
) &
SERVER_PID=$!

SERVER_READY=0
for _ in {1..160}; do
  if grep -q "server running on http://127.0.0.1:$PORT" "$SERVER_LOG" && curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    SERVER_READY=1
    break
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "FAIL"
    echo "Temporary server exited before becoming healthy:" >&2
    cat "$SERVER_LOG" >&2
    exit 1
  fi
  sleep 0.25
done

if [[ "$SERVER_READY" != "1" ]]; then
  echo "FAIL"
  echo "Temporary server did not become healthy on port $PORT:" >&2
  cat "$SERVER_LOG" >&2
  exit 1
fi

OUTPUT=$(cd "$PROJECT_ROOT" && TEST_PORT="$PORT" node --input-type=module <<'NODE'
import { readFileSync } from 'fs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const WebSocket = createRequire(process.cwd() + '/backend/server/package.json')('ws')
const host = '127.0.0.1:' + process.env.TEST_PORT
function socketRun(payload) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket('ws://' + host + '/ws')
    const terminal = []
    const timer = setTimeout(() => socket.terminate(), 30000)
    socket.on('error', reject)
    socket.on('open', () => socket.send(JSON.stringify(payload)))
    socket.on('message', frame => {
      const message = JSON.parse(frame)
      if (['result', 'error'].includes(message.type)) {
        terminal.push(message)
        if (terminal.length === 1) setTimeout(() => socket.close(), 100)
      }
    })
    socket.on('close', () => {
      clearTimeout(timer)
      resolve(terminal)
    })
  })
}

const request = { code: 'int main(void) { return 200; }', config: 'custom', customConfig: { l3Size: 0 } }
const response = await fetch('http://' + host + '/compile/', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
})
const http = await response.json()
assert.equal(response.status, 200)
assert.equal(http.cacheConfig.l3.sizeKB, 0)
assert.equal(http.traceCompleteness.endMarker, true)
const messages = await socketRun(request)
assert.deepEqual(messages.map(m => m.type), ['result'])
for (const field of ['events', 'traceCompleteness', 'cacheConfig', 'levels']) {
  assert.deepEqual(messages[0].data[field], http[field], field)
}
for (const invalid of [null, { code: 'int main(){broken}' }]) {
  assert.deepEqual((await socketRun(invalid)).map(m => m.type), ['error'])
}

// Numeric zero and a capped trace must survive the comparison path.
const compare = await fetch('http://' + host + '/compare/', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    code: '#if COUNT != 0\n#error COUNT must be zero\n#endif\nint main(void){volatile int n = COUNT; return n;}',
    configs: ['educational'], defines: [{ name: 'COUNT', value: 0 }], limit: 1,
  }),
})
const capped = await compare.json()
assert.equal(compare.status, 200)
assert.equal(capped.configs.educational.traceCompleteness.limitReached, true)
assert.equal(capped.provenance.fidelity.trace, 'limited')

async function postExperiment(body) {
  const response = await fetch(`http://127.0.0.1:${process.env.TEST_PORT}/experiment/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await response.json()
  if (!response.ok) {
    console.error(JSON.stringify(data, null, 2))
    process.exit(1)
  }
  return data
}

const row = readFileSync('examples/matrix_row.c', 'utf8')
const column = readFileSync('examples/matrix_col.c', 'utf8')
const data = await postExperiment({
  language: 'c',
  optLevel: '-O0',
  configs: ['educational'],
  limit: 200000,
  variants: [
    { id: 'row', code: row, language: 'c', optLevel: '-O0', limit: 0 },
    { id: 'column', code: column, language: 'c', optLevel: '-O0', limit: 3000000 },
  ],
})

const rowSummary = data.summary?.find(item => item.variant === 'row')
const columnSummary = data.summary?.find(item => item.variant === 'column')
const sourceOk = data.baselineVariant === 'row'
  && data.provenance?.fidelity?.eventLimit === 2000000
  && data.variants?.row?.configs?.educational?.provenance?.fidelity?.eventLimit === 2000000
  && data.variants?.column?.configs?.educational?.provenance?.fidelity?.eventLimit === 2000000
  && rowSummary?.estimatedCycles > 0
  && columnSummary?.estimatedCycles > 0
  && typeof columnSummary?.cycleDelta === 'number'
  && data.provenance?.resultKind === 'hardware-experiment'

if (!sourceOk) {
  console.error(JSON.stringify(data, null, 2))
  process.exit(1)
}

const prefetchSource = readFileSync('examples/prefetch_friendly.c', 'utf8')
const prefetchData = await postExperiment({
  language: 'c',
  optLevel: '-O2',
  configs: ['intel'],
  limit: 100000,
  variants: [
    { id: 'none', code: prefetchSource, language: 'c', optLevel: '-O2', prefetch: 'none' },
    { id: 'stream', code: prefetchSource, language: 'c', optLevel: '-O2', prefetch: 'stream', limit: 110000 },
  ],
})

assert.equal(prefetchData.provenance.fidelity.prefetch, 'mixed')
const streamRun = prefetchData.variants.stream.configs.intel
assert.equal(streamRun.prefetch.degree, 2)
assert.equal(streamRun.provenance.fidelity.prefetchDegree, 2)
assert.equal(prefetchData.provenance.fidelity.eventLimit, undefined)
assert.deepEqual(prefetchData.provenance.fidelity.eventLimits, [100000, 110000])
const noneSummary = prefetchData.summary?.find(item => item.variant === 'none')
const streamSummary = prefetchData.summary?.find(item => item.variant === 'stream')
const prefetchOk = prefetchData.variants?.none?.configs?.intel?.provenance?.fidelity?.prefetch === 'none'
  && prefetchData.variants?.stream?.configs?.intel?.provenance?.fidelity?.prefetch === 'stream'
  && noneSummary?.estimatedCycles > 0
  && streamSummary?.estimatedCycles > 0
  && streamSummary.estimatedCycles < noneSummary.estimatedCycles

if (!prefetchOk) {
  console.error(JSON.stringify(prefetchData, null, 2))
  process.exit(1)
}

const blur = readFileSync('examples/image_blur.c', 'utf8')
const defaultData = await postExperiment({
  code: blur,
  language: 'c',
  optLevel: '-O2',
  configs: ['educational', 'intel', 'amd', 'apple'],
  prefetch: 'adaptive',
  limit: 100000,
  fast: true,
  cacheSegments: false,
  variants: ['row', 'column:RUN_COLUMN_MAJOR=1'],
})

const defaultConfigs = ['educational', 'intel', 'amd', 'apple']
const blurColumnSummary = defaultData.summary?.find(item => item.variant === 'column')
const defaultOk = defaultData.baselineVariant === 'row'
  && defaultData.summary?.length === 8
  && blurColumnSummary?.variantSpec === 'column:RUN_COLUMN_MAJOR=1'
  && defaultData.provenance?.source?.variants?.includes('column:RUN_COLUMN_MAJOR=1')
  && defaultConfigs.every(config => defaultData.variants?.row?.configs?.[config])
  && defaultConfigs.every(config => defaultData.variants?.column?.configs?.[config])
  && defaultConfigs.some(config => {
    const row = defaultData.summary.find(item => item.variant === 'row' && item.config === config)
    const column = defaultData.summary.find(item => item.variant === 'column' && item.config === config)
    return row?.estimatedCycles !== column?.estimatedCycles
  })

if (!defaultOk) {
  console.error(JSON.stringify(defaultData, null, 2))
  process.exit(1)
}

console.log(JSON.stringify({
  sourceVariants: {
    baseline: data.baselineVariant,
    rows: data.summary.length,
    rowCycles: rowSummary.estimatedCycles,
    columnCycles: blurColumnSummary.estimatedCycles,
    columnDelta: blurColumnSummary.cycleDelta,
  },
  prefetchVariants: {
    baseline: prefetchData.baselineVariant,
    noneCycles: noneSummary.estimatedCycles,
    streamCycles: streamSummary.estimatedCycles,
  },
  defaultJourney: {
    configs: defaultConfigs,
    variants: Object.keys(defaultData.variants),
    rows: defaultData.summary.length,
    eventLimit: 100000,
  },
}))
NODE
)

echo "PASS"
echo "$OUTPUT"
echo ""
echo "All structured experiment tests passed!"
