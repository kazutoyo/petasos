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

// 4. Adapter PetasosOptions accepts preset string, colorScheme, and clock
{
  const dir = mkdtempSync(join(tmpdir(), 'petasos-adapter-opts-'));
  const fakeTester = join(dir, 'fake-tester.mjs');
  const envLog = join(dir, 'env.json');
  writeFileSync(fakeTester, `#!/usr/bin/env node
import {writeFileSync} from 'node:fs';
writeFileSync(${JSON.stringify(envLog)}, JSON.stringify({
  PETASOS_DEVICE: process.env.PETASOS_DEVICE,
  PETASOS_CLOCK: process.env.PETASOS_CLOCK,
}));
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  if (!chunk.includes('$$petasos(')) return;
  console.log(JSON.stringify({type: 'lc', ok: true, value: {}, virtualMs: 0, inFlight: 0}));
  console.log(JSON.stringify({type: 'repl-eval-complete'}));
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
    });
    const ctx = {signal: AbortSignal.timeout(5000), artifactsDir: dir};
    await engine.startAttempt(ctx);
    await engine.endAttempt(ctx);
    const seen = JSON.parse((await import('node:fs')).readFileSync(envLog, 'utf8'));
    const dev = JSON.parse(seen.PETASOS_DEVICE);
    assert.equal(dev.model, 'iPhone SE');
    assert.equal(dev.width, 375);
    assert.equal(dev.colorScheme, 'dark');
    assert.equal(seen.PETASOS_CLOCK, '2026-06-01T12:00:00Z');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

console.log('ok  cli-ux');
