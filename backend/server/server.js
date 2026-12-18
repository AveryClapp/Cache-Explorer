import express from 'express';
import cors from 'cors';
import { readFile } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createHash, randomUUID } from 'crypto';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import * as yaml from 'js-yaml';
import { checkSandboxAvailable } from './sandbox.js';
import { initDb, createShortUrl, getShortUrl, getDbStats, pruneShortUrls } from './db.js';
import { getCachedResult, cacheResult, startCachePruning } from './cache.js';
import { incCounter, recordDuration, getPrometheusMetrics, getHealthStatus } from './metrics.js';
import { discoverCompilers, getDefaultCompiler } from './compilers.js';
import { listHardwareProfiles, getHardwareProfile } from './hardwareProfiles.js';

import { prepareCompile, executeCompile, compileFlags, hardwareOptionError } from './services/compile.js';
import { runSandboxPlan } from './services/sandboxPlan.js';
import { CONFIG } from './config.js';
import { createErrorResponse } from './services/errorParser.js';
import { runProcess } from './services/processRunner.js';
import { createTempProject, cleanupTempProject, cleanupOrphanedTempDirs } from './services/tempProject.js';
import { workloadProcessErrorResponse } from './services/workloadErrors.js';
import { loadWorkloadHistory } from './services/workloadHistory.js';
import { deploymentSecurityFromEnv } from './services/deploymentMode.js';
import { applyHardwareLabTrust } from './services/hardwareLab.js';
import {
  normalizeEventLimit,
  parseConfigList,
  validateSharePayload,
  validateWorkPlan,
} from './services/requestValidation.js';
import { isAllowedClientOrigin, validateDirectBind } from './services/clientSecurity.js';
import {
  ConnectionResourceTracker,
  connectionResources,
  createHttpExecutionLimitMiddleware,
  createHttpRateLimitMiddleware,
  reserveGlobalExecution,
} from './middleware/resourceTracker.js';

// ============================================================================
// Helper Functions
// ============================================================================

function uniqueCaveats(caveats) {
  return [...new Set(caveats.filter(Boolean))];
}

function resultProvenance({
  config,
  sampleRate,
  eventLimit,
  fastMode,
  segmentCaching,
  prefetch,
  sandbox,
  cached = false,
}, existing = {}) {
  const profile = getHardwareProfile(config);
  const caveats = [
    'Cycles and bottlenecks are simulator estimates, not wall-clock measurements.',
  ];

  if (sampleRate > 1) {
    caveats.push(`Trace events were sampled at 1:${sampleRate}.`);
  }
  if (fastMode) {
    caveats.push('Fast mode disables detailed 3C miss classification.');
  }
  if (segmentCaching) {
    caveats.push('Segment caching may reuse repeated loop traces.');
  }

  return {
    ...existing,
    resultKind: 'simulated',
    executor: sandbox ? 'sandbox' : 'direct-dev',
    cached,
    hardwareProfile: {
      id: profile?.id || config,
      displayName: profile?.displayName || config,
      modelConfidence: profile?.modelConfidence || 'unknown',
      validationConfidence: profile?.validation?.confidence || profile?.modelConfidence || 'unknown',
    },
    fidelity: {
      ...existing.fidelity,
      trace: sampleRate > 1 ? 'sampled' : 'full',
      sampleRate,
      eventLimit,
      fastMode,
      cacheSegments: segmentCaching,
      prefetch: prefetch || 'none',
    },
    caveats: uniqueCaveats([...(existing.caveats || []), ...caveats]),
  };
}

function stripCacheState(result) {
  if (result && typeof result === 'object' && result.cacheState) {
    delete result.cacheState;
  }
  return result;
}

function mergeHardwareProfileDetails(catalogDetails, emittedDetails) {
  if (!catalogDetails && !emittedDetails) return undefined;
  return {
    ...catalogDetails,
    ...emittedDetails,
    cache: {
      ...catalogDetails?.cache,
      ...emittedDetails?.cache,
      levels: {
        ...catalogDetails?.cache?.levels,
        ...emittedDetails?.cache?.levels,
      },
    },
    tlb: {
      ...catalogDetails?.tlb,
      ...emittedDetails?.tlb,
    },
    prefetch: {
      ...catalogDetails?.prefetch,
      ...emittedDetails?.prefetch,
    },
    executionCore: {
      ...catalogDetails?.executionCore,
      ...emittedDetails?.executionCore,
    },
    memory: {
      ...catalogDetails?.memory,
      ...emittedDetails?.memory,
    },
    topology: {
      ...catalogDetails?.topology,
      ...emittedDetails?.topology,
    },
  };
}

function attachHardwareProfile(result, config) {
  if (!result || typeof result !== 'object') return result;
  const catalogProfile = getHardwareProfile(config);
  if (!catalogProfile) return result;

  const emittedProfile = result.profile || {};
  result.profile = {
    ...emittedProfile,
    ...catalogProfile,
    details: mergeHardwareProfileDetails(catalogProfile.details, emittedProfile.details),
  };
  return result;
}

function attachResultProvenance(result, options) {
  if (!result || typeof result !== 'object') return result;
  attachHardwareProfile(result, options.config);
  result.provenance = resultProvenance(options, result.provenance || {});
  const coverage = result.traceCompleteness;
  if (coverage?.endMarker === false || coverage?.countMismatch || coverage?.limitReached) {
    result.provenance.fidelity.trace = coverage.countMismatch || !coverage.endMarker ? 'incomplete' : 'limited';
  }
  if (result.summary && (result.provenance.fidelity.trace !== 'full' || !result.events)) {
    result.summary.confidence = 'low';
  }
  return applyHardwareLabTrust(result);
}

function aggregateProvenance(existing = {}, next) {
  return {
    ...existing,
    ...next,
    source: existing.source || next.source,
    toolchain: existing.toolchain || next.toolchain,
    fidelity: {
      ...existing.fidelity,
      ...next.fidelity,
    },
    caveats: uniqueCaveats([...(existing.caveats || []), ...(next.caveats || [])]),
  };
}

const RATE_LIMITED_HTTP_ROUTES = [
  { method: 'POST', pattern: /^\/compile$/ },
  { method: 'POST', pattern: /^\/compare$/ },
  { method: 'POST', pattern: /^\/experiment$/ },
  { method: 'POST', pattern: /^\/shorten$/ },
  { method: 'POST', pattern: /^\/api\/share$/ },
  { method: 'GET', pattern: /^\/api\/workloads\/verify$/ },
];

function isRateLimitedHttpRequest(req) {
  return RATE_LIMITED_HTTP_ROUTES.some(route =>
    route.method === req.method && route.pattern.test(req.path)
  );
}

function isExecutionHttpRequest(req) {
  return (
    (req.method === 'POST' && ['/compile', '/compare', '/experiment'].includes(req.path))
    || (req.method === 'GET' && req.path === '/api/workloads/verify')
  );
}

function httpError(status, message, type = 'validation_error') {
  const error = new Error(message);
  error.statusCode = status;
  error.type = type;
  return error;
}

function isStructuredVariant(variant) {
  return variant && typeof variant === 'object' && !Array.isArray(variant);
}

function normalizeStructuredVariant(variant) {
  if (variant.compiler) throw httpError(400, 'Select one compiler for the entire experiment');
  const invalid = hardwareOptionError(variant);
  if (invalid) throw httpError(400, invalid);
  const id = String(variant.id || variant.name || '').trim();
  if (!/^[A-Za-z0-9_.-]+$/.test(id)) {
    throw httpError(400, `Invalid variant id: ${id || '(empty)'}`);
  }

  const defines = Array.isArray(variant.defines)
    ? variant.defines.map(item => String(item).trim()).filter(Boolean)
    : [];
  for (const define of defines) {
    if (!/^[A-Za-z0-9_=,.-]+$/.test(define)) {
      throw httpError(400, `Invalid define for variant ${id}: ${define}`);
    }
  }

  const language = variant.language || undefined;
  if (language && language !== 'c' && language !== 'cpp') {
    throw httpError(422, 'Hardware experiment endpoint currently supports C and C++ inputs', 'unsupported');
  }

  const files = Array.isArray(variant.files) ? variant.files : undefined;
  if (files && files.length === 0) {
    throw httpError(400, `Variant ${id} files cannot be empty`);
  }
  if (files && files.length > 1) {
    throw httpError(422, 'Hardware experiment endpoint currently supports single-file C/C++ inputs', 'unsupported');
  }

  return {
    id,
    spec: defines.length > 0 ? `${id}:${defines.join(',')}` : id,
    defines,
    code: typeof variant.code === 'string' ? variant.code : undefined,
    files,
    language,
    optLevel: typeof variant.optLevel === 'string' ? variant.optLevel : undefined,
    prefetch: typeof variant.prefetch === 'string' ? variant.prefetch : undefined,
    limit: variant.limit === undefined ? undefined : normalizeEventLimit(variant.limit),
  };
}

function estimatedCyclesFromExperimentRow(row) {
  const value = row?.estimatedCycles;
  if (typeof value === 'number' && value > 0) return value;
  return null;
}

function topSourceFromExperimentRow(row) {
  const topSource = row?.topSource;
  if (!topSource || typeof topSource !== 'object') return undefined;
  if (!topSource.file || !topSource.line) return undefined;
  return {
    file: topSource.file,
    line: topSource.line,
    subsystem: topSource.subsystem,
  };
}

// Start periodic cleanup
setInterval(() => {
  cleanupOrphanedTempDirs({ maxAgeMs: CONFIG.cleanup.tempDirMaxAgeMs });
}, CONFIG.cleanup.orphanCheckIntervalMs);

const __dirname = dirname(fileURLToPath(import.meta.url));
const BACKEND_DIR = dirname(__dirname);
const CACHE_EXPLORE = join(BACKEND_DIR, 'scripts', 'cache-explore');

let deploymentSecurity = null;
let sandboxConfigured = false;
let sandboxAvailable = false;

async function initializeExecutionMode() {
  deploymentSecurity = deploymentSecurityFromEnv();
  const bindError = validateDirectBind({
    deploymentMode: deploymentSecurity.deploymentMode,
    host: CONFIG.server.host,
    allowNonLoopbackDirect: CONFIG.server.allowNonLoopbackDirect,
  });
  if (bindError) throw new Error(bindError);
  sandboxConfigured = deploymentSecurity.sandboxRequested;

  if (!sandboxConfigured) {
    console.log('Docker sandbox: DISABLED (local mode only)');
    return;
  }

  sandboxAvailable = await checkSandboxAvailable();
  if (sandboxAvailable) {
    console.log('Docker sandbox: ENABLED (secure mode)');
    return;
  }

  throw new Error('Sandbox requested but unavailable. Check the cache-explorer-sandbox:latest image and Docker daemon.');
}

function sandboxStatusSnapshot() {
  return {
    configured: sandboxConfigured,
    available: sandboxAvailable,
    mode: sandboxAvailable ? 'sandbox' : 'direct',
    publicMode: deploymentSecurity.deploymentMode,
    runner: sandboxAvailable ? 'docker' : 'direct',
    message: sandboxAvailable
      ? 'Docker sandbox is enabled and available.'
      : sandboxConfigured
        ? 'Docker sandbox was requested but is unavailable.'
        : 'Docker sandbox is disabled; direct execution is supported only for trusted local use.',
  };
}

// Error handling imported from ./services/errorParser.js

// ============================================================================
// Express App Setup
// ============================================================================

const app = express();
if (CONFIG.server.trustProxy) {
  app.set('trust proxy', 1);
}
const clientOriginAllowed = origin => isAllowedClientOrigin(
  origin,
  CONFIG.server.allowedOrigins,
  deploymentSecurity?.deploymentMode !== 'hosted',
);
app.use((req, res, next) => {
  if (!clientOriginAllowed(req.headers.origin)) {
    res.status(403).json({ type: 'forbidden_origin', message: 'Browser origin is not allowed' });
    return;
  }
  next();
});
app.use(cors({
  origin(origin, callback) {
    callback(null, clientOriginAllowed(origin));
  },
}));
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => {
  if (req.body?.hardwareLab !== undefined && req.path !== '/compile') {
    return res.status(400).json({ type: 'validation_error', error: 'Hardware Lab overrides are supported only by batch /compile.' });
  }
  next();
});
app.use(createHttpRateLimitMiddleware({ shouldLimit: isRateLimitedHttpRequest }));
app.use(createHttpExecutionLimitMiddleware({ shouldLimit: isExecutionHttpRequest }));

const server = createServer(app);
const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: CONFIG.memory.maxWebSocketPayload,
  verifyClient: ({ origin }) => clientOriginAllowed(origin),
});

// ============================================================================
// HTTP Endpoints
// ============================================================================

app.get('/profiles', (req, res) => {
  incCounter('requests', { type: 'profiles' });
  res.json({ profiles: listHardwareProfiles() });
});

app.get('/profiles/:id', (req, res) => {
  incCounter('requests', { type: 'profiles' });
  const profile = getHardwareProfile(req.params.id);
  if (!profile) {
    return res.status(404).json({
      type: 'not_found',
      message: `Unknown hardware profile: ${req.params.id}`,
    });
  }
  res.json(profile);
});

function compileFailure(err) {
  const message = err.message || 'Analysis failed';
  return err.details || { type: err.type || 'validation_error', error: message, message };
}

async function analyze(plan, signal, emit) {
  const result = await executeCompile(plan, { cli: CACHE_EXPLORE, signal, emit });
  return attachResultProvenance(result, plan.options);
}

app.post('/compile', async (req, res) => {
  const start = Date.now();
  incCounter('requests', { type: 'compile' });
  try {
    const plan = prepareCompile(req.body, sandboxAvailable);
    let cached;
    try {
      cached = getCachedResult(plan.cacheInputs);
    } catch { /* Analysis still works without persistent storage. */ }
    if (cached) {
      incCounter('cache_hits');
      return res.json(attachResultProvenance(cached, { ...plan.options, cached: true }));
    }
    incCounter('cache_misses');
    req.markExecutionStarted();
    const result = await analyze(plan, req.executionSignal);
    if (!req.executionSignal.aborted) {
      cacheResult(plan.cacheInputs, result);
      res.json(result);
    }
  } catch (err) {
    incCounter('errors', { type: 'compile' });
    if (!req.executionSignal.aborted) res.status(err.statusCode || 400).json(compileFailure(err));
  } finally {
    recordDuration('compilation_duration', (Date.now() - start) / 1000);
    req.finishExecution();
  }
});

async function respondSandboxPlan(req, res, configs, variants) {
  req.markExecutionStarted();
  try {
    const result = await runSandboxPlan(req.body, configs, variants, req.executionSignal,
      (data, options) => attachResultProvenance(stripCacheState(data), options));
    if (!result.summary.length) {
      const type = result.failures[0]?.type;
      return res.status(type === 'timeout' ? 504 : 422).json({
        type, message: 'No sandbox runs completed: ' + type, failures: result.failures,
      });
    }
    return res.json(result);
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      type: err.type || 'sandbox_error', message: err.statusCode ? err.message : 'Sandbox plan failed',
    });
  } finally {
    req.finishExecution();
  }
}

function experimentVariants(variants = ['baseline']) {
  const list = Array.isArray(variants) ? variants : [variants];
  if (!list.length) throw httpError(400, 'At least one variant is required');
  const structured = list.some(isStructuredVariant);
  if (structured && !list.every(isStructuredVariant)) {
    throw httpError(400, 'Structured experiment variants cannot be mixed with string variants');
  }
  const ids = new Set();
  return list.map(value => {
    if (!structured && (typeof value !== 'string' || !/^[A-Za-z0-9_.-]+(?::[A-Za-z0-9_=,.-]+)?$/.test(value))) {
      throw httpError(400, `Invalid variant spec: ${value}`);
    }
    const variant = structured ? normalizeStructuredVariant(value) : value;
    const id = structured ? variant.id : value.split(':')[0];
    if (ids.has(id) || id === '__proto__') throw httpError(400, 'Use unique variant names');
    ids.add(id);
    return variant;
  });
}

function comparisonPlan(body, experiment) {
  const invalid = hardwareOptionError(body, sandboxAvailable);
  if (invalid) throw httpError(400, invalid);
  const endpoint = experiment ? 'Hardware experiment' : 'Hardware comparison';
  if (sandboxAvailable && deploymentSecurity.deploymentMode === 'hosted') {
    throw httpError(501, endpoint + ' endpoint is not available in sandbox mode', 'unsupported');
  }
  const variants = experiment ? experimentVariants(body.variants) : undefined;
  const input = body.files ?? body.code;
  if (!input && !variants?.every(v => v.code || v.files)) {
    throw httpError(400, 'No code provided');
  }
  if (Array.isArray(input) && input.length > 1) {
    throw httpError(422, endpoint + ' endpoint currently supports single-file C/C++ inputs', 'unsupported');
  }
  if (!['c', 'cpp'].includes(body.language ?? 'c')) {
    throw httpError(422, endpoint + ' endpoint currently supports C and C++ inputs', 'unsupported');
  }
  const defaults = ['educational', experiment ? 'intel14' : 'intel', 'amd', 'apple'];
  const configs = parseConfigList(body.configs === undefined ? defaults : body.configs, listHardwareProfiles().map(p => p.id));
  if (!configs) throw httpError(400, 'Invalid config list');
  const planError = validateWorkPlan({ configs: configs.length, variants: variants?.length });
  if (planError) throw httpError(400, planError);
  return { configs, variants };
}

// A structured experiment can supply a different source and settings per row.
// Each trace is collected once, then replayed across all requested CPUs.
async function compareSource(req, configs, variant = {}, specs) {
  const body = req.body;
  const plan = prepareCompile({
    code: variant.files ?? variant.code ?? body.files ?? body.code,
    language: variant.language ?? body.language, optLevel: variant.optLevel ?? body.optLevel,
    limit: variant.limit ?? body.limit, prefetch: variant.prefetch ?? body.prefetch,
    sample: body.sample, fast: body.fast, cacheSegments: body.cacheSegments,
    compiler: body.compiler, defines: body.defines, timeout: body.timeout,
  }, false);
  const { mainFile, tempDir } = await createTempProject(plan.input, plan.options.language);
  try {
    const args = [specs ? 'experiment' : 'compare', mainFile, '--configs', configs.join(','), plan.options.optLevel, '--json'];
    for (const spec of specs ?? []) args.push('--variant', spec);
    args.push(...compileFlags(plan, variant.defines));
    const result = await runProcess(CACHE_EXPLORE, args, {
      timeout: plan.timeout, maxOutputBuffer: CONFIG.memory.maxOutputBuffer, mainFile, signal: req.executionSignal,
    });
    const json = JSON.parse(result.stdout);
    const groups = specs ? Object.values(json.variants) : [json];
    for (const group of groups) {
      for (const [config, data] of Object.entries(group.configs ?? {})) {
        attachResultProvenance(stripCacheState(data), { ...plan.options, config });
      }
    }
    return json;
  } finally {
    await cleanupTempProject(tempDir);
  }
}

async function compareVariants(req, configs, variants) {
  const results = {};
  const summary = [];
  const baseline = new Map();
  for (const [index, variant] of variants.entries()) {
    const group = await compareSource(req, configs, variant);
    results[variant.id] = group;
    for (const row of group.summary || []) {
      const { config } = row;
      const cycles = estimatedCyclesFromExperimentRow(row);
      const fidelity = group.configs?.[config]?.provenance?.fidelity;
      const comparable = fidelity?.trace === 'full' && !fidelity.cacheSegments && row.events > 0;
      if (index === 0) baseline.set(config, comparable ? cycles : null);
      const base = baseline.get(config);
      const delta = comparable && cycles && base ? cycles - base : null;
      summary.push({
        ...row, variant: variant.id, variantSpec: variant.spec, estimatedCycles: cycles,
        cycleDelta: delta, cycleDeltaPercent: delta !== null ? delta / base : null,
        topSource: topSourceFromExperimentRow(row),
      });
    }
  }
  return { source: 'variant-sources', baselineVariant: variants[0].id, summary, variants: results };
}

app.post(['/compare', '/experiment'], async (req, res) => {
  const start = Date.now();
  const experiment = req.path === '/experiment';
  const type = experiment ? 'experiment' : 'compare';
  incCounter('requests', { type });
  let plan;
  try {
    plan = comparisonPlan(req.body || {}, experiment);
  } catch (err) {
    return res.status(err.statusCode || 400).json(compileFailure(err));
  }
  const { configs, variants } = plan;
  if (sandboxAvailable) return respondSandboxPlan(req, res, configs, variants);

  req.markExecutionStarted();
  try {
    const structured = isStructuredVariant(variants?.[0]);
    const json = structured ? await compareVariants(req, configs, variants)
      : await compareSource(req, configs, undefined, variants);
    const groups = experiment ? Object.values(json.variants) : [json];
    const rows = groups.flatMap(group => Object.values(group.configs ?? {}));
    const traces = rows.map(row => row?.provenance?.fidelity?.trace);
    const { sample = 1, fast, cacheSegments } = req.body;
    const limits = [...new Set(rows.map(row => row?.provenance?.fidelity?.eventLimit).filter(Number.isFinite))];
    const policies = new Set(rows.map(row => row?.provenance?.fidelity?.prefetch).filter(Boolean));
    const trace = !rows.length || traces.some(t => !t || t === 'incomplete') ? 'incomplete'
      : traces.includes('limited') ? 'limited' : sample > 1 ? 'sampled' : 'full';
    json.provenance = aggregateProvenance(json.provenance, {
      resultKind: experiment ? 'hardware-experiment' : 'hardware-comparison',
      executor: 'direct-dev', configs,
      ...(experiment && { variants: variants.map(v => v.spec ?? v) }),
      fidelity: {
        trace, sampleRate: sample, eventLimit: limits.length === 1 ? limits[0] : undefined,
        ...(limits.length > 1 && { eventLimits: limits }),
        fastMode: fast === true, cacheSegments: cacheSegments === true,
        prefetch: policies.size > 1 ? 'mixed' : [...policies][0],
      },
      caveats: [experiment
        ? 'Variant deltas compare simulator estimates relative to the first variant for each hardware profile.'
        : 'Each profile replays the same traced program through simulator models.'],
    });
    res.json(json);
  } catch (err) {
    incCounter('errors', { type });
    if (!req.executionSignal.aborted) {
      res.status(err.statusCode || 400).json(err.statusCode ? compileFailure(err) : createErrorResponse(err, err.mainFile));
    }
  } finally {
    recordDuration('compilation_duration', (Date.now() - start) / 1000);
    req.finishExecution();
  }
});

app.get('/health', (req, res) => {
  const health = getHealthStatus();
  const sandboxStatus = sandboxStatusSnapshot();
  res.json({
    ...health,
    sandbox: sandboxStatus.available ? 'enabled' : 'disabled',
    mode: sandboxStatus.publicMode,
    sandboxStatus,
    config: {
      timeouts: CONFIG.timeouts,
      rateLimit: CONFIG.rateLimit
    }
  });
});

app.get('/sandbox-status', (req, res) => {
  res.json(sandboxStatusSnapshot());
});

// Prometheus metrics endpoint
app.get('/metrics', (req, res) => {
  res.set('Content-Type', 'text/plain; version=0.0.4');
  res.send(getPrometheusMetrics());
});

// Compiler discovery endpoint
app.get('/api/compilers', (req, res) => {
  if (sandboxAvailable) {
    return res.json({ compilers: [{ id: 'sandbox-default', name: 'Sandbox compiler' }], default: 'sandbox-default' });
  }
  try {
    const compilers = discoverCompilers();
    res.json({
      compilers,
      default: getDefaultCompiler()?.id || 'clang-21'
    });
  } catch (err) {
    console.error('Failed to discover compilers:', err);
    res.status(500).json({ error: 'Failed to discover compilers' });
  }
});

app.get('/api/workloads', async (req, res) => {
  incCounter('requests', { type: 'workloads' });
  try {
    const args = ['workloads', '--json'];
    if (req.query.includeStress === '1' || req.query.includeStress === 'true') {
      args.push('--include-stress');
    }
    const result = await runProcess(CACHE_EXPLORE, args, {
      timeout: CONFIG.timeouts.compilation,
      maxOutputBuffer: CONFIG.memory.maxOutputBuffer,
    });
    const catalog = JSON.parse(result.stdout.trim());
    // Serve exactly the checked-in files identified by the workload CLI.
    for (const workload of catalog.workloads) {
      workload.sources = {};
      for (const [path, identity] of Object.entries(workload.identity.sourceFiles)) {
        if (!/^examples\/[a-zA-Z0-9_.-]+\.(c|cpp)$/.test(path)) throw new Error('Invalid workload path');
        const code = await readFile(join(BACKEND_DIR, '..', path), 'utf8');
        if (createHash('sha256').update(code).digest('hex') !== identity.sha256) {
          throw new Error('Workload source changed during load');
        }
        workload.sources[path] = code;
      }
    }
    res.json(catalog);
  } catch (err) {
    console.error('Failed to list workloads:', err);
    incCounter('errors', { type: 'workloads' });
    res.status(500).json(workloadProcessErrorResponse(err, 'Failed to list workloads'));
  }
});

app.get('/api/workloads/history', async (req, res) => {
  incCounter('requests', { type: 'workloads_history' });

  try {
    res.json(await loadWorkloadHistory({
      summaryPath: CONFIG.workloads.historySummaryPath,
      dashboardBaseUrl: CONFIG.workloads.dashboardBaseUrl,
      timeoutMs: CONFIG.workloads.historyFetchTimeoutMs,
    }));
  } catch (err) {
    console.error('Failed to load workload history:', err);
    incCounter('errors', { type: 'workloads_history' });
    res.status(502).json({
      error: 'Failed to load workload history',
      message: err instanceof Error ? err.message : 'Failed to load workload history',
      type: err?.name === 'AbortError' ? 'timeout' : 'workload_history_error',
      timeout: err?.name === 'AbortError' || undefined,
    });
  }
});

app.get('/api/workloads/verify', async (req, res) => {
  incCounter('requests', { type: 'workloads_verify' });
  req.markExecutionStarted();
  try {
    const args = ['workloads', '--verify', '--json'];
    const requestedVariantTimeoutMs = Number.parseInt(req.query.variantTimeoutMs, 10);
    const variantTimeoutMs = Number.isFinite(requestedVariantTimeoutMs) && requestedVariantTimeoutMs >= 0
      ? Math.min(requestedVariantTimeoutMs, CONFIG.timeouts.max)
      : CONFIG.workloads.variantTimeoutMs;
    args.push('--variant-timeout-ms', String(variantTimeoutMs));
    if (req.query.includeStress === '1' || req.query.includeStress === 'true') {
      args.push('--include-stress');
    }
    const result = await runProcess(CACHE_EXPLORE, args, {
      timeout: CONFIG.timeouts.max,
      maxOutputBuffer: CONFIG.memory.maxOutputBuffer,
      signal: req.executionSignal,
    });
    res.json(JSON.parse(result.stdout.trim()));
  } catch (err) {
    console.error('Failed to verify workloads', { exitCode: Number.isInteger(err?.exitCode) ? err.exitCode : null });
    incCounter('errors', { type: 'workloads_verify' });
    res.status(500).json(workloadProcessErrorResponse(err, 'Failed to verify workloads'));
  } finally {
    req.finishExecution();
  }
});

// ============================================================================
// Link Shortener (SQLite-backed)
// ============================================================================

function dbUnavailableResponse(res) {
  return res.status(503).json({
    error: 'Persistence unavailable',
    message: 'Database-backed sharing is unavailable in this server process'
  });
}

function logShareError(action, err) {
  if (err.code === 'DB_UNAVAILABLE') {
    console.warn(`${action}: database unavailable`);
    return;
  }

  console.error(`${action}:`, err);
}

// Create short link
app.post('/shorten', (req, res) => {
  incCounter('requests', { type: 'share' });
  const { state } = req.body;
  if (!state) {
    return res.status(400).json({ error: 'No state provided' });
  }
  const payloadError = validateSharePayload(state);
  if (payloadError) {
    return res.status(413).json({ error: payloadError, type: 'payload_too_large' });
  }

  try {
    const code = createShortUrl(state);
    pruneShortUrls(
      CONFIG.persistence.maxShareEntries,
      CONFIG.persistence.shareMaxAgeDays,
      CONFIG.persistence.maxShareTotalBytes,
    );
    res.json({ id: code, url: `/s/${code}` });
  } catch (err) {
    logShareError('Failed to create short URL', err);
    incCounter('errors', { type: 'share' });
    if (err.code === 'DB_UNAVAILABLE') {
      return dbUnavailableResponse(res);
    }
    res.status(500).json({ error: 'Failed to create short URL' });
  }
});

// Retrieve short link
app.get('/s/:id', (req, res) => {
  const { id } = req.params;

  try {
    const data = getShortUrl(id, CONFIG.persistence.shareMaxAgeDays);
    if (!data) {
      return res.status(404).json({ error: 'Link not found' });
    }
    res.json({ state: data });
  } catch (err) {
    logShareError('Failed to retrieve short URL', err);
    if (err.code === 'DB_UNAVAILABLE') {
      return dbUnavailableResponse(res);
    }
    res.status(500).json({ error: 'Failed to retrieve link' });
  }
});

// API endpoint for sharing (alternative route)
app.post('/api/share', (req, res) => {
  incCounter('requests', { type: 'share' });
  const { data } = req.body;
  if (!data) {
    return res.status(400).json({ error: 'No data provided' });
  }
  const payloadError = validateSharePayload(data);
  if (payloadError) {
    return res.status(413).json({ error: payloadError, type: 'payload_too_large' });
  }

  try {
    const code = createShortUrl(data);
    pruneShortUrls(
      CONFIG.persistence.maxShareEntries,
      CONFIG.persistence.shareMaxAgeDays,
      CONFIG.persistence.maxShareTotalBytes,
    );
    res.json({ code, url: `/s/${code}` });
  } catch (err) {
    logShareError('Failed to create short URL', err);
    incCounter('errors', { type: 'share' });
    if (err.code === 'DB_UNAVAILABLE') {
      return dbUnavailableResponse(res);
    }
    res.status(500).json({ error: 'Failed to create short URL' });
  }
});

app.get('/api/s/:code', (req, res) => {
  const { code } = req.params;

  try {
    const data = getShortUrl(code, CONFIG.persistence.shareMaxAgeDays);
    if (!data) {
      return res.status(404).json({ error: 'Not found' });
    }
    res.json({ data });
  } catch (err) {
    logShareError('Failed to retrieve short URL', err);
    if (err.code === 'DB_UNAVAILABLE') {
      return dbUnavailableResponse(res);
    }
    res.status(500).json({ error: 'Failed to retrieve' });
  }
});

// ============================================================================
// OpenAPI Documentation Endpoints
// ============================================================================

// Cache the OpenAPI spec to avoid reading from disk on every request
let openApiSpecCache = null;
let openApiJsonCache = null;

async function loadOpenApiSpec() {
  if (!openApiSpecCache) {
    const specPath = join(__dirname, 'openapi.yaml');
    openApiSpecCache = await readFile(specPath, 'utf-8');
    openApiJsonCache = yaml.load(openApiSpecCache);
  }
  return { yaml: openApiSpecCache, json: openApiJsonCache };
}

// Serve OpenAPI spec as YAML
app.get('/api/docs', async (req, res) => {
  try {
    const { yaml: specYaml } = await loadOpenApiSpec();
    res.set('Content-Type', 'text/yaml');
    res.send(specYaml);
  } catch (err) {
    console.error('Failed to load OpenAPI spec:', err);
    res.status(500).json({ error: 'Failed to load API documentation' });
  }
});

// Serve OpenAPI spec as JSON
app.get('/api/docs.json', async (req, res) => {
  try {
    const { json: specJson } = await loadOpenApiSpec();
    res.json(specJson);
  } catch (err) {
    console.error('Failed to load OpenAPI spec:', err);
    res.status(500).json({ error: 'Failed to load API documentation' });
  }
});

// ============================================================================
// WebSocket Handler
// ============================================================================

wss.on('connection', (ws) => {
  if (wss.clients.size > CONFIG.rateLimit.maxWebSocketConnections) {
    ws.close(1013, 'Server connection capacity reached');
    return;
  }
  const connectionId = randomUUID();
  const tracker = new ConnectionResourceTracker(connectionId);
  connectionResources.set(connectionId, tracker);

  console.log(`WebSocket client connected: ${connectionId}`);

  // Set up heartbeat to detect dead connections
  let isAlive = true;
  ws.on('pong', () => { isAlive = true; });

  tracker.heartbeatInterval = setInterval(() => {
    if (!isAlive) {
      console.log(`Client ${connectionId} appears dead, terminating`);
      ws.terminate();
      return;
    }
    isAlive = false;
    try {
      ws.ping();
    } catch {
      // Connection already dead
    }
  }, CONFIG.timeouts.heartbeat);

  // Send connection info
  ws.send(JSON.stringify({
    type: 'connected',
    connectionId,
    config: {
      maxTimeout: CONFIG.timeouts.max,
      defaultTimeout: CONFIG.timeouts.default,
      rateLimit: CONFIG.rateLimit.maxRequestsPerMinute
    }
  }));

  ws.on('message', async (message) => {
    let data;
    try {
      data = JSON.parse(message);
    } catch {
      ws.send(JSON.stringify({ type: 'error', error: 'Invalid JSON' }));
      return;
    }

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      ws.send(JSON.stringify({ type: 'error', error: 'Expected a compilation request' }));
      return;
    }
    if (data.hardwareLab !== undefined) {
      ws.send(JSON.stringify({ type: 'error', error: 'Hardware Lab requires batch /compile, not streaming.' }));
      return;
    }
    if (data.type === 'cancel') {
      tracker.cancel();
      ws.send(JSON.stringify({ type: 'cancelled' }));
      return;
    }

    // Rate limiting check
    if (!tracker.checkRateLimit()) {
      ws.send(JSON.stringify({
        type: 'error',
        error: 'Rate limit exceeded',
        suggestion: `Maximum ${CONFIG.rateLimit.maxRequestsPerMinute} requests per minute`,
        retryAfter: Math.ceil(CONFIG.rateLimit.windowMs / 1000)
      }));
      return;
    }

    // Concurrent process limit check
    if (!tracker.canStartProcess()) {
      ws.send(JSON.stringify({
        type: 'error',
        error: 'Too many concurrent processes',
        suggestion: 'Wait for current processes to complete'
      }));
      return;
    }

    const releaseExecution = reserveGlobalExecution();
    if (!releaseExecution) {
      ws.send(JSON.stringify({
        type: 'error',
        error: 'Analysis capacity is full',
        suggestion: 'Retry shortly'
      }));
      return;
    }

    const controller = new AbortController();
    const untrack = tracker.addAbortController(controller);
    const send = message => {
      if (!controller.signal.aborted && ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
    };
    try {
      const plan = prepareCompile(data, sandboxAvailable);
      const result = await analyze(plan, controller.signal, send);
      send({ type: 'status', stage: 'done' });
      send({ type: 'result', data: result });
    } catch (err) {
      const failure = compileFailure(err);
      send({ ...failure, errorType: failure.type, type: 'error' });
    } finally {
      untrack();
      releaseExecution();
    }
  });

  ws.on('close', async () => {
    console.log(`WebSocket client disconnected: ${connectionId}`);

    // Cleanup all resources for this connection
    await tracker.cleanup();
    connectionResources.delete(connectionId);
  });

  ws.on('error', async (err) => {
    console.error(`WebSocket error for ${connectionId}:`, err.message);
    await tracker.cleanup();
    connectionResources.delete(connectionId);
  });
});

// ============================================================================
// Server Startup
// ============================================================================

async function startServer() {
  await initializeExecutionMode();

  try {
    initDb();
    pruneShortUrls(
      CONFIG.persistence.maxShareEntries,
      CONFIG.persistence.shareMaxAgeDays,
      CONFIG.persistence.maxShareTotalBytes,
    );
    startCachePruning();
    console.log('Database and cache initialized');
  } catch (err) {
    console.warn('Database initialization failed, running without persistence:', err.message);
  }

  server.listen(CONFIG.server.port, CONFIG.server.host, () => {
    console.log(`Hardware Explorer Preview server running on http://${CONFIG.server.host}:${CONFIG.server.port}`);
    console.log(`WebSocket available at ws://${CONFIG.server.host}:${CONFIG.server.port}/ws`);
    console.log(`Deployment: ${deploymentSecurity.deploymentMode}; timeout=${CONFIG.timeouts.default}ms (max ${CONFIG.timeouts.max}ms), rate=${CONFIG.rateLimit.maxRequestsPerMinute}/min`);
  });
}

startServer().catch(err => {
  console.error(`Server startup refused: ${err.message}`);
  process.exit(1);
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('Received SIGTERM, shutting down gracefully...');

  // Cleanup all connections
  for (const [id, tracker] of connectionResources) {
    await tracker.cleanup();
  }
  connectionResources.clear();

  // Close server
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });

  // Force close after 10 seconds
  setTimeout(() => {
    console.log('Forcing shutdown');
    process.exit(1);
  }, 10000);
});

process.on('SIGINT', async () => {
  console.log('Received SIGINT, shutting down...');

  for (const [id, tracker] of connectionResources) {
    await tracker.cleanup();
  }

  process.exit(0);
});
