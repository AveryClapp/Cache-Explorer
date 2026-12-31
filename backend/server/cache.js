/**
 * Compilation Cache Layer
 * Caches compilation results to speed up repeat runs
 */

import { sandboxResultError } from './services/sandboxResult.js';
import crypto from 'crypto';
import { getCache, setCache, pruneCache } from './db.js';

const PRUNE_INTERVAL_MS = 60 * 60 * 1000;
let pruneInterval = null;

/**
 * Generate a cache key from compilation inputs
 */
export function generateCacheKey(inputs) {
  const normalized = {
    // Prior sandbox entries were decorated before the emitted profile was checked.
    schemaVersion: 11,
    language: inputs.language,
    files: inputs.files.map(f => ({ name: f.name, code: f.code, language: f.language })),
    config: inputs.config,
    optLevel: inputs.optLevel,
    prefetch: inputs.prefetch || 'none',
    defines: inputs.defines || [],
    sampleRate: inputs.sampleRate || 1,
    eventLimit: inputs.eventLimit || 0,
    fastMode: inputs.fastMode === true,
    segmentCaching: inputs.segmentCaching === true,
    customConfig: inputs.customConfig || null,
    hardwareLab: inputs.hardwareLab || {},
    compiler: inputs.compiler || null,
    executor: inputs.executor || 'direct',
    sandboxImageId: inputs.sandboxImageId,
  };

  const stableValue = value => {
    if (Array.isArray(value)) return value.map(stableValue);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.keys(value).sort().map(key => [key, stableValue(value[key])])
      );
    }
    return value;
  };

  const json = JSON.stringify(stableValue(normalized));
  return crypto.createHash('sha256').update(json).digest('hex');
}

function cacheable(inputs, result) {
  if (!result || result.error || result.traceCompleteness?.endMarker === false || result.traceCompleteness?.countMismatch) return false;
  return inputs.executor !== 'sandbox' || (inputs.language !== 'zig' && !sandboxResultError(result, inputs));
}

/**
 * Try to get a cached result
 * Returns null if not found or expired
 */
export function getCachedResult(inputs) {
  const hash = generateCacheKey(inputs);
  const cached = getCache(hash);

  if (cached) {
    try {
      const result = JSON.parse(cached);
      return cacheable(inputs, result) ? result : null;
    } catch (e) {
      console.warn('Failed to parse cached result:', e);
      return null;
    }
  }

  return null;
}

/**
 * Store a compilation result in cache
 */
export function cacheResult(inputs, result) {
  if (!cacheable(inputs, result)) return false;
  const hash = generateCacheKey(inputs);
  const json = JSON.stringify(result);

  try {
    return setCache(hash, json) > 0;
  } catch (e) {
    console.warn('Failed to cache result:', e);
    return false;
  }
}

/**
 * Start periodic cache pruning
 */
export function startCachePruning() {
  if (pruneInterval) return;

  pruneInterval = setInterval(() => {
    try {
      const { deleted, freedBytes } = pruneCache();
      if (deleted > 0) {
        console.log(`Cache pruned: ${deleted} entries, ${(freedBytes / 1024 / 1024).toFixed(1)}MB freed`);
      }
    } catch (e) {
      console.warn('Cache pruning failed:', e);
    }
  }, PRUNE_INTERVAL_MS);
}

/**
 * Stop cache pruning (for graceful shutdown)
 */
export function stopCachePruning() {
  if (pruneInterval) {
    clearInterval(pruneInterval);
    pruneInterval = null;
  }
}

export default {
  generateCacheKey,
  getCachedResult,
  cacheResult,
  startCachePruning,
  stopCachePruning,
};
