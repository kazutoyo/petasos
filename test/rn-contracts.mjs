// Regression tests for PR 2: RN runtime contracts (#8 touch payload, #10 feature flags proxy,
// #11 ModalHostView fail-closed, PlatformConstants & AppState alignment).
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import vm from 'node:vm';

const driverSrc = readFileSync(resolve(import.meta.dirname, '../src/driver.js'), 'utf8');

function bootDriver({platform = 'ios', versions = {}, featureFlags = {commonTestFlag: () => true}} = {}) {
  const dispatched = [];
  const replies = [];
  const layout = new Map();
  let hitFiber = null;
  let surfaceId = 0;

  const fantom = {
    setTimerMockEnabled() {},
    advanceTimers() {},
    produceFramesForDuration() {},
    flushEventQueue() {},
    flushMessageQueue() {},
    takeMountingManagerLogs: () => [],
    takeScreenshot: () => ({saveToFile() {}}),
    startSurface: () => ({surfaceId: ++surfaceId}),
    stopSurface() {},
    setSurfaceConstraints() {},
    getRenderedOutput: () => ({}),
    getFabricUpdateProps: () => ({mounted: true, opacity: 1}),
    enqueueNativeEvent(node, type, payload, category) {
      dispatched.push({node, type, payload, category});
    },
    reportTestSuiteResultsJSON: raw => replies.push(JSON.parse(raw)),
  };

  const sandbox = {
    console,
    Math,
    Date,
    Object,
    Array,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Symbol,
    Proxy,
    Reflect,
    Error,
    Number,
    String,
    Boolean,
    JSON,
    Promise,
    RegExp,
    parseInt,
    parseFloat,
    isFinite,
    isNaN,
    __petasosConfig: {platform, versions},
    nativeModuleProxy: {
      NativeFantomCxx: fantom,
      NativePerformanceCxx: {now: () => 0, mark: () => 'ok'},
      NativeReactNativeFeatureFlagsCxx: featureFlags,
      NativeAnimatedModule: {},
      PlatformConstants: {getConstants: () => ({reactNativeVersion: {major: 1000, minor: 0, patch: 0, prerelease: null}})},
    },
    nativeFabricUIManager: {
      getBoundingClientRect: node => layout.get(node) ?? [0, 0, 402, 874],
      findNodeAtPoint(_node, _x, _y, cb) {
        if (hitFiber) cb(hitFiber);
      },
      dispatchCommand() {},
      setNativeProps() {},
    },
    nativeRuntimeScheduler: {
      unstable_scheduleCallback(_prio, fn) { fn(); },
    },
    RN$registerExceptionListener() {},
    RN$hasHandledFatalException: () => false,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(driverSrc, sandbox, {filename: 'src/driver.js'});

  const call = (name, arg) => {
    const before = replies.length;
    sandbox.$$petasos(name, arg);
    return replies[before];
  };

  // Helper to commit a minimal Fabric fiber tree into the driver
  const commitTree = (rootFiber, rects = new Map()) => {
    for (const [k, v] of rects) layout.set(k, v);
    sandbox.__REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot(1, {
      containerInfo: null,
      current: {tag: 3, child: rootFiber},
    });
  };

  const makeHostFiber = (type, tag, props = {}, child = null, sibling = null, parent = null) => {
    const node = {tag, type};
    const f = {
      tag: 5,
      type,
      stateNode: {node, canonical: {nativeTag: tag, currentProps: props}},
      child,
      sibling,
      return: parent,
    };
    if (child) child.return = f;
    return f;
  };

  return {sandbox, call, dispatched, commitTree, makeHostFiber, setHitFiber: f => { hitFiber = f; }};
}

// #61: React Refresh associates helpers with the ID returned by inject.
for (const platform of ['ios', 'android']) {
  const hook = bootDriver({platform}).sandbox.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  const first = {}, second = {};
  const a = hook.inject(first), b = hook.inject(second);
  assert.ok(b > a);
  assert.equal(hook.renderers.get(a), first);
  assert.equal(hook.renderers.get(b), second);
  hook.renderers.delete(a);
  const c = hook.inject({});
  assert.ok(c > b);
  assert.equal(hook.renderers.get(b), second);
}

// --- 1. #8: Top-level touch properties on touchStart, touchMove, touchEnd, touchCancel ---
{
  const env = bootDriver({platform: 'ios', versions: {'react-native': '0.88.1'}});
  const btn = env.makeHostFiber('View', 10, {accessible: true, testID: 'btn'});
  const root = env.makeHostFiber('View', 1, {}, btn);
  const rects = new Map([
    [root.stateNode.node, [0, 0, 402, 874]],
    [btn.stateNode.node, [20, 40, 100, 50]],
  ]);
  env.commitTree(root, rects);
  env.setHitFiber(btn);

  const tapReply = env.call('tapAt', {x: 55, y: 65});
  assert.equal(tapReply.ok, true, tapReply.error);

  const start = env.dispatched.find(e => e.type === 'touchStart');
  const end = env.dispatched.find(e => e.type === 'touchEnd');
  assert.ok(start, 'expected touchStart event');
  assert.ok(end, 'expected touchEnd event');

  for (const ev of [start, end]) {
    const p = ev.payload;
    assert.equal(p.pageX, 55);
    assert.equal(p.pageY, 65);
    assert.equal(p.screenX, 55);
    assert.equal(p.screenY, 65);
    assert.equal(p.locationX, 35);
    assert.equal(p.locationY, 25);
    assert.equal(p.identifier, 0);
    assert.equal(p.target, 10);
    assert.equal(p.force, 0);
    assert.equal(typeof p.timestamp, 'number');
    assert.equal(p.changedTouches.length, 1);
    assert.equal(p.changedTouches[0].pageX, 55);
  }
  assert.equal(start.payload.touches.length, 1);
  assert.equal(start.payload.targetTouches.length, 1);
  assert.equal(end.payload.touches.length, 0);
  assert.equal(end.payload.targetTouches.length, 0);

  // Swipe emits touchMove with updated top-level coordinates too
  env.dispatched.length = 0;
  const swipeReply = env.call('swipe', {from: {x: 55, y: 65}, to: {x: 95, y: 65}, ms: 80, settle: false});
  assert.equal(swipeReply.ok, true, swipeReply.error);
  const move = env.dispatched.find(e => e.type === 'touchMove');
  assert.ok(move, 'expected touchMove event');
  assert.equal(move.payload.pageX, move.payload.changedTouches[0].pageX);
  assert.equal(move.payload.locationX, move.payload.changedTouches[0].locationX);
  assert.equal(move.payload.touches.length, 1);
}

// --- 2. #10: NativeReactNativeFeatureFlagsCxx transparent proxy ---
{
  // Host missing cxxNativeAnimatedEnabled (RN 0.89+ host running RN 0.88 bundle)
  const env = bootDriver({platform: 'ios', versions: {'react-native': '0.88.1'}, featureFlags: {commonTestFlag: () => true}});
  const ff = env.sandbox.__turboModuleProxy('NativeReactNativeFeatureFlagsCxx');
  assert.equal(typeof ff.cxxNativeAnimatedEnabled, 'function');
  assert.equal(ff.cxxNativeAnimatedEnabled(), true);
  assert.equal('cxxNativeAnimatedEnabled' in ff, true);
  assert.equal(ff.commonTestFlag(), true);
  // Unknown optional flags MUST remain undefined (never throw or record unsupported)
  assert.equal(ff.someFutureOptionalFlag, undefined);
  assert.equal('someFutureOptionalFlag' in ff, false);
  const rep = env.call('report');
  assert.deepEqual([...rep.value.unsupported], []);

  // Host already providing cxxNativeAnimatedEnabled keeps host's implementation
  const envHostFlag = bootDriver({platform: 'ios', featureFlags: {cxxNativeAnimatedEnabled: () => false}});
  const ff2 = envHostFlag.sandbox.__turboModuleProxy('NativeReactNativeFeatureFlagsCxx');
  assert.equal(ff2.cxxNativeAnimatedEnabled(), false);
}

// --- 3. #11: ModalHostView is handled by driver behaviors (not silently in petasos.plain) ---
{
  for (const [platform, viewName] of [['ios', 'RCTModalHostView'], ['android', 'ModalHostView']]) {
    const env = bootDriver({platform});
    assert.equal(env.sandbox.__petasos.plain.has('ModalHostView'), false);
    assert.equal(typeof env.sandbox.__petasos.views[viewName], 'function');
    const content = env.makeHostFiber(platform === 'ios' ? 'RCTView' : 'View', 21, {});
    const modal = env.makeHostFiber(viewName, 20, {visible: true}, content);
    const root = env.makeHostFiber('View', 1, {}, modal);
    env.commitTree(root);
    env.call('advance', {ms: 16});
    const rep = env.call('report');
    assert.equal(
      rep.value.unsupported.includes('native view ' + viewName),
      false,
      `expected ${viewName} to be supported, got ${JSON.stringify(rep.value.unsupported)}`,
    );
    assert.ok(env.dispatched.some(e => e.type === 'show'), `expected show event for ${viewName}`);
  }
}

// --- 4. PlatformConstants & AppState alignment (iOS & Android) ---
{
  const iosEnv = bootDriver({platform: 'ios', versions: {'react-native': '0.88.1'}});
  const iosPC = iosEnv.sandbox.__turboModuleProxy('PlatformConstants').getConstants();
  assert.deepEqual({...iosPC.reactNativeVersion}, {major: 0, minor: 88, patch: 1, prerelease: null});
  assert.equal(iosPC.osVersion, '27.2');
  assert.equal(iosPC.systemName, 'iOS');

  const iosAppState = iosEnv.sandbox.__turboModuleProxy('AppState');
  assert.deepEqual({...iosAppState.getConstants()}, {initialAppState: 'active'});
  let currentState = null;
  iosAppState.getCurrentAppState(res => { currentState = {...res}; }, () => {});
  assert.deepEqual(currentState, {app_state: 'active'});

  const androidEnv = bootDriver({platform: 'android', versions: {'react-native': '0.89.1-rc.2'}});
  const androidPC = androidEnv.sandbox.__turboModuleProxy('PlatformConstants').getConstants();
  assert.deepEqual({...androidPC.reactNativeVersion}, {major: 0, minor: 89, patch: 1, prerelease: 'rc.2'});
  assert.equal(androidPC.Version, 35);
  assert.equal(androidPC.Release, '15');
  assert.equal(androidPC.Model, 'Pixel 9');
  assert.equal(androidPC.Brand, 'google');
  assert.equal(androidPC.Manufacturer, 'Google');

  const androidAppState = androidEnv.sandbox.__turboModuleProxy('AppState');
  assert.deepEqual({...androidAppState.getConstants()}, {initialAppState: 'active'});
}

console.log('ok  rn-contracts');
