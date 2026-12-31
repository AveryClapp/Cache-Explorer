import { getHardwareProfile } from '../hardwareProfiles.js';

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
  const expected = options.config === 'custom' ? 'custom' : getHardwareProfile(options.config)?.id;
  return expected && data.profile?.id === expected ? null : 'profile_mismatch';
}
