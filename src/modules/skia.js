// React Native Skia 2.14 on-screen recorder. Keep shared values live until capture.
(() => {
  const p = globalThis.__petasos;
  const recordings = new Map();
  p.releaseSkiaView = id => recordings.delete(String(id));
  let serial = 0;
  const read = v => (v && typeof v === 'object' && v.__sv != null ? v.__sv.value?.[v.__key] : v?.value ?? v);
  const toColor = value => {
    if (value instanceof Float32Array || Array.isArray(value)) {
      const ch = i => Math.max(0, Math.min(255, Math.round((Number(value[i]) || 0) * 255)));
      return ((ch(3) << 24) | (ch(0) << 16) | (ch(1) << 8) | ch(2)) >>> 0;
    }
    return p.svg.parseColor(value);
  };
  function colorFloats(value) {
    const argb = toColor(value) ?? 0xff000000;
    return Float32Array.of(
      ((argb >>> 16) & 255) / 255,
      ((argb >>> 8) & 255) / 255,
      (argb & 255) / 255,
      (argb >>> 24) / 255,
    );
  }
  function makePaint() {
    const state = {color: 0xff000000, alpha: 1, style: 'fill', strokeWidth: 1, blur: 0, blurStyle: 'normal'};
    const paint = {
      reset() {
        Object.assign(state, {color: 0xff000000, alpha: 1, style: 'fill', strokeWidth: 1, blur: 0, blurStyle: 'normal'});
      },
      assign(other) { Object.assign(state, other._state); },
      copy() { const next = makePaint(); next.assign(paint); return next; },
      setAntiAlias() {},
      setDither() {},
      setBlendMode() {},
      setShader() {},
      setColorFilter() {},
      setImageFilter() {},
      setPathEffect() {},
      setStrokeJoin() {},
      setStrokeCap() {},
      setStrokeMiter() {},
      setColor(c) {
        const argb = toColor(c);
        if (argb != null) { state.color = argb; state.alpha = (argb >>> 24) / 255; }
      },
      getAlphaf: () => state.alpha,
      setAlphaf(a) { state.alpha = Math.max(0, Math.min(1, Number(a) || 0)); },
      setStyle(s) { state.style = s === 1 || s === 'stroke' ? 'stroke' : 'fill'; },
      setStrokeWidth(w) { state.strokeWidth = Number(w) || 0; },
      setMaskFilter(mf) {
        state.blur = mf?.blur ?? 0;
        state.blurStyle = mf?.style ?? 'normal';
      },
      dispose() {},
      _state: state,
    };
    return paint;
  }
  function Recorder() {
    const id = ++serial, shapes = [], paints = [];
    return {
      getId: () => id,
      dispose() {},
      shapes,
      saveGroup() {},
      restoreGroup() {},
      savePaint(props) { paints.push({...props}); },
      restorePaint() { paints.pop(); },
      materializePaint() {},
      pushBlurMaskFilter({blur, style = 'normal'}) {
        if (!globalThis.__petasosSkiaCircles || !paints.length) p.omit('Skia.BlurMask');
        else Object.assign(paints[paints.length - 1], {blur, blurStyle: style});
      },
      drawCircle(props) { shapes.push({props, paints: paints.slice()}); },
    };
  }
  function PictureRecorder() {
    let shapes = [];
    const canvas = {
      save() {},
      restore() {},
      saveLayer() {},
      drawCircle(cx, cy, r, paint) {
        const st = paint?._state ?? {};
        const rgb = (st.color ?? 0xff000000) & 0x00ffffff;
        const color = ((Math.round((st.alpha ?? 1) * 255) << 24) | rgb) >>> 0;
        shapes.push({
          props: {cx, cy, r},
          paints: [{
            color,
            style: st.style ?? 'fill',
            strokeWidth: st.strokeWidth ?? 1,
            opacity: 1,
            ...(st.blur > 0 && {blur: st.blur, blurStyle: st.blurStyle ?? 'normal'}),
          }],
        });
      },
    };
    return {
      beginRecording() { shapes = []; return canvas; },
      finishRecordingAsPicture() { return {shapes, dispose() {}}; },
      dispose() {},
    };
  }
  p.modules.RNSkiaModule = {install() {
    globalThis.SkiaApi = {
      Recorder,
      PictureRecorder,
      Paint: makePaint,
      Color: colorFloats,
      MaskFilter: {
        MakeBlur(style, blur) {
          const name = style === 0 || style === 'normal' ? 'normal' : String(style);
          return {blur: Number(blur) || 0, style: name, dispose() {}};
        },
      },
      // The library binds these factories eagerly, even for shape-only canvases.
      Typeface: {MakeFreeTypeFaceFromData: () => p.unsupported('Skia.Typeface')},
      Image: {MakeImageFromEncoded: () => p.unsupported('Skia.Image')},
      AnimatedImage: {MakeAnimatedImageFromEncoded: () => p.unsupported('Skia.AnimatedImage')},
      SVG: {MakeFromData: () => p.unsupported('Skia.SVG')},
      RuntimeEffect: {Make() { p.omit('Skia.RuntimeEffect'); return null; }},
    };
    globalThis.SkiaViewApi = {
      setJsiProperty(id, key, value) {
        if (key !== 'recorder' && key !== 'picture') p.unsupported('Skia.' + key);
        if (value) recordings.set(String(id), value.shapes ?? []);
        else recordings.delete(String(id));
      },
      requestRedraw() {},
      // Reanimated calls this on its UI runtime. Capture reads the current shared
      // values directly, so the UI thread never needs to mutate the JS recording.
      applyUpdates: Object.assign(function applyUpdates() {}, {
        __workletHash: 310790426501, __closure: {}, __initData: {code: '(function applyUpdates(){})'},
      }),
    };
    return true;
  }};
  p.draws.SkiaPictureView = f => {
    const shapes = recordings.get(String(p.view.props(f).nativeID)) ?? [];
    return shapes.map(({props, paints}) => {
      const r = read(props.r), c = read(props.c);
      const cx = read(props.cx) ?? c?.x ?? 0, cy = read(props.cy) ?? c?.y ?? 0;
      let alpha = 1, fill = 0xff000000, style, width, blur, blurStyle = 'normal';
      for (const paint of paints) {
        if (paint.blur != null) {
          blur = read(paint.blur);
          blurStyle = read(paint.blurStyle) ?? 'normal';
        }
        style = read(paint.style) ?? style;
        width = read(paint.strokeWidth) ?? width;
        alpha *= read(paint.opacity) ?? 1;
        if (paint.color != null) fill = toColor(read(paint.color)) ?? fill;
      }
      if (blur != null && (blurStyle !== 'normal' || !globalThis.__petasosSkiaCircles)) {
        p.omit('Skia.BlurMask');
        blur = 0;
      }
      const color = style === 'stroke'
        ? {stroke: fill, strokeOpacity: 1, width: width ?? 1, cap: 0, join: 0, miter: 4}
        : {fill, fillOpacity: 1};
      if (globalThis.__petasosSkiaCircles) return {circle: true, cx, cy, r, blur: blur ?? 0, alpha, ...color};
      // Previously published hosts accept SVG paths only.
      return {path: p.svg.ellipse(cx, cy, r, r), alpha, ...color};
    });
  };
})();
