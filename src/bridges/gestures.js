(function () {
  const p = globalThis.__petasos, native = p.native.RNGestureHandlerModule;
  p.plain.add('RNGestureHandlerRootView').add('RNGestureHandlerDetector').add('RNGestureHandlerButton');
  if (!native) return;
  const {find, props, rect, emit} = p.view, ios = globalThis.__petasosConfig.platform === 'ios';
  const handlers = new Map();
  const supported = new Set(['Pan', 'Tap', 'LongPress', 'Fling', 'NativeView', 'Manual']);
  const ANIMATED = 2, OLD_JS = 3, JS = 4;
  const FAILED = 1, BEGAN = 2, CANCELLED = 3, ACTIVE = 4, END = 5;
  const live = h => h.state === BEGAN || h.state === ACTIVE;
  const waits = (a, b) => a.waitFor?.includes(b.tag) || b.blocksHandlers?.includes(a.tag);
  const together = (a, b) => a.simultaneousHandlers?.includes(b.tag) || b.simultaneousHandlers?.includes(a.tag);

  function configure(tag, config) {
    const h = handlers.get(tag);
    if (!h) return;
    h.config = config;
    if (config.enabled === false && live(h)) finish(h);
  }
  p.flushGestures = () => native.drain(apply);
  p.modules.RNGestureHandlerModule = {
    installUIRuntimeBindings: native.installUIRuntimeBindings,
    getModuleId: () => 0,
    flushOperations: native.flushOperations,
    updateGestureHandlerConfig: native.updateGestureHandlerConfig,
    createGestureHandler(name, tag, config) {
      handlers.set(tag, {tag, kind: name.replace('GestureHandler', ''), config});
    },
    attachGestureHandler(tag, view, action) {
      const h = handlers.get(tag);
      if (h) Object.assign(h, {view, action});
    },
    setGestureHandlerConfig: configure,
    configureRelations(tag, relations) {
      const h = handlers.get(tag);
      if (h) Object.assign(h, relations);
    },
    dropGestureHandler(tag) {
      const h = handlers.get(tag);
      handlers.delete(tag);
      if (h && live(h)) finish(h);
    },
  };

  function inside(h) {
    const {x, y} = h.data, {width, height} = h.bounds;
    const s = h.config.hitSlop ?? 0;
    const [l, t, r, b, w, heightLimit] = typeof s === 'number' ? [s, s, s, s] : s;
    let left = -(l ?? 0), right = width + (r ?? 0), top = -(t ?? 0), bottom = height + (b ?? 0);
    if (w != null) { if (l != null) right = left + w; else left = right - w; }
    if (heightLimit != null) { if (t != null) bottom = top + heightLimit; else top = bottom - heightLimit; }
    return x >= left && x <= right && y >= top && y <= bottom;
  }

  function dispatch(h, oldState, eventType) {
    const target = find(h.detector ?? h.view);
    if (!target) return;
    const c = h.config, event = {handlerTag: h.tag, state: h.state};
    let suffix = 'Event';
    if (eventType) {
      const {x, y, absoluteX, absoluteY} = h.data;
      const touch = {id: 0, x, y, absoluteX, absoluteY};
      const count = eventType < 3 ? 1 : 0;
      Object.assign(event, {eventType, pointerType: 0, numberOfTouches: count, changedTouches: [touch], allTouches: [touch]});
      if (h.detector) suffix = 'TouchEvent';
    } else {
      if (oldState != null) { event.oldState = oldState; suffix = 'StateChange'; }
      const data = {numberOfPointers: 1, pointerType: 0, ...h.data};
      if (h.kind === 'NativeView') data.pointerInside = inside(h);
      if (h.kind === 'LongPress') data.duration = p.now() - h.start;
      if (h.detector) event.handlerData = data;
      else Object.assign(event, data);
    }
    if (h.action === OLD_JS || h.action === JS || (h.action === ANIMATED && oldState != null)) {
      globalThis.__rctDeviceEventEmitter.emit('onGestureHandler' + suffix, event);
    } else {
      const variant = !h.detector ? '' : c.dispatchesReanimatedEvents ? 'Reanimated' : c.dispatchesAnimatedEvents && suffix === 'Event' ? 'Animated' : '';
      emit(target, 'gestureHandler' + variant + suffix, event);
    }
  }

  function change(h, state) {
    const old = h.state;
    h.state = state;
    dispatch(h, old);
  }
  function finish(h, state = h.state === ACTIVE ? CANCELLED : FAILED) {
    if (!live(h)) return;
    h.timer = null;
    if (h.tracking) {
      h.tracking = false;
      dispatch(h, null, 4);
    }
    change(h, state);
    for (const other of h.group) if (other.pending && live(other)) activate(other);
  }
  function cancelsResponder(h) {
    if (ios && h.config.cancelsTouchesInView === false) return false;
    // Native buttons rely on touchEnd for their press unless cancellation was explicitly requested.
    return h.config.cancelsJSResponder ?? !(h.kind === 'NativeView' && find(h.view)?.type === 'RNGestureHandlerButton');
  }
  function activate(h) {
    if (h.state !== BEGAN) return;
    const peers = h.group.filter(b => b !== h);
    if (peers.some(b => (b.state === END || b.state === ACTIVE) && !together(h, b))) return finish(h);
    if (peers.some(b => waits(h, b) && live(b))) {
      h.pending = true;
      if (h.released && cancelsResponder(h)) h.cancel(h.point);
      return;
    }
    h.pending = false;
    if (h.kind === 'Pan') {
      h.origin = h.point;
      h.data.translationX = h.data.translationY = 0;
    }
    change(h, ACTIVE);
    if (cancelsResponder(h)) h.cancel(h.point);
    for (const b of peers) if (!together(h, b)) finish(b);
    if (h.released) finish(h, END);
  }
  function apply(tag, value) {
    const h = handlers.get(tag);
    if (!h) return;
    if (typeof value === 'object') return configure(tag, {...h.config, ...value});
    if (!live(h)) return;
    if (value === ACTIVE) activate(h);
    else if (value === END || value === FAILED) finish(h, value);
  }

  function timer(h, ms, run) {
    const token = h.timer = {};
    p.after(ms, () => { if (h.timer === token && live(h)) run(h); });
  }
  function begin(h) {
    const c = h.config;
    h.timer = null;
    if (!live(h)) return;
    h.tracking = c.needsPointerData;
    if (h.tracking) dispatch(h, null, 1);
    if (c.minPointers > 1 || c.numberOfPointers > 1 || c.maxPointers < 1) return finish(h);
    if (h.kind === 'Tap') timer(h, c.maxDurationMs ?? 500, finish);
    if (h.kind === 'Fling') timer(h, ios ? 1000 : 800, finish);
    if (c.manualActivation) return;
    if (h.kind === 'LongPress') {
      if (c.minDurationMs === 0) activate(h);
      else timer(h, c.minDurationMs ?? 500, activate);
    }
    if (h.kind === 'Pan' && c.activateAfterLongPress > 0) timer(h, c.activateAfterLongPress, activate);
    if (h.kind === 'NativeView' && !ios && c.shouldActivateOnStart) activate(h);
  }

  function move(h, point) {
    if (!live(h) || h.released) return;
    const c = h.config, dx = point.x - h.from.x, dy = point.y - h.from.y;
    const dt = Math.max(1, p.now() - h.start), vx = dx * 1000 / dt, vy = dy * 1000 / dt;
    const distance = Math.hypot(dx, dy), speed = Math.hypot(vx, vy);
    h.point = point;
    h.data = {x: point.x - h.bounds.x, y: point.y - h.bounds.y, absoluteX: point.x, absoluteY: point.y};
    if (h.tracking) dispatch(h, null, 2);
    if ((c.shouldCancelWhenOutside ?? ['Tap', 'LongPress', 'NativeView'].includes(h.kind)) && !inside(h)) return finish(h);
    if (h.kind === 'Tap' && (distance > c.maxDist || Math.abs(dx) > c.maxDeltaX || Math.abs(dy) > c.maxDeltaY)) return finish(h);
    if (h.kind === 'LongPress' && distance > (c.maxDist ?? 10)) return finish(h);
    if (h.kind === 'Pan') {
      Object.assign(h.data, {translationX: point.x - h.origin.x, translationY: point.y - h.origin.y, velocityX: vx, velocityY: vy});
      if (h.state === BEGAN) {
        const slop = ios ? 10 : 8;
        if (dx < c.failOffsetXStart || dx > c.failOffsetXEnd || dy < c.failOffsetYStart || dy > c.failOffsetYEnd ||
            (c.activateAfterLongPress > 0 && distance > slop)) return finish(h);
        const custom = Object.keys(c).some(k => /^(activeOffset|failOffset|minVelocity)/.test(k));
        if (!c.manualActivation && !c.activateAfterLongPress && (
          dx < c.activeOffsetXStart || dx > c.activeOffsetXEnd || dy < c.activeOffsetYStart || dy > c.activeOffsetYEnd ||
          distance >= (c.minDist ?? (custom ? Infinity : slop)) || speed >= c.minVelocity ||
          Math.abs(vx) >= Math.abs(c.minVelocityX) || Math.abs(vy) >= Math.abs(c.minVelocityY))) activate(h);
      }
    }
    if (h.kind === 'Fling' && !c.manualActivation && (ios ? speed >= 700 : speed * p.device.scale > 2000)) {
      const direction = c.direction ?? 1;
      const aligned = [vx, -vx, -vy, vy].some((v, i) => (direction & (1 << i)) && v > speed * Math.cos(Math.PI / 12));
      const diagonal = [5, 6, 9, 10].some(mask => (direction & mask) === mask &&
        ((mask & 1 ? vx : -vx) + (mask & 4 ? -vy : vy)) > speed * Math.SQRT2 * Math.cos(Math.PI / 6));
      if (aligned || diagonal) {
        h.released = true;
        activate(h);
      }
    }
    if (h.state === ACTIVE) dispatch(h);
  }

  function end(h) {
    if (!live(h) || h.released) return;
    const c = h.config;
    if (h.tracking) {
      h.tracking = false;
      dispatch(h, null, 3);
    }
    if (h.kind === 'Manual') return;
    if (c.manualActivation && h.state !== ACTIVE) return finish(h);
    if (h.state === ACTIVE) return finish(h, END);
    if (h.kind === 'Tap' && ++h.taps < (c.numberOfTaps ?? 1)) return timer(h, c.maxDelayMs ?? 200, finish);
    h.timer = null;
    h.released = true;
    if (h.kind === 'Tap' || (h.kind === 'NativeView' && !h.scroll)) activate(h);
    else if (!h.pending) finish(h);
  }

  p.gestures = (path, from, scroller, cancel) => {
    if (!handlers.size) return;
    const group = [];
    // Android also searches children whose expanded hit region reaches into the parent.
    const extra = !ios && find(path[0]) ? p.view.children(find(path[0])).reverse().map(p.view.tag) : [];
    for (const tag of [...extra, ...path]) {
      const f = find(tag);
      if (!f) continue;
      const node = props(f);
      for (const h of handlers.values()) {
        if (h.config.enabled === false || !supported.has(h.kind)) continue;
        if (extra.includes(tag) && h.config.hitSlop == null) continue;
        if (!h.action) {
          const child = node.virtualChildren?.find(v => v.handlerTags.includes(h.tag) && path.includes(v.viewTag));
          if (!child && !node.handlerTags?.includes(h.tag)) continue;
          h.detector = tag;
          const content = extra.includes(tag) ? p.view.children(f)[0] : null;
          h.view = child?.viewTag ?? (content && p.view.tag(content)) ?? path[path.indexOf(tag) - 1] ?? tag;
        } else if (h.view !== tag) continue;
        const view = find(h.view), bounds = rect(view);
        const data = {x: from.x - bounds.x, y: from.y - bounds.y, absoluteX: from.x, absoluteY: from.y};
        if (!inside({config: h.config, bounds, data})) continue;
        if (h.pending && h.released) {
          h.group = group;
          group.push(h);
          continue;
        }
        if (!live(h)) Object.assign(h, {state: 0, taps: 0, pending: false, released: false});
        if (h.kind === 'Pan') Object.assign(data, {translationX: 0, translationY: 0, velocityX: 0, velocityY: 0});
        Object.assign(h, {group, bounds, from, origin: from, point: from, start: p.now(), cancel, data, scroll: /(ScrollView|ViewPager)$/.test(view.type)});
        group.push(h);
      }
    }
    if (!group.length) return;
    // A single tap may still be waiting for a multi-tap recognizer on the next down.
    for (const h of group) if (!h.state) change(h, BEGAN);
    for (const h of group) if (!h.released) begin(h);
    const scroll = group.find(h => h.kind === 'NativeView' && h.view === scroller);
    return {
      move(point) { for (const h of group) move(h, point); },
      end() { for (const h of group) end(h); },
      scroll() {
        if (group.some(h => h !== scroll && !(scroll && together(h, scroll)) &&
            (h.state === ACTIVE || h.state === END || (scroll && live(h) && waits(scroll, h))))) return false;
        if (scroll) activate(scroll);
        for (const h of group) if (h !== scroll && !(scroll && together(h, scroll))) finish(h);
        return true;
      },
    };
  };
})();
