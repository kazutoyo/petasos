// react-native-svg. What is left out below is only a difference in the picture.
(() => {
  const p = globalThis.__petasos, {modules, view, draws, box} = p, ios = globalThis.__petasosConfig.platform === 'ios';
  const nothing = names => Object.fromEntries(names.map(name => [name, () => {}]));
  const unsupported = (module, names) => Object.fromEntries(names.map(name => [name, () => p.unsupported(`${module}.${name}`)]));
  modules.RNSVGSoundModule = nothing(['playTouchSound']);
  modules.RNSVGSvgViewModule = unsupported('RNSVGSvgViewModule', ['toDataURL']);
  modules.RNSVGRenderableModule = unsupported('RNSVGRenderableModule', ['isPointInFill', 'isPointInStroke', 'getTotalLength', 'getPointAtLength', 'getBBox', 'getCTM', 'getScreenCTM', 'getRawResource']);
  const size = f => { const {width, height} = view.rect(f); return {width, height, rect: [0, 0, width, height]}; };

  for (const name of ['SvgView', 'SvgViewAndroid', 'Circle', 'ClipPath', 'Defs', 'Ellipse', 'FeBlend', 'FeColorMatrix', 'FeComposite', 'FeFlood', 'FeGaussianBlur', 'FeMerge', 'FeOffset', 'Filter', 'Group', 'Image', 'Line', 'LinearGradient', 'Marker', 'Mask', 'Path', 'Pattern', 'RadialGradient', 'Rect', 'Symbol', 'TSpan', 'Text', 'TextPath', 'Use']) p.plain.add('RNSVG' + name);
  const number = (v, whole = 0) => (typeof v === 'string' && v.endsWith('%') ? parseFloat(v) / 100 * whole : Number(v ?? 0) || 0);
  const ellipse = (cx, cy, rx, ry) => (rx > 0 && ry > 0 ? `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z` : '');
  const shapes = {
    RNSVGPath: a => a.d,
    RNSVGCircle: (a, w, h) => { const r = number(a.r, Math.hypot(w, h) / Math.SQRT2); return ellipse(number(a.cx, w), number(a.cy, h), r, r); },
    RNSVGEllipse: (a, w, h) => ellipse(number(a.cx, w), number(a.cy, h), number(a.rx, w), number(a.ry, h)),
    RNSVGLine: (a, w, h) => `M${number(a.x1, w)} ${number(a.y1, h)}L${number(a.x2, w)} ${number(a.y2, h)}`,
    RNSVGRect: (a, w, h) => box(number(a.x, w), number(a.y, h), number(a.width, w), number(a.height, h), number(a.rx ?? a.ry, w)),
  };
  const INHERITED = ['fill', 'fillOpacity', 'fillRule', 'stroke', 'strokeOpacity', 'strokeWidth', 'strokeLinecap', 'strokeLinejoin', 'strokeDasharray', 'strokeDashoffset', 'strokeMiterlimit', 'color'];
  const multiply = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  const NAMED_COLORS = Object.assign(Object.create(null), {
    black: 0xff000000, white: 0xffffffff, red: 0xffff0000, green: 0xff008000, blue: 0xff0000ff,
    yellow: 0xffffff00, cyan: 0xff00ffff, magenta: 0xffff00ff, gray: 0xff808080, grey: 0xff808080,
    orange: 0xffffa500, purple: 0xff800080, silver: 0xffc0c0c0, transparent: 0,
  });
  const DEC = '([+-]?(?:\\d+\\.?\\d*|\\.\\d+))(%?)';
  const RGB_RE = new RegExp(`^rgba?\\(\\s*${DEC}\\s*[,\\s]\\s*${DEC}\\s*[,\\s]\\s*${DEC}(?:\\s*[,/]\\s*${DEC})?\\s*\\)$`);
  function parseColor(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value >>> 0;
    if (typeof value !== 'string') return null;
    const s = value.trim().toLowerCase();
    if (!s || s === 'none') return null;
    if (Object.hasOwn(NAMED_COLORS, s)) return NAMED_COLORS[s];
    const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.exec(s)?.[1];
    if (hex) {
      const rgba = hex.length < 5 ? hex.replace(/./g, '$&$&') : hex;
      return parseInt((rgba.slice(6) || 'ff') + rgba.slice(0, 6), 16) >>> 0;
    }
    const rgb = RGB_RE.exec(s);
    if (rgb) {
      const ch = (num, pct) => {
        const n = Number(num);
        if (!Number.isFinite(n)) return null;
        return Math.max(0, Math.min(255, Math.round(pct ? (n * 255) / 100 : n)));
      };
      const r = ch(rgb[1], rgb[2]), g = ch(rgb[3], rgb[4]), b = ch(rgb[5], rgb[6]);
      if (r == null || g == null || b == null) return null;
      let a = 255;
      if (rgb[7] !== undefined) {
        const rawA = Number(rgb[7]);
        if (!Number.isFinite(rawA)) return null;
        const unit = rgb[8] ? rawA / 100 : rawA;
        a = Math.max(0, Math.min(255, Math.round(unit * 255)));
      }
      return (((a << 24) | (r << 16) | (g << 8) | b) >>> 0);
    }
    return null;
  }
  p.svg = {ellipse, parseColor};
  const opacity = v => {
    if (typeof v === 'number') return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
    if (typeof v === 'string') {
      const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(%?)$/.exec(v.trim());
      if (m) {
        const n = Number(m[1]) / (m[2] ? 100 : 1);
        if (Number.isFinite(n)) return Math.max(0, Math.min(1, n));
      }
    }
    return 1;
  };
  const finite = (v, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  // Gradients live in Defs. The prebuilt host cannot clip a shader to an arbitrary path, so
  // path fills use the gradient's midpoint color; circular radial fills are approximated with rings.
  const mixChannel = (a, b, t, shift) => Math.round((a >>> shift & 255) + (((b >>> shift & 255) - (a >>> shift & 255)) * t));
  const mixColor = (a, b, t) => ((mixChannel(a, b, t, 24) << 24) | (mixChannel(a, b, t, 16) << 16) | (mixChannel(a, b, t, 8) << 8) | mixChannel(a, b, t, 0)) >>> 0;
  function stopsOf(def) {
    const flat = Array.isArray(def?.gradient) ? def.gradient : [], stops = [];
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const offset = finite(flat[i], NaN), color = Number(flat[i + 1]) >>> 0;
      if (Number.isFinite(offset)) stops.push({offset: Math.max(0, Math.min(1, offset)), color});
    }
    return stops.sort((a, b) => a.offset - b.offset);
  }
  function sampleStops(stops, at) {
    if (!stops.length) return null;
    if (at <= stops[0].offset) return stops[0].color;
    for (let i = 1; i < stops.length; i++) {
      if (at <= stops[i].offset) {
        const before = stops[i - 1], after = stops[i], span = after.offset - before.offset;
        return span <= 0 ? after.color : mixColor(before.color, after.color, (at - before.offset) / span);
      }
    }
    return stops[stops.length - 1].color;
  }
  const gradientFor = (brush, defs) => {
    const def = typeof brush?.brushRef === 'string' ? defs?.[brush.brushRef] : null;
    if (!def) return null;
    const stops = stopsOf(def);
    if (!stops.length) return null;
    return {def, stops, midpoint: sampleStops(stops, 0.5)};
  };
  const paint = (brush, color, defs) => {
    if (typeof brush === 'string' && brush.trim().toLowerCase() === 'currentcolor') return {color: parseColor(color)};
    if (typeof brush === 'number' || typeof brush === 'string') return {color: parseColor(brush)};
    if (brush?.type === 2) return {color: parseColor(color)};
    if (brush?.type === 0) return {color: parseColor(brush.payload)};
    if (brush?.type === 1) {
      const gradient = gradientFor(brush, defs);
      return gradient ? {color: gradient.midpoint, gradient} : {color: null};
    }
    return {color: null};
  };
  function radialCircleOps(props, gradient, matrix, alpha, w, h, fillOpacity) {
    const r = number(props.r, Math.hypot(w, h) / Math.SQRT2), cx = number(props.cx, w), cy = number(props.cy, h);
    if (!(r > 0)) return [];
    const def = gradient.def, userSpace = Number(def.gradientUnits) === 1;
    const left = cx - r, top = cy - r;
    const gx = userSpace ? number(def.cx, w) : left + number(def.cx, r * 2);
    const gy = userSpace ? number(def.cy, h) : top + number(def.cy, r * 2);
    const grx = userSpace ? number(def.rx ?? def.r, Math.hypot(w, h) / Math.SQRT2) : number(def.rx ?? def.r, r * 2);
    const gry = userSpace ? number(def.ry ?? def.rx ?? def.r, Math.hypot(w, h) / Math.SQRT2) : number(def.ry ?? def.rx ?? def.r, r * 2);
    if (!(grx > 0) || !(gry > 0)) return [];
    // When the gradient ellipse does not match the source circle, fall back to the midpoint fill so we never paint outside it.
    const matchesCircle = Math.abs(gx - cx) <= 1e-3 && Math.abs(gy - cy) <= 1e-3 && Math.abs(grx - r) <= 1e-3 && Math.abs(gry - r) <= 1e-3;
    if (!matchesCircle) {
      return (gradient.midpoint >>> 24) > 0
        ? [{path: ellipse(cx, cy, r, r), matrix, alpha, fill: gradient.midpoint, fillOpacity}]
        : [];
    }
    const rings = [], count = 28;
    for (let i = 0; i < count - 1; i++) {
      const outer = 1 - i / (count - 1), inner = 1 - (i + 1) / (count - 1);
      const sampled = sampleStops(gradient.stops, outer);
      if ((sampled >>> 24) === 0) continue;
      const outerPath = ellipse(gx, gy, grx * outer, gry * outer);
      const innerPath = inner > 0 ? ellipse(gx, gy, grx * inner, gry * inner) : '';
      if (outerPath) rings.push({path: outerPath + innerPath, matrix, alpha, fill: sampled, fillOpacity, ...(innerPath && {evenOdd: true})});
    }
    return rings;
  }
  function strokeProps(own, stroke, w) {
    const {strokeDasharray: dash} = own;
    const out = {stroke, strokeOpacity: opacity(own.strokeOpacity), width: number(own.strokeWidth ?? 1, w), cap: own.strokeLinecap ?? 0, join: own.strokeLinejoin ?? 0, miter: own.strokeMiterlimit ?? 4};
    if (dash?.length) Object.assign(out, {dash: dash.map(d => number(d, w)), dashOffset: finite(own.strokeDashoffset, 0)});
    return out;
  }
  function shape(f, inherited, matrix, alpha, w, h, out, defs) {
    const props = view.props(f), own = {...inherited};
    if (props.display === 'none') return;
    for (const name of INHERITED) if (props.propList?.includes(name) || (name === 'color' && props.color != null)) own[name] = props[name];
    if (props.matrix) matrix = multiply(matrix, props.matrix);
    alpha *= props.opacity ?? 1;
    const path = shapes[f.type]?.(props, w, h);
    if (path) {
      const fillPaint = paint(own.fill, own.color, defs), strokePaint = paint(own.stroke, own.color, defs);
      const fill = fillPaint.color, stroke = strokePaint.color, fillOpacity = opacity(own.fillOpacity);
      if (f.type === 'RNSVGCircle' && fillPaint.gradient?.def?.type === 'RNSVGRadialGradient') {
        out.push(...radialCircleOps(props, fillPaint.gradient, matrix, alpha, w, h, fillOpacity));
        if (stroke != null) out.push({path, matrix, alpha, ...strokeProps(own, stroke, w)});
      } else {
        const op = {path, matrix, alpha, evenOdd: Number(own.fillRule === 0)};
        if (fill != null) Object.assign(op, {fill, fillOpacity});
        if (stroke != null) Object.assign(op, strokeProps(own, stroke, w));
        if (fill != null || stroke != null) out.push(op);
      }
    }
    if (f.type === 'RNSVGGroup') for (const child of view.children(f)) shape(child, own, matrix, alpha, w, h, out, defs);
  }
  draws[ios ? 'RNSVGSvgView' : 'RNSVGSvgViewAndroid'] = f => {
    const props = view.props(f), {width, height} = size(f), out = [];
    let matrix = [1, 0, 0, 1, 0, 0], w = width, h = height;
    if (props.vbWidth > 0 && props.vbHeight > 0) {
      const {align = 'xMidYMid', minX = 0, minY = 0} = props;
      [w, h] = [props.vbWidth, props.vbHeight];
      let sx = width / w, sy = height / h;
      if (align !== 'none') sx = sy = props.meetOrSlice === 1 ? Math.max(sx, sy) : Math.min(sx, sy);
      const place = (at, room) => (at === 'Min' ? 0 : at === 'Max' ? room : room / 2);
      matrix = [sx, 0, 0, sy, place(align.slice(1, 4), width - w * sx) - minX * sx, place(align.slice(5, 8), height - h * sy) - minY * sy];
    }
    const defs = Object.create(null);
    const collect = node => {
      const a = view.props(node);
      if ((node.type === 'RNSVGLinearGradient' || node.type === 'RNSVGRadialGradient') && typeof a.name === 'string') defs[a.name] = {...a, type: node.type};
      for (const child of view.children(node)) collect(child);
    };
    for (const child of view.children(f)) collect(child);
    const start = {fill: 0xff000000, color: parseColor(props.color) ?? 0xff000000};
    for (const child of view.children(f)) shape(child, start, matrix, 1, w, h, out, defs);
    return out;
  };
})();
