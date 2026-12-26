// The native half of react-native-safe-area-context's provider and of react-native-screens' stack.
// ponytail: headers are not drawn and take no room, and every transition takes the same time.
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

  const TRANSITION_MS = 350;
  const stacks = new Map(); // stack tag -> {top, moving}
  const screensOf = f => view.children(f).filter(c => c.type === 'RNSScreen' || c.type === 'RNSModalScreen');
  const seeThrough = f => !['push', 'fullScreenModal', undefined].includes(view.props(f).stackPresentation);
  views.RNSScreenStack = f => {
    const tag = view.tag(f), screens = screensOf(f), top = screens.at(-1), old = stacks.get(tag);
    if (!top || old?.top === view.tag(top)) return false;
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
    if (stacks.get(view.tag(f))?.moving) return null;
    const screens = screensOf(f), opaque = screens.findLastIndex(s => !seeThrough(s));
    return new Set(screens.slice(0, Math.max(0, opaque)).map(view.tag));
  };
  // Tabs keep their other screens mounted with an activity state of 0.
  covers.RNSScreenContainer = covers.RNSScreenNavigationContainer = f => new Set(screensOf(f).filter(s => view.props(s).activityState === 0).map(view.tag));
})();
