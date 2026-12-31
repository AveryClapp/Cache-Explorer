import type { CustomCacheConfig, Language, SelectOption } from '../types'

export const isApple = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent)
export const RUN_SHORTCUT_LABEL = isApple ? '⌘↵' : 'Ctrl+↵'

// Preset sizes in KiB and associativity. The picker and the hierarchy use the
// same values, checked against the simulator by the live smoke test.
function preset(value: string, label: string, group: string, ...levels: [number, number][]) {
  const desc = levels.map(([size], i) => `${capacity(size)} L${i + 1}`).join(', ')
  return { value, label, group, desc, levels }
}

export function capacity(kib: number) {
  return kib >= 1024 ? `${kib / 1024} MiB` : `${kib} KiB`
}

export const HARDWARE_OPTIONS = [
  preset('educational', 'Educational', 'Learning', [1, 2], [4, 4], [16, 8]),
  { value: 'custom', label: 'Custom', group: 'Custom', desc: 'Configure your own cache sizes', levels: [] },
  preset('intel', 'Intel 12th Gen', 'Intel', [32, 8], [1024, 8], [32768, 16]),
  preset('intel14', 'Intel 14th Gen', 'Intel', [48, 12], [2048, 16], [36864, 18]),
  preset('xeon', 'Intel Xeon', 'Intel', [48, 12], [1280, 20], [49152, 12]),
  preset('xeon8488c', 'Xeon 8488C', 'Intel', [48, 12], [2048, 16], [98304, 12]),
  preset('zen3', 'AMD Zen 3', 'AMD', [32, 8], [512, 8], [32768, 16]),
  preset('amd', 'AMD Zen 4', 'AMD', [32, 8], [1024, 8], [32768, 16]),
  preset('epyc', 'AMD EPYC', 'AMD', [32, 8], [512, 8], [262144, 16]),
  preset('apple', 'Apple M1', 'Apple', [64, 8], [4096, 16], [32768, 16]),
  preset('m2', 'Apple M2', 'Apple', [128, 8], [16384, 16], [24576, 12]),
  preset('m3', 'Apple M3', 'Apple', [128, 8], [32768, 16], [32768, 16]),
  preset('graviton', 'AWS Graviton 3', 'ARM', [64, 4], [1024, 8], [32768, 16]),
  preset('embedded', 'Embedded ARM', 'ARM', [32, 4], [512, 8]),
  preset('rpi4', 'Raspberry Pi 4', 'ARM', [32, 2], [1024, 16]),
]

export function presetLevels(config: string) {
  return HARDWARE_OPTIONS.find(option => option.value === config)?.levels
    .map(([sizeKB, associativity]) => ({ sizeKB, associativity, lineSize: 64 })) ?? []
}

export function customLevels(custom: CustomCacheConfig) {
  return (['l1', 'l2', 'l3'] as const).map(key => ({
    sizeKB: custom[`${key}Size`] / 1024, associativity: custom[`${key}Assoc`], lineSize: custom.lineSize,
  })).filter(level => level.sizeKB > 0)
}

export function invalidCache(custom: CustomCacheConfig) {
  const invalid = customLevels(custom).findIndex(({ sizeKB, lineSize, associativity }) =>
    !Number.isInteger(Math.log2(sizeKB * 1024 / (lineSize * associativity))))
  return invalid < 0 ? '' : `L${invalid + 1} set count must be a power of two. Adjust the size or associativity.`
}

export const OPT_LEVEL_OPTIONS: SelectOption[] = [
  { value: '-O0', label: '-O0', desc: 'No optimization - best for debugging' },
  { value: '-O1', label: '-O1', desc: 'Basic optimizations' },
  { value: '-O2', label: '-O2', desc: 'Standard optimizations' },
  { value: '-O3', label: '-O3', desc: 'Aggressive optimizations' },
  { value: '-Os', label: '-Os', desc: 'Optimize for size' },
]

export const PREFETCH_OPTIONS: SelectOption[] = [
  { value: 'preset', label: 'CPU default', desc: 'Use each profile’s policy and prefetch distance' },
  { value: 'none', label: 'None', desc: 'No hardware prefetching' },
  { value: 'next', label: 'Next line', desc: 'Prefetch adjacent cache line on miss' },
  { value: 'stream', label: 'Stream', desc: 'Detect sequential access patterns' },
  { value: 'stride', label: 'Stride', desc: 'Detect strided access patterns' },
  { value: 'adaptive', label: 'Adaptive', desc: 'Combines stream + stride detection' },
  { value: 'intel', label: 'Intel DCU', desc: 'Intel Data Cache Unit prefetcher' },
]

export const LIMIT_OPTIONS: SelectOption[] = [
  { value: '10000', label: '10K' },
  { value: '50000', label: '50K' },
  { value: '100000', label: '100K' },
  { value: '500000', label: '500K' },
  { value: '1000000', label: '1M' },
  { value: '2000000', label: '2M (max)' },
  { value: 'custom', label: 'Custom' },
]

export const SAMPLE_OPTIONS: SelectOption[] = [
  { value: '1', label: '1:1 (all)' },
  { value: '2', label: '1:2' },
  { value: '4', label: '1:4' },
  { value: '8', label: '1:8' },
  { value: '16', label: '1:16' },
]

export const FAST_MODE_OPTIONS: SelectOption[] = [
  { value: 'false', label: 'Full (3C)', desc: 'Tracks compulsory, capacity, conflict misses' },
  { value: 'true', label: 'Fast', desc: '~3x faster, skips miss classification' },
]

export const LANGUAGE_LABELS: Record<Language, string> = { c: 'C', cpp: 'C++', rust: 'Rust', zig: 'Zig' }
