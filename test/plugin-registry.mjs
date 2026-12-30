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

// 3. Legacy petasos.popup + petasos.outside backward compatibility
{
  const env = boot('ios');
  const legacyPopup = env.makeFiber('RCTView', 500, {accessible: true, accessibilityLabel: 'Legacy Popup'});
  const bg = env.makeFiber('RCTView', 501, {accessible: true, accessibilityLabel: 'BG'});
  env.commit(env.makeFiber('RCTView', 1, {}, [bg, legacyPopup]));

  let legacyOutside = 0, screenOutside = 0;
  env.p.popup = () => legacyPopup;
  env.p.outside = () => { legacyOutside++; return true; };
  env.p.registerPresentation({
    id: 'test.covered-screen',
    layer: 'screen',
    current: () => null,
    outside: () => { screenOutside++; return true; },
  });

  env.setHit(bg);
  assert.equal(env.call('tapAt', {x: 5, y: 5}).ok, true);
  assert.equal(legacyOutside, 1, 'legacy popup outside handler must still be invoked');
  assert.equal(screenOutside, 0, 'covered registered screen must not intercept legacy popup outside tap');
}

// 4. Simultaneous same-layer screens: observation and back() agree on newest, and later bg screen does not displace modal descendant
{
  const env = boot('ios');
  const s1Btn = env.makeFiber('RCTView', 601, {accessible: true, accessibilityLabel: 'Screen 1'});
  const s1 = env.makeFiber('RCTView', 600, {}, [s1Btn]);
  const s2Btn = env.makeFiber('RCTView', 611, {accessible: true, accessibilityLabel: 'Screen 2'});
  const s2 = env.makeFiber('RCTView', 610, {}, [s2Btn]);
  const modalInnerBtn = env.makeFiber('RCTView', 621, {accessible: true, accessibilityLabel: 'Modal Inner'});
  const modalInner = env.makeFiber('RCTView', 620, {}, [modalInnerBtn]);
  const modalContent = env.makeFiber('RCTView', 622, {}, [modalInner]);
  const modal = env.makeFiber('RCTModalHostView', 623, {visible: false, presentationStyle: 'fullScreen'}, [modalContent]);
  env.commit(env.makeFiber('RCTView', 1, {}, [s1, s2, modal]));

  let s1Open = true, s2Open = true, innerOpen = true;
  const backOrder = [];
  env.p.registerPresentation({
    id: 'screen.inner', layer: 'screen', current: () => (innerOpen ? modalInner : null),
    back: ({root}) => {
      if (!innerOpen || (root && !env.p.view.within(modalInner, root))) return 'pass';
      backOrder.push('inner'); innerOpen = false; return 'handled';
    },
  });
  env.p.registerPresentation({
    id: 'screen.1', layer: 'screen', current: () => (s1Open ? s1 : null),
    back: ({root}) => {
      if (!s1Open || (root && !env.p.view.within(s1, root))) return 'pass';
      backOrder.push('s1'); s1Open = false; return 'handled';
    },
  });
  env.p.registerPresentation({
    id: 'screen.2', layer: 'screen', current: () => (s2Open ? s2 : null),
    back: ({root}) => {
      if (!s2Open || (root && !env.p.view.within(s2, root))) return 'pass';
      backOrder.push('s2'); s2Open = false; return 'handled';
    },
  });

  // With modal closed, newest active screen (s2) wins both observation and back()
  assert.deepEqual(collectLabels(env.call('observe', {}).value.root), ['Screen 2']);
  assert.equal(env.call('back', {}).ok, true);
  assert.deepEqual(backOrder, ['s2']);

  // With modal open, modal descendant (inner) wins even though screen.1 was registered later
  modal.stateNode.canonical.currentProps = {visible: true, presentationStyle: 'fullScreen'};
  env.commit(env.makeFiber('RCTView', 1, {}, [s1, s2, modal]));
  env.call('advance', {ms: 16});
  assert.deepEqual(collectLabels(env.call('observe', {}).value.root), ['Modal Inner']);
  assert.equal(env.call('back', {}).ok, true);
  assert.deepEqual(backOrder, ['s2', 'inner']);
}

// 5. Menu (keepsKeyboard) inside a modal must NOT permit typing into a covered background TextInput
for (const platform of ['ios', 'android']) {
  const env = boot(platform);
  const bgInput = env.makeFiber(platform === 'ios' ? 'RCTSinglelineTextInputView' : 'AndroidTextInput', 700, {accessible: true, text: ''});
  const menuBtn = env.makeFiber('RCTView', 701, {accessible: true, accessibilityLabel: 'Menu Item'});
  const menuView = env.makeFiber('RCTView', 702, {}, [menuBtn]);
  const modalContent = env.makeFiber('RCTView', 703, {}, [menuView]);
  const modal = env.makeFiber(platform === 'ios' ? 'RCTModalHostView' : 'ModalHostView', 704, {visible: false}, [modalContent]);
  const rootFiber = env.makeFiber('RCTView', 1, {}, [bgInput, modal]);
  env.commit(rootFiber);

  // Focus background input
  assert.equal(env.call('perform', {id: '700', kind: 'focus'}).ok, true);
  let menuOpen = true;
  env.p.registerPresentation({
    id: 'test.menu', layer: 'popup', current: () => (menuOpen ? menuView : null), keepsKeyboard: () => true,
  });
  // Menu directly over uncovered app allows typing into focused input
  assert.equal(env.call('type', {text: 'a'}).ok, true);
  assert.ok(env.dispatched.some(e => e.type === 'change' && e.payload.text === 'a'));

  // Now open modal over the background input while menu stays open -> typing MUST fail closed
  modal.stateNode.canonical.currentProps = {visible: true};
  env.commit(rootFiber);
  env.call('advance', {ms: 16});
  const blocked = env.call('type', {text: 'b'});
  assert.equal(blocked.ok, false, `${platform}: menu inside modal must not allow typing into covered bg input`);
  assert.equal(blocked.code, 'NOT_ACTIONABLE');
}

// 6. Stale unregister handle must NOT remove a replacement registration with the same id
{
  const env = boot('ios');
  const v1 = env.makeFiber('RCTView', 801, {}, [env.makeFiber('RCTView', 811, {accessible: true, accessibilityLabel: 'V1'})]);
  const v2 = env.makeFiber('RCTView', 802, {}, [env.makeFiber('RCTView', 812, {accessible: true, accessibilityLabel: 'V2'})]);
  env.commit(env.makeFiber('RCTView', 1, {}, [v1, v2]));

  const unreg1 = env.p.registerPresentation({id: 'dup', layer: 'popup', current: () => v1});
  const unreg2 = env.p.registerPresentation({id: 'dup', layer: 'popup', current: () => v2});
  unreg1(); // stale cleanup must NOT remove v2
  assert.deepEqual(collectLabels(env.call('observe', {}).value.root), ['V2']);
  unreg2(); // active cleanup removes v2
  assert.deepEqual(collectLabels(env.call('observe', {}).value.root), ['V1', 'V2']);
}

// 7. Legacy non-menu popup blocks typing into covered background input
for (const platform of ['ios', 'android']) {
  const env = boot(platform);
  const bgInput = env.makeFiber(platform === 'ios' ? 'RCTSinglelineTextInputView' : 'AndroidTextInput', 900, {accessible: true, text: ''});
  const sheet = env.makeFiber('RCTView', 901, {}, [env.makeFiber('RCTView', 902, {accessible: true, accessibilityLabel: 'Sheet'})]);
  env.commit(env.makeFiber('RCTView', 1, {}, [bgInput, sheet]));
  assert.equal(env.call('perform', {id: '900', kind: 'focus'}).ok, true);
  env.p.popup = () => sheet;
  env.p.menuOpen = () => false;
  const blocked = env.call('type', {text: 'z'});
  assert.equal(blocked.ok, false, `${platform}: legacy non-menu popup must block background typing`);
  assert.equal(blocked.code, 'NOT_ACTIONABLE');
}

// 8. Covered screen must NOT intercept taps inside the active top screen
{
  const env = boot('ios');
  const aBtn = env.makeFiber('RCTView', 911, {accessible: true, accessibilityLabel: 'A'});
  const screenA = env.makeFiber('RCTView', 910, {}, [aBtn]);
  const bBtn = env.makeFiber('RCTView', 921, {accessible: true, accessibilityLabel: 'B'});
  const screenB = env.makeFiber('RCTView', 920, {}, [bBtn]);
  env.commit(env.makeFiber('RCTView', 1, {}, [screenA, screenB]));

  let aOutside = 0, bOutside = 0;
  env.p.registerPresentation({
    id: 'screen.a', layer: 'screen', current: () => screenA,
    outside: () => { aOutside++; return true; },
  });
  env.p.registerPresentation({
    id: 'screen.b', layer: 'screen', current: () => screenB,
    outside: ({target}) => { if (target && env.p.view.within(target, screenB)) return false; bOutside++; return true; },
  });

  env.setHit(bBtn);
  assert.equal(env.call('tapAt', {x: 50, y: 50}).ok, true);
  assert.equal(bOutside, 0, 'inside tap on screen B should not trigger B outside');
  assert.equal(aOutside, 0, 'covered screen A must not intercept inside tap on screen B');
  assert.ok(env.dispatched.some(e => e.type === 'touchEnd' && e.payload.target === 921), 'tap must reach bBtn');
}

// 9. Dismissible iOS pageSheet modal still pops active descendant screen on back() before requestClose
{
  const env = boot('ios');
  const innerBtn = env.makeFiber('RCTView', 931, {accessible: true, accessibilityLabel: 'Inner'});
  const inner = env.makeFiber('RCTView', 930, {}, [innerBtn]);
  const content = env.makeFiber('RCTView', 932, {}, [inner]);
  const modal = env.makeFiber('RCTModalHostView', 933, {visible: true, presentationStyle: 'pageSheet'}, [content]);
  env.commit(env.makeFiber('RCTView', 1, {}, [modal]));
  env.call('advance', {ms: 16});

  let innerOpen = true;
  env.p.registerPresentation({
    id: 'inner.stack', layer: 'screen', current: () => (innerOpen ? inner : null),
    back: ({root}) => {
      if (!innerOpen || (root && !env.p.view.within(inner, root))) return 'pass';
      innerOpen = false;
      return 'handled';
    },
  });

  // First back() pops inner screen, NOT the parent pageSheet modal
  assert.equal(env.call('back', {}).ok, true);
  assert.equal(innerOpen, false);
  assert.equal(env.dispatched.some(e => e.type === 'requestClose'), false, 'parent modal must not close while inner screen handles back');

  // Second back() now dispatches requestClose to the pageSheet modal
  assert.equal(env.call('back', {}).ok, true);
  assert.equal(env.dispatched.some(e => e.type === 'requestClose'), true, 'second back should requestClose pageSheet modal');
}

// 10. Legacy menu pattern (p.popup = () => menu; p.presented = () => p.popup(); p.menuOpen = () => true)
//     preserves typing over uncovered app while still respecting an underlying modal barrier
for (const platform of ['ios', 'android']) {
  const env = boot(platform);
  const bgInput = env.makeFiber(platform === 'ios' ? 'RCTSinglelineTextInputView' : 'AndroidTextInput', 940, {accessible: true, text: ''});
  const menu = env.makeFiber('RCTView', 941, {}, [env.makeFiber('RCTView', 942, {accessible: true, accessibilityLabel: 'Legacy Menu'})]);
  const modalContent = env.makeFiber('RCTView', 943, {}, [menu]);
  const modal = env.makeFiber(platform === 'ios' ? 'RCTModalHostView' : 'ModalHostView', 944, {visible: false}, [modalContent]);
  const rootFiber = env.makeFiber('RCTView', 1, {}, [bgInput, modal]);
  env.commit(rootFiber);

  assert.equal(env.call('perform', {id: '940', kind: 'focus'}).ok, true);
  env.p.popup = () => menu;
  env.p.presented = () => env.p.popup();
  env.p.menuOpen = () => true;

  // Uncovered app + legacy menu: typing must succeed
  assert.equal(env.call('type', {text: 'k'}).ok, true, `${platform}: legacy menu must not block typing over uncovered app`);
  assert.ok(env.dispatched.some(e => e.type === 'change' && e.payload.text === 'k'));

  // Modal open underneath legacy menu: typing into covered background input must fail closed
  modal.stateNode.canonical.currentProps = {visible: true};
  env.commit(rootFiber);
  env.call('advance', {ms: 16});
  const blocked = env.call('type', {text: 'm'});
  assert.equal(blocked.ok, false, `${platform}: underlying modal must still block typing under legacy menu`);
  assert.equal(blocked.code, 'NOT_ACTIONABLE');
}

console.log('ok  plugin-registry');
