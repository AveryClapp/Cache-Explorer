import assert from 'node:assert/strict';
import test from 'node:test';

process.env.HARDWARE_EXPLORER_EPHEMERAL = '1';
const { initDb, closeDb, getCache, setCache, pruneCache } = await import('../db.js');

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
