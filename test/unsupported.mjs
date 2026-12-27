// A test must not pass after the app used native code that petasos does not have, also when the app caught the error.
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const tester = join(process.env.PETASOS_RN ?? '.rn', 'private/react-native-fantom/build/tester-opt/fantom_tester');
const dir = mkdtempSync(join(tmpdir(), 'unsupported-'));
// The lookups of React Native and Expo, with their names.
const lookups = `
  function get(name) { return __turboModuleProxy(name) ?? nativeModuleProxy[name] ?? null; }
  function getEnforcing(name) { const m = get(name); if (!m) throw new Error(name + ' could not be found'); return m; }
  function requireOptionalNativeModule(name) { return expo.modules[name] ?? get(name); }
  function requireNativeModule(name) { const m = requireOptionalNativeModule(name); if (!m) throw new Error('no ' + name); return m; }
  function requireNativeViewManager(name) { return caught(() => requireNativeModule(name)); }
  const caught = f => { try { f(); } catch {} };
  // What React reports when an app shows a view.
  function show(type) { const view = {tag: 5, type, stateNode: {canonical: {nativeTag: 1, currentProps: {}}}}; __REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot(1, {containerInfo: null, current: {child: view}}); }`;
const cases = {
  'nothing special': ["get('DeviceInfo').getConstants(); requireNativeModule('ExpoClipboard').setStringAsync('x')", null],
  'an optional module': ["get('Absent'); requireOptionalNativeModule('Absent')", null],
  'a module that only React Native has': ["requireNativeModule('DeviceInfo')", null],
  'the module of a view': ["requireNativeViewManager('Absent')", null],
  'a module that is not on a phone either': ["caught(() => requireNativeModule('ExpoGo')); caught(() => getEnforcing('IosOnly'))", null],
  'a caught lookup, React Native': ["caught(() => getEnforcing('Absent'))", 'native module Absent'],
  'a caught lookup, Expo': ["caught(() => requireNativeModule('Absent'))", 'native module Absent'],
  'a caught call, Expo': ["caught(() => requireNativeModule('ExpoClipboard').getUrlAsync())", 'ExpoClipboard.getUrlAsync'],
  'a rejected promise': ["(async () => requireNativeModule('ExpoClipboard').getUrlAsync())().catch(() => {})", 'ExpoClipboard.getUrlAsync'],
  'a caught call, React Native': ["caught(() => getEnforcing('RNSVGSvgViewModule').toDataURL())", 'RNSVGSvgViewModule.toDataURL'],
  'an SDK that only sends': ["getEnforcing('Sender').send(); getEnforcing('Sender').getConstants()", null],
  'another function of that SDK': ["getEnforcing('Sender').send(); caught(() => getEnforcing('Sender').crash())", 'Sender.crash'],
  'a function that a mock does not have': ["caught(() => getEnforcing('Appearance').setAccent())", 'Appearance.setAccent'],
  'a function that the library does not have either': ["if (getEnforcing('Mine').later) throw new Error('later'); getEnforcing('Mine').now()", null],
  'views that petasos draws': ["show('RCTView'); show('RCTSinglelineTextInputView'); show('RNSVGPath'); show('RNSScreenStack'); show('ViewManagerAdapter_SymbolModule')", null],
  'a view without a mock': ["show('MapView')", 'native view MapView'],
  'a view that the app can do without': ["show('AdView')", null],
  'a view behavior that throws unsupported directly': ["__petasos.views.ThrowingView = () => __petasos.unsupported('ThrowingView.render'); show('ThrowingView')", 'ThrowingView.render'],
};
writeFileSync(join(dir, 'mocks.js'), "__petasos.ignore('Sender', ['send']); __petasos.absent.add('IosOnly'); __petasos.empty.add('AdView'); __petasos.modules.Mine = {now() {}, later: undefined};");
try {
  await Promise.all(Object.entries(cases).map(async ([name, [code, lacks]], i) => {
    const js = join(dir, `${i}.js`), hbc = join(dir, `${i}.hbc`);
    writeFileSync(js, `${lookups}\n${code};`);
    execFileSync('node', ['src/pack.mjs', 'android', js, hbc, join(dir, 'mocks.js')]);
    const input = ['$$petasos("advance", {"ms": 16})', '$$petasos("dismissKeyboard")', '$$petasos("report")'].map(c => c.length + '\n' + c).join('');
    const {stdout, stderr} = spawnSync(tester, ['--bundlePath', hbc, '--interactive', '--minLogLevel', 'error'], {encoding: 'utf8', input});
    const [first, second, report] = stdout.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l)).filter(m => m.type === 'lc');
    assert.ok(report?.ok, `${name}: ${report?.error ?? stderr.slice(-800)}`);
    assert.deepEqual(report.value.unsupported, lacks ? [lacks] : [], name);
    for (const reply of [first, second]) { // every command after it, not only the next one
      assert.equal(reply.code, lacks ? 'UNSUPPORTED_NATIVE' : undefined, `${name}: ${reply.error}`);
      assert.deepEqual(reply.unsupported ?? [], lacks ? [lacks] : [], `${name}: reply.unsupported`);
      if (lacks) assert.ok(reply.error.endsWith(`Not in petasos: ${lacks}`), reply.error);
    }
  }));
  // A tab under another view, such as a splash screen, is not pressed. Here nothing of the app is at that point.
  const js = join(dir, 'tab.js'), hbc = join(dir, 'tab.hbc');
  writeFileSync(js, "__petasos.headerItems.set('-1', {screen: {}, press() { throw new Error('pressed'); }, node: {rect: {x: 0, y: 0, width: 10, height: 10}}});");
  execFileSync('node', ['src/pack.mjs', 'android', js, hbc]);
  const taps = ['-1', '-1-title'].map(id => `$$petasos("perform", {"id": "${id}", "kind": "tap"})`).map(c => c.length + '\n' + c).join('');
  const replies = spawnSync(tester, ['--bundlePath', hbc, '--interactive', '--minLogLevel', 'error'], {encoding: 'utf8', input: taps}).stdout.split('\n').filter(l => l.includes('"type":"lc"')).map(l => JSON.parse(l));
  assert.deepEqual(replies.map(r => r.code), ['NOT_ACTIONABLE', 'NOT_ACTIONABLE']);
  console.log(`PASS ${Object.keys(cases).length} cases`);
} finally { rmSync(dir, {recursive: true, force: true}); }
