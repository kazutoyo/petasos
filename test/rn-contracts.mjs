// Regression tests for PR 2: RN runtime contracts (#8 touch payload, #10 feature flags proxy,
// #11 ModalHostView fail-closed, PlatformConstants & AppState alignment).
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import vm from 'node:vm';

const driverSrc = readFileSync(resolve(import.meta.dirname, '../src/driver.js'), 'utf8');

function bootDriver({platform = 'ios', versions = {}, featureFlags = {commonTestFlag: () => true}, nativeAnimatedModule} = {}) {
  const animatedModule = arguments[0] && Object.hasOwn(arguments[0], 'nativeAnimatedModule') ? nativeAnimatedModule : {};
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
      NativeAnimatedModule: animatedModule,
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

// --- 5. #65: Android UIManager AccessibilityEventTypes & startup legacy interop ---
{
  const expectedEventTypes = {typeViewFocused: 8, typeWindowStateChanged: 32, typeViewClicked: 1};

  const androidEnv = bootDriver({platform: 'android'});
  assert.equal(typeof androidEnv.sandbox.RN$LegacyInterop_UIManager_getConstants, 'function');
  assert.equal(typeof androidEnv.sandbox.RN$LegacyInterop_UIManager_getConstantsForViewManager, 'function');
  assert.equal(typeof androidEnv.sandbox.RN$LegacyInterop_UIManager_getDefaultEventTypes, 'function');

  const before = androidEnv.sandbox.RN$LegacyInterop_UIManager_getConstants();
  assert.deepEqual({...before.AccessibilityEventTypes}, expectedEventTypes);
  assert.deepEqual([...before.ViewManagerNames], []);

  const someViewConfig = {validAttributes: {}};
  androidEnv.sandbox.__petasos.registerNativeView('SomeView', someViewConfig);
  const after = androidEnv.sandbox.RN$LegacyInterop_UIManager_getConstants();
  assert.deepEqual({...after.AccessibilityEventTypes}, expectedEventTypes);
  assert.deepEqual([...after.ViewManagerNames], ['SomeView']);
  assert.equal(after.SomeView, someViewConfig);
  assert.equal(androidEnv.sandbox.RN$LegacyInterop_UIManager_getConstantsForViewManager('SomeView'), someViewConfig);

  const iosEnv = bootDriver({platform: 'ios'});
  const iosConstants = iosEnv.sandbox.RN$LegacyInterop_UIManager_getConstants();
  assert.equal(iosConstants.AccessibilityEventTypes, undefined);
  assert.equal('AccessibilityEventTypes' in iosConstants, false);
}

// --- 6. #67: iOS NativeAnimatedTurboModule auto-batching for unbatched RN 0.77.1 calls ---
{
  const makeAnimatedMock = ({throwOnOp = null, throwOnStartBatch = false, throwOnFinishBatch = false} = {}) => {
    const calls = [];
    const mock = {
      startOperationBatch() {
        calls.push(['startOperationBatch']);
        if (throwOnStartBatch) throw new Error('startOperationBatch failed');
      },
      finishOperationBatch() {
        calls.push(['finishOperationBatch']);
        if (throwOnFinishBatch) throw new Error('finishOperationBatch failed');
      },
      createAnimatedNode(tag, config) {
        assert.equal(this, mock);
        calls.push(['createAnimatedNode', tag, config]);
        if (throwOnOp === 'createAnimatedNode') throw new Error('boom');
        return 'created';
      },
      startAnimatingNode(animId, nodeTag, config, cb) {
        assert.equal(this, mock);
        calls.push(['startAnimatingNode', animId, nodeTag, config, cb]);
      },
      queueAndExecuteBatchedOperations(ops) {
        assert.equal(this, mock);
        calls.push(['queueAndExecuteBatchedOperations', ops]);
      },
      addListener(eventName) {
        assert.equal(this, mock);
        calls.push(['addListener', eventName]);
      },
      removeListeners(count) {
        assert.equal(this, mock);
        calls.push(['removeListeners', count]);
      },
      startListeningToAnimatedNodeValue(tag) {
        assert.equal(this, mock);
        calls.push(['startListeningToAnimatedNodeValue', tag]);
      },
      stopListeningToAnimatedNodeValue(tag) {
        assert.equal(this, mock);
        calls.push(['stopListeningToAnimatedNodeValue', tag]);
      },
      getConstants() {
        assert.equal(this, mock);
        calls.push(['getConstants']);
        return {native: true};
      },
      getValue(tag, cb) {
        assert.equal(this, mock);
        calls.push(['getValue', tag, cb]);
      },
      someProp: 42,
    };
    return {mock, calls};
  };

  // Unbatched calls wrap each operation in startOperationBatch -> op -> finishOperationBatch
  {
    const {mock, calls} = makeAnimatedMock();
    const env = bootDriver({platform: 'ios', versions: {'react-native': '0.77.1'}, nativeAnimatedModule: mock});
    const mod = env.sandbox.__turboModuleProxy('NativeAnimatedTurboModule');

    const ret = mod.createAnimatedNode(1, {type: 'value'});
    assert.equal(ret, 'created');
    let cbResult = null;
    const cb = res => { cbResult = res; };
    mod.startAnimatingNode(10, 1, {type: 'timing'}, cb);

    assert.equal(calls.length, 6);
    assert.deepEqual(calls.slice(0, 4), [
      ['startOperationBatch'],
      ['createAnimatedNode', 1, {type: 'value'}],
      ['finishOperationBatch'],
      ['startOperationBatch'],
    ]);
    assert.deepEqual(calls[4].slice(0, 4), ['startAnimatingNode', 10, 1, {type: 'timing'}]);
    assert.equal(typeof calls[4][4], 'function');
    calls[4][4]({finished: true});
    assert.deepEqual(cbResult, {finished: true});
    assert.deepEqual(calls[5], ['finishOperationBatch']);
    assert.equal(mod.someProp, 42);
    // Function identity caching
    assert.equal(mod.createAnimatedNode, mod.createAnimatedNode);
    assert.equal(mod.startOperationBatch, mod.startOperationBatch);
    assert.equal(mod.finishOperationBatch, mod.finishOperationBatch);
    assert.equal(mod.addListener, mod.addListener);
    assert.equal(mod.startAnimatingNode, env.sandbox.nativeModuleProxy.NativeAnimatedTurboModule.startAnimatingNode);
  }

  // Explicit batching (including nested) does not emit extra/nested batch calls
  {
    const {mock, calls} = makeAnimatedMock();
    const env = bootDriver({platform: 'ios', versions: {'react-native': '0.88.2'}, nativeAnimatedModule: mock});
    const mod = env.sandbox.__turboModuleProxy('NativeAnimatedTurboModule');

    mod.startOperationBatch();
    mod.createAnimatedNode(1, {type: 'value'});
    mod.startOperationBatch();
    mod.startAnimatingNode(10, 1, {type: 'timing'}, null);
    mod.finishOperationBatch();
    mod.createAnimatedNode(2, {type: 'value'});
    mod.finishOperationBatch();
    // Extra unmatched finishOperationBatch clamps batchDepth at 0
    mod.finishOperationBatch();
    // Subsequent unbatched call still auto-batches
    mod.createAnimatedNode(3, {type: 'value'});

    assert.deepEqual(calls, [
      ['startOperationBatch'],
      ['createAnimatedNode', 1, {type: 'value'}],
      ['startOperationBatch'],
      ['startAnimatingNode', 10, 1, {type: 'timing'}, null],
      ['finishOperationBatch'],
      ['createAnimatedNode', 2, {type: 'value'}],
      ['finishOperationBatch'],
      ['finishOperationBatch'],
      ['startOperationBatch'],
      ['createAnimatedNode', 3, {type: 'value'}],
      ['finishOperationBatch'],
    ]);
  }

  // Excluded methods do not trigger startOperationBatch / finishOperationBatch
  {
    const {mock, calls} = makeAnimatedMock();
    const env = bootDriver({platform: 'ios', versions: {'react-native': '0.77.1'}, nativeAnimatedModule: mock});
    const mod = env.sandbox.__turboModuleProxy('NativeAnimatedTurboModule');
    const cb = () => {};

    mod.queueAndExecuteBatchedOperations([1, 2]);
    mod.addListener('onAnimatedValueUpdate');
    mod.removeListeners(1);
    mod.startListeningToAnimatedNodeValue(5);
    mod.stopListeningToAnimatedNodeValue(5);
    assert.deepEqual(mod.getConstants(), {native: true});
    mod.getValue(5, cb);

    assert.deepEqual(calls, [
      ['queueAndExecuteBatchedOperations', [1, 2]],
      ['addListener', 'onAnimatedValueUpdate'],
      ['removeListeners', 1],
      ['startListeningToAnimatedNodeValue', 5],
      ['stopListeningToAnimatedNodeValue', 5],
      ['getConstants'],
      ['getValue', 5, cb],
    ]);
    // Object.prototype methods also never trigger batching
    assert.equal(typeof mod.toString(), 'string');
    assert.equal(calls.length, 7);
  }

  // Exception safety: throwing unbatched op still calls finishOperationBatch and restores batchDepth
  {
    const {mock, calls} = makeAnimatedMock({throwOnOp: 'createAnimatedNode'});
    const env = bootDriver({platform: 'ios', versions: {'react-native': '0.77.1'}, nativeAnimatedModule: mock});
    const mod = env.sandbox.__turboModuleProxy('NativeAnimatedTurboModule');

    assert.throws(() => mod.createAnimatedNode(1, {type: 'value'}), /boom/);
    mod.startAnimatingNode(10, 1, {type: 'timing'}, null);

    assert.deepEqual(calls, [
      ['startOperationBatch'],
      ['createAnimatedNode', 1, {type: 'value'}],
      ['finishOperationBatch'],
      ['startOperationBatch'],
      ['startAnimatingNode', 10, 1, {type: 'timing'}, null],
      ['finishOperationBatch'],
    ]);
  }

  // Exception safety: throwing explicit startOperationBatch decrements batchDepth; throwing finishOperationBatch still decrements
  {
    const startFail = makeAnimatedMock({throwOnStartBatch: true});
    const env1 = bootDriver({platform: 'ios', nativeAnimatedModule: startFail.mock});
    const mod1 = env1.sandbox.__turboModuleProxy('NativeAnimatedTurboModule');
    assert.throws(() => mod1.startOperationBatch(), /startOperationBatch failed/);
    assert.throws(() => mod1.createAnimatedNode(1, {}), /startOperationBatch failed/);
    // No finishOperationBatch should have been called when startOperationBatch threw
    assert.deepEqual(startFail.calls, [
      ['startOperationBatch'],
      ['startOperationBatch'],
    ]);

    let failFinishOnce = true;
    const finishCalls = [];
    const finishMock = {
      startOperationBatch() { finishCalls.push('start'); },
      finishOperationBatch() {
        finishCalls.push('finish');
        if (failFinishOnce) { failFinishOnce = false; throw new Error('finish failed'); }
      },
      createAnimatedNode(tag) { finishCalls.push(['create', tag]); },
    };
    const env2 = bootDriver({platform: 'ios', nativeAnimatedModule: finishMock});
    const mod2 = env2.sandbox.__turboModuleProxy('NativeAnimatedTurboModule');
    mod2.startOperationBatch();
    assert.throws(() => mod2.finishOperationBatch(), /finish failed/);
    // batchDepth returned to 0 so next op auto-batches
    mod2.createAnimatedNode(9);
    assert.deepEqual(finishCalls, ['start', 'finish', 'start', ['create', 9], 'finish']);
  }

  // Defensive fallback: missing startOperationBatch / finishOperationBatch passes through unchanged
  for (const partial of [
    {createAnimatedNode: tag => tag * 2},
    {startOperationBatch() {}, createAnimatedNode: tag => tag * 2},
    {finishOperationBatch() {}, createAnimatedNode: tag => tag * 2},
    undefined,
    null,
  ]) {
    const env = bootDriver({platform: 'ios', nativeAnimatedModule: partial});
    if (partial) {
      const mod = env.sandbox.__turboModuleProxy('NativeAnimatedTurboModule');
      assert.equal(mod.createAnimatedNode(3), 6);
    } else {
      assert.equal(env.sandbox.__turboModuleProxy('NativeAnimatedTurboModule'), null);
    }
  }
}

console.log('ok  rn-contracts');
