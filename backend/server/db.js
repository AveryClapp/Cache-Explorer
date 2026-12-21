/**
 * SQLite Database Layer
 * Handles compilation cache and URL shortener storage
 */

import Database from 'better-sqlite3';
import { mkdirSync, existsSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import crypto from 'crypto';

const DATA_DIR = process.env.HARDWARE_EXPLORER_DATA_DIR || process.env.CACHE_EXPLORER_DATA_DIR
  || join(homedir(), '.hardware-explorer');
const DB_PATH = process.env.HARDWARE_EXPLORER_EPHEMERAL === '1' ? ':memory:' : join(DATA_DIR, 'cache-explorer.db');

let db = null;
let dbUnavailableError = null;

function emptyStats(available = false) {
  return {
    available,
    cache: {
      entries: 0,
      sizeBytes: 0,
      totalHits: 0,
    },
    urls: {
      count: 0,
      totalAccesses: 0,
    },
  };
}

function ensureDb() {
  if (db) return true;
  if (dbUnavailableError) return false;

  try {
    initDb();
    return true;
  } catch {
    return false;
  }
}

function unavailableError() {
  const err = new Error(
    `Database unavailable${dbUnavailableError ? `: ${dbUnavailableError.message}` : ''}`
  );
  err.code = 'DB_UNAVAILABLE';
  return err;
}

/**
 * Initialize database and create tables
 */
export function initDb(maxAgeDays = 30) {
  if (!Number.isSafeInteger(maxAgeDays) || maxAgeDays < 1 || maxAgeDays > 36500) throw new Error('Invalid retention');
  if (db) return db;
  if (dbUnavailableError) throw dbUnavailableError;

  try {
    // Create data directory if needed
    if (DB_PATH !== ':memory:' && !existsSync(DATA_DIR)) {
      mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    }

    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');

    // Compilation cache table
    db.exec(`
      CREATE TABLE IF NOT EXISTS compilation_cache (
        hash TEXT PRIMARY KEY,
        result TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_accessed INTEGER,
        hits INTEGER DEFAULT 0,
        size_bytes INTEGER
      )
    `);

    // Keep a single byte counter across connections. Rebuild it on open
    // for existing databases, then update it atomically with each write.
    db.transaction(() => db.exec(`
      CREATE INDEX IF NOT EXISTS idx_cache_accessed ON compilation_cache(last_accessed);
      CREATE INDEX IF NOT EXISTS idx_cache_created ON compilation_cache(created_at);
      CREATE TABLE IF NOT EXISTS cache_usage (id INTEGER PRIMARY KEY, bytes INTEGER NOT NULL);
      INSERT OR REPLACE INTO cache_usage SELECT 1, COALESCE(SUM(size_bytes), 0) FROM compilation_cache;
      CREATE TRIGGER IF NOT EXISTS cache_insert AFTER INSERT ON compilation_cache BEGIN
        UPDATE cache_usage SET bytes = bytes + COALESCE(NEW.size_bytes, 0) WHERE id = 1;
      END;
      CREATE TRIGGER IF NOT EXISTS cache_delete AFTER DELETE ON compilation_cache BEGIN
        UPDATE cache_usage SET bytes = bytes - COALESCE(OLD.size_bytes, 0) WHERE id = 1;
      END;
    `)).immediate();

    // URL shortener table
    db.exec(`
      CREATE TABLE IF NOT EXISTS short_urls (
        code TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        access_count INTEGER DEFAULT 0,
        last_accessed INTEGER
      )
    `);

    db.transaction(() => {
      const columns = db.pragma('table_info(short_urls)').map(row => row.name);
      if (!columns.includes('expires_at')) db.exec('ALTER TABLE short_urls ADD COLUMN expires_at INTEGER');
      if (!columns.includes('revocation')) db.exec('ALTER TABLE short_urls ADD COLUMN revocation TEXT');
      // Pin legacy links on migration and persist any shorter retention on restart.
      db.prepare(`UPDATE short_urls SET expires_at = created_at + ?
        WHERE expires_at IS NULL OR expires_at > created_at + ?`).run(maxAgeDays * DAY, maxAgeDays * DAY);
    }).immediate();

    console.log('Database initialized', DB_PATH === ':memory:' ? '(ephemeral)' : '(persistent)');
    return db;
  } catch (err) {
    db = null;
    dbUnavailableError = err;
    throw err;
  }
}

const MAX_CACHE_BYTES = 1024 ** 3;
const CACHE_AGE_DAYS = 7;
const DAY_MS = 86400000;

export function getCache(hash) {
  if (!ensureDb()) return null;
  const now = Date.now();
  const cached = db.prepare('SELECT result FROM compilation_cache WHERE hash = ? AND created_at >= ?')
    .get(hash, now - CACHE_AGE_DAYS * DAY_MS);
  if (!cached) return null;
  db.prepare('UPDATE compilation_cache SET last_accessed = ?, hits = hits + 1 WHERE hash = ?')
    .run(now, hash);
  return cached.result;
}

function cacheBytes() {
  return db.prepare('SELECT bytes FROM cache_usage WHERE id = 1').pluck().get();
}

// Run under the writer transaction. Expire first, then walk the LRU
// index only as far as necessary, without materializing a list of hashes.
function trimCache(budget, ageDays, before = cacheBytes()) {
  const expiry = db.prepare('DELETE FROM compilation_cache WHERE created_at < ?');
  let deleted = expiry.run(Date.now() - ageDays * DAY_MS).changes;
  let bytes = deleted ? cacheBytes() : before;
  if (bytes > budget) {
    const evict = db.prepare(`
      DELETE FROM compilation_cache WHERE rowid = (
        SELECT rowid FROM compilation_cache ORDER BY last_accessed, rowid LIMIT 1
      ) RETURNING size_bytes
    `).pluck();
    while (bytes > budget) {
      const size = evict.get();
      if (size === undefined) break;
      bytes -= size;
      ++deleted;
    }
  }
  return { deleted, freedBytes: before - bytes };
}

export function setCache(hash, result, budget = MAX_CACHE_BYTES) {
  const size = Buffer.byteLength(result);
  if (size > budget || !ensureDb()) return 0;
  db.transaction(() => {
    // SQLite REPLACE can skip delete triggers. Account for both operations.
    db.prepare('DELETE FROM compilation_cache WHERE hash = ?').run(hash);
    const now = Date.now();
    db.prepare(`
      INSERT INTO compilation_cache (hash, result, created_at, last_accessed, size_bytes)
      VALUES (?, ?, ?, ?, ?)
    `).run(hash, result, now, now, size);
    const bytes = cacheBytes();
    if (bytes > budget) trimCache(budget, CACHE_AGE_DAYS, bytes);
  }).immediate();
  return size;
}

export function pruneCache(maxSizeBytes = MAX_CACHE_BYTES, maxAgeDays = CACHE_AGE_DAYS) {
  if (!ensureDb()) return { deleted: 0, freedBytes: 0 };
  return db.transaction(() => trimCache(maxSizeBytes, maxAgeDays)).immediate();
}

const DAY = 86400000;
const digest = token => crypto.createHash('sha256').update(token).digest('hex');

export function revokeShortUrl(code, token) {
  if (!ensureDb()) throw unavailableError();
  return db.prepare('DELETE FROM short_urls WHERE code = ? AND revocation = ?')
    .run(code, digest(token)).changes === 1;
}

export function createShortUrl(data, maxAgeDays = 30, entries, bytes) {
  if (!ensureDb()) throw unavailableError();
  try {
    return db.transaction(() => {
      const share = insertShare(data, maxAgeDays);
      pruneShortUrls(entries, maxAgeDays, bytes);
      if (!db.prepare('SELECT 1 FROM short_urls WHERE code = ?').get(share.code))
        throw new Error('Share exceeds available capacity');
      return share;
    }).immediate();
  } catch (error) {
    shareUsage = null;
    throw error;
  }
}

function insertShare(data, maxAgeDays) {
  if (!Number.isSafeInteger(maxAgeDays) || maxAgeDays < 1) throw new Error('Invalid retention');

  const code = crypto.randomBytes(16).toString('hex');
  const revokeToken = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const expiresAt = now + maxAgeDays * DAY;
  if (!Number.isSafeInteger(expiresAt)) throw new Error('Invalid retention');
  const dataStr = typeof data === 'string' ? data : JSON.stringify(data);
  db.prepare(`INSERT INTO short_urls (code, data, created_at, last_accessed, expires_at, revocation)
              VALUES (?, ?, ?, ?, ?, ?)`).run(code, dataStr, now, now, expiresAt, digest(revokeToken));
  if (shareUsage) {
    shareUsage.entries += 1;
    shareUsage.bytes += Buffer.byteLength(dataStr);
  }
  return { code, revokeToken, expiresAt };
}

// Upper bound on stored shares since the last full prune. Inserts add to it and
// deletes only shrink the real usage, so while it stays under the caps (and age
// expiry is recent) the full-table scan below can be skipped safely.
let shareUsage = null;
const SHARE_PRUNE_INTERVAL_MS = 60 * 1000;

export function pruneShortUrls(maxEntries = 10000, maxAgeDays = 30,
                               maxTotalBytes = 64 * 1024 * 1024) {
  if (!ensureDb()) return { deleted: 0 };
  if (shareUsage && Date.now() - shareUsage.at < SHARE_PRUNE_INTERVAL_MS &&
      shareUsage.entries <= maxEntries && shareUsage.bytes <= maxTotalBytes) {
    return { deleted: 0 };
  }

  const now = Date.now();
  const expired = db.prepare('DELETE FROM short_urls WHERE expires_at <= ? OR created_at <= ?')
    .run(now, now - maxAgeDays * DAY).changes;
  const count = db.prepare('SELECT COUNT(*) AS count FROM short_urls').get()?.count || 0;
  const excess = Math.max(0, count - maxEntries);
  let overflow = 0;
  if (excess > 0) {
    overflow = db.prepare(`
      DELETE FROM short_urls WHERE code IN (
        SELECT code FROM short_urls
        ORDER BY COALESCE(last_accessed, created_at) ASC, rowid ASC
        LIMIT ?
      )
    `).run(excess).changes;
  }

  const totalBytes = db.prepare(`
    SELECT COALESCE(SUM(LENGTH(CAST(data AS BLOB))), 0) AS bytes
    FROM short_urls
  `).get()?.bytes || 0;
  let overBudget = 0;
  let bytesRemoved = 0;
  if (totalBytes > maxTotalBytes) {
    let bytesToRemove = totalBytes - maxTotalBytes;
    const candidates = db.prepare(`
      SELECT code, LENGTH(CAST(data AS BLOB)) AS bytes
      FROM short_urls
      ORDER BY COALESCE(last_accessed, created_at) ASC, rowid ASC
    `).all();
    const remove = db.prepare('DELETE FROM short_urls WHERE code = ?');
    const pruneToBudget = db.transaction(() => {
      for (const candidate of candidates) {
        if (bytesToRemove <= 0) break;
        overBudget += remove.run(candidate.code).changes;
        bytesToRemove -= candidate.bytes;
        bytesRemoved += candidate.bytes;
      }
    });
    pruneToBudget();
  }
  shareUsage = {
    at: Date.now(),
    entries: Math.max(0, count - overflow - overBudget),
    bytes: Math.max(0, totalBytes - bytesRemoved),
  };
  return { deleted: expired + overflow + overBudget };
}

/**
 * Get data for short URL
 */
export function getShortUrl(code, maxAgeDays = null) {
  if (!ensureDb()) throw unavailableError();

  const stmt = db.prepare(`
    SELECT data, created_at, expires_at FROM short_urls WHERE code = ?
  `);
  const row = stmt.get(code);

  if (row) {
    const now = Date.now();
    if (row.expires_at <= now || (maxAgeDays !== null && row.created_at <= now - maxAgeDays * DAY)) {
      db.prepare('DELETE FROM short_urls WHERE code = ?').run(code);
      return null;
    }

    // Update access stats
    const updateStmt = db.prepare(`
      UPDATE short_urls
      SET last_accessed = ?, access_count = access_count + 1
      WHERE code = ?
    `);
    updateStmt.run(Date.now(), code);

    try {
      return JSON.parse(row.data);
    } catch {
      return row.data;
    }
  }

  return null;
}

/**
 * Get database stats
 */
export function getDbStats() {
  if (!ensureDb()) return emptyStats(false);

  const cacheStats = db.prepare(`
    SELECT COUNT(*) as count, SUM(size_bytes) as size, SUM(hits) as hits
    FROM compilation_cache
  `).get();

  const urlStats = db.prepare(`
    SELECT COUNT(*) as count, SUM(access_count) as accesses
    FROM short_urls
  `).get();

  return {
    available: true,
    cache: {
      entries: cacheStats?.count || 0,
      sizeBytes: cacheStats?.size || 0,
      totalHits: cacheStats?.hits || 0,
    },
    urls: {
      count: urlStats?.count || 0,
      totalAccesses: urlStats?.accesses || 0,
    },
  };
}

/**
 * Check if database is healthy
 */
export function isHealthy() {
  try {
    if (!ensureDb()) return false;
    db.prepare('SELECT 1').get();
    return true;
  } catch {
    return false;
  }
}

/**
 * Close database connection
 */
export function closeDb() {
  if (db) {
    db.close();
    db = null;
  }
  shareUsage = null;
}

export default {
  initDb,
  getCache,
  setCache,
  pruneCache,
  createShortUrl,
  getShortUrl,
  getDbStats,
  isHealthy,
  closeDb,
};
