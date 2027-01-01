// React Native Skia 2.14 on-screen recorder. Keep shared values live until capture.
(() => {
  const p = globalThis.__petasos;
  const recordings = new Map();
  p.releaseSkiaView = id => recordings.delete(String(id));
  let serial = 0;
  const read = v => v?.value ?? v;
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
        if (!globalThis.__petasosSkiaCircles || style !== 'normal' || !paints.length) p.omit('Skia.BlurMask');
        else paints[paints.length - 1].blur = blur;
      },
      drawCircle(props) { shapes.push({props, paints: paints.slice()}); },
    };
  }
  p.modules.RNSkiaModule = {install() {
    globalThis.SkiaApi = {
      Recorder,
      // The library binds these factories eagerly, even for shape-only canvases.
      Typeface: {MakeFreeTypeFaceFromData: () => p.unsupported('Skia.Typeface')},
      Image: {MakeImageFromEncoded: () => p.unsupported('Skia.Image')},
      AnimatedImage: {MakeAnimatedImageFromEncoded: () => p.unsupported('Skia.AnimatedImage')},
      SVG: {MakeFromData: () => p.unsupported('Skia.SVG')},
      RuntimeEffect: {Make() { p.omit('Skia.RuntimeEffect'); return null; }},
    };
    globalThis.SkiaViewApi = {
      setJsiProperty(id, key, value) {
        if (key !== 'recorder') p.unsupported('Skia.' + key);
        if (value) recordings.set(String(id), value.shapes);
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
      let alpha = 1, fill = 0xff000000, style, width, blur;
      for (const paint of paints) {
        blur = read(paint.blur) ?? blur;
        style = read(paint.style) ?? style;
        width = read(paint.strokeWidth) ?? width;
        alpha *= read(paint.opacity) ?? 1;
        if (paint.color != null) fill = p.svg.parseColor(read(paint.color)) ?? fill;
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
