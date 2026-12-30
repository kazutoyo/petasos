// Regression tests for Stage 2 (P1):
// 1. __petasosConfig.versions injection & semver helpers (unknown never treated as latest)
// 2. 4-state module Proxy (implemented / absent / unimplemented / unknown), stable stub identity,
//    `in` / `Object.keys` consistency, `nativeModule` partial merge, `absent` hiding built-in mocks, `viewConfigs` registry
// 3. Unified DeviceProfile consistency across ExponentConstants, ExpoDevice, RNDeviceInfo, Appearance
// 4. Structured View Commands via nativeFabricUIManager.dispatchCommand proxy
// 5. React/Fabric fiber adapter shape validation (fails loudly with INCOMPATIBLE_REACT_INTERNALS)
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {appVersions, compat} from '../src/host.mjs';

const root = resolve(import.meta.dirname, '..');
const rn = resolve(process.env.PETASOS_RN ?? join(root, '.rn'));
const tester = join(rn, 'private/react-native-fantom/build/tester-opt/fantom_tester');
const dir = mkdtempSync(join(tmpdir(), 'petasos-stage2-'));
const write = (rel, content) => {
  const file = join(dir, rel);
  mkdirSync(join(file, '..'), {recursive: true});
  writeFileSync(file, content);
  return file;
};

function runInFantom(platform, code, {app, mocks} = {}) {
  const js = join(dir, `${platform}-${Math.random().toString(36).slice(2)}.js`);
  const hbc = js + '.hbc';
  writeFileSync(js, code);
  const packArgs = [join(root, 'src/pack.mjs'), platform, js, hbc, ...(app ? ['--app=' + app] : []), ...(mocks ? [mocks] : [])];
  execFileSync(process.execPath, packArgs, {env: {...process.env, PETASOS_RN: rn}});
  const cmds = ['$$petasos("advance", {"ms": 16})', '$$petasos("report")'].map(c => c.length + '\n' + c).join('');
  const {stdout, stderr, status} = spawnSync(tester, ['--bundlePath', hbc, '--interactive', '--minLogLevel', 'error'], {encoding: 'utf8', input: cmds});
  assert.equal(status, 0, stderr || stdout);
  const messages = stdout.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l));
  const replies = messages.filter(m => m.type === 'lc');
  const results = messages.filter(m => m.message?.startsWith('STAGE2 ')).map(m => JSON.parse(m.message.slice(7)));
  return {replies, results, stdout, stderr};
}

try {
  // --- 1. compat.json loaded & appVersions resolves tracked packages ---
  assert.equal(compat.version, 1);
  assert.ok(compat.packages['react-native-worklets']);
  const fakeApp = join(dir, 'app');
  write('app/package.json', JSON.stringify({private: true, dependencies: {'react-native': '0.89.1', expo: '59.0.2', 'react-native-device-info': '14.0.0'}}));
  write('app/node_modules/react-native/package.json', JSON.stringify({version: '0.89.1'}));
  write('app/node_modules/expo/package.json', JSON.stringify({version: '59.0.2'}));
  write('app/node_modules/react-native-screens/package.json', JSON.stringify({version: '4.12.0'}));
  assert.deepEqual(appVersions(fakeApp), {'react-native': '0.89.1', expo: '59.0.2', 'react-native-screens': '4.12.0'});

  // --- 2. Versions, 4-state Proxy, nativeModule merge, absent built-in hiding, viewConfigs, DeviceProfile (iOS) ---
  const mocksIos = write('mocks-ios.js', `
    __petasos.nativeModule('Appearance', { customExtra() { return 'merged'; } });
    __petasos.modules.FourState = Object.freeze({
      now: () => 'ok',
      nullable: null,
      later: undefined,
      explicitAbsent: __petasos.ABSENT,
      todo: __petasos.UNIMPLEMENTED,
    });
    __petasos.expoModule('FourStateExpo', {
      val: 7,
      gone: __petasos.ABSENT,
      wip: __petasos.UNIMPLEMENTED,
    });
    __petasos.viewConfigs.CustomKit = view => ({validAttributes: {v: view}, directEventTypes: {}});
    __petasos.absent.add('ExpoClipboard');
    __petasos.absent.add('RNDeviceInfo');
  `);

  const iosRun = runInFantom('ios', `
    const p = __petasos;
    const fs = nativeModuleProxy.FourState;
    const fse = expo.modules.FourStateExpo;
    const appMod = nativeModuleProxy.Appearance;
    const beforeScheme = appMod.getColorScheme();
    appMod.setColorScheme('dark');
    const afterScheme = appMod.getColorScheme();
    appMod.setColorScheme('unspecified');
    const resetScheme = appMod.getColorScheme();
    nativeLoggingHook('STAGE2 ' + JSON.stringify({
      versions: {
        rn: p.version('react-native'),
        missing: p.version('not-installed'),
        gteOk: p.versionGte('react-native', '0.89.0'),
        gteExact: p.versionGte('react-native', '0.89.1'),
        gteNo: p.versionGte('react-native', '0.90.0'),
        ltOk: p.versionLt('react-native', '0.90.0'),
        preLtStable: p.compareVersion('1.2.3-rc.1', '1.2.3'),
        preOrder: p.compareVersion('1.2.3-rc.1', '1.2.3-rc.2'),
        unknownGte: p.versionGte('not-installed', '0.1.0'),
        unknownLt: p.versionLt('not-installed', '99.0.0'),
      },
      rnProxy: {
        now: fs.now(),
        nullable: fs.nullable,
        hasNow: 'now' in fs,
        hasNullable: 'nullable' in fs,
        laterIsUndef: fs.later === undefined,
        hasLater: 'later' in fs,
        explicitAbsentIsUndef: fs.explicitAbsent === undefined,
        hasExplicitAbsent: 'explicitAbsent' in fs,
        keys: Object.keys(fs).sort(),
        todoType: typeof fs.todo,
        todoStable: fs.todo === fs.todo,
        hasTodo: 'todo' in fs,
        unknownType: typeof fs.unknownFn,
        unknownStable: fs.unknownFn === fs.unknownFn,
        hasUnknown: 'unknownFn' in fs,
      },
      expoProxy: {
        val: fse.val,
        goneIsUndef: fse.gone === undefined,
        hasGone: 'gone' in fse,
        wipStable: fse.wip === fse.wip,
        unknownStable: fse.other === fse.other,
        hasUnknown: 'other' in fse,
      },
      merge: {
        beforeScheme,
        afterScheme,
        resetScheme,
        customExtra: appMod.customExtra(),
      },
      absentBuiltins: {
        clipboardIsUndef: expo.modules.ExpoClipboard === undefined,
        hasClipboard: 'ExpoClipboard' in expo.modules,
        deviceInfo: __turboModuleProxy('RNDeviceInfo'),
        hasDeviceInfo: 'RNDeviceInfo' in nativeModuleProxy,
      },
      viewConfig: expo.getViewConfig('CustomKit', 'Hero'),
      deviceIos: {
        constDeviceName: expo.modules.ExponentConstants.deviceName,
        constSysVer: expo.modules.ExponentConstants.systemVersion,
        constStatusBar: expo.modules.ExponentConstants.statusBarHeight,
        constHasIosPlatform: Boolean(expo.modules.ExponentConstants.platform?.ios?.model),
        expoDeviceModel: expo.modules.ExpoDevice.modelName,
        expoDeviceOsVer: expo.modules.ExpoDevice.osVersion,
      },
      rnContracts: (() => {
        const ff = nativeModuleProxy.NativeReactNativeFeatureFlagsCxx;
        const beforeCxxAnim = ff.cxxNativeAnimatedEnabled();
        const hasCxxAnim = 'cxxNativeAnimatedEnabled' in ff;
        const hasCommonTest = 'commonTestFlag' in ff;
        const hasUnknown = 'definitelyNonExistentFlag' in ff;
        const unknownFlagIsUndef = ff.definitelyNonExistentFlag === undefined;
        const keys = Object.keys(ff);
        __petasos.nativeModule('NativeReactNativeFeatureFlagsCxx', {
          cxxNativeAnimatedEnabled: () => false,
          customTestFlag: () => true,
        });
        const afterOverrideCxxAnim = ff.cxxNativeAnimatedEnabled();
        const afterOverrideCustom = ff.customTestFlag();
        const hasCustom = 'customTestFlag' in ff;
        const keysAfterOverride = Object.keys(ff);
        return {
          cxxAnim: beforeCxxAnim,
          hasCxxAnim,
          commonTest: ff.commonTestFlag(),
          hasCommonTest,
          hasUnknown,
          unknownFlagIsUndef,
          keysHasCxxAnim: keys.includes('cxxNativeAnimatedEnabled'),
          afterOverrideCxxAnim,
          afterOverrideCustom,
          hasCustom,
          keysHasCustom: keysAfterOverride.includes('customTestFlag'),
          rnVer: nativeModuleProxy.PlatformConstants.getConstants().reactNativeVersion,
          appState: nativeModuleProxy.AppState.getConstants().initialAppState,
        };
      })(),
    }), 1);
  `, {app: fakeApp, mocks: mocksIos});

  assert.equal(iosRun.replies[0].ok, true, iosRun.replies[0].error);
  const [iosRes] = iosRun.results;
  assert.deepEqual(iosRes.versions, {
    rn: '0.89.1', missing: null, gteOk: true, gteExact: true, gteNo: false, ltOk: true,
    preLtStable: -1, preOrder: -1, unknownGte: false, unknownLt: false,
  });
  assert.deepEqual(iosRes.rnProxy, {
    now: 'ok', nullable: null, hasNow: true, hasNullable: true,
    laterIsUndef: true, hasLater: false, explicitAbsentIsUndef: true, hasExplicitAbsent: false,
    keys: ['now', 'nullable', 'todo'],
    todoType: 'function', todoStable: true, hasTodo: true,
    unknownType: 'function', unknownStable: true, hasUnknown: false,
  });
  assert.deepEqual(iosRes.expoProxy, {
    val: 7, goneIsUndef: true, hasGone: false, wipStable: true, unknownStable: true, hasUnknown: false,
  });
  assert.deepEqual(iosRes.merge, {beforeScheme: 'light', afterScheme: 'dark', resetScheme: 'light', customExtra: 'merged'});
  assert.deepEqual(iosRes.absentBuiltins, {clipboardIsUndef: true, hasClipboard: false, deviceInfo: null, hasDeviceInfo: false});
  assert.deepEqual(iosRes.viewConfig, {validAttributes: {v: 'Hero'}, directEventTypes: {}});
  assert.deepEqual(iosRes.deviceIos, {
    constDeviceName: 'iPhone', constSysVer: '27.2', constStatusBar: 62, constHasIosPlatform: true,
    expoDeviceModel: 'iPhone 17', expoDeviceOsVer: '27.2',
  });
  assert.equal(iosRes.rnContracts.cxxAnim, true);
  assert.equal(iosRes.rnContracts.hasCxxAnim, true);
  assert.equal(typeof iosRes.rnContracts.commonTest, 'boolean');
  assert.equal(iosRes.rnContracts.hasCommonTest, true);
  assert.equal(iosRes.rnContracts.hasUnknown, false);
  assert.equal(iosRes.rnContracts.unknownFlagIsUndef, true);
  assert.equal(iosRes.rnContracts.keysHasCxxAnim, true);
  assert.equal(iosRes.rnContracts.afterOverrideCxxAnim, false);
  assert.equal(iosRes.rnContracts.afterOverrideCustom, true);
  assert.equal(iosRes.rnContracts.hasCustom, true);
  assert.equal(iosRes.rnContracts.keysHasCustom, true);
  assert.deepEqual(iosRes.rnContracts.rnVer, {major: 0, minor: 89, patch: 1, prerelease: null});
  assert.equal(iosRes.rnContracts.appState, 'active');
  console.log('ok    versions, 4-state proxy, nativeModule merge, absent hiding, viewConfigs, iOS DeviceProfile');

  // --- 3. Android DeviceProfile consistency + strict command log parser (fails loudly on format drift) ---
  const androidRun = runInFantom('android', `
    let badCode = null;
    try { __petasos.parseCommandLog('Command {unexpected format}'); } catch (e) { badCode = e.code; }
    const parsed = __petasos.parseCommandLog('Command {type: ScrollView, tag: 77, nativeID: "", name: "scrollTo, args: [0,120,true]"}');
    const parsedNoArgs = __petasos.parseCommandLog('Command {type: TextInput, tag: 12, nativeID: "", name: "focus"}');
    nativeLoggingHook('STAGE2 ' + JSON.stringify({
      constDeviceName: expo.modules.ExponentConstants.deviceName,
      constSysVer: expo.modules.ExponentConstants.systemVersion,
      constStatusBar: expo.modules.ExponentConstants.statusBarHeight,
      rnDeviceModel: nativeModuleProxy.RNDeviceInfo.getConstants().model,
      expoDeviceModel: expo.modules.ExpoDevice.modelName,
      parsed,
      parsedNoArgs,
      badCode,
    }), 1);
  `, {app: fakeApp});
  assert.equal(androidRun.replies[0].ok, true, androidRun.replies[0].error);
  const [androidRes] = androidRun.results;
  assert.deepEqual(androidRes, {
    constDeviceName: 'Pixel 9', constSysVer: '15', constStatusBar: 24,
    rnDeviceModel: 'Pixel 9', expoDeviceModel: 'Pixel 9',
    parsed: {tag: 77, name: 'scrollTo', args: [0, 120, true]},
    parsedNoArgs: {tag: 12, name: 'focus', args: []},
    badCode: 'INCOMPATIBLE_REACT_INTERNALS',
  });
  console.log('ok    Android DeviceProfile + strict Fabric command log parser');

  // --- 4. React/Fabric fiber adapter fails loudly on incompatible host fiber shape ---
  const badFiber = runInFantom('android', `
    const broken = {tag: 5, type: 'RCTView', stateNode: {unexpectedShape: true}};
    __REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot(1, {containerInfo: null, current: {child: broken}});
  `);
  assert.equal(badFiber.replies[0].ok, false);
  assert.equal(badFiber.replies[0].code, 'INCOMPATIBLE_REACT_INTERNALS');
  assert.match(badFiber.replies[0].error, /Unexpected React Fabric host fiber shape/);
  console.log('ok    React/Fabric fiber adapter detects incompatible internals');

  console.log('PASS stage2');
} finally {
  rmSync(dir, {recursive: true, force: true});
}
