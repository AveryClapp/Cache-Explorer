import { CONFIG } from '../config.js';

// The runtime and CLI use zero to request the maximum trace size.
export function normalizeEventLimit(value = 1_000_000) {
  if (!Number.isSafeInteger(value) || value < 0) return null;
  return Math.min(value || 2_000_000, 2_000_000);
}

export function sandboxSource(input) {
  if (Array.isArray(input) && input.length !== 1) return null;
  const code = Array.isArray(input) ? input[0]?.code : input;
  return typeof code === 'string' && code.trim() ? code : null;
}

export function normalizeRequestTimeout(value, timeouts = CONFIG.timeouts) {
  const timeout = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(timeout)) return timeouts.default;
  return Math.min(Math.max(Math.trunc(timeout), timeouts.min), timeouts.max);
}

export function validateWorkPlan({ configs, variants = 1 }, limits = CONFIG.workPlan) {
  if (configs > limits.maxConfigs) {
    return `A request may use at most ${limits.maxConfigs} hardware profiles`;
  }
  if (variants > limits.maxVariants) {
    return `An experiment may use at most ${limits.maxVariants} variants`;
  }
  if (configs * variants > limits.maxRuns) {
    return `An experiment may schedule at most ${limits.maxRuns} profile-variant runs`;
  }
  return null;
}

export function parseConfigList(value, allowedConfigs = null) {
  const configs = Array.isArray(value) ? value.map(String) : String(value).split(',');
  const allowed = allowedConfigs ? new Set(allowedConfigs) : null;

  if (
    configs.length === 0 || new Set(configs).size !== configs.length
    || configs.some(config => !/^[A-Za-z0-9_.-]+$/.test(config))
    || (allowed && configs.some(config => !allowed.has(config)))
  ) {
    return null;
  }

  return configs;
}

export function validateSharePayload(value, maxBytes = CONFIG.persistence.maxShareBytes) {
  let encoded;
  try {
    encoded = JSON.stringify(value);
  } catch {
    return 'Shared state must be JSON serializable';
  }
  if (encoded === undefined) return 'Shared state must be JSON serializable';
  if (Buffer.byteLength(encoded, 'utf8') > maxBytes) {
    return `Shared state may be at most ${maxBytes} bytes`;
  }
  return null;
}
