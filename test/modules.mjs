import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

function exercise() {
  const error = nativeModuleProxy.NitroModules.install();
  if (error != null) throw Error(error);
  const sheet = NitroModulesProxy.createHybridObject('UnistylesStyleSheet');
  sheet.jsMethods = {processColor() {}, parseBoxShadowString() {}};
  sheet.init({});
  sheet.configure({breakpoints: {xs: 0, md: 400, lg: 800}});
  const styles = sheet.create({box: {width: {xs: 1, md: 17, lg: 30}}});
  globalThis.RN$stopSurface = () => {};
  const tag = nativeModuleProxy.NativeFantomCxx.startSurface(400, 800, 1, 1, 0, 0);
  const ui = nativeFabricUIManager;
  if (!nativeModuleProxy.RNGestureHandlerModule) throw Error('Missing Gesture Handler');
  const child = ui.createNode(2, 'View', tag, {}, {});
  const fixed = ui.createNode(4, 'View', tag, {collapsable: false}, {});
  if (_isViewFlatteningDisabled(child) !== false || _isViewFlatteningDisabled(fixed) !== true) {
    throw Error('Gesture Handler did not read Fabric stacking context traits');
  }
  nativeLoggingHook('STYLES ' + JSON.stringify([sheet.hairlineWidth, styles.box.width]), 1);
}

const rn = process.env.PETASOS_RN || fileURLToPath(new URL('../.rn', import.meta.url));
const tester = resolve(rn, 'private/react-native-fantom/build/tester-opt/fantom_tester');
const dir = mkdtempSync(resolve(tmpdir(), 'modules-'));
try {
  const bundle = resolve(dir, 'test.js');
  writeFileSync(bundle, '(' + exercise + ')();');
  const {stdout, stderr, status} = spawnSync(tester, ['--bundlePath', bundle, '--interactive'],
    {encoding: 'utf8', input: '', timeout: 10000});
  assert.equal(status, 0, stderr.slice(-800));
  const row = stdout.split('\n').find(line => line.includes('STYLES '));
  assert.ok(row, stderr.slice(-800));
  assert.deepEqual(JSON.parse(JSON.parse(row).message.slice(7)), [1 / 2.625, 17]);
  console.log('Unistyles hairline and breakpoint, Gesture Handler flattening passed');
} finally {
  rmSync(dir, {recursive: true, force: true});
}
