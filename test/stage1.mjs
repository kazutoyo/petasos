// Regression tests for Stage 1 (P0):
// 1. Fail-closed propagation (direct throw, non-UNSUPPORTED_NATIVE error with unsupported list, late unsupported before settle)
// 2. Unified app-scoped host resolution, staticFeatureFlags detection, and host-manifest.json support
// 3. Device state backend without MMKV/Nitro (PetasosState + clear error when neither exists)
// 4. Android embedded vector XML cache invalidation and mismatch enforcement in build/open
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import vm from 'node:vm';
import {petasos} from '../adapters/e2e/index.ts';
import {assertCompatible, pinned, requireHost, resolveHost} from '../src/host.mjs';

const root = resolve(import.meta.dirname, '..');
const rn = resolve(process.env.PETASOS_RN ?? join(root, '.rn'));
const dir = mkdtempSync(join(tmpdir(), 'petasos-stage1-'));
const write = (rel, content) => {
  const file = join(dir, rel);
  mkdirSync(join(file, '..'), {recursive: true});
  writeFileSync(file, content);
  return file;
};

try {
  // --- 1. Fail-closed propagation through adapters/e2e/index.ts + host.ts ---
  const stubHost = write('stub-host.mjs', `#!/usr/bin/env node
import { createInterface } from 'node:readline'
let mode = process.env.STUB_MODE || 'normal'
let lateUnsupported = []
let buf = Buffer.alloc(0)
for await (const chunk of process.stdin) {
  buf = Buffer.concat([buf, chunk])
  const nl = buf.indexOf(10)
  if (nl < 0) continue
  const len = Number(buf.subarray(0, nl).toString())
  if (buf.length < nl + 1 + len) continue
  const body = buf.subarray(nl + 1, nl + 1 + len).toString()
  buf = buf.subarray(nl + 1 + len)
  const [, cmd] = /^\\$\\$petasos\\("([^"]+)"/.exec(body)
  if (cmd === 'launch') {
    console.log(JSON.stringify({ type: 'lc', ok: true, value: {}, virtualMs: 0 }))
  } else if (cmd === 'observe') {
    if (mode === 'internal-with-unsupported') {
      console.log(JSON.stringify({ type: 'lc', ok: false, code: 'INTERNAL', error: 'boom', unsupported: ['View.broken'], virtualMs: 0 }))
    } else if (mode === 'stale-with-unsupported') {
      console.log(JSON.stringify({ type: 'lc', ok: false, code: 'NODE_STALE', error: 'gone', unsupported: ['Hidden.api'], virtualMs: 0 }))
    } else if (mode === 'late-unsupported') {
      lateUnsupported = ['AsyncTimer.call']
      console.log(JSON.stringify({ type: 'lc', ok: true, value: { viewport: { width: 320, height: 640 }, keyboardVisible: false, root: { id: 'root', role: 'generic', rect: { x: 0, y: 0, width: 320, height: 640 }, states: { hidden: false }, children: [] } }, virtualMs: 0 }))
    } else if (mode === 'crash') {
      process.exit(42)
    } else if (mode === 'crash-on-report') {
      console.log(JSON.stringify({ type: 'lc', ok: true, value: { viewport: { width: 320, height: 640 }, keyboardVisible: false, root: { id: 'root', role: 'generic', rect: { x: 0, y: 0, width: 320, height: 640 }, states: { hidden: false }, children: [] } }, virtualMs: 0 }))
    }
  } else if (cmd === 'report') {
    if (mode === 'crash-on-report') process.exit(43)
    console.log(JSON.stringify({ type: 'lc', ok: true, value: { unsupported: lateUnsupported }, virtualMs: 0 }))
  }
  console.log('{"type":"repl-eval-complete"}')
}
`);
  chmodSync(stubHost, 0o755);
  const ctx = () => ({signal: new AbortController().signal, appLog() {}, artifactsDir: join(dir, 'artifacts'), timeoutMs: 2000});

  for (const [mode, expectedCode, expectedUnsupported] of [
    ['internal-with-unsupported', 'ENGINE_FAILURE', /Not in petasos: View\.broken/],
    ['stale-with-unsupported', 'NODE_STALE', /Not in petasos: Hidden\.api/],
  ]) {
    const engine = petasos({tester: stubHost, bundle: 'fake.hbc', platform: 'android', env: {STUB_MODE: mode}});
    const c = ctx();
    await engine.startAttempt(c);
    // Test catches the immediate error and stops sending commands.
    let caught;
    try { await engine.observe(c); } catch (e) { caught = e; }
    assert.equal(caught?.code, expectedCode, `${mode}: preserves immediate error code`);
    await assert.rejects(() => engine.settleAttempt(), expectedUnsupported, `${mode}: settleAttempt must fail closed`);
    await engine.endAttempt(c);
  }

  // Late unsupported detected by final report in settleAttempt.
  {
    const engine = petasos({tester: stubHost, bundle: 'fake.hbc', platform: 'android', env: {STUB_MODE: 'late-unsupported'}});
    const c = ctx();
    await engine.startAttempt(c);
    await engine.observe(c);
    await assert.rejects(() => engine.settleAttempt(), /Not in petasos: AsyncTimer\.call/);
    await engine.endAttempt(c);
  }

  // Crashed host stays sticky in settleAttempt (even if the test caught the immediate error) and does not hang.
  {
    const engine = petasos({tester: stubHost, bundle: 'fake.hbc', platform: 'android', env: {STUB_MODE: 'crash'}});
    const c = ctx();
    await engine.startAttempt(c);
    await assert.rejects(() => engine.observe(c), /crashed with exit code 42/);
    await assert.rejects(() => engine.settleAttempt(), /crashed with exit code 42/);
    await engine.endAttempt(c);
  }
  // Host crashing DURING settleAttempt's `report` query must fail settleAttempt (not be swallowed).
  {
    const engine = petasos({tester: stubHost, bundle: 'fake.hbc', platform: 'android', env: {STUB_MODE: 'crash-on-report'}});
    const c = ctx();
    await engine.startAttempt(c);
    await engine.observe(c);
    await assert.rejects(() => engine.settleAttempt(), /crashed with exit code 43/);
    await engine.endAttempt(c);
  }
  console.log('ok    fail-closed protocol (immediate, non-UNSUPPORTED_NATIVE, late report, crashed host, crash-on-report)');

  // --- 2. Unified app-scoped host resolution, staticFeatureFlags, host-manifest.json ---
  const [setA, setB] = Object.keys(pinned.sets);
  const appA = join(dir, 'monorepo/apps/app-a');
  const appB = join(dir, 'monorepo/apps/app-b');
  write('monorepo/apps/app-a/package.json', JSON.stringify({
    private: true,
    dependencies: {'react-native': '*', 'react-native-worklets': '*'},
    worklets: {staticFeatureFlags: {BUNDLE_MODE_ENABLED: true}},
  }));
  write('monorepo/apps/app-a/node_modules/react-native-worklets/package.json', JSON.stringify({version: pinned.sets[setA].packages['react-native-worklets']}));
  write('monorepo/apps/app-a/node_modules/react-native-worklets/src/featureFlags/staticFlags.json', JSON.stringify({BUNDLE_MODE_ENABLED: false}));

  write('monorepo/apps/app-b/package.json', JSON.stringify({
    private: true,
    dependencies: {'react-native': '*', 'react-native-worklets': '*'},
  }));
  write('monorepo/apps/app-b/node_modules/react-native-worklets/package.json', JSON.stringify({version: pinned.sets[setB].packages['react-native-worklets']}));
  write('monorepo/apps/app-b/node_modules/react-native-worklets/src/featureFlags/staticFlags.json', JSON.stringify({BUNDLE_MODE_ENABLED: false}));

  const prevRn = process.env.PETASOS_RN;
  try {
    // Explicit prebuilt fixture for setA avoids inheriting any manifestless local `.rn` checkout.
    const prebuiltA = join(dir, 'prebuilt-a');
    for (const file of ['private/react-native-fantom/build/tester-opt/fantom_tester', 'private/react-native-fantom/build/hermesc/hermesc']) {
      chmodSync(write('prebuilt-a/' + file, '#!/bin/sh\n'), 0o755);
    }
    write('prebuilt-a/prebuilt.json', JSON.stringify({packages: pinned.sets[setA].packages}));
    process.env.PETASOS_RN = prebuiltA;

    // App-scoped set selection works regardless of process.cwd().
    const infoA = resolveHost(appA);
    const infoB = resolveHost(appB);
    assert.equal(infoA.set, setA);
    assert.equal(infoB.set, setB);
    // staticFeatureFlags override differs from library default -> caught!
    assert.equal(infoA.compatible, false);
    assert.match(infoA.mismatchLines.join('\n'), /react-native-worklets staticFeatureFlags\.BUNDLE_MODE_ENABLED/);
    assert.throws(() => assertCompatible(infoA), /PETASOS_ALLOW_MISMATCH=1/);
    assertCompatible(infoA, {allowMismatch: true});

    // Local host built WITHOUT a declared native package reports a mismatch.
    const noWorkletsHost = join(dir, 'no-worklets-host');
    for (const file of ['private/react-native-fantom/build/tester-opt/fantom_tester', 'private/react-native-fantom/build/hermesc/hermesc']) {
      chmodSync(write('no-worklets-host/' + file, '#!/bin/sh\n'), 0o755);
    }
    write('no-worklets-host/host-manifest.json', JSON.stringify({
      manifestVersion: 1, kind: 'local', packages: {}, staticFeatureFlags: {}, capabilities: {deviceState: true},
    }));
    process.env.PETASOS_RN = noWorkletsHost;
    const missingPkg = resolveHost(appB);
    assert.equal(missingPkg.compatible, false);
    assert.match(missingPkg.mismatchLines.join('\n'), /react-native-worklets.*built without it/);

    // Prebuilt host for setB matches appB cleanly.
    const prebuiltB = join(dir, 'prebuilt-b');
    for (const file of ['private/react-native-fantom/build/tester-opt/fantom_tester', 'private/react-native-fantom/build/hermesc/hermesc']) {
      chmodSync(write('prebuilt-b/' + file, '#!/bin/sh\n'), 0o755);
    }
    write('prebuilt-b/prebuilt.json', JSON.stringify({packages: pinned.sets[setB].packages}));
    process.env.PETASOS_RN = prebuiltB;
    assert.equal(resolveHost(appB).compatible, true);

    // Local host with host-manifest.json matching appA's custom staticFeatureFlags passes!
    const localHost = join(dir, 'local-host');
    for (const file of ['private/react-native-fantom/build/tester-opt/fantom_tester', 'private/react-native-fantom/build/hermesc/hermesc']) {
      chmodSync(write('local-host/' + file, '#!/bin/sh\n'), 0o755);
    }
    write('local-host/host-manifest.json', JSON.stringify({
      manifestVersion: 1,
      kind: 'local',
      packages: {'react-native-worklets': pinned.sets[setA].packages['react-native-worklets']},
      staticFeatureFlags: {worklets: {BUNDLE_MODE_ENABLED: true}},
      capabilities: {deviceState: true},
    }));
    process.env.PETASOS_RN = localHost;
    const localA = resolveHost(appA);
    assert.equal(localA.manifestKnown, true);
    assert.equal(localA.compatible, true);
    assert.equal(requireHost(appA, {checkCompatibility: true}), localHost);
    // And appB (default false) against localHost (built with true) fails!
    const localB = resolveHost(appB);
    assert.equal(localB.compatible, false);
    assert.throws(() => requireHost(appB, {checkCompatibility: true}), /staticFeatureFlags\.BUNDLE_MODE_ENABLED/);
  } finally {
    if (prevRn === undefined) delete process.env.PETASOS_RN;
    else process.env.PETASOS_RN = prevRn;
  }
  console.log('ok    app-scoped host resolution, staticFeatureFlags, host-manifest.json');

  // --- 3. Device state backend without MMKV/Nitro (VM test) ---
  const preludeCode = readFileSync(join(root, 'src/expo/prelude.js'), 'utf8');
  const deviceStateCode = readFileSync(join(root, 'src/modules/device-state.js'), 'utf8');
  const networkCode = readFileSync(join(root, 'src/modules/network.js'), 'utf8');
  const runVM = native => {
    const store = new Map();
    const petasosObj = {
      native,
      modules: Object.create(null),
      plain: new Set(),
      views: Object.create(null),
      draws: Object.create(null),
      missing: () => null,
      unsupported: id => { throw Object.assign(new Error('petasos has no ' + id), {code: 'UNSUPPORTED_NATIVE'}); },
    };
    const ctxObj = {
      __petasosConfig: {platform: 'android', assets: {}, fonts: []},
      __petasos: petasosObj,
      nativeModuleProxy: new Proxy({}, {get: (_, k) => petasosObj.modules[k] ?? native[k]}),
      console, JSON, Map, Set, WeakSet, Proxy, Object, Promise, Error, Uint8Array, Array,
      btoa: s => Buffer.from(s, 'binary').toString('base64'),
      atob: s => Buffer.from(s, 'base64').toString('binary'),
      Date, Math, Number, String, Boolean,
    };
    ctxObj.globalThis = ctxObj;
    vm.runInNewContext(preludeCode + '\n' + deviceStateCode + '\n' + networkCode, ctxObj);
    return {ctxObj, store};
  };

  // Case 3a: PetasosState present, NO Nitro/MMKV -> works cleanly!
  {
    const kv = new Map();
    const {ctxObj} = runVM({
      PetasosState: {
        getString: k => kv.get(k),
        contains: k => kv.has(k),
        set: (k, v) => { kv.set(k, v); },
        remove: k => { kv.delete(k); },
        getAllKeys: () => [...kv.keys()],
      },
    });
    const m = ctxObj.__petasos.persistentMap('async');
    assert.equal(m.get('k'), undefined);
    m.set('k', {hello: 'world'});
    assert.equal(m.has('k'), true);
    assert.deepEqual(m.get('k'), {hello: 'world'});
    assert.deepEqual(m.keys(), ['k']);
    m.delete('k');
    assert.equal(m.has('k'), false);
    assert.equal(ctxObj.__petasos.permission('camera').status, 'undetermined');
    ctxObj.__petasos.permission('camera', 'granted');
    assert.equal(ctxObj.__petasos.permission('camera').granted, true);
  }
  // Case 3b: Neither PetasosState nor native Nitro/MMKV -> explicit clear error (not TypeError from network.js proxy).
  {
    const {ctxObj} = runVM({});
    ctxObj.__petasos.modules.NitroModules.install(); // network.js installs JS proxy even without native Nitro
    assert.throws(
      () => ctxObj.__petasos.persistentMap('async').get('k'),
      /no persistent device state backend \(PetasosState or MMKV\)/,
    );
    assert.throws(
      () => ctxObj.NitroModulesProxy.createHybridObject('UnknownHybrid'),
      /petasos has no NitroModules\.UnknownHybrid/,
    );
  }
  console.log('ok    device-state without MMKV (PetasosState backend + explicit error when absent)');

  // --- 4. Embedded Android vector XML cache invalidation + mismatch refusal in build ---
  if (existsSync(join(rn, 'private/react-native-fantom/build/hermesc/hermesc'))) {
    const appDir = join(dir, 'cache-app');
    write('cache-app/package.json', JSON.stringify({private: true, dependencies: {'react-native': '*'}}));
    write('cache-app/app.js', 'globalThis.RN$AppRegistry = { getAppKeys: () => ["main"], runApplication() {} };\n');
    write('cache-app/icon.xml', '<vector><path android:pathData="M0,0"/></vector>');
    write('cache-app/petasos/bundle.sh', `#!/bin/bash
set -euo pipefail
cp app.js "$2"
mkdir -p "$3/drawable-mdpi"
cp icon.xml "$3/drawable-mdpi/ic_test.xml"
`);
    write('cache-app/petasos/mocks.js', '');
    const cli = join(root, 'src/cli.mjs');
    const runCli = (args, extraEnv = {}) => spawnSync(process.execPath, [cli, ...args], {
      cwd: appDir, encoding: 'utf8', env: {...process.env, PETASOS_RN: rn, ...extraEnv},
    });
    const b1 = runCli(['build', '--platform', 'android']);
    assert.equal(b1.status, 0, b1.stdout + b1.stderr);
    assert.match(b1.stdout, /packed in/);
    const b2 = runCli(['build', '--platform', 'android']);
    assert.equal(b2.status, 0, b2.stdout + b2.stderr);
    assert.doesNotMatch(b2.stdout, /packed in/, 'unchanged XML should hit cache');
    // Modify ONLY the XML contents at the same path -> must repack!
    write('cache-app/icon.xml', '<vector><path android:pathData="M10,10"/></vector>');
    const b3 = runCli(['build', '--platform', 'android']);
    assert.equal(b3.status, 0, b3.stdout + b3.stderr);
    assert.match(b3.stdout, /packed in/, 'changed Android drawable XML contents must invalidate cache');

    // Mismatched C++ package fails build unless --allow-mismatch is given.
    write('cache-app/package.json', JSON.stringify({private: true, dependencies: {'react-native': '*', 'react-native-worklets': '*'}}));
    write('cache-app/node_modules/react-native-worklets/package.json', JSON.stringify({version: '0.0.1'}));
    const bad = runCli(['build', '--platform', 'android']);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /react-native-worklets: the app has 0\.0\.1/);
    const forced = runCli(['build', '--platform', 'android', '--allow-mismatch']);
    assert.equal(forced.status, 0, forced.stdout + forced.stderr);
    assert.match(forced.stderr, /react-native-worklets: the app has 0\.0\.1/);
    rmSync(join(appDir, 'petasos/build/android.hbc'), {force: true});
    rmSync(join(appDir, 'petasos/build/android.key'), {force: true});
    const forcedEnv = runCli(['build', '--platform', 'android'], {PETASOS_ALLOW_MISMATCH: '1'});
    assert.equal(forcedEnv.status, 0, forcedEnv.stdout + forcedEnv.stderr);
    assert.match(forcedEnv.stdout, /packed in/);
    assert.match(forcedEnv.stderr, /react-native-worklets: the app has 0\.0\.1/);
    console.log('ok    embedded Android XML cache invalidation + build mismatch refusal/--allow-mismatch');
  } else {
    console.log('skip  build cache test (no host found)');
  }

  console.log('PASS stage1');
} finally {
  rmSync(dir, {recursive: true, force: true});
}
