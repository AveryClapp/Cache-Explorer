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
