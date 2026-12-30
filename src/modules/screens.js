// The native half of react-native-safe-area-context's provider and views, and of react-native-screens' stack.
// ponytail: every transition takes the same time.
(() => {
  const p = globalThis.__petasos, {device, view, views, covers, draws} = p;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // Screens and the rest draw nothing themselves. The new stack, split views, form sheets, footers and search bars are missing.
  for (const name of ['Screen', 'ScreenContainer', 'ScreenNavigationContainer', 'ScreenContentWrapper', 'ScreenStackHeaderConfig', 'ScreenStackHeaderSubview', 'ModalScreen', 'ScrollToTopGuard', 'ScrollViewMarker']) p.plain.add('RNS' + name);
  if (p.skipDescribe) p.skipDescribe.RNSScreenStackHeaderConfig = f => !!view.props(f).hidden;
  const insetsOf = f => {
    const {x, y, width, height} = view.rect(f);
    return {
      top: Math.max(0, device.insets.top - y),
      left: Math.max(0, (device.insets.left ?? 0) - x),
      right: Math.max(0, x + width - (device.width - (device.insets.right ?? 0))),
      bottom: Math.max(0, y + height - p.safeBottom(f)),
    };
  };
  const measured = new Map(); // provider tag -> what it was told last
  views.RNCSafeAreaProvider = f => {
    const {x, y, width, height} = view.rect(f), tag = view.tag(f);
    if (!width) return false;
    const insets = insetsOf(f);
    const payload = {insets, verticalCornerAdaptedInsets: insets, horizontalCornerAdaptedInsets: insets, frame: {x, y, width, height}};
    if (same(measured.get(tag), payload)) return false;
    measured.set(tag, payload);
    view.emit(f, 'insetsChange', payload);
    return true;
  };

  const ios = globalThis.__petasosConfig.platform === 'ios';
  const IOS_BAR = 54; // UINavigationBar on iOS 26+ (44 before 26). The host models iOS 27.
  const ANDROID_BAR = 56; // AppCompat actionBarSize in portrait, used by ScreenDummyLayoutHelper.
  // Supply the native measurements to Fabric so Yoga also lays out descendants and hit targets.
  const dismissed = new WeakSet();
  const applied = new WeakMap();
  function layout(f, props) {
    if (same(applied.get(f.stateNode), props)) return;
    globalThis.nativeFabricUIManager.setNativeProps(f.stateNode.node, props);
    applied.set(f.stateNode, props);
  }
  // RNCSafeAreaViewShadowNode: the insets of the nearest provider go on top of the view's own padding or margin.
  views.RNCSafeAreaView = f => {
    const {edges = {}, mode = 'padding'} = view.props(f), style = view.style(view.props(f)), side = {top: 'Vertical', bottom: 'Vertical', left: 'Horizontal', right: 'Horizontal'}, props = {};
    let provider = f.return;
    while (provider && provider.type !== 'RNCSafeAreaProvider') provider = provider.return;
    for (const [edge, inset] of Object.entries(insetsOf(provider ?? f))) {
      const name = mode + edge[0].toUpperCase() + edge.slice(1), own = Number(style[name] ?? style[mode + side[edge]] ?? style[mode]) || 0;
      props[name] = edges[edge] === 'off' ? own : edges[edge] === 'maximum' ? Math.max(inset, own) : inset + own;
    }
    layout(f, props);
    return false;
  };
  // React Native's own takes the insets at its place on the screen instead of its padding. On Android it is a plain view.
  if (ios) views.SafeAreaView = views.RCTSafeAreaView = f => { const {top, left, right, bottom} = insetsOf(f); layout(f, {paddingTop: top, paddingLeft: left, paddingRight: right, paddingBottom: bottom}); return false; };
  const configOf = screen => view.children(screen).find(c => c.type === 'RNSScreenStackHeaderConfig');
  const heights = new WeakMap();
  const items = p.headerItems;
  function headers(screens) {
    let changed = false;
    let previous;
    for (const screen of screens) {
      const config = configOf(screen);
      const prev = previous;
      previous = config;
      if (!config) {
        if (heights.has(screen.stateNode)) layout(screen, {paddingTop: 0});
        heights.delete(screen.stateNode);
        continue;
      }
      const props = view.props(config);
      const {width, y} = view.rect(screen);
      const inset = ios || props.legacyTopInsetBehavior || props.consumeTopInset ? Math.max(0, device.insets.top - y) : 0;
      const bar = ios ? IOS_BAR : ANDROID_BAR;
      const headerHeight = props.hidden ? 0 : inset + bar;
      layout(screen, {paddingTop: props.translucent ? 0 : headerHeight});
      layout(config, {display: props.hidden ? 'none' : 'flex', top: inset, height: bar, alignItems: 'center', zIndex: 1});
      if (heights.get(screen.stateNode) !== headerHeight) {
        heights.set(screen.stateNode, headerHeight);
        view.emit(screen, 'headerHeightChange', {headerHeight});
        changed = true;
      }
      if (props.hidden) continue;
      const parts = view.children(config);
      const part = type => parts.find(c => view.props(c).type === type);
      const left = part('left'), right = part('right'), center = part('center'), icon = part('back');
      const back = screen !== screens[0] && !props.hideBackButton && (!left || props.backButtonInCustomView);
      const label = ios ? (props.backTitleVisible === false || ['minimal', 'generic'].includes(props.backButtonDisplayMode)
        ? 'Back' : props.backTitle?.trim() || (prev && view.props(prev).title) || 'Back') : 'Navigate up';
      const buttonWidth = ios ? Math.min(width / 3, 36 + label.length * 8) : bar;
      const start = back ? buttonWidth : 16;
      const end = width - 16 - (right ? view.rect(right).width : 0);
      // React Navigation uses a flex left view for a start-aligned Android title.
      const align = props.titleTextAlign ?? props.headerTitleAlign;
      const centered = ios || (align ? align === 'center' : !!center);
      const titleStart = start + (left ? view.rect(left).width : 0);
      const titleX = w => centered ? Math.max(titleStart, Math.min((width - w) / 2, end - w)) : titleStart;
      if (icon) layout(icon, {position: 'absolute', left: 16, display: back ? 'flex' : 'none'});
      if (left) {
        const stretch = !ios && view.style(view.props(left)).flex === 1;
        layout(left, {position: 'absolute', left: start, right: stretch ? width - end : null});
      }
      if (right) layout(right, {position: 'absolute', right: 16});
      if (center) layout(center, {position: 'absolute', left: titleX(view.rect(center).width), maxWidth: Math.max(0, end - titleStart)});
      const frame = view.rect(config);
      const add = (id, role, name, x, width, press = () => {}) => {
        const rect = {...frame, x: frame.x + x, width};
        items.set(id, {config, screen, press, node: {id, role, name, rect, states: {hidden: false}, children: []}});
      };
      if (back) add(String(-view.tag(config)), 'button', label, 0, buttonWidth, pressBack.bind(null, screen));
      if (props.title && !center && (ios || !left)) {
        const w = Math.min(props.title.length * 10, Math.max(0, end - titleStart));
        add(String(-view.tag(screen)), ios ? 'text' : 'heading', props.title, titleX(w), w);
      }
    }
    return changed;
  }
  function dismiss(screen) {
    dismissed.add(screen.stateNode);
    layout(screen, {display: 'none'});
    view.emit(screen, 'dismissed', {dismissCount: 1});
  }
  const live = stack => screensOf(stack).filter(s => !dismissed.has(s.stateNode));
  p.topScreen = stack => live(stack).at(-1);
  // iOS tells only the screen that was on top. Android tells each one.
  p.popToRoot = stack => {
    const above = live(stack).slice(1);
    above.forEach((screen, i) => {
      dismissed.add(screen.stateNode);
      layout(screen, {display: 'none'});
      if (!ios || i === above.length - 1) view.emit(screen, 'dismissed', {dismissCount: ios ? above.length : 1});
    });
    return above.length > 0;
  };
  function pressBack(screen) {
    const props = view.props(screen);
    if (!ios && props.nativeBackButtonDismissalEnabled === false) view.emit(screen, 'headerBackButtonClicked');
    else if (ios && props.preventNativeDismiss) view.emit(screen, 'nativeDismissCancelled', {dismissCount: 1});
    else dismiss(screen);
  }
  // iOS: a swipe from the left edge pops the innermost stack on screen (optionally scoped to a presented modal).
  p.swipeBack = root => {
    const f = [...stacks.keys()].map(view.find).filter(s => s && !p.hidden(s) && (!root || view.within(s, root)) && screensOf(s).filter(c => !dismissed.has(c.stateNode)).length > 1).at(-1);
    if (!f) return false;
    const screen = screensOf(f).filter(c => !dismissed.has(c.stateNode)).at(-1), props = view.props(screen);
    if (props.gestureEnabled === false) return false;
    if (props.preventNativeDismiss) view.emit(screen, 'nativeDismissCancelled', {dismissCount: 1});
    else dismiss(screen);
    return true;
  };
  const TRANSITION_MS = 350;
  const stacks = new Map(); // stack tag -> {top, moving}
  const screensOf = f => view.children(f).filter(c => c.type === 'RNSScreen' || c.type === 'RNSModalScreen');
  // --- Sheets. The sizes on iOS were measured on an iPhone 17 simulator with iOS 27.2: the sheet is laid out as wide as the screen and
  // then scaled down to leave 8 points around it, and a detent is a share of the safe area's height. ---
  // The keyboard lifts a sheet that fits above it, and makes a taller one as large as the screen allows.
  // ponytail: a sheet stays at its first detent and cannot be dragged. On Android the keyboard does not move it.
  const GAP = 8, isSheet = f => view.props(f).stackPresentation === 'formSheet';
  function sheetFrame(width, height, detent, content) {
    const {top, bottom} = device.insets, keyboard = ios ? p.keyboard() : 0, lift = keyboard && keyboard - 13;
    const large = lift > 0 && detent > 0 && (detent * (height - top - bottom) + bottom) * (width - 2 * GAP) / width > height - GAP - lift - top;
    const full = ios && (detent === 1 || large), scale = ios && !full ? (width - 2 * GAP) / width : 1;
    const own = detent < 0 ? content / scale : full ? height - top - bottom : detent * (height - top - (ios ? bottom : 0)), tall = own + (ios ? bottom : 0);
    return {full, scale, tall, keyboard, y: height - (full || !ios ? 0 : GAP + lift) - tall * (1 + scale) / 2};
  }
  p.sheetFrame = sheetFrame;
  function sheet(stack, screen) {
    const props = view.props(screen), {width, height} = view.rect(stack), detents = props.sheetAllowedDetents ?? [1];
    const last = props.sheetInitialDetent === -1, detent = detents.at(last ? -1 : props.sheetInitialDetent ?? 0) ?? 1;
    const content = view.children(screen).reduce((most, c) => Math.max(most, view.rect(c).height), 0);
    const {full, scale, tall, y, keyboard} = sheetFrame(width, height, detent, content);
    const corner = props.sheetCornerRadius >= 0 ? props.sheetCornerRadius : ios ? 38 : 0, below = !ios || full ? 0 : 47 / scale;
    layout(screen, {top: y, bottom: 'auto', ...(detent >= 0 && {height: tall}), overflow: 'hidden', transform: [{scale}],
      borderTopLeftRadius: corner, borderTopRightRadius: corner, borderBottomLeftRadius: below, borderBottomRightRadius: below});
    if (!ios || !props.sheetGrabberVisible) return;
    const at = view.rect(screen);
    items.set(`grabber${view.tag(screen)}`, {config: screen, screen, press() {}, node: {id: String(-view.tag(screen)), role: 'button', name: 'Sheet Grabber', value: keyboard || detent === 1 ? 'Expanded' : 'Half screen',
      rect: {x: at.x + at.width / 2 - 48, y: at.y - 4, width: 96, height: 23}, states: {hidden: false}, children: []}});
  }
  // Prefer the configured colorScheme, falling back to the sheet's background colour for apps that force dark styling.
  const colorOf = f => view.style(view.props(f)).backgroundColor ?? view.children(f).map(colorOf).find(Boolean);
  const isDark = f => {
    if (device.colorScheme === 'dark') return true;
    const hex = /^#(..)(..)(..)$/.exec(colorOf(f));
    return !!hex && hex.slice(1).every(c => parseInt(c, 16) < 96);
  };
  draws.RNSScreen = draws.RNSModalScreen = f => {
    const modal = ios && MODAL.includes(view.props(f).stackPresentation);
    if (!isSheet(f)) return modal ? [{scrim: 0, raise: 1}] : null;
    const dark = isDark(f), {width} = view.rect(f), dims = (view.props(f).sheetLargestUndimmedDetent ?? -1) < 0;
    return [{scrim: !dims ? 0 : !ios ? 0x4d000000 : dark ? 0x7a000000 : 0x33000000, raise: Number(ios)},
      ...(ios && view.props(f).sheetGrabberVisible ? [{path: p.box(width / 2 - 28, 5, 59, 4.5, 2.25), fill: dark ? 0xff54545b : 0xffc4c4c7, over: 1}] : [])];
  };
  // UIKit presents these above everything else in the app, also above views next to the stack.
  const MODAL = ['formSheet', 'pageSheet', 'modal', 'fullScreenModal'];
  const tops = () => [...stacks.keys()].map(view.find).filter(s => s && !p.hidden(s)).map(s => [s, screensOf(s).filter(c => !dismissed.has(c.stateNode)).at(-1)]).filter(([, top]) => top);
  if (ios) p.presented = () => tops().map(([, top]) => top).filter(top => MODAL.includes(view.props(top).stackPresentation)).at(-1);
  p.outside = (f, {x, y}, root) => {
    const [stack, top] = tops().filter(([s, top]) => isSheet(top) && (!root || view.within(s, root))).at(-1) ?? [];
    if (!top || (ios ? p.presented() !== top : !f || !view.within(f, stack))) return false;
    const r = view.rect(top);
    if (x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) return false;
    const props = view.props(top);
    if ((props.sheetLargestUndimmedDetent ?? -1) >= 0) return true;
    if (props.preventNativeDismiss) view.emit(top, 'nativeDismissCancelled', {dismissCount: 1});
    else if (props.gestureEnabled !== false) dismiss(top);
    return true;
  };

  const seeThrough = f => !['push', 'fullScreenModal', undefined].includes(view.props(f).stackPresentation);
  views.RNSScreenStack = f => {
    const tag = view.tag(f), screens = screensOf(f).filter(s => !dismissed.has(s.stateNode)), top = screens.at(-1), old = stacks.get(tag);
    const changed = headers(screens);
    for (const s of screens) if (isSheet(s)) sheet(f, s);
    if (!top || old?.top === view.tag(top)) return changed;
    const next = view.tag(top), last = old?.top, forward = old == null || screens.some(s => view.tag(s) === last);
    const state = {top: next, moving: true};
    stacks.set(tag, state);
    // Screens can go away before their transition ends, so each event looks its view up again.
    const tell = (to, type, payload) => { const s = to != null && view.find(to); if (s) view.emit(s, type, payload); };
    const leaves = last != null && !(forward && seeThrough(top));
    const progress = value => {
      tell(next, 'transitionProgress', {progress: value, closing: 0, goingForward: Number(forward)});
      if (leaves) tell(last, 'transitionProgress', {progress: value, closing: 1, goingForward: Number(forward)});
    };
    const duration = old == null || view.props(top).stackAnimation === 'none' ? p.frame : TRANSITION_MS;
    tell(next, 'willAppear');
    if (leaves) tell(last, 'willDisappear');
    progress(0);
    for (let t = p.frame; t < duration; t += p.frame) p.after(t, progress.bind(null, t / duration));
    p.after(duration, () => {
      progress(1);
      if (leaves) tell(last, 'disappear');
      tell(next, 'appear');
      state.moving = false;
      tell(tag, 'finishTransitioning');
    });
    return true;
  };
  // Below the topmost opaque screen nothing is visible once the transition is over.
  covers.RNSScreenStack = f => {
    const screens = screensOf(f);
    const opaque = stacks.get(view.tag(f))?.moving ? -1 : screens.findLastIndex(s => !dismissed.has(s.stateNode) && !seeThrough(s));
    return new Set(screens.filter((s, i) => i < opaque || dismissed.has(s.stateNode)).map(view.tag));
  };
  // Tabs keep their other screens mounted with an activity state of 0.
  covers.RNSScreenContainer = covers.RNSScreenNavigationContainer = f => new Set(screensOf(f).filter(s => view.props(s).activityState === 0).map(view.tag));
})();
