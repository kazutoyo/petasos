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

  // Shared bottom/form-sheet geometry used by react-native-screens and @expo/ui.
  // The keyboard lifts a sheet that fits above it, and makes a taller one as large as the screen allows.
  // ponytail: a sheet stays at its first detent and cannot be dragged. On Android the keyboard does not move it.
  const SHEET_GAP = 8;
  p.sheetFrame = function sheetFrame(width, height, detent, content) {
    const {top, bottom} = device.insets, keyboard = ios ? p.keyboard() : 0, lift = keyboard && keyboard - 13;
    const large = lift > 0 && detent > 0 && (detent * (height - top - bottom) + bottom) * (width - 2 * SHEET_GAP) / width > height - SHEET_GAP - lift - top;
    const full = ios && (detent === 1 || large), scale = ios && !full ? (width - 2 * SHEET_GAP) / width : 1;
    const own = detent < 0 ? content / scale : full ? height - top - bottom : detent * (height - top - (ios ? bottom : 0)), tall = own + (ios ? bottom : 0);
    return {full, scale, tall, keyboard, y: height - (full || !ios ? 0 : SHEET_GAP + lift) - tall * (1 + scale) / 2};
  };

  // React Native's own takes the insets at its place on the screen instead of its padding. On Android it is a plain view.
  if (ios) views.SafeAreaView = views.RCTSafeAreaView = f => {
    const {top, left, right, bottom} = insetsOf(f);
    layout(f, {paddingTop: top, paddingLeft: left, paddingRight: right, paddingBottom: bottom});
    return false;
  };
})();
