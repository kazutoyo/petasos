import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'expo-'));
try {
  const bundle = join(dir, 'test.js');
  writeFileSync(bundle, `
    function check(value, message) {
      if (!value) throw new Error(message);
    }
    const events = [];
    class Source extends expo.EventEmitter {
      startObserving(name) { events.push('start ' + name); }
      stopObserving(name) { events.push('stop ' + name); }
    }
    const source = new Source();
    const a = source.addListener('x', n => events.push(n));
    const b = source.addListener('x', n => events.push(n * 2));
    source.emit('x', 1);
    a.remove();
    source.emit('x', 3);
    b.remove();
    b.remove();
    source.emit('x', 4);
    check(events.join() === 'start x,1,2,6,stop x', events.join());

    // SDK 58 lookup with neither legacy bridge nor TurboModule fallback installed.
    function requireOptionalNativeModule(name) {
      return expo.modules[name] ?? null;
    }
    check(requireOptionalNativeModule('Absent') === null, 'optional module');
    check(requireOptionalNativeModule('Absent') === null, 'repeat lookup');
    check(Array.isArray(expo.modules.ExpoFontLoader.getLoadedFonts()), 'sync fonts');
    // The colors of Theme.Material3.Light in Material Components for Android 1.13.0, as ExpoRouterModule.kt writes them.
    const {Material3Color, Material3DynamicColor} = expo.modules.ExpoRouter;
    check(['primary', 'onPrimaryContainer', 'surfaceInverse', 'onSurfaceInverse', 'primaryInverse', 'inverseSurface', 'scrim'].map(n => Material3Color(n, 'light')).join() === '#6750a4,#21005d,#322f35,#f5eff7,#d0bcff,,', 'material colors');
    check(Material3DynamicColor('surface', 'unspecified') === '#fef7ff', 'dynamic color');
    let message = '';
    try { expo.modules.ExpoClipboard.getUrlAsync(); } catch (e) { message = e.message; }
    check(message.includes('ExpoClipboard') && message.includes('getUrlAsync'), 'missing method');
    const agent = expo.modules.ExponentConstants.getWebViewUserAgentAsync();
    check(agent instanceof Promise, 'async user agent');
    agent.then(value => {
      if (value.includes('Android')) expo.modules.AsyncCheckPassed;
    });
  `);
  const root = fileURLToPath(new URL('..', import.meta.url)), packed = join(dir, 'test.hbc');
  execFileSync(process.execPath, [join(root, 'src/pack.mjs'), 'android', bundle, packed]);
  const tester = join(process.env.PETASOS_RN ?? join(root, '.rn'), 'private/react-native-fantom/build/tester-opt/fantom_tester');
  const query = '$$petasos("report")';
  const output = execFileSync(tester, ['--bundlePath', packed, '--interactive', '--minLogLevel', 'error'], {encoding: 'utf8', input: `${query.length}\n${query}`});
  const report = JSON.parse(output.split('\n').find(l => l.includes('"type":"lc"'))).value.expo;
  assert.deepEqual(report, {
    missingModules: ['Absent', 'Absent', 'AsyncCheckPassed'],
    simulated: ['ExponentConstants.getWebViewUserAgentAsync']
  });

  // Verify ExpoCamera on both iOS and Android (permissions, flags, platform-specific codecs, dismissScanner, unsupported methods).
  const cameraJs = join(dir, 'camera.js');
  writeFileSync(cameraJs, `
    globalThis.__cameraProbe = null;
    (async () => {
      const cam = expo.modules.ExpoCamera;
      const camPerm = await cam.getCameraPermissionsAsync();
      const micPerm = await cam.getMicrophonePermissionsAsync();
      const camReq = await cam.requestCameraPermissionsAsync();
      const micReq = await cam.requestMicrophonePermissionsAsync();
      await cam.dismissScanner();
      const codecsType = typeof cam.getAvailableVideoCodecsAsync;
      const codecs = codecsType === 'function' ? await cam.getAvailableVideoCodecsAsync() : undefined;
      const missingErrors = [];
      for (const name of ['scanFromURLAsync', 'launchScanner', 'scanDocumentAsync']) {
        try { cam[name](); } catch (e) { missingErrors.push(String(e.message)); }
      }
      globalThis.__cameraProbe = {
        flags: [cam.isModernBarcodeScannerAvailable, cam.isDocumentScannerAvailable, cam.toggleRecordingAsyncAvailable],
        camPerm, micPerm, camReq, micReq, codecsType, codecs, missingErrors,
      };
    })();
  `);
  for (const platform of ['ios', 'android']) {
    const hbc = join(dir, `camera-${platform}.hbc`);
    execFileSync(process.execPath, [join(root, 'src/pack.mjs'), platform, cameraJs, hbc]);
    const cmds = ['$$petasos("advance", {"ms": 16})', 'print("CAM:" + JSON.stringify(globalThis.__cameraProbe))'];
    const out = execFileSync(tester, ['--bundlePath', hbc, '--interactive', '--minLogLevel', 'error'], {
      encoding: 'utf8',
      input: cmds.map(c => `${c.length}\n${c}`).join(''),
    });
    const line = out.split('\n').find(l => l.startsWith('CAM:'));
    assert.ok(line, `${platform}: missing CAM output`);
    const probe = JSON.parse(line.slice(4));
    assert.deepEqual(probe.flags, [false, false, false]);
    for (const perm of [probe.camPerm, probe.micPerm]) {
      assert.equal(perm.status, 'undetermined');
      assert.equal(perm.granted, false);
      assert.equal(perm.canAskAgain, true);
      assert.equal(perm.expires, 'never');
    }
    for (const req of [probe.camReq, probe.micReq]) {
      assert.equal(req.status, 'denied');
      assert.equal(req.granted, false);
    }
    if (platform === 'ios') {
      assert.equal(probe.codecsType, 'function');
      assert.deepEqual(probe.codecs, []);
    } else {
      assert.equal(probe.codecsType, 'undefined');
      assert.equal(probe.codecs, undefined);
    }
    assert.equal(probe.missingErrors.length, 3);
    for (const [i, name] of ['scanFromURLAsync', 'launchScanner', 'scanDocumentAsync'].entries()) {
      assert.ok(probe.missingErrors[i].includes('ExpoCamera') && probe.missingErrors[i].includes(name), probe.missingErrors[i]);
    }
  }
  console.log('PASS Expo events, optional lookup, sync/async calls, missing method, ExpoCamera and report');
} finally {
  rmSync(dir, {recursive: true});
}
