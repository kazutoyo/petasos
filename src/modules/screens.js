// The native half of react-native-safe-area-context's provider and of react-native-screens' stack.
// ponytail: every transition takes the same time.
(() => {
  const p = globalThis.__petasos, {device, view, views, covers} = p;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  const measured = new Map(); // provider tag -> what it was told last
  views.RNCSafeAreaProvider = f => {
    const {x, y, width, height} = view.rect(f), tag = view.tag(f);
    if (!width) return false;
    const insets = {top: Math.max(0, device.insets.top - y), left: 0, right: 0, bottom: Math.max(0, y + height - (device.height - device.insets.bottom))};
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
      const add = (id, role, name, x, width) => {
        const rect = {...frame, x: frame.x + x, width};
        items.set(id, {config, screen, node: {id, role, name, rect, states: {hidden: false}, children: []}});
      };
      if (back) add(String(-view.tag(config)), 'button', label, 0, buttonWidth);
      if (props.title && !center && (ios || !left)) {
        const w = Math.min(props.title.length * 10, Math.max(0, end - titleStart));
        add(String(-view.tag(screen)), 'heading', props.title, titleX(w), w);
      }
    }
    return changed;
  }
  function dismiss(screen) {
    dismissed.add(screen.stateNode);
    layout(screen, {display: 'none'});
    view.emit(screen, 'dismissed', {dismissCount: 1});
  }
  p.pressHeader = ({screen, node}) => {
    if (node.role !== 'button') return;
    const props = view.props(screen);
    if (!ios && props.nativeBackButtonDismissalEnabled === false) view.emit(screen, 'headerBackButtonClicked');
    else if (ios && props.preventNativeDismiss) view.emit(screen, 'nativeDismissCancelled', {dismissCount: 1});
    else dismiss(screen);
  };
  // iOS: a swipe from the left edge pops the innermost stack on screen. Answers false when nothing can be popped.
  p.swipeBack = () => {
    const f = [...stacks.keys()].map(view.find).filter(s => s && !p.hidden(s) && screensOf(s).filter(c => !dismissed.has(c.stateNode)).length > 1).at(-1);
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
  const seeThrough = f => !['push', 'fullScreenModal', undefined].includes(view.props(f).stackPresentation);
  views.RNSScreenStack = f => {
    const tag = view.tag(f), screens = screensOf(f).filter(s => !dismissed.has(s.stateNode)), top = screens.at(-1), old = stacks.get(tag);
    const changed = headers(screens);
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
