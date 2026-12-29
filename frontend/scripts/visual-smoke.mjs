#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp } from 'node:fs/promises'
import net from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'
import { chromium } from 'playwright-core'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const frontendDir = resolve(scriptDir, '..')
const host = '127.0.0.1'
const timeoutMs = Number(process.env.CACHE_EXPLORER_VISUAL_TIMEOUT_MS || 120000)

let previewProcess
let browser
let page
let shuttingDown = false
let watchdog

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function commandPath(command) {
  const lookup = process.platform === 'win32' ? 'where' : 'which'
  const result = spawnSync(lookup, [command], { encoding: 'utf8' })
  if (result.status !== 0) return null
  return result.stdout.split(/\r?\n/).map(line => line.trim()).find(Boolean) || null
}

function browserExecutable() {
  const candidates = [
    process.env.CACHE_EXPLORER_BROWSER,
    commandPath('google-chrome'),
    commandPath('google-chrome-stable'),
    commandPath('chromium'),
    commandPath('chromium-browser'),
    commandPath('chrome'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ].filter(Boolean)

  return candidates.find(candidate => existsSync(candidate))
}

async function isPortFree(port) {
  return new Promise(resolvePort => {
    const server = net.createServer()
    server.once('error', () => resolvePort(false))
    server.once('listening', () => {
      server.close(() => resolvePort(true))
    })
    server.listen(port, host)
  })
}

async function pickPort(start = Number(process.env.CACHE_EXPLORER_VISUAL_PORT || 4273)) {
  for (let port = start; port < start + 50; port += 1) {
    if (await isPortFree(port)) return port
  }
  throw new Error(`No free visual smoke port found starting at ${start}`)
}

async function waitForHttp(url) {
  let lastError
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(url)
      if (response.ok) return
      lastError = new Error(`HTTP ${response.status}`)
    } catch (error) {
      lastError = error
    }
    await delay(250)
  }
  throw new Error(`Timed out waiting for ${url}: ${lastError?.message || 'unknown error'}`)
}

function startPreview(port) {
  const viteCli = resolve(frontendDir, 'node_modules', 'vite', 'bin', 'vite.js')
  const child = spawn(
    process.execPath,
    [viteCli, 'preview', '--host', host, '--port', String(port), '--strictPort'],
    {
      cwd: frontendDir,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )

  let output = ''
  child.stdout.on('data', chunk => { output += chunk.toString() })
  child.stderr.on('data', chunk => { output += chunk.toString() })
  child.once('exit', code => {
    if (!shuttingDown && code !== null && code !== 0 && code !== 130) {
      console.error(output)
    }
  })

  return child
}

function mockCacheLevel(hits, misses) {
  const total = hits + misses
  return {
    hits,
    misses,
    total,
    hitRate: total > 0 ? hits / total : 0,
    missRate: total > 0 ? misses / total : 0,
  }
}

function mockContractField(subsystem, status, drivesSimulation) {
  return {
    subsystem,
    status,
    drivesSimulation,
    resultSurface: [],
    description: `${subsystem} ${status}`,
  }
}

function mockProfile(id, displayName, modelConfidence = 'modeled') {
  return {
    id,
    aliases: id === 'educational' ? ['teaching-l1'] : [],
    displayName,
    vendor: displayName.split(' ')[0],
    architecture: id === 'm3' ? 'arm64' : 'x86_64',
    class: id === 'educational' ? 'teaching' : 'desktop',
    modelConfidence,
    validation: {
      source: 'visual-smoke fixture',
      confidence: modelConfidence,
      caveats: ['Fixture data for visual regression only.'],
    },
    details: {
      cache: {
        levels: {
          l1d: { sizeKB: id === 'educational' ? 8 : 48, assoc: 4, lineSize: 64 },
          l2: { sizeKB: id === 'educational' ? 32 : 2048, assoc: 8, lineSize: 64 },
          l3: { sizeKB: id === 'educational' ? 0 : 32768, assoc: 16, lineSize: 64 },
        },
      },
      memory: {
        l1HitCycles: id === 'educational' ? 2 : 4,
        l2HitCycles: id === 'educational' ? 8 : 12,
        l3HitCycles: id === 'educational' ? 0 : 42,
        dramCycles: id === 'educational' ? 80 : 190,
        tlbMissPenaltyCycles: id === 'educational' ? 20 : 70,
        l1BandwidthBytesPerCycle: id === 'educational' ? 16 : 64,
        l2BandwidthBytesPerCycle: id === 'educational' ? 16 : 32,
        dramBandwidthGBs: id === 'm3' ? 100 : 70,
        maxMemoryLevelParallelism: id === 'educational' ? 2 : 10,
      },
      executionCore: {
        issueWidth: id === 'educational' ? 2 : 6,
        robSize: id === 'educational' ? 32 : 352,
        hideableCycles: id === 'educational' ? 16 : 96,
        branchPredictor: id === 'educational' ? 'simple' : 'tournament',
        branchMispredictPenalty: id === 'educational' ? 8 : 16,
        vectorBits: id === 'm3' ? 128 : 256,
        vectorIsa: id === 'm3' ? 'neon' : 'avx2',
        loadPorts: id === 'educational' ? 1 : 3,
        storePorts: id === 'educational' ? 1 : 2,
        integerPipelines: id === 'educational' ? 1 : 4,
        fpPipelines: id === 'educational' ? 1 : 2,
      },
      prefetch: {
        activePolicy: id === 'educational' ? 'none' : 'stream',
        activeDegree: id === 'educational' ? 0 : 2,
        l1Stream: id !== 'educational',
        l1Stride: id !== 'educational',
        l2Streams: id === 'educational' ? 0 : 16,
        l2MaxDistance: id === 'educational' ? 0 : 512,
        l3Prefetch: id !== 'educational',
        pointerPrefetch: id === 'zen4',
      },
      topology: {
        activeCores: id === 'educational' ? 1 : 8,
        l1Scope: 'per-core',
        l2Scope: id === 'm3' ? 'cluster' : 'per-core',
        l3Scope: id === 'educational' ? 'none' : 'shared',
        coherence: id === 'educational' ? 'single-core' : 'mesi',
      },
      tlb: {
        dtlb: { entries: id === 'educational' ? 16 : 96, associativity: 4, pageSize: 4096 },
        itlb: { entries: id === 'educational' ? 16 : 128, associativity: 8, pageSize: 4096 },
      },
    },
    modelContract: {
      version: 1,
      statusTerms: {},
      fields: {
        cacheHierarchy: mockContractField('cache hierarchy', 'modeled', true),
        tlb: mockContractField('tlb', 'modeled', true),
        cacheTiming: mockContractField('cache timing', 'estimated', true),
        simd: mockContractField('simd', 'metadata-only', false),
        numa: mockContractField('numa', 'unsupported', false),
      },
    },
    notes: 'Visual smoke profile fixture.',
  }
}

function mockResult() {
  return {
    config: 'intel14',
    falseSharing: [
      { addr: '0x1000', accesses: 42 },
      { cacheLineAddr: '0x1100', accessCount: 250, accesses: [
        { threadId: 1, file: 'main.c', line: 6, count: 20, offset: 0, isWrite: true },
        { threadId: 2, file: 'main.c', line: 9, count: 21, offset: 56, isWrite: false },
      ] },
    ],
    events: 100000,
    cacheConfig: {
      l1d: { sizeKB: 48, assoc: 12, lineSize: 64, sets: 64 },
      l1i: { sizeKB: 32, assoc: 8, lineSize: 64, sets: 64 },
      l2: { sizeKB: 2048, assoc: 16, lineSize: 64, sets: 2048 },
      l3: { sizeKB: 36864, assoc: 12, lineSize: 64, sets: 49152 },
    },
    levels: {
      l1d: mockCacheLevel(94000, 6000),
      l2: mockCacheLevel(5200, 800),
      l3: mockCacheLevel(700, 100),
    },
    subsystems: { topology: { available: true, activeCores: 4,
      l1Scope: 'private', l2Scope: 'shared', l3Scope: 'shared', threadMapping: 'round-robin mapping',
      observedEvents: 2, events: [
        { sequence: 1, address: '0x1000', type: 'read-shared', sourceCore: 0, targetCore: 1, targetBefore: 'E', targetAfter: 'S' },
        { sequence: 2, address: '0x2000', type: 'invalidate-for-write', sourceCore: 2, targetCore: 0, targetBefore: 'M', targetAfter: 'I' },
      ], contention: [
      { address: '0x2000', accesses: 4, invalidatingWrites: 1, invalidatedCopies: 3, byCore: [1,1,1,1], invalidatedCopiesByWriter: [0,0,0,3] },
      { address: '0x1000', accesses: 3, invalidatingWrites: 2, invalidatedCopies: 2, byCore: [1,1,1,0], invalidatedCopiesByWriter: [0,1,1,0] },
    ] }, cacheEvidence: {
      available: true, touchSources: [{ file: 'main.c', line: 6 }], trailingCycles: 37, addresses: ['0x1000'], lineSize: 64,
      lines: [{ file: 'unknown', line: 0, accesses: 20, transitions: [0,19,0,0,0], misses: 4, intervalMisses: [0, 4],
        sample: { address: '0x1000', set: 0, tag: '0x1', hitLevel: 4, strideBytes: null, reuseGapAccesses: null } },
        { file: 'main.c', line: 6, accesses: 45, misses: 5, intervalMisses: [2, 3],
        sample: { address: '0x1000', set: 0, tag: '0x1', hitLevel: 4, strideBytes: null, reuseGapAccesses: null } }],
      windows: [
        { accesses: 32, misses: 2, fills: 1, touches: [2], endCycles: 160 },
        { accesses: 19, misses: 9, fills: 2, touches: [7], lastSource: [0], resident: [6], ways: [[-1, 3, 2]], endCycles: 440 },
      ],
    } },
    cacheState: { l1d: [{ core: 0, sets: 64, ways: 12, lines: [{ s: 17, w: 1, v: 1, t: '0xcafe', st: 'M' }] }] },
    hotLines: [
      { file: '/tmp/cache-explorer-visual/main.c', line: 6, hits: 9000, misses: 4000, missRate: 0.308, memoryMisses: 40, stallCycles: 2000, branchMispredictions: 0 },
      { file: '/tmp/cache-explorer-visual/main.c', line: 9, hits: 12000, misses: 900, missRate: 0.07, memoryMisses: 700, stallCycles: 30000, branchMispredictions: 12 },
      { file: '/tmp/cache-explorer-visual/main.c', line: 12, hits: 500, misses: 0, missRate: 0, memoryMisses: 0, stallCycles: 9000, branchMispredictions: 600 },
    ],
    summary: {
      primaryBottleneck: 'memory',
      estimatedCycles: 120000,
      confidence: 'medium',
      topSource: {
        file: 'examples/image_blur.c',
        line: 42,
        subsystem: 'memory',
        cycles: 48000,
      },
    },
    profile: mockProfile('intel14', 'Intel 14th Gen', 'calibrated'),
    provenance: {
      resultKind: 'simulated',
      executor: 'direct-dev',
      hardwareProfile: {
        id: 'intel14',
        displayName: 'Intel 14th Gen',
        modelConfidence: 'calibrated',
        validationConfidence: 'calibrated',
      },
      fidelity: {
        trace: 'full',
        sampleRate: 1,
        eventLimit: 1000000,
        fastMode: false,
        cacheSegments: true,
        prefetch: 'stream',
      },
      source: {
        path: 'main.c',
        language: 'c',
        config: 'intel14',
        optLevel: '-O0',
      },
      toolchain: {
        compiler: {
          command: 'clang',
          version: 'clang 21.0.0',
          optLevel: '-O0',
        },
        simulator: {
          path: '/tmp/cache-sim',
          sha256: 'abc123def4567890',
        },
      },
      caveats: ['Cycles and bottlenecks are simulator estimates, not wall-clock measurements.'],
    },
  }
}

function mockWorkloads() {
  return {
    workloads: [
      {
        id: 'image-blur-stencil-intel',
        description: 'Row-major versus column-major image blur on Intel.',
        example: 'examples/image_blur.c',
        optLevel: '-O2',
        config: 'intel',
        limit: 200000,
        variants: [{ id: 'row' }, { id: 'column', defines: ['RUN_COLUMN_MAJOR=1'] }],
        expectedRelationships: [{ metric: 'l1d.hitRate', relationship: 'row > column' }],
        identity: {
          manifestSha256: 'visual-smoke-manifest',
          sourceFiles: {
            'examples/image_blur.c': { sha256: 'visual-smoke-source' },
          },
        },
      },
      {
        id: 'hash-probe-zen4',
        description: 'Hash-table probe pattern on Zen 4.',
        example: 'examples/hash_probe.c',
        optLevel: '-O3',
        config: 'zen4',
        limit: 150000,
        variants: [{ id: 'linear' }, { id: 'quadratic' }],
        expectedRelationships: [{ metric: 'l1d.misses', relationship: 'linear < quadratic' }],
      },
    ],
  }
}

function mockWorkloadHistory() {
  return {
    available: true,
    source: 'visual-smoke',
    files: [{ file: 'workload-history.json', generatedAt: '2026-07-01T00:00:00.000Z' }],
    latest: {
      file: 'workload-history.json',
      generatedAt: '2026-07-01T00:00:00.000Z',
      summary: { ok: true, workloads: 2, passed: 2, failed: 0, durationMs: 5200 },
    },
    failures: [],
    slowestWorkloads: [{ id: 'image-blur-stencil-intel', ok: true, durationMs: 3200, checks: 1, variants: 2 }],
    durationDeltas: [],
  }
}

async function registerRoutes() {
  await page.route('**/health', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      status: 'healthy',
      sandbox: 'disabled',
      mode: 'development',
      version: 'visual-smoke',
      checks: { compiler: 'ok', temp_dir: 'ok' },
    }),
  }))
  await page.route('**/api/compilers', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      default: 'clang-21',
      compilers: [
        { id: 'clang-21', name: 'Clang', version: '21.0.0', major: 21, path: '/usr/bin/clang', source: 'mock', default: true },
      ],
    }),
  }))
  await page.route('**/profiles', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      profiles: [
        mockProfile('educational', 'Educational', 'educational'),
        mockProfile('intel14', 'Intel 14th Gen', 'calibrated'),
        mockProfile('zen4', 'AMD Zen 4', 'modeled'),
        mockProfile('m3', 'Apple M3', 'estimated'),
      ],
    }),
  }))
  await page.route('**/compile', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(mockResult()),
  }))
  const fulfillWorkloads = route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(mockWorkloads()),
  })
  await page.route('**/api/workloads', fulfillWorkloads)
  await page.route('**/api/workloads?**', fulfillWorkloads)
  await page.route('**/api/workloads/history', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(mockWorkloadHistory()),
  }))
}

function readUInt32(buffer, offset) {
  return buffer.readUInt32BE(offset)
}

function parsePng(buffer) {
  assert(buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), 'invalid PNG signature')

  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const idat = []

  while (offset < buffer.length) {
    const length = readUInt32(buffer, offset)
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii')
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = readUInt32(data, 0)
      height = readUInt32(data, 4)
      bitDepth = data[8]
      colorType = data[9]
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
    offset += length + 12
  }

  assert(bitDepth === 8, `unsupported PNG bit depth ${bitDepth}`)
  const bytesPerPixel = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0
  assert(bytesPerPixel > 0, `unsupported PNG color type ${colorType}`)

  const inflated = inflateSync(Buffer.concat(idat))
  const rowBytes = width * bytesPerPixel
  const pixels = Buffer.alloc(rowBytes * height)
  let inOffset = 0

  for (let y = 0; y < height; y += 1) {
    const filter = inflated[inOffset]
    inOffset += 1
    const rowOffset = y * rowBytes
    const previousRowOffset = rowOffset - rowBytes

    for (let x = 0; x < rowBytes; x += 1) {
      const raw = inflated[inOffset + x]
      const left = x >= bytesPerPixel ? pixels[rowOffset + x - bytesPerPixel] : 0
      const up = y > 0 ? pixels[previousRowOffset + x] : 0
      const upLeft = y > 0 && x >= bytesPerPixel ? pixels[previousRowOffset + x - bytesPerPixel] : 0
      let value
      if (filter === 0) value = raw
      else if (filter === 1) value = raw + left
      else if (filter === 2) value = raw + up
      else if (filter === 3) value = raw + Math.floor((left + up) / 2)
      else if (filter === 4) {
        const p = left + up - upLeft
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - upLeft)
        value = raw + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft)
      } else {
        throw new Error(`unsupported PNG filter ${filter}`)
      }
      pixels[rowOffset + x] = value & 0xff
    }
    inOffset += rowBytes
  }

  return { width, height, bytesPerPixel, pixels }
}

function assertNonBlankPng(buffer, label) {
  const png = parsePng(buffer)
  const colors = new Set()
  let opaqueSamples = 0
  let luminanceSum = 0
  const step = Math.max(1, Math.floor((png.width * png.height) / 6000))

  for (let pixel = 0; pixel < png.width * png.height; pixel += step) {
    const offset = pixel * png.bytesPerPixel
    const red = png.pixels[offset]
    const green = png.bytesPerPixel > 1 ? png.pixels[offset + 1] : red
    const blue = png.bytesPerPixel > 1 ? png.pixels[offset + 2] : red
    const alpha = png.bytesPerPixel === 4 ? png.pixels[offset + 3] : 255
    if (alpha > 0) opaqueSamples += 1
    luminanceSum += (red + green + blue) / 3
    colors.add(`${red >> 4},${green >> 4},${blue >> 4},${alpha >> 6}`)
  }

  const averageLuminance = luminanceSum / Math.max(1, Math.ceil((png.width * png.height) / step))
  assert(png.width >= 320 && png.height >= 480, `${label} screenshot is unexpectedly small: ${png.width}x${png.height}`)
  assert(opaqueSamples > 100, `${label} screenshot has too few opaque pixels`)
  assert(colors.size >= 12, `${label} screenshot appears blank; only ${colors.size} sampled colors`)
  assert(averageLuminance > 8 && averageLuminance < 248, `${label} screenshot luminance looks blank: ${averageLuminance}`)
}

async function assertVisible(selector, label) {
  const locator = page.locator(selector)
  await locator.waitFor({ state: 'visible', timeout: 8000 })
  assert(await locator.isVisible(), `${label} is not visible`)
}

async function assertLayoutStable(label) {
  const metrics = await page.evaluate(() => {
    const selectors = ['.header', '.workspace', '.editor-panel', '.results-panel']
    return selectors
      .map(selector => {
        const element = document.querySelector(selector)
        if (!element) return null
        const rect = element.getBoundingClientRect()
        return {
          selector,
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          right: Math.round(rect.right),
          bottom: Math.round(rect.bottom),
          overflow: element.scrollWidth > element.clientWidth + 2 || element.scrollHeight > element.clientHeight + 2,
        }
      })
      .filter(Boolean)
  })

  for (const item of metrics) {
    assert(item.width > 0 && item.height > 0, `${label} ${item.selector} has empty bounds`)
    assert(item.right > 0 && item.bottom > 0, `${label} ${item.selector} is offscreen`)
  }
}

async function capture(outputDir, label) {
  await page.waitForLoadState('networkidle').catch(() => {})
  await assertLayoutStable(label)
  const path = join(outputDir, `${label}.png`)
  const buffer = await page.screenshot({ path, fullPage: false })
  assertNonBlankPng(buffer, label)
  console.log(`[visual] captured ${path}`)
}

async function closeModal() {
  await page.getByRole('navigation', { name: 'Product' }).getByRole('link', { name: 'Analyze', exact: true }).click()
}

async function openProductArea(name) {
  const nav = page.getByRole('navigation', { name: 'Product' })
  if (name === 'Workloads') {
    await nav.locator('.header-more > summary').click()
    await nav.getByRole('link', { name: 'Workloads', exact: true }).click()
    return
  }
  await nav.getByRole('link', { name: 'CPU profiles', exact: true }).click()
}

async function verifyLineMetricSelector() {
  const panel = page.locator('.hotlines-panel')
  const select = panel.getByLabel('Rank hot lines by')
  const firstLocation = () => panel.locator('.hotspot-location').first().innerText()
  const checkBar = async expected => {
    const first = panel.locator('.hotspot').first()
    const width = await first.locator('.hotspot-track span').evaluate(el => parseFloat(el.style.width))
    if (Math.abs(width - expected) > 0.01 || !Number.isFinite(width)) throw new Error(`Unexpected share ${width}%`)
    if (!(await first.getAttribute('aria-description'))?.includes('reported lines')) throw new Error('Missing share description')
  }
  await checkBar(30000 / 41000 * 100)
  if (await select.inputValue() !== 'stallCycles') throw new Error('Expected stall cycles at launch')
  await select.selectOption('l1Misses')
  await checkBar(4000 / 4900 * 100)
  if ((await firstLocation()).trim() !== 'main.c:6') throw new Error('L1 misses should rank main.c:6 first')
  await select.selectOption('stallCycles')
  if ((await firstLocation()).trim() !== 'main.c:9') throw new Error('Stall cycles should rank main.c:9 first')
  await select.selectOption('branchMispredictions')
  if ((await firstLocation()).trim() !== 'main.c:12') throw new Error('Branch mispredicts should rank main.c:12 first')
  if (await panel.locator('.hotspot').count() !== 2) throw new Error('Lines without mispredicts should be hidden')
  await select.selectOption('l1Misses')
}

async function runVisualFlow(url, outputDir) {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await assertVisible('.empty-state', 'launch surface')
  await capture(outputDir, 'desktop-launch')

  await page.getByRole('button', { name: 'Run analysis', exact: true }).click()
  await page.getByText('Run details', { exact: true }).waitFor({ state: 'visible', timeout: 8000 })
  await capture(outputDir, 'desktop-result')
  await page.getByText('42 accesses', { exact: true }).waitFor({ state: 'visible' })
  await page.getByText('Read +56', { exact: true }).waitFor({ state: 'visible' })
  await verifyLineMetricSelector()
  const toggle = text => page.locator('summary').filter({ hasText: text }).first().click()
  await toggle('Memory behavior')
  await toggle('Access timeline')
  await page.getByLabel('Access interval').press('ArrowRight')
  await page.getByText(/37 estimated cycles after the last demand/).waitFor({ timeout: 5000 })
  assert(!await page.locator('.memory-evidence-row').first().getByText(/Successive cache lines/).count(), 'Unattributed streams must not yield patterns')
  await page.getByText(/Interval cost 280 estimated cycles · 440 cumulative/).waitFor({ timeout: 5000 })
  await page.getByText('No source location for 4 misses.').waitFor({ timeout: 5000 })
  await page.getByText(/source summary omits 2 misses/).waitFor({ timeout: 5000 })
  if (await page.locator('.interval-sources button').count() !== 1) throw new Error('Expected one actionable line')
  const jump = page.getByRole('button', { name: /main.c:6\s*3 misses/ })
  await jump.click({ timeout: 5000 })
  const csv = page.waitForEvent('download', { timeout: 5000 })
  await page.getByRole('button', { name: 'Interval CSV' }).click()
  const rows = readFileSync(await (await csv).path(), 'utf8').split('\n')
  assert(rows[1].startsWith('1,32,2,1,2,') && rows[2].startsWith('33,51,9,2,7,') && rows[2].includes('Segments'), 'wrong interval data')
  await page.getByLabel('Column width').selectOption('cycles')
  const bars = page.locator('svg[aria-label*="per access"] g[transform] > rect:first-of-type')
  assert(Math.abs(Number(await bars.nth(1).getAttribute('width')) / Number(await bars.first().getAttribute('width')) - 1.75) < .001, 'estimated cost width')
  const timeline = page.getByLabel('Timeline metric')
  await timeline.selectOption('bandwidth', { timeout: 5000 })
  const bandwidthChart = page.locator('svg[aria-label*="Demand fill bytes"]')
  assert((await bandwidthChart.locator('title').first().textContent()).includes('0.40 bytes per estimated cycle'), 'first interval fill rate')
  assert((await page.getByLabel('Access interval').getAttribute('aria-valuetext')).includes('0.46 bytes per estimated cycle'), 'second interval fill rate')
  assert(Math.abs(Number(rows[2].split(',').at(-1)) - 128 / 280) < .0001, 'bandwidth CSV')
  const scale = bandwidthChart.getByText(/B\/cycle/)
  const peak = await scale.textContent()
  await page.getByLabel('Interval target').selectOption('1000')
  assert(await scale.textContent() === peak, 'grouped intervals must preserve the scale')
  assert((await page.getByLabel('Access interval').getAttribute('aria-valuetext')).includes('0.44 bytes per estimated cycle'), 'grouped rate uses totals')
  await timeline.selectOption('hits')
  assert((await page.getByLabel('Access interval').getAttribute('aria-valuetext')).includes('Interval 1 of 1, L1 hits 78.4%'), 'merged hit rate')
  await page.getByLabel('Interval target').selectOption('0')
  await page.getByLabel('Access interval').press('ArrowRight')
  await page.getByText(/Interval cost 280 estimated cycles · 440 cumulative/).waitFor({ timeout: 5000 })
  await timeline.selectOption('fills')
  const layer = page.getByRole('combobox', { name: 'Map', exact: true })
  await layer.selectOption({ label: 'L2 residency' })
  assert(await page.locator('svg title').filter({ hasText: 'L2 way 3' }).count() === 1, 'way history')
  assert(await page.locator('svg line title').filter({ hasText: 'Unknown' }).count() === 1, 'unknown before observation')
  const zoom = page.getByRole('button', { name: 'Zoom to selection' })
  await zoom.press('Enter')
  const range = page.locator('[aria-live="polite"]').filter({ hasText: /^Intervals / })
  assert((await range.textContent()).startsWith('Intervals 2–2 '), 'zoom range announced')
  const reset = page.getByRole('button', { name: 'Show all intervals' })
  assert(await reset.getAttribute('aria-pressed') === null, 'zoom has a single action label')
  assert((await page.getByLabel('Access interval').getAttribute('aria-valuetext')).includes('Interval 2 of 2, DRAM fills 10.5%'), 'interval feedback')
  for (const format of ['SVG', 'PNG']) {
    const download = page.waitForEvent('download', { timeout: 5000 })
    await page.getByRole('button', { name: 'Download ' + format }).click()
    const data = readFileSync(await (await download).path())
    if (format === 'SVG') assert(data.includes('L2 residency') && data.includes('Segments') && data.includes('DRAM fills %') && data.includes('Intervals 2–2'), 'export view')
    else assert(data.subarray(1, 4).toString() === 'PNG' && data.readUInt32BE(16) === 1080, 'PNG output')
  }
  await reset.press('Space')
  await zoom.waitFor({ state: 'visible', timeout: 5000 })
  assert((await range.textContent()).startsWith('Intervals 1–2 '), 'full range announced')
  await toggle('Addresses in interval 2')
  assert(await page.getByRole('region', {name: 'Line residency'}).getByRole('button', { name: 'main.c:6' }).isEnabled(), 'last touch navigation')
  await page.getByRole('row', { name: /0x1000 7 L2 way 3 · L3 way 2 Set 0 · absent/ }).waitFor({ state: 'visible', timeout: 5000 })
  await toggle('Memory behavior')
  await toggle('Hardware model')
  await toggle('Coherence timeline')
  const history = page.getByRole('region', { name: 'Peer state changes' })
  await history.getByText('E → S').waitFor({ timeout: 5000 })
  await history.locator('..').screenshot({ path: join(outputDir, 'coherence-history.png') })
  await page.getByRole('combobox', { name: 'Cache line', exact: true }).selectOption('0x2000')
  assert(await history.locator('tbody tr').count() === 1 && (await history.textContent()).includes('M → I'), 'peer state by line')
  await toggle('Coherence timeline')
  await toggle('Contended lines')
  const scores = await page.locator('summary').filter({ hasText: 'copies per access' }).allTextContents()
  assert(scores[0].includes('0.75') && scores[1].includes('0.67'), 'copy ranking')
  await toggle('Hardware model')
  await toggle('Cache and timing')
  await page.locator('.set-pages').getByText('Next').click()
  await page.getByRole('img', { name: /Set 17, way 1, M, tag 0xcafe, dirty/ }).focus()
  await assertVisible('.cache-tooltip', 'keyboard cache line details')
  await page.locator('.cache-tooltip').filter({ hasText: /Tag:\s*0xcafe\s*Dirty:\s*Yes/ }).waitFor({ timeout: 5000 })
  const edge = page.viewportSize()
  await page.getByRole('img', { name: /Set 17, way 1, M/ }).dispatchEvent('mouseover', {
    clientX: edge.width - 1, clientY: edge.height - 1,
  })
  await page.waitForFunction(() => {
    const box = document.querySelector('.cache-tooltip')?.getBoundingClientRect()
    return box && box.right <= innerWidth && box.bottom <= innerHeight && box.right > innerWidth - 12
  }, undefined, { timeout: 3000 })
  await toggle('Cache and timing')

  await page.getByRole('button', { name: 'Split', exact: true }).click()
  await assertVisible('.workspace.split .modified .view-lines', 'split editor')
  await assertVisible('.hotspot.dominant', 'split keeps report A')
  await capture(outputDir, 'split-editor')
  await page.getByRole('button', { name: 'Close split' }).click()

  await openProductArea('Explore')
  await page.getByRole('heading', { name: 'CPU profiles', exact: true }).waitFor({ state: 'visible', timeout: 8000 })
  await capture(outputDir, 'hardware-explorer')
  await closeModal()

  await openProductArea('Workloads')
  await page.getByText('Verified workloads', { exact: true }).waitFor({ state: 'visible', timeout: 8000 })
  await page.locator('.workload-name').filter({ hasText: 'image-blur-stencil-intel' }).waitFor({ state: 'visible', timeout: 8000 })
  await capture(outputDir, 'workload-catalog')
  await closeModal()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Results', exact: true }).click()
  await assertVisible('.empty-state', 'mobile launch surface')
  await capture(outputDir, 'mobile-results-launch')

  const result = mockResult()
  const windows = result.subsystems.cacheEvidence.windows
  windows[1].endCycles = windows[0].endCycles
  windows.push({ ...windows[0], endCycles: windows[1].endCycles + 100000 })
  await page.route('**/compile', route => route.fulfill({ json: result }), { times: 1 })
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Run analysis', exact: true }).click()
  await toggle('Memory behavior')
  await toggle('Access timeline')
  await timeline.selectOption('bandwidth')
  const interval = page.getByLabel('Access interval')
  await interval.press('ArrowRight')
  assert((await interval.getAttribute('aria-valuetext')).includes('unavailable'), 'zero-duration rate')
  await interval.press('ArrowRight')
  assert((await interval.getAttribute('aria-valuetext')).includes('0.00064 bytes'), 'tiny positive rate')
  const download = page.waitForEvent('download', { timeout: 5000 })
  await page.getByRole('button', { name: 'Interval CSV' }).click()
  const rates = readFileSync(await (await download).path(), 'utf8').split('\n').slice(1).map(row => row.split(',').at(-1))
  assert(rates.length === 3 && Number(rates[0]) === 0.4 && rates[1] === '' && Number(rates[2]) === 0.00064,
    'only the undefined bandwidth should be blank in CSV')
}

async function cleanup() {
  if (browser) await browser.close().catch(() => {})
  if (previewProcess) {
    shuttingDown = true
    if (previewProcess.exitCode === null && previewProcess.signalCode === null) {
      const exited = new Promise(resolveExit => previewProcess.once('exit', resolveExit))
      previewProcess.kill('SIGTERM')
      await Promise.race([exited, delay(2000)])
      if (previewProcess.exitCode === null && previewProcess.signalCode === null) {
        previewProcess.kill('SIGKILL')
        await Promise.race([exited, delay(2000)])
      }
    }
    previewProcess.stdout?.destroy()
    previewProcess.stderr?.destroy()
  }
}

process.once('SIGINT', async () => {
  await cleanup()
  process.exit(130)
})

try {
  assert(existsSync(resolve(frontendDir, 'dist', 'index.html')), 'Build frontend before visual check: npm run build')
  const executablePath = browserExecutable()
  assert(executablePath, 'No Chrome/Chromium executable found. Set CACHE_EXPLORER_BROWSER to a browser binary.')

  watchdog = setTimeout(() => {
    console.error(`Visual smoke timed out after ${timeoutMs}ms`)
    cleanup().finally(() => process.exit(1))
  }, timeoutMs)
  watchdog.unref?.()

  const outputDir = process.env.CACHE_EXPLORER_VISUAL_DIR
    ? resolve(process.env.CACHE_EXPLORER_VISUAL_DIR)
    : await mkdtemp(join(tmpdir(), 'cache-explorer-visual-'))
  await mkdir(outputDir, { recursive: true })

  const port = await pickPort()
  const url = `http://${host}:${port}/`
  previewProcess = startPreview(port)
  await waitForHttp(url)

  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  page = await browser.newPage()
  page.on('pageerror', error => {
    console.error(`[pageerror] ${error.stack || error.message}`)
  })
  await registerRoutes()
  await runVisualFlow(url, outputDir)
  console.log(`Visual smoke passed (${outputDir})`)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  if (watchdog) clearTimeout(watchdog)
  await cleanup()
}
