import { getHardwareProfile } from '../hardwareProfiles.js';

export function canonicalPolicy(value) {
  return value === 'next_line' || value === 'next-line' ? 'next' : value;
}

// An intentionally capped run is useful as a partial result. A mismatched
// trailer cannot establish even which part of the trace was simulated.
function consistentTrace(data, { eventLimit: limit }) {
  const end = data?.traceCompleteness;
  return end?.endMarker === true && !end.countMismatch &&
    Number.isSafeInteger(data.events) && data.events >= 0 &&
    Number.isSafeInteger(end.eventsObserved) && end.eventsObserved >= data.events &&
    end.eventsEmitted === data.events && data.events === Math.min(limit, end.eventsObserved) &&
    end.limitReached === (end.eventsObserved > data.events);
}

export function sandboxResultError(data, options) {
  if (data?.error) return 'compile_error';
  // Zig does not run the LLVM runtime's exit hook and cannot supply a trailer.
  if (!data?.levels || (options.language !== 'zig' && !consistentTrace(data, options))) return 'incomplete_trace';
  const capture = data.capture;
  if (capture !== undefined && (capture?.sampleRate !== options.sampleRate || capture.truncated !== false ||
      (capture.eventLimit != null && capture.eventLimit !== options.eventLimit))) return 'incomplete_trace';
  const catalog = getHardwareProfile(options.config);
  const expected = options.config === 'custom' ? 'custom' : catalog?.id;
  const actual = data.profile?.id;
  if (!expected || (actual !== expected && getHardwareProfile(actual)?.id !== expected)) return 'profile_mismatch';
  const emitted = data.profile.details?.prefetch;
  // Custom geometry has no catalog entry. Cross-check the two reported surfaces.
  const defaults = options.prefetch === 'preset' && (catalog?.details.prefetch ?? emitted);
  const policy = defaults ? defaults.activePolicy : options.prefetch ?? 'none';
  const degree = defaults ? defaults.activeDegree : 2;
  for (const [name, distance] of [[emitted?.activePolicy, emitted?.activeDegree], [data.prefetch?.policy, data.prefetch?.degree]]) {
    if (name != null && canonicalPolicy(name) !== canonicalPolicy(policy)) return 'profile_mismatch';
    if (distance != null && policy !== 'none' && distance !== degree) return 'profile_mismatch';
  }
  return null;
}
