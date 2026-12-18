import { open } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { analyzeLatency, evaluateBudget, MAX_BYTES, PERCENTILES } from '../../frontend/src/latency/report.mjs'

const usage = `Usage: hardware-explore latency capture.csv [--json]
       [--metric p50|p95|p99|p99.9] [--budget-ns N] [--max-regression-bps N]\n       [--evidence empirical|iid|runs]

Both limits apply to every run independently. Default metric is p99.
Exit 0 for a report or a passed gate, 1 for any limit breach, 2 for
invalid input, 3 for insufficient evidence. See docs/LATENCY.md.`

async function readCapture(path) {
  const file = await open(path, 'r')
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('Expected a regular CSV file up to 64 MiB.')
    const bytes = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) throw new Error('Capture changed during read.')
      offset += bytesRead
    }
    const after = await file.stat()
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw new Error('Capture changed during read.')
    return bytes
  } finally {
    await file.close()
  }
}

function integer(value) {
  if (value == null) return null
  if (!/^\d+$/.test(value)) throw new Error('Limits must be integer values.')
  return Number(value)
}

async function main() {
  const { positionals, values, tokens } = parseArgs({
    allowPositionals: true, tokens: true, options: {
      json: { type: 'boolean' }, help: { type: 'boolean' }, metric: { type: 'string' }, evidence: { type: 'string' },
      'budget-ns': { type: 'string' }, 'max-regression-bps': { type: 'string' },
    },
  })
  if (values.help) return console.log(usage)
  if (positionals.length !== 1) throw new Error(usage)
  const options = tokens.filter(t => t.kind === 'option').map(t => t.name)
  if (options.length !== new Set(options).size) throw new Error('Duplicate option.')
  const metric = values.metric ?? 'p99'
  if (!PERCENTILES.includes(metric)) throw new Error('Unknown percentile.')
  const budget = integer(values['budget-ns'])
  const regression = integer(values['max-regression-bps'])
  const report = await analyzeLatency(await readCapture(positionals[0]), budget)
  if (budget != null || regression != null || values.evidence != null) {
    report.gate = evaluateBudget(report, metric, budget, regression, values.evidence)
    process.exitCode = { pass: 0, fail: 1, insufficient: 3 }[report.gate.status]
  }
  if (values.json) return console.log(JSON.stringify(report))
  console.log(`${report.pooled.count} pairs across ${report.runs.length} runs · ns · nearest rank`)
  if (report.failures.pairs) console.log(`${report.failures.pairs} failed pairs excluded. Successful pairs only.`)
  if (!report.metadata) console.log('No capture metadata. Completeness unknown.')
  console.log('Pooled\tBaseline\tCandidate\tChange')
  for (const key of values.metric ? [metric] : PERCENTILES) {
    const row = report.pooled.metrics[key]
    console.log(row ? `${key}\t${row.baseline}\t\t${row.candidate}\t\t${row.delta}` : `${key}\tInsufficient pairs`)
  }
  if (report.gate) {
    const gate = report.gate
    console.log(`${gate.evidence} ${gate.metric} gate ${gate.status}${gate.reason ? ' — ' + gate.reason : ''}`)
    for (const breach of gate.violations) {
      const row = report.runs[breach.run - 1].metrics[gate.metric]
      console.log(`Run ${breach.run}   ${row.baseline} → ${row.candidate} ns   ${[breach.overBudget && 'budget', breach.regression && 'regression'].filter(Boolean).join(', ')}`)
    }
  }
  console.log('SHA-256', report.sha256)
}

main().catch(error => { console.error(error.message); process.exitCode = 2 })
