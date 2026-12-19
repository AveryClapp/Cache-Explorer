const assert = require('node:assert/strict');
const test = require('node:test');
const { reportView, isLoopbackServer, validatedServerUrl } = require('../out/profileData');

test('only loopback URLs qualify for automatic profiling', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    assert.equal(isLoopbackServer(validatedServerUrl(`ws://${host}:3001/ws`)), true);
  }
  for (const host of ['127.example.org', 'localhost.example.org', '192.0.2.1']) {
    assert.equal(isLoopbackServer(validatedServerUrl(`wss://${host}/ws`)), false);
  }
  assert.throws(() => validatedServerUrl('https://localhost'));
});

test('websocket reports use event counts, fractional hit rates and partial trace flags', () => {
  const result = {
    events: 1502,
    levels: { l1d: { hits: 468, misses: 32, hitRate: 0.936 }, l2: { hitRate: 0 } },
    hotLines: [{ line: 1, misses: 33, missRate: 0.033 }],
  };
  const view = reportView(result);
  assert.equal(view.events, 1502);
  assert.equal(view.l1Rate, '93.6%');
  assert.equal(view.l2Rate, '0.0%');
  assert.equal(view.hotLines[0].rate, '3.3%');
  assert.equal(view.warning, '');
  const warning = traceCompleteness => reportView({ ...result, traceCompleteness }).warning;
  assert.match(warning({ endMarker: false }), /Incomplete/);
  assert.match(warning({ countMismatch: true }), /Incomplete/);
  assert.match(warning({ limitReached: true }), /limit reached/);
});

test('line hints belong to this input, omit partial traces, and cover middle rates', () => {
  const { lineHints } = require('../out/profileData');
  const row = { file: 'C:\\tmp\\cache-explorer-abc\\main.c', line: 1, hits: 17, misses: 3, missRate: 0.15 };
  const result = { levels: { l1d: {}, l2: {} }, hotLines: [
    row, { ...row, hits: 0, misses: 0, missRate: 0 }, { ...row, file: '/other/main.c' }, { ...row, file: 'main.cpp' }, { ...row, line: 4 },
  ] };
  assert.deepEqual(lineHints(result, 'c', 3), [
    { index: 0, severity: 1, title: '85.0% L1 hit rate · 3 misses', suggestions: [] },
  ]);
  assert.deepEqual(lineHints({ ...result, traceCompleteness: { limitReached: true } }, 'c', 3), []);
});

test('an edit or close while connecting prevents reading or sending source', async () => {
  const { EventEmitter } = require('node:events');
  const { compileFunction } = require('node:vm');
  const { readFileSync } = require('node:fs');
  let socket;
  class Socket extends EventEmitter {
    constructor() { super(); socket = this; }
    send() { assert.fail('unexpected source transmission'); }
    close() {}
  }
  const api = {
    EventEmitter, ThemeColor: class {}, ProgressLocation: {},
    workspace: { getConfiguration: () => ({ get() {} }) },
    window: {
      createTextEditorDecorationType() {},
      withProgress: (_, run) => run({ report() {} }, { onCancellationRequested() {} }),
    },
  };
  const imports = { vscode: api, ws: Socket, './profileData': require('../out/profileData') };
  const code = readFileSync(require.resolve('../out/profileCommand'), 'utf8');
  const commands = {};
  compileFunction(code, ['exports', 'require'])(commands, id => imports[id]);
  for (const change of [{ version: 2 }, { isClosed: true }]) {
    const doc = { version: 1, getText() { assert.fail('unexpected read'); } };
    const result = commands.profileCurrentFile(doc);
    Object.assign(doc, change);
    socket.emit('open');
    assert.equal(await result, null);
  }
});
