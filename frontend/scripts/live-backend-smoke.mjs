#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const baseUrl = (process.env.HARDWARE_EXPLORER_LIVE_URL
  || process.env.CACHE_EXPLORER_E2E_URL
  || 'http://127.0.0.1:8080').replace(/\/$/, '')
const apiUrl = process.env.HARDWARE_EXPLORER_LIVE_API_URL || baseUrl
const timeoutMs = Number(process.env.HARDWARE_EXPLORER_LIVE_TIMEOUT_MS || 180000)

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
  return [
    process.env.CACHE_EXPLORER_BROWSER,
    commandPath('google-chrome'),
    commandPath('google-chrome-stable'),
    commandPath('chromium'),
    commandPath('chromium-browser'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ].filter(Boolean).find(candidate => existsSync(candidate))
}

async function waitForHealthy() {
  let lastError
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`${apiUrl}/health`)
      const health = await response.json()
      if (response.ok && health.status === 'healthy') return health
      lastError = new Error(`HTTP ${response.status}: ${JSON.stringify(health)}`)
    } catch (error) {
      lastError = error
    }
    await delay(250)
  }
  throw new Error(`Backend did not become healthy: ${lastError?.message || 'unknown error'}`)
}

async function visible(locator, label, timeout = 10000) {
  await locator.waitFor({ state: 'visible', timeout })
  assert(await locator.isVisible(), `${label} is not visible`)
}

let browser
let timer
try {
  timer = setTimeout(() => {
    console.error(`Live backend smoke timed out after ${timeoutMs}ms`)
    process.exit(1)
  }, timeoutMs)
  timer.unref?.()

  const health = await waitForHealthy()
  const sandbox = await fetch(`${apiUrl}/sandbox-status`).then(response => response.json())
  assert(sandbox.publicMode === 'local' && sandbox.mode === health.sandboxStatus?.mode, 'sandbox status disagrees with health')
  assert(health.sandboxStatus?.publicMode === 'local', `expected local product, got ${health.sandboxStatus?.publicMode}`)

  const executablePath = browserExecutable()
  assert(executablePath, 'No Chrome/Chromium executable found. Set CACHE_EXPLORER_BROWSER.')
  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))

  const rootStartedAt = Date.now()
  await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' })
  await visible(page.getByText('Hardware Explorer', { exact: true }).first(), 'product name')
  await visible(page.getByText('Preview', { exact: true }).first(), 'Preview label')
  await visible(page.getByRole('button', { name: 'Run analysis', exact: true }), 'default Run analysis action')
  const rootVisibleMs = Date.now() - rootStartedAt

  await page.getByRole('button', { name: 'Run analysis', exact: true }).click()
  await visible(page.getByText('Run details', { exact: true }), 'default analysis result', 90000)

  await visible(page.locator('.cycle-breakdown'), 'cycle breakdown')
  const cpu = page.locator('.report-section').filter({ hasText: 'CPU execution' })
  await cpu.locator('summary').click()
  await visible(cpu.getByText('Branch prediction', { exact: true }), 'branch prediction')
  await cpu.locator('summary').click()
  await page.getByRole('button', { name: 'Show hierarchy' }).click()
  await visible(page.locator('.cache-stack .stack-label').first().getByText(/misses/), 'annotated cache levels')
  const nav = page.getByRole('navigation', { name: 'Product' })
  await nav.getByRole('link', { name: 'CPU profiles', exact: true }).click()
  await visible(page.getByRole('heading', { name: 'CPU profiles', exact: true }), 'profiles workspace')
  assert(new URL(page.url()).searchParams.get('view') === 'profiles', 'Profiles did not produce a durable URL')

  await nav.locator('.header-more > summary').click()
  await page.getByRole('link', { name: 'Across CPUs' }).click()
  await visible(page.getByText('Compare across CPUs', { exact: true }), 'comparison workspace')
  await visible(page.locator('.core-comparison').getByText('Issue width', { exact: true }), 'execution core comparison')

  await nav.locator('.header-more > summary').click()
  await nav.getByRole('link', { name: 'Workloads', exact: true }).click()
  await visible(page.getByText('Verified workloads', { exact: true }), 'workload workspace')
  await visible(page.getByText('image-blur-stencil-intel', { exact: true }).first(), 'default verified workload')

  await nav.getByRole('link', { name: 'Analyze', exact: true }).click()
  await page.getByRole('button', { name: 'Split', exact: true }).click()
  const pair = page.locator('.pair-results')
  await page.getByLabel('Optimization B').selectOption('-O2')
  await page.getByRole('button', { name: 'Run both' }).click()
  await visible(pair, 'side-by-side result', 120000)
  const counts = await pair.getByRole('row', { name: /Mispredictions/ }).locator('td').allTextContents()
  assert(counts.length === 3 && counts.slice(0, 2).every(value => /[0-9]/.test(value)), 'both sides report branch mispredictions')
  const resultRows = await pair.locator('tbody tr').count()
  assert(resultRows === 5, `expected 5 comparison metrics, saw ${resultRows}`)

  const sizes = [['A', '8192'], ['B', '65536']]
  const repro = page.locator('.provenance-repro code')
  for (const [side, size] of sizes) {
    await page.getByLabel(`CPU ${side}`, { exact: true }).selectOption('custom')
    await page.locator('.run-setup-button').click()
    await page.getByLabel('L1 data size').selectOption(size)
    await page.getByRole('button', { name: 'Done', exact: true }).click()
  }
  await page.getByRole('button', { name: 'Run both' }).click()
  await visible(pair, 'custom CPU comparison', 120000)
  for (const [side, size] of sizes) {
    const report = page.getByRole('button', { name: `Report ${side}` })
    assert((await report.textContent()).includes(`L1 ${Number(size) / 1024} KiB`), 'report label identifies the differing cache')
    await report.click()
    const command = await repro.textContent()
    assert(command.includes(`--l1-size ${size} `) && command.includes('--prefetch none'), `Incorrect settings for ${side}: ${command}`)
  }

  // Check presets independently of the displayed results, including two-level CPUs.
  const { profiles } = await (await fetch(`${apiUrl}/profiles`)).json()
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' })
  const setup = page.locator('.run-setup-button')
  for (const profile of profiles) {
    const { cache, prefetch } = profile.details
    await setup.click()
    const chooser = page.getByRole('combobox', { name: 'CPU profile' })
    await chooser.click()
    await chooser.locator(`[data-value="${profile.id}"]`).click()
    await setup.click()
    const policy = (await setup.getAttribute('title')).toLowerCase()
    assert(policy.includes('prefetch: cpu default'), `Prefetch mismatch for ${profile.id}`)
    const core = page.locator('.core-model')
    await visible(core.getByText(profile.details.executionCore.branchPredictor, { exact: true }), 'profile predictor')
    const values = await core.locator('dd').allTextContents()
    assert(values[0] === profile.details.executionCore.issueWidth + ' per cycle'
      && values[1] === profile.details.executionCore.robSize + ' instructions'
      && values[3] === profile.details.memory.dramCycles + ' cycles', `Processor mismatch for ${profile.id}`)
    const expected = prefetch.activePolicy + (prefetch.activePolicy === 'none' ? '' : ' ×' + prefetch.activeDegree)
    assert(values[4] === expected, 'Default prefetch policy or degree mismatch for ' + profile.id)
    const labels = page.locator('.cache-stack .stack-label')
    const levels = [cache.levels.l1d, cache.levels.l2, cache.levels.l3].filter(l => l.sizeKB)
    await labels.first().waitFor()
    assert(await labels.count() === levels.length, `Level count mismatch for ${profile.id}`)
    for (const [i, level] of levels.entries()) {
      await labels.nth(i).click()
      const expected = level.sizeKB >= 1024 ? `${level.sizeKB / 1024} MiB` : `${level.sizeKB} KiB`
      const caption = await page.locator('.cache-stack figcaption').innerText()
      assert((await labels.nth(i).innerText()).includes(expected)
        && caption.includes(`${level.associativity}-way`) && caption.includes(`${level.lineSize} B lines`),
        `Cache mismatch for ${profile.id} level ${i+1}`)
    }
  }
  console.log(`Checked ${profiles.length} cache hierarchies and prefetch defaults`)

  const mobileStartedAt = Date.now()
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const mobileScriptRequests = []
  mobile.on('request', request => {
    if (request.resourceType() === 'script') mobileScriptRequests.push(request.url())
  })
  await mobile.goto(`${baseUrl}/?view=workloads`, { waitUntil: 'domcontentloaded' })
  await visible(mobile.getByText('Verified workloads', { exact: true }), 'mobile workload workspace')
  assert(await mobile.locator('.editor-area').count() === 0, 'mobile workload deep link mounted the editor')
  const mobileVisibleMs = Date.now() - mobileStartedAt
  await mobile.close()

  assert(
    !mobileScriptRequests.some(url => /EditorPanel|editor\.api|monaco-vim/.test(url)),
    'task-only navigation unexpectedly loaded Monaco',
  )
  assert(pageErrors.length === 0, `browser page errors: ${pageErrors.join('; ')}`)

  console.log(`Live backend smoke passed (${baseUrl})`)
  console.log(`root visible=${rootVisibleMs}ms mobile workloads visible=${mobileVisibleMs}ms comparison metrics=${resultRows}`)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  if (timer) clearTimeout(timer)
  if (browser) await browser.close().catch(() => {})
}
