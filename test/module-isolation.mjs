// Verifies the module manifest, dependency-based resolution, runtime isolation combinations on Hermes/Fantom, and build cache invalidation.
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {MODULES} from '../src/module-manifest.mts';
import {bundlePathOf} from '../src/project.mts';
import {resolveModules, validateManifest} from '../src/resolve-modules.mts';

const root = resolve(import.meta.dirname, '..');
const rn = resolve(process.env.PETASOS_RN ?? join(root, '.rn'));
const tester = join(rn, 'private/react-native-fantom/build/tester-opt/fantom_tester');
const cli = join(root, 'src/cli.mts');
const dir = mkdtempSync(join(tmpdir(), 'module-isolation-'));

function writeJson(path, value) {
  mkdirSync(join(path, '..'), {recursive: true});
  writeFileSync(path, JSON.stringify(value, null, 2));
}

function runOnFantom(platform, code, {modulesSpec, appDir} = {}) {
  const id = `${platform}-${Math.random().toString(36).slice(2, 8)}`;
  const js = join(dir, `${id}.js`);
  const hbc = join(dir, `${id}.hbc`);
  const harness = `
    function get(name) { return __turboModuleProxy(name) ?? nativeModuleProxy[name] ?? null; }
    const shown = [];
    function show(type) {
      const node = {tag: 5, type, stateNode: {canonical: {nativeTag: shown.length + 1, currentProps: {}}}, sibling: null};
      if (shown.length) shown[shown.length - 1].sibling = node;
      shown.push(node);
      __REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot(1, {containerInfo: null, current: {child: shown[0]}});
    }
    globalThis.__probeResult = null;
    try {
      const out = (function () { ${code} })();
      if (out && typeof out.then === 'function') {
        out.then(v => { globalThis.__probeResult = {ok: true, value: v}; }, e => { globalThis.__probeResult = {ok: false, error: String(e?.stack ?? e)}; });
      } else {
        globalThis.__probeResult = {ok: true, value: out};
      }
    } catch (e) {
      globalThis.__probeResult = {ok: false, error: String(e?.stack ?? e)};
    }
  `;
  writeFileSync(js, harness);
  const packArgs = [join(root, 'src/pack.mts'), platform, js, hbc];
  if (appDir) packArgs.push('--app=' + appDir);
  if (modulesSpec !== undefined) packArgs.push('--modules=' + modulesSpec);
  execFileSync(process.execPath, packArgs, {cwd: root, env: {...process.env, PETASOS_RN: rn, PETASOS_MODULES: ''}});

  const cmds = [
    '$$petasos("advance", {"ms": 16})',
    '$$petasos("report")',
    'print("PROBE:" + JSON.stringify(globalThis.__probeResult))',
  ];
  const input = cmds.map(c => c.length + '\n' + c).join('');
  const run = spawnSync(tester, ['--bundlePath', hbc, '--interactive', '--minLogLevel', 'error'], {
    cwd: root,
    encoding: 'utf8',
    input,
    env: {...process.env, PETASOS_RN: rn},
  });
  assert.equal(run.status, 0, `run failed (${platform}): ${run.stdout}\n${run.stderr}`);
  const replies = run.stdout.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l)).filter(m => m.type === 'lc');
  const report = replies[1];
  assert.ok(report?.ok, `report failed (${platform}): ${report?.error ?? run.stderr.slice(-800)}`);
  const probeLine = run.stdout.split('\n').find(l => l.includes('PROBE:'));
  assert.ok(probeLine, `missing PROBE line (${platform}): ${run.stdout}\n${run.stderr}`);
  const probe = JSON.parse(probeLine.slice(probeLine.indexOf('PROBE:') + 'PROBE:'.length));
  return {probe, unsupported: report.value.unsupported ?? []};
}

try {
  // 1. Manifest completeness & integrity
  const summary = validateManifest(join(root, 'src'));
  assert.equal(summary.modules, MODULES.length);
  assert.ok(summary.moduleFiles >= MODULES.length);

  // 2. Unit tests for resolveModules()
  {
    const allDefault = resolveModules({modulesSpec: ''});
    assert.equal(allDefault.mode, 'all');
    assert.equal(allDefault.ids.length, MODULES.length);
    assert.equal(allDefault.expoPrelude, true);

    const coreOnly = resolveModules({modulesSpec: 'core'});
    assert.equal(coreOnly.mode, 'core');
    assert.deepEqual(coreOnly.ids, []);
    assert.equal(coreOnly.expoPrelude, false);
    assert.ok(!coreOnly.files.includes('expo/prelude.js'));
    assert.ok(!coreOnly.files.some(f => f.startsWith('modules/')));

    const noneOnly = resolveModules({modulesSpec: 'none'});
    assert.equal(noneOnly.mode, 'core');
    assert.deepEqual(noneOnly.ids, []);

    const expoUi = resolveModules({modulesSpec: 'expo-ui'});
    assert.equal(expoUi.mode, 'explicit');
    assert.deepEqual(expoUi.ids, ['expo', 'expo-ui']);
    assert.equal(expoUi.expoPrelude, true);
    assert.equal(expoUi.reasons.expo, 'required-by:expo-ui');

    const tabs = resolveModules({modulesSpec: 'tabs'});
    assert.deepEqual(tabs.ids, ['screens', 'tabs']);
    assert.equal(tabs.expoPrelude, false);

    const screens = resolveModules({modulesSpec: 'screens'});
    assert.deepEqual(screens.ids, ['screens']);
    assert.equal(screens.expoPrelude, false);

    const safeArea = resolveModules({modulesSpec: 'safe-area-context'});
    assert.deepEqual(safeArea.ids, ['safe-area-context']);
    assert.equal(safeArea.expoPrelude, false);

    const netinfo = resolveModules({modulesSpec: 'netinfo'});
    assert.deepEqual(netinfo.ids, ['netinfo']);
    assert.equal(netinfo.expoPrelude, false);

    const lottie = resolveModules({modulesSpec: 'lottie'});
    assert.deepEqual(lottie.ids, ['lottie']);
    assert.equal(lottie.expoPrelude, false);
    assert.ok(lottie.files.includes('modules/lottie.js'));

    const minusExpoUi = resolveModules({modulesSpec: 'all,-expo-ui'});
    assert.ok(minusExpoUi.ids.includes('expo'));
    assert.ok(!minusExpoUi.ids.includes('expo-ui'));

    // Contradiction & error cases
    assert.throws(() => resolveModules({modulesSpec: 'expo-ui,-expo'}), /Cannot exclude module "expo" because it is required by "expo-ui"/);
    assert.throws(() => resolveModules({modulesSpec: 'tabs,-screens'}), /Cannot exclude module "screens" because it is required by "tabs"/);
    assert.throws(() => resolveModules({modulesSpec: 'core,expo'}), /cannot be combined/);
    assert.throws(() => resolveModules({modulesSpec: 'bogus'}), /Unknown petasos module "bogus"/);
    assert.throws(() => resolveModules({modulesSpec: 'expo,,screens'}), /empty entry/);
  }

  // 3. Auto-detection from appDir/package.json (including monorepo hoisting isolation)
  {
    const monoRoot = join(dir, 'mono');
    writeJson(join(monoRoot, 'node_modules/expo/package.json'), {name: 'expo', version: '58.0.0'});

    const rnApp = join(monoRoot, 'apps/rn-only');
    writeJson(join(rnApp, 'package.json'), {name: 'rn-only', dependencies: {'react-native': '0.88.0'}});
    const rnResolved = resolveModules({appDir: rnApp, modulesSpec: ''});
    assert.equal(rnResolved.mode, 'auto');
    assert.deepEqual(rnResolved.ids, []);
    assert.equal(rnResolved.expoPrelude, false);

    // Direct local node_modules package IS detected (both exact and prefixed), while hoisted parent expo is NOT.
    writeJson(join(rnApp, 'node_modules/react-native-svg/package.json'), {name: 'react-native-svg', version: '15.0.0'});
    const rnWithLocalSvg = resolveModules({appDir: rnApp, modulesSpec: ''});
    assert.deepEqual(rnWithLocalSvg.ids, ['svg']);
    assert.equal(rnWithLocalSvg.reasons.svg, 'installed:react-native-svg');

    const localPrefixApp = join(monoRoot, 'apps/local-prefix');
    writeJson(join(localPrefixApp, 'package.json'), {name: 'local-prefix', dependencies: {'react-native': '0.88.0'}});
    writeJson(join(localPrefixApp, 'node_modules/expo-updates/package.json'), {name: 'expo-updates', version: '58.0.0'});
    writeJson(join(localPrefixApp, 'node_modules/@react-native-firebase/storage/package.json'), {name: '@react-native-firebase/storage', version: '27.0.0'});
    const localPrefixResolved = resolveModules({appDir: localPrefixApp, modulesSpec: ''});
    assert.deepEqual(localPrefixResolved.ids, ['expo', 'firebase']);
    assert.equal(localPrefixResolved.reasons.expo, 'installed:expo-updates');
    assert.equal(localPrefixResolved.reasons.firebase, 'installed:@react-native-firebase/storage');

    const expoUiApp = join(dir, 'apps/expo-ui-app');
    writeJson(join(expoUiApp, 'package.json'), {name: 'expo-ui-app', dependencies: {'react-native': '0.88.0', '@expo/ui': '58.2.1'}});
    const expoUiResolved = resolveModules({appDir: expoUiApp, modulesSpec: ''});
    assert.deepEqual(expoUiResolved.ids, ['expo', 'expo-ui']);
    assert.equal(expoUiResolved.expoPrelude, true);

    // Exclusion-only spec against appDir removes from auto-detected set (and does not pull removed module's requires).
    const expoUiExcluded = resolveModules({appDir: expoUiApp, modulesSpec: '-expo-ui'});
    assert.deepEqual(expoUiExcluded.ids, []);

    const expoAndUiApp = join(dir, 'apps/expo-and-ui-app');
    writeJson(join(expoAndUiApp, 'package.json'), {name: 'expo-and-ui-app', dependencies: {'react-native': '0.88.0', expo: '58.0.0', '@expo/ui': '58.2.1'}});
    const expoOnlyAfterExclude = resolveModules({appDir: expoAndUiApp, modulesSpec: '-expo-ui'});
    assert.deepEqual(expoOnlyAfterExclude.ids, ['expo']);

    const routerApp = join(dir, 'apps/router-app');
    writeJson(join(routerApp, 'package.json'), {name: 'router-app', dependencies: {'expo-router': '5.0.0'}});
    const routerResolved = resolveModules({appDir: routerApp, modulesSpec: ''});
    assert.deepEqual(routerResolved.ids, ['expo', 'screens', 'tabs', 'safe-area-context']);

    const prefixApp = join(dir, 'apps/prefix-app');
    writeJson(join(prefixApp, 'package.json'), {name: 'prefix-app', dependencies: {'expo-custom-pkg': '1.0.0', '@react-native-firebase/firestore': '27.0.0'}});
    const prefixResolved = resolveModules({appDir: prefixApp, modulesSpec: ''});
    assert.deepEqual(prefixResolved.ids, ['expo', 'firebase']);
  }

  // 4. Real Hermes / Fantom runtime isolation & combination checks (iOS & Android)
  for (const platform of ['ios', 'android']) {
    // A: Core only — no expo, no ecosystem modules, excluded views fail closed as unsupported
    {
      const {probe, unsupported} = runOnFantom(platform, `
        show('RNSScreenStack');
        show('ViewManagerAdapter_ExpoImage');
        return {
          hasExpo: typeof globalThis.expo !== 'undefined',
          modulesConfig: globalThis.__petasosConfig.modules,
          hasDeviceInfo: !!get('DeviceInfo'),
          hasNetworking: !!get('Networking'),
          hasImageLoader: !!get('ImageLoader'),
          hasDialog: !!get(${JSON.stringify(platform === 'ios' ? 'AlertManager' : 'DialogManagerAndroid')}),
          hasRNSModule: !!get('RNSModule'),
          hasSafeAreaContext: !!get('RNCSafeAreaContext'),
          hasAsyncStorage: !!get('RNCAsyncStorage'),
          hasNetInfo: !!get('RNCNetInfo'),
          hasKeyboardController: !!get('KeyboardController'),
          hasSvgModule: !!get('RNSVGSoundModule'),
          hasLottieView: typeof __petasos.views.LottieAnimationView === 'function',
          hasLottieDraw: typeof __petasos.draws.LottieAnimationView === 'function',
        };
      `, {modulesSpec: 'core'});
      assert.equal(probe.ok, true, probe.error);
      assert.equal(probe.value.hasExpo, false);
      assert.deepEqual(probe.value.modulesConfig, []);
      assert.equal(probe.value.hasDeviceInfo, true);
      assert.equal(probe.value.hasNetworking, true);
      assert.equal(probe.value.hasImageLoader, true);
      assert.equal(probe.value.hasDialog, true);
      assert.equal(probe.value.hasRNSModule, false);
      assert.equal(probe.value.hasSafeAreaContext, false);
      assert.equal(probe.value.hasAsyncStorage, false);
      assert.equal(probe.value.hasNetInfo, false);
      assert.equal(probe.value.hasKeyboardController, false);
      assert.equal(probe.value.hasSvgModule, false);
      assert.equal(probe.value.hasLottieView, false);
      assert.equal(probe.value.hasLottieDraw, false);
      assert.ok(unsupported.includes('native view RNSScreenStack'), `expected unsupported RNSScreenStack, got ${JSON.stringify(unsupported)}`);
      assert.ok(unsupported.includes('native view ViewManagerAdapter_ExpoImage'), `expected unsupported ExpoImage, got ${JSON.stringify(unsupported)}`);
    }

    // Lottie is independent of Expo and other view modules.
    {
      const {probe, unsupported} = runOnFantom(platform, `
        show('RNSScreenStack');
        return {
          hasExpo: typeof globalThis.expo !== 'undefined',
          hasLottieView: typeof __petasos.views.LottieAnimationView === 'function',
          hasLottieDraw: typeof __petasos.draws.LottieAnimationView === 'function',
          hasRNSModule: !!get('RNSModule'),
        };
      `, {modulesSpec: 'lottie'});
      assert.equal(probe.ok, true, probe.error);
      assert.equal(probe.value.hasExpo, false);
      assert.equal(probe.value.hasLottieView, true);
      assert.equal(probe.value.hasLottieDraw, true);
      assert.equal(probe.value.hasRNSModule, false);
      assert.ok(unsupported.includes('native view RNSScreenStack'));
    }

    // B: Core + Expo (without screens, expo-ui, or netinfo)
    {
      const {probe, unsupported} = runOnFantom(platform, `
        show('RNSScreenStack');
        return {
          hasExpo: typeof globalThis.expo === 'object',
          hasFetch: !!globalThis.expo?.modules?.ExpoFetchModule,
          hasSecureStore: !!globalThis.expo?.modules?.ExpoSecureStore,
          hasFileSystem: !!globalThis.expo?.modules?.ExponentFileSystem,
          hasExpoImageView: typeof __petasos.views.ViewManagerAdapter_ExpoImage === 'function',
          hasRNSModule: !!get('RNSModule'),
          hasNetInfo: !!get('RNCNetInfo'),
          hasExpoUI: !!__petasos.viewConfigs?.ExpoUI,
          hasExpoUIModule: 'ExpoUI' in (globalThis.expo?.modules ?? {}),
        };
      `, {modulesSpec: 'expo'});
      assert.equal(probe.ok, true, probe.error);
      assert.equal(probe.value.hasExpo, true);
      assert.equal(probe.value.hasFetch, true);
      assert.equal(probe.value.hasSecureStore, true);
      assert.equal(probe.value.hasFileSystem, true);
      assert.equal(probe.value.hasExpoImageView, true);
      assert.equal(probe.value.hasRNSModule, false);
      assert.equal(probe.value.hasNetInfo, false);
      assert.equal(probe.value.hasExpoUI, false);
      assert.equal(probe.value.hasExpoUIModule, false);
      assert.ok(unsupported.includes('native view RNSScreenStack'));
    }

    // C: Core + Expo UI (auto-pulls expo, runs without screens, exposes ExpoUI native module & sheetFrame)
    {
      const {probe} = runOnFantom(platform, `
        const frame = __petasos.sheetFrame(390, 844, -1, 180);
        return {
          modulesConfig: globalThis.__petasosConfig.modules,
          hasExpo: typeof globalThis.expo === 'object',
          hasExpoUIConfig: typeof __petasos.viewConfigs?.ExpoUI === 'function',
          hasExpoUIHost: typeof __petasos.views.ViewManagerAdapter_ExpoUI_HostView === 'function',
          hasExpoUIModule: typeof globalThis.expo?.modules?.ExpoUI?.getMaterialColors === 'function',
          sheetFrameValid: typeof frame?.y === 'number' && typeof frame?.tall === 'number',
          hasScreensView: typeof __petasos.views.RNSScreenStack === 'function',
        };
      `, {modulesSpec: 'expo-ui'});
      assert.equal(probe.ok, true, probe.error);
      assert.deepEqual(probe.value.modulesConfig, ['expo', 'expo-ui']);
      assert.equal(probe.value.hasExpo, true);
      assert.equal(probe.value.hasExpoUIConfig, true);
      assert.equal(probe.value.hasExpoUIHost, true);
      assert.equal(probe.value.hasExpoUIModule, true);
      assert.equal(probe.value.sheetFrameValid, true);
      assert.equal(probe.value.hasScreensView, false);
    }

    // D: Core + Screens (without expo or tabs)
    {
      const {probe} = runOnFantom(platform, `
        return {
          hasExpo: typeof globalThis.expo !== 'undefined',
          hasRNSModule: !!get('RNSModule'),
          hasScreensView: typeof __petasos.views.RNSScreenStack === 'function',
          hasTabsHost: typeof __petasos.views[__petasosConfig.platform === 'ios' ? 'RNSTabsHostIOS' : 'RNSTabsHostAndroid'] === 'function',
        };
      `, {modulesSpec: 'screens'});
      assert.equal(probe.ok, true, probe.error);
      assert.equal(probe.value.hasExpo, false);
      assert.equal(probe.value.hasRNSModule, true);
      assert.equal(probe.value.hasScreensView, true);
      assert.equal(probe.value.hasTabsHost, false);
    }

    // E: Core + SafeAreaContext (without screens or expo)
    {
      const {probe} = runOnFantom(platform, `
        const constants = get('RNCSafeAreaContext')?.getConstants();
        return {
          hasExpo: typeof globalThis.expo !== 'undefined',
          hasRNSModule: !!get('RNSModule'),
          hasProvider: typeof __petasos.views.RNCSafeAreaProvider === 'function',
          hasView: typeof __petasos.views.RNCSafeAreaView === 'function',
          topInset: constants?.initialWindowMetrics?.insets?.top,
        };
      `, {modulesSpec: 'safe-area-context'});
      assert.equal(probe.ok, true, probe.error);
      assert.equal(probe.value.hasExpo, false);
      assert.equal(probe.value.hasRNSModule, false);
      assert.equal(probe.value.hasProvider, true);
      assert.equal(probe.value.hasView, true);
      assert.equal(typeof probe.value.topInset, 'number');
    }

    // F: Core + NetInfo (without expo)
    {
      const {probe} = runOnFantom(platform, `
        return get('RNCNetInfo').getCurrentState().then(state => ({
          hasExpo: typeof globalThis.expo !== 'undefined',
          type: state.type,
          isConnected: state.isConnected,
        }));
      `, {modulesSpec: 'netinfo'});
      assert.equal(probe.ok, true, probe.error);
      assert.equal(probe.value.hasExpo, false);
      assert.equal(probe.value.type, 'wifi');
      assert.equal(probe.value.isConnected, true);
    }
  }

  // 5. Build cache invalidation & doctor --json reporting
  {
    const appDir = join(dir, 'cache-app');
    writeJson(join(appDir, 'package.json'), {name: 'cache-app', dependencies: {'react-native': '0.88.0'}});
    writeFileSync(join(appDir, 'app.js'), 'globalThis.__hasExpoAtBoot = typeof globalThis.expo !== "undefined";\n');
    mkdirSync(join(appDir, 'petasos'), {recursive: true});
    writeFileSync(join(appDir, 'petasos/bundle.sh'), '#!/bin/bash\ncp app.js "$2"\n');
    writeFileSync(join(appDir, 'petasos/mocks.js'), '// empty\n');

    const runCli = (args, extraEnv = {}) => spawnSync(process.execPath, [cli, ...args], {
      cwd: appDir,
      encoding: 'utf8',
      env: {...process.env, PETASOS_RN: rn, PETASOS_MODULES: '', ...extraEnv},
    });

    // doctor --json reports auto-resolved modules
    const doc = runCli(['doctor', appDir, '--json']);
    const docJson = JSON.parse(doc.stdout);
    assert.deepEqual(docJson.modules, {mode: 'auto', ids: [], expoPrelude: false});

    // First build: auto -> core only
    const b1 = runCli(['build', '--platform', 'android']);
    assert.equal(b1.status, 0, b1.stdout + b1.stderr);
    assert.match(b1.stdout, /packed in/);
    const key1 = readFileSync(join(appDir, 'petasos/build/android.key'), 'utf8');

    // Second build with same selection: cache hit (no repack)
    const b2 = runCli(['build', '--platform', 'android']);
    assert.equal(b2.status, 0, b2.stdout + b2.stderr);
    assert.doesNotMatch(b2.stdout, /packed in/);
    assert.equal(readFileSync(join(appDir, 'petasos/build/android.key'), 'utf8'), key1);

    // Third build with --modules expo: cache miss -> repacks with expo
    const b3 = runCli(['build', '--platform', 'android', '--modules', 'expo']);
    assert.equal(b3.status, 0, b3.stdout + b3.stderr);
    assert.match(b3.stdout, /packed in/);
    const key3 = readFileSync(join(appDir, 'petasos/build/android.key'), 'utf8');
    assert.notEqual(key3, key1);

    // Fourth build with PETASOS_MODULES=core: cache miss -> repacks back to core
    const b4 = runCli(['build', '--platform', 'android'], {PETASOS_MODULES: 'core'});
    assert.equal(b4.status, 0, b4.stdout + b4.stderr);
    assert.match(b4.stdout, /packed in/);
    assert.equal(readFileSync(join(appDir, 'petasos/build/android.key'), 'utf8').split('\n')[0], key1.split('\n')[0]);

    // Unknown module in CLI fails cleanly
    const bad = runCli(['build', '--platform', 'android', '--modules', 'does-not-exist']);
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /Unknown petasos module "does-not-exist"/);

    // doctor --json with invalid PETASOS_MODULES still emits valid JSON with the error in problems
    const badDoc = runCli(['doctor', appDir, '--json'], {PETASOS_MODULES: 'bogus'});
    assert.equal(badDoc.status, 1);
    const badDocJson = JSON.parse(badDoc.stdout);
    assert.equal(badDocJson.ok, false);
    assert.equal(badDocJson.modules.mode, 'invalid');
    assert.ok(badDocJson.problems.some(p => /Unknown petasos module "bogus"/.test(p)));

    // Same-platform multi-target bundle isolation via bundlePathOf + --out
    const projectDir = join(appDir, 'petasos');
    const coreOut = bundlePathOf(projectDir, 'android', 'core');
    const expoOut = bundlePathOf(projectDir, 'android', 'expo');
    const defaultOut = bundlePathOf(projectDir, 'android', undefined);
    assert.notEqual(coreOut, expoOut);
    assert.notEqual(coreOut, defaultOut);
    assert.notEqual(expoOut, defaultOut);
    assert.equal(runCli(['build', '--platform', 'android', '--modules', 'core', '--out', coreOut]).status, 0);
    assert.equal(runCli(['build', '--platform', 'android', '--modules', 'expo', '--out', expoOut]).status, 0);
    for (const [hbcPath, expectExpo] of [[coreOut, false], [expoOut, true]]) {
      const probeCmds = ['print("HAS_EXPO:" + (typeof globalThis.expo !== "undefined"))'].map(c => c.length + '\n' + c).join('');
      const res = spawnSync(tester, ['--bundlePath', hbcPath, '--interactive', '--minLogLevel', 'error'], {encoding: 'utf8', input: probeCmds});
      assert.equal(res.status, 0, res.stderr || res.stdout);
      assert.match(res.stdout, new RegExp(`HAS_EXPO:${expectExpo}`));
    }

    // --out pointing beside existing app source files must NOT delete or overwrite sibling .js / .key / .hbc.js files
    const siblingJs = join(appDir, 'index.js');
    const siblingKey = join(appDir, 'index.key');
    const siblingHbcJs = join(appDir, 'index.hbc.js');
    writeFileSync(siblingJs, '// app entry\n');
    writeFileSync(siblingKey, 'keep-key\n');
    writeFileSync(siblingHbcJs, 'keep-hbc-js\n');
    const customOut = join(appDir, 'index.hbc');
    const outBuild = runCli(['build', '--platform', 'android', '--modules', 'core', '--out', customOut]);
    assert.equal(outBuild.status, 0, outBuild.stdout + outBuild.stderr);
    assert.equal(readFileSync(siblingJs, 'utf8'), '// app entry\n');
    assert.equal(readFileSync(siblingKey, 'utf8'), 'keep-key\n');
    assert.equal(readFileSync(siblingHbcJs, 'utf8'), 'keep-hbc-js\n');

    // Reusing the same --out across platforms must invalidate the cache instead of returning stale bytecode
    const readPlatform = hbcPath => {
      const probeCmds = ['print("PLAT:" + globalThis.__petasosConfig.platform)'].map(c => c.length + '\n' + c).join('');
      const res = spawnSync(tester, ['--bundlePath', hbcPath, '--interactive', '--minLogLevel', 'error'], {encoding: 'utf8', input: probeCmds});
      assert.equal(res.status, 0, res.stderr || res.stdout);
      const m = /PLAT:(ios|android)/.exec(res.stdout);
      assert.ok(m, `missing PLAT in ${res.stdout}`);
      return m[1];
    };
    assert.equal(readPlatform(customOut), 'android');
    assert.equal(runCli(['build', '--platform', 'ios', '--modules', 'core', '--out', customOut]).status, 0);
    assert.equal(readPlatform(customOut), 'ios');
    assert.equal(runCli(['build', '--platform', 'android', '--modules', 'core', '--out', customOut]).status, 0);
    assert.equal(readPlatform(customOut), 'android');

    // Alternating default output and explicit --out (including via a symlinked directory) pointing to the same .hbc must share one cache stamp
    const defaultAndroidHbc = join(appDir, 'petasos/build/android.hbc');
    const buildLink = join(dir, 'build-symlink');
    symlinkSync(join(appDir, 'petasos/build'), buildLink);
    const symlinkedAndroidHbc = join(buildLink, 'android.hbc');
    assert.equal(runCli(['build', '--platform', 'android', '--modules', 'core']).status, 0);
    assert.equal(runCli(['build', '--platform', 'android', '--modules', 'expo', '--out', symlinkedAndroidHbc]).status, 0);
    const backToCore = runCli(['build', '--platform', 'android', '--modules', 'core']);
    assert.equal(backToCore.status, 0, backToCore.stdout + backToCore.stderr);
    assert.match(backToCore.stdout, /packed in/);
    assert.equal(runCli(['build', '--platform', 'android', '--modules', 'expo', '--out', defaultAndroidHbc]).status, 0);
    const backToCore2 = runCli(['build', '--platform', 'android', '--modules', 'core']);
    assert.equal(backToCore2.status, 0, backToCore2.stdout + backToCore2.stderr);
    assert.match(backToCore2.stdout, /packed in/);

    // Case-insensitive alias (e.g. ANDROID.hbc / BUILD/android.hbc on macOS) or external overwrite must never return stale bytecode
    const upperAlias = join(appDir, 'petasos/BUILD/ANDROID.hbc');
    assert.equal(runCli(['build', '--platform', 'android', '--modules', 'core']).status, 0);
    assert.equal(runCli(['build', '--platform', 'android', '--modules', 'expo', '--out', upperAlias]).status, 0);
    const backToCore3 = runCli(['build', '--platform', 'android', '--modules', 'core']);
    assert.equal(backToCore3.status, 0, backToCore3.stdout + backToCore3.stderr);
    const hasExpoCheck = spawnSync(tester, ['--bundlePath', defaultAndroidHbc, '--interactive', '--minLogLevel', 'error'], {
      encoding: 'utf8',
      input: ['print("HAS_EXPO:" + (typeof globalThis.expo !== "undefined"))'].map(c => c.length + '\n' + c).join(''),
    });
    assert.equal(hasExpoCheck.status, 0, hasExpoCheck.stderr || hasExpoCheck.stdout);
    assert.match(hasExpoCheck.stdout, /HAS_EXPO:false/);
  }

  // 6. pack.mjs strict CLI flag validation
  {
    const dummyJs = join(dir, 'dummy.js'), dummyHbc = join(dir, 'dummy.hbc');
    writeFileSync(dummyJs, '');
    const pack = extra => spawnSync(process.execPath, [join(root, 'src/pack.mts'), 'android', dummyJs, dummyHbc, ...extra], {
      cwd: root,
      encoding: 'utf8',
      env: {...process.env, PETASOS_RN: rn, PETASOS_MODULES: ''},
    });
    for (const [args, pattern] of [
      [['--modules='], /--modules needs a value/],
      [['--modules=   '], /--modules needs a value/],
      [['--modules', 'core'], /use --modules=<value>/],
      [['--modules=core', '--modules=expo'], /--modules may only be passed once/],
      [['--optimize', '--optimize'], /--optimize may only be passed once/],
      [['--allow-mismatch', '--allow-mismatch'], /--allow-mismatch may only be passed once/],
      [['--unknown-flag'], /unknown option --unknown-flag/],
    ]) {
      const res = pack(args);
      assert.equal(res.status, 2, `expected exit 2 for ${args.join(' ')}, got ${res.status}: ${res.stderr}`);
      assert.match(res.stderr, pattern);
    }
  }

  // 7. Full Expo UI suite (including bottom sheets) runs cleanly without Screens (PETASOS_MODULES=expo-ui)
  {
    const res = spawnSync(process.execPath, [join(root, 'test/expo-ui.mjs')], {
      cwd: root,
      encoding: 'utf8',
      env: {...process.env, PETASOS_RN: rn, PETASOS_MODULES: 'expo-ui'},
    });
    assert.equal(res.status, 0, `expo-ui without screens failed:\n${res.stdout}\n${res.stderr}`);
  }

  console.log('PASS');
} finally {
  rmSync(dir, {recursive: true, force: true});
}
