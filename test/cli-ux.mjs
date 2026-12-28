// Tests for CLI UX options (--device, --color-scheme, --clock, --json), device presets, and adapter options.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DEVICE_PRESETS, mergeDeviceEnvs, parseDeviceEnv, resolveClockOption, resolveDeviceOption} from '../src/device.mjs';
import {petasos} from '../adapters/e2e/index.ts';

const root = join(import.meta.dirname, '..');
const cli = join(root, 'src/cli.mjs');

// 1. Device presets and JSON overrides
{
  const se = resolveDeviceOption('iphone-se');
  assert.equal(se.platform, 'ios');
  assert.equal(se.width, 375);
  assert.equal(se.height, 667);
  assert.equal(se.scale, 2);

  const darkPad = resolveDeviceOption('ipad-pro', {colorScheme: 'dark'});
  assert.equal(darkPad.colorScheme, 'dark');
  assert.equal(darkPad.width, 1024);

  const custom = resolveDeviceOption('{"width":390,"height":844,"fontScale":1.5}', {platform: 'ios', colorScheme: 'dark'});
  assert.equal(custom.platform, 'ios');
  assert.equal(custom.width, 390);
  assert.equal(custom.fontScale, 1.5);
  assert.equal(custom.colorScheme, 'dark');

  assert.throws(() => resolveDeviceOption('unknown-phone'), /Unknown device preset/);
  assert.throws(() => resolveDeviceOption('iphone-17', {colorScheme: 'sepia'}), /--color-scheme must be light or dark/);
  assert.throws(() => resolveDeviceOption({width: -10}), /device\.width must be a positive number/);
  assert.throws(() => parseDeviceEnv('not-json'), /Invalid PETASOS_DEVICE JSON/);

  const merged = mergeDeviceEnvs(
    {platform: 'ios', width: 402, insets: {top: 62, bottom: 34}},
    {insets: {left: 10}, colorScheme: 'dark'},
  );
  assert.deepEqual(merged.insets, {top: 62, bottom: 34, left: 10});
  assert.equal(merged.colorScheme, 'dark');
  assert.ok('pixel-9' in DEVICE_PRESETS);
}

// 2. Clock option normalization
{
  assert.equal(resolveClockOption(undefined), undefined);
  assert.equal(resolveClockOption(1700000000000), '1700000000000');
  assert.equal(resolveClockOption('2026-06-01T12:00:00Z'), '2026-06-01T12:00:00Z');
  assert.throws(() => resolveClockOption('not-a-date'), /Invalid clock value/);
  assert.throws(() => resolveClockOption(Number.NaN), /finite epoch timestamp/);
}

// 3. `petasos doctor --json` outputs clean machine-readable JSON
{
  const appDir = mkdtempSync(join(tmpdir(), 'petasos-doctor-json-'));
  try {
    writeFileSync(join(appDir, 'package.json'), JSON.stringify({name: 'sample', dependencies: {}}));
    const res = spawnSync(process.execPath, [cli, 'doctor', appDir, '--json'], {encoding: 'utf8'});
    assert.equal(res.status, 1); // missing react-native
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.reactNative, null);
    assert.ok(Array.isArray(parsed.problems) && parsed.problems.length >= 1);
    assert.equal(typeof parsed.host.tag, 'string');
  } finally {
    rmSync(appDir, {recursive: true, force: true});
  }
}

// 4. Adapter PetasosOptions accepts preset string, colorScheme, clock, and initialProps (#2),
//    observe() measures advance from the end of the previous read (#4),
//    and respond() waits in queue behind slow observe() without prematurely timing out (#5).
{
  const dir = mkdtempSync(join(tmpdir(), 'petasos-adapter-opts-'));
  const fakeTester = join(dir, 'fake-tester.mjs');
  const envLog = join(dir, 'env.json');
  const cmdLog = join(dir, 'cmds.json');
  writeFileSync(fakeTester, `#!/usr/bin/env node
import {writeFileSync} from 'node:fs';
writeFileSync(${JSON.stringify(envLog)}, JSON.stringify({
  PETASOS_DEVICE: process.env.PETASOS_DEVICE,
  PETASOS_CLOCK: process.env.PETASOS_CLOCK,
}));
const seen = [];
let buf = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const nl = buf.indexOf(10);
    if (nl < 0) break;
    const len = Number(buf.subarray(0, nl).toString());
    if (buf.length < nl + 1 + len) break;
    const body = buf.subarray(nl + 1, nl + 1 + len).toString();
    buf = buf.subarray(nl + 1 + len);
    const m = /^\\$\\$petasos\\("([^"]+)", (.*)\\)$/.exec(body);
    if (!m) continue;
    const [, cmd, raw] = m;
    const arg = raw === 'undefined' ? undefined : JSON.parse(raw);
    seen.push({cmd, arg});
    writeFileSync(${JSON.stringify(cmdLog)}, JSON.stringify(seen));
    const reply = value => {
      console.log(JSON.stringify({type: 'lc', ok: true, value, virtualMs: 0, inFlight: 0}));
      console.log(JSON.stringify({type: 'repl-eval-complete'}));
    };
    if (cmd === 'observe') {
      // Simulate slow frame rendering (700ms) while a network request resolves mid-observe (#4 & #5)
      if (seen.filter(s => s.cmd === 'observe').length === 1) {
        console.log(JSON.stringify({type: 'request', id: 1, url: 'https://example.test/slow', method: 'GET', headers: {}}));
      }
      setTimeout(() => reply({root: {id: 'root', role: 'generic', rect: {x: 0, y: 0, width: 375, height: 667}, states: {}, children: []}, viewport: {width: 375, height: 667}, keyboardVisible: false}), 700);
    } else {
      reply({});
    }
  }
});
`);
  chmodSync(fakeTester, 0o755);
  try {
    const engine = petasos({
      tester: fakeTester,
      bundle: join(dir, 'dummy.hbc'),
      platform: 'ios',
      device: 'iphone-se',
      colorScheme: 'dark',
      clock: '2026-06-01T12:00:00Z',
      initialProps: {screen: 'settings'},
      network: async () => new Response('ok'),
    });
    const ctx = {signal: AbortSignal.timeout(10_000), artifactsDir: dir, appLog() {}};
    await engine.startAttempt(ctx);
    const opCtx = {signal: AbortSignal.timeout(10_000), timeoutMs: 10_000};
    await engine.observe(opCtx);
    await engine.observe(opCtx);
    await engine.observe(opCtx);
    await engine.endAttempt(ctx);
    const fs = await import('node:fs');
    const seenEnv = JSON.parse(fs.readFileSync(envLog, 'utf8'));
    const dev = JSON.parse(seenEnv.PETASOS_DEVICE);
    assert.equal(dev.model, 'iPhone SE');
    assert.equal(dev.width, 375);
    assert.equal(dev.colorScheme, 'dark');
    assert.equal(seenEnv.PETASOS_CLOCK, '2026-06-01T12:00:00Z');

    const cmds = JSON.parse(fs.readFileSync(cmdLog, 'utf8'));
    const launch = cmds.find(c => c.cmd === 'launch');
    assert.deepEqual(launch.arg.initialProps, {screen: 'settings'});
    // #4: Subsequent observe() calls must NOT include the 700ms render time of the previous observe
    const observes = cmds.filter(c => c.cmd === 'observe');
    assert.equal(observes[0].arg.advance, 0);
    assert.equal(observes[1].arg.advance, 500);
    assert.equal(observes[2].arg.advance, 500);
    // #5: Network response arrived during slow observe and was delivered via respond without crashing host
    assert.ok(cmds.some(c => c.cmd === 'respond'));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

// 5. `src/host.ts` startTimerOnSend allows respond to wait in queue longer than its own timeout (#5)
{
  const dir = mkdtempSync(join(tmpdir(), 'petasos-host-queue-'));
  const fakeTester = join(dir, 'slow-tester.mjs');
  writeFileSync(fakeTester, `#!/usr/bin/env node
let buf = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const nl = buf.indexOf(10);
    if (nl < 0) break;
    const len = Number(buf.subarray(0, nl).toString());
    if (buf.length < nl + 1 + len) break;
    const body = buf.subarray(nl + 1, nl + 1 + len).toString();
    buf = buf.subarray(nl + 1 + len);
    const m = /^\\$\\$petasos\\("([^"]+)", (.*)\\)$/.exec(body);
    if (!m) continue;
    const [, cmd] = m;
    const delay = cmd === 'observe' ? 400 : 10;
    setTimeout(() => {
      console.log(JSON.stringify({type: 'lc', ok: true, value: {cmd}, virtualMs: 0, inFlight: 0}));
      console.log(JSON.stringify({type: 'repl-eval-complete'}));
    }, delay);
  }
});
`);
  chmodSync(fakeTester, 0o755);
  try {
    const {spawnHost} = await import('../adapters/e2e/host.ts');
    const host = spawnHost(fakeTester, join(dir, 'dummy.hbc'), process.env, {signal: AbortSignal.timeout(5000), appLog() {}});
    const p1 = host.request('observe', {advance: 0}, {signal: AbortSignal.timeout(5000), timeoutMs: 2000});
    // Queued behind 400ms observe, with only 150ms execution timeout: must succeed because timer starts on send
    const p2 = host.request('respond', {id: 1}, {signal: AbortSignal.timeout(5000), timeoutMs: 150}, {startTimerOnSend: true});
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.deepEqual(r1, {cmd: 'observe'});
    assert.deepEqual(r2, {cmd: 'respond'});
    await host.stop();
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

console.log('ok  cli-ux');
