import { isIPv4 } from 'node:net';

export interface CacheResult {
  levels: {
    l1d: LevelStats;
    l1i: LevelStats;
    l2: LevelStats;
    l3: LevelStats;
  };
  hotLines: HotLine[];
  suggestions: Suggestion[];
  events: number;
  traceCompleteness?: { endMarker: boolean; limitReached: boolean; countMismatch?: boolean };
  config: string;
}

interface LevelStats {
  hits: number;
  misses: number;
  hitRate: number;
  writebacks: number;
}

interface HotLine {
  file: string;
  line: number;
  hits: number;
  misses: number;
  missRate: number;
}

interface Suggestion {
  severity: 'high' | 'medium' | 'low';
  type: string;
  file: string;
  line: number;
  message: string;
  fix?: string;
}

export function validatedServerUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Server URL must be a valid ws:// or wss:// URL');
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    throw new Error('Server URL must use ws:// or wss://');
  }
  return url;
}

export function isLoopbackServer(url: URL) {
  return url.hostname === 'localhost' || url.hostname === '[::1]' || (isIPv4(url.hostname) && url.hostname.startsWith('127.'));
}

// The simulator reports rates as fractions in [0, 1].
export function percent(rate: number) {
  return Number.isFinite(rate) ? `${(rate * 100).toFixed(1)}%` : '—';
}

export function reportView(result: CacheResult) {
  const { levels, events, suggestions, traceCompleteness: trace } = result;
  const warning = trace?.countMismatch || trace?.endMarker === false
    ? 'Incomplete trace. Only received events are shown.'
    : trace?.limitReached ? 'Event limit reached. Results cover part of the run.' : '';
  return {
    events, warning, suggestions,
    l1Rate: percent(levels.l1d.hitRate),
    l2Rate: percent(levels.l2.hitRate),
    l1Misses: levels.l1d.misses,
    hotLines: result.hotLines?.filter(line => line.line > 0 && line.misses > 0)
      .slice(0, 10).map(line => ({ ...line, rate: percent(line.missRate) })),
  };
}
