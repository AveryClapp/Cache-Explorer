import assert from 'node:assert/strict';
import test from 'node:test';

process.env.HARDWARE_EXPLORER_EPHEMERAL = '1';
const { initDb, closeDb, createShortUrl, getShortUrl, revokeShortUrl, pruneShortUrls, getCache, setCache, pruneCache } = await import('../db.js');

test('cache enforces its byte budget when storing, replacing and pruning', t => {
  t.after(closeDb);
  const db = initDb();
  assert.equal(setCache('a', 'abc', 6), 3);
  assert.equal(setCache('b', 'xyz', 6), 3);
  assert.equal(setCache('a', 'é', 6), 2);
  assert.equal(setCache('a', 'oversize', 6), 0);
  db.prepare('UPDATE compilation_cache SET last_accessed = 1').run();
  assert.equal(getCache('a'), 'é');
  assert.equal(setCache('c', '12', 6), 2);
  assert.equal(getCache('b'), null);
  assert.equal(getCache('a'), 'é');
  assert.equal(getCache('c'), '12');
  assert.deepEqual(pruneCache(0), { deleted: 2, freedBytes: 4 });
  assert.equal(setCache('d', '123456', 6), 6);
  assert.equal(getCache('d'), '123456');
});

test('sandbox cache requires consistent evidence on both reads and writes', async t => {
  const { generateCacheKey, cacheResult, getCachedResult } = await import('../cache.js');
  t.after(closeDb);
  initDb();
  const plan = { executor: 'sandbox', files: [{ name: 'main.c', code: 'int main() {}' }],
    language: 'c', config: 'intel', eventLimit: 2, prefetch: 'preset' };
  const report = { profile: { id: 'intel' }, levels: {}, events: 2, prefetch: { policy: 'adaptive', degree: 4 },
    traceCompleteness: { endMarker: true, limitReached: true, eventsEmitted: 2, eventsObserved: 3 } };
  for (const change of [{ events: 1 }, { profile: { id: 'amd' } }, { prefetch: { policy: 'adaptive', degree: 2 } }]) {
    const bad = { ...report, ...change };
    assert.equal(cacheResult(plan, bad), false);
    setCache(generateCacheKey(plan), JSON.stringify(bad));
    assert.equal(getCachedResult(plan), null);
  }
  assert.equal(cacheResult(plan, report), true);
  assert.deepEqual(getCachedResult(plan), report);
  assert.equal(cacheResult({ ...plan, language: 'zig' }, report), false);
});

test('expired cache entries miss before the periodic sweep', t => {
  t.after(closeDb);
  const db = initDb();
  setCache('old', 'data');
  db.prepare('UPDATE compilation_cache SET created_at = 1').run();
  assert.equal(getCache('old'), null);
  assert.deepEqual(pruneCache(), { deleted: 1, freedBytes: 4 });
});

test('expiration precedes LRU eviction even with a recent hit', t => {
  t.after(closeDb);
  const db = initDb();
  setCache('valid', 'a', 2);
  setCache('expired', 'b', 2);
  db.prepare("UPDATE compilation_cache SET last_accessed = 1 WHERE hash = 'valid'").run();
  db.prepare("UPDATE compilation_cache SET created_at = 1 WHERE hash = 'expired'").run();
  setCache('new', 'c', 2);
  assert.equal(getCache('valid'), 'a');
  assert.equal(getCache('new'), 'c');
  assert.deepEqual(pruneCache(), { deleted: 0, freedBytes: 0 });
});

test('share expiry cannot be extended and revocation requires the original secret', t => {
  t.after(closeDb);
  const db = initDb();
  const value = { code: 'private' };
  const { code, expiresAt, revokeToken } = createShortUrl(value, 1);
  assert.deepEqual(getShortUrl(code), value);
  const row = db.prepare('SELECT * FROM short_urls WHERE code = ?').get(code);
  assert.equal(expiresAt - row.created_at, 86400000);
  assert.notEqual(row.revocation, revokeToken);
  assert.equal(revokeShortUrl(code, 'wrong'), false);
  assert.equal(revokeShortUrl(code, revokeToken), true);
  assert.equal(getShortUrl(code), null);
  const expired = createShortUrl(value).code;
  createShortUrl(value);
  db.exec('UPDATE short_urls SET expires_at = 1');
  assert.equal(getShortUrl(expired, 365), null);
  assert.equal(pruneShortUrls(0).deleted, 1);
});

test('legacy writers after migration use the configured retention window', t => {
  t.after(closeDb);
  const db = initDb();
  const insert = db.prepare('INSERT INTO short_urls (code, data, created_at) VALUES (?, ?, ?)');
  insert.run('recent', '{}', Date.now());
  insert.run('old', '{}', Date.now() - 86400000);
  assert.deepEqual(getShortUrl('recent', 1), {});
  assert.equal(getShortUrl('old', 1), null);
});

test('invalid retention fails before migration and failed pruning rolls back the insert', t => {
  t.after(closeDb);
  for (const days of [-1, 0, NaN, 1.5, 36501]) assert.throws(() => initDb(days), /retention/);
  const db = initDb();
  const { code } = createShortUrl('first');
  db.exec(`CREATE TRIGGER fail_delete BEFORE DELETE ON short_urls BEGIN
    SELECT RAISE(ABORT, 'prune failed'); END;`);
  assert.throws(() => createShortUrl('second', 30, 1), /prune failed/);
  assert.deepEqual(db.prepare('SELECT code FROM short_urls').all(), [{ code }]);
});

test('independent writers enforce count and UTF-8 byte budgets, health preserves retention', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'he-writers-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const prior = process.env.HARDWARE_EXPLORER_DATA_DIR;
  delete process.env.HARDWARE_EXPLORER_EPHEMERAL;
  process.env.HARDWARE_EXPLORER_DATA_DIR = dir;
  t.after(() => {
    process.env.HARDWARE_EXPLORER_EPHEMERAL = '1';
    if (prior === undefined) delete process.env.HARDWARE_EXPLORER_DATA_DIR;
    else process.env.HARDWARE_EXPLORER_DATA_DIR = prior;
  });
  const [one, two, probe] = await Promise.all(['one', 'two', 'probe'].map(key => import('../db.js?' + key)));
  t.after(() => { one.closeDb(); two.closeDb(); probe.closeDb(); });
  const db = one.initDb(90);
  two.initDb(90);
  const { code, expiresAt } = one.createShortUrl('α', 90);
  assert.ok(probe.isHealthy());
  assert.equal(db.prepare('SELECT expires_at FROM short_urls WHERE code=?').get(code).expires_at, expiresAt);
  for (const writer of [two, one, two, one]) {
    writer.createShortUrl('α', 90, 2, 8);
    assert.equal(db.prepare('SELECT COUNT(*) FROM short_urls').pluck().get(), 2);
  }
  two.createShortUrl('€', 90, 3, 4);
  assert.deepEqual(db.prepare('SELECT data FROM short_urls').all(), [{ data: '€' }]);
  assert.deepEqual(db.prepare('SELECT entries, bytes FROM share_usage').get(), { entries: 1, bytes: 3 });
  assert.throws(() => one.createShortUrl('oversize', 90, 3, 4), /capacity/);
  assert.deepEqual(db.prepare('SELECT data FROM short_urls').all(), [{ data: '€' }]);
});
