// Orchestrates `petasos verify`: validates plan, prepares host and per-platform bundles once,
// runs isolated matrix cases with bounded concurrency, prunes default artifacts, redacts secrets,
// and emits deterministic text or JSON output.
import {existsSync, lstatSync, readdirSync, rmSync} from 'node:fs';
import {basename, dirname, join, relative, resolve} from 'node:path';
import {bundlePathOf, prepareProjectBundle, prepareProjectHost} from './project.mts';
import {redactedErrorMessage, redactSessionJson} from './session-redaction.mts';
import {resolveVerifyPlan, VerifyUsageError} from './verify-config.mts';
import {runVerifyCase} from './verify-runner.mts';

const DISCLAIMER =
  'Verified in the Petasos headless host, not on a physical device or simulator. ' +
  "fontScale applies React Native's uniform font-size multiplier and does not simulate OS-level chrome or nonlinear UIKit text-style curves.";

const DEFAULT_ARTIFACTS_KEEP = 10;

const VALUE_FLAGS = new Set([
  '--config',
  '--device',
  '--font-scale',
  '--color-scheme',
  '--flow',
  '--reachable',
  '--scroll-container',
  '--max-scrolls',
  '--settle-ms',
  '--timeout',
  '--concurrency',
  '--clock',
  '--initial-props',
  '--modules',
  '--artifacts-dir',
  '--diagnostics',
  '--fail-on',
]);

function wantsJson(args: string[]) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') return true;
    if (VALUE_FLAGS.has(arg)) {
      i++;
    }
  }
  return false;
}

/**
 * Separate bundle path for `petasos verify` so matrix verification never overwrites
 * active default (`<platform>.hbc`) or named (`<platform>-session-<hash>.hbc`) session bundles.
 */
export function verifyBundlePath(project: string, platform: 'ios' | 'android', modulesSpec?: string | undefined) {
  const base = bundlePathOf(project, platform, modulesSpec);
  const file = basename(base);
  const stem = file.endsWith('.hbc') ? file.slice(0, -4) : file;
  return join(project, 'build', `${stem}-verify.hbc`);
}

/**
 * Keep only the most recent `keep` run directories under `<project>/build/verify/`.
 * Never prunes user-supplied `--artifacts-dir` locations.
 */
export function pruneVerifyArtifacts(artifactsDir: string, project: string, isDefault: boolean, keep: number = DEFAULT_ARTIFACTS_KEEP) {
  if (!isDefault) return;
  const expectedParent = resolve(project, 'build', 'verify');
  const actualParent = resolve(dirname(artifactsDir));
  if (actualParent !== expectedParent) return;
  if (!existsSync(expectedParent)) return;
  try {
    if (lstatSync(expectedParent).isSymbolicLink()) return;
    const entries = readdirSync(expectedParent)
      .filter(name => /^\d{8}-\d{6}-[a-f0-9]{4}$/.test(name))
      .map(name => {
        const fullPath = join(expectedParent, name);
        try {
          const stat = lstatSync(fullPath);
          if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
          return {name, fullPath, mtimeMs: stat.mtimeMs};
        } catch {
          return null;
        }
      })
      .filter((item): item is {name: string, fullPath: string, mtimeMs: number} => item !== null)
      .sort((a, b) => (b.mtimeMs - a.mtimeMs) || b.name.localeCompare(a.name));
    for (const entry of entries.slice(Math.max(0, keep))) {
      rmSync(entry.fullPath, {recursive: true, force: true});
    }
  } catch {
    // Best-effort disk hygiene must not fail a completed verification run.
  }
}

function summarizeLine(message: string) {
  const parts = String(message).split('\n').map(s => s.trim()).filter(Boolean);
  if (!parts.length) return '';
  const summary = parts[0].endsWith(':') && parts[1] ? `${parts[0]} ${parts[1]}` : parts[0];
  return summary.slice(0, 300);
}

function checkLabel(check: import('./types.d.ts').VerifyCheckResult) {
  return check.target?.label || check.selector;
}

function describeViewRef(view: Record<string, unknown> | undefined) {
  if (!view || typeof view !== 'object') return undefined;
  const testId = typeof view.testId === 'string' && view.testId ? `#${view.testId}` : undefined;
  const name = typeof view.name === 'string' && view.name ? view.name : undefined;
  const type = typeof view.type === 'string' && view.type ? view.type : undefined;
  return testId ?? name ?? type;
}

function formatCheckDiagnosis(check: import('./types.d.ts').VerifyCheckResult) {
  const lines: string[] = [];
  const diagnosis = check.diagnosis;
  if (diagnosis?.mounted && diagnosis.matches?.[0]) {
    const match = diagnosis.matches[0];
    const id = match.identity.testId ? `#${match.identity.testId}` : (match.identity.name || check.selector);
    const y1 = Math.round(match.bounds.rect.y);
    const y2 = Math.round(match.bounds.rect.y + match.bounds.rect.height);
    const vh = Math.round(match.bounds.viewport.height);
    const scrollCount = match.scrollAncestors.length;
    const stepText = check.scrollSteps > 0 && check.scrollMoved === false
      ? `${check.scrollSteps} scroll step${check.scrollSteps === 1 ? '' : 's'} attempted (no movement)`
      : `${check.scrollSteps} scroll step${check.scrollSteps === 1 ? '' : 's'} moved`;
    lines.push(
      `mounted ${id} at y=${y1}..${y2} (viewport height ${vh}), ` +
      `${scrollCount} scrollable ancestor${scrollCount === 1 ? '' : 's'}, ${stepText}`,
    );
    if (match.clipping?.clipped && match.clipping.edges.length) {
      const pct = Math.round(match.clipping.visibleRatio * 100);
      lines.push(`clipped on ${match.clipping.edges.join(', ')} (${pct}% visible)`);
    }
    const covering = describeViewRef(match.hitTest?.coveringAncestor) ?? describeViewRef(match.hitTest?.coveringView);
    if (covering) lines.push(`covered by ${covering}`);
  } else if (diagnosis && !diagnosis.mounted) {
    lines.push(`unmounted ${check.selector}`);
  }
  return lines;
}

export function formatVerifyText(report: import('./types.d.ts').VerifyReport) {
  const lines = ['petasos verify (headless host — not a physical device)'];
  for (const warning of report.warnings) {
    lines.push(`note  ${warning.message}`);
  }
  for (const entry of report.cases) {
    const dims = `${Math.round(entry.device.width)}x${Math.round(entry.device.height)}`;
    const prefix = `${entry.device.name} @ ${entry.fontScale}x (${entry.platform}, ${dims})`;
    if (entry.ok) {
      if (entry.checks.length === 1) {
        const check = entry.checks[0];
        lines.push(`  ok    ${prefix} — ${checkLabel(check)} reachable (${check.via ?? 'initial'})`);
      } else if (entry.checks.length > 1) {
        lines.push(`  ok    ${prefix} — ${entry.checks.length} reachable`);
      } else if (entry.flow.path) {
        lines.push(`  ok    ${prefix} — flow passed (${entry.flow.steps} step${entry.flow.steps === 1 ? '' : 's'})`);
      } else {
        lines.push(`  ok    ${prefix} — opened`);
      }
      continue;
    }

    const failedChecks = entry.checks.filter(ch => !ch.ok);
    if (failedChecks.length) {
      const first = failedChecks[0];
      lines.push(`  FAIL  ${prefix} — ${checkLabel(first)} unreachable (${first.reason ?? entry.failure?.code ?? 'failed'})`);
      for (const failedCheck of failedChecks) {
        for (const diagLine of formatCheckDiagnosis(failedCheck)) {
          lines.push(`        ${diagLine}`);
        }
      }
    } else if (entry.failure) {
      lines.push(`  FAIL  ${prefix} — ${entry.failure.code}: ${summarizeLine(entry.failure.message)}`);
      if (entry.flow.failedStep) {
        const step = entry.flow.failedStep;
        lines.push(`        flow step ${step.step} (${step.command}): ${summarizeLine(step.message)}`);
      }
    } else {
      lines.push(`  FAIL  ${prefix} — failed`);
    }

    if (entry.evidence) {
      if (entry.evidence.screenshot) {
        lines.push(`        screenshot: ${entry.evidence.screenshot}`);
      }
      if (entry.evidence.unsupported.length) {
        lines.push(`        unsupported: ${entry.evidence.unsupported.join(', ')}`);
      }
      if (entry.evidence.unanswered.length) {
        const sample = entry.evidence.unanswered.slice(0, 3).join(', ');
        lines.push(`        unanswered network: ${entry.evidence.unanswered.length} (${sample})`);
      }
      const totalLogs = entry.evidence.logs.length + entry.evidence.logsDropped;
      if (totalLogs > 0) {
        const sample = entry.evidence.logs
          .slice(0, 3)
          .map(l => `[${l.level}] ${summarizeLine(l.message)}`)
          .join('; ');
        lines.push(`        console errors/warnings: ${totalLogs}${sample ? ` (${sample})` : ''}`);
      }
    }
  }

  const seconds = (report.summary.durationMs / 1000).toFixed(1);
  lines.push('');
  lines.push(`Summary: ${report.summary.passed}/${report.summary.total} passed, ${report.summary.failed} failed (${seconds} s)`);
  return lines.join('\n');
}

export function buildVerifyReport(plan: import('./types.d.ts').VerifyPlan, results: import('./types.d.ts').VerifyCaseResult[], durationMs: number, cwd: string = process.cwd()): import('./types.d.ts').VerifyReport {
  const order = new Map(plan.cases.map((entry, index) => [entry.id, index]));
  const orderedCases = results
    .filter(Boolean)
    .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const passed = orderedCases.filter(c => c.ok).length;
  const failed = orderedCases.length - passed;
  const ok = failed === 0;
  const matrix = plan.matrix ?? {
    devices: [...new Set(plan.cases.map(entry => entry.device.name))],
    fontScales: [...new Set(plan.cases.map(entry => entry.device.fontScale))],
  };
  const report: import('./types.d.ts').VerifyReport = {
    schemaVersion: 1,
    ok,
    exitCode: ok ? 0 : 1,
    runtime: 'petasos-headless',
    disclaimer: DISCLAIMER,
    project: relative(cwd, plan.project) || '.',
    matrix,
    warnings: plan.warnings ?? [],
    summary: {
      total: orderedCases.length,
      passed,
      failed,
      durationMs: Math.round(durationMs),
    },
    cases: orderedCases,
  };
  const secrets = Object.values(plan.secrets ?? {}).filter(v => typeof v === 'string' && v.length > 0);
  return (redactSessionJson(report, secrets) as import('./types.d.ts').VerifyReport);
}

function emitExit2Error(json: boolean, code: string, error: unknown, secrets: Iterable<string>) {
  const message = redactedErrorMessage(error, secrets);
  if (json) {
    console.log(JSON.stringify({
      schemaVersion: 1,
      ok: false,
      exitCode: 2,
      error: {code, message},
    }, null, 2));
  } else {
    console.error(`petasos: ${message}`);
  }
  process.exitCode = 2;
}

export async function verify(...args: string[]) {
  const cwd = process.cwd();
  const startedAt = performance.now();
  let json = wantsJson(args);
  let errorCode = 'USAGE_ERROR';
  let secrets: string[] = [];
  let plan: import('./types.d.ts').VerifyPlan | undefined;

  const runController = new AbortController();
  let receivedSignal: NodeJS.Signals | null = null;
  const onSignal = (signal: NodeJS.Signals) => {
    if (receivedSignal) return;
    receivedSignal = signal;
    runController.abort(new Error(`Interrupted by ${signal}`));
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    plan = await resolveVerifyPlan(args, cwd);
    json = Boolean(plan.json);
    secrets = Object.values(plan.secrets ?? {}).filter(v => typeof v === 'string' && v.length > 0);
    if (!plan.cases.length) {
      throw new VerifyUsageError('No verify cases to run');
    }

    const appDir = dirname(plan.project);
    errorCode = 'HOST_ERROR';
    const hostInfo = await prepareProjectHost(appDir, {
      allowMismatch: plan.allowMismatch,
      quiet: json,
    });

    errorCode = 'BUNDLE_ERROR';
    const uniquePlatforms = [...new Set(plan.cases.map(entry => entry.platform))];
    const bundlePaths: Partial<Record<'ios' | 'android', string>> = {};
    for (const platform of uniquePlatforms) {
      if (runController.signal.aborted) break;
      const outPath = verifyBundlePath(plan.project, platform, plan.modules);
      bundlePaths[platform] = await prepareProjectBundle(plan.project, platform, hostInfo, {
        allowMismatch: plan.allowMismatch,
        quiet: json,
        modules: plan.modules,
        outPath,
      });
    }

    if (receivedSignal) {
      process.exitCode = receivedSignal === 'SIGINT' ? 130 : 143;
      if (!json) console.error(`petasos: verify interrupted by ${receivedSignal}`);
      return;
    }

    const activePlan = plan;
    const workerCount = Math.max(1, Math.min(activePlan.concurrency || 1, activePlan.cases.length));
    const results: import('./types.d.ts').VerifyCaseResult[] = new Array(activePlan.cases.length);
    let nextIndex = 0;

    async function worker() {
      for (;;) {
        if (runController.signal.aborted) break;
        const index = nextIndex++;
        if (index >= activePlan.cases.length) break;
        const entry = activePlan.cases[index];
        const bundlePath = (bundlePaths[entry.platform] as string);
        try {
          results[index] = await runVerifyCase(activePlan, entry, hostInfo.tester, bundlePath, runController.signal);
        } catch (error) {
          results[index] = {
            id: entry.id,
            ok: false,
            platform: entry.platform,
            device: entry.device,
            fontScale: entry.device.fontScale,
            durationMs: 0,
            virtualMs: 0,
            failure: {
              code: 'HOST_EXITED',
              message: redactedErrorMessage(error, secrets),
            },
            flow: {
              path: activePlan.flowPath ?? null,
              steps: 0,
              ok: !activePlan.flowPath,
            },
            checks: [],
            diagnostics: [],
            evidence: null,
          };
        }
      }
    }

    await Promise.all(Array.from({length: workerCount}, worker));

    if (receivedSignal) {
      process.exitCode = receivedSignal === 'SIGINT' ? 130 : 143;
      if (!json) console.error(`petasos: verify interrupted by ${receivedSignal}`);
      return;
    }

    pruneVerifyArtifacts(activePlan.artifactsDir, activePlan.project, Boolean(activePlan.artifactsDefault));

    const report = buildVerifyReport(activePlan, results, performance.now() - startedAt, cwd);
    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatVerifyText(report));
    }
    process.exitCode = report.exitCode;
  } catch (error) {
    if (receivedSignal) {
      process.exitCode = receivedSignal === 'SIGINT' ? 130 : 143;
      if (!json) console.error(`petasos: verify interrupted by ${receivedSignal}`);
      return;
    }
    const code = error instanceof VerifyUsageError
      ? (typeof ( (error as {code?: unknown}).code) === 'string'
        ?  (error as {code: string}).code
        : 'USAGE_ERROR')
      : errorCode;
    emitExit2Error(json, code, error, secrets);
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}
