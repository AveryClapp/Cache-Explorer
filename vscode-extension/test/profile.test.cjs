const assert = require('node:assert/strict');
const test = require('node:test');
const { reportView, isLoopbackServer, validatedServerUrl } = require('../out/profileData');

const complete = {
  events: 1502, traceCompleteness: { endMarker: true, limitReached: false, eventsEmitted: 1502, eventsObserved: 1502 },
  provenance: { fidelity: { trace: 'full', sampleRate: 1, cacheSegments: false } },
};

test('automatic profiling requires user opt-in and respects workspace vetoes', () => {
  const { autoProfileEnabled } = require('../out/profileData');
  assert.equal(autoProfileEnabled(), false);
  assert.equal(autoProfileEnabled({ workspaceValue: true }), false);
  assert.equal(autoProfileEnabled({ globalValue: true }), true);
  assert.equal(autoProfileEnabled({ globalValue: true, workspaceValue: false, workspaceFolderValue: true }), false);
  assert.equal(autoProfileEnabled({ globalValue: true, workspaceFolderValue: false }), false);
});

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
    ...complete,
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
  assert.match(warning({ ...complete.traceCompleteness, limitReached: true, eventsObserved: 3000 }), /limit reached/);
  assert.match(warning({ limitReached: true, countMismatch: true }), /Incomplete/);
});

test('line hints belong to this input, omit partial traces, and cover middle rates', () => {
  const { lineHints } = require('../out/profileData');
  const row = { file: 'C:\\tmp\\cache-explorer-abc\\main.c', line: 1, hits: 17, misses: 3, missRate: 0.15 };
  const result = { ...complete, levels: { l1d: {}, l2: {} }, hotLines: [
    row, { ...row, hits: 0, misses: 0, missRate: 0 }, { ...row, file: '/other/main.c' }, { ...row, file: 'main.cpp' }, { ...row, line: 4 },
  ] };
  assert.deepEqual(lineHints(result, 'c', 3), [
    { index: 0, severity: 1, title: '85.0% L1 hit rate · 3 misses', suggestions: [] },
  ]);
  const alias = { ...row, file: '/workspace/input.c', hits: 13, misses: 7, missRate: 0.35 };
  for (const hotLines of [[alias, row], [row, alias]]) {
    const view = reportView({ ...result, hotLines }, 'c', 3);
    assert.equal(view.hotLines.length, 1);
    assert.equal(view.hotLines[0].rate, '25.0%');
    assert.equal(view.hotLines[0].misses, 10);
    assert.equal(lineHints({ ...result, hotLines }, 'c', 3)[0].title, '75.0% L1 hit rate · 10 misses');
  }
  result.suggestions = [
    { location: 'main.c:2', message: 'Check alignment' }, { location: 'main.c:2', fix: 'Pad the row' },
    { location: '/other/main.c:2', message: 'Unrelated' }, { location: 'main.c:4', message: 'Beyond EOF' },
  ];
  assert.deepEqual(lineHints(result, 'c', 3)[1], {
    index: 1, severity: null, title: 'Cache suggestions', suggestions: ['Check alignment', 'Pad the row'],
  });
  for (const fields of [{ traceCompleteness: undefined }, { events: 99 }, { provenance: undefined },
    { provenance: { fidelity: { ...complete.provenance.fidelity, sampleRate: 4 } } },
    { capture: { truncated: true, sampleRate: 1 } }]) {
    const partial = { ...result, ...fields };
    assert.deepEqual(lineHints(partial, 'c', 3), []);
    assert.deepEqual(reportView(partial).suggestions, []);
  }
  for (const traceCompleteness of [{ limitReached: true }, { endMarker: false }, { countMismatch: true }]) {
    assert.deepEqual(lineHints({ ...result, traceCompleteness }, 'c', 3), []);
  }
});

function loadCommands(api, Socket) {
  const { compileFunction } = require('node:vm');
  const { readFileSync } = require('node:fs');
  const imports = { vscode: api, ws: Socket, './profileData': require('../out/profileData') };
  const code = readFileSync(require.resolve('../out/profileCommand'), 'utf8');
  const commands = {};
  compileFunction(code, ['exports', 'require'])(commands, id => imports[id]);
  return commands;
}

test('an edit or close while connecting prevents reading or sending source', async () => {
  const { EventEmitter } = require('node:events');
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
  const commands = loadCommands(api, Socket);
  for (const change of [{ version: 2 }, { isClosed: true }]) {
    const doc = { version: 1, getText() { assert.fail('unexpected read'); } };
    const result = commands.profileCurrentFile(doc);
    Object.assign(doc, change);
    socket.emit('open');
    assert.equal(await result, null);
  }
});

test('timeout and cancellation release resources exactly once and ignore late responses', async t => {
  const { EventEmitter } = require('node:events');
  let socket, cancel, timeout, closed = 0, disposed = 0;
  t.mock.method(global, 'setTimeout', fn => { timeout = fn; });
  class Socket extends EventEmitter {
    constructor() { super(); socket = this; }
    close() { closed++; this.emit('close'); }
  }
  const commands = loadCommands({
    EventEmitter, ThemeColor: class {}, ProgressLocation: {},
    workspace: { getConfiguration: () => ({ get() {} }) },
    window: {
      createTextEditorDecorationType() {},
      withProgress: (_, run) => run({ report() {} }, {
        onCancellationRequested(fn) { cancel = fn; return { dispose() { disposed++; } }; },
      }),
    },
  }, Socket);
  const doc = { version: 1 };
  const first = commands.profileCurrentFile(doc);
  cancel();
  socket.emit('message', 'invalid');
  assert.equal(await first, null);
  const second = commands.profileCurrentFile(doc);
  timeout();
  socket.emit('error', new Error('late error'));
  await assert.rejects(second, /timed out/);
  assert.equal(closed, 2);
  assert.equal(disposed, 2);
});

test('line advice is read-only, scoped to current results, and expires on edit', async () => {
  const { EventEmitter } = require('node:events');
  let socket, explain, provider, edit, shown;
  class Socket extends EventEmitter {
    constructor() { super(); socket = this; }
    close() {}
  }
  class Emitter { fire() {} }
  const doc = { version: 1, languageId: 'c', lineCount: 5 };
  const api = {
    EventEmitter: Emitter, ThemeColor: class {}, ProgressLocation: {}, CodeActionKind: { QuickFix: 'quickfix' },
    CodeAction: class { constructor(title) { this.title = title; } },
    commands: { registerCommand(_, cb) { explain = cb; } },
    languages: { registerCodeLensProvider() {}, registerCodeActionsProvider(_, p) { provider = p; } },
    workspace: {
      getConfiguration: () => ({ get: key => key === 'showInlineAnnotations' || undefined }),
      onDidChangeTextDocument(fn) { edit = fn; }, onDidCloseTextDocument() {}, onDidChangeConfiguration() {},
    },
    window: {
      visibleTextEditors: [], activeTextEditor: { document: doc },
      showInformationMessage(_, options) { shown = options.detail; },
      createTextEditorDecorationType() {}, onDidChangeVisibleTextEditors() {},
      withProgress: (_, run) => run({ report() {} }, { onCancellationRequested() {} }),
    },
  };
  const commands = loadCommands(api, Socket);
  commands.registerAnnotations({ subscriptions: [] }, () => {});
  const pending = commands.profileCurrentFile(doc);
  const line = { file: 'main.c', line: 2 };
  socket.emit('message', JSON.stringify({ type: 'result', data: {
    ...complete, levels: { l1d: {}, l2: {} }, hotLines: [{ ...line, hits: 5, misses: 5, missRate: 0.5 }],
    suggestions: [{ location: 'main.c:2', message: 'Strided access.', fix: 'Inspect loop order.' }],
  } }));
  await pending;
  const actions = line => provider.provideCodeActions(doc, { start: { line } });
  assert.equal(actions(0).length, 0);
  const [action] = actions(1);
  assert.equal(action.edit, undefined);
  explain(...action.command.arguments);
  assert.equal(shown, 'Strided access. Inspect loop order.');
  shown = null;
  edit({ document: doc, contentChanges: [{}] });
  assert.equal(actions(1).length, 0);
  explain(...action.command.arguments);
  assert.equal(shown, null);
});

test('sidebar links only suggestions with a source location', () => {
  const { suggestions } = reportView({
    ...complete, levels: { l1d: {}, l2: {} },
    suggestions: [{ location: 'C:\\src\\main.c:22' }, { message: 'General advice' }],
  });
  assert.equal(suggestions[0].file, 'C:\\src\\main.c');
  assert.equal(suggestions[0].line, 22);
  assert.equal(suggestions[1].line, undefined);
});

test('only source suggestions navigate in the active document', () => {
  const { suggestions } = reportView({
    ...complete, levels: { l1d: {}, l2: {} },
    suggestions: [{ location: 'lib.h:3' }, { location: '/workspace/input.c:8' }],
  }, 'c');
  assert.deepEqual(suggestions.map(s => s.line), [undefined, 8]);
});

test('only the newest document owns the sidebar and accepts its navigation', async () => {
  const { compileFunction } = require('node:vm');
  let receive, selected, dispose;
  const api = { window: { async showTextDocument(doc) { selected = doc; return { revealRange() {} }; } },
    Position: class {}, Selection: class {}, Range: class {} };
  const code = require('node:fs').readFileSync(require.resolve('../out/cacheExplorerProvider'), 'utf8');
  const exports = {};
  compileFunction(code, ['exports', 'require'])(exports, id => id === 'vscode' ? api :
    id === './profileData' ? require('../out/profileData') : require(id));
  const provider = new exports.CacheExplorerProvider({});
  const sent = [];
  provider.resolveWebviewView({ onDidDispose(fn) { dispose = fn; }, webview: {
    onDidReceiveMessage(fn) { receive = fn; }, postMessage(message) { sent.push(message); },
  } });
  const a = { languageId: 'c', version: 1, lineCount: 3, fileName: '/src/a.c' }, b = { ...a, fileName: '/src/b.c' };
  const result = { levels: { l1d: { hits: 0, misses: 10, hitRate: 0 }, l2: { hits: 0, misses: 0, hitRate: 0 } } };
  await provider.profile(a, async () => result);
  let finish;
  const manual = provider.profile(a, () => new Promise(resolve => { finish = resolve; }));
  await assert.rejects(provider.profile(b, async () => { throw new Error('remote'); }), /remote/);
  finish(result);
  await manual;
  assert.equal(sent.length, 2);
  sent.pop();
  const pending = provider.profile(a, () => new Promise(resolve => { finish = resolve; }));
  await provider.profile(b, async () => result);
  finish(result);
  await pending;
  assert.equal(sent.length, 2);
  assert.equal(sent[1].results.l1Rate, '0.0%');
  assert.equal(sent[1].results.l2Rate, 'N/A');
  const click = ({ reportId }) => receive({ type: 'goToLine', file: 'main.c', line: 2, reportId });
  click(sent[0]);
  assert.equal(selected, undefined);
  click(sent[1]);
  assert.equal(selected, b);
  assert.equal(sent[1].source, 'b.c');
  provider.invalidate(a);
  assert.equal(sent.length, 2);
  provider.invalidate(b);
  assert.equal(sent[2].results, undefined);
  selected = undefined;
  click(sent[1]);
  assert.equal(selected, undefined);
  dispose();
  await provider.profile(a, async () => result);
  assert.equal(sent.length, 3);
});
