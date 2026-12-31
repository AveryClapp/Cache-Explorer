#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import net from 'node:net'
import { dirname, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import LZString from 'lz-string'
import { chromium } from 'playwright-core'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const frontendDir = resolve(scriptDir, '..')
const host = '127.0.0.1'
const maxLayoutScrollDelta = 24
const smokeTimeoutMs = Number(process.env.CACHE_EXPLORER_UI_SMOKE_TIMEOUT_MS || 180000)

let previewProcess
let browser
let page
let shuttingDown = false
let currentStep = 'startup'
let smokeTimer

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function startSmokeTimeout() {
  smokeTimer = setTimeout(() => {
    console.error(`UI smoke timed out after ${smokeTimeoutMs}ms during "${currentStep}"`)
    cleanup().finally(() => process.exit(1))
  }, smokeTimeoutMs)
  smokeTimer.unref?.()
}

function clearSmokeTimeout() {
  if (smokeTimer) clearTimeout(smokeTimer)
}

async function runSmokeStep(label, action) {
  currentStep = label
  const startedAt = Date.now()
  console.log(`[ui-smoke] ${label}`)
  await action()
  console.log(`[ui-smoke] ${label} ok (${Date.now() - startedAt}ms)`)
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

async function pickPort(start = Number(process.env.CACHE_EXPLORER_UI_PORT || 4173)) {
  for (let port = start; port < start + 50; port += 1) {
    if (await isPortFree(port)) return port
  }
  throw new Error(`No free UI smoke port found starting at ${start}`)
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

async function assertVisible(locator, label) {
  await locator.waitFor({ state: 'visible', timeout: 5000 })
  assert(await locator.isVisible(), `${label} is not visible`)
}

async function waitForRequestCount(requests, count, label) {
  const startedAt = Date.now()
  while (requests.length < count) {
    if (Date.now() - startedAt > 5000) {
      throw new Error(`${label} did not reach ${count} requests; saw ${requests.length}`)
    }
    await delay(50)
  }
}

function workloadName(id) {
  return page.locator('.workload-row .workload-name').filter({ hasText: id })
}

async function openHeaderTool(name) {
  const routes = {
    Hardware: { view: 'comparisons', more: 'Across CPUs' },
    Experiment: { view: 'experiments', more: 'Saved builds' },
    Explore: { view: 'profiles', primary: 'CPU profiles' },
    Workloads: { view: 'workloads', more: 'Workloads' },
  }
  const route = routes[name]
  assert(route, `unknown header tool ${name}`)
  const nav = page.getByRole('navigation', { name: 'Product' })
  if (route.more) {
    await nav.locator('.header-more > summary').click()
    await nav.getByRole('link', { name: route.more, exact: true }).click()
  } else {
    await nav.getByRole('link', { name: route.primary, exact: true }).click()
  }
  assert(new URL(page.url()).searchParams.get('view') === route.view, `${name} navigation did not update the URL`)
}

// The header run setup button shows CPU profile and opt level; the rest is in its tooltip.
async function assertRunSetupDetails(expected, label) {
  const button = page.getByRole('button', { name: /^Run setup/ })
  await assertVisible(button, `${label} run setup`)
  const title = await button.getAttribute('title')
  for (const value of expected) assert(title?.includes(value), `${label} run setup should include "${value}", saw ${JSON.stringify(title)}`)
}

async function openAdvancedSettings() {
  const advancedPanel = page.locator('#settings-toolbar-advanced')
  if (!await advancedPanel.isVisible().catch(() => false)) {
    await page.getByRole('button', { name: /Run setup|Advanced/ }).click()
  }
  await assertVisible(advancedPanel, 'advanced settings')
}

async function layoutMetrics() {
  return page.evaluate(() => {
    const empty = document.querySelector('.empty-state')
    const links = Array.from(document.querySelectorAll('.empty-state-link')).map(element => ({
      text: element.textContent?.replace(/\s+/g, ' ').trim(),
      overflow: element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight,
      width: Math.round(element.getBoundingClientRect().width),
      height: Math.round(element.getBoundingClientRect().height),
    }))
    const run = document.querySelector('.run-split > button')
    return {
      target: document.querySelector('.empty-state-target')?.textContent?.trim(),
      linkCount: links.length,
      linkOverflow: links.some(link => link.overflow),
      runOverflow: run ? run.scrollWidth > run.clientWidth : true,
      emptyScrollDelta: empty ? empty.scrollHeight - empty.clientHeight : null,
      links,
    }
  })
}

async function closeModal() {
  const analyzeLink = page.getByRole('navigation', { name: 'Product' }).getByRole('link', { name: 'Analyze', exact: true })
  await assertVisible(analyzeLink, 'Analyze navigation link')
  await analyzeLink.click()
  assert(new URL(page.url()).searchParams.get('view') === null, 'Analyze navigation did not clear the workspace URL')
}

async function verifyProductDeepLinks(url) {
  const scriptRequests = []
  const requestListener = request => {
    if (request.resourceType() === 'script') scriptRequests.push(request.url())
  }
  page.on('request', requestListener)

  const startedAt = Date.now()
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(`${url}?view=workloads`, { waitUntil: 'domcontentloaded' })
  await assertVisible(page.getByText('Verified workloads', { exact: true }), 'direct workload workspace')
  const visibleMs = Date.now() - startedAt
  assert(visibleMs < 5000, `workload workspace took ${visibleMs}ms to become visible`)
  assert(await page.locator('.editor-area').count() === 0, 'direct workload navigation should not mount the code editor')
  assert(
    !scriptRequests.some(requestUrl => /EditorPanel|editor\.api|monaco-vim/.test(requestUrl)),
    `direct workload navigation loaded editor code: ${JSON.stringify(scriptRequests)}`,
  )

  await page.getByRole('navigation', { name: 'Product' }).getByRole('link', { name: 'CPU profiles', exact: true }).click()
  await assertVisible(page.getByRole('heading', { name: 'CPU profiles', exact: true }), 'profile workspace navigation')
  assert(new URL(page.url()).searchParams.get('view') === 'profiles', 'profile workspace URL mismatch')

  await page.goBack({ waitUntil: 'domcontentloaded' })
  await assertVisible(page.getByText('Verified workloads', { exact: true }), 'browser back workload workspace')
  assert(new URL(page.url()).searchParams.get('view') === 'workloads', 'browser back did not restore workload workspace')

  await page.goForward({ waitUntil: 'domcontentloaded' })
  await assertVisible(page.getByRole('heading', { name: 'CPU profiles', exact: true }), 'browser forward profile workspace')
  assert(new URL(page.url()).searchParams.get('view') === 'profiles', 'browser forward did not restore profile workspace')

  page.off('request', requestListener)
}

async function verifyLaunchSurface(url) {
  await page.route('**/profiles', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        profiles: [
          {
            id: 'educational',
            aliases: ['teaching-l1'],
            displayName: 'Educational',
            vendor: 'Generic',
            architecture: 'teaching',
            class: 'teaching',
            modelConfidence: 'educational',
            validation: {
              source: 'Local perf smoke',
              confidence: 'educational',
              caveats: ['L1 validated on local perf counters'],
            },
            modelContract: {
              version: 1,
              statusTerms: {},
              fields: {
                cacheHierarchy: {
                  subsystem: 'cache',
                  status: 'calibrated',
                  drivesSimulation: true,
                  resultSurface: ['levels'],
                  description: 'Cache sizes and associativity',
                },
                prefetch: {
                  subsystem: 'prefetch',
                  status: 'estimated',
                  drivesSimulation: true,
                  resultSurface: ['prefetch'],
                  description: 'Prefetch policy',
                },
                topology: {
                  subsystem: 'topology',
                  status: 'metadata-only',
                  drivesSimulation: false,
                  resultSurface: ['profile'],
                  description: 'Topology metadata',
                },
              },
            },
          },
        ],
      }),
    })
  })

  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  const environmentStatus = page.locator('.status-bar-right .environment-status.healthy')
  await assertVisible(environmentStatus, 'environment health status')
  assert(await environmentStatus.getByText('Healthy', { exact: true }).count() === 0, 'healthy status should not add a label')
  assert((await environmentStatus.getAttribute('title')).includes('Execution: Unsandboxed (local)'), 'sandbox mode should be in the status tooltip')
  assert((await environmentStatus.getAttribute('aria-label')) === 'Environment Healthy', 'health should stay in the accessible name')
  const environmentLayout = await environmentStatus.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return {
      overflow: element.scrollWidth > element.clientWidth || rect.right > window.innerWidth,
      width: Math.round(rect.width),
    }
  })
  assert(!environmentLayout.overflow, `environment status overflows: ${JSON.stringify(environmentLayout)}`)
  await assertVisible(page.getByRole('heading', { name: 'Processor model' }), 'launch heading')
  await assertVisible(page.getByRole('button', { name: 'Share', exact: true }), 'launch share action')
  assert(await page.getByRole('button', { name: 'Run analysis', exact: true }).count() === 1, 'one primary run action')
  const stack = page.locator('.cache-stack')
  await stack.getByRole('button', { name: /L2 cache/ }).click()
  await assertVisible(stack.getByText('16 sets', { exact: true }), 'L2 set count')
  await assertVisible(stack.getByText('4-way', { exact: true }), 'L2 associativity')

  const editor = page.locator('.monaco-editor .view-lines').first()
  const shortcut = process.platform === 'darwin' ? 'Meta+k' : 'Control+k'
  await editor.click()
  await page.keyboard.press(shortcut)
  await page.locator('.command-input').fill('Enable Vim mode')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.vim-status-bar')?.childElementCount > 0)
  await editor.click()
  await page.keyboard.press('i')
  await assertVisible(page.locator('.vim-status-bar').getByText(/INSERT/).first(), 'Vim insert mode')
  await page.keyboard.press('Escape')
  await page.keyboard.press(shortcut)
  await page.locator('.command-input').fill('Disable Vim mode')
  await page.keyboard.press('Enter')
  await page.locator('.vim-status-bar').waitFor({ state: 'detached' })

  const desktopLayout = await layoutMetrics()
  assert(desktopLayout.linkCount === 3, `expected 3 launch links, saw ${desktopLayout.linkCount}`)
  assert(desktopLayout.target?.includes('Educational'), `unexpected target summary: ${desktopLayout.target}`)
  assert(desktopLayout.target?.includes('1M events'), `target summary should use compact limit: ${desktopLayout.target}`)
  assert(!desktopLayout.linkOverflow, `desktop launch links overflow: ${JSON.stringify(desktopLayout.links)}`)
  assert(!desktopLayout.runOverflow, 'desktop launch run action overflows')
  assert((desktopLayout.emptyScrollDelta ?? 0) <= maxLayoutScrollDelta, `desktop launch surface scrolls by ${desktopLayout.emptyScrollDelta}px`)

  await page.getByRole('button', { name: /Run setup|Advanced/ }).click()
  await assertVisible(page.locator('.results-panel #settings-toolbar-advanced'), 'settings stay inside the analysis pane')
  const bounds = await page.locator('.settings-toolbar').boundingBox()
  const sourceBounds = await editor.boundingBox()
  assert(bounds.x >= sourceBounds.x + sourceBounds.width - 1, 'settings must not cover source')
  assert(await page.getByText('Defines:', { exact: true }).count() === 0, 'advanced settings should not expose compiler defines')
  await page.getByRole('button', { name: /Run setup/ }).click()

  await page.getByRole('link', { name: 'CPU profiles', exact: true }).click()
  const hardwareModal = page.locator('.hardware-explorer-modal')
  await assertVisible(hardwareModal.getByRole('heading', { name: 'CPU profiles', exact: true }), 'profile workspace')
  await assertVisible(hardwareModal.getByText('Trust snapshot', { exact: true }), 'hardware trust snapshot')
  await assertVisible(hardwareModal.getByText('2/3', { exact: true }), 'hardware driven field count')
  await assertVisible(hardwareModal.getByText('Local perf smoke', { exact: true }), 'hardware validation source')
  await assertVisible(hardwareModal.getByText('teaching-l1', { exact: true }), 'hardware aliases')
  await assertVisible(hardwareModal.getByText('L1 validated on local perf counters', { exact: true }), 'hardware validation caveat')
  await closeModal()

  await page.getByRole('button', { name: /^Split editor/ }).click()
  await assertVisible(page.getByRole('button', { name: /^Run both/ }), 'split workspace')
  await closeModal()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  assert(!(await page.locator('.environment-status').isVisible()), 'environment status should collapse on mobile')
  await page.getByRole('button', { name: 'Results' }).click()
  await assertVisible(page.getByRole('heading', { name: 'Processor model' }), 'mobile launch heading')

  const mobileLayout = await layoutMetrics()
  assert(mobileLayout.linkCount === 3, `expected 3 mobile launch links, saw ${mobileLayout.linkCount}`)
  assert(!mobileLayout.linkOverflow, `mobile launch links overflow: ${JSON.stringify(mobileLayout.links)}`)
  assert(!mobileLayout.runOverflow, 'mobile launch run action overflows')
  assert((mobileLayout.emptyScrollDelta ?? 0) <= maxLayoutScrollDelta, `mobile launch surface scrolls by ${mobileLayout.emptyScrollDelta}px`)

  await page.setViewportSize({ width: 320, height: 700 })
  const setup = page.locator('.run-setup-token').first()
  assert(await setup.evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth), 'mobile setup should fit the default CPU name')
  await page.unroute('**/profiles')
}

async function verifyLatency(url) {
  await page.goto(`${url}?view=latency`, { waitUntil: 'domcontentloaded' })
  await assertVisible(page.getByRole('heading', { name: 'Latency comparison' }), 'latency deep link')
  const sent = []
  const record = request => { if (request.method() === 'POST') sent.push(request.url()) }
  page.on('request', record)
  try {
    await page.getByRole('button', { name: 'Try example' }).click()
    await assertVisible(page.getByText(/Synthetic example/), 'demo label')
    await page.getByLabel('Budget (ns)').fill('500')
    await openHeaderTool('Hardware')
    await page.locator('.header-more > summary').click()
    await page.getByRole('link', { name: 'Latency', exact: true }).click()
    assert(await page.getByLabel('Budget (ns)').inputValue() === '500', 'latency budget should persist across views')
    await assertVisible(page.getByText(/limit exceeded in 1 of 4 runs/), 'single repeat regression')
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      assert(await page.locator('.latency').evaluateAll(els => els.every(el => el.scrollWidth <= el.clientWidth + 1)),
        `latency overflow at ${width}px`)
    }
    const file = page.getByLabel('Open latency CSV')
    const csv = 'run,event_id,baseline_ns,candidate_ns\n1,1,205,123\n'
    const load = text => file.setInputFiles({ name: 'events.csv', mimeType: 'text/csv', buffer: Buffer.from(text) })
    await load(csv)
    await assertVisible(page.getByText(/No capture metadata/), 'unverified capture')
    await page.getByLabel('Budget (ns)').fill('1000')
    await assertVisible(page.getByText(/Add capture metadata/), 'unavailable budget')
    await load(csv + '1,1,9,3')
    await assertVisible(page.getByRole('alert').filter({ hasText: /duplicate/ }), 'duplicate event rejection')
    assert(await page.locator('.latency table').count() === 0, 'invalid capture left stale results')
    assert(sent.length === 0, 'capture must never be posted')
  } finally {
    page.off('request', record)
  }
}

async function verifyShareFailurePrivacy(url) {
  let requests = 0
  await page.route('**/shorten', async route => {
    requests++
    if (requests > 1) return route.fulfill({ json: { id: 'a'.repeat(32), expiresAt: Date.now() + 60000 } })
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Share service unavailable' }),
    })
  })

  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await delay(700)
  assert(new URL(page.url()).hash === '', 'source state should not be written to the URL fragment')
  await page.evaluate(() => { window.__copiedText = '' })
  page.once('dialog', dialog => dialog.dismiss())
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  assert(requests === 0, 'cancelled share must not transmit files')
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  await assertVisible(
    page.getByText('Share service unavailable. Source was not placed in the URL.', { exact: true }),
    'share privacy failure notice',
  )
  assert(await page.evaluate(() => window.__copiedText) === '', 'failed share should not copy source-bearing URL state')
  assert(new URL(page.url()).hash === '', 'failed share should not put source into the URL fragment')

  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  await assertVisible(page.getByText(/revocation is unavailable/), 'missing token')
  assert(await page.evaluate(() => window.__copiedText) === '', 'no unmanaged workspace link')

  await page.unroute('**/shorten')
}

async function verifyWorkloadCatalogControls(url) {
  const mockWorkloads = [
    {
      id: 'image-blur-stencil-intel',
      description: 'Row-major versus column-major image blur on Intel.',
      example: 'examples/image_blur.c',
      optLevel: '-O2',
      config: 'intel',
      limit: 200000,
      variants: [
        { id: 'row' },
        { id: 'column', defines: ['RUN_COLUMN_MAJOR=1'] },
      ],
      expectedRelationships: [
        { metric: 'l1d.hitRate', relationship: 'row > column' },
      ],
    },
    {
      id: 'prefetch-stream-intel',
      description: 'Sequential scan with stream prefetching enabled.',
      example: 'examples/prefetch_friendly.c',
      sources: { 'examples/prefetch_friendly.c': '// Prefetch-Friendly Access Pattern from the manifest' },
      optLevel: '-O2',
      config: 'intel14',
      limit: 100000,
      prefetch: 'stream',
      variants: [
        { id: 'prefetch-off', prefetch: 'none' },
        { id: 'prefetch-stream', prefetch: 'stream' },
      ],
      expectedRelationships: [
        { metric: 'estimatedCycles', relationship: 'prefetch-stream < prefetch-off' },
      ],
    },
    {
      id: 'hash-probe-zen4',
      description: 'Hash-table probe pattern on Zen 4.',
      example: 'examples/hash_probe.c',
      optLevel: '-O3',
      config: 'zen4',
      limit: 150000,
      variants: [
        { id: 'linear' },
        { id: 'quadratic' },
      ],
      expectedRelationships: [
        { metric: 'l1d.misses', relationship: 'linear < quadratic' },
      ],
    },
  ]
  const stressWorkload = {
    id: 'false-sharing-stress-intel',
    description: 'Threaded false-sharing stress workload.',
    example: 'examples/false_sharing.c',
    optLevel: '-O1',
    config: 'intel',
    limit: 20000,
    stress: true,
    tags: ['stress', 'threaded', 'coherence', 'false-sharing'],
    variants: [
      { id: 'packed', defines: ['ITERATIONS=512'] },
      { id: 'padded', defines: ['ITERATIONS=512', 'RUN_PADDED=1'] },
    ],
    expectedRelationships: [
      { metric: 'coherence.falseSharingEvents', relationship: 'packed > padded' },
    ],
  }
  const mockHistory = {
    available: true,
    source: 'dashboard',
    files: [
      {
        file: 'workload-history-100.json',
        generatedAt: '2026-06-30T10:00:00.000Z',
        ok: true,
        passed: 3,
        failed: 0,
        durationMs: 7900,
      },
      {
        file: 'workload-history-101.json',
        generatedAt: '2026-06-30T11:00:00.000Z',
        ok: true,
        passed: 3,
        failed: 0,
        durationMs: 8500,
      },
    ],
    latest: {
      file: 'workload-history-101.json',
      generatedAt: '2026-06-30T11:00:00.000Z',
      summary: {
        ok: true,
        workloads: 3,
        passed: 3,
        failed: 0,
        durationMs: 8500,
      },
    },
    failures: [],
    slowestWorkloads: [
      { id: 'image-blur-stencil-intel', ok: true, durationMs: 4200, checks: 1, variants: 2 },
      { id: 'hash-probe-zen4', ok: true, durationMs: 2600, checks: 1, variants: 2 },
    ],
    durationDeltas: [
      {
        id: 'image-blur-stencil-intel',
        durationMs: 4200,
        previousDurationMs: 3000,
        deltaMs: 1200,
        deltaPct: 0.4,
      },
      {
        id: 'hash-probe-zen4',
        durationMs: 2600,
        previousDurationMs: 3200,
        deltaMs: -600,
        deltaPct: -0.1875,
      },
    ],
  }
  const mockVerification = {
    ok: false,
    summary: {
      ok: false,
      workloads: 3,
      passed: 2,
      failed: 2,
      durationMs: 7300,
    },
    workloads: [
      {
        id: 'image-blur-stencil-intel',
        description: 'Row-major versus column-major image blur on Intel.',
        ok: true,
        durationMs: 4200,
        variants: {
          direct: { ok: true, durationMs: 1800 },
          tiled: { ok: true, durationMs: 2400 },
        },
        checks: [
          {
            metric: 'l2.hitRate',
            relationship: 'tiled > direct',
            leftVariant: 'tiled',
            rightVariant: 'direct',
            operator: '>',
            leftValue: 0.94,
            rightValue: 0.72,
            passed: true,
          },
        ],
      },
      {
        id: 'prefetch-stream-intel',
        description: 'Sequential scan with stream prefetching enabled.',
        ok: false,
        durationMs: 1900,
        variants: {
          'prefetch-off': { ok: true, durationMs: 700 },
          'prefetch-stream': {
            ok: false,
            durationMs: 1200,
            timeout: true,
            error: 'cache-explore timed out after 1200ms',
          },
        },
        checks: [
          {
            metric: 'estimatedCycles',
            relationship: 'prefetch-stream < prefetch-off',
            leftVariant: 'prefetch-stream',
            rightVariant: 'prefetch-off',
            operator: '<',
            leftValue: 0,
            rightValue: 0,
            passed: false,
            error: 'relationship values unavailable because a variant timed out',
          },
        ],
      },
      {
        id: 'hash-probe-zen4',
        description: 'Hash-table probe pattern on Zen 4.',
        ok: true,
        durationMs: 1200,
        variants: {
          linear: { ok: true, durationMs: 600 },
          quadratic: { ok: true, durationMs: 600 },
        },
        checks: [
          {
            metric: 'l1d.misses',
            relationship: 'linear < quadratic',
            leftVariant: 'linear',
            rightVariant: 'quadratic',
            operator: '<',
            leftValue: 100,
            rightValue: 200,
            passed: true,
          },
        ],
      },
    ],
  }

  const workloadRequests = []
  const verificationRequests = []
  let workloadExperimentRequest = null

  const fulfillWorkloads = route => {
    const requestUrl = new URL(route.request().url())
    const includeStress = requestUrl.searchParams.get('includeStress') === '1'
    workloadRequests.push(requestUrl.search)
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ workloads: includeStress ? [...mockWorkloads, stressWorkload] : mockWorkloads }),
    })
  }
  await page.route('**/api/workloads', fulfillWorkloads)
  await page.route('**/api/workloads?**', fulfillWorkloads)
  await page.route('**/api/workloads/history', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(mockHistory),
  }))
  const fulfillVerification = route => {
    const requestUrl = new URL(route.request().url())
    verificationRequests.push(requestUrl.search)
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(mockVerification),
    })
  }
  await page.route('**/api/workloads/verify', fulfillVerification)
  await page.route('**/api/workloads/verify?**', fulfillVerification)
  await page.route('**/experiment', async route => {
    workloadExperimentRequest = route.request().postDataJSON()
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(mockExperimentResult()),
    })
  })

  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await openHeaderTool('Workloads')
  await assertVisible(page.getByText('Verified workloads', { exact: true }), 'workload catalog modal')
  await assertVisible(page.getByText('Published history', { exact: true }), 'published workload history')
  await assertVisible(page.getByText('passing', { exact: true }), 'history passing status')
  await assertVisible(page.getByText('2 runs', { exact: true }), 'history run count')
  await assertVisible(page.getByText('Largest duration changes', { exact: true }), 'history duration delta label')
  await assertVisible(page.getByText('+1.2s', { exact: true }).first(), 'history regression delta')
  await assertVisible(page.getByText('-600ms', { exact: true }).first(), 'history improvement delta')
  await assertVisible(workloadName('image-blur-stencil-intel'), 'image blur workload row')
  await assertVisible(page.getByText('3 / 3', { exact: true }), 'workload result count')
  assert(await workloadName('false-sharing-stress-intel').count() === 0, 'stress workload should be excluded by default')

  const defaultVerifyRequestCount = verificationRequests.length + 1
  await page.getByRole('button', { name: 'Verify' }).click()
  await waitForRequestCount(verificationRequests, defaultVerifyRequestCount, 'default verification')
  assert(verificationRequests.at(-1) === '', `default verification should not include stress: ${verificationRequests.at(-1)}`)
  await assertVisible(page.getByText('2 passed / 2 failed', { exact: true }), 'verification summary chip')
  const timeoutRow = page.locator('.workload-row').filter({ hasText: 'prefetch-stream-intel' })
  await assertVisible(timeoutRow.getByText('Timed out', { exact: true }), 'timed out workload status')
  await assertVisible(timeoutRow.getByText('Timed out: prefetch-stream', { exact: true }), 'timed out workload diagnostic')
  await assertVisible(timeoutRow.getByText('timeout', { exact: true }), 'timed out variant chip')

  await page.getByLabel('Search workloads').fill('prefetch')
  await assertVisible(workloadName('prefetch-stream-intel'), 'searched workload row')
  assert(await page.getByText('1 / 3', { exact: true }).isVisible(), 'search should narrow workload count')
  assert(await workloadName('image-blur-stencil-intel').count() === 0, 'search should hide unmatched workloads')

  await page.getByLabel('Filter workloads by CPU profile').selectOption('zen4')
  await assertVisible(page.getByText('No matching workloads', { exact: true }), 'filtered empty state')

  await page.getByRole('button', { name: 'Clear filters' }).click()
  await assertVisible(page.getByText('3 / 3', { exact: true }), 'cleared workload result count')

  await page.getByLabel('Filter workloads by CPU profile').selectOption('zen4')
  await assertVisible(workloadName('hash-probe-zen4'), 'target-filtered workload row')
  assert(await page.getByText('1 / 3', { exact: true }).isVisible(), 'target filter should narrow workload count')

  await page.getByLabel('Sort workloads').selectOption('variants')
  await page.getByRole('button', { name: 'Clear' }).click()
  await assertVisible(page.getByText('3 / 3', { exact: true }), 'cleared filters before stress opt-in')

  await page.getByLabel('Include stress workloads').check()
  await assertVisible(page.getByText('4 / 4', { exact: true }), 'stress-inclusive workload count')
  await assertVisible(workloadName('false-sharing-stress-intel'), 'stress workload row')
  const stressRow = page.locator('.workload-row').filter({ hasText: 'false-sharing-stress-intel' })
  await assertVisible(stressRow.getByText('stress', { exact: true }), 'stress workload badge')
  assert(workloadRequests.at(-1) === '?includeStress=1', `stress catalog request missing opt-in: ${workloadRequests.at(-1)}`)

  const stressVerifyRequestCount = verificationRequests.length + 1
  await page.getByRole('button', { name: 'Verify' }).click()
  await waitForRequestCount(verificationRequests, stressVerifyRequestCount, 'stress verification')
  const stressVerifyParams = new URLSearchParams(verificationRequests.at(-1))
  assert(stressVerifyParams.get('includeStress') === '1', `stress verification request missing opt-in: ${verificationRequests.at(-1)}`)
  assert(stressVerifyParams.get('variantTimeoutMs') === '30000', `stress verification request missing timeout: ${verificationRequests.at(-1)}`)

  await page.getByLabel('Search workloads').fill('prefetch')
  const prefetchRow = page.locator('.workload-row').filter({ hasText: 'prefetch-stream-intel' })
  await assertVisible(prefetchRow, 'prefetch workload row before experiment load')
  await prefetchRow.getByRole('button', { name: 'Compare workload' }).click()

  const experimentModal = page.locator('.experiment-modal')
  await assertVisible(experimentModal.getByText('Workload comparison', { exact: true }), 'workload experiment modal')
  await assertVisible(experimentModal.getByText('Variant set prefetch-stream-intel', { exact: true }), 'workload variant source label')
  assert(!await experimentModal.getByLabel('Variant template').isVisible(), 'unrelated template should be collapsed')
  assert(await experimentModal.getByText('Applied', { exact: true }).count() === 0, 'workload cannot claim an applied template')
  assert((await experimentModal.locator('.build-list code').allTextContents()).join(',') === 'prefetch-off,prefetch-stream', 'show both fixed workload builds')
  await assertVisible(experimentModal.locator('.comparison-profiles summary').getByText('Intel 14th Gen', { exact: true }), 'workload hardware chip')

  await experimentModal.getByRole('button', { name: 'Compare builds', exact: true }).click()
  await assertVisible(experimentModal.getByText(/No overall ranking/), 'mismatched profile coverage must prevent ranking')
  assert(Array.isArray(workloadExperimentRequest?.variants), 'workload experiment should submit structured variants')
  assert(workloadExperimentRequest.variants[0]?.id === 'prefetch-off', `unexpected first workload variant: ${JSON.stringify(workloadExperimentRequest?.variants?.[0])}`)
  assert(workloadExperimentRequest.variants[0]?.prefetch === 'none', 'prefetch-off variant should disable prefetch')
  assert(workloadExperimentRequest.variants[1]?.id === 'prefetch-stream', `unexpected second workload variant: ${JSON.stringify(workloadExperimentRequest?.variants?.[1])}`)
  assert(workloadExperimentRequest.variants[1]?.prefetch === 'stream', 'prefetch-stream variant should enable stream prefetch')
  assert(workloadExperimentRequest.variants.every(variant => variant.code?.includes('Prefetch-Friendly Access Pattern')), 'structured variants should carry source code')
  assert(workloadExperimentRequest?.configs?.length === 1 && workloadExperimentRequest.configs[0] === 'intel14', `workload experiment configs mismatch: ${JSON.stringify(workloadExperimentRequest?.configs)}`)
  assert(workloadExperimentRequest?.limit === 100000, `workload experiment should use workload event limit, got ${workloadExperimentRequest?.limit}`)

  await closeModal()
  await page.unroute('**/experiment')
  await page.unroute('**/api/workloads/verify')
  await page.unroute('**/api/workloads/verify?**')
  await page.unroute('**/api/workloads/history')
  await page.unroute('**/api/workloads')
  await page.unroute('**/api/workloads?**')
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

function mockResultWithContract() {
  const modelContract = {
    version: 1,
    statusTerms: {},
    fields: {
      cacheHierarchy: mockContractField('cache hierarchy', 'modeled', true),
      cacheTiming: mockContractField('cache timing', 'estimated', true),
      simd: mockContractField('simd', 'metadata-only', false),
      numa: mockContractField('numa', 'unsupported', false),
    },
  }

  return {
    config: 'intel14',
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
    hotLines: [],
    profile: {
      id: 'intel14',
      displayName: 'Intel 14th Gen',
      vendor: 'Intel',
      architecture: 'x86_64',
      class: 'desktop',
      modelConfidence: 'calibrated',
      modelContract,
    },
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

function mockLegacyResultWithContract() {
  const result = mockResultWithContract()
  delete result.provenance
  return result
}

function mockComparisonResult({
  config,
  displayName,
  modelConfidence,
  validationConfidence,
  hitRate,
  cycles,
  bottleneck,
  line,
}) {
  const misses = Math.round((1 - hitRate) * 1000)
  const hits = 1000 - misses
  return {
    config,
    events: 100000,
    levels: {
      l1d: mockCacheLevel(hits, misses),
      l2: mockCacheLevel(900, 100),
      l3: mockCacheLevel(950, 50),
    },
    hotLines: [],
    profile: {
      id: config,
      displayName,
      vendor: displayName.split(' ')[0],
      architecture: 'x86_64',
      class: 'desktop',
      modelConfidence,
    },
    summary: {
      primaryBottleneck: bottleneck,
      estimatedCycles: cycles,
      confidence: 'medium',
      topSource: {
        file: 'examples/image_blur.c',
        line,
        subsystem: 'memory',
        cycles: Math.round(cycles * 0.4),
      },
    },
    provenance: {
      resultKind: 'hardware-comparison',
      executor: 'direct-dev',
      hardwareProfile: {
        id: config,
        displayName,
        modelConfidence,
        validationConfidence,
      },
      fidelity: {
        trace: 'full',
        sampleRate: 1,
        eventLimit: 1000000,
        fastMode: false,
        cacheSegments: false,
        prefetch: 'none',
      },
      source: {
        path: 'main.c',
        language: 'c',
        config,
        optLevel: '-O0',
      },
      toolchain: {
        compiler: {
          command: 'clang',
          version: 'clang 21.0.0',
          optLevel: '-O0',
        },
        simulator: {
          path: 'cache-sim',
          sha256: 'abc123def4567890',
        },
      },
      caveats: [],
    },
  }
}

function mockComparisonResponse() {
  return {
    configs: {
      educational: mockComparisonResult({
        config: 'educational',
        displayName: 'Educational',
        modelConfidence: 'educational',
        validationConfidence: 'modeled',
        hitRate: 0.84,
        cycles: 160000,
        bottleneck: 'memory',
        line: 21,
      }),
      intel: mockComparisonResult({
        config: 'intel',
        displayName: 'Intel 14th Gen',
        modelConfidence: 'empirical',
        validationConfidence: 'empirical',
        hitRate: 0.95,
        cycles: 120000,
        bottleneck: 'balanced',
        line: 42,
      }),
      amd: mockComparisonResult({
        config: 'amd',
        displayName: 'AMD Zen 4',
        modelConfidence: 'simulated',
        validationConfidence: 'modeled',
        hitRate: 0.89,
        cycles: 135000,
        bottleneck: 'branch',
        line: 48,
      }),
      apple: mockComparisonResult({
        config: 'apple',
        displayName: 'Apple M3',
        modelConfidence: 'estimated',
        validationConfidence: 'modeled',
        hitRate: 0.92,
        cycles: 125000,
        bottleneck: 'frontend',
        line: 57,
      }),
    },
  }
}

async function verifyResultTrustPanel(url) {
  let discoverCompiler
  const discovery = new Promise(resolve => { discoverCompiler = resolve })
  await page.route('**/api/compilers', async route => {
    await discovery
    await route.fulfill({ json: { default: 'clang-21', compilers: [{ id: 'clang-21' }] } })
  })
  let submittedSource
  await page.route('**/compile', async route => {
    submittedSource = route.request().postDataJSON().files?.find(file => file.name === 'second.c')?.code
    const failed = submittedSource === 'missing'
    await route.fulfill({
      status: failed ? 400 : 200,
      contentType: 'application/json',
      body: JSON.stringify(failed ? {
        type: 'compile_error', errors: [{ file: 'second.c', line: 1, column: 1, severity: 'error', message: 'Unknown identifier' }],
      } : mockResultWithContract()),
    })
  })

  await page.setViewportSize({ width: 1280, height: 720 })
  // Run the full set/compare/clear flow with storage denied in this document.
  await page.addInitScript(() => {
    if (location.search === '?storage=blocked') {
      Object.defineProperty(window, 'localStorage', {
        get() { throw new DOMException('Storage blocked', 'SecurityError') },
      })
    }
  })
  await page.goto(new URL('?storage=blocked', url).href, { waitUntil: 'domcontentloaded' })
  const lines = page.locator('.editor-container .view-lines').first()
  await lines.click()
  const handle = page.getByRole('separator', { name: 'Analysis pane width' })
  const pane = page.locator('.results-panel')
  const width = (await pane.boundingBox()).width
  await handle.press('ArrowLeft')
  assert((await pane.boundingBox()).width > width, 'keyboard resize should widen analysis')
  await handle.press('Enter')
  assert((await pane.boundingBox()).width === width, 'Enter restores automatic sizing')
  await lines.click()
  const before = await lines.boundingBox()
  const initialText = await lines.textContent()
  await page.keyboard.press('ControlOrMeta+Enter')


  const panel = page.locator('.result-provenance-panel')
  await assertVisible(panel.getByText('Run details', { exact: true }), 'evidence and fidelity panel')
  discoverCompiler()
  await assertVisible(page.locator('.status-bar').getByText('clang-21', { exact: true }), 'late compiler discovery')
  await assertVisible(panel, 'discovery preserves the default run')
  await page.unroute('**/api/compilers')
  const after = await lines.boundingBox()
  assert(before.x === after.x && before.y === after.y, 'line metrics must not shift the source')
  assert(await lines.textContent() === initialText, 'run shortcut must not insert a line')
  assert(!await panel.locator('.panel-content').isVisible(), 'run details should start collapsed')
  await panel.locator('summary').click()
  await assertVisible(panel.getByText('Modeled', { exact: true }), 'modeled contract bucket')
  await assertVisible(panel.getByText('1 drive simulation', { exact: true }), 'modeled contract count')
  await assertVisible(panel.getByText('Estimated', { exact: true }), 'estimated contract bucket')
  await assertVisible(panel.getByText('1 drive cycle estimates', { exact: true }), 'estimated contract count')
  await assertVisible(panel.getByText('Metadata', { exact: true }), 'metadata contract bucket')
  await assertVisible(panel.getByText('1 display only', { exact: true }), 'metadata contract count')
  await assertVisible(panel.getByText('Unsupported', { exact: true }), 'unsupported contract bucket')
  await assertVisible(panel.getByText('1 not modeled', { exact: true }), 'unsupported contract count')
  await assertVisible(panel.getByText('Reproduce locally', { exact: true }), 'local repro command')

  // Baseline actions live behind the caret beside Run analysis.
  const runMenu = page.locator('.run-menu')
  await runMenu.locator('summary').click()
  await runMenu.getByRole('menuitem', { name: 'Set this result as baseline' }).click()
  assert(await runMenu.locator('.run-menu-dot').count() === 1, 'baseline indicator should show once a baseline is set')
  await runMenu.locator('summary').click()
  await runMenu.getByRole('menuitem', { name: 'Compare to baseline' }).click()
  const chip = page.getByRole('button', { name: /Comparing to baseline/ })
  await assertVisible(chip, 'comparing-to-baseline chip')
  await page.locator('.export-menu summary').click()
  await page.getByRole('menuitem', { name: /Compare & share/ }).click()
  const comparison = page.getByRole('dialog', { name: 'Run comparison' })
  assert(!await comparison.getByRole('columnheader', { name: 'Baseline' }).count(), 'exclude persisted baseline by default')
  await comparison.getByRole('checkbox', { name: 'Baseline' }).check()
  await assertVisible(comparison.getByRole('columnheader', { name: 'Baseline' }), 'diff baseline in comparison')
  await assertVisible(comparison.getByRole('columnheader', { name: 'Current' }), 'current run in comparison')
  await comparison.getByText('Done').click()
  const modified = page.locator('.monaco-diff-editor .modified .monaco-editor').first()
  await modified.click({ timeout: 5000 })
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.insertText('//KEEP_EDIT')
  await chip.click()
  await page.locator('.editor-container .monaco-editor').first().click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.locator('.view-lines').getByText('KEEP_EDIT', { exact: false }).first().waitFor({ timeout: 5000 })
  assert(await chip.count() === 0, 'chip should clear when comparison stops')
  await runMenu.locator('summary').click()
  await runMenu.getByRole('menuitem', { name: 'Clear baseline' }).click()
  assert(await runMenu.locator('.run-menu-dot').count() === 0, 'baseline indicator should clear')

  // Examples open from the tab bar and close again.
  assert(await page.locator('#examples-sidebar').count() === 0, 'examples should start closed')
  await page.getByRole('button', { name: 'Examples', exact: true }).click()
  await assertVisible(page.locator('#examples-sidebar'), 'examples sidebar')
  await page.getByRole('button', { name: 'Close examples' }).click()
  assert(await page.locator('#examples-sidebar').count() === 0, 'examples should close')
  const first = page.locator('.tab-select').first()
  await page.getByRole('button', { name: 'Add new file' }).click()
  await page.locator('.tab-new-input').fill('second.c')
  await page.locator('.tab-new-input').press('Enter')
  const source = page.locator('.editor-container .monaco-editor')
  await source.click()
  await page.keyboard.insertText('second')
  await source.getByText('second', { exact: false }).first().waitFor()
  await first.press('Enter')
  assert(await first.getAttribute('aria-pressed') === 'true', 'keyboard file selection')
  await page.keyboard.press('Tab')
  assert(await page.locator('.tab-close:focus').evaluate(el => Number(getComputedStyle(el).opacity) > 0),
    'focused file close button should be visible')
  await page.getByRole('button', { name: 'Select file second.c' }).press('Space')
  assert(await page.locator('.tab-select[aria-pressed=true]').innerText().then(text => text.includes('second.c')),
    'Space switches active file')
  await source.click()
  await page.keyboard.press('ControlOrMeta+z')
  await page.waitForFunction(() => !document.querySelector('.editor-container .view-lines')?.textContent.trim(), null, { timeout: 4000 })
  await page.keyboard.press('ControlOrMeta+z')
  assert(!(await source.locator('.view-lines').innerText()).trim(), 'undo must never restore another tab')

  await source.click()
  await page.keyboard.insertText('missing')
  await first.click()
  await page.locator('.run-split > button').click()
  const errorLink = page.getByRole('button', { name: 'second.c:1:1' })
  await assertVisible(errorLink, 'compiler diagnostic identifies its file')
  assert(!await page.locator('.squiggly-error').count(), 'diagnostics must not leak into other tabs')
  await errorLink.click()
  await assertVisible(page.locator('.squiggly-error').first(), 'jump to failing tab')
  await source.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('int fixed;')
  await page.keyboard.press('ControlOrMeta+Enter')
  await assertVisible(panel, 'immediate rerun uses latest source')
  assert(submittedSource === 'int fixed;', 'run must include the final edit')
  assert(!await page.locator('.squiggly-error').count(), 'successful run clears diagnostics')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  const examples = page.getByRole('button', { name: 'Examples', exact: true })
  await examples.click()
  await assertVisible(page.locator('.example-item').first(), 'phone example picker')
  await page.keyboard.press('Escape')
  assert(await examples.evaluate(el => el === document.activeElement), 'dismiss picker returns focus')
  await page.locator('.run-setup-button').click()
  const selector = page.getByRole('combobox', { name: 'CPU profile' })
  await selector.press('Enter')
  await selector.press('ArrowDown')
  assert(await selector.evaluate(el => {
    const active = document.getElementById(el.getAttribute('aria-activedescendant'))
    return active?.classList.contains('highlighted') && active.closest('[role=listbox]').id === el.getAttribute('aria-controls')
  }), 'CPU profile keyboard selection should be exposed')
  await selector.press('End')
  assert(await selector.evaluate(el => {
    const last = document.getElementById(el.getAttribute('aria-activedescendant'))
    const { x, y, width, height } = last.getBoundingClientRect()
    return last.contains(document.elementFromPoint(x + width / 2, y + height / 2))
  }), 'last profile should be reachable outside the scrollable setup panel')
  await selector.press('Escape')
  assert(await selector.isVisible(), 'first Escape closes only the list')
  await selector.press('Escape')
  assert(await page.locator('.run-setup-button:focus').count(), 'second Escape focuses the setup trigger')
  await openAdvancedSettings()
  await selector.press('Enter')
  await selector.press('Tab')
  assert(await selector.getAttribute('aria-expanded') === 'false', 'Tab should dismiss CPU profile list')
  const labels = page.locator('.run-setup-panel .toolbar-group label')
  assert(await labels.count() > 0, 'mobile setup should include field labels')
  for (const label of await labels.all()) await assertVisible(label, 'mobile control label')
  await page.locator('.run-split button').first().click()
  await assertVisible(panel, 'mobile results after running with setup open')
  assert(!await page.locator('.run-setup-panel').isVisible(), 'run setup should collapse on completion')
  await page.setViewportSize({ width: 320, height: 410 })
  await openAdvancedSettings()
  await selector.click()
  await page.getByRole('option', { name: /^Custom/ }).click()
  assert(await page.locator('.run-setup-panel').evaluate(el => el.scrollWidth <= el.clientWidth),
    'short mobile setup should scroll vertically without clipping fields')
  assert(await page.locator('.run-setup-panel .styled-select-value').evaluateAll(values =>
    values.length >= 6 && values.every(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth)), 'mobile settings must show values alongside dropdown arrows')
  const ways = page.getByLabel('L1 data associativity')
  await ways.selectOption('12')
  assert(await page.locator('.run-split > button').isDisabled(), 'fractional cache geometry must block a run')
  await page.getByLabel('L1 data size').selectOption('49152')
  assert(await page.locator('.run-split > button').isEnabled(), 'valid 48 KiB geometry should allow a run')

  await page.unroute('**/compile')
}

async function verifyLegacyResultTrustPanel(url) {
  await page.route('**/compile', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(mockLegacyResultWithContract()),
    })
  })

  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Run analysis', exact: true }).click()

  const panel = page.locator('.result-provenance-panel')
  await assertVisible(panel.getByText('Run details', { exact: true }), 'legacy evidence and fidelity panel')
  await panel.locator('summary').click()
  await assertVisible(panel.getByText('Legacy', { exact: true }), 'legacy fidelity chip')
  await assertVisible(panel.getByText('Provenance metadata unavailable for this result.', { exact: true }), 'legacy provenance caveat')
  await assertVisible(panel.getByText('Modeled', { exact: true }), 'legacy modeled contract bucket')
  assert(await panel.getByText('Reproduce locally', { exact: true }).count() === 0, 'legacy result should not show repro command')

  await page.unroute('**/compile')
}

async function verifyHardwareComparison(url) {
  let compareRequest = null
  await page.route('**/compare', async route => {
    compareRequest = route.request().postDataJSON()
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(mockComparisonResponse()),
    })
  })

  await page.evaluate(() => {
    localStorage.removeItem('cache-explorer-hardware-run-set')
  })
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  // Resolve an old request even after cancellation to exercise the race.
  await page.evaluate(() => {
    const fetch = window.fetch.bind(window)
    let first = true
    window.fetch = (input, options) => {
      if (first && String(input).endsWith('/compare')) {
        first = false
        return new Promise(resolve => {
          window.__staleComparison = () => {
            window.__previousAborted = options.signal.aborted
            resolve(Response.json({ message: 'Old comparison' }, { status: 422 }))
          }
        })
      }
      return fetch(input, options)
    }
  })
  await openHeaderTool('Hardware')

  const modal = page.locator('.batch-modal').filter({ hasText: 'Compare across CPUs' })
  await assertVisible(modal.getByText('Compare across CPUs', { exact: true }), 'hardware comparison modal')
  await assertVisible(modal.getByRole('button', { name: 'Edit in Analyze' }), 'edit comparison input')
  assert(/main\.c.*-O.*events.*sampling/.test(await modal.locator('.comparison-source').innerText()), 'comparison settings')
  await modal.getByText('Edit CPUs', { exact: true }).click()
  await modal.getByRole('button', { name: 'Run comparison', exact: true }).click()
  await page.waitForFunction(() => window.__staleComparison !== undefined)
  assert(await modal.locator('.comparison-profiles[open]').count() === 0, 'CPU picker should close during comparison')
  await assertVisible(modal.getByRole('status'), 'comparison progress')
  await page.getByRole('link', { name: 'Analyze', exact: true }).click()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  await page.getByRole('option', { name: /Run this code across CPUs/ }).click()
  await assertVisible(modal.locator('tbody').getByText('Educational', { exact: true }), 'comparison educational row')
  await page.evaluate(() => window.__staleComparison())
  assert(await page.evaluate(() => window.__previousAborted), 'previous comparison was not cancelled')
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert(await modal.getByText('Old comparison').count() === 0, 'stale response replaced the newer comparison')
  await assertVisible(modal.locator('tbody').getByText('Intel 14th Gen', { exact: true }), 'comparison intel row')
  await assertVisible(modal.locator('tbody').getByText('AMD Zen 4', { exact: true }), 'comparison amd row')
  await assertVisible(modal.locator('tbody').getByText('Apple M3', { exact: true }), 'comparison apple row')
  await assertVisible(modal.getByText('Full / Empirical', { exact: true }), 'comparison empirical trust')
  await assertVisible(modal.getByText('Full / Simulated', { exact: true }), 'comparison simulated trust')
  await assertVisible(modal.getByText('120,000', { exact: true }), 'comparison cycles')
  await assertVisible(modal.getByText('95.0%', { exact: true }), 'comparison hit rate')
  await assertVisible(modal.getByText('image_blur.c:42', { exact: true }), 'comparison source location')
  await verifyExportMenu(modal)

  assert(compareRequest?.configs?.join(',') === 'educational,intel,amd,apple', `comparison configs mismatch: ${JSON.stringify(compareRequest?.configs)}`)
  assert(compareRequest?.limit === 1000000, `comparison request should preserve default event limit, got ${compareRequest?.limit}`)
  assert(compareRequest?.language === 'c', `comparison request should include language, got ${compareRequest?.language}`)

  await closeModal()
  await page.unroute('**/compare')
}

async function verifyHardwareComparisonEmptyState(url) {
  const failureMessage = 'Hardware comparison endpoint currently supports C and C++ inputs'
  await page.route('**/compare', async route => {
    await route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({ type: 'unsupported_language', message: failureMessage }),
    })
  })
  await page.route('**/compile', async route => {
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ type: 'server_error', message: 'Per-profile fallback failed' }),
    })
  })

  await page.evaluate(() => {
    localStorage.removeItem('cache-explorer-hardware-run-set')
  })
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await openHeaderTool('Hardware')

  const modal = page.locator('.batch-modal').filter({ hasText: 'Compare across CPUs' })
  await modal.getByRole('button', { name: 'Run comparison', exact: true }).click()
  await assertVisible(modal.getByText('No hardware results', { exact: true }), 'comparison empty-state title')
  await assertVisible(modal.getByText(failureMessage, { exact: true }), 'comparison empty-state message')
  assert(await modal.locator('input:checked').count() === 4, 'initial CPU selection')
  await modal.getByText('Edit CPUs', { exact: true }).click()
  const cpu = modal.getByLabel('Intel 14th Gen', { exact: true })
  await cpu.check()
  assert(await modal.locator('input:checked').count() === 5, 'updated comparison set')
  assert(await modal.getByText(failureMessage, { exact: true }).count() === 0, 'old comparison errors must follow the submitted profile set')
  await cpu.uncheck()
  assert(await modal.locator('.export-menu').count() === 0, 'no exports before comparison results')

  await closeModal()
  await page.unroute('**/compile')
  await page.unroute('**/compare')
}

async function replaceEditorText(text) {
  await page.locator('.monaco-editor textarea').first().waitFor({ state: 'attached', timeout: 10000 })
  await page.locator('.monaco-editor').first().click()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
  await page.keyboard.insertText(text)
}

async function verifyEditRunCompareShareReopen(url) {
  const editedCode = [
    '#include <stdio.h>',
    'int main(void) {',
    '  int EDIT_RUN_MARKER = 42;',
    '  return EDIT_RUN_MARKER;',
    '}',
    '',
  ].join('\n')
  let compilePayload = null
  let comparePayload = null
  let shortenedState = null

  await page.route('**/compile', async route => {
    compilePayload = route.request().postDataJSON()
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(mockResultWithContract()),
    })
  })
  await page.route('**/compare', async route => {
    comparePayload = route.request().postDataJSON()
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(mockComparisonResponse()),
    })
  })
  await page.route('**/shorten', async route => {
    shortenedState = route.request().postDataJSON().state
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'cccccccccccccccccccccccccccccccc', expiresAt: Date.now() + 60000, revokeToken: 'b'.repeat(64) }),
    })
  })
  await page.route('**/s/cccccccccccccccccccccccccccccccc', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ state: shortenedState }),
    })
  })

  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await replaceEditorText(editedCode)
  await page.getByRole('button', { name: 'Run analysis', exact: true }).click()

  await assertVisible(page.locator('.result-provenance-panel').getByText('Run details', { exact: true }), 'edited run evidence and fidelity')
  assert(compilePayload?.code?.includes('EDIT_RUN_MARKER'), `edited compile payload missing marker: ${compilePayload?.code}`)

  await replaceEditorText(editedCode + '\n// STALE_RESULT')
  await assertVisible(page.getByText('Code or settings changed'), 'stale result notice')
  assert(await page.locator('.result-provenance-panel').count() === 0, 'outdated results should be hidden')
  await page.getByRole('button', { name: 'Examples', exact: true }).click()
  let confirmed = false
  page.once('dialog', async dialog => {
    confirmed = dialog.type() === 'confirm'
    await dialog.dismiss()
  })
  await page.locator('.example-item').first().click()
  assert(confirmed, 'replacing edited files should require confirmation')
  await page.getByRole('button', { name: 'Close examples' }).click()

  await openHeaderTool('Hardware')
  const editedComparison = page.locator('.batch-modal').filter({ hasText: 'Compare across CPUs' })
  await assertVisible(editedComparison, 'edited comparison modal')
  await editedComparison.getByRole('button', { name: 'Run comparison', exact: true }).click()
  assert(comparePayload?.code?.includes('EDIT_RUN_MARKER'), `edited compare payload missing marker: ${comparePayload?.code}`)
  await closeModal()

  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  await assertVisible(page.getByText('Link copied!', { exact: true }), 'edited run share toast')
  await page.waitForFunction(() => window.__copiedText?.includes('?s=cccccccccccccccccccccccccccccccc'), null, { timeout: 5000 })
  assert(shortenedState?.files?.[0]?.code?.includes('EDIT_RUN_MARKER'), 'shortened edited state should include edited source')

  const copiedUrl = await page.evaluate(() => window.__copiedText)
  await page.goto(copiedUrl, { waitUntil: 'domcontentloaded' })
  await assertVisible(page.locator('.view-line').filter({ hasText: 'EDIT_RUN_MARKER' }).first(), 'reopened edited source marker')

  await page.unroute('**/s/cccccccccccccccccccccccccccccccc')
  await page.unroute('**/shorten')
  await page.unroute('**/compare')
  await page.unroute('**/compile')
}

async function verifySocketCloseFallback(url) {
  let compilePayload = null

  await page.addInitScript(() => {
    window.__cacheExplorerSocketPayloads = []
    window.__testSockets = []
    class DirtyCloseSocket {
      constructor() {
        window.__testSockets.push(this)
        setTimeout(() => this.onopen?.(), 0)
      }

      send(payload) {
        window.__cacheExplorerSocketPayloads.push(payload)
      }

      close() {
        this.readyState = 3
        this.onclose?.({ type: 'close', wasClean: true, code: 1000, reason: 'client closed' })
      }
    }

    window.WebSocket = DirtyCloseSocket
  })

  await page.route('**/compile', async route => {
    compilePayload = route.request().postDataJSON()
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(mockResultWithContract()),
    })
  })

  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Run analysis', exact: true }).click()

  await page.waitForFunction(() => window.__cacheExplorerSocketPayloads.length === 1)
  await page.getByRole('button', { name: 'Cancel analysis' }).click()
  await page.getByRole('button', { name: 'Run analysis', exact: true }).click()
  await page.waitForFunction(() => window.__cacheExplorerSocketPayloads.length === 2)
  await page.evaluate(() => {
    window.__testSockets[0].onerror()
    window.__testSockets[0].onclose({ wasClean: false })
  })
  await assertVisible(page.getByRole('button', { name: 'Cancel analysis' }), 'new run survives previous socket errors')
  assert(compilePayload === null, 'a cancelled socket must not trigger fallback')
  await page.evaluate(() => window.__testSockets[1].onclose({ wasClean: false }))

  await assertVisible(page.locator('.result-provenance-panel').getByText('Run details', { exact: true }), 'fallback evidence and fidelity panel')
  assert(compilePayload?.config === 'educational', `fallback compile config mismatch: ${JSON.stringify(compilePayload)}`)
  assert(compilePayload?.limit === 1000000, `fallback compile limit mismatch: ${JSON.stringify(compilePayload)}`)

  const socketPayloads = await page.evaluate(() => window.__cacheExplorerSocketPayloads || [])
  assert(socketPayloads.length === 2, `expected two socket payloads before fallback, saw ${socketPayloads.length}`)

  await page.unroute('**/compile')
}

async function verifyShareRoundTrip(url) {
  const sharedState = {
    code: '#include <stdio.h>\nint main(void) { return 0; }\n',
    config: 'intel14',
    optLevel: '-O3',
    language: 'c',
    files: [
      {
        name: 'shared.c',
        code: '#include <stdio.h>\nint main(void) { return 0; }\n',
        language: 'c',
        isMain: true,
      },
    ],
    activeFileName: 'shared.c',
    mainFileName: 'shared.c',
    defines: [{ name: 'N', value: '64' }],
    prefetchPolicy: 'stream',
    selectedCompiler: 'clang-21',
    sampleRate: 4,
    eventLimit: 100000,
    fastMode: true,
    cacheSegments: true,
    runHardwareConfigIds: ['intel14', 'amd'],
    experimentVariants: [
      { id: 'baseline', defines: [] },
      { id: 'tuned', defines: ['N=64'] },
    ],
  }
  const missingEnvironmentState = {
    ...sharedState,
    config: 'future-socket',
    selectedCompiler: 'clang-missing',
    runHardwareConfigIds: ['intel12', 'future-gpu', 'zen4', 'zen4'],
  }
  let shortenedState = null
  let restoredCompareRequest = null

  await page.route('**/api/compilers', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        default: 'clang-21',
        compilers: [
          { id: 'clang-21', name: 'Clang', version: '21.0.0', major: 21, path: '/usr/bin/clang', source: 'mock', default: true },
          { id: 'gcc-15', name: 'GCC', version: '15.0.0', major: 15, path: '/usr/bin/gcc', source: 'mock' },
        ],
      }),
    })
  })
  await page.route('**/shorten', async route => {
    shortenedState = route.request().postDataJSON().state
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'dddddddddddddddddddddddddddddddd', expiresAt: Date.now() + 60000, revokeToken: 'b'.repeat(64) }),
    })
  })
  await page.route('**/s/dddddddddddddddddddddddddddddddd', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ state: shortenedState || sharedState }),
    })
  })
  await page.route('**/s/smoke-seed', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ state: sharedState }),
    })
  })
  await page.route('**/s/smoke-missing-environment', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ state: missingEnvironmentState }),
    })
  })
  await page.route('**/compare', async route => {
    restoredCompareRequest = route.request().postDataJSON()
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(mockComparisonResponse()),
    })
  })

  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(`${url}?s=smoke-missing-environment`, { waitUntil: 'domcontentloaded' })
  await assertVisible(page.getByText('Educational', { exact: true }), 'fallback hardware value')
  await assertVisible(
    page.getByText('Shared CPU profile "future-socket" is not available here; using educational.', { exact: true }),
    'missing hardware notice',
  )
  await assertVisible(
    page.getByText('Shared compiler "clang-missing" is not available here; using clang-21.', { exact: true }),
    'missing compiler notice',
  )
  await assertVisible(
    page.getByText('Shared hardware run set skipped unavailable profiles "future-gpu".', { exact: true }),
    'missing run-set notice',
  )
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  await assertVisible(page.getByText('Link copied!', { exact: true }), 'empty-state share copied toast')
  await page.waitForFunction(() => window.__copiedText?.includes('?s=dddddddddddddddddddddddddddddddd'), null, { timeout: 5000 })
  assert(shortenedState?.config === 'educational', `empty-state share should use resolved hardware config, got ${shortenedState?.config}`)
  assert(shortenedState?.selectedCompiler === 'clang-21', `empty-state share should use resolved compiler, got ${shortenedState?.selectedCompiler}`)
  assert(shortenedState?.runHardwareConfigIds?.join(',') === 'intel,amd', `empty-state share run set mismatch: ${JSON.stringify(shortenedState?.runHardwareConfigIds)}`)

  await openHeaderTool('Hardware')
  const restoredComparison = page.locator('.batch-modal').filter({ hasText: 'Compare across CPUs' })
  await assertVisible(restoredComparison, 'restored hardware comparison modal')
  await restoredComparison.getByRole('button', { name: 'Run comparison', exact: true }).click()
  assert(restoredCompareRequest?.configs?.join(',') === 'intel,amd', `restored comparison configs mismatch: ${JSON.stringify(restoredCompareRequest?.configs)}`)
  await closeModal()

  await page.goto(`${url}?s=smoke-seed`, { waitUntil: 'domcontentloaded' })
  await assertVisible(page.getByText('Intel 14th Gen', { exact: true }), 'shared hardware value')
  await assertVisible(page.getByText('-O3', { exact: true }), 'shared optimization value')
  await assertRunSetupDetails(['Prefetch: Stream', 'Mode: Fast', 'Sample: 1:4', 'Limit: 100K'], 'shared')
  await openAdvancedSettings()
  assert(await page.getByLabel('Reuse repeated loop segments').isChecked(), 'loop cache toggle should round-trip active')

  await page.locator('.monaco-editor .view-lines').first().click()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  await assertVisible(page.locator('.command-input'), 'command palette input')
  await page.locator('.command-input').fill('share')
  page.once('dialog', dialog => dialog.accept())
  await page.keyboard.press('Enter')
  await assertVisible(page.getByText('Link copied!', { exact: true }), 'share copied toast')
  await page.waitForFunction(() => window.__copiedText?.includes('?s=dddddddddddddddddddddddddddddddd'), null, { timeout: 5000 })

  const copiedUrl = await page.evaluate(() => window.__copiedText)
  assert(copiedUrl?.includes('?s=dddddddddddddddddddddddddddddddd'), `unexpected copied share URL: ${copiedUrl}`)
  assert(shortenedState?.config === 'intel14', 'shortened state should include hardware config')
  assert(shortenedState?.eventLimit === 100000, 'shortened state should include event limit')
  assert(shortenedState?.cacheSegments === true, 'shortened state should include loop cache setting')

  await page.goto(copiedUrl, { waitUntil: 'domcontentloaded' })
  await assertVisible(page.getByText('Intel 14th Gen', { exact: true }), 'short-link hardware value')
  await assertVisible(page.getByText('-O3', { exact: true }), 'short-link optimization value')
  await assertRunSetupDetails(['Prefetch: Stream', 'Mode: Fast', 'Limit: 100K'], 'short-link')

  await page.unroute('**/shorten')
  await page.unroute('**/s/dddddddddddddddddddddddddddddddd')
  await page.unroute('**/s/smoke-seed')
  await page.unroute('**/s/smoke-missing-environment')
  await page.unroute('**/compare')
  await page.unroute('**/api/compilers')
}

function mockExperimentProvenance(profile) {
  return {
    resultKind: 'hardware-experiment',
    executor: 'direct-dev',
    hardwareProfile: {
      id: profile.id,
      displayName: profile.displayName,
      modelConfidence: profile.modelConfidence,
      validationConfidence: profile.validationConfidence,
    },
    fidelity: {
      trace: 'full',
      sampleRate: 1,
      eventLimit: 100000,
      fastMode: false,
      cacheSegments: false,
      prefetch: 'none',
    },
    source: {
      path: 'examples/image_blur.c',
      language: 'c',
      config: profile.id,
      optLevel: '-O2',
    },
    toolchain: {
      compiler: {
        command: 'clang',
        version: 'clang 21.0.0',
        optLevel: '-O2',
      },
      simulator: {
        path: 'cache-sim',
        sha256: 'abc123def4567890',
      },
    },
    caveats: [],
  }
}

function mockExperimentResult() {
  const intel = {
    id: 'intel',
    displayName: 'Intel 14th Gen',
    modelConfidence: 'empirical',
    validationConfidence: 'empirical',
  }
  const amd = {
    id: 'amd',
    displayName: 'AMD Zen 4',
    modelConfidence: 'simulated',
    validationConfidence: 'modeled',
  }

  return {
    source: 'examples/image_blur.c',
    baselineVariant: 'direct',
    summary: [
      {
        variant: 'direct',
        variantSpec: 'direct',
        config: 'intel',
        profile: intel,
        primaryBottleneck: 'L2 misses',
        estimatedCycles: 120000,
        cycleDelta: null,
        cycleDeltaPercent: null,
        topSource: { file: 'examples/image_blur.c', line: 42, subsystem: 'memory' },
        hitRates: { l1d: 0.82 },
        events: 100000,
      },
      {
        variant: 'tiled',
        variantSpec: 'tiled:RUN_TILED=1',
        config: 'intel',
        profile: intel,
        primaryBottleneck: 'Compute',
        estimatedCycles: 90000,
        cycleDelta: -30000,
        cycleDeltaPercent: -0.25,
        topSource: { file: 'examples/image_blur.c', line: 57, subsystem: 'compute' },
        hitRates: { l1d: 0.91 },
        events: 100000,
      },
      {
        variant: 'direct',
        variantSpec: 'direct',
        config: 'amd',
        profile: amd,
        primaryBottleneck: 'L1D misses',
        estimatedCycles: 110000,
        cycleDelta: null,
        cycleDeltaPercent: null,
        topSource: { file: 'examples/image_blur.c', line: 42, subsystem: 'memory' },
        hitRates: { l1d: 0.88 },
        events: 100000,
      },
      {
        variant: 'tiled',
        variantSpec: 'tiled:RUN_TILED=1',
        config: 'amd',
        profile: amd,
        primaryBottleneck: 'L3 misses',
        estimatedCycles: 115000,
        cycleDelta: 5000,
        cycleDeltaPercent: 0.045,
        topSource: { file: 'examples/image_blur.c', line: 61, subsystem: 'memory' },
        hitRates: { l1d: 0.86 },
        events: 100000,
      },
    ],
    variants: {
      direct: {
        source: 'direct',
        summary: [],
        configs: {
          intel: { config: 'intel', events: 100000, provenance: mockExperimentProvenance(intel) },
          amd: { config: 'amd', events: 100000, provenance: mockExperimentProvenance(amd) },
        },
      },
      tiled: {
        source: 'tiled:RUN_TILED=1',
        summary: [],
        configs: {
          intel: { config: 'intel', events: 100000, provenance: mockExperimentProvenance(intel) },
          amd: { config: 'amd', events: 100000, provenance: mockExperimentProvenance(amd) },
        },
      },
    },
  }
}

async function verifyExportMenu(modal) {
  const initial = page.viewportSize()
  await page.setViewportSize({ width: 390, height: 844 })
  await modal.locator('.export-menu > summary').click()
  for (const name of ['Download CSV', 'Download JSON']) {
    const item = modal.getByRole('menuitem', { name })
    await assertVisible(item, name)
    const box = await item.boundingBox()
    assert(box.x >= 0 && box.x + box.width <= 390, `${name} clipped on mobile`)
  }
  await page.keyboard.press('Escape')
  await page.setViewportSize(initial)
}

async function verifyRunControls(url) {
  const requests = []
  const run = () => page.keyboard.press('ControlOrMeta+Enter')
  await page.route('**/compile', async route => {
    requests.push(route.request().postDataJSON())
    const result = mockResultWithContract()
    result.provenance.fidelity.cacheSegments = requests.length === 1
    result.timing = { totalCycles: requests.length * 100, avgLatency: 2,
      breakdown: { l1HitCycles: 100, l2HitCycles: 0, l3HitCycles: 0, memoryCycles: 0, tlbMissCycles: 0 } }
    await route.fulfill({ json: result })
  })
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(url)
  await page.locator('.editor-container .view-lines').first().waitFor()
  await page.keyboard.press('ControlOrMeta+k')
  const input = page.getByRole('combobox', { name: 'Search commands' })
  await input.press('Tab')
  assert(await input.evaluate(el => el === document.activeElement), 'palette retains keyboard focus')
  await input.fill('>')
  await input.press('Shift+Tab')
  assert(await page.locator('.command-filter-badge:focus').count(), 'Tab reaches the filter button')
  await page.keyboard.press('Escape')
  await input.waitFor({ state: 'hidden' })
  await openAdvancedSettings()
  await page.getByRole('combobox', { name: 'Event limit' }).click()
  await page.getByRole('option', { name: 'Custom', exact: true }).click()
  await page.getByLabel('Custom event limit').fill('5000')
  await run()
  await assertVisible(page.getByText('Run details', { exact: true }), 'run via shortcut')
  assert(requests[0].limit === 5000, 'shortcut uses current custom event limit')
  await page.locator('.run-menu summary').click()
  await page.getByRole('menuitem', { name: /Set this result as baseline/ }).click()
  await run()
  const section = page.locator('.report-section').filter({ hasText: 'Cache and timing' })
  await section.locator('summary').click()
  await assertVisible(section.locator('.timing-value'), 'second run has timing')
  assert(!await section.locator('.timing-delta').count(), 'segment baseline cannot supply timing deltas')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(new URL('?embed=true', url).href)
  await page.getByRole('button', { name: 'Run analysis' }).click()
  await assertVisible(page.getByText('Run details', { exact: true }), 'embedded results')
  await page.getByRole('button', { name: 'Code', exact: true }).click()
  await run()
  await assertVisible(page.getByText('Run details', { exact: true }), 'embedded keyboard run')
  assert(requests.length === 4, 'both embedded runs reached the backend')
  await page.unroute('**/compile')
  await page.setViewportSize({ width: 1280, height: 720 })
}

async function verifyWorkloadFailures(url) {
  let catalog = 0, history = 0
  await page.route('**/api/workloads', route => ++catalog === 1
    ? route.fulfill({ status: 503, json: { message: 'Catalog offline' } })
    : route.fulfill({ json: { workloads: [] } }))
  await page.route('**/api/workloads/history', route => {
    history++
    return route.fulfill({ status: 503, json: { message: 'No history' } })
  })
  await page.goto(new URL('?view=workloads', url).href)
  await assertVisible(page.getByText('Catalog offline'), 'catalog failure')
  await assertVisible(page.getByText(/History unavailable: No history/), 'history failure')
  await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/workloads') && r.ok()),
    page.getByRole('button', { name: 'Refresh', exact: true }).click(),
  ])
  await page.getByText('Catalog offline').waitFor({ state: 'hidden' })
  await closeModal()
  await openHeaderTool('Workloads')
  await assertVisible(page.getByText(/History unavailable: No history/), 'history remains settled')
  assert(catalog === 2 && history === 1, `unexpected catalog/history attempts: ${catalog}/${history}`)
  await page.unroute('**/api/workloads')
  await page.unroute('**/api/workloads/history')
}

async function verifyInlineSplit(url) {
  const requests = []
  let limited = false
  await page.route('**/compile', async route => {
    const body = route.request().postDataJSON()
    requests.push(body)
    const result = mockResultWithContract()
    result.hotLines = [{ file: 'main.c', line: 3, hits: 4, misses: 6, missRate: 0.6 }]
    result.summary = mockComparisonResult({ config: body.config, displayName: body.config, bottleneck: 'memory',
      hitRate: 0.93, cycles: body.optLevel === '-O2' ? 90000 : 120000, line: 3 }).summary
    result.provenance.fidelity = { ...result.provenance.fidelity, trace: 'full', sampleRate: 1, cacheSegments: false }
    if (limited && body.config === 'amd') result.traceCompleteness = { endMarker: true, limitReached: true, eventsEmitted: 100000, eventsObserved: 200000 }
    await route.fulfill({ json: result })
  })
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await assertVisible(page.getByText('Hardware Explorer', { exact: true }).first(), 'Hardware Explorer product name')
  await assertVisible(page.getByText('Preview', { exact: true }).first(), 'Preview badge')
  for (const label of ['Analyze', 'CPU profiles']) {
    await assertVisible(page.getByRole('navigation', { name: 'Product' }).getByRole('link', { name: label, exact: true }), `${label} primary navigation`)
  }
  await assertVisible(page.getByRole('navigation', { name: 'Product' }).locator('.header-more > summary'), 'More navigation menu')
  await page.getByRole('button', { name: 'Split', exact: true }).click()
  // This test mocks /compile. Repeated failed real WebSocket connections
  // trigger Chromium's reconnect backoff before that HTTP mock is reached.
  // The socket close and retry path is tested separately on a fresh page.
  await page.evaluate(() => { window.WebSocket = class { constructor() { throw new Error('HTTP fixture') } } })
  const pair = page.locator('.workspace.split')
  const run = page.getByRole('button', { name: 'Run both' })
  const rows = pair.locator('.pair-results tbody')
  await assertVisible(run, 'direct A/B run')
  await assertVisible(pair.locator('.modified .view-lines'), 'editable B')
  assert(!new URL(page.url()).searchParams.has('view') && !requests.length, 'split stays in Analyze and never runs automatically')
  for (const field of ['CPU', 'Optimization']) {
    assert(await pair.getByLabel(field + ' A').inputValue() === await pair.getByLabel(field + ' B').inputValue(), 'copy ' + field)
  }
  await pair.getByLabel('Optimization B').selectOption('-O2')
  await run.click()
  await assertVisible(rows.getByText(/25\.0%/).first(), 'cycle delta')
  assert(requests[0].code && requests[0].code === requests[1].code, 'both sides should start with the open source')
  assert(requests.some(r => r.optLevel === '-O0') && requests.some(r => r.optLevel === '-O2'), 'optimization comparison')
  await pair.locator('.export-menu summary').click()
  await pair.getByRole('menuitem', { name: /Compare & share/ }).click()
  const report = page.getByRole('dialog', { name: 'Run comparison' })
  await assertVisible(report.getByText('Estimated cycles'), 'comparison report')
  const ref = report.getByRole('combobox', { name: 'Reference' })
  const checkDelta = async change => {
    const expected = '(' + change + ')'
    assert((await report.locator('tr').filter({ hasText: 'Estimated cycles' }).innerText()).includes(expected), 'display delta ' + change)
    await report.getByText('Copy Markdown').click()
    assert((await page.evaluate(() => window.__copiedText)).includes(expected), 'Markdown delta ' + change)
  }
  await checkDelta('-30000')
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await assertVisible(page.locator('.mobile-tab-switcher'), 'mobile A/B comparison')
    assert(await report.locator('.report-scroll').evaluate(el => el.scrollWidth <= el.clientWidth), 'both runs fit at ' + width)
  }
  await page.setViewportSize({ width: 1280, height: 720 })
  await ref.selectOption('B')
  await checkDelta('+30000')
  page.once('dialog', d => d.accept('First trial'))
  await report.getByText('Save B', { exact: true }).click()
  const choice = report.getByRole('checkbox', { name: 'First trial' })
  await assertVisible(choice, 'saved report')
  assert(!await choice.isChecked() && await ref.inputValue() === 'B', 'save preserves the reference and excludes saved runs')
  await report.getByText('Copy report link').click()
  assert(!decodeURIComponent(await page.evaluate(() => window.__copiedText)).includes('First trial'), 'no unrelated history in links')
  await choice.check()
  await checkDelta('+30000')
  await report.getByText(/Estimated cycles in save order/).click()
  assert(await report.locator('.report-trend meter').count() === 3, 'chart shows selected saved run and both active runs')
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await choice.isChecked() && await ref.inputValue() === 'B', 'resize preserves report state')
  assert(await report.evaluate(el => el.scrollWidth <= el.clientWidth), 'only the table scrolls sideways')
  await page.setViewportSize({ width: 1280, height: 720 })
  await ref.selectOption('First trial')
  const download = page.waitForEvent('download', { timeout: 5000 })
  await report.getByRole('button', { name: 'CSV', exact: true }).click()
  const numbered = report.getByLabel(/Replace run names/)
  assert(await numbered.isChecked(), "Shared summaries should hide saved names by default")
  for (const action of ['Copy report link', 'Copy Markdown']) {
    await report.getByText(action).click()
    const copied = await page.evaluate(() => window.__copiedText)
    const text = action === 'Copy Markdown' ? copied : decodeURIComponent(copied)
    assert(text.includes('Run 1') && !text.includes('First trial') && !text.includes('main.c'), 'numbered summaries')
    if (action === 'Copy Markdown') {
      assert(text.includes('| Run 1 | Run 2 | Run 3 |') && text.includes('120000 (+30000)'), 'numbered delta')
    } else {
      const runs = JSON.parse(text.split('#report=')[1])
      assert(runs.map(r => r.values[0]).join(',') === '90000,120000,90000', 'saved reference first')
    }
  }
  await numbered.uncheck()
  await checkPrint(false)
  const selected = await localReport()
  assert(selected.includes('First trial') && selected.includes('120000 (+30000)') && !selected.includes('main.c'), 'saved reference HTML')
  await report.getByLabel(/Include source changes/).check()
  assert((await localReport()).includes('main.c:3'), 'source authorization applies to HTML')
  await report.getByLabel(/Include source changes/).uncheck()
  const csv = readFileSync(await (await download).path(), 'utf8')
  assert(csv.startsWith('Metric,First trial,A,B\n') && csv.includes('(+30000)'), 'CSV follows the reference')
  await report.getByText('Done').click()
  await pair.locator('.export-menu summary').click()
  await pair.getByRole('menuitem', { name: /Compare & share/ }).click()
  assert(!await choice.isChecked(), 'persisted summary needs new consent')
  assert(await numbered.isChecked(), 'reopening restores private names')
  await numbered.uncheck()
  await choice.check()
  await ref.selectOption('First trial')
  await report.getByText('Copy report link').click()
  const link = await page.evaluate(() => window.__copiedText)
  assert(link.includes('#report=') && !decodeURIComponent(link).includes('main.c'), 'share summary without program text')
  const viewer = await browser.newPage()
  try {
    const code = 'a'.repeat(32)
    let uploaded
    await page.route('**/api/share', async route => {
      if (!uploaded) {
        uploaded = true
        return route.fulfill({ headers: { Date: new Date().toUTCString() }, json: { code, expiresAt: Date.now() - 60000, revokeToken: 'b'.repeat(64) } })
      }
      uploaded = route.request().postDataJSON().data
      await route.fulfill({ headers: { Date: new Date(Date.now() - 172800000).toUTCString() }, json: { code, expiresAt: Date.now() - 86400000, revokeToken: 'b'.repeat(64) } })
    })
    page.once('dialog', d => d.accept())
    await report.getByText('Upload expiring summary').click()
    await assertVisible(report.getByText(/revocation is unavailable/), 'expired report management credentials')
    assert(await page.evaluate(() => window.__copiedText) === link, 'no expired summary link')
    page.once('dialog', d => d.accept())
    await report.getByText('Upload expiring summary').click()
    await page.waitForFunction(() => window.__copiedText.includes('#report=stored-'))
    const stored = await page.evaluate(() => window.__copiedText)
    assert(stored.endsWith('#report=stored-' + code), 'link contains only the public id')
    assert(uploaded.summary[0].label === 'Run 1' && !/First trial|main\.c/.test(JSON.stringify(uploaded)), 'numbered server summary')
    await viewer.route('**/api/s/' + code, route => route.fulfill({ json: { data: uploaded } }))
    await viewer.goto(stored)
    await assertVisible(viewer.getByText('Run 1', { exact: true }), 'stored view-only summary')
    assert(!await viewer.locator('.monaco-editor').count(), 'stored summary never starts workspace')
    await page.unroute('**/api/share')
    await viewer.goto(link)
    await assertVisible(viewer.getByText('First trial', { exact: true }), 'read-only report link')
    assert(!await viewer.locator('.monaco-editor').count(), 'summary never loads an editor')
    const columns = JSON.parse(decodeURIComponent(link.split('#report=')[1]))
    columns[0] = null
    await viewer.goto(link.split('#')[0] + '#report=' + encodeURIComponent(JSON.stringify(columns)))
    await assertVisible(viewer.getByText('Invalid or expired report format.'), 'no baseline substitution')
    await viewer.goto(link.split('#')[0] + '#report=invalid')
    await assertVisible(viewer.getByText('Invalid or expired report format.'), 'same-tab link replacement')
  } finally {
    await viewer.close()
  }
  const other = await page.context().newPage()
  try {
    await other.goto(url + '#report=invalid')
    await other.evaluate(() => localStorage.removeItem('hardware-explorer-summaries-v1'))
    await choice.waitFor({ state: 'hidden' })
    page.once('dialog', d => d.accept('trial_1/2 | @test'))
    await report.getByText('Save B', { exact: true }).click()
    await report.getByRole('checkbox', { name: 'trial_1/2 | @test' }).check()
    await report.getByText('Copy Markdown').click()
    const markdown = await page.evaluate(() => window.__copiedText)
    assert(markdown.includes('trial&#95;1/2 &#124; &#64;test'), 'preserve punctuation without table breaks or mentions')
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
    assert(!await page.locator('[aria-label="Command palette"]').count(), 'report keeps shortcut focus')
    assert(!await report.getByText('First trial', { exact: true }).count(), 'cleared runs stay cleared')
  } finally { await other.close() }
  page.once('dialog', d => d.accept('Run 1'))
  await report.getByText('Save B', { exact: true }).click()
  const retained = report.getByRole('checkbox', { name: 'Run 1', exact: true })
  await retained.check()
  await ref.selectOption('trial_1/2 | @test')
  await page.setViewportSize({ width: 320, height: 720 })
  assert(await report.evaluate(el => el.scrollWidth <= el.clientWidth), 'saved reference actions fit')
  await report.getByText('Remove reference').click()
  assert(await retained.isChecked(), 'removing reference keeps other saved selections')
  await page.setViewportSize({ width: 1280, height: 720 })
  assert(!await report.getByRole('checkbox', { name: 'trial_1/2 | @test' }).count(), 'reference removed')
  page.once('dialog', d => d.accept('A'))
  await report.getByText('Save B', { exact: true }).click()
  await assertVisible(report.getByText(/name is in use/), 'reserved split label')
  page.once('dialog', d => d.accept('Last saved'))
  await report.getByText('Save B', { exact: true }).click()
  await numbered.check()
  await report.getByText('Clear saved runs').click()
  for (const action of ['Copy report link', 'Copy Markdown']) {
    await report.getByText(action).click()
    const raw = await page.evaluate(() => window.__copiedText)
    const text = action === 'Copy Markdown' ? raw : decodeURIComponent(raw)
    assert(!text.includes('Run 1') && (text.includes('| A |') || text.includes('"label":"A"')), 'clear restores split labels')
  }
  // A single failed write puts this dialog in memory-only mode. A later
  // successful write must not resurrect stale history over another tab.
  await page.evaluate(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key !== 'hardware-explorer-summaries-v1') return original.call(this, key, value)
      Storage.prototype.setItem = original
      throw new DOMException('Storage full', 'QuotaExceededError')
    }
  })
  for (const name of ['Unsaved', 'Still unsaved']) {
    page.once('dialog', d => d.accept(name))
    await report.getByText('Save B', { exact: true }).click()
    await assertVisible(report.getByRole('checkbox', { name, exact: true }), 'temporary selection')
  }
  assert(await page.evaluate(() => localStorage.getItem('hardware-explorer-summaries-v1')) === '[]', 'temporary changes stay private')
  await report.getByText('Done').click()
  const savedCode = 'a'.repeat(32)
  let release, analyses = 0
  const pending = new Promise(resolve => { release = resolve })
  await page.route('**/api/s/' + savedCode, async route => {
    await pending
    await route.fulfill({ status: 404, json: {} }).catch(() => {})
  })
  const countRequests = request => { if (request.url().endsWith('/compile')) analyses++ }
  page.on('request', countRequests)
  await page.evaluate(id => { location.hash = 'report=stored-' + id }, savedCode)
  await assertVisible(page.getByText('Opening report…'), 'pending report')
  await assertVisible(page.getByRole('link', { name: 'Return to workspace' }), 'cancel pending report')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  release()
  await assertVisible(page.getByText('Invalid or expired report format.'), 'expired server link')
  await page.getByText('Return to workspace').click()
  assert(!await page.locator('[aria-label="Command palette"]').count() && !analyses, 'pending report blocks shortcuts')
  page.off('request', countRequests)
  let attempts = 0
  await page.route('**/api/share/' + savedCode, route => {
    const request = route.request()
    assert(request.method() === 'DELETE' && request.headers().authorization === 'Bearer ' + 'b'.repeat(64), 'private revocation header')
    attempts++
    return route.fulfill(attempts === 1 ? { status: 302, headers: { Location: '/' } }
      : { status: attempts === 2 ? 200 : 204 })
  })
  for (let i = 1; i <= 3; i++) {
    if (i === 1) {
      await page.locator('.header-more > summary').click()
      await page.getByRole('button', { name: 'Manage shared links' }).click()
    } else {
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
      await page.locator('.command-input').fill('Revoke shared link')
    }
    const sent = page.waitForEvent(i === 1 ? 'requestfailed' : 'response', {
      predicate: event => event.url().endsWith('/api/share/' + savedCode), timeout: 5000,
    })
    await page.getByRole('option', { name: /Revoke shared link/ }).click({ timeout: 5000 })
    await sent
    if (i === 1) await assertVisible(page.getByText(/Could not confirm revocation/), 'failed redirect')
    assert(attempts === i, 'failed deletion must allow retry')
  }
  await assertVisible(page.getByText(/Shared link …aaaaaa revoked/), 'verified revocation')
  await pair.getByLabel('CPU B').selectOption('amd')
  assert(!await rows.isVisible(), 'changing a CPU must invalidate results')
  for (const [index, pane] of ['original', 'modified'].entries()) {
    await pair.locator(`.${pane} .view-line`).first().click()
    await page.keyboard.press('Home')
    await page.keyboard.insertText(`// edit ${index} `)
  }
  assert(await pair.getByRole('button', { name: 'Report B' }).getAttribute('aria-pressed') === 'true', 'report follows editor focus')
  limited = true
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter')
  await assertVisible(pair.getByText(/B · Limited/), 'limited trace warning')
  const a = requests.slice(2).find(r => r.config !== 'amd')
  const b = requests.slice(2).find(r => r.config === 'amd')
  assert(a.code.includes('edit 0') && !a.code.includes('edit 1'), 'independent A edits')
  assert(b.code.includes('edit 1') && !b.code.includes('edit 0'), 'independent B edits')
  assert((await rows.locator('tr').first().locator('td').last().innerText()) === '—', 'limited delta hidden')
  await pair.locator('.export-menu summary').click()
  await pair.getByRole('menuitem', { name: /Compare & share/ }).click()
  const appendix = report.getByRole('checkbox', { name: /Include source changes/ })
  assert(!await appendix.isChecked() && !await report.locator('pre').count(), 'source excluded by default')
  async function localReport() {
    const file = page.waitForEvent('download', { timeout: 5000 })
    await report.getByRole('button', { name: 'HTML', exact: true }).click()
    return readFileSync(await (await file).path(), 'utf8')
  }
  async function checkPrint(include) {
    await page.evaluate(() => {
      window.__printed = null
      function capture(event) {
        const frame = event.target
        if (!(frame instanceof HTMLIFrameElement) || frame.title !== 'Printable comparison') return
        document.removeEventListener('load', capture, true)
        frame.contentWindow.print = () => {
          window.__printed = frame.contentDocument.body.textContent
          frame.contentWindow.dispatchEvent(new Event('afterprint'))
        }
      }
      document.addEventListener('load', capture, true)
    })
    await report.getByRole('button', { name: 'Print / PDF' }).click()
    await page.waitForFunction(() => window.__printed != null, null, { timeout: 5000 })
    const printed = await page.evaluate(() => window.__printed)
    assert(printed.includes('Run comparison') && printed.includes('edit 1') === include &&
      printed.includes('main.c:3') === include, 'print source selection')
    if (await ref.inputValue() === 'First trial') assert(printed.includes('First trial') &&
      printed.includes('120000 (+30000)'), 'print selected reference')
    assert(await page.locator('iframe[title="Printable comparison"]').count() === 0, 'print frame cleanup')
  }
  await checkPrint(false)
  const plain = await localReport()
  assert(!plain.includes('edit 0') && !plain.includes('main.c'), 'plain export excludes source')
  await appendix.check()
  await checkPrint(true)
  await appendix.uncheck()
  await checkPrint(false)
  await appendix.check()
  const pdfPage = await browser.newPage()
  try {
    await pdfPage.setContent(await localReport())
    assert((await pdfPage.locator('pre').first().innerText()).includes('edit 1'), 'source in local HTML')
    assert(await pdfPage.locator('pre .syntax-comment').count() >= 2, 'local source highlighting')
    assert((await pdfPage.pdf()).subarray(0, 5).toString() === '%PDF-', 'print-ready report')
  } finally { await pdfPage.close() }
  const span = await report.locator('pre').first().innerText()
  assert(span.includes('edit 0') && span.includes('edit 1'), 'local source comparison')
  await report.getByText('Copy report link').click()
  const summary = decodeURIComponent(await page.evaluate(() => window.__copiedText))
  assert(!summary.includes('edit 0') && !summary.includes('edit 1') && !summary.includes('main.c'), 'appendix never enters links')
  await page.evaluate(link => { location.hash = new URL(link).hash }, link)
  await page.locator('dialog.run-report[open]').waitFor({ state: 'detached' })
  await assertVisible(page.getByText('Return to workspace'), 'warm shared report')
  await page.getByText('Return to workspace').click()
  await assertVisible(pair.getByText(/B · Limited/), 'preserved paired results')
  await assertVisible(pair.locator('.modified .view-line').first().filter({ hasText: /edit\s1/ }), 'preserved B edit')
  page.once('dialog', dialog => dialog.accept())
  await pair.getByRole('button', { name: 'Close split' }).click()
  await assertVisible(page.getByRole('button', { name: 'Split', exact: true }), 'back to single pane')
  await assertVisible(page.locator('.editor-container .view-line').first().filter({ hasText: /edit\s0/ }), 'keep source A')
  // Even identical inputs cannot make a previous B result part of a new run.
  const split = page.getByRole('button', { name: 'Split', exact: true })
  await split.click()
  await run.click()
  await assertVisible(rows, 'identical source comparison')
  await pair.getByRole('button', { name: 'Close split' }).click()
  await page.getByRole('button', { name: 'Run analysis', exact: true }).first().click()
  await assertVisible(page.getByText('Run details', { exact: true }), 'new standalone run')
  await split.click()
  assert(!await rows.isVisible(), 'a reopened split must not reuse a stale B')
  await page.unroute('**/compile')
}

async function verifySplitEditors(url) {
  const files = ['main.c', 'other.c'].map(name => ({ name, language: 'c', code: 'int main(void) { return 0; }' }))
  const hash = LZString.compressToEncodedURIComponent(JSON.stringify({ files, config: 'amd', optLevel: '-O2' }))
  await page.goto(`${url}?view=experiments#${hash}`)
  const button = name => page.getByRole('button', { name, exact: true })
  const first = pane => page.locator(`.editor-container ${pane} .view-line`).first()
  async function insert(line, text) {
    await line.click()
    await page.keyboard.press('Home')
    await page.keyboard.insertText(text)
    await assertVisible(line.filter({ hasText: text }), 'edit ' + text)
  }
  const a = first('.original'), b = first('.modified')
  await assertVisible(b, 'B restored from shared project')
  assert(await page.getByLabel('CPU B').inputValue() === 'amd', 'B uses restored CPU')
  await insert(a, '//alpha')
  let warned = false
  page.once('dialog', async dialog => { warned = dialog.type() === 'confirm'; await dialog.dismiss() })
  await button('Close file main.c').click()
  assert(warned && await a.filter({ hasText: 'alpha' }).isVisible(), 'closing dirty A can be cancelled')
  await button('Select file other.c').click()
  await button('Select file main.c').click()
  assert(!(await b.innerText()).includes('alpha'), 'shared project edits stay on A')
  await insert(b, '//beta')
  await openHeaderTool('Explore')
  await closeModal()
  for (const [line, text] of [[b, 'beta'], [a, 'alpha']]) {
    await assertVisible(line.filter({ hasText: text }), 'restored ' + text)
    await line.click()
    await page.keyboard.press('ControlOrMeta+z')
    await line.filter({ hasText: text }).waitFor({ state: 'hidden', timeout: 4000 })
    assert((await line.innerText()).includes('main'), 'undo preserves original source')
  }
  await page.setViewportSize({ width: 900, height: 720 })
  await button('Edit B').click()
  const compact = first('')
  await insert(compact, '//narrow')
  await button('Edit A').click()
  assert(!(await compact.innerText()).includes('narrow'), 'narrow editor switches sources')
  await button('Edit B').click()
  await compact.filter({ hasText: 'narrow' }).click()
  await page.keyboard.press('ControlOrMeta+z')
  await compact.filter({ hasText: 'narrow' }).waitFor({ state: 'hidden', timeout: 4000 })
  await page.setViewportSize({ width: 1280, height: 720 })
  await assertVisible(b.filter({ hasText: 'main' }), 'B restored after resize')
}

async function verifyExperimentShareReopen(url) {
  const experimentVariants = 'direct\nshared-tiled:RUN_TILED=1'
  const sharedState = {
    code: '#include <stdio.h>\nint main(void) { return 0; }\n',
    config: 'intel14',
    optLevel: '-O2',
    language: 'c',
    files: [
      {
        name: 'experiment.c',
        code: '#include <stdio.h>\nint main(void) { return 0; }\n',
        language: 'c',
        isMain: true,
      },
    ],
    activeFileName: 'experiment.c',
    mainFileName: 'experiment.c',
    selectedCompiler: 'clang-21',
    eventLimit: 200000,
    cacheSegments: true,
    runHardwareConfigIds: ['intel', 'amd'],
    experimentVariants,
  }
  let experimentRequest = null
  let shortenedState = null

  await page.route('**/s/smoke-experiment-seed', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ state: sharedState }),
    })
  })
  await page.route('**/s/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ state: shortenedState }),
    })
  })
  await page.route('**/shorten', async route => {
    shortenedState = route.request().postDataJSON().state
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', expiresAt: Date.now() + 60000, revokeToken: 'b'.repeat(64) }),
    })
  })
  await page.route('**/experiment', async route => {
    experimentRequest = route.request().postDataJSON()
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(mockExperimentResult()),
    })
  })

  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(`${url}?s=smoke-experiment-seed`, { waitUntil: 'domcontentloaded' })
  await openHeaderTool('Experiment')

  let modal = page.locator('.experiment-modal')
  await assertVisible(modal.getByText('Shared comparison', { exact: true }), 'shared experiment modal')
  assert(await modal.locator('textarea').inputValue() === experimentVariants, 'shared experiment variants should restore before run')
  await assertVisible(modal.locator('.comparison-profiles summary').getByText('Intel 12th Gen', { exact: true }), 'shared experiment intel chip')
  await assertVisible(modal.locator('.comparison-profiles summary').getByText('AMD Zen 4', { exact: true }), 'shared experiment amd chip')

  assert(await modal.locator('.experiment-run').isDisabled(), 'Editor fallback needs review')
  await modal.locator('.build-review summary').click()
  await modal.locator('.build-review input').check()
  await modal.getByRole('button', { name: 'Compare builds', exact: true }).click()
  await assertVisible(modal.getByText('Lowest total across CPUs', { exact: true }), 'shared experiment result')
  await assertVisible(modal.locator("tbody").getByText('Intel 14th Gen', { exact: true }).first(), 'experiment intel winner')
  await assertVisible(modal.locator("tbody").getByText('AMD Zen 4', { exact: true }).first(), 'experiment amd winner')
  await assertVisible(modal.getByText('-30,000 (-25.0%)', { exact: true }).first(), 'experiment improvement delta')
  await assertVisible(modal.getByText('+5,000 (+4.5%)', { exact: true }), 'experiment regression delta')
  await assertVisible(modal.getByText('91.0%', { exact: true }), 'experiment hit-rate cell')
  await assertVisible(modal.getByText('image_blur.c:57', { exact: true }), 'experiment top-source cell')
  await assertVisible(modal.getByText('Full / Empirical', { exact: true }).first(), 'experiment empirical trust label')
  await assertVisible(modal.getByText('Full / Simulated', { exact: true }).first(), 'experiment simulated trust label')
  await verifyExportMenu(modal)

  assert(experimentRequest?.variants?.includes('direct'), `shared experiment request missing direct variant: ${JSON.stringify(experimentRequest?.variants)}`)
  assert(experimentRequest?.variants?.includes('shared-tiled:RUN_TILED=1'), `shared experiment request missing shared variant: ${JSON.stringify(experimentRequest?.variants)}`)
  assert(experimentRequest?.configs?.join(',') === 'intel,amd', `shared experiment configs mismatch: ${JSON.stringify(experimentRequest?.configs)}`)
  assert(experimentRequest?.limit === 200000, `shared experiment limit mismatch: ${experimentRequest?.limit}`)

  await closeModal()
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  await assertVisible(page.getByText('Link copied!', { exact: true }), 'experiment share copied toast')
  await page.waitForFunction(() => window.__copiedText?.includes('?s=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'), null, { timeout: 5000 })
  assert(shortenedState?.experimentVariants === experimentVariants, `shortened experiment variants mismatch: ${shortenedState?.experimentVariants}`)
  assert(shortenedState?.runHardwareConfigIds?.join(',') === 'intel,amd', `shortened experiment run set mismatch: ${JSON.stringify(shortenedState?.runHardwareConfigIds)}`)

  const copiedUrl = await page.evaluate(() => window.__copiedText)
  await page.goto(copiedUrl, { waitUntil: 'domcontentloaded' })
  await openHeaderTool('Experiment')
  modal = page.locator('.experiment-modal')
  await assertVisible(modal.getByText('Shared comparison', { exact: true }), 'reopened experiment modal')
  assert(await modal.locator('textarea').inputValue() === experimentVariants, 'short-link experiment variants should restore')

  await closeModal()
  const alternate = 'int main(void) { return 42; }'
  shortenedState.experimentVariantSources = [
    { id: 'a', code: alternate }, { id: 'fallback' }, { id: 'b', code: alternate, files: [{ name: 'main.c', code: 'int main() {}' }] },
  ]
  await page.goto(copiedUrl, { waitUntil: 'domcontentloaded' })
  await openHeaderTool('Experiment')
  const submit = modal.locator('.experiment-run')
  assert(await submit.isDisabled(), 'Unreviewed builds cannot run')
  for (const [index, code] of [alternate, 'int main() {}', sharedState.code].entries()) {
    const review = modal.locator('.build-review').nth(index)
    await review.locator('summary').click()
    assert(await review.locator('pre').textContent() === code && await submit.isDisabled(), 'Review submitted source')
    await review.getByRole('checkbox').check()
  }
  assert(await submit.isEnabled(), 'Reviewed builds can run')
  await closeModal()
  await page.unroute('**/experiment')
  await page.unroute('**/shorten')
  await page.unroute('**/s/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee')
  await page.unroute('**/s/smoke-experiment-seed')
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
  startSmokeTimeout()
  const executablePath = browserExecutable()
  assert(executablePath, 'No Chrome/Chromium executable found. Set CACHE_EXPLORER_BROWSER to a browser binary.')

  const port = await pickPort()
  const url = `http://${host}:${port}/`
  previewProcess = startPreview(port)
  await waitForHttp(url)

  browser = await chromium.launch({
    executablePath,
    headless: true,
    chromiumSandbox: true,
    args: ['--disable-dev-shm-usage'],
  })
  const context = await browser.newContext()
  page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.stack || error.message))
  await page.addInitScript(() => {
    window.__copiedText = ''
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async text => {
          window.__copiedText = text
        },
      },
    })
  })
  await page.route('**/health', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      status: 'healthy',
      sandbox: 'disabled',
      mode: 'development',
      version: 'ui-smoke',
      checks: {
        compiler: 'ok',
        temp_dir: 'ok',
        database: 'ok',
      },
    }),
  }))

  await runSmokeStep('product deep links and task load', () => verifyProductDeepLinks(url))
  await runSmokeStep('paired latency', () => verifyLatency(url))
  await runSmokeStep('launch surface', () => verifyLaunchSurface(url))
  await runSmokeStep('share failure privacy', () => verifyShareFailurePrivacy(url))
  await runSmokeStep('result trust panel', () => verifyResultTrustPanel(url))
  await runSmokeStep('legacy result trust panel', () => verifyLegacyResultTrustPanel(url))
  await runSmokeStep('hardware comparison', () => verifyHardwareComparison(url))
  await runSmokeStep('hardware comparison empty state', () => verifyHardwareComparisonEmptyState(url))
  await runSmokeStep('edit run compare share reopen', () => verifyEditRunCompareShareReopen(url))
  await runSmokeStep('workload catalog', () => verifyWorkloadCatalogControls(url))
  await runSmokeStep('workload failure recovery', () => verifyWorkloadFailures(url))
  await runSmokeStep('keyboard and embedded runs', () => verifyRunControls(url))
  await runSmokeStep('inline split', () => verifyInlineSplit(url))
  await runSmokeStep('split editor lifetime', () => verifySplitEditors(url))
  await runSmokeStep('experiment share reopen', () => verifyExperimentShareReopen(url))
  await runSmokeStep('share round trip', () => verifyShareRoundTrip(url))
  await runSmokeStep('socket close fallback', () => verifySocketCloseFallback(url))
  assert(!pageErrors.length, `Unexpected browser errors:\n${pageErrors.join('\n')}`)
  console.log(`UI smoke passed (${url})`)
} catch (error) {
  if (page) {
    await page.screenshot({ path: resolve(frontendDir, 'ui-smoke-failure.png'), fullPage: true }).catch(() => {})
  }
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  clearSmokeTimeout()
  await cleanup()
}
