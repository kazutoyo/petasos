// Tests for CLI UX options (--device, --color-scheme, --clock, --json), device presets, and adapter options.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DEVICE_PRESETS, mergeDeviceEnvs, parseDeviceEnv, resolveClockOption, resolveDeviceOption} from '../src/device.mts';
import {isTestedReactNative} from '../src/host.mts';
import {petasos} from '../adapters/e2e/index.ts';

const root = join(import.meta.dirname, '..');
const cli = join(root, 'src/cli.mts');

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

// 6. `petasos doctor` reports tested vs untested React Native minor lines as a note (not a failure) (#15)
{
  assert.equal(isTestedReactNative('0.89.0-rc.1'), true);
  assert.equal(isTestedReactNative('0.88.invalid'), false);
  assert.equal(isTestedReactNative('0.88.01'), false);
  assert.equal(isTestedReactNative('0.88.1-rc..1'), false);
  for (const [rnVer, expectTested] of [['0.88.1', true], ['0.76.0', false]]) {
    const appDir = mkdtempSync(join(tmpdir(), 'petasos-doctor-rn-'));
    try {
      writeFileSync(join(appDir, 'package.json'), JSON.stringify({name: 'sample', dependencies: {'react-native': rnVer}}));
      mkdirSync(join(appDir, 'node_modules/react-native'), {recursive: true});
      writeFileSync(join(appDir, 'node_modules/react-native/package.json'), JSON.stringify({name: 'react-native', version: rnVer}));

      const jsonRes = spawnSync(process.execPath, [cli, 'doctor', appDir, '--json'], {encoding: 'utf8'});
      const parsed = JSON.parse(jsonRes.stdout);
      assert.equal(parsed.problems.some(p => /react-native/i.test(p)), false);
      assert.equal(parsed.reactNative.version, rnVer);
      assert.equal(parsed.reactNative.tested, expectTested);
      assert.deepEqual(parsed.reactNative.testedVersions, ['0.88', '0.89']);

      const textRes = spawnSync(process.execPath, [cli, 'doctor', appDir], {encoding: 'utf8'});
      if (expectTested) {
        assert.doesNotMatch(textRes.stdout, /outside the tested versions/);
      } else {
        assert.match(textRes.stdout, /note\s+React Native 0\.76\.0 is outside the tested versions \(0\.88, 0\.89\)/);
      }
    } finally {
      rmSync(appDir, {recursive: true, force: true});
    }
  }
}

// 7. `src/run.mts` captures structured console warnings/errors and frames `__petasosReport` cleanly (#14)
{
  const dir = mkdtempSync(join(tmpdir(), 'petasos-open-logs-'));
  const fakeTester = join(dir, 'log-tester.mjs');
  const flow = join(dir, 'flow.mjs');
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
    if (cmd === 'launch') {
      console.log(JSON.stringify({type: 'console-log', level: 'info', message: '{"unsupported":["spoofed"]}'}));
      console.log(JSON.stringify({type: 'console-log', level: 'warning', message: 'Possible Unhandled Promise Rejection (id: 0):\\nError: boom'}));
      console.log(JSON.stringify({type: 'console-log', level: 'error', message: 'Render warning in MyScreen'}));
      console.log(JSON.stringify({type: 'lc', ok: true, value: {}, virtualMs: 0, inFlight: 0}));
      console.log(JSON.stringify({type: 'repl-eval-complete'}));
    } else if (cmd === 'report') {
      console.log(JSON.stringify({type: 'lc', ok: true, value: {unsupported: [], empty: [], unhandledRejections: ['Error: boom']}, virtualMs: 16, inFlight: 0}));
      console.log(JSON.stringify({type: 'repl-eval-complete'}));
    } else {
      console.log(JSON.stringify({type: 'lc', ok: true, value: {}, virtualMs: 16, inFlight: 0}));
      console.log(JSON.stringify({type: 'repl-eval-complete'}));
    }
  }
});
`);
  chmodSync(fakeTester, 0o755);
  writeFileSync(flow, `export default [['launch', {}], ['report']];\n`);
  try {
    const runRes = spawnSync(process.execPath, [join(root, 'src/run.mts'), fakeTester, join(dir, 'dummy.hbc'), flow, '--quiet'], {encoding: 'utf8'});
    assert.equal(runRes.status, 0, runRes.stderr || runRes.stdout);
    const reportLine = runRes.stdout.split('\n').findLast(l => l.startsWith('{"__petasosReport":true,'));
    assert.ok(reportLine, 'expected framed __petasosReport line');
    const report = JSON.parse(reportLine);
    assert.deepEqual(report.unsupported, []);
    assert.equal(report.logs.length, 2);
    assert.equal(report.logs[0].level, 'warn');
    assert.match(report.logs[0].message, /Possible Unhandled Promise Rejection/);
    assert.equal(report.logs[1].level, 'error');
    assert.equal(report.logs[1].message, 'Render warning in MyScreen');
    assert.deepEqual(report.unhandledRejections, ['Error: boom']);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

// 8. Real Hermes/Fantom captures unhandled promise rejections and console errors in src/run.mts report (#14)
{
  const rn = join(root, '.rn');
  const tester = join(rn, 'private/react-native-fantom/build/tester-opt/fantom_tester');
  const {existsSync} = await import('node:fs');
  if (existsSync(tester)) {
    const dir = mkdtempSync(join(tmpdir(), 'petasos-fantom-rej-'));
    try {
      const js = join(dir, 'app.js');
      const hbc = join(dir, 'app.hbc');
      const flow = join(dir, 'flow.mjs');
      writeFileSync(js, `
        Promise.reject(new Error('unhandled-boom'));
        Promise.reject(Object.create(null));
        Promise.reject(Symbol('sym-boom'));
        const cyclicErr = new Error('cyclic-stack-boom');
        const frame = {};
        frame.parent = frame;
        cyclicErr.stack = [frame];
        Promise.reject(cyclicErr);
        nativeLoggingHook('app-err-msg', 3);
      `);
      const pack = spawnSync(process.execPath, [join(root, 'src/pack.mts'), 'ios', js, hbc], {encoding: 'utf8', env: {...process.env, PETASOS_RN: rn}});
      assert.equal(pack.status, 0, pack.stderr || pack.stdout);
      writeFileSync(flow, `export default [['advance', {ms: 2500}], ['report']];\n`);
      const runRes = spawnSync(process.execPath, [join(root, 'src/run.mts'), tester, hbc, flow, '--quiet'], {encoding: 'utf8'});
      assert.equal(runRes.status, 0, runRes.stderr || runRes.stdout);
      const reportLine = runRes.stdout.split('\n').findLast(l => l.startsWith('{"__petasosReport":true,'));
      assert.ok(reportLine, 'expected framed __petasosReport line');
      const report = JSON.parse(reportLine);
      assert.ok(report.logs.some(l => l.level === 'error' && l.message === 'app-err-msg'), `missing error log: ${JSON.stringify(report.logs)}`);
      assert.ok(report.logs.some(l => l.level === 'warn' && /Possible Unhandled Promise Rejection.*unhandled-boom/s.test(l.message)), `missing unhandled rejection warning: ${JSON.stringify(report.logs)}`);
      assert.ok(report.logs.some(l => l.level === 'warn' && /Possible Unhandled Promise Rejection.*\[object Object\]/.test(l.message)), `missing null-proto rejection warning: ${JSON.stringify(report.logs)}`);
      assert.ok(report.logs.some(l => l.level === 'warn' && /Possible Unhandled Promise Rejection.*Symbol\(sym-boom\)/.test(l.message)), `missing symbol rejection warning: ${JSON.stringify(report.logs)}`);
      assert.ok(Array.isArray(report.unhandledRejections) && report.unhandledRejections.some(m => /unhandled-boom/.test(m)), `missing report.unhandledRejections: ${JSON.stringify(report)}`);
      assert.ok(report.unhandledRejections.some(m => /cyclic-stack-boom/.test(m)), `missing cyclic-stack-boom: ${JSON.stringify(report.unhandledRejections)}`);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  }
}

// 9. `petasos open` (human-readable & --json) displays rejection reason on the same line and includes unhandledRejections (#14)
{
  const appDir = mkdtempSync(join(tmpdir(), 'petasos-open-e2e-'));
  const fakeHost = join(appDir, 'fake-host');
  const tester = join(fakeHost, 'private/react-native-fantom/build/tester-opt/fantom_tester');
  const compiler = join(fakeHost, 'private/react-native-fantom/build/hermesc/hermesc');
  mkdirSync(join(appDir, 'petasos'), {recursive: true});
  mkdirSync(join(fakeHost, 'private/react-native-fantom/build/tester-opt'), {recursive: true});
  mkdirSync(join(fakeHost, 'private/react-native-fantom/build/hermesc'), {recursive: true});
  writeFileSync(join(appDir, 'package.json'), JSON.stringify({name: 'sample', dependencies: {}}));
  writeFileSync(join(appDir, 'petasos/mocks.js'), '');
  writeFileSync(join(appDir, 'petasos/bundle.sh'), '#!/bin/bash\necho "/* bundle */" > "$2"\n');
  chmodSync(join(appDir, 'petasos/bundle.sh'), 0o755);
  writeFileSync(compiler, '#!/bin/bash\nfor a in "$@"; do if [ "$prev" = "-out" ]; then cp /dev/null "$a"; fi; prev="$a"; done\n');
  chmodSync(compiler, 0o755);
  writeFileSync(tester, `#!/usr/bin/env node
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
    if (cmd === 'launch') {
      console.log(JSON.stringify({type: 'console-log', level: 'warning', message: 'Possible Unhandled Promise Rejection (id: 0):\\nError: boom'}));
      console.log(JSON.stringify({type: 'lc', ok: true, value: {}, virtualMs: 0, inFlight: 0}));
      console.log(JSON.stringify({type: 'repl-eval-complete'}));
    } else if (cmd === 'observe') {
      console.log(JSON.stringify({type: 'lc', ok: true, value: {root: {id: 'root', role: 'generic', rect: {x: 0, y: 0, width: 320, height: 640}, states: {}, children: []}}, virtualMs: 16, inFlight: 0}));
      console.log(JSON.stringify({type: 'repl-eval-complete'}));
    } else if (cmd === 'report') {
      console.log(JSON.stringify({type: 'lc', ok: true, value: {unsupported: [], empty: [], unhandledRejections: ['Error: boom']}, virtualMs: 16, inFlight: 0}));
      console.log(JSON.stringify({type: 'repl-eval-complete'}));
    } else {
      console.log(JSON.stringify({type: 'lc', ok: true, value: {}, virtualMs: 16, inFlight: 0}));
      console.log(JSON.stringify({type: 'repl-eval-complete'}));
    }
  }
});
`);
  chmodSync(tester, 0o755);
  try {
    const env = {...process.env, PETASOS_RN: fakeHost};
    const textRes = spawnSync(process.execPath, [cli, 'open', '--platform', 'ios'], {cwd: appDir, env, encoding: 'utf8'});
    assert.equal(textRes.status, 0, textRes.stderr || textRes.stdout);
    assert.match(textRes.stdout, /Console warnings\/errors \(1\):/);
    assert.match(textRes.stdout, /\[warn\] Possible Unhandled Promise Rejection \(id: 0\): Error: boom/);

    const jsonRes = spawnSync(process.execPath, [cli, 'open', '--platform', 'ios', '--json'], {cwd: appDir, env, encoding: 'utf8'});
    assert.equal(jsonRes.status, 0, jsonRes.stderr || jsonRes.stdout);
    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.logs.length, 1);
    assert.deepEqual(parsed.unhandledRejections, ['Error: boom']);
  } finally {
    rmSync(appDir, {recursive: true, force: true});
  }
}

// 10. `petasos --version`, `-v`, `version` print exact package.json version with exit 0; unknown command exits 2
{
  const {readFileSync} = await import('node:fs');
  const expectedVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  for (const flag of ['--version', '-v', 'version']) {
    const res = spawnSync(process.execPath, [cli, flag], {encoding: 'utf8'});
    assert.equal(res.status, 0, `${flag}: ${res.stderr}`);
    assert.equal(res.stdout.trim(), expectedVersion, flag);
  }
  const helpRes = spawnSync(process.execPath, [cli, '--help'], {encoding: 'utf8'});
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /--version/);

  const unknownRes = spawnSync(process.execPath, [cli, 'nonexistent-command'], {encoding: 'utf8'});
  assert.equal(unknownRes.status, 2);
  assert.match(unknownRes.stderr, /no command nonexistent-command/);

  for (const args of [['verify-contracts'], ['doctor', '--bogus'], ['mcp', '--bogus']]) {
    const res = spawnSync(process.execPath, [cli, ...args], {encoding: 'utf8'});
    assert.equal(res.status, 2, `${args.join(' ')} exited ${res.status}: ${res.stderr}`);
  }
}

console.log('ok  cli-ux');
