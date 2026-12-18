// Same analysis in the browser worker and the dependency-free Node CLI.
// Strict numeric CSV. A pair is one replayed event in the same run.
export const MAX_BYTES = 64 * 1024 * 1024
export const HEADER = 'run,event_id,baseline_ns,candidate_ns'
export const PERCENTILES = ['p50', 'p95', 'p99', 'p99.9', 'max']
const ranks = [500, 950, 990, 999, 1000]
const prefix = '# hardware-explorer-latency-v1 '
const maxPairs = 2_000_000

function readMetadata(line) {
  let data
  try { data = JSON.parse(line.slice(prefix.length)) }
  catch { throw new Error('Invalid capture metadata on line 1.') }
  const fields = ['baseline', 'candidate', 'workload', 'clock', 'boundary', 'host', 'order', 'build', 'concurrency']
  const meta = {}
  for (const key of fields) {
    const value = data?.[key]
    if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\u0000-\u001f]/.test(value))
      throw new Error(`Invalid capture metadata field “${key}”.`)
    meta[key] = value.trim()
  }
  for (const key of ['runs', 'eventsPerRun', 'warmup']) {
    if (!Number.isSafeInteger(data[key]) || data[key] < (key === 'warmup' ? 0 : 1))
      throw new Error(`Invalid capture metadata field “${key}”.`)
    meta[key] = data[key]
  }
  if (meta.baseline === meta.candidate) throw new Error('Use distinct baseline and candidate labels.')
  return meta
}

function distribution(left, right) {
  const a = left.slice().sort()
  const b = right.slice().sort()
  const deltas = left.map((v, i) => right[i] - v).sort()
  const count = a.length
  const metrics = {}
  for (const [i, rank] of ranks.entries()) {
    // Nearest rank, no interpolation. Suppress sparse tails (under ten
    // observations above the requested rank). Max is always descriptive.
    if (count === 0) { metrics[PERCENTILES[i]] = null; continue }
    const index = Math.ceil(rank * count / 1000) - 1
    metrics[PERCENTILES[i]] = rank !== 1000 && count - index - 1 < 10 ? null : {
      baseline: a[index], candidate: b[index], delta: b[index] - a[index],
      pairedDelta: deltas[index], aboveRank: count - index - 1,
    }
  }
  return { count, metrics }
}

export async function analyzeLatency(bytes, budgetNs) {
  if (bytes.byteLength > MAX_BYTES) throw new Error('Capture exceeds 64 MiB.')
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  // The shortest record needs eight bytes. Only successful pairs enter
  // the sort buffers. Validate sequence numbers against all records.
  const capacity = Math.min(maxPairs, Math.ceil(bytes.byteLength / 8))
  const baseline = new Float64Array(capacity)
  const candidate = new Float64Array(capacity)
  const runs = [], worst = []
  const failures = { baseline: 0, candidate: 0, pairs: 0 }
  let metadata = null, lineNo = 0, header = false, slower = 0, equal = 0
  let exceeded = 0, totalPairs = 0, written = 0, runStart = 0, events = 0
  function finishRun() {
    if (metadata && events !== metadata.eventsPerRun)
      throw new Error(`Run ${runs.length + 1} does not match the declared event count.`)
    const stats = distribution(baseline.subarray(runStart, written), candidate.subarray(runStart, written))
    runs.push({ ...stats, failedPairs: events - stats.count,
      ...(budgetNs != null && { budgetNs, exceeded }) })
    exceeded = 0
    runStart = written
    events = 0
  }
  for (let pos = 0; pos < text.length;) {
    lineNo++
    let end = text.indexOf('\n', pos)
    if (end === -1) end = text.length
    if (end - pos > (lineNo === 1 ? 4096 : 100)) throw new Error(`Line ${lineNo} is too long.`)
    const line = text.slice(pos, end).replace(/\r$/, '')
    pos = end + 1
    if (lineNo === 1 && line.startsWith(prefix)) {
      metadata = readMetadata(line)
      continue
    }
    if (!header) {
      if (line !== HEADER) throw new Error(`Expected CSV header “${HEADER}”.`)
      header = true
      continue
    }
    if (totalPairs >= maxPairs) throw new Error('Capture exceeds 2 million event pairs.')
    const values = line.split(',')
    if (values.length !== 4 || !values.every((value, i) => (i > 1 && /^(timeout|error)$/.test(value)) || /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value))))
      throw new Error(`Line ${lineNo} needs four positive integers. Check missing samples and clock resolution.`)
    const [run, event, a, b] = values.map(Number)
    if (run === runs.length + 2 && events > 0) finishRun()
    if (run > 1000) throw new Error('Capture exceeds 1,000 runs.')
    if (run !== runs.length + 1 || event !== events + 1)
      throw new Error(`Missing, duplicate or out-of-order ID on line ${lineNo}. Start each sequence at 1.`)
    totalPairs++
    events++
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
      failures.pairs++
      if (!Number.isFinite(a)) failures.baseline++
      if (!Number.isFinite(b)) failures.candidate++
      continue
    }
    baseline[written] = a
    if (budgetNs != null && b > budgetNs) exceeded++
    candidate[written] = b
    written++
    if (b > a) slower++
    if (b === a) equal++
    if (b > a && (worst.length < 10 || b - a > worst[9].delta)) {
      worst.push({ run, event, baseline: a, candidate: b, delta: b - a })
      worst.sort((x, y) => y.delta - x.delta)
      if (worst.length > 10) worst.pop()
    }
  }
  if (!totalPairs) throw new Error('No paired events found.')
  finishRun()
  if (metadata && runs.length !== metadata.runs) throw new Error('Capture does not match the declared run count.')
  if (metadata && !text.endsWith('\n')) throw new Error('Missing final newline. The last timing may be truncated.')
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  return { schemaVersion: 1, kind: 'paired-latency', unit: 'ns', method: 'nearest-rank', sha256,
    metadata, failures, totalPairs,
    pooled: distribution(baseline.subarray(0, written), candidate.subarray(0, written)), runs, slower, equal, worst }
}

// Lower tail P(X <= k) under the largest allowed exceedance rate.
// Sum the binomial probabilities in log space to avoid underflow on long runs.
function binomialTail(n, k, p) {
  const logOdds = Math.log(p) - Math.log1p(-p)
  let term = n * Math.log1p(-p)
  let sum = 0
  for (let i = 0; i <= k; i++) {
    sum += Math.exp(term)
    term += Math.log((n - i) / (i + 1)) + logOdds
  }
  return sum
}

// A single violating repeat must not disappear into a pooled percentile.
export function evaluateBudget(report, metric, budgetNs, maxRegressionBps, evidence = 'empirical') {
  if (!PERCENTILES.includes(metric) || metric === 'max') throw new Error('Choose p50, p95, p99 or p99.9.')
  if (budgetNs == null && maxRegressionBps == null) throw new Error('Enter at least one limit.')
  if (budgetNs != null && (!Number.isSafeInteger(budgetNs) || budgetNs < 1)) throw new Error('Budget must be a positive integer in ns.')
  if (maxRegressionBps != null && (!Number.isSafeInteger(maxRegressionBps) || maxRegressionBps < 0)) throw new Error('Regression limit must be a nonnegative integer in basis points.')
  if (!['empirical', 'iid', 'runs'].includes(evidence)) throw new Error('Unknown evidence mode.')
  if (evidence === 'iid' && (budgetNs == null || maxRegressionBps != null))
    throw new Error('IID confidence checks require an absolute budget only.')
  const policy = { metric, evidence, budgetNs: budgetNs ?? null, maxRegressionBps: maxRegressionBps ?? null }
  const violations = []
  let reason
  if (report.failures.pairs) reason = 'Timeouts or errors were recorded. The successful pairs alone cannot pass a budget.'
  else if (!report.metadata) reason = 'Add capture metadata with the planned event and run counts to check a budget.'
  else if (report.runs.length < 3) reason = 'Budget checks require at least three paired runs.'
  for (const [i, run] of report.runs.entries()) {
    if (run.failedPairs) continue
    const value = run.metrics[metric]
    if (!value) {
      reason ??= `Too few pairs in run ${i + 1} to assess ${metric}.`
      continue
    }
    const overBudget = budgetNs != null && value.candidate > budgetNs
    const regression = maxRegressionBps != null &&
      BigInt(value.delta) * 10000n > BigInt(value.baseline) * BigInt(maxRegressionBps)
    if (overBudget || regression) violations.push({ run: i + 1, overBudget, regression })
    else if (evidence === 'iid') {
      if (run.budgetNs !== budgetNs) throw new Error('Reanalyze the capture with the requested budget.')
      const tail = (1000 - ranks[PERCENTILES.indexOf(metric)]) / 1000
      if (binomialTail(run.count, run.exceeded, tail) > 0.05 / report.runs.length)
        reason ??= `Run ${i + 1} cannot establish the target at 95% simultaneous confidence.`
    }
  }
  if (evidence === 'runs' && Math.pow(0.95, report.runs.length) > 0.05)
    reason ??= 'At least 59 independent runs are needed for the 95% run reliability check.'
  return { ...policy, status: violations.length ? 'fail' : reason ? 'insufficient' : 'pass', violations, reason }
}
