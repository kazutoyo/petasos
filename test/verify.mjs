// Integration tests for `petasos verify` CLI and orchestration.
// Uses test/verify-fixture.mjs and the host returned by `node src/cli.mjs fetch` (or PETASOS_RN).
// usage: node test/verify.mjs
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {availableFixturePlatforms, createVerifyFixture} from './verify-fixture.mjs';

const root = resolve(import.meta.dirname, '..');
const cli = join(root, 'src/cli.mjs');

function resolveRnDir() {
  if (process.env.PETASOS_RN) return process.env.PETASOS_RN;
  const fetched = spawnSync(process.execPath, [cli, 'fetch'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120000,
  });
  if (fetched.status !== 0) {
    throw new Error(`node src/cli.mjs fetch failed (${fetched.status}):\n${fetched.stderr}\n${fetched.stdout}`);
  }
  const lines = fetched.stdout.trim().split('\n').filter(Boolean);
  return lines[lines.length - 1];
}

function runVerify(args, {cwd, env = {}, timeout = 60000}) {
  return spawnSync(process.execPath, [cli, 'verify', ...args], {
    cwd,
    env: {...process.env, ...env},
    encoding: 'utf8',
    timeout,
  });
}

function parseJsonStdout(result, label) {
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(
      `${label}: stdout was not clean JSON (${error instanceof Error ? error.message : String(error)})\n` +
      `status=${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );
  }
  return parsed;
}

function testConfigAndProjectExports() {
  const help = spawnSync(process.execPath, [cli, '--help'], {cwd: root, encoding: 'utf8'});
  assert.equal(help.status, 0);
  assert.match(help.stdout, /\bverify\b/);

  const projectMod = import('../src/project.mjs');
  return projectMod.then(mod => {
    assert.equal(typeof mod.prepareProjectHost, 'function');
    assert.equal(typeof mod.prepareProjectBundle, 'function');
  });
}

await testConfigAndProjectExports();

const hasVerifyConfig = existsSync(join(root, 'src/verify-config.mjs'));
const hasVerifyRunner = existsSync(join(root, 'src/verify-runner.mjs'));
if (!hasVerifyConfig || !hasVerifyRunner) {
  const missing = [
    !hasVerifyConfig ? 'src/verify-config.mjs' : null,
    !hasVerifyRunner ? 'src/verify-runner.mjs' : null,
  ].filter(Boolean);
  console.log(`skip  verify integration tests (waiting on ${missing.join(', ')})`);
  process.exit(0);
}

const {buildVerifyReport, formatVerifyText, pruneVerifyArtifacts, verifyBundlePath} = await import('../src/verify.mjs');

// Unit checks on orchestration helpers: bundle path separation, deterministic ordering, redaction, pruning.
{
  const tmp = mkdtempSync(join(tmpdir(), 'petasos-verify-unit-'));
  try {
    const project = join(tmp, 'petasos');
    mkdirSync(join(project, 'build', 'verify'), {recursive: true});

    const iosVerify = verifyBundlePath(project, 'ios');
    const androidVerify = verifyBundlePath(project, 'android');
    assert.notEqual(iosVerify, join(project, 'build', 'ios.hbc'));
    assert.notEqual(androidVerify, join(project, 'build', 'android.hbc'));
    assert.doesNotMatch(iosVerify, /-session-/);
    assert.doesNotMatch(androidVerify, /-session-/);

    const secret = 'TOP_SECRET_VALUE_9876';
    const plan = /** @type {any} */ ({
      project,
      json: true,
      cases: [
        {id: 'iphone-se@1x', platform: 'ios', device: {name: 'iphone-se', model: 'iPhone SE', width: 375, height: 667, scale: 2, fontScale: 1, colorScheme: 'light'}, env: {}},
        {id: 'iphone-se@2x', platform: 'ios', device: {name: 'iphone-se', model: 'iPhone SE', width: 375, height: 667, scale: 2, fontScale: 2, colorScheme: 'light'}, env: {}},
      ],
      checks: [],
      warnings: [],
      matrix: {devices: ['iphone-se'], fontScales: [1, 2]},
      secrets: {PETASOS_SECRET_TEST: secret},
      allowMismatch: false,
      concurrency: 1,
      timeoutMs: 30000,
      settleMs: 1000,
      maxScrolls: 12,
      artifactsDir: join(project, 'build', 'verify', 'run-12'),
      artifactsDefault: true,
      diagnostics: [],
      failOn: [],
    });
    const outOfOrder = /** @type {any[]} */ ([
      {
        id: 'iphone-se@2x',
        ok: false,
        platform: 'ios',
        device: plan.cases[1].device,
        fontScale: 2,
        durationMs: 250,
        virtualMs: 1000,
        failure: {code: 'REACHABLE_CHECK_FAILED', message: `failed with ${secret}`},
        flow: {path: null, steps: 0, ok: true},
        checks: [{kind: 'reachable', selector: 'id:add', ok: false, scrollSteps: 0, reason: 'off-screen-unreachable', target: {role: 'button', label: `Buy ${secret}`, bounds: {rect: {x: 0, y: 700, width: 100, height: 40}, visibleRect: {x: 0, y: 0, width: 0, height: 0}}}}],
        diagnostics: [],
        evidence: {screenshot: null, logs: [{level: 'error', message: `leaked ${secret}`}], logsDropped: 0, unanswered: [], unsupported: [], omissions: [], empty: [], unhandledRejections: []},
      },
      {
        id: 'iphone-se@1x',
        ok: true,
        platform: 'ios',
        device: plan.cases[0].device,
        fontScale: 1,
        durationMs: 100,
        virtualMs: 1000,
        flow: {path: null, steps: 0, ok: true},
        checks: [{kind: 'reachable', selector: 'id:add', ok: true, via: 'initial', scrollSteps: 0, target: {role: 'button', label: 'Add to bag', bounds: {rect: {x: 0, y: 300, width: 100, height: 40}, visibleRect: {x: 0, y: 300, width: 100, height: 40}}}}],
        diagnostics: [],
        evidence: null,
      },
    ]);
    const report = buildVerifyReport(plan, outOfOrder, 350, tmp);
    assert.deepEqual(report.cases.map(c => c.id), ['iphone-se@1x', 'iphone-se@2x']);
    assert.equal(report.ok, false);
    assert.equal(report.exitCode, 1);
    assert.equal(report.runtime, 'petasos-headless');
    assert.equal(report.project, 'petasos');
    assert.deepEqual(report.summary, {total: 2, passed: 1, failed: 1, durationMs: 350});
    assert.equal(JSON.stringify(report).includes(secret), false, 'secret must be redacted from VerifyReport JSON');
    const text = formatVerifyText(report);
    assert.match(text, /petasos verify \(headless host — not a physical device\)/);
    assert.match(text, /ok    iphone-se @ 1x/);
    assert.match(text, /FAIL  iphone-se @ 2x/);
    assert.equal(text.includes(secret), false, 'secret must be redacted from text output');

    // Prune default artifacts directory: keep 10 newest.
    const verifyRoot = join(project, 'build', 'verify');
    mkdirSync(join(verifyRoot, 'saved'), {recursive: true});
    utimesSync(join(verifyRoot, 'saved'), 1, 1);
    const baseTime = Date.now() - 60_000;
    for (let i = 0; i < 12; i++) {
      const dir = join(verifyRoot, `20270101-000000-aa${String(i).padStart(2, '0')}`);
      mkdirSync(dir, {recursive: true});
      const t = new Date(baseTime + i * 1000);
      utimesSync(dir, t, t);
    }
    pruneVerifyArtifacts(join(verifyRoot, '20270101-000000-aa11'), project, true, 10);
    assert.equal(existsSync(join(verifyRoot, '20270101-000000-aa00')), false);
    assert.equal(existsSync(join(verifyRoot, '20270101-000000-aa01')), false);
    for (let i = 2; i < 12; i++) {
      assert.equal(existsSync(join(verifyRoot, `20270101-000000-aa${String(i).padStart(2, '0')}`)), true);
    }

    assert.ok(existsSync(join(verifyRoot, 'saved')));
    // Never prune a user-supplied artifacts directory.
    const customParent = join(tmp, 'custom-artifacts');
    mkdirSync(customParent, {recursive: true});
    for (let i = 0; i < 12; i++) mkdirSync(join(customParent, `keep-${i}`), {recursive: true});
    pruneVerifyArtifacts(join(customParent, 'keep-11'), project, false, 10);
    assert.equal(existsSync(join(customParent, 'keep-0')), true);
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
}

const rn = resolveRnDir();
const platforms = availableFixturePlatforms(rn);
assert.ok(platforms.length > 0, `No base bundles found under ${rn}`);
const primaryPlatform = platforms.includes('android') ? 'android' : platforms[0];
const presetFor = platform => (platform === 'ios' ? 'iphone-se' : 'pixel-9');
const primaryPreset = presetFor(primaryPlatform);

// 1. Config failure -> exit code 2 and clean JSON error envelope on stdout.
{
  const fixture = createVerifyFixture({platform: primaryPlatform, variant: 'clipped', rn});
  try {
    const badConfig = join(fixture.dir, 'bad-verify.json');
    writeFileSync(badConfig, JSON.stringify({version: 1, unknownKey: true}));
    const res = runVerify(['--config', badConfig, '--json'], {cwd: fixture.dir, env: {PETASOS_RN: rn}});
    assert.equal(res.status, 2, `Expected exit code 2 for bad config, got ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    const payload = parseJsonStdout(res, 'bad config');
    assert.equal(payload.schemaVersion, 1);
    assert.equal(payload.ok, false);
    assert.equal(payload.exitCode, 2);
    assert.equal(typeof payload.error?.code, 'string');
    assert.match(payload.error?.message ?? '', /unknownKey|Unknown/i);

    const refRes = runVerify(['--device', primaryPreset, '--reachable', '@e1', '--json'], {cwd: fixture.dir, env: {PETASOS_RN: rn}});
    assert.equal(refRes.status, 2);
    const refPayload = parseJsonStdout(refRes, 'ephemeral ref rejection');
    assert.equal(refPayload.exitCode, 2);
    assert.equal(refPayload.ok, false);
    console.log('ok    config failure and invalid selector return exit 2 with JSON error envelope');
  } finally {
    fixture.cleanup();
  }
}

// 2. Clipped fixture @ 1x and 2x: passes at 1x, fails at 2x with screenshot artifact; does not touch active session bundle.
{
  const fixture = createVerifyFixture({platform: primaryPlatform, variant: 'clipped', rn});
  try {
    const sessionBundle = join(fixture.projectDir, 'build', `${primaryPlatform}.hbc`);
    mkdirSync(join(fixture.projectDir, 'build'), {recursive: true});
    const sentinel = Buffer.from('active-session-sentinel');
    writeFileSync(sessionBundle, sentinel);

    const artifactsDir = join(fixture.dir, 'artifacts-clipped');
    const res = runVerify(
      ['--device', primaryPreset, '--font-scale', '1,2', '--reachable', `id:${fixture.targets.add}`, '--artifacts-dir', artifactsDir, '--json'],
      {cwd: fixture.dir, env: {PETASOS_RN: rn}},
    );
    assert.equal(res.status, 1, `Expected clipped matrix to exit 1, got ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    const report = parseJsonStdout(res, 'clipped matrix');
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.ok, false);
    assert.equal(report.exitCode, 1);
    assert.equal(report.runtime, 'petasos-headless');
    assert.deepEqual(report.summary, {total: 2, passed: 1, failed: 1, durationMs: report.summary.durationMs});
    assert.equal(report.cases.length, 2);
    assert.deepEqual(report.cases.map(c => c.fontScale), [1, 2]);

    const case1x = report.cases[0];
    assert.equal(case1x.ok, true);
    assert.equal(case1x.checks[0].ok, true);
    assert.equal(case1x.checks[0].via, 'initial');
    assert.equal(case1x.checks[0].scrollSteps, 0);

    const case2x = report.cases[1];
    assert.equal(case2x.ok, false);
    assert.equal(case2x.checks[0].ok, false);
    assert.ok(['clipped', 'off-screen-unreachable'].includes(case2x.checks[0].reason), `unexpected failure reason: ${case2x.checks[0].reason}`);
    assert.equal(case2x.checks[0].diagnosis?.mounted, true);
    assert.ok(case2x.evidence?.screenshot, 'expected failure screenshot path');
    const shotPath = resolve(fixture.dir, case2x.evidence.screenshot);
    assert.ok(shotPath.startsWith(resolve(artifactsDir) + '/'), `expected screenshot inside ${artifactsDir}, got ${shotPath}`);
    assert.ok(existsSync(shotPath) && statSync(shotPath).size > 0, `expected non-empty screenshot at ${shotPath}`);

    // Ensure verify did not overwrite active session bundle path.
    assert.deepEqual(readFileSync(sessionBundle), sentinel, 'verify must use separate bundle path from active session');
    assert.ok(existsSync(join(fixture.projectDir, 'build', `${primaryPlatform}-verify.hbc`)), 'expected dedicated verify bundle path');
    console.log(`ok    clipped fixture @ 1x pass / 2x fail (${case2x.checks[0].reason}), artifact saved, session bundle untouched`);
  } finally {
    fixture.cleanup();
  }
}

// 3. Fixed ScrollView fixture @ 1x and 2x: passes at 1x (initial) and 2x (scroll) with flow and artifacts.
{
  const fixture = createVerifyFixture({platform: primaryPlatform, variant: 'fixed', rn});
  try {
    const flowPath = join(fixture.dir, 'verify.flow.json');
    writeFileSync(flowPath, JSON.stringify({
      version: 1,
      steps: [
        {command: 'wait', args: ['--id', fixture.targets.content]},
      ],
    }));
    const configPath = join(fixture.dir, 'verify.json');
    writeFileSync(configPath, JSON.stringify({
      version: 1,
      devices: [primaryPreset],
      fontScales: [1, 2],
      flow: 'verify.flow.json',
      checks: {
        reachable: [
          {
            selector: `id:${fixture.targets.add}`,
            scrollContainer: `id:${fixture.targets.content}`,
            maxScrolls: 12,
          },
        ],
      },
    }));
    // The scroll view can cover the viewport center but miss the start of a full-screen swipe.
    const auto = runVerify(
      ['--device', primaryPreset, '--font-scale', '2', '--reachable', 'id:add', '--json'],
      {cwd: fixture.dir, env: {PETASOS_RN: rn}},
    );
    assert.equal(auto.status, 0, auto.stdout + auto.stderr);
    assert.equal(parseJsonStdout(auto, 'automatic scroll container').cases[0].checks[0].via, 'scroll');

    const artifactsDir = join(fixture.dir, 'artifacts-fixed');
    const res = runVerify(
      ['--config', configPath, '--artifacts-dir', artifactsDir, '--json'],
      {cwd: fixture.dir, env: {PETASOS_RN: rn}},
    );
    assert.equal(res.status, 0, `Expected fixed matrix to exit 0, got ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    const report = parseJsonStdout(res, 'fixed matrix');
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.ok, true);
    assert.equal(report.exitCode, 0);
    assert.equal(report.runtime, 'petasos-headless');
    assert.equal(report.summary.total, 2);
    assert.equal(report.summary.passed, 2);
    assert.equal(report.summary.failed, 0);
    assert.deepEqual(report.cases.map(c => c.fontScale), [1, 2]);

    assert.equal(report.cases[0].ok, true);
    assert.equal(report.cases[0].checks[0].via, 'initial');
    assert.equal(report.cases[0].flow.ok, true);
    assert.ok(report.cases[0].flow.steps >= 1);

    assert.equal(report.cases[1].ok, true);
    assert.equal(report.cases[1].checks[0].via, 'scroll');
    assert.ok(report.cases[1].checks[0].scrollSteps >= 1);
    assert.equal(report.cases[1].flow.ok, true);
    const bounds = report.cases[1].checks[0].target?.bounds;
    assert.ok(bounds && bounds.visibleRect.height >= bounds.rect.height - 1, 'reached button must be unclipped');

    // Also confirm text mode exits 0 and prints deterministic summary.
    const textRes = runVerify(['--config', configPath], {cwd: fixture.dir, env: {PETASOS_RN: rn}});
    assert.equal(textRes.status, 0);
    assert.match(textRes.stdout, /petasos verify \(headless host — not a physical device\)/);
    assert.match(textRes.stdout, /Summary: 2\/2 passed, 0 failed/);
    console.log('ok    fixed fixture @ 1x initial / 2x scroll with config + flow passes');
  } finally {
    fixture.cleanup();
  }
}

// 4. Flow with secret reference: secret is redacted from output and missing secret exits 2.
{
  const fixture = createVerifyFixture({platform: primaryPlatform, variant: 'fixed', rn});
  try {
    const secretValue = 'S3cr3t-Verify-Token-42!';
    const flowPath = join(fixture.dir, 'secret.flow.json');
    writeFileSync(flowPath, JSON.stringify({
      version: 1,
      steps: [
        {command: 'find', args: ['--id', '${PETASOS_SECRET_VERIFY_TARGET}']},
      ],
    }));
    const missingSecret = runVerify(
      ['--device', primaryPreset, '--font-scale', '1', '--flow', flowPath, '--json'],
      {cwd: fixture.dir, env: {PETASOS_RN: rn}},
    );
    assert.equal(missingSecret.status, 2);
    const missingPayload = parseJsonStdout(missingSecret, 'missing secret');
    assert.equal(missingPayload.exitCode, 2);
    assert.equal(missingPayload.ok, false);

    const withSecret = runVerify(
      ['--device', primaryPreset, '--font-scale', '1', '--flow', flowPath, '--json'],
      {cwd: fixture.dir, env: {PETASOS_RN: rn, PETASOS_SECRET_VERIFY_TARGET: secretValue}},
    );
    assert.equal(withSecret.status, 1, `Expected flow failure for missing secret id, got ${withSecret.status}`);
    assert.equal(withSecret.stdout.includes(secretValue), false, 'secret value must not appear in stdout');
    assert.equal(withSecret.stderr.includes(secretValue), false, 'secret value must not appear in stderr');
    const payload = parseJsonStdout(withSecret, 'secret redaction');
    assert.equal(payload.cases[0].ok, false);
    assert.equal(payload.cases[0].flow.ok, false);
    console.log('ok    missing secret exits 2 and resolved secret is redacted from output');
  } finally {
    fixture.cleanup();
  }
}
