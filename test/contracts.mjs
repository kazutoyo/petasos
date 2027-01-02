// Tests for Roadmap Step 5: privacy-safe native module contract recording and comparison.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compareContracts, createRecorder, evaluateCoverageContracts, instrumentModule, parseContracts, shapeOf} from '../src/contract.mts';

const root = join(import.meta.dirname, '..');
const cli = join(root, 'src/cli.mts');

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

    // Envelope format {version: 1, allowValues, entries} works with verify-contracts
    const envExp = join(dir, 'device-envelope.json');
    const envGood = join(dir, 'good-envelope.json');
    writeFileSync(envExp, JSON.stringify({version: 1, entries: rec.entries()}));
    writeFileSync(envGood, JSON.stringify({version: 1, allowValues: ['ExpoDevice.osName'], entries: rec.entries()}));
    const envPass = spawnSync(process.execPath, [cli, 'verify-contracts', envExp, envGood, '--json'], {encoding: 'utf8'});
    assert.equal(envPass.status, 0);
    assert.equal(JSON.parse(envPass.stdout).ok, true);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

// 5. parseContracts supports array and envelope formats, validates inputs, and derives allowValues
{
  const arrParsed = parseContracts([
    {module: 'ExpoDevice', method: 'osName', source: 'device', shape: {kind: 'string', value: 'iOS'}},
    {module: 'ExpoSecureStore', method: 'getItem', source: 'device', shape: {kind: 'string'}},
    {module: 'Nested', method: 'info', source: 'native-source', shape: {kind: 'object', keys: {flag: {kind: 'boolean', value: true}}}},
    {module: 'Union', method: 'pick', source: 'simplified', shape: {kind: 'union', variants: [{kind: 'null'}, {kind: 'number', value: 7}]}},
    {module: 'Arr', method: 'list', source: 'device', shape: {kind: 'array', items: {kind: 'string', value: 'x'}}},
  ]);
  assert.equal(arrParsed.entries.length, 5);
  assert.deepEqual(arrParsed.allowValues, ['Arr.list', 'ExpoDevice.osName', 'Nested.info', 'Union.pick']);

  const envParsed = parseContracts({
    version: 1,
    allowValues: ['Appearance.getColorScheme'],
    entries: [{module: 'Appearance', method: 'getColorScheme', source: 'device', shape: {kind: 'string'}}],
  });
  assert.equal(envParsed.entries.length, 1);
  assert.deepEqual(envParsed.allowValues, ['Appearance.getColorScheme']);

  // Validation errors
  assert.throws(() => parseContracts('not-an-object'), /array or object/);
  assert.throws(() => parseContracts({version: 2, entries: []}), /version/);
  assert.throws(() => parseContracts({entries: 'bad'}), /entries array/);
  assert.throws(() => parseContracts({allowValues: [123], entries: []}), /allowValues/);
  assert.throws(() => parseContracts([null]), /expected an object/);
  assert.throws(() => parseContracts([{module: '', method: 'm', source: 'device', shape: {kind: 'string'}}]), /module/);
  assert.throws(() => parseContracts([{module: 'M', method: '', source: 'device', shape: {kind: 'string'}}]), /method/);
  assert.throws(() => parseContracts([{module: 'M', method: 'm', source: 'fake', shape: {kind: 'string'}}]), /source/);
  assert.throws(() => parseContracts([{module: 'M', method: 'm', source: 'device', shape: {kind: 'bogus'}}]), /kind/);
  assert.throws(() => parseContracts([{module: 'M', method: 'm', source: 'device', shape: {kind: 'object', keys: []}}]), /object keys/);
  assert.throws(() => parseContracts([{module: 'M', method: 'm', source: 'device', shape: {kind: 'union', variants: {}}}]), /union variants/);
}

// 6. instrumentModule captures sync return, sync throw, async resolve, async reject without leaking secrets
{
  const rec = createRecorder({source: 'device', allowValues: ['Mod.os']});
  const target = {
    os: () => 'iOS',
    secret: () => 'super-secret-token',
    failSync: () => { throw Object.assign(new Error('boom'), {code: 'E_SYNC'}); },
    asyncOk: async () => ({token: 'async-secret', ok: true}),
    asyncFail: async () => { throw Object.assign(new Error('async boom'), {code: 'E_ASYNC'}); },
    constant: 42,
  };
  const wrapped = instrumentModule('Mod', target, rec);
  assert.equal(wrapped.constant, 42);
  assert.equal(wrapped.os(), 'iOS');
  assert.equal(wrapped.secret(), 'super-secret-token');
  assert.throws(() => wrapped.failSync(), /boom/);
  assert.deepEqual(await wrapped.asyncOk(), {token: 'async-secret', ok: true});
  await assert.rejects(() => wrapped.asyncFail(), /async boom/);

  // Non-object passthrough
  assert.equal(instrumentModule('Mod', null, rec), null);

  const byMethod = new Map(rec.entries().map(e => [e.method, e.shape]));
  assert.deepEqual(byMethod.get('os'), {kind: 'string', value: 'iOS'});
  assert.deepEqual(byMethod.get('secret'), {kind: 'string'});
  assert.deepEqual(byMethod.get('failSync'), {kind: 'error', name: 'Error', code: 'E_SYNC'});
  assert.deepEqual(byMethod.get('asyncOk'), {kind: 'object', keys: {ok: {kind: 'boolean'}, token: {kind: 'string'}}});
  assert.deepEqual(byMethod.get('asyncFail'), {kind: 'error', name: 'Error', code: 'E_ASYNC'});
  const serialized = JSON.stringify(rec.entries());
  assert.equal(serialized.includes('super-secret-token'), false);
  assert.equal(serialized.includes('async-secret'), false);
}

// 7. evaluateCoverageContracts: verified, partial, mismatch, unknown and sources breakdown
{
  const deviceA = {module: 'Mod', method: 'a', source: 'device', shape: {kind: 'string', value: 'iOS'}};
  const deviceB = {module: 'Mod', method: 'b', source: 'device', shape: {kind: 'number'}};
  const srcC = {module: 'Mod', method: 'c', source: 'native-source', shape: {kind: 'boolean'}};
  const simpD = {module: 'Mod', method: 'd', source: 'simplified', shape: {kind: 'string'}};

  // verified: all observed calls match device entries
  const verified = evaluateCoverageContracts(
    [deviceA, deviceB],
    [{module: 'Mod', method: 'a', source: 'simplified', shape: {kind: 'string', value: 'iOS'}}],
    ['Mod.a'],
    {file: '/tmp/contracts.json'},
  );
  assert.equal(verified.status, 'verified');
  assert.equal(verified.evidence, 'device-contract');
  assert.equal(verified.file, '/tmp/contracts.json');
  assert.equal(verified.checked, 1);
  assert.equal(verified.matched, 1);
  assert.equal(verified.deviceMatched, 1);
  assert.deepEqual(verified.mismatches, []);
  assert.deepEqual(verified.unverifiedCalls, []);
  assert.deepEqual(verified.sources, {device: 1, 'native-source': 0, simplified: 0});

  // partial: some device-verified, some unverified (missing contract, native-source, or no observed shape)
  const partial = evaluateCoverageContracts(
    [deviceA, srcC, simpD],
    [
      {module: 'Mod', method: 'a', source: 'simplified', shape: {kind: 'string', value: 'iOS'}},
      {module: 'Mod', method: 'c', source: 'simplified', shape: {kind: 'boolean'}},
      {module: 'Mod', method: 'd', source: 'simplified', shape: {kind: 'string'}},
    ],
    ['Mod.a', 'Mod.c', 'Mod.d', 'Mod.unlisted', 'Mod.b'],
  );
  assert.equal(partial.status, 'partial');
  assert.equal(partial.evidence, 'device-contract');
  assert.equal(partial.checked, 3);
  assert.equal(partial.matched, 3);
  assert.equal(partial.deviceMatched, 1);
  assert.deepEqual(partial.unverifiedCalls, ['Mod.b', 'Mod.c', 'Mod.d', 'Mod.unlisted']);
  assert.deepEqual(partial.sources, {device: 1, 'native-source': 1, simplified: 1});

  // mismatch: shape mismatch against device entry
  const mismatch = evaluateCoverageContracts(
    [deviceA],
    [{module: 'Mod', method: 'a', source: 'simplified', shape: {kind: 'string', value: 'Android'}}],
    ['Mod.a'],
  );
  assert.equal(mismatch.status, 'mismatch');
  assert.equal(mismatch.evidence, 'device-contract');
  assert.equal(mismatch.mismatches.length, 1);
  assert.equal(mismatch.mismatches[0].kind, 'value-mismatch');

  // unknown: contract has no device entries
  const noDevice = evaluateCoverageContracts(
    [srcC],
    [{module: 'Mod', method: 'c', source: 'simplified', shape: {kind: 'boolean'}}],
    ['Mod.c'],
  );
  assert.equal(noDevice.status, 'unknown');
  assert.equal(noDevice.evidence, 'none');

  // unknown: contract has device entries, but none matched session calls
  const noMatch = evaluateCoverageContracts(
    [deviceA],
    [],
    ['Mod.other'],
  );
  assert.equal(noMatch.status, 'unknown');
  assert.equal(noMatch.evidence, 'device-contract');
  assert.equal(noMatch.deviceMatched, 0);

  // mismatch against non-device entry uses evidence: 'contract'
  const nonDeviceMismatch = evaluateCoverageContracts(
    [srcC],
    [{module: 'Mod', method: 'c', source: 'simplified', shape: {kind: 'number'}}],
    ['Mod.c'],
  );
  assert.equal(nonDeviceMismatch.status, 'mismatch');
  assert.equal(nonDeviceMismatch.evidence, 'contract');
}

// 8. Truncated collections and unknown shapes are incomplete and never report verified (#1, #5)
{
  // Truncated flag validation
  assert.throws(() => parseContracts([{module: 'M', method: 'm', source: 'device', shape: {kind: 'object', keys: {}, truncated: 'yes'}}]), /truncated/);

  // Truncated array must not verify even if sampled item matches
  const truncArrExpected = [{module: 'Mod', method: 'list', source: 'device', shape: {kind: 'array', items: {kind: 'string'}}}];
  const truncArrActual = [{module: 'Mod', method: 'list', source: 'simplified', shape: {kind: 'array', items: {kind: 'string'}, truncated: true}}];
  const truncArrRes = evaluateCoverageContracts(truncArrExpected, truncArrActual, ['Mod.list']);
  assert.notEqual(truncArrRes.status, 'verified');
  assert.equal(truncArrRes.deviceMatched, 0);
  assert.deepEqual(truncArrRes.unverifiedCalls, ['Mod.list']);

  // Truncated array still catches mismatches in sampled items
  const truncArrBad = [{module: 'Mod', method: 'list', source: 'simplified', shape: {kind: 'array', items: {kind: 'number'}, truncated: true}}];
  assert.equal(evaluateCoverageContracts(truncArrExpected, truncArrBad, ['Mod.list']).status, 'mismatch');

  // Truncated object must NOT falsely report omitted keys as missing-key, and must NOT verify
  const truncObjExpected = [{
    module: 'Mod',
    method: 'map',
    source: 'device',
    shape: {kind: 'object', keys: {a: {kind: 'string'}, z_omitted: {kind: 'number'}}},
  }];
  const truncObjActual = [{
    module: 'Mod',
    method: 'map',
    source: 'simplified',
    shape: {kind: 'object', keys: {a: {kind: 'string'}}, truncated: true},
  }];
  const truncObjRes = evaluateCoverageContracts(truncObjExpected, truncObjActual, ['Mod.map']);
  assert.equal(truncObjRes.mismatches.length, 0);
  assert.notEqual(truncObjRes.status, 'verified');
  assert.equal(truncObjRes.deviceMatched, 0);
  assert.deepEqual(truncObjRes.unverifiedCalls, ['Mod.map']);

  // Truncated object still catches mismatches on present keys
  const truncObjBad = [{
    module: 'Mod',
    method: 'map',
    source: 'simplified',
    shape: {kind: 'object', keys: {a: {kind: 'number'}}, truncated: true},
  }];
  assert.equal(evaluateCoverageContracts(truncObjExpected, truncObjBad, ['Mod.map']).status, 'mismatch');

  // Throwing getter / unknown shape (top-level and nested) must NOT count as deviceMatched
  const unknownTop = evaluateCoverageContracts(
    [{module: 'Mod', method: 'u', source: 'device', shape: {kind: 'object', keys: {a: {kind: 'string'}}}}],
    [{module: 'Mod', method: 'u', source: 'simplified', shape: {kind: 'unknown'}}],
    ['Mod.u'],
  );
  assert.notEqual(unknownTop.status, 'verified');
  assert.equal(unknownTop.deviceMatched, 0);
  assert.deepEqual(unknownTop.unverifiedCalls, ['Mod.u']);

  const unknownNested = evaluateCoverageContracts(
    [{module: 'Mod', method: 'u', source: 'device', shape: {kind: 'object', keys: {a: {kind: 'string'}}}}],
    [{module: 'Mod', method: 'u', source: 'simplified', shape: {kind: 'object', keys: {a: {kind: 'unknown'}}}}],
    ['Mod.u'],
  );
  assert.notEqual(unknownNested.status, 'verified');
  assert.equal(unknownNested.deviceMatched, 0);
  assert.deepEqual(unknownNested.unverifiedCalls, ['Mod.u']);
}

// 9. Observed union shapes check every actual variant against expected (#4)
{
  const expUnion = [{module: 'Mod', method: 'mixed', source: 'device', shape: shapeOf([1, 'a'])}];
  const actMatch = [{module: 'Mod', method: 'mixed', source: 'simplified', shape: shapeOf([1, 'a'])}];
  const actExtra = [{module: 'Mod', method: 'mixed', source: 'simplified', shape: shapeOf([1, 'a', true])}];
  const expNums = [{module: 'Mod', method: 'mixed', source: 'device', shape: shapeOf([1, 2])}];

  const matchRes = evaluateCoverageContracts(expUnion, actMatch, ['Mod.mixed']);
  assert.equal(matchRes.status, 'verified');
  assert.equal(matchRes.mismatches.length, 0);

  const extraRes = evaluateCoverageContracts(expUnion, actExtra, ['Mod.mixed']);
  assert.equal(extraRes.status, 'mismatch');
  assert.ok(extraRes.mismatches.length >= 1);

  const wrongRes = evaluateCoverageContracts(expNums, actMatch, ['Mod.mixed']);
  assert.equal(wrongRes.status, 'mismatch');
  assert.equal(wrongRes.mismatches.length, 1);
  assert.equal(wrongRes.mismatches[0].kind, 'type-mismatch');
}

// 10. Discarded calls / overflow prevent reporting verified (#7)
{
  const deviceA = {module: 'Mod', method: 'a', source: 'device', shape: {kind: 'number'}};
  const actA = {module: 'Mod', method: 'a', source: 'simplified', shape: {kind: 'number'}};
  const dropped = evaluateCoverageContracts([deviceA], [actA], ['Mod.a'], {uncountedCalls: 3});
  assert.equal(dropped.status, 'partial');
  assert.match(dropped.reason, /discarded|uncountedCalls/i);

  const overflow = evaluateCoverageContracts([deviceA], [actA], ['Mod.a'], {overflow: true});
  assert.equal(overflow.status, 'partial');
  assert.match(overflow.reason, /discarded/i);
}

console.log('ok  contracts');
