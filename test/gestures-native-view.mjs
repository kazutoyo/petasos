import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/bridges/gestures.js', import.meta.url), 'utf8');

function setup(platform, views) {
  const events = [];
  let now = 0;
  const timers = [];
  const p = {
    plain: new Set(),
    modules: {},
    native: {
      RNGestureHandlerModule: {
        installUIRuntimeBindings() {},
        flushOperations() {},
        updateGestureHandlerConfig() {},
        drain() {},
      },
    },
    view: {
      find: tag => views.get(tag) ?? null,
      props: v => v.props ?? {},
      rect: v => v.rect ?? { x: 0, y: 0, width: 320, height: 640 },
      children: v => v.children ?? [],
      tag: v => v.tag,
      emit: (_target, name, event) => events.push({ name, event }),
    },
    device: { scale: 2 },
    now: () => now,
    after: (ms, fn) => timers.push({ at: now + ms, fn }),
  };
  const sandbox = {
    globalThis: null,
    __petasos: p,
    __petasosConfig: { platform },
    __rctDeviceEventEmitter: { emit: (name, event) => events.push({ name, event }) },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);
  return { p, events, advance: ms => { now += ms; for (const t of timers.splice(0)) if (t.at <= now) t.fn(); } };
}

for (const platform of ['ios', 'android']) {
  for (const [type, config, expected] of [
    ['RCTView', {}, 1],
    ['RCTView', {cancelsJSResponder: false}, 0],
    ['RNGestureHandlerButton', {cancelsJSResponder: true}, 1],
    ['RNGestureHandlerButton', {cancelsJSResponder: true, cancelsTouchesInView: false}, platform === 'ios' ? 0 : 1],
  ]) {
    const {p} = setup(platform, new Map([[1, {tag: 1, type}]]));
    const mod = p.modules.RNGestureHandlerModule;
    mod.createGestureHandler('NativeViewGestureHandler', 10, config);
    mod.attachGestureHandler(10, 1, 3);
    let cancelled = 0;
    p.gestures([1], {x: 10, y: 10}, null, () => cancelled++).end();
    assert.equal(cancelled, expected, platform + ' ' + type + JSON.stringify(config));
  }

  // 1. NativeView on a native button activates on release without cancelling JS responder.
  {
    const views = new Map([
      [1, { tag: 1, type: 'RNGestureHandlerButton', props: {} }],
    ]);
    const { p, events } = setup(platform, views);
    const mod = p.modules.RNGestureHandlerModule;
    mod.createGestureHandler('NativeViewGestureHandler', 10, {});
    mod.attachGestureHandler(10, 1, 3);
    let cancelled = 0;
    const g = p.gestures([1], { x: 10, y: 10 }, null, () => { cancelled++; });
    g.end();
    assert.equal(cancelled, 0, `${platform}: NativeView activation must not cancel JS responder`);
    assert.ok(events.some(e => e.event.handlerTag === 10 && e.event.state === 4), `${platform}: NativeView should activate`);
    assert.ok(events.some(e => e.event.handlerTag === 10 && e.event.state === 5), `${platform}: NativeView should end`);
  }

  // 2. NativeView waiting on a live peer must not cancel JS responder when released while pending.
  {
    const views = new Map([
      [1, { tag: 1, type: 'RNGestureHandlerButton', props: {} }],
    ]);
    const { p } = setup(platform, views);
    const mod = p.modules.RNGestureHandlerModule;
    mod.createGestureHandler('NativeViewGestureHandler', 10, {});
    mod.attachGestureHandler(10, 1, 3);
    mod.createGestureHandler('PanGestureHandler', 11, { activeOffsetXStart: -10, activeOffsetXEnd: 10 });
    mod.attachGestureHandler(11, 1, 3);
    mod.configureRelations(10, { waitFor: [11] });
    let cancelled = 0;
    const g = p.gestures([1], { x: 10, y: 10 }, null, () => { cancelled++; });
    g.end();
    assert.equal(cancelled, 0, `${platform}: pending NativeView on waitFor must not cancel JS responder`);
  }

  // 3. ViewPager is tracked as a scroll container, so a tap release fails the NativeView handler instead of activating it.
  {
    const views = new Map([
      [2, { tag: 2, type: 'RNCViewPager', props: {} }],
    ]);
    const { p, events } = setup(platform, views);
    const mod = p.modules.RNGestureHandlerModule;
    mod.createGestureHandler('NativeViewGestureHandler', 20, {});
    mod.attachGestureHandler(20, 2, 3);
    let cancelled = 0;
    const g = p.gestures([2], { x: 10, y: 10 }, null, () => { cancelled++; });
    g.end();
    assert.equal(cancelled, 0, `${platform}: tap inside ViewPager must not cancel JS responder`);
    assert.ok(!events.some(e => e.event.handlerTag === 20 && e.event.state === 4), `${platform}: ViewPager NativeView must not activate on tap`);
    assert.ok(events.some(e => e.event.handlerTag === 20 && e.event.state === 1), `${platform}: ViewPager NativeView should fail on tap release`);

    // A real page scroll must still claim the touch and cancel the child press.
    events.length = 0;
    const drag = p.gestures([2], { x: 10, y: 10 }, 2, () => { cancelled++; });
    assert.equal(drag.scroll(), true);
    drag.end();
    assert.equal(cancelled, 1, platform + ': page scroll cancels the press once');
    assert.deepEqual(events.filter(e => e.event.handlerTag === 20 && e.name === 'onGestureHandlerStateChange')
      .map(e => e.event.state), [2, 4, 5], platform + ': ViewPager begins, activates and ends');
  }
}

console.log('gestures-native-view passed (ios + android)');
