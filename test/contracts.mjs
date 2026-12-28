// Tests for Roadmap Step 5: privacy-safe native module contract recording and comparison.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compareContracts, createRecorder, shapeOf} from '../src/contract.mjs';

const root = join(import.meta.dirname, '..');
const cli = join(root, 'src/cli.mjs');

// 1. Privacy-safe by default: strips raw values unless listed in allowValues
{
  const shape = shapeOf({token: 'secret-jwt-123', userId: 42, active: true, tags: ['a', 'b']});
  assert.deepEqual(shape, {
    kind: 'object',
    keys: {
      active: {kind: 'boolean'},
      tags: {kind: 'array', items: {kind: 'string'}},
      token: {kind: 'string'},
      userId: {kind: 'number'},
    },
  });
  assert.equal(JSON.stringify(shape).includes('secret-jwt-123'), false);
}

// 2. Recorder keeps values ONLY for allowValues entries
{
  const deviceRec = createRecorder({source: 'device', allowValues: ['ExpoDevice.osName']});
  deviceRec.record('ExpoDevice', 'osName', 'iOS');
  deviceRec.record('ExpoSecureStore', 'getValueWithKeyAsync', 'super-secret-token');
  deviceRec.record('RNDeviceInfo', 'getConstants', {brand: 'Apple', isTablet: false, apiLevel: null});

  const entries = deviceRec.entries();
  assert.equal(entries.find(e => e.method === 'osName')?.shape.value, 'iOS');
  assert.equal(entries.find(e => e.method === 'getValueWithKeyAsync')?.shape.value, undefined);
  assert.equal(entries.find(e => e.method === 'getValueWithKeyAsync')?.shape.kind, 'string');

  // Matching petasos mock passes
  const mockRec = createRecorder({source: 'native-source', allowValues: ['ExpoDevice.osName']});
  mockRec.record('ExpoDevice', 'osName', 'iOS');
  mockRec.record('ExpoSecureStore', 'getValueWithKeyAsync', 'different-mock-token');
  mockRec.record('RNDeviceInfo', 'getConstants', {brand: 'Apple', isTablet: false, apiLevel: null});

  const ok = compareContracts(deviceRec.entries(), mockRec.entries());
  assert.equal(ok.ok, true);
  assert.equal(ok.checked, 3);
  assert.deepEqual(ok.mismatches, []);
}

// 3. Intentionally wrong mock answers are caught (type, missing key, allowed value, error mismatch)
{
  const deviceRec = createRecorder({source: 'device', allowValues: ['Appearance.getColorScheme']});
  deviceRec.record('Appearance', 'getColorScheme', 'light');
  deviceRec.record('RNCSafeAreaContext', 'getConstants', {initialWindowMetrics: {insets: {top: 62, bottom: 34}}});
  deviceRec.record('Clipboard', 'getString', 'hello');
  deviceRec.record('Biometrics', 'authenticate', undefined, {error: Object.assign(new Error('not enrolled'), {code: 'E_NOT_ENROLLED'})});

  const badMock = createRecorder({source: 'simplified', allowValues: ['Appearance.getColorScheme']});
  badMock.record('Appearance', 'getColorScheme', 'dark'); // wrong allowed value
  badMock.record('RNCSafeAreaContext', 'getConstants', {initialWindowMetrics: {insets: {top: 62}}}); // missing bottom key
  badMock.record('Clipboard', 'getString', 123); // wrong type
  badMock.record('Biometrics', 'authenticate', true); // returned value instead of error

  const diff = compareContracts(deviceRec.entries(), badMock.entries());
  assert.equal(diff.ok, false);
  assert.equal(diff.mismatches.length, 4);
  const kinds = diff.mismatches.map(m => `${m.module}.${m.method}:${m.kind}`).sort();
  assert.deepEqual(kinds, [
    'Appearance.getColorScheme:value-mismatch',
    'Biometrics.authenticate:error-mismatch',
    'Clipboard.getString:type-mismatch',
    'RNCSafeAreaContext.getConstants:missing-key',
  ]);
}

// 4. CLI `petasos verify-contracts` returns 0 on match and 1 on mismatch
{
  const dir = mkdtempSync(join(tmpdir(), 'petasos-contracts-cli-'));
  try {
    const exp = join(dir, 'device.json');
    const good = join(dir, 'good.json');
    const bad = join(dir, 'bad.json');
    const rec = createRecorder({source: 'device'});
    rec.record('ExpoLocalization', 'getLocales', [{languageTag: 'en-US', textDirection: 'ltr'}]);
    writeFileSync(exp, JSON.stringify(rec.entries()));
    writeFileSync(good, JSON.stringify(rec.entries()));

    const badRec = createRecorder({source: 'simplified'});
    badRec.record('ExpoLocalization', 'getLocales', [{languageTag: 42}]);
    writeFileSync(bad, JSON.stringify(badRec.entries()));

    const pass = spawnSync(process.execPath, [cli, 'verify-contracts', exp, good, '--json'], {encoding: 'utf8'});
    assert.equal(pass.status, 0);
    assert.equal(JSON.parse(pass.stdout).ok, true);

    const fail = spawnSync(process.execPath, [cli, 'verify-contracts', exp, bad, '--json'], {encoding: 'utf8'});
    assert.equal(fail.status, 1);
    const report = JSON.parse(fail.stdout);
    assert.equal(report.ok, false);
    assert.ok(report.mismatches.length >= 2);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

console.log('ok  contracts');
