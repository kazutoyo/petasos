// Core safe-area inset calculation, Fabric layout prop helper, and React Native's built-in SafeAreaView (iOS).
(() => {
  const p = globalThis.__petasos, {device, view, views} = p, ios = globalThis.__petasosConfig.platform === 'ios';
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  const insetsOf = f => {
    const {x, y, width, height} = view.rect(f);
    return {
      top: Math.max(0, device.insets.top - y),
      left: Math.max(0, (device.insets.left ?? 0) - x),
      right: Math.max(0, x + width - (device.width - (device.insets.right ?? 0))),
      bottom: Math.max(0, y + height - p.safeBottom(f)),
    };
  };

  // Supply native measurements to Fabric so Yoga also lays out descendants and hit targets.
  const applied = new WeakMap();
  function layout(f, props) {
    if (same(applied.get(f.stateNode), props)) return;
    globalThis.nativeFabricUIManager.setNativeProps(f.stateNode.node, props);
    applied.set(f.stateNode, props);
  }

  p.safeArea = {insetsOf, layout};

  // React Native's own takes the insets at its place on the screen instead of its padding. On Android it is a plain view.
  if (ios) views.SafeAreaView = views.RCTSafeAreaView = f => {
    const {top, left, right, bottom} = insetsOf(f);
    layout(f, {paddingTop: top, paddingLeft: left, paddingRight: right, paddingBottom: bottom});
    return false;
  };
})();
