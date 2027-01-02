// Isolated per-case runner for `petasos verify` matrix execution.
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync} from 'node:fs';
import {dirname, isAbsolute, join, relative, resolve} from 'node:path';
import {networkOf, websocketOf} from './project.mjs';
import {diffSnapshot, semanticTree, sessionView} from './semantic.mjs';
import {act, parseSession, required} from './session-actions.mjs';
import {clockSession} from './session-clock.mjs';
import {createSessionDiagnostics, sanitizeDiagnosticText} from './session-diagnostics.mjs';
import {createFlows} from './session-flows.mjs';
import {inspectSession} from './session-inspect.mjs';
import {redactSessionJson} from './session-redaction.mjs';
import {buildCaseEnv, spawnVerifyHost} from './verify-host.mjs';
import {checkReachability} from './verify-reachability.mjs';

const SETTLE_STEP_MS = 500;
const DIAGNOSTIC_COMMANDS = new Set(['logs', 'network', 'native']);
const INSPECT_COMMANDS = new Set(['inspect', 'explain', 'profile']);
const FATAL_CODES = new Set(['APP_CRASHED', 'UNSUPPORTED_NATIVE', 'HOST_EXITED', 'TIMEOUT']);

/** @param {unknown} value @returns {string[]} */
const strings = value => (Array.isArray(value) ? value.map(String) : []);

/** @param {string} id */
function safeCaseStem(id) {
  const cleaned = String(id).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '');
  return cleaned || 'case';
}

/** @param {string} target */
function canonicalPath(target) {
  const abs = resolve(target);
  if (existsSync(abs)) return realpathSync.native(abs);
  const parent = dirname(abs);
  if (parent === abs) return abs;
  return join(canonicalPath(parent), abs.slice(parent.length + (parent.endsWith('/') ? 0 : 1)));
}

/** @param {string} rootDir @param {string} candidate @param {string} label */
function assertInsideDir(rootDir, candidate, label) {
  const rel = relative(canonicalPath(rootDir), canonicalPath(candidate));
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`${label} must stay inside the run artifacts directory`);
  }
}

/** @param {string} dir */
function ensurePrivateDir(dir) {
  const existed = existsSync(dir);
  mkdirSync(dir, {recursive: true, mode: 0o700});
  if (!existed) {
    try { chmodSync(dir, 0o700); } catch {}
  }
}

/** @param {string} baseDir @param {string} target */
function formatRelativeOrAbs(baseDir, target) {
  const rel = relative(baseDir, target);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : target;
}

/** @param {string} file */
function countFlowSteps(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (Array.isArray(parsed)) return parsed.length;
    if (Array.isArray(parsed?.steps)) return parsed.steps.length;
  } catch {}
  return 0;
}

/** @param {string} message */
function parseFailedFlowStep(message) {
  const match = /^(?:replay )?step (\d+) \(([^)]+)\) failed: (.*)$/s.exec(message);
  if (!match) return undefined;
  return {step: Number(match[1]), command: match[2], message: match[3]};
}

/**
 * @param {any} call
 * @param {string} target
 * @param {string} appDir
 * @param {string} artifactsDir
 * @returns {Promise<string>}
 */
async function captureScreenshotAtomic(call, target, appDir, artifactsDir) {
  assertInsideDir(artifactsDir, target, 'Screenshot path');
  ensurePrivateDir(artifactsDir);
  mkdirSync(dirname(target), {recursive: true, mode: 0o700});
  const tmpDir = mkdtempSync(join(dirname(target), '.petasos-shot-'));
  const tmpFile = join(tmpDir, 'screenshot.png');
  try {
    await call('screenshot', tmpFile);
    renameSync(tmpFile, target);
    return formatRelativeOrAbs(appDir, target);
  } finally {
    rmSync(tmpDir, {recursive: true, force: true});
  }
}

/**
 * Verify that the running host applied the requested DeviceProfile.
 * @param {(name: string, arg?: any) => Promise<any>} call
 * @param {import('./types.d.ts').DeviceProfile} expected
 * @param {Iterable<string>} secrets
 */
async function verifyDeviceProfile(call, expected, secrets) {
  let actual;
  try {
    actual = await call('verifyDevice');
  } catch (error) {
    const code = /** @type {any} */ (error)?.code;
    if (code === 'APP_CRASHED' || code === 'UNSUPPORTED_NATIVE' || code === 'TIMEOUT') throw error;
    const err = /** @type {Error & {code: string}} */ (
      new Error(`Host device verification failed: ${sanitizeDiagnosticText(error instanceof Error ? error.message : String(error), secrets)}`)
    );
    err.code = 'HOST_EXITED';
    throw err;
  }
  const width = Number(actual?.width);
  const height = Number(actual?.height);
  const fontScale = Number(actual?.fontScale);
  const mismatches = [];
  if (!actual || typeof actual !== 'object') {
    mismatches.push('host returned no device profile');
  } else {
    if (actual.platform !== expected.platform) {
      mismatches.push(`platform expected ${expected.platform}, got ${String(actual.platform)}`);
    }
    if (!Number.isFinite(width) || Math.abs(width - expected.width) > 0.01) {
      mismatches.push(`width expected ${expected.width}, got ${String(actual.width)}`);
    }
    if (!Number.isFinite(height) || Math.abs(height - expected.height) > 0.01) {
      mismatches.push(`height expected ${expected.height}, got ${String(actual.height)}`);
    }
    if (!Number.isFinite(fontScale) || Math.abs(fontScale - expected.fontScale) > 0.001) {
      mismatches.push(`fontScale expected ${expected.fontScale}, got ${String(actual.fontScale)}`);
    }
  }
  if (mismatches.length) {
    const err = /** @type {Error & {code: string}} */ (new Error(`Host device profile mismatch: ${mismatches.join('; ')}`));
    err.code = 'HOST_EXITED';
    throw err;
  }
}

/**
 * @param {unknown} error
 * @param {AbortSignal} timeoutSignal
 * @param {AbortSignal | undefined} callerSignal
 * @param {(Error & {code: string}) | null} lastFatalError
 * @param {Iterable<string>} secrets
 * @param {number} timeoutMs
 * @returns {NonNullable<import('./types.d.ts').VerifyCaseResult['failure']>}
 */
function classifyFailure(error, timeoutSignal, callerSignal, lastFatalError, secrets, timeoutMs) {
  if (timeoutSignal.aborted) {
    return {code: 'TIMEOUT', message: `Case timed out after ${timeoutMs} ms`};
  }
  if (callerSignal?.aborted) {
    return {code: 'HOST_EXITED', message: 'Verification aborted'};
  }
  const message = sanitizeDiagnosticText(error instanceof Error ? error.message : String(error), secrets);
  const code = /** @type {any} */ (error)?.code;
  if (code === 'TIMEOUT' || (error instanceof Error && error.name === 'TimeoutError')) {
    return {code: 'TIMEOUT', message};
  }
  if (FATAL_CODES.has(code)) return {code, message};
  if (lastFatalError && FATAL_CODES.has(lastFatalError.code)) {
    return {code: /** @type {any} */ (lastFatalError.code), message};
  }
  return {code: 'HOST_EXITED', message};
}

/**
 * Format a concise failure message for failed reachability checks.
 * @param {import('./types.d.ts').VerifyCheckResult[]} failed
 */
function formatReachabilityFailure(failed) {
  if (failed.length === 1) {
    const check = failed[0];
    return `${check.selector} unreachable (${check.reason ?? 'failed'})`;
  }
  return `${failed.length} reachable checks failed: ${failed.map(c => `${c.selector} (${c.reason ?? 'failed'})`).join(', ')}`;
}

/**
 * Run a single isolated `(device, fontScale)` verification case in its own host process.
 *
 * @param {import('./types.d.ts').VerifyPlan} plan
 * @param {import('./types.d.ts').VerifyCase} entry
 * @param {string} tester
 * @param {string} bundlePath
 * @param {AbortSignal} signal
 * @returns {Promise<import('./types.d.ts').VerifyCaseResult>}
 */
export async function runVerifyCase(plan, entry, tester, bundlePath, signal) {
  const startedAt = performance.now();
  const appDir = dirname(plan.project);
  const stem = safeCaseStem(entry.id);
  const hasFlow = Boolean(plan.flowPath);
  const displayFlowPath = plan.flowPath ? formatRelativeOrAbs(appDir, plan.flowPath) : null;
  const flowStepCount = plan.flowPath ? countFlowSteps(plan.flowPath) : 0;

  /** @type {Set<string>} */
  const secrets = new Set();
  for (const value of Object.values(plan.secrets ?? {})) {
    if (typeof value === 'string' && value.length > 0) secrets.add(value);
  }
  const diagnostics = createSessionDiagnostics({secrets});

  /** @type {import('./types.d.ts').VerifyCaseResult['flow']} */
  const flow = {path: displayFlowPath, steps: flowStepCount, ok: !hasFlow};
  /** @type {import('./types.d.ts').VerifyCheckResult[]} */
  let checks = [];
  /** @type {import('./types.d.ts').VerifyCaseResult['failure'] | undefined} */
  let failure;
  /** @type {any} */
  let report = null;
  /** @type {string | null} */
  let screenshot = null;
  let virtualMs = 0;
  /** @type {string[]} */
  let unanswered = [];

  const timeoutController = new AbortController();
  const timer = setTimeout(() => {
    timeoutController.abort(new DOMException(`Case timed out after ${plan.timeoutMs} ms`, 'TimeoutError'));
  }, plan.timeoutMs);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal;

  /** @type {ReturnType<typeof spawnVerifyHost> | null} */
  let host = null;
  try {
    if (signal?.aborted) {
      failure = {code: 'HOST_EXITED', message: 'Verification aborted'};
    } else if (timeoutController.signal.aborted) {
      failure = {code: 'TIMEOUT', message: `Case timed out after ${plan.timeoutMs} ms`};
    } else {
      const [network, websocket] = await Promise.all([networkOf(plan.project), websocketOf(plan.project)]);
      const env = buildCaseEnv(entry, plan.clock);
      const activeHost = spawnVerifyHost({tester, bundlePath, env, network, websocket, diagnostics, secrets, signal: combinedSignal});
      host = activeHost;

      // Launch fail-closed with secure fields redacted.
      await activeHost.call('launch', {
        explore: false,
        url: plan.link ?? null,
        ...(plan.initialProps !== undefined && {initialProps: plan.initialProps}),
        redactSecure: true,
      });

      // Confirm the host applied the expected device profile before settling or running flows.
      await verifyDeviceProfile(activeHost.call, entry.env, secrets);

      // Step virtual time in 500ms chunks so mocked network responses interleave cleanly.
      for (let remaining = plan.settleMs; remaining > 0; remaining -= SETTLE_STEP_MS) {
        await activeHost.call('advance', {ms: Math.min(SETTLE_STEP_MS, remaining)});
      }

      // Optional repeatable flow via session-flows.mjs.
      if (plan.flowPath) {
        const tree = semanticTree();
        /** @type {any} */
        let baseline;
        let flowShotCount = 0;
        const flowShotsDir = join(plan.artifactsDir, `${stem}-flow`);
        const read = async (advance = 0) => tree.snapshot(await activeHost.call('observe', {advance, semantic: true}));
        /** @type {(request: any) => Promise<any>} */
        const execute = async request => {
          const {name} = request;
          if (name === 'fill' && typeof request.value === 'string' && request.value.length > 0) {
            secrets.add(request.value);
          }
          if (name === 'screenshot') {
            const target = request.value ?? join(flowShotsDir, `step-${++flowShotCount}.png`);
            const saved = await captureScreenshotAtomic(activeHost.call, target, appDir, plan.artifactsDir);
            return {path: saved};
          }
          if (DIAGNOSTIC_COMMANDS.has(name)) {
            return diagnostics.handle({...request, args: request.args ?? []}, activeHost.call);
          }
          if (name === 'clock') {
            return clockSession({...request, args: request.args ?? []}, activeHost.call);
          }
          const before = await read(0);
          if (INSPECT_COMMANDS.has(name)) {
            return inspectSession(request, {call: activeHost.call, tree, screen: before, required});
          }
          const explicit = name === 'snapshot' || name === 'diff';
          const screen = explicit ? before : await act(request, before, tree, read, activeHost.call, activeHost.networkBusy);
          const interactive = Boolean(request.interactive);
          const view = sessionView(screen, interactive);
          const isDiff = name === 'diff' || Boolean(request.diff);
          const output = isDiff ? {changes: diffSnapshot(sessionView(baseline ?? before, interactive), view)} : view;
          if (explicit) baseline = screen;
          return output;
        };
        const flows = createFlows({project: plan.project, tree, read, execute, parseSession, required});
        try {
          const replayResult = await flows.handle({
            name: 'replay',
            args: [plan.flowPath],
            cwd: flowShotsDir,
            secrets: plan.secrets,
          });
          flow.ok = true;
          if (typeof replayResult?.replayed === 'number') flow.steps = replayResult.replayed;
        } catch (error) {
          flow.ok = false;
          const cleanMessage = sanitizeDiagnosticText(error instanceof Error ? error.message : String(error), secrets);
          const failedStep = parseFailedFlowStep(cleanMessage);
          if (failedStep) flow.failedStep = failedStep;
          if (timeoutController.signal.aborted) {
            failure = {code: 'TIMEOUT', message: `Case timed out after ${plan.timeoutMs} ms`};
          } else if (signal?.aborted) {
            failure = {code: 'HOST_EXITED', message: 'Verification aborted'};
          } else if (activeHost.lastFatalError && FATAL_CODES.has(activeHost.lastFatalError.code)) {
            failure = {code: /** @type {any} */ (activeHost.lastFatalError.code), message: cleanMessage};
          } else {
            failure = {code: 'FLOW_FAILED', message: cleanMessage};
          }
        }
      }

      // Reachability checks run only if launch, device verification, settle, and flow succeeded.
      if (!failure && plan.checks.length > 0) {
        checks = await checkReachability(plan.checks, activeHost.call);
        const failedChecks = checks.filter(check => !check.ok);
        if (failedChecks.length > 0) {
          failure = {code: 'REACHABLE_CHECK_FAILED', message: formatReachabilityFailure(failedChecks)};
        }
      }

      // Always collect report while host is alive (bypasses APP_CRASHED / UNSUPPORTED_NATIVE guards).
      // A lost final response cannot establish that the app ran without native errors.
      // On an earlier failure the finally block collects a best-effort report instead.
      if (!failure) report = await activeHost.call('report');

      // Fail-closed if unmocked native usage was recorded.
      const unsupported = strings(report?.unsupported);
      if (!failure && unsupported.length > 0) {
        failure = {
          code: 'UNSUPPORTED_NATIVE',
          message: `The app used native code that petasos has no mock for: ${unsupported.join(', ')}`,
        };
      }
    }
  } catch (error) {
    failure ??= classifyFailure(error, timeoutController.signal, signal, host?.lastFatalError ?? null, secrets, plan.timeoutMs);
  } finally {
    if (host) {
      try {
        if (!report && !host.isStopped() && !combinedSignal.aborted) {
          try { report = await host.call('report'); } catch {}
        }
        const wantEvidence = Boolean(failure) || Boolean(plan.diagnostics?.includes('screenshots'));
        if (wantEvidence && !host.isStopped() && !combinedSignal.aborted) {
          const shotPath = join(plan.artifactsDir, `${stem}.png`);
          try {
            screenshot = await captureScreenshotAtomic(host.call, shotPath, appDir, plan.artifactsDir);
          } catch {}
        }
        virtualMs = host.virtualMs;
        unanswered = host.unanswered;
      } finally {
        clearTimeout(timer);
        await host.close();
      }
    } else {
      clearTimeout(timer);
    }
  }

  /** @type {import('./types.d.ts').VerifyEvidence | null} */
  let evidence = null;
  const wantEvidence = Boolean(failure) || Boolean(plan.diagnostics?.includes('screenshots'));
  if (wantEvidence) {
    /** @type {{logs: Array<{level: string, message: string}>, dropped: number}} */
    let logSnapshot = {logs: [], dropped: 0};
    try {
      const res = await diagnostics.handle({name: 'logs', args: []}, async () => ({}));
      logSnapshot = {logs: res.logs ?? [], dropped: res.dropped ?? 0};
    } catch {}
    evidence = {
      screenshot,
      logs: logSnapshot.logs,
      logsDropped: logSnapshot.dropped,
      unanswered,
      unsupported: strings(report?.unsupported),
      omissions: strings(report?.omissions),
      empty: strings(report?.empty),
      unhandledRejections: strings(report?.unhandledRejections),
    };
  }

  /** @type {import('./types.d.ts').VerifyCaseResult} */
  const result = {
    id: entry.id,
    ok: !failure,
    platform: entry.platform,
    device: {...entry.device},
    fontScale: entry.env.fontScale,
    durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
    virtualMs,
    ...(failure ? {failure} : {}),
    flow,
    checks,
    diagnostics: [],
    evidence,
  };

  return /** @type {import('./types.d.ts').VerifyCaseResult} */ (redactSessionJson(result, secrets));
}
