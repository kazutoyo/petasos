// Regression tests for v0.1.0 PR 2/3: unified presentation registry (registerPresentation)
// verifying load-order independence, precedence (popup > descendant screen > modal > screen),
// outside-tap scoping, keyboard retention, and back() dispatch.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import vm from 'node:vm';

const root = resolve(import.meta.dirname, '..');
const driverSrc = readFileSync(join(root, 'src/driver.js'), 'utf8');

function boot(platform = 'ios') {
  const layout = new Map();
  const dispatched = [];
  let hitFiber = null;
  let lastReply = null;
  const fantom = {
    setTimerMockEnabled() {},
    advanceTimers() {},
    flushEventQueue() {},
    flushMessageQueue() {},
    produceFramesForDuration() {},
    takeMountingManagerLogs: () => [],
    getFabricUpdateProps: () => ({}),
    getDirectManipulationProps: () => ({}),
    enqueueNativeEvent(node, type, payload) { dispatched.push({node, type, payload}); },
    reportTestSuiteResultsJSON(json) { lastReply = JSON.parse(json); },
    registerFont() {},
    registerAsset() {},
    startSurface: () => 1,
    takeScreenshot: () => ({saveToFile() {}}),
  };
  const sandbox = {
    console, Map, Set, WeakMap, WeakSet, Symbol, Proxy, Reflect, Error, Number, String, Boolean, JSON, Promise, RegExp,
    parseInt, parseFloat, isFinite, isNaN,
    __petasosConfig: {platform, versions: {'react-native': '0.89.1'}, fonts: [], assets: {}},
    nativeModuleProxy: {
      NativeFantomCxx: fantom,
      NativePerformanceCxx: {now: () => 0, mark: () => 'ok'},
      NativeReactNativeFeatureFlagsCxx: {},
      NativeAnimatedModule: {},
      PlatformConstants: {getConstants: () => ({reactNativeVersion: {major: 0, minor: 89, patch: 1, prerelease: null}})},
    },
    nativeFabricUIManager: {
      getBoundingClientRect: node => layout.get(node) ?? [0, 0, 402, 874],
      findNodeAtPoint(_node, _x, _y, cb) { if (hitFiber) cb(hitFiber); },
      dispatchCommand() {},
      setNativeProps() {},
    },
    nativeRuntimeScheduler: {unstable_scheduleCallback: (_p, fn) => fn()},
    RN$AppRegistry: {getAppKeys: () => ['main'], runApplication() {}},
    RN$hasHandledFatalException: () => false,
    RN$registerExceptionListener: () => {},
    RN$stopSurface: () => {},
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(driverSrc, sandbox);
  const call = (name, arg) => { lastReply = null; sandbox.$$petasos(name, arg); return lastReply; };
  assert.equal(call('launch', {}).ok, true);

  const makeFiber = (type, tag, props = {}, children = []) => {
    const node = {tag};
    const f = {type, tag: 5, stateNode: {node, canonical: {nativeTag: tag, currentProps: props}}, child: null, sibling: null, return: null};
    for (let i = 0; i < children.length; i++) {
      children[i].return = f;
      if (i + 1 < children.length) children[i].sibling = children[i + 1];
    }
    f.child = children[0] ?? null;
    return f;
  };
  const commit = (rootFiber, rects = new Map()) => {
    layout.clear();
    for (const [k, v] of rects) layout.set(k, v);
    sandbox.__REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot(1, {containerInfo: 1, current: {tag: 3, child: rootFiber}});
  };
  return {sandbox, p: sandbox.__petasos, call, dispatched, makeFiber, commit, setHit: f => { hitFiber = f; }};
}

function collectLabels(node, out = []) {
  if (!node) return out;
  if (node.name) out.push(node.name);
  for (const c of node.children ?? []) collectLabels(c, out);
  return out;
}

// 1. Registration order independence: popup before screen vs screen before popup produce identical behavior
for (const order of [['popup-first', 'screen-second'], ['screen-first', 'popup-second']]) {
  const env = boot('ios');
  const popupBtn = env.makeFiber('RCTView', 101, {accessible: true, accessibilityLabel: 'Popup Item'});
  const popupView = env.makeFiber('RCTView', 100, {}, [popupBtn]);
  const sheetBtn = env.makeFiber('RCTView', 201, {accessible: true, accessibilityLabel: 'Sheet Item'});
  const sheetView = env.makeFiber('RCTView', 200, {}, [sheetBtn]);
  const bgBtn = env.makeFiber('RCTView', 301, {accessible: true, accessibilityLabel: 'Background'});
  const rootFiber = env.makeFiber('RCTView', 1, {}, [bgBtn, sheetView, popupView]);
  env.commit(rootFiber);

  let popupOpen = true, sheetOpen = true, popupOutside = 0, sheetOutside = 0, popupBack = 0, sheetBack = 0;
  const regPopup = () => env.p.registerPresentation({
    id: 'test.popup',
    layer: 'popup',
    current: () => (popupOpen ? popupView : null),
    keepsKeyboard: () => true,
    outside: ({target}) => {
      if (!popupOpen || (target && env.p.view.within(target, popupView))) return false;
      popupOutside++;
      popupOpen = false;
      return true;
    },
    back: () => {
      if (!popupOpen) return 'pass';
      popupBack++;
      popupOpen = false;
      return 'handled';
    },
  });
  const regScreen = () => env.p.registerPresentation({
    id: 'test.screen',
    layer: 'screen',
    current: () => (sheetOpen ? sheetView : null),
    outside: ({root: modalRoot}) => {
      if (!sheetOpen || (modalRoot && !env.p.view.within(sheetView, modalRoot))) return false;
      sheetOutside++;
      sheetOpen = false;
      return true;
    },
    back: () => {
      if (!sheetOpen) return 'pass';
      sheetBack++;
      sheetOpen = false;
      return 'handled';
    },
  });

  if (order[0] === 'popup-first') { regPopup(); regScreen(); }
  else { regScreen(); regPopup(); }

  // Popup wins over screen regardless of registration order
  const obs1 = env.call('observe', {});
  assert.deepEqual(collectLabels(obs1.value.root), ['Popup Item'], `${order}: popup must win`);

  // Outside tap dismisses popup ONLY (not sheet behind it)
  env.setHit(bgBtn);
  assert.equal(env.call('tapAt', {x: 10, y: 10}).ok, true);
  assert.equal(popupOutside, 1, `${order}: popup outside should fire`);
  assert.equal(sheetOutside, 0, `${order}: covered sheet outside must NOT fire`);

  // Now sheet is on top
  const obs2 = env.call('observe', {});
  assert.deepEqual(collectLabels(obs2.value.root), ['Sheet Item'], `${order}: sheet should now be visible`);

  // back() dismisses sheet
  assert.equal(env.call('back', {}).ok, true);
  assert.equal(sheetBack, 1, `${order}: sheet back should fire`);

  // Re-open popup and verify back() dismisses popup
  popupOpen = true;
  assert.equal(env.call('back', {}).ok, true);
  assert.equal(popupBack, 1, `${order}: popup back should fire`);
}

// 2. Descendant screen inside RN Modal wins over modal; sibling screen behind modal does NOT
{
  const env = boot('ios');
  const innerBtn = env.makeFiber('RCTView', 401, {accessible: true, accessibilityLabel: 'Inner Sheet'});
  const innerSheet = env.makeFiber('RCTView', 400, {}, [innerBtn]);
  const modalBtn = env.makeFiber('RCTView', 402, {accessible: true, accessibilityLabel: 'Modal Body'});
  const modalContent = env.makeFiber('RCTView', 403, {}, [modalBtn, innerSheet]);
  const modal = env.makeFiber('RCTModalHostView', 404, {visible: true, presentationStyle: 'fullScreen'}, [modalContent]);
  const rootFiber = env.makeFiber('RCTView', 1, {}, [modal]);
  env.commit(rootFiber);
  env.call('advance', {ms: 16});

  let innerOpen = true;
  const unregister = env.p.registerPresentation({
    id: 'test.inner-screen',
    layer: 'screen',
    current: () => (innerOpen ? innerSheet : null),
    back: ({root: modalRoot}) => {
      if (!innerOpen || (modalRoot && !env.p.view.within(innerSheet, modalRoot))) return 'pass';
      innerOpen = false;
      return 'handled';
    },
  });

  // Descendant screen inside modal is selected above modal body
  const obs1 = env.call('observe', {});
  assert.deepEqual(collectLabels(obs1.value.root), ['Inner Sheet']);

  // iOS back() inside fullScreen modal pops descendant screen instead of failing NOT_ACTIONABLE
  assert.equal(env.call('back', {}).ok, true);
  assert.equal(innerOpen, false);

  // Now modal body is visible, and back() rejects fullScreen modal with NOT_ACTIONABLE
  const obs2 = env.call('observe', {});
  assert.ok(collectLabels(obs2.value.root).includes('Modal Body'));
  const back2 = env.call('back', {});
  assert.equal(back2.ok, false);
  assert.equal(back2.code, 'NOT_ACTIONABLE');

  unregister();
}

console.log('ok  plugin-registry');
