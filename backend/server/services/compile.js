import { getCompiler } from '../compilers.js';
import { CONFIG } from '../config.js';
import { getHardwareProfile } from '../hardwareProfiles.js';
import { sandboxResultError } from './sandboxResult.js';
import { runInSandbox, parseSandboxError, sandboxImageId } from '../sandbox.js';
import { createErrorResponse } from './errorParser.js';
import { hardwareLabArgs, validateHardwareLabRequest } from './hardwareLab.js';
import { runProcess } from './processRunner.js';
import { normalizeEventLimit, normalizeRequestTimeout, sandboxSource } from './requestValidation.js';
import { createTempProject, cleanupTempProject } from './tempProject.js';

const PREFETCH = new Set(['preset', 'none', 'next', 'next-line', 'stream', 'stride', 'adaptive', 'intel']);
const CACHE_OPTIONS = {
  l1Size: '--l1-size', l1Assoc: '--l1-assoc', lineSize: '--l1-line',
  l2Size: '--l2-size', l2Assoc: '--l2-assoc', l3Size: '--l3-size', l3Assoc: '--l3-assoc',
};

export function hardwareOptionError({ config, prefetch, sample = 1, limit, optLevel, compiler }, sandbox = false) {
  if (normalizeEventLimit(limit) === null) return 'Invalid event limit';
  if (!Number.isSafeInteger(sample) || sample < 1 || sample > 1000000) return 'Invalid sample rate';
  if (config !== undefined && config !== 'custom' && !getHardwareProfile(config)) return 'Unknown CPU profile';
  if (prefetch !== undefined && !PREFETCH.has(prefetch)) return 'Unknown prefetch policy';
  if (optLevel !== undefined && !['-O0', '-O1', '-O2', '-O3', '-Os', '-Oz'].includes(optLevel)) return 'Invalid optimization level';
  if (compiler && sandbox && compiler !== 'sandbox-default') return 'Sandbox runs use the compiler supplied by the image';
  if (compiler && !sandbox && getCompiler(compiler)?.id !== compiler) return 'Unknown compiler';
  return null;
}

function fail(message, statusCode = 400, type = 'validation_error') {
  throw Object.assign(new Error(message), { statusCode, type });
}

// Both transports use one immutable description for execution, cache identity and evidence.
export function prepareCompile(body, sandbox) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('Expected a compilation request');
  const invalid = hardwareOptionError(body, sandbox);
  if (invalid) fail(invalid);
  const { config = 'educational', language = 'c', optLevel = '-O0', defines = [], customConfig } = body;
  const input = body.files ?? body.code;
  if (!['c', 'cpp', 'zig', 'rust'].includes(language)) fail('Unsupported source language');
  if (Array.isArray(input)) {
    if (!input.length || input.some(f => typeof f?.code !== 'string' || !f.name || typeof f.name !== 'string')) {
      fail('Expected source files with names and code');
    }
  } else if (typeof input !== 'string' || !input.trim()) fail('No code provided');
  if (!Array.isArray(defines) || defines.some(d => typeof d?.name !== 'string' || !/^[A-Za-z_]\w*$/.test(d.name) ||
      (d.value !== undefined && !['number', 'string'].includes(typeof d.value)))) fail('Invalid preprocessor definitions');
  const hardwareLab = validateHardwareLabRequest(body, sandbox);
  if (Object.keys(hardwareLab).length && !getHardwareProfile(config)) fail('Hardware Lab requires a known hardware profile.');
  const cacheArgs = [];
  if (customConfig != null) {
    if (config !== 'custom' || typeof customConfig !== 'object' || Array.isArray(customConfig)) fail('Expected a custom cache configuration');
    for (const [key, value] of Object.entries(customConfig)) {
      if (!Object.hasOwn(CACHE_OPTIONS, key) || !Number.isSafeInteger(value) || value < (key === 'l3Size' ? 0 : 1)) {
        fail('Invalid custom cache field: ' + key);
      }
      cacheArgs.push(CACHE_OPTIONS[key], String(value));
    }
  }
  const code = sandbox ? sandboxSource(input) : null;
  if (sandbox && code === null) fail('Sandbox execution requires one nonempty source file', 422, 'unsupported');
  if (sandbox && language === 'rust') fail('Rust is unavailable in the sandbox', 422, 'unsupported');
  const options = {
    config, language, optLevel, prefetch: body.prefetch ?? 'none', sampleRate: body.sample ?? 1,
    eventLimit: normalizeEventLimit(body.limit), fastMode: body.fast === true, segmentCaching: body.cacheSegments === true,
    sandbox, ...(sandbox && { sandboxImageId: sandboxImageId() }),
  };
  const compiler = !sandbox && body.compiler ? getCompiler(body.compiler) : null;
  const cacheInputs = {
    ...options, files: Array.isArray(input) ? input : [{ name: 'main', code: input, language }],
    defines, customConfig, hardwareLab, compiler: compiler?.id, executor: sandbox ? 'sandbox' : 'direct',
  };
  return { input, code, options, cacheInputs, cacheArgs, compiler, timeout: normalizeRequestTimeout(body.timeout) };
}

function argumentsFor(plan, { mainFile, tempDir }) {
  const { config, optLevel } = plan.options;
  const args = [mainFile, '--config', config, optLevel, '--json', ...hardwareLabArgs(plan.cacheInputs.hardwareLab)];
  if (Array.isArray(plan.input) && plan.input.length > 1) args.push('--multi-file', '-I', tempDir);
  return args.concat(plan.cacheArgs, compileFlags(plan));
}

export function compileFlags(plan, extraDefines = []) {
  const { prefetch, sampleRate, eventLimit, fastMode, segmentCaching } = plan.options;
  const args = [];
  for (const { name, value } of plan.cacheInputs.defines) {
    args.push('-D', value === undefined || value === '' ? name : name + '=' + value);
  }
  for (const define of extraDefines) args.push('-D', define);
  if (prefetch !== 'preset') args.push('--prefetch', prefetch, '--prefetch-degree', '2');
  if (plan.compiler) args.push('--compiler', plan.compiler.path);
  args.push('--sample', String(sampleRate), '--limit', String(eventLimit));
  if (fastMode) args.push('--fast');
  if (segmentCaching) args.push('--cache-segments');
  return args;
}

function progressReader(emit) {
  let pending = '';
  return chunk => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    if (pending.length > CONFIG.memory.maxOutputBuffer) {
      lines.push(pending);
      pending = '';
    }
    let diagnostics = '';
    for (const line of lines) {
      if (line.startsWith('{"type":"progress"')) {
        try {
          const { eventsProcessed, eventsTotal } = JSON.parse(line);
          emit({ type: 'progress', eventsProcessed, eventsTotal });
        } catch { /* Incomplete progress must not suppress the final result. */ }
      } else if (line.startsWith('[') && /Compiling|Running|Simulating/.test(line)) {
        emit({ type: 'status', stage: line.includes('Compiling') ? 'compiling' : line.includes('Running') ? 'running' : 'processing' });
      } else diagnostics += line + '\n';
    }
    return diagnostics;
  };
}

export async function executeCompile(plan, { cli, signal, emit = () => {}, direct = runProcess, isolated = runInSandbox }) {
  const { options, timeout } = plan;
  let project;
  let partialResults;
  try {
    signal?.throwIfAborted();
    let output;
    if (options.sandbox) {
      output = await isolated({
        ...options, code: plan.code, defines: plan.cacheInputs.defines, cacheArgs: plan.cacheArgs,
        timeout, signal, onProgress: progress => emit({ type: 'status', ...progress }),
      });
    } else {
      emit({ type: 'status', stage: 'preparing' });
      project = await createTempProject(plan.input, options.language);
      signal?.throwIfAborted();
      emit({ type: 'status', stage: 'compiling' });
      output = await direct(cli, argumentsFor(plan, project), {
        timeout, signal, mainFile: project.mainFile, maxOutputBuffer: CONFIG.memory.maxOutputBuffer,
        transformStderr: progressReader(message => {
          if (message.type === 'progress') partialResults = message;
          emit(message);
        }),
      });
    }
    signal?.throwIfAborted();
    let result;
    try { result = JSON.parse(output.stdout); } catch { /* handled below */ }
    if (result?.error) throw { ...output, stderr: result.raw || output.stderr };
    if (!result?.levels) fail('No valid simulation result received', 502, 'server_error');
    const failure = options.sandbox && sandboxResultError(result, options);
    if (failure) fail('Sandbox result did not match the requested run', 502, failure);
    // Retain small local grids only. Bulk comparisons and sandbox responses stay compact.
    const cores = result.cacheState?.l1d;
    if (options.sandbox || options.segmentCaching || !Array.isArray(cores) || !cores.length || cores.length > 32 ||
        cores.some(c => !Number.isInteger(c?.sets) || c.sets <= 0 || !Number.isInteger(c.ways) ||
          c.ways <= 0 || !Array.isArray(c.lines) || c.lines.length !== c.sets * c.ways) ||
        cores.reduce((n, c) => n + c.lines.length, 0) > 4096) delete result.cacheState;
    return result;
  } catch (err) {
    if (signal?.aborted || err.statusCode) throw err;
    const details = options.sandbox ? parseSandboxError(err) : createErrorResponse(err, project?.mainFile, {
      includePartialResults: true, partialResults,
    });
    throw Object.assign(new Error(details.message || 'Analysis failed'), { statusCode: 400, details });
  } finally {
    if (project) await cleanupTempProject(project.tempDir);
  }
}
