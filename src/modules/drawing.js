// The native half of image, gradient, blur and SVG views: what they draw, and the events of images.
(() => {
  const p = globalThis.__petasos, {view, views, draws} = p, ios = globalThis.__petasosConfig.platform === 'ios';
  const size = f => { const {width, height} = view.rect(f); return {width, height, rect: [0, 0, width, height]}; };

  // --- Images. React Native's own are drawn by the host once their address is registered. ---
  const loaded = new Map(); // address -> {size}
  const inFlight = new Map(); // `${uri}\0${headersKey}` -> {waiting: Set<fn>, cancel?: fn}
  const headersKey = headers => {
    const entries = Object.entries(headers ?? {});
    if (!entries.length) return '';
    return JSON.stringify(entries.map(([k, v]) => [k.toLowerCase(), String(v)]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  };
  function load(source, done) {
    const {uri, headers} = source, known = loaded.get(uri);
    if (known) { done(known.size); return () => {}; }
    if (typeof uri !== 'string' || !uri) { done(null); return () => {}; }
    if (uri.startsWith('sf:')) { done({width: 1, height: 1}); return () => {}; }
    if (uri.startsWith('data:')) {
      const comma = uri.indexOf(',');
      const found = comma >= 0 ? p.addImage(uri, uri.slice(comma + 1)) : null;
      if (found) loaded.set(uri, {size: found});
      done(found);
      return () => {};
    }
    if (!/^https?:/.test(uri)) {
      const found = p.imageSize(uri);
      if (found) loaded.set(uri, {size: found});
      done(found);
      return () => {};
    }
    const key = `${uri}\0${headersKey(headers)}`;
    let entry = inFlight.get(key);
    if (!entry) {
      entry = {waiting: new Set(), cancel: null};
      inFlight.set(key, entry);
      entry.cancel = p.fetchImage(uri, headers, ({error, status, body, file, canceled}) => {
        if (inFlight.get(key) === entry) inFlight.delete(key);
        const found = !error && status < 400 && (body || file) ? p.addImage(uri, body, file) : null;
        // A failed address is asked for again next time.
        if (found) loaded.set(uri, {size: found});
        const waiters = [...entry.waiting];
        entry.waiting.clear();
        waiters.forEach(run => run(found, !!canceled));
      });
    }
    entry.waiting.add(done);
    return () => {
      if (!entry.waiting.delete(done)) return;
      done(null, true);
      if (!entry.waiting.size) {
        if (inFlight.get(key) === entry) inFlight.delete(key);
        entry.cancel?.();
      }
    };
  }
  const pendingPrefetches = new Map(); // Android requestId -> cancelConsumer
  const loadPromise = (uri, headers, requestId) => new Promise((resolve, reject) => {
    let cancel, settled = false;
    const done = (found, canceled) => {
      settled = true;
      if (requestId != null && pendingPrefetches.get(requestId) === cancel) pendingPrefetches.delete(requestId);
      if (found) resolve(found);
      else reject(new Error(canceled ? `Image request aborted: ${String(uri)}` : `Could not load image: ${String(uri)}`));
    };
    cancel = load({uri, headers}, done);
    if (requestId != null && !settled) pendingPrefetches.set(requestId, cancel);
  });
  p.modules.ImageLoader = {
    getConstants: () => ({}),
    getSize: uri => loadPromise(uri).then(found => (ios ? [found.width, found.height] : {width: found.width, height: found.height})),
    getSizeWithHeaders: (uri, headers) => loadPromise(uri, headers).then(found => ({width: found.width, height: found.height})),
    prefetchImage: (uri, requestId) => loadPromise(uri, undefined, ios ? undefined : requestId).then(() => true),
    ...(ios ? {prefetchImageWithMetadata: uri => loadPromise(uri).then(() => true)} : {
      abortRequest(requestId) {
        const cancel = pendingPrefetches.get(requestId);
        pendingPrefetches.delete(requestId);
        cancel?.();
      },
    }),
    queryCache: uris => Promise.resolve(Object.fromEntries(
      (Array.isArray(uris) ? uris : []).filter(uri => loaded.get(uri)?.size).map(uri => [uri, 'memory']),
    )),
  };
  const sourceOf = value => { const s = Array.isArray(value) ? value[0] : value; return typeof s === 'string' ? {uri: s} : s?.uri ? s : null; };
  const shown = new Map(); // view tag -> address it shows
  function image(f, source, tell) {
    const tag = view.tag(f);
    if (shown.get(tag) === source?.uri) return false;
    shown.set(tag, source?.uri);
    if (!source) return false;
    tell('loadStart', {});
    load(source, found => {
      const now = view.find(tag);
      if (now && shown.get(tag) === source.uri) tell(found ? 'load' : 'error', found, now);
    });
    return true;
  }
  views.RCTImageView = f => {
    const source = sourceOf(view.props(f).source ?? view.props(f).src);
    return image(f, source, (type, found, now = f) => {
      const payload = type === 'load' ? {source: {uri: source.uri, url: source.uri, ...found}} : type === 'error' ? {error: 'the image could not be loaded'} : {};
      view.emit(now, type, payload);
      if (type !== 'loadStart') view.emit(now, 'loadEnd', {});
    });
  };
  // ponytail: expo-image shows an image at once instead of fading it in, and ignores `placeholder` and `contentPosition`.
  const EXPO_IMAGE = 'ViewManagerAdapter_ExpoImage';
  views[EXPO_IMAGE] = f => {
    const source = sourceOf(view.props(f).source);
    return image(f, source, (type, found, now = f) => view.emit(now, type,
      type === 'load' ? {cacheType: 'none', source: {url: source.uri, ...found, mediaType: null, isAnimated: false}} : type === 'error' ? {error: 'the image could not be loaded'} : {}));
  };
  draws[EXPO_IMAGE] = f => {
    const {source, contentFit = 'cover', tintColor, blurRadius} = view.props(f), uri = sourceOf(source)?.uri;
    if (!uri) return null;
    const {width, height, rect} = size(f), symbol = uri.startsWith('sf:');
    return [{image: symbol ? `${uri}:${Math.min(width, height)}:0` : uri, rect, fit: contentFit, ...(tintColor != null && {tint: tintColor}), ...(blurRadius > 0 && {blur: blurRadius})}];
  };

  // expo-symbols. UIKit's font weights; a symbol without a tint has the system blue.
  // ponytail: one color for every `type`, no `scale`, no effects, and the `resizeMode`s that only place a symbol fit it instead.
  const WEIGHTS = {ultraLight: -0.8, thin: -0.6, light: -0.4, medium: 0.23, semibold: 0.3, bold: 0.4, heavy: 0.56, black: 0.62};
  draws.ViewManagerAdapter_SymbolModule = f => {
    const {name, weight, tint, resizeMode} = view.props(f), {width, height, rect} = size(f);
    return name ? [{image: `sf:${name}:${Math.min(width, height)}:${WEIGHTS[weight] ?? 0}`, rect, fit: {scaleToFill: 'fill', scaleAspectFill: 'cover'}[resizeMode] ?? 'contain', tint: tint ?? 0xff0088ff}] : null;
  };

  // --- expo-linear-gradient and expo-blur ---
  draws.ViewManagerAdapter_ExpoLinearGradient = f => {
    const {colors, locations, startPoint = [0.5, 0], endPoint = [0.5, 1]} = view.props(f), {width, height, rect} = size(f);
    return [{gradient: colors, ...(locations && {stops: locations}), line: [startPoint[0] * width, startPoint[1] * height, endPoint[0] * width, endPoint[1] * height], rect}];
  };
  const box = p.box = (x, y, w, h, r = 0) => { r = Math.min(r, w / 2, h / 2); return `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`; };

  // --- Text for draw operations ---
  // A private surface lets Yoga measure a real paragraph, without adding anything to the app tree.
  // Reuse the driver's NativeFantomCxx instance. A second instance starts allocating surface IDs at 1 again.
  const fabric = globalThis.nativeFabricUIManager;
  let surface, tag = 0;
  const sizes = new Map();
  const measure = p.measure = (text, size, weight = 400) => {
    const key = [size, weight, text].join('/');
    if (sizes.has(key)) return sizes.get(key);
    // Keep intrinsic widths above the viewport observable when searching for line breaks.
    surface ??= p.fantom.startSurface(1000000, p.device.height, p.device.scale, 1, 0, 0);
    const node = fabric.createNode(tag -= 2, 'RCTText', surface, {position: 'absolute', fontSize: size, fontWeight: String(weight)}, {});
    fabric.appendChild(node, fabric.createNode(tag -= 2, 'RCTRawText', surface, {text}, {}));
    const set = fabric.createChildSet(surface);
    fabric.appendChildToSet(set, node);
    fabric.completeRoot(surface, set);
    const [, , width, height] = fabric.getBoundingClientRect(node, true);
    p.fantom.takeMountingManagerLogs(surface);
    const result = {width, height};
    sizes.set(key, result);
    return result;
  };
  // Breaks at whitespace, then at code points.
  // ponytail: no language-specific line breaking or grapheme segmentation.
  p.lines = (text, size, weight, maxW, limit) => {
    const metrics = line => measure(line, size, weight);
    const lines = [], lineHeight = metrics('M').height;
    let width = 0;
    paragraphs: for (const part of text.split(/\r?\n/)) {
      const chars = [...part];
      let start = 0;
      do {
        if (lines.length === limit) {
          if (ios) {
            const tail = [...lines.pop()];
            while (tail.length && metrics(tail.join('') + '…').width > maxW) tail.pop();
            const last = tail.join('').trimEnd() + '…';
            width = Math.max(width, Math.min(maxW, metrics(last).width));
            lines.push(last);
          }
          break paragraphs;
        }
        const slice = n => chars.slice(start, n).join('');
        let end = chars.length;
        // Bound probes by the length of a line, even for a long unbroken string.
        let hi = Math.min(end, start + 64);
        while (hi < end && metrics(slice(hi)).width <= maxW) hi = Math.min(end, start + 2 * (hi - start));
        if (metrics(slice(hi)).width > maxW) {
          let lo = start + 1;
          hi--;
          while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            if (metrics(slice(mid)).width <= maxW) lo = mid;
            else hi = mid - 1;
          }
          end = lo;
          if (!/\s/.test(chars[end])) {
            let word = end;
            while (word > start && !/\s/.test(chars[word - 1])) word--;
            if (word > start) end = word;
          }
        }
        const line = end === chars.length ? slice(end) : slice(end).trimEnd();
        width = Math.max(width, Math.min(maxW, metrics(line).width));
        lines.push(line);
        start = end;
        while (start < chars.length && /\s/.test(chars[start])) start++;
      } while (start < chars.length);
    }
    return {lines, width, lineHeight};
  };
  // One line of text. Drawing.inc centers it in its box, so `left` gives it a box of its own width.
  p.label = (text, size, color, [x, y, w, h], {weight = 400, left} = {}) => ({text, size, weight, color, rect: [x, y, left ? Math.ceil(measure(text, size, weight).width) : w, h]});

  // ponytail: one tint for each family of UIKit materials. They were not measured on a device.
  draws.ViewManagerAdapter_ExpoBlur = draws.ViewManagerAdapter_ExpoBlur_ExpoBlurView = f => {
    const {tint = 'default', intensity = 50} = view.props(f), {width, height} = size(f);
    return [{path: box(0, 0, width, height), backdrop: intensity / 4, fill: /dark/i.test(tint) ? 0xbf191919 : 0x99f5f5f5, fillOpacity: intensity / 100}];
  };

  // Only the material behind the children is missing.
  p.plain.add('ViewManagerAdapter_ExpoGlassEffect_GlassView').add('ViewManagerAdapter_ExpoGlassEffect_GlassContainer');

  // --- react-native-svg. What is left out below is only a difference in the picture. ---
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
  // ponytail: fills with gradients and patterns, clip paths, masks, text and filters are left out.
  const paint = (brush, color) => (typeof brush === 'number' ? brush : brush?.type === 2 ? color : brush?.type === 0 && typeof brush.payload === 'number' ? brush.payload : null);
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
      if (fill != null) Object.assign(op, {fill, fillOpacity: own.fillOpacity ?? 1});
      if (stroke != null) Object.assign(op, {stroke, strokeOpacity: own.strokeOpacity ?? 1, width: number(own.strokeWidth ?? 1, w), cap: own.strokeLinecap ?? 0, join: own.strokeLinejoin ?? 0, miter: own.strokeMiterlimit ?? 4});
      if (dash?.length) Object.assign(op, {dash: dash.map(d => number(d, w)), dashOffset: own.strokeDashoffset ?? 0});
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
    const start = {fill: 0xff000000, color: props.color ?? 0xff000000};
    for (const child of view.children(f)) shape(child, start, matrix, 1, w, h, out);
    return out;
  };
})();
