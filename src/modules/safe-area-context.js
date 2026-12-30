// The native half of react-native-safe-area-context's provider and views.
(() => {
  const p = globalThis.__petasos, {device, modules, view, views} = p, {insetsOf, layout} = p.safeArea;
  const insets = {top: device.insets.top, right: device.insets.right ?? 0, bottom: device.insets.bottom, left: device.insets.left ?? 0};
  modules.RNCSafeAreaContext = {getConstants: () => ({initialWindowMetrics: {insets, verticalCornerAdaptedInsets: insets, horizontalCornerAdaptedInsets: insets,
    get frame() { return {x: 0, y: 0, width: device.width, height: device.height}; }}})};
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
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
})();
