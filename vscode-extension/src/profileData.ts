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
  traceCompleteness?: { endMarker: boolean; limitReached: boolean; countMismatch?: boolean; eventsEmitted: number; eventsObserved: number };
  provenance?: { fidelity?: { trace: string; sampleRate: number; cacheSegments: boolean } };
  capture?: { sampleRate: number; truncated: boolean };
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
  location?: string;
  file?: string;
  line?: number;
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

function normalizeSuggestion(s: Suggestion) {
  const match = typeof s.location === 'string' && /^(.+):([1-9]\d*)$/.exec(s.location);
  const file = match ? match[1] : s.file;
  const line = match ? Number(match[2]) : s.line;
  return typeof file === 'string' && file && Number.isSafeInteger(line) && line! > 0
    ? { ...s, file, line } : { ...s, file: undefined, line: undefined };
}

export function isInputFile(file: unknown, language: string) {
  const ext = language === 'rust' ? 'rs' : language;
  const path = typeof file === 'string' ? file.replace(/\\/g, '/') : '';
  const name = path.split('/').pop();
  return (name === `main.${ext}` || name === `input.${ext}`) &&
    (path === name || path === '/workspace/input.' + ext || /\/cache-explorer-[^/]+\/[^/]+$/.test(path));
}

function traceWarning({ events, traceCompleteness: trace, provenance, capture }: CacheResult) {
  if (trace?.limitReached && trace.endMarker === true && !trace.countMismatch && trace.eventsEmitted === events &&
      trace.eventsObserved > events) return 'Event limit reached. Results cover part of the run.';
  if (!Number.isSafeInteger(events) || events < 1 || trace?.endMarker !== true || trace.limitReached !== false ||
      trace.countMismatch || trace.eventsEmitted !== events || trace.eventsObserved !== events)
    return 'Incomplete or unverified trace. Only received events are shown.';
  const fidelity = provenance?.fidelity;
  if (fidelity?.trace !== 'full' || fidelity.sampleRate !== 1 || fidelity.cacheSegments !== false ||
      (capture !== undefined && (capture?.sampleRate !== 1 || capture.truncated !== false)))
    return 'Full sampling coverage could not be verified. Advice is hidden.';
  return '';
}

function inputRows(result: CacheResult, language: string, lineCount: number) {
  const metrics = new Map<number, HotLine>();
  for (const row of result.hotLines ?? []) {
    if (!isInputFile(row.file, language) || !Number.isInteger(row.line) || row.line < 1 || row.line > lineCount ||
        !Number.isFinite(row.missRate) || row.missRate < 0 || row.missRate > 1 ||
        !Number.isSafeInteger(row.hits) || row.hits < 0 || row.hits + row.misses <= 0 ||
        !Number.isSafeInteger(row.misses) || row.misses < 0) continue;
    // Multiple accepted paths can identify the same line in this input.
    const previous = metrics.get(row.line);
    if (!previous) metrics.set(row.line, { ...row, missRate: row.misses / (row.hits + row.misses) });
    else {
      previous.hits += row.hits;
      previous.misses += row.misses;
      previous.missRate = previous.misses / (previous.hits + previous.misses);
    }
  }
  return [...metrics.values()];
}

function levelRate(level: LevelStats) {
  return level.hits + level.misses === 0 ? 'N/A' : percent(level.hitRate);
}

export function reportView(result: CacheResult, language?: string, lineCount = Number.MAX_SAFE_INTEGER) {
  const { levels, events, suggestions } = result;
  const warning = traceWarning(result);
  return {
    events, warning, suggestions: (warning ? [] : suggestions ?? []).map(normalizeSuggestion).map(s =>
      language && !isInputFile(s.file, language) ? { ...s, file: undefined, line: undefined } : s),
    l1Rate: levelRate(levels.l1d),
    l2Rate: levelRate(levels.l2),
    l1Misses: levels.l1d.misses,
    hotLines: (language ? inputRows(result, language, lineCount) : result.hotLines ?? [])
      .filter(line => line.line > 0 && line.misses > 0).sort((a, b) => b.misses - a.misses)
      .slice(0, 10).map(line => ({ ...line, rate: percent(line.missRate) })),
  };
}

export function lineHints(result: CacheResult, language: string, lineCount: number) {
  if (traceWarning(result)) return [];
  const hints = new Map<number, { index: number; severity: number | null; title: string; suggestions: string[] }>();
  for (const row of inputRows(result, language, lineCount)) {
    hints.set(row.line, {
      index: row.line - 1, severity: row.missRate > 0.20 ? 2 : row.missRate < 0.05 ? 0 : 1,
      title: `${percent(1 - row.missRate)} L1 hit rate · ${row.misses} misses`, suggestions: [],
    });
  }
  // The simulator ranks suggestions and hot lines independently.
  for (const suggestion of result.suggestions ?? []) {
    const { file, line, message, fix } = normalizeSuggestion(suggestion);
    if (!line || line > lineCount || !isInputFile(file, language)) continue;
    const text = [message, fix].filter(v => typeof v === 'string').join(' ').trim();
    if (!text) continue;
    const hint = hints.get(line) ?? { index: line - 1, severity: null, title: 'Cache suggestions', suggestions: [] as string[] };
    hint.suggestions.push(text);
    hints.set(line, hint);
  }
  return [...hints.values()];
}

// Workspace settings can veto a user opt-in, never grant one.
export function autoProfileEnabled(setting?: {
  globalValue?: boolean; workspaceValue?: boolean; workspaceFolderValue?: boolean;
}) {
  return setting?.globalValue === true && setting.workspaceValue !== false && setting.workspaceFolderValue !== false;
}
