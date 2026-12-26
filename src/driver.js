import '@react-native/fantom/src/setUpDefaultReactNativeEnvironment';
import * as Fantom from '@react-native/fantom';
import {setConstants} from '@react-native/fantom/src/Constants';
import NativeFantom from '../../../packages/react-native/src/private/testing/fantom/specs/NativeFantom';
import * as React from 'react';
import {View} from 'react-native';
import App from './app/App';

setConstants({isOSS: true, isRunningFromCI: false, runBenchmarks: false, fantomConfigSummary: '',
  jsTraceOutputPath: null, jsHeapSnapshotOutputPathTemplate: '', jsHeapSnapshotOutputPathTemplateToken: '', hostPlatform: 'darwin'});

let root, host, timers, virtualMs = 0, focused = null;
let W = 390, H = 844;
const say = o => NativeFantom.reportTestSuiteResultsJSON(JSON.stringify({type: 'lc', ...o}));
const fiber = el => el.__internalInstanceHandle;
const propsOf = el => fiber(el)?.stateNode?.canonical?.currentProps ?? {};
const pub = f => f && require('react-native/unstable-internals-do-not-use').Renderer.getPublicInstanceFromInternalInstanceHandle(f);

function* walk(n) { if (n.nodeType === 1) yield n; for (const c of n.childNodes ?? []) yield* walk(c); }
function matches(el, sel) {
  if (sel.id != null) return propsOf(el).testID === sel.id;
  return /Paragraph|Text$/.test(el.tagName) && el.textContent === sel.text;
}
const inView = r => r.width > 0 && r.height > 0 && r.x + r.width / 2 >= 0 && r.x + r.width / 2 < W && r.y + r.height / 2 >= 0 && r.y + r.height / 2 < H;
const query = sel => { for (const el of walk(host)) if (matches(el, sel)) return el; return null; };
const visible = sel => { const el = query(sel); return el && inView(el.getBoundingClientRect()) ? el : null; };

function advance(ms) {
  // One frame at a time so timers and native animations interleave as on a device.
  for (let t = 0; t < ms; t += 16) { virtualMs += 16; timers.advanceTimersByTime(16); Fantom.unstable_produceFramesForDuration(16); }
  Fantom.runWorkLoop();
}
function waitFor(f, what, timeout = 5000) {
  for (let t = 0, dirty = true; ; t += 16, dirty = root.takeMountingManagerLogs().length > 0) { const v = dirty && f(); if (v) return v; if (t >= timeout) throw new Error(`timeout ${timeout}ms (virtual): ${what}`); advance(16); }
}
function hit(x, y) {
  let r = null;
  global.nativeFabricUIManager.findNodeAtPoint(fiber(host).stateNode.node, x, y, f => { r = f; });
  return pub(r);
}
const within = (n, el) => { for (; n; n = n.parentNode) if (n === el) return true; return false; };

// App code must see the same clock as its timers. Fantom only virtualizes timers and animations.
const RealDate = Date, epoch = Date.now(), perf0 = performance.now();
global.Date = class Date extends RealDate { constructor(...a) { if (a.length) super(...a); else super(epoch + virtualMs); } static now() { return epoch + virtualMs; } };
performance.now = () => perf0 + virtualMs;

const cmd = {
  launch(size) {
    let dpr = 3; if (size) [W, H, dpr] = size;
    timers = Fantom.installTimerMock();
    root = Fantom.createRoot({viewportWidth: W, viewportHeight: H, devicePixelRatio: dpr});
    Fantom.runTask(() => root.render(<View ref={r => { host = r; }} collapsable={false} style={{flex: 1}}><App /></View>));
  },
  tapOn(sel) {
    const el = waitFor(() => visible(sel), 'tapOn ' + JSON.stringify(sel));
    const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
    const target = hit(x, y);
    if (!target) throw new Error('hit nothing');
    const covered = !within(target, el) && !within(el, target);
    const t = {identifier: 0, pageX: x, pageY: y, locationX: 0, locationY: 0, timestamp: virtualMs, target: target.__nativeTag};
    Fantom.dispatchNativeEvent(target, 'onTouchStart', {touches: [t], changedTouches: [t]}, {category: Fantom.NativeEventCategory.Discrete});
    advance(48);
    Fantom.dispatchNativeEvent(target, 'onTouchEnd', {touches: [], changedTouches: [{...t, timestamp: virtualMs}]}, {category: Fantom.NativeEventCategory.Discrete});
    advance(160);
    focused = /TextInput/.test(target.tagName) ? target : focused;
    return {covered, hit: propsOf(target).testID ?? target.tagName};
  },
  inputText(text) {
    if (!focused) throw new Error('no focused input');
    let v = propsOf(focused).value ?? propsOf(focused).text ?? '';
    for (const ch of text) { v += ch; Fantom.dispatchNativeEvent(focused, 'change', {text: v, eventCount: 1, target: focused.__nativeTag}); }
  },
  scrollUntilVisible({list, id}) {
    let y = 0;
    for (let i = 0; i < 400; i++) {
      if (visible({id})) return {scrolledTo: y};
      const l = query({id: list}); y = Math.min(y + 500, Math.max(0, l.scrollHeight - l.clientHeight)); Fantom.scrollTo(l, {x: 0, y, zoomScale: 1}); advance(96);
    }
    throw new Error('not found by scrolling: ' + id);
  },
  assertVisible(sel) { waitFor(() => visible(sel), 'assertVisible ' + JSON.stringify(sel)); },
  assertNotVisible(sel) { waitFor(() => !visible(sel), 'assertNotVisible ' + JSON.stringify(sel)); },
  wait(ms) { advance(ms); },
  frames() { const o = {}; for (const el of walk(host)) { const id = propsOf(el).testID; if (id) { const r = el.getBoundingClientRect(); o[id] = [r.x, r.y, r.width, r.height]; } } return o; },
  screenshot(path) { root.takeScreenshot().saveToFile(path); },
  clock() { const a = Date.now(), p = performance.now(); advance(1600); return {dateNowMoved: Date.now() - a, perfNowMoved: performance.now() - p}; },
};
global.$$petasos = (name, arg) => {
  try { say({ok: true, name, value: cmd[name](arg) ?? null, virtualMs}); }
  catch (e) { say({ok: false, name, error: String(e?.message ?? e), stack: String(e?.stack).slice(0, 900), virtualMs}); }
};
