import { runInSandbox } from '../sandbox.js';
import { CONFIG } from '../config.js';
import { normalizeEventLimit, sandboxSource, normalizeRequestTimeout, validateWorkPlan } from './requestValidation.js';

function invalid(message) {
  throw Object.assign(new Error(message), { statusCode: 400, type: 'validation_error' });
}

function variantFromSpec(spec) {
  const [id, macros] = spec.split(':');
  return { id, spec, defines: macros ? macros.split(',') : [] };
}

function prepare(body, variant) {
  if ([body.compiler, variant.compiler].some(id => id && id !== 'sandbox-default')) invalid('Unsupported sandbox compiler');
  const source = variant.files ?? variant.code ?? body.files ?? body.code;
  const code = sandboxSource(source);
  const language = variant.language ?? body.language ?? 'c';
  const optLevel = variant.optLevel ?? body.optLevel ?? '-O0';
  const prefetch = variant.prefetch ?? body.prefetch ?? 'none';
  const sampleRate = body.sample ?? 1;
  const eventLimit = normalizeEventLimit(variant.limit ?? body.limit);
  if (code === null || !['c', 'cpp'].includes(language)) invalid('Expected one C/C++ source');
  if (!['-O0', '-O1', '-O2', '-O3', '-Os', '-Oz'].includes(optLevel)) invalid('Invalid optimization level');
  if (!['none', 'next', 'next-line', 'stream', 'stride', 'adaptive', 'intel'].includes(prefetch)) invalid('Invalid prefetch policy');
  if (eventLimit === null || !Number.isSafeInteger(sampleRate) || sampleRate < 1 || sampleRate > 1000000) invalid('Invalid trace limits');
  if (!Array.isArray(body.defines ?? [])) invalid('Expected a list of defines');
  const defines = (body.defines ?? []).map(d => d?.value === undefined || d.value === '' ? d?.name : d.name + '=' + d.value);
  defines.push(...variant.defines);
  if (defines.length > 64 || defines.some(d => typeof d !== 'string' || d.length > 256 || !/^[A-Za-z_]\w*(?:=[\w.,+-]+)?$/.test(d))) invalid('Invalid sandbox define');
  return { code, language, optLevel, defines, prefetch, sampleRate, eventLimit,
    fastMode: body.fast === true, segmentCaching: body.cacheSegments === true };
}

// One HTTP execution slot, one container at a time, one shared deadline and output
// budget. Validate the entire plan before starting even the first compilation.
export async function runSandboxPlan(body, configs, variants, signal, decorate, execute = runInSandbox) {
  const experiment = Boolean(variants);
  const plans = (variants ?? ['baseline']).map(v => typeof v === 'string' ? variantFromSpec(v) : v);
  const error = validateWorkPlan({ configs: configs.length, variants: plans.length });
  if (error) invalid(error);
  if (!plans.length || !configs.length || new Set(configs).size !== configs.length ||
      new Set(plans.map(v => v.id)).size !== plans.length) invalid('Expected unique profiles and variants');
  const inputs = plans.map(v => prepare(body, v));
  const deadline = performance.now() + normalizeRequestTimeout(body.timeout);
  let remaining = CONFIG.memory.maxOutputBuffer;
  const summary = [];
  const results = Object.create(null);
  const failures = [];
  const baseline = new Map();
  const caveats = ['Each profile runs in a separate sandbox. Program inputs and execution must be deterministic for comparable results.'];
  const provenance = { resultKind: experiment ? 'hardware-experiment' : 'hardware-comparison',
    executor: 'sandbox', configs, caveats };
  let stopped;
  for (const [index, variant] of plans.entries()) {
    const input = inputs[index];
    const group = { source: 'input.' + input.language, configs: Object.create(null), summary: [],
      provenance: { ...provenance, resultKind: 'hardware-comparison' } };
    results[variant.id] = group;
    for (const config of configs) {
      const timeout = Math.floor(deadline - performance.now());
      if (signal?.aborted) throw Object.assign(new Error('Cancelled'), { statusCode: 499 });
      if (timeout <= 0) stopped = 'timeout';
      if (remaining <= 0) stopped = 'resource_limit';
      if (stopped) {
        failures.push({ variant: variant.id, config, type: stopped });
        continue;
      }
      let data;
      try {
        const { stdout, stderr } = await execute({ ...input, config, signal, timeout, maxOutputBytes: remaining });
        remaining -= Buffer.byteLength(stdout) + Buffer.byteLength(stderr);
        if (remaining < 0) throw { resourceLimit: true };
        data = JSON.parse(stdout);
      } catch (err) {
        // Failed processes can consume their entire output allowance. Stop the plan.
        stopped = err.cancelled ? 'cancelled' : err.timeout ? 'timeout' : err.resourceLimit ? 'resource_limit' : 'sandbox_error';
        failures.push({ variant: variant.id, config, type: stopped });
        continue;
      }
      if (!data?.levels || data.error || data.traceCompleteness?.endMarker !== true || data.traceCompleteness.countMismatch) {
        failures.push({ variant: variant.id, config, type: data?.error ? 'compile_error' : 'incomplete_trace' });
        continue;
      }
      decorate(data, { ...input, config, sandbox: true });
      group.configs[config] = data;
      const { levels, profile, events } = data;
      const estimate = data.summary ?? {};
      const cycles = estimate.estimatedCycles > 0 ? estimate.estimatedCycles : null;
      const eligible = !data.traceCompleteness.limitReached && input.sampleRate === 1 && data.events > 0;
      const row = { config, profile, events, primaryBottleneck: estimate.primaryBottleneck ?? 'unknown',
        estimatedCycles: cycles, confidence: estimate.confidence ?? 'unknown', topSource: estimate.topSource,
        bottleneckShare: estimate.bottleneckShare, hitRates: { l1d: (levels.l1d ?? levels.l1)?.hitRate,
          l2: levels.l2?.hitRate, l3: levels.l3?.hitRate } };
      group.summary.push(row);
      if (index === 0) baseline.set(config, eligible ? cycles : null);
      const base = baseline.get(config);
      const delta = eligible && cycles != null && base != null ? cycles - base : null;
      summary.push({ ...row, variant: variant.id, variantSpec: variant.spec, cycleDelta: delta,
        cycleDeltaPercent: base && delta != null ? delta / base : null });
    }
  }
  if (failures.length) caveats.push('Some runs failed or were skipped. See failures for each affected profile.');
  return experiment
    ? { source: 'variant-sources', baselineVariant: plans[0].id, variants: results, summary, provenance, failures }
    : { ...results.baseline, failures };
}
