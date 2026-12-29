/**
 * Docker Sandbox Service
 *
 * Provides secure execution of user code inside Docker containers with:
 * - Resource limits (CPU, memory, time)
 * - Network isolation
 * - Filesystem isolation
 * - Docker's maintained default seccomp system call filtering
 */

import { execFile, spawn } from 'child_process';
import fs, { chmod, writeFile, mkdir } from 'fs/promises';
import { promisify } from 'node:util';
import { randomUUID } from 'crypto';
import { join } from 'path';
import { CONFIG } from './config.js';

// Sandbox configuration
const SANDBOX_CONFIG = {
  image: 'cache-explorer-sandbox:latest',
  // Resource limits
  memoryLimit: '512m',           // Enough for the modeled last-level cache and LLVM
  cpuQuota: 100000,              // 1 full CPU (100000/100000)
  pidLimit: 50,                  // Max processes
  timeout: 45000,                // Max execution time (ms) - compilation + execution + simulation
};

const exec = promisify(execFile);
const dockerTimeout = 2000;
const removalAttempts = 2;
// One create, two passes of rm + ps, then a margin for filesystem cleanup.
export const shutdownTimeout = dockerTimeout * (1 + 2 * 2 * removalAttempts) + 3000;
const docker = args => exec('docker', args, { timeout: dockerTimeout, killSignal: 'SIGKILL', maxBuffer: 4096 });
let imageId;
const pendingCleanup = new Set();
// Failed directories keep a single in-flight retry. Ordinary successful
// deletions must not close admission to independent jobs.
const pendingSources = new Map();
async function removeSource(dir) {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 2 });
    pendingSources.delete(dir);
  } catch {
    pendingSources.set(dir, null);
    throw unavailable('Sandbox source cleanup failed');
  }
}
const stopping = new Set();
// An empty listing alone cannot disprove a delayed, unacknowledged create.
const unconfirmedCreates = new Set();
const runnerId = process.env.HARDWARE_EXPLORER_RUNNER_ID || 'default';
const ownerLabel = 'org.hardware-explorer.sandbox=' + runnerId;
export const sandboxImageId = () => imageId;
export const cleanupPending = () => pendingSources.size > 0 || stopping.size > 0 || pendingCleanup.size > 0;
const unavailable = message => Object.assign(new Error(message), { statusCode: 503, type: 'sandbox_unavailable' });

// Fail closed on a previous instance's live containers. Never remove a sibling
// runner's work on startup. Docker --rm clears exited jobs automatically.
export async function verifyRunnerIdle(run = docker, afterReplay = false) {
  if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(runnerId)) {
    throw unavailable('Invalid sandbox runner identity');
  }
  // Successful --rm jobs can still appear briefly after the attach client exits.
  // Only allow that grace period immediately after our own readiness replay.
  for (const delay of afterReplay ? [0, 50, 150, 300] : [0]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    const { stdout } = await run(['ps', '-aq', '--filter', 'label=' + ownerLabel]);
    if (!stdout.trim()) return;
  }
  throw unavailable('Outstanding sandbox jobs. Confirm cleanup before restarting.');
}

const removals = new Map();
export function confirmRemoval(name, run = docker) {
  if (!removals.has(name)) {
    removals.set(name, removeContainer(name, run).finally(() => removals.delete(name)));
  }
  return removals.get(name);
}

// Cleanup has its own bounded deadline. Never add those retries to a new job.
export function retryCleanup(run = docker) {
  for (const [dir, attempt] of pendingSources) {
    if (!attempt) pendingSources.set(dir, removeSource(dir));
  }
  return Promise.allSettled([
    ...Array.from(pendingCleanup, name => confirmRemoval(name, run)),
    ...pendingSources.values(),
  ]);
}

export function checkAdmission() {
  if (!cleanupPending()) return;
  retryCleanup();
  throw unavailable('Sandbox cleanup unavailable');
}

// Refuse further work when the daemon cannot confirm that cancelled runs are gone.
async function removeContainer(name, run) {
  pendingCleanup.add(name);
  for (let attempt = 0; attempt < removalAttempts; attempt++) {
    try {
      await run(['rm', '-f', name]);
    } catch {
      // --rm can race cancellation. Check absence independently of the error message.
      try {
        const filter = /^[0-9a-f]{64}$/.test(name) ? 'id=' + name : 'name=^/' + name + '$';
        const { stdout } = await run(['ps', '-aq', '--filter', filter]);
        if (stdout.trim() || unconfirmedCreates.has(name)) continue;
      } catch { continue; }
    }
    unconfirmedCreates.delete(name);
    pendingCleanup.delete(name);
    return;
  }
  console.error('Cannot confirm sandbox removal', name);
  throw unavailable('Sandbox cleanup unavailable');
}

// A bounded probe is shared across concurrent health and execution requests.
let probe;
let nextProbe = 0;
export function checkSandboxAvailable(run = docker) {
  if (!probe || performance.now() >= nextProbe) {
    nextProbe = Infinity;
    probe = inspectImage(run).finally(() => { nextProbe = performance.now() + 2000; });
  }
  return probe;
}

async function inspectImage(run) {
  try {
    const { stdout } = await run(['image', 'inspect', '--format', '{{.Id}}',
      imageId ?? process.env.HARDWARE_EXPLORER_SANDBOX_IMAGE ?? SANDBOX_CONFIG.image]);
    if (!/^sha256:[a-f0-9]{64}$/.test(stdout.trim())) return false;
    imageId ??= stdout.trim(); // Never follow a retagged image while serving.
    return imageId === stdout.trim();
  } catch { return false; }
}

/**
 * Run code in sandboxed Docker container
 *
 * @param {Object} options
 * @param {string} options.code - Source code to compile and run
 * @param {string} options.language - 'c' | 'cpp' | 'zig'
 * @param {string} options.config - Cache configuration name
 * @param {string} options.optLevel - Optimization level (-O0, -O2, etc)
 * @param {string} options.prefetch - Prefetch policy (none, stream, stride, etc)
 * @param {number} options.sampleRate - Sampling rate (1 = all events)
 * @param {number} options.eventLimit - Max events to process
 * @param {boolean} options.fastMode - Fast mode (disables 3C classification)
 * @param {Object} options.cacheArgs - Validated simulator cache arguments
 * @param {Array} options.defines - Preprocessor defines [{name, value}]
 * @param {number} options.timeout - Requested timeout, capped by the sandbox maximum
 * @param {Function} options.onProgress - Progress callback
 * @returns {Promise<{stdout: string, stderr: string}>}
 */
const shutdown = new AbortController();
const active = new Set();

export async function stopSandboxes(run = docker) {
  shutdown.abort();
  await Promise.allSettled(active);
  await retryCleanup(run);
  if (cleanupPending()) throw unavailable('Sandbox shutdown could not confirm cleanup');
}

export async function runInSandbox(options, run = docker, start = spawn) {
  if (shutdown.signal.aborted) throw unavailable('Sandbox runner shutting down');
  const signal = options.signal ? AbortSignal.any([options.signal, shutdown.signal]) : shutdown.signal;
  const job = executeSandbox({ ...options, signal }, run, start);
  active.add(job);
  try {
    return await job;
  } finally {
    active.delete(job);
  }
}

async function executeSandbox(options, run, start) {
  const {
    code,
    language = 'c',
    config = 'intel',
    optLevel = '-O0',
    prefetch = 'none',
    sampleRate = 1,
    eventLimit = 2000000,
    segmentCaching = false,
    maxOutputBytes = CONFIG.memory.maxOutputBuffer,
    fastMode = false,
    cacheArgs = [],
    defines = [],
    timeout = SANDBOX_CONFIG.timeout,
    onProgress,
    signal,
  } = options;
  const executionTimeout = Math.min(
    Math.max(Number(timeout) || SANDBOX_CONFIG.timeout, 1),
    SANDBOX_CONFIG.timeout,
  );

  const deadline = Math.min(options.deadline ?? Infinity, performance.now() + executionTimeout);
  function budget() {
    if (signal?.aborted) throw { cancelled: true };
    checkAdmission();
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) throw { timeout: true, exitCode: 124 };
    return remaining;
  }
  budget();
  if (!await checkSandboxAvailable(run)) throw unavailable('Sandbox image unavailable');
  budget();
  let interrupted = false;
  let containerId;
  let creating = false;
  let createdDir = false;
  // Create temp directory for this execution
  const execId = randomUUID();
  const containerName = `hardware-explorer-${execId}`;
  const tempDir = `/tmp/cache-explorer-${execId}`;

  // Determine file extension
  const extensions = { c: 'c', cpp: 'cpp', zig: 'zig' };
  const ext = extensions[language] || 'c';
  const inputFile = join(tempDir, `input.${ext}`);

  try {
    // Create temp directory and write source file
    await mkdir(tempDir, { mode: 0o700 });
    createdDir = true;
    await writeFile(inputFile, code, { flag: 'wx', mode: 0o600 });
    // Only the bind-mounted file is readable by the container UID. Its parent stays private.
    await chmod(inputFile, 0o444);

    if (onProgress) onProgress({ stage: 'preparing' });

    // Create without running user code. Only a confirmed ID can be started.
    const dockerArgs = [
      'create',
      '--pull=never',
      '--label', ownerLabel,
      '--user', '65532:65532',
      '--memory-swap', SANDBOX_CONFIG.memoryLimit,
      '--rm',                                           // Remove container after execution
      '--name', containerName,                          // Enables reliable timeout/cancel cleanup
      '--network', 'none',                              // No network access
      '--memory', SANDBOX_CONFIG.memoryLimit,           // Memory limit
      `--cpu-quota=${SANDBOX_CONFIG.cpuQuota}`,         // CPU limit
      `--pids-limit=${SANDBOX_CONFIG.pidLimit}`,        // Process limit
      '--read-only',                                    // Read-only root filesystem
      '--tmpfs', '/tmp:rw,exec,size=64m,mode=1777',     // Writable /tmp with execute permission
      '--tmpfs', '/workspace:rw,size=64m,mode=1777',    // Writable workspace
      '--security-opt', 'no-new-privileges',            // No privilege escalation
      '--cap-drop', 'ALL',                              // Drop all capabilities
    ];

    // Mount source file read-only
    dockerArgs.push('-v', `${inputFile}:/workspace/input.${ext}:ro`);

    // Add image name
    dockerArgs.push(imageId);

    // Add run.sh positional arguments:
    // CODE_FILE, LANGUAGE, CONFIG, OPT_LEVEL, PREFETCH, SAMPLE_RATE, EVENT_LIMIT, FAST_MODE
    dockerArgs.push(`/workspace/input.${ext}`);  // CODE_FILE
    dockerArgs.push(language);                    // LANGUAGE
    dockerArgs.push(config);                      // CONFIG
    dockerArgs.push(optLevel);                    // OPT_LEVEL
    dockerArgs.push(prefetch);                    // PREFETCH
    dockerArgs.push(String(sampleRate));          // SAMPLE_RATE
    dockerArgs.push(String(Math.min(Number(eventLimit) || 2000000, 2000000)));          // EVENT_LIMIT
    dockerArgs.push(fastMode ? '1' : '0');        // FAST_MODE (1 = fast, 0 = full 3C)

    dockerArgs.push(segmentCaching ? '1' : '0');
    dockerArgs.push(...cacheArgs);
    for (const define of defines) {
      const value = typeof define === 'string' ? define
        : define.value === '' || define.value === undefined ? define.name : define.name + '=' + define.value;
      dockerArgs.push('-D' + value);
    }

    if (onProgress) onProgress({ stage: 'compiling' });

    // Let the bounded create RPC settle on cancellation. Killing the client
    // cannot cancel a daemon-side create. Recheck the original deadline after it.
    budget();
    const blockAdmission = () => stopping.add(containerName);
    signal?.addEventListener('abort', blockAdmission, { once: true });
    creating = true;
    try {
      const { stdout } = await run(dockerArgs);
      if (!/^[0-9a-f]{64}$/.test(stdout.trim())) throw unavailable('Invalid container ID');
      containerId = stdout.trim();
      creating = false;
    } catch (err) {
      // Only an OS failure to launch the client proves the daemon never saw create.
      if (err.syscall === 'spawn docker' && ['ENOENT', 'EACCES'].includes(err.code)) {
        creating = false;
        throw unavailable('Sandbox client unavailable');
      }
      throw err;
    } finally {
      signal?.removeEventListener('abort', blockAdmission);
    }

    const result = await new Promise((resolve, reject) => {
      const remaining = budget();
      const proc = start('docker', ['start', '--attach', containerId]);

      const stdoutChunks = [];
      const stderrChunks = [];
      let outputBytes = 0;
      let timedOut = false;
      let aborted = false;
      let outputExceeded = false;
      const stopContainer = () => {
        if (interrupted) return;
        interrupted = true;
        stopping.add(containerName);
        proc.kill('SIGKILL');
      };
      const timeoutHandle = setTimeout(() => {
        timedOut = true;
        stopContainer();
      }, remaining);
      timeoutHandle.unref?.();

      const abortHandler = () => {
        aborted = true;
        stopContainer();
      };
      if (signal?.aborted) abortHandler();
      else signal?.addEventListener('abort', abortHandler, { once: true });

      const appendOutput = (chunks, data) => {
        if (outputExceeded) return;
        const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
        const available = Math.min(maxOutputBytes, CONFIG.memory.maxOutputBuffer) - outputBytes;
        if (chunk.length <= available) {
          chunks.push(chunk);
          outputBytes += chunk.length;
          return;
        }
        if (available > 0) {
          chunks.push(chunk.subarray(0, available));
          outputBytes += available;
        }
        outputExceeded = true;
        stopContainer();
      };

      proc.stdout.on('data', (data) => {
        appendOutput(stdoutChunks, data);
      });

      // Only forward stage names from the entrypoint. Diagnostics can contain
      // source text, and one progress record can span multiple stream chunks.
      let pendingStage = '';
      let nextStage = 'running';
      proc.stderr.on('data', (data) => {
        appendOutput(stderrChunks, data);
        if (!onProgress || outputExceeded) return;
        const lines = (pendingStage + data.toString()).split('\n');
        pendingStage = lines.pop();
        if (pendingStage.length > 256) pendingStage = 'ignored';
        for (const line of lines) {
          if (line.length > 256 || !line.startsWith('{')) continue;
          let record;
          try { record = JSON.parse(line); } catch { continue; }
          if (nextStage && record.type === 'progress' && record.stage === nextStage) {
            nextStage = nextStage === 'running' ? 'processing' : null;
            onProgress({ stage: record.stage });
          }
        }
      });

      const onClose = (exitCode) => {
        if (exitCode !== 0) stopping.add(containerName);
        clearTimeout(timeoutHandle);
        signal?.removeEventListener('abort', abortHandler);
        const stdout = Buffer.concat(stdoutChunks).toString();
        const stderr = Buffer.concat(stderrChunks).toString();
        if (timedOut || exitCode === 124) {
          reject({
            stderr: 'Execution timed out',
            exitCode: 124,
            timeout: true
          });
          return;
        }
        if (aborted) {
          reject({ stderr: 'Execution cancelled', exitCode: 130, cancelled: true });
          return;
        }
        if (outputExceeded) {
          reject({ stderr: 'Execution output exceeded the configured limit', exitCode: 137, resourceLimit: true });
          return;
        }
        if (exitCode === 0) {
          resolve({ stdout, stderr });
        } else {
          reject({ stdout, stderr, exitCode });
        }
      };
      proc.once('close', onClose);
      proc.once('error', (err) => {
        proc.off('close', onClose);
        clearTimeout(timeoutHandle);
        signal?.removeEventListener('abort', abortHandler);
        reject(err);
      });
    });

    containerId = undefined; // Successful exit is auto-removed by Docker.
    if (onProgress) onProgress({ stage: 'done' });

    return result;

  } finally {
    if (creating) unconfirmedCreates.add(containerName);
    stopping.delete(containerName);
    try {
      if (creating || containerId) await confirmRemoval(containerId ?? containerName, run);
    } finally {
      if (createdDir) await removeSource(tempDir);
    }
  }
}

/**
 * Parse error output from sandbox execution
 */
export function parseSandboxError(error, tempFile = 'input.c') {
  const { stderr, exitCode, timeout } = error;

  if (timeout) {
    return {
      type: 'timeout',
      message: 'Program took too long to execute (possible infinite loop?)'
    };
  }

  // Filter out bash warnings before processing
  const filteredStderr = (stderr || '')
    .split('\n')
    .filter(line => !line.includes('initialize_job_control') && !line.includes('getpgrp failed'))
    .join('\n');

  // Try to parse JSON error from sandbox
  try {
    const json = JSON.parse(filteredStderr.trim());
    if (json.error) {
      return {
        type: json.error.includes('Compilation') ? 'compile_error' : 'runtime_error',
        message: json.error,
        details: json.details
      };
    }
  } catch {
    // Not JSON, parse as text
  }

  // Check for compile errors in stderr
  const errors = [];
  const lines = (filteredStderr || '').split('\n');

  for (const line of lines) {
    const match = line.match(/:(\d+):(\d+):\s*(error|warning):\s*(.+)$/);
    if (match) {
      errors.push({
        line: parseInt(match[1]),
        column: parseInt(match[2]),
        severity: match[3],
        message: match[4]
      });
    }
  }

  if (errors.length > 0) {
    return {
      type: 'compile_error',
      errors,
      summary: `${errors.filter(e => e.severity === 'error').length} error(s)`
    };
  }

  // Runtime errors
  if (filteredStderr.includes('Segmentation fault') || filteredStderr.includes('SIGSEGV')) {
    return {
      type: 'runtime_error',
      message: 'Program crashed (segmentation fault)'
    };
  }

  // Generic error
  return {
    type: 'unknown_error',
    message: filteredStderr || 'Unknown error occurred',
    exitCode
  };
}

export default {
  checkSandboxAvailable,
  runInSandbox,
  parseSandboxError,
  SANDBOX_CONFIG
};
