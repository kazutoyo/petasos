// Horizontal @react-native-community/slider. Keep edits until the value prop changes.
(() => {
  const p = globalThis.__petasos, {view} = p;
  const sliders = new WeakMap(), get = f => sliders.get(f.stateNode.canonical);
  const length = f => Math.max(1, view.rect(f).width - 24);
  p.views.RNCSlider = f => {
    const a = view.props(f), {minimumValue: min = 0, maximumValue: max = 1, value = min} = a;
    let s = get(f);
    if (!s) sliders.set(f.stateNode.canonical, s = {});
    if (s.prop !== value) s.value = s.prop = value;
    Object.assign(s, {min, max, step: a.step ?? 0});
    s.value = Math.min(max, Math.max(min, s.value));
    s.fraction = max > min ? (s.value - min) / (max - min) : 0;
    p.controls.set(f, {props: {...a, role: 'slider', accessibilityState: {...a.accessibilityState, disabled: !!a.disabled},
      accessibilityValue: {min, max, now: s.value}}});
  };
  p.pans.RNCSlider = {
    accepts: (f, axis) => axis === 'x' && !view.props(f).disabled,
    size: length,
    begin(f) {
      const s = get(f);
      s.start = s.fraction;
      view.emit(f, 'rNCSliderSlidingStart', {value: s.value});
    },
    move(f, delta) {
      const s = get(f), {min, max, step} = s;
      const offset = (s.start + delta) * (max - min);
      const value = Math.min(max, Math.max(min, min + (step > 0 ? Math.round(offset / step) * step : offset)));
      if (value === s.value) return false;
      s.value = value;
      view.emit(f, 'rNCSliderValueChange', {value, fromUser: true});
      p.invalidate();
      return true;
    },
    end(f) { view.emit(f, 'rNCSliderSlidingComplete', {value: get(f).value}); },
  };
  p.draws.RNCSlider = f => {
    const a = view.props(f), y = view.rect(f).height / 2, x = length(f) * get(f).fraction;
    return [
      {path: p.box(12, y - 2, length(f), 4, 2), fill: p.svg.parseColor(a.maximumTrackTintColor) ?? 0xffcccccc},
      {path: p.box(12, y - 2, x, 4, 2), fill: p.svg.parseColor(a.minimumTrackTintColor) ?? 0xff007aff},
      {path: p.svg.ellipse(12 + x, y, 11, 11), fill: p.svg.parseColor(a.thumbTintColor) ?? 0xffffffff},
    ];
  };
})();
