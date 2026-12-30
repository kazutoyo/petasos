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
  // ponytail: fills with gradients and patterns, clip paths, masks, text and filters are left out.
  const paint = (brush, color) => {
    if (typeof brush === 'string' && brush.trim().toLowerCase() === 'currentcolor') return parseColor(color);
    if (typeof brush === 'number' || typeof brush === 'string') return parseColor(brush);
    if (brush?.type === 2) return parseColor(color);
    if (brush?.type === 0) return parseColor(brush.payload);
    return null;
  };
  function shape(f, inherited, matrix, alpha, w, h, out) {
    const props = view.props(f), own = {...inherited};
    if (props.display === 'none') return;
    for (const name of INHERITED) if (props.propList?.includes(name) || (name === 'color' && props.color != null)) own[name] = props[name];
    if (props.matrix) matrix = multiply(matrix, props.matrix);
    alpha *= props.opacity ?? 1;
    const path = shapes[f.type]?.(props, w, h);
    if (path) {
      const fill = paint(own.fill, own.color), stroke = paint(own.stroke, own.color), {strokeDasharray: dash} = own;
      const op = {path, matrix, alpha, evenOdd: Number(own.fillRule === 0)};
      if (fill != null) Object.assign(op, {fill, fillOpacity: opacity(own.fillOpacity)});
      if (stroke != null) Object.assign(op, {stroke, strokeOpacity: opacity(own.strokeOpacity), width: number(own.strokeWidth ?? 1, w), cap: own.strokeLinecap ?? 0, join: own.strokeLinejoin ?? 0, miter: own.strokeMiterlimit ?? 4});
      if (dash?.length) Object.assign(op, {dash: dash.map(d => number(d, w)), dashOffset: finite(own.strokeDashoffset, 0)});
      if (fill != null || stroke != null) out.push(op);
    }
    if (f.type === 'RNSVGGroup') for (const child of view.children(f)) shape(child, own, matrix, alpha, w, h, out);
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
    const start = {fill: 0xff000000, color: parseColor(props.color) ?? 0xff000000};
    for (const child of view.children(f)) shape(child, start, matrix, 1, w, h, out);
    return out;
  };
})();
