import { analyzeLatency, HEADER, MAX_BYTES } from './report.mjs'

// A repeat with a rare slowdown despite a faster median.
function demo() {
  const metadata = { runs: 4, eventsPerRun: 10000, warmup: 0, baseline: 'Original', candidate: 'Revision',
    workload: 'Synthetic replay', clock: 'Generated', boundary: 'One message', host: 'Demo',
    order: 'Generated pairs', build: 'Demo', concurrency: 'Single stream' }
  const lines = ['# hardware-explorer-latency-v1 ' + JSON.stringify(metadata), HEADER]
  for (let r = 1; r <= metadata.runs; r++) {
    for (let i = 1; i <= metadata.eventsPerRun; i++) {
      const ns = 130 + (i * 17 % 101) + r * 3 + (i % 25 === 0 ? 130 : 0)
      const spike = r === 3 && i % 71 === 0 ? 580 + i % 79 : 0
      lines.push([r, i, ns, ns - 27 + spike].join(','))
    }
  }
  return new TextEncoder().encode(lines.join('\n') + '\n')
}

self.onmessage = async ({ data }: MessageEvent<File | 'demo'>) => {
  try {
    if (data !== 'demo' && data.size > MAX_BYTES) throw new Error('Capture exceeds 64 MiB.')
    const bytes = data === 'demo' ? demo() : new Uint8Array(await data.arrayBuffer())
    self.postMessage({ report: await analyzeLatency(bytes) })
  } catch (error) {
    self.postMessage({ error: (error as Error).message })
  }
}
