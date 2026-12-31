#!/usr/bin/env node
// Unit checks for src/utils/sourcePath.ts (editor decoration matching and
// cross-run hot-line keys).
import assert from 'node:assert/strict'
import { runnerImport } from 'vite'

const { matchesEditorFile, sourceLineKey, displaySourcePath } = (await runnerImport('./src/utils/sourcePath.ts', { configFile: false })).module

const mac = '/var/folders/xy/T/cache-explorer-1b2c3d4e/main.c'
const linux = '/tmp/cache-explorer-1b2c3d4e/main.c'
const sandbox = '/tmp/cache-explorer-9f9f/input.cpp'

// Single editor buffer: the backend renames it to main.* / input.*.
assert.equal(matchesEditorFile(mac, 'main.c', 1), true)
assert.equal(matchesEditorFile('/workspace/input.cpp', 'app.cpp', 1), true)
assert.equal(matchesEditorFile(linux, 'matrix.c', 1), true)
assert.equal(matchesEditorFile(sandbox, 'kernel.cpp', 1), true)
assert.equal(matchesEditorFile('main.c', 'main.c', 1), true)
assert.equal(matchesEditorFile('main.h', 'kernel.c', 1), false)
assert.equal(matchesEditorFile('/workspace/input.hpp', 'source.cpp', 1), false)
assert.equal(matchesEditorFile('main.h', 'main.h', 1), true)
// System headers never decorate the editor.
assert.equal(matchesEditorFile('/usr/include/stdlib.h', 'main.c', 1), false)
assert.equal(matchesEditorFile('', 'main.c', 1), false)

// Multi-file: match by sanitized tab name only.
const util = '/var/folders/xy/T/cache-explorer-1b2c/util.c'
assert.equal(matchesEditorFile(util, 'util.c', 2), true)
assert.equal(matchesEditorFile(util, 'main.c', 2), false)
assert.equal(matchesEditorFile(mac, 'util.c', 2), false)
assert.equal(matchesEditorFile('/tmp/cache-explorer-1/my_file.c', 'my file.c', 2), true)

// Keys are stable across runs with different temp directories.
assert.equal(sourceLineKey(mac, 15), sourceLineKey(linux, 15))
assert.notEqual(sourceLineKey(mac, 15), sourceLineKey(mac, 16))

assert.equal(displaySourcePath(mac), 'main.c')
assert.equal(displaySourcePath('/usr/include/stdio.h'), '/usr/include/stdio.h')

const { canCompare } = (await runnerImport('./src/utils/resultQuality.ts', { configFile: false })).module
const { formatTrustLabel, formatFidelity, buildReproCommand } =
  (await runnerImport('./src/utils/provenance.ts', { configFile: false })).module
for (const trace of ['unverified', 'limited', 'incomplete', 'sampled', 'full']) {
  const provenance = { source: { path: mac, config: 'intel' }, fidelity: {
    trace, sampleRate: trace === 'sampled' ? 4 : 1, prefetch: 'adaptive', prefetchDegree: 4, requestedPrefetch: 'preset',
  } }
  assert.equal(canCompare({ provenance }, 42), trace === 'full')
  assert.equal(formatTrustLabel(provenance).startsWith('Full'), trace === 'full')
  assert.equal(formatFidelity(provenance).includes('full trace'), trace === 'full')
  assert.match(buildReproCommand({ provenance }), /--prefetch adaptive --prefetch-degree 4/)
}
console.log('Source path and result evidence checks passed')
