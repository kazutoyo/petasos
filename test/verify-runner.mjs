// Tests for src/verify-host.mjs and src/verify-runner.mjs:
// - isolated env hygiene, verifyDevice validation, timeout/abort reaping, host failures,
// - network mocks & console/URL/secret redaction, flow execution & screenshot containment,
// - and end-to-end real headless host runs against test/verify-fixture.mjs when PETASOS_RN/.rn is available.
import assert from 'node:assert/strict';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {prepareProjectBundle, prepareProjectHost} from '../src/project.mjs';
import {buildCaseEnv} from '../src/verify-host.mjs';
import {runVerifyCase} from '../src/verify-runner.mjs';
import {availableFixturePlatforms, createVerifyFixture, defaultRnDir} from './verify-fixture.mjs';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log(`  ok   ${name}`);
  passed++;
}

function makeDeviceEnv(overrides = {}) {
  return {
    platform: 'android',
    width: 411.43,
    height: 923.43,
    scale: 2.625,
    fontScale: 1,
    insets: {top: 24, bottom: 24, left: 0, right: 0},
    colorScheme: 'light',
    brand: 'google',
    manufacturer: 'Google',
    model: 'Pixel 9',
    modelId: null,
    deviceName: 'Pixel 9',
    designName: 'tokay',
    productName: 'tokay',
    osName: 'Android',
    osVersion: '15',
    apiLevel: 35,
    keyboardHeight: 328,
    ...overrides,
  };
}

function makeEntry(id = 'pixel-9@1x', envOverrides = {}) {
  const env = makeDeviceEnv(envOverrides);
  return {
    id,
    platform: env.platform,
    device: {
      name: id.split('@')[0],
      model: env.model,
      width: env.width,
      height: env.height,
      scale: env.scale,
      fontScale: env.fontScale,
      colorScheme: env.colorScheme,
    },
    env,
  };
}

function makeProject(dir, {networkSource = "export const network = () => new Response('ok');\n", flow = null} = {}) {
  const appDir = join(dir, 'app');
  const project = join(appDir, 'petasos');
  const artifactsDir = join(dir, 'artifacts');
  mkdirSync(project, {recursive: true});
  mkdirSync(artifactsDir, {recursive: true});
  writeFileSync(join(project, 'bundle.sh'), '#!/bin/bash\nexit 0\n', {mode: 0o755});
  writeFileSync(join(project, 'mocks.js'), '');
  writeFileSync(join(project, 'network.mts'), networkSource);
  let flowPath;
  if (flow) {
    flowPath = join(dir, 'flow.json');
    writeFileSync(flowPath, JSON.stringify(flow));
  }
  return {appDir, project, artifactsDir, flowPath};
}

function makePlan({project, artifactsDir, flowPath, secrets = {}, checks = [], timeoutMs = 5000, settleMs = 500, clock, link, diagnostics = []}) {
  return {
    project,
    json: true,
    cases: [],
    checks,
    warnings: [],
    matrix: {devices: ['pixel-9'], fontScales: [1]},
    ...(flowPath && {flowPath}),
    secrets,
    ...(link !== undefined && {link}),
    ...(clock !== undefined && {clock}),
    allowMismatch: false,
    concurrency: 1,
    timeoutMs,
    settleMs,
    maxScrolls: 12,
    artifactsDir,
    artifactsDefault: false,
    diagnostics,
    failOn: [],
  };
}

function makeFakeTester(dir, scriptBody) {
  const file = join(dir, `fake-tester-${Math.random().toString(16).slice(2)}.mjs`);
  const source = `#!/usr/bin/env node
import {writeFileSync} from 'node:fs';
import {createInterface} from 'node:readline';

const envDevice = JSON.parse(process.env.PETASOS_DEVICE || '{}');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const emit = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
let virtualMs = 0;

function replyOk(value = {}) {
  emit({type: 'lc', ok: true, value, virtualMs});
  emit({type: 'repl-eval-complete'});
}
function replyErr(code, error, stack = '') {
  emit({type: 'lc', ok: false, code, error, stack, virtualMs});
  emit({type: 'repl-eval-complete'});
}

${scriptBody}

let buf = '';
let need = null;
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buf += chunk;
  while (true) {
    if (need === null) {
      const nl = buf.indexOf('\\n');
      if (nl < 0) return;
      need = Number(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
    if (buf.length < need) return;
    const src = buf.slice(0, need);
    buf = buf.slice(need);
    need = null;
    const m = /^\\$\\$petasos\\((.+), ([\\s\\S]*)\\)$/.exec(src);
    if (!m) { replyErr('INTERNAL', 'bad rpc: ' + src); continue; }
    const name = JSON.parse(m[1]);
    const arg = m[2] === 'undefined' ? undefined : JSON.parse(m[2]);
    handle(name, arg);
  }
});
process.stdin.on('end', () => process.exit(0));
`;
  writeFileSync(file, source);
  chmodSync(file, 0o755);
  return file;
}

const pidAlive = pid => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'petasos-verify-runner-test-'));
  return Promise.resolve().then(() => fn(dir)).finally(() => rmSync(dir, {recursive: true, force: true}));
}

await test('buildCaseEnv strips persistent dir, open actions, secrets, and ambient clock', async () => {
  const saved = {
    PETASOS_FILES_DIR: process.env.PETASOS_FILES_DIR,
    PETASOS_OPEN_ACTIONS_FILE: process.env.PETASOS_OPEN_ACTIONS_FILE,
    PETASOS_SECRET_TEST_TOKEN: process.env.PETASOS_SECRET_TEST_TOKEN,
    PETASOS_CLOCK: process.env.PETASOS_CLOCK,
  };
  process.env.PETASOS_FILES_DIR = '/tmp/shared-files';
  process.env.PETASOS_OPEN_ACTIONS_FILE = '/tmp/actions.json';
  process.env.PETASOS_SECRET_TEST_TOKEN = 'super-secret-value';
  process.env.PETASOS_CLOCK = '2020-01-01T00:00:00Z';
  try {
    const entry = makeEntry('pixel-9@2x', {fontScale: 2});
    const envNoClock = buildCaseEnv(entry, undefined);
    assert.equal(envNoClock.PETASOS_FILES_DIR, undefined);
    assert.equal(envNoClock.PETASOS_OPEN_ACTIONS_FILE, undefined);
    assert.equal(envNoClock.PETASOS_SECRET_TEST_TOKEN, undefined);
    assert.equal(envNoClock.PETASOS_CLOCK, undefined);
    assert.deepEqual(JSON.parse(envNoClock.PETASOS_DEVICE), entry.env);

    const envWithClock = buildCaseEnv(entry, '2026-06-01T12:00:00Z');
    assert.equal(envWithClock.PETASOS_CLOCK, '2026-06-01T12:00:00Z');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

await test('verifyDevice mismatch fails closed with screenshot evidence', () => withTemp(async dir => {
  const {project, artifactsDir} = makeProject(dir);
  const tester = makeFakeTester(dir, `
function handle(name, arg) {
  if (name === 'launch') return replyOk({});
  if (name === 'verifyDevice') return replyOk({platform: 'ios', width: 375, height: 667, fontScale: 1});
  if (name === 'report') return replyOk({unsupported: [], omissions: [], empty: [], unhandledRejections: []});
  if (name === 'screenshot') { writeFileSync(arg, PNG); return replyOk({}); }
  replyOk({});
}`);
  const plan = makePlan({project, artifactsDir, settleMs: 0});
  const res = await runVerifyCase(plan, makeEntry('pixel-9@2x', {fontScale: 2}), tester, join(dir, 'bundle.hbc'), new AbortController().signal);
  assert.equal(res.ok, false);
  assert.equal(res.failure?.code, 'HOST_EXITED');
  assert.match(res.failure?.message ?? '', /device profile mismatch/i);
  assert.match(res.failure?.message ?? '', /fontScale expected 2, got 1/);
  assert.ok(res.evidence?.screenshot);
  assert.equal(existsSync(resolve(join(dir, 'app'), res.evidence.screenshot)), true);
}));

await test('timeout kills hanging fake tester and leaves no lingering process', () => withTemp(async dir => {
  const pidFile = join(dir, 'child.pid');
  const {project, artifactsDir} = makeProject(dir);
  const tester = makeFakeTester(dir, `
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
process.stdin.removeAllListeners('end');
setInterval(() => {}, 10000);
function handle(name) {
  if (name === 'launch') return; // intentionally hang
  replyOk({});
}`);
  const plan = makePlan({project, artifactsDir, timeoutMs: 300, settleMs: 0});
  const res = await runVerifyCase(plan, makeEntry(), tester, join(dir, 'bundle.hbc'), new AbortController().signal);
  assert.equal(res.ok, false);
  assert.equal(res.failure?.code, 'TIMEOUT');
  const pid = Number(readFileSync(pidFile, 'utf8').trim());
  assert.ok(Number.isInteger(pid) && pid > 0);
  await new Promise(r => setTimeout(r, 150));
  assert.equal(pidAlive(pid), false, `Expected timed-out child PID ${pid} to be dead`);
}));

await test('pre-aborted signal returns without spawning host', () => withTemp(async dir => {
  const {project, artifactsDir} = makeProject(dir);
  const marker = join(dir, 'spawned');
  const tester = makeFakeTester(dir, `writeFileSync(${JSON.stringify(marker)}, 'yes'); function handle() { replyOk({}); }`);
  const controller = new AbortController();
  controller.abort(new Error('cancelled'));
  const res = await runVerifyCase(makePlan({project, artifactsDir}), makeEntry(), tester, join(dir, 'bundle.hbc'), controller.signal);
  assert.equal(res.ok, false);
  assert.equal(res.failure?.code, 'HOST_EXITED');
  assert.equal(existsSync(marker), false);
}));

await test('missing tester binary fails cleanly with HOST_EXITED', () => withTemp(async dir => {
  const {project, artifactsDir} = makeProject(dir);
  const res = await runVerifyCase(
    makePlan({project, artifactsDir}),
    makeEntry(),
    join(dir, 'does-not-exist-tester'),
    join(dir, 'bundle.hbc'),
    new AbortController().signal,
  );
  assert.equal(res.ok, false);
  assert.equal(res.failure?.code, 'HOST_EXITED');
}));

await test('unexpected host exit captures redacted stderr tail', () => withTemp(async dir => {
  const secret = 'tok_live_SECRET987654';
  const {project, artifactsDir} = makeProject(dir);
  const tester = makeFakeTester(dir, `
function handle(name) {
  if (name === 'launch') {
    process.stderr.write('boom with ${secret} and https://user:pw@example.com/path?api_key=abc#frag\\n');
    setTimeout(() => process.exit(42), 10);
    return;
  }
  replyOk({});
}`);
  const res = await runVerifyCase(
    makePlan({project, artifactsDir, secrets: {PETASOS_SECRET_API: secret}}),
    makeEntry(),
    tester,
    join(dir, 'bundle.hbc'),
    new AbortController().signal,
  );
  assert.equal(res.ok, false);
  assert.equal(res.failure?.code, 'HOST_EXITED');
  assert.match(res.failure?.message ?? '', /exit code 42/);
  assert.equal(JSON.stringify(res).includes(secret), false);
  assert.equal(JSON.stringify(res).includes('api_key=abc'), false);
  assert.equal(JSON.stringify(res).includes('user:pw'), false);
}));

await test('APP_CRASHED and UNSUPPORTED_NATIVE collect report and atomic screenshot', () => withTemp(async dir => {
  const {project, artifactsDir} = makeProject(dir);
  for (const code of ['APP_CRASHED', 'UNSUPPORTED_NATIVE']) {
    const tester = makeFakeTester(dir, `
function handle(name, arg) {
  if (name === 'launch') return replyErr(${JSON.stringify(code)}, 'fatal ${code}');
  if (name === 'report') return replyOk({unsupported: ${code === 'UNSUPPORTED_NATIVE' ? "['FakeTurbo']" : '[]'}, omissions: ['o1'], empty: [], unhandledRejections: ['r1']});
  if (name === 'screenshot') { writeFileSync(arg, PNG); return replyOk({}); }
  replyOk({});
}`);
    const res = await runVerifyCase(makePlan({project, artifactsDir, settleMs: 0}), makeEntry(`pixel-9-${code}@1x`), tester, join(dir, 'bundle.hbc'), new AbortController().signal);
    assert.equal(res.ok, false);
    assert.equal(res.failure?.code, code);
    assert.ok(res.evidence?.screenshot);
    assert.deepEqual(res.evidence?.omissions, ['o1']);
    assert.deepEqual(res.evidence?.unhandledRejections, ['r1']);
  }
}));

await test('host exiting during final report cannot pass', () => withTemp(async dir => {
  const {project, artifactsDir} = makeProject(dir);
  const tester = makeFakeTester(dir, `
function handle(name, arg) {
  if (name === 'verifyDevice') return replyOk({platform: envDevice.platform, width: envDevice.width, height: envDevice.height, fontScale: envDevice.fontScale});
  if (name === 'report') process.exit(17);
  if (name === 'screenshot') { writeFileSync(arg, PNG); return replyOk({}); }
  replyOk({});
}`);
  const res = await runVerifyCase(makePlan({project, artifactsDir, settleMs: 0}), makeEntry(), tester, join(dir, 'bundle.hbc'), new AbortController().signal);
  assert.equal(res.ok, false);
  assert.equal(res.failure?.code, 'HOST_EXITED');
}));

await test('late unsupported native module in report fails closed', () => withTemp(async dir => {
  const {project, artifactsDir} = makeProject(dir);
  const tester = makeFakeTester(dir, `
function handle(name, arg) {
  if (name === 'verifyDevice') return replyOk({platform: envDevice.platform, width: envDevice.width, height: envDevice.height, fontScale: envDevice.fontScale});
  if (name === 'report') return replyOk({unsupported: ['CameraModule'], omissions: [], empty: [], unhandledRejections: []});
  if (name === 'screenshot') { writeFileSync(arg, PNG); return replyOk({}); }
  replyOk({});
}`);
  const res = await runVerifyCase(makePlan({project, artifactsDir, settleMs: 0}), makeEntry(), tester, join(dir, 'bundle.hbc'), new AbortController().signal);
  assert.equal(res.ok, false);
  assert.equal(res.failure?.code, 'UNSUPPORTED_NATIVE');
  assert.deepEqual(res.evidence?.unsupported, ['CameraModule']);
}));

await test('network mocks answer requests and unanswered URLs/console logs are sanitized', () => withTemp(async dir => {
  const secret = 's3cr3t-pass-xyz';
  const networkSource = `
export function network(req) {
  const url = new URL(req.url);
  if (url.pathname === '/ok') return new Response(JSON.stringify({hello: 'world'}), {status: 200, headers: {'content-type': 'application/json'}});
  return undefined;
}
`;
  const {project, artifactsDir} = makeProject(dir, {networkSource});
  const tester = makeFakeTester(dir, `
const responses = [];
function handle(name, arg) {
  if (name === 'launch') {
    emit({type: 'request', id: 1, method: 'GET', url: 'https://api.example.com/ok?token=topsecret'});
    emit({type: 'request', id: 2, method: 'GET', url: 'https://u:p@api.example.com/missing?key=${secret}#h'});
    emit({type: 'console-log', level: 'error', message: 'failed with ${secret} at https://u:p@api.example.com/x?a=1'});
    return replyOk({});
  }
  if (name === 'respond') {
    responses.push(arg);
    if (responses.length === 2) {
      const ok = responses.find(r => r.id === 1);
      if (ok?.status !== 200) return replyErr('APP_CRASHED', 'mock did not answer /ok');
    }
    return replyOk({});
  }
  if (name === 'verifyDevice') return replyOk({platform: envDevice.platform, width: envDevice.width, height: envDevice.height, fontScale: envDevice.fontScale});
  if (name === 'report') return replyOk({unsupported: ['FailForEvidence'], omissions: [], empty: [], unhandledRejections: []});
  if (name === 'screenshot') { writeFileSync(arg, PNG); return replyOk({}); }
  replyOk({});
}`);
  const res = await runVerifyCase(
    makePlan({project, artifactsDir, settleMs: 0, secrets: {PETASOS_SECRET_PW: secret}}),
    makeEntry(),
    tester,
    join(dir, 'bundle.hbc'),
    new AbortController().signal,
  );
  assert.equal(res.ok, false);
  assert.equal(res.failure?.code, 'UNSUPPORTED_NATIVE');
  const serialized = JSON.stringify(res);
  assert.equal(serialized.includes(secret), false, 'secret leaked in result');
  assert.equal(serialized.includes('u:p@'), false, 'credentials leaked in result');
  assert.equal(serialized.includes('key='), false, 'query leaked in result');
  assert.equal(serialized.includes('a=1'), false, 'query leaked in console log');
  assert.ok(res.evidence?.unanswered.length === 1);
  assert.ok(res.evidence?.logs.length === 1);
}));

await test('flow execution runs secrets safely, strips them from host env, and blocks screenshot escape', () => withTemp(async dir => {
  const secret = 'hunter2-verify-secret';
  const flow = {
    version: 1,
    steps: [
      {command: 'fill', args: ['--id', 'password', '${PETASOS_SECRET_PW}']},
      {command: 'screenshot', args: ['inside.png']},
    ],
  };
  const {project, artifactsDir, flowPath} = makeProject(dir, {flow});
  const secretSeenInEnv = join(dir, 'env-check.json');
  const tester = makeFakeTester(dir, `
writeFileSync(${JSON.stringify(secretSeenInEnv)}, JSON.stringify(Object.keys(process.env).filter(k => k.startsWith('PETASOS_SECRET_'))));
function handle(name, arg) {
  if (name === 'verifyDevice') return replyOk({platform: envDevice.platform, width: envDevice.width, height: envDevice.height, fontScale: envDevice.fontScale});
  if (name === 'observe') {
    if (arg?.advance) virtualMs += arg.advance;
    return replyOk({
      viewport: {width: envDevice.width, height: envDevice.height},
      keyboardVisible: false,
      root: {
        id: 'root', role: 'generic', rect: {x: 0, y: 0, width: envDevice.width, height: envDevice.height}, states: {hidden: false},
        children: [
          {id: '10', role: 'textbox', testId: 'password', rect: {x: 10, y: 10, width: 200, height: 40}, states: {hidden: false, disabled: false, secure: true}, children: []},
        ],
      },
    });
  }
  if (name === 'fill') return replyOk({});
  if (name === 'screenshot') { writeFileSync(arg, PNG); return replyOk({}); }
  if (name === 'report') return replyOk({unsupported: [], omissions: [], empty: [], unhandledRejections: []});
  if (name === 'advance') { virtualMs += arg.ms; return replyOk({}); }
  replyOk({});
}`);
  const prevSecret = process.env.PETASOS_SECRET_PW;
  process.env.PETASOS_SECRET_PW = secret;
  try {
    const res = await runVerifyCase(
      makePlan({project, artifactsDir, flowPath, secrets: {PETASOS_SECRET_PW: secret}, settleMs: 1000}),
      makeEntry(),
      tester,
      join(dir, 'bundle.hbc'),
      new AbortController().signal,
    );
    assert.equal(res.ok, true);
    assert.equal(res.flow.ok, true);
    assert.equal(res.flow.steps, 2);
    assert.equal(res.virtualMs, 1032); // 2x500ms settle + 1x32ms observe after fill
    assert.equal(res.evidence, null);
    assert.deepEqual(JSON.parse(readFileSync(secretSeenInEnv, 'utf8')), []);
    assert.equal(existsSync(join(artifactsDir, 'pixel-9-1x-flow', 'inside.png')), true);
    assert.equal(JSON.stringify(res).includes(secret), false);
  } finally {
    if (prevSecret === undefined) delete process.env.PETASOS_SECRET_PW;
    else process.env.PETASOS_SECRET_PW = prevSecret;
  }

  // Screenshot escape must fail the flow and never write outside artifactsDir.
  const escapeTarget = join(dir, 'escaped.png');
  const escapeFlowPath = join(dir, 'escape-flow.json');
  writeFileSync(escapeFlowPath, JSON.stringify({version: 1, steps: [{command: 'screenshot', args: ['../../escaped.png']}]}));
  const resEscape = await runVerifyCase(
    makePlan({project, artifactsDir, flowPath: escapeFlowPath, settleMs: 0}),
    makeEntry(),
    tester,
    join(dir, 'bundle.hbc'),
    new AbortController().signal,
  );
  assert.equal(resEscape.ok, false);
  assert.equal(resEscape.failure?.code, 'FLOW_FAILED');
  assert.equal(resEscape.flow.failedStep?.step, 1);
  assert.equal(resEscape.flow.failedStep?.command, 'screenshot');
  assert.match(resEscape.flow.failedStep?.message ?? '', /artifacts directory/i);
  assert.equal(existsSync(escapeTarget), false);
}));

await test('flow failure redacts secret from error message', () => withTemp(async dir => {
  const secret = 'my-super-secret-fill-42';
  const flow = {version: 1, steps: [{command: 'fill', args: ['--id', 'password', '${PETASOS_SECRET_PW}']}]};
  const {project, artifactsDir, flowPath} = makeProject(dir, {flow});
  const tester = makeFakeTester(dir, `
function handle(name, arg) {
  if (name === 'verifyDevice') return replyOk({platform: envDevice.platform, width: envDevice.width, height: envDevice.height, fontScale: envDevice.fontScale});
  if (name === 'observe') return replyOk({
    viewport: {width: envDevice.width, height: envDevice.height}, keyboardVisible: false,
    root: {
      id: 'root', role: 'generic', rect: {x: 0, y: 0, width: envDevice.width, height: envDevice.height}, states: {hidden: false},
      children: [{id: '10', role: 'textbox', testId: 'password', rect: {x: 10, y: 10, width: 200, height: 40}, states: {hidden: false, disabled: false, secure: true}, children: []}],
    },
  });
  if (name === 'fill') return replyErr('NOT_ACTIONABLE', 'rejected value ${secret}');
  if (name === 'screenshot') { writeFileSync(arg, PNG); return replyOk({}); }
  if (name === 'report') return replyOk({unsupported: [], omissions: [], empty: [], unhandledRejections: []});
  replyOk({});
}`);
  const res = await runVerifyCase(
    makePlan({project, artifactsDir, flowPath, secrets: {PETASOS_SECRET_PW: secret}, settleMs: 0}),
    makeEntry(),
    tester,
    join(dir, 'bundle.hbc'),
    new AbortController().signal,
  );
  assert.equal(res.ok, false);
  assert.equal(res.failure?.code, 'FLOW_FAILED');
  assert.equal(res.flow.failedStep?.step, 1);
  assert.equal(JSON.stringify(res).includes(secret), false);
}));

// Real headless host integration tests (when .rn / PETASOS_RN is present).
const rn = defaultRnDir();
const platforms = availableFixturePlatforms(rn);
if (platforms.length) {
  const platform = platforms.includes('ios') && process.platform === 'darwin' ? 'ios' : platforms[0];
  await test(`real host (${platform}): fixed fixture passes at 1x/2x, clipped fixture fails at 2x with PNG`, async () => {
    const savedRn = process.env.PETASOS_RN;
    process.env.PETASOS_RN = rn;
    const savedFilesDir = process.env.PETASOS_FILES_DIR;
    process.env.PETASOS_FILES_DIR = join(tmpdir(), 'petasos-should-be-ignored-files-dir');
    try {
      const hostInfo = await prepareProjectHost(resolve(import.meta.dirname, '..'), {allowMismatch: true});
      const checks = [{selector: 'id:add', maxScrolls: 12, allowDisabled: false}];
      const baseDims = platform === 'ios'
        ? {width: 375, height: 667, scale: 2, insets: {top: 20, bottom: 0, left: 0, right: 0}, brand: 'Apple', manufacturer: 'Apple', model: 'iPhone SE', osName: 'iOS', osVersion: '18.0', apiLevel: null}
        : {width: 411.43, height: 923.43, scale: 2.625, insets: {top: 24, bottom: 24, left: 0, right: 0}, brand: 'google', manufacturer: 'Google', model: 'Pixel 9', osName: 'Android', osVersion: '15', apiLevel: 35};

      // Fixed fixture (ScrollView): passes at 1x (initial) and 2x (scroll).
      const fixed = createVerifyFixture({platform, variant: 'fixed', rn});
      try {
        const bundlePath = await prepareProjectBundle(fixed.projectDir, platform, hostInfo, {quiet: true, allowMismatch: true});
        const artifactsDir = join(fixed.dir, 'artifacts');
        for (const fontScale of [1, 2]) {
          const entry = makeEntry(`${platform}@${fontScale}x`, {platform, ...baseDims, fontScale});
          const res = await runVerifyCase(
            makePlan({project: fixed.projectDir, artifactsDir, checks, settleMs: 1000, timeoutMs: 30000}),
            entry,
            hostInfo.tester,
            bundlePath,
            new AbortController().signal,
          );
          assert.equal(res.ok, true, `Expected fixed ${platform}@${fontScale}x to pass, got: ${JSON.stringify(res.failure)} ${JSON.stringify(res.checks)}`);
          assert.equal(res.checks.length, 1);
          assert.equal(res.checks[0].ok, true);
          assert.equal(res.evidence, null);
        }
      } finally {
        fixed.cleanup();
      }

      // Clipped fixture (non-scrollable View): fails at 2x with PNG screenshot evidence.
      const clipped = createVerifyFixture({platform, variant: 'clipped', rn});
      try {
        const bundlePath = await prepareProjectBundle(clipped.projectDir, platform, hostInfo, {quiet: true, allowMismatch: true});
        const artifactsDir = join(clipped.dir, 'artifacts');
        const entry1 = makeEntry(`${platform}@1x`, {platform, ...baseDims, fontScale: 1});
        const res1 = await runVerifyCase(
          makePlan({project: clipped.projectDir, artifactsDir, checks, settleMs: 1000, timeoutMs: 30000}),
          entry1,
          hostInfo.tester,
          bundlePath,
          new AbortController().signal,
        );
        assert.equal(res1.ok, true, `Expected clipped ${platform}@1x to pass, got: ${JSON.stringify(res1.failure)} ${JSON.stringify(res1.checks)}`);

        const entry2 = makeEntry(`${platform}@2x`, {platform, ...baseDims, fontScale: 2});
        const res2 = await runVerifyCase(
          makePlan({project: clipped.projectDir, artifactsDir, checks, settleMs: 1000, timeoutMs: 30000}),
          entry2,
          hostInfo.tester,
          bundlePath,
          new AbortController().signal,
        );
        assert.equal(res2.ok, false);
        assert.equal(res2.failure?.code, 'REACHABLE_CHECK_FAILED');
        assert.equal(res2.checks[0]?.ok, false);
        assert.ok(res2.checks[0]?.reason === 'off-screen-unreachable' || res2.checks[0]?.reason === 'clipped', `unexpected reason: ${res2.checks[0]?.reason}`);
        assert.ok(res2.evidence?.screenshot);
        const shotFile = resolve(clipped.dir, res2.evidence.screenshot);
        assert.equal(existsSync(shotFile), true);
        const png = readFileSync(shotFile);
        assert.ok(png.length > 100);
        assert.deepEqual(png.subarray(0, 8), PNG_MAGIC);
      } finally {
        clipped.cleanup();
      }
    } finally {
      if (savedRn === undefined) delete process.env.PETASOS_RN;
      else process.env.PETASOS_RN = savedRn;
      if (savedFilesDir === undefined) delete process.env.PETASOS_FILES_DIR;
      else process.env.PETASOS_FILES_DIR = savedFilesDir;
    }
  });
} else {
  console.log('  skip real host integration test (no .rn base bundles found)');
}

console.log(`verify-runner: ${passed} tests passed`);
