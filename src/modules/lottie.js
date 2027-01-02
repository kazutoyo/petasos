// lottie-react-native 7.5.3: the native half of LottieAnimationView. The timing and events follow the view's
// virtual clock. Drawing covers shape layers, groups, paths, ellipses, rectangles, transforms, keyframes and
// embedded image layers; anything outside that subset is named in the report instead of failing the test.
(() => {
  const p = globalThis.__petasos, {view, views, draws, commands} = p, ios = globalThis.__petasosConfig.platform === 'ios';
  const TYPE = 'LottieAnimationView', states = new WeakMap(), active = new Set();
  (p.animationSources ??= []).push(() => {
    for (const s of active) {
      const f = view.find(s.tag);
      if (!s.playing || f?.stateNode.canonical !== s.key || states.get(s.key) !== s) active.delete(s);
    }
    return {count: active.size, nextInMs: active.size > 0 ? p.frame : null};
  });
  const event = (top, registrationName) => [top, {registrationName}];
  p.registerNativeView(TYPE, {
    Manager: 'LottieAnimationViewManager',
    NativeProps: Object.fromEntries([
      'resizeMode', 'renderMode', 'sourceName', 'sourceJson', 'sourceURL', 'sourceDotLottieURI', 'imageAssetsFolder',
      'progress', 'speed', 'loop', 'autoPlay', 'enableMergePathsAndroidForKitKatAndAbove', 'applyOpacityToLayersAndroid',
      'enableSafeModeAndroid', 'hardwareAccelerationAndroid', 'cacheComposition', 'colorFilters', 'dummy',
      'textFiltersAndroid', 'textFiltersIOS', 'onAnimationFinish', 'onAnimationFailure', 'onAnimationLoaded',
    ].map(name => [name, 'Dynamic'])),
    directEventTypes: Object.fromEntries([
      event('topAnimationFinish', 'onAnimationFinish'),
      event('topAnimationFailure', 'onAnimationFailure'),
      event('topAnimationLoaded', 'onAnimationLoaded'),
    ]),
  });
  const IDENTITY = [1, 0, 0, 1, 0, 0];
  const omit = name => p.omit(`LottieAnimationView ${name}`);
  const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const first = value => Array.isArray(value) ? first(value[0]) : finite(value, 0);
  const clamp01 = value => Math.max(0, Math.min(1, value));
  const number = (value, digits = 4) => {
    const n = Number(finite(value).toFixed(digits));
    return Object.is(n, -0) ? 0 : n;
  };

  // Interpolating plain objects also covers Lottie path records ({v,i,o,c}) whose arrays have the same length.
  function mix(a, b, t) {
    if (Array.isArray(a) && Array.isArray(b)) {
      const out = [];
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const av = a[Math.min(i, a.length - 1)], bv = b[Math.min(i, b.length - 1)];
        out.push(mix(av, bv, t));
      }
      return out;
    }
    if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * t;
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      const out = {};
      for (const key of Object.keys(a)) if (key in b) out[key] = mix(a[key], b[key], t);
      return out;
    }
    return t < 1 ? a : b;
  }

  function cubic(x1, y1, x2, y2, x) {
    x1 = clamp01(x1); x2 = clamp01(x2); x = clamp01(x);
    if (x === 0 || x === 1 || (x1 === y1 && x2 === y2)) return x;
    const at = t => ((3 * (1 - t) ** 2 * t * x1) + (3 * (1 - t) * t ** 2 * x2) + t ** 3);
    const value = t => ((3 * (1 - t) ** 2 * t * y1) + (3 * (1 - t) * t ** 2 * y2) + t ** 3);
    let lo = 0, hi = 1, t = x;
    for (let i = 0; i < 24; i++) {
      const now = at(t);
      if (Math.abs(now - x) < 1e-5) break;
      if (now < x) lo = t; else hi = t;
      t = (lo + hi) / 2;
    }
    return value(t);
  }

  function keyframes(prop) {
    const k = prop?.k;
    return Array.isArray(k) && k.length && k[0] && typeof k[0] === 'object' && 't' in k[0];
  }

  function sample(prop, frame, fallback) {
    if (prop == null) return fallback;
    if (!keyframes(prop)) return prop.k !== undefined ? prop.k : prop;
    const keys = prop.k;
    if (!keys.length) return fallback;
    const firstKey = keys[0], firstValue = firstKey.s ?? fallback;
    if (frame <= firstKey.t) return firstValue;
    for (let i = 0; i < keys.length - 1; i++) {
      const from = keys[i], to = keys[i + 1];
      if (frame >= to.t) continue;
      const start = from.s ?? firstValue, end = from.e ?? to.s ?? start;
      if (from.h === 1 || to.t === from.t) return start;
      const x1 = first(from.o?.x ?? 0), y1 = first(from.o?.y ?? 0);
      const x2 = first(from.i?.x ?? 1), y2 = first(from.i?.y ?? 1);
      const linear = clamp01((frame - from.t) / (to.t - from.t));
      return mix(start, end, cubic(x1, y1, x2, y2, linear));
    }
    const last = keys[keys.length - 1];
    return last.s ?? keys[keys.length - 2]?.e ?? firstValue;
  }

  const vector = (value, size, fallback = 0) => {
    const list = Array.isArray(value) ? value : [value];
    return Array.from({length: size}, (_, i) => finite(list[i], Array.isArray(fallback) ? fallback[i] : fallback));
  };
  const multiply = (m, n) => [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
  const translate = (x, y) => [1, 0, 0, 1, x, y];
  const rotate = degrees => {
    const a = degrees * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return [c, s, -s, c, 0, 0];
  };
  const scale = (x, y) => [x, 0, 0, y, 0, 0];

  function transformMatrix(transform, frame) {
    if (!transform) return {matrix: IDENTITY, opacity: 1};
    let x, y;
    if (transform.p && typeof transform.p === 'object' && ('x' in transform.p || 'y' in transform.p) && transform.p.k === undefined) {
      x = finite(sample(transform.p.x, frame, 0));
      y = finite(sample(transform.p.y, frame, 0));
    } else {
      [x = 0, y = 0] = vector(sample(transform.p, frame, [0, 0]), 2);
    }
    const [ax = 0, ay = 0] = vector(sample(transform.a, frame, [0, 0]), 2);
    const [sx = 100, sy = 100] = vector(sample(transform.s, frame, [100, 100]), 2, 100);
    const degrees = finite(sample(transform.r ?? transform.rx, frame, 0));
    let matrix = translate(x, y);
    matrix = multiply(matrix, rotate(degrees));
    matrix = multiply(matrix, scale(sx / 100, sy / 100));
    matrix = multiply(matrix, translate(-ax, -ay));
    return {matrix, opacity: finite(sample(transform.o, frame, 100), 100) / 100};
  }

  function pathFromShape(shape) {
    if (!shape || !Array.isArray(shape.v)) return '';
    const vertices = shape.v, inside = shape.i ?? [], outside = shape.o ?? [], closed = shape.c !== false;
    if (!vertices.length) return '';
    let out = `M${number(vertices[0][0])} ${number(vertices[0][1])}`;
    const count = closed ? vertices.length : vertices.length - 1;
    for (let i = 0; i < count; i++) {
      const next = (i + 1) % vertices.length;
      const a = vertices[i], b = vertices[next];
      const c1 = [a[0] + (outside[i]?.[0] ?? 0), a[1] + (outside[i]?.[1] ?? 0)];
      const c2 = [b[0] + (inside[next]?.[0] ?? 0), b[1] + (inside[next]?.[1] ?? 0)];
      if (!outside[i]?.some(Boolean) && !inside[next]?.some(Boolean)) out += `L${number(b[0])} ${number(b[1])}`;
      else out += `C${number(c1[0])} ${number(c1[1])} ${number(c2[0])} ${number(c2[1])} ${number(b[0])} ${number(b[1])}`;
    }
    return out + (closed ? 'Z' : '');
  }

  const ellipse = (cx, cy, rx, ry) => rx > 0 && ry > 0
    ? `M${number(cx - rx)} ${number(cy)}A${number(rx)} ${number(ry)} 0 1 0 ${number(cx + rx)} ${number(cy)}A${number(rx)} ${number(ry)} 0 1 0 ${number(cx - rx)} ${number(cy)}Z`
    : '';
  function rectangle(x, y, w, h, radius) {
    radius = Math.max(0, Math.min(radius, w / 2, h / 2));
    if (!radius) return `M${number(x)} ${number(y)}H${number(x + w)}V${number(y + h)}H${number(x)}Z`;
    return `M${number(x + radius)} ${number(y)}H${number(x + w - radius)}A${number(radius)} ${number(radius)} 0 0 1 ${number(x + w)} ${number(y + radius)}V${number(y + h - radius)}A${number(radius)} ${number(radius)} 0 0 1 ${number(x + w - radius)} ${number(y + h)}H${number(x + radius)}A${number(radius)} ${number(radius)} 0 0 1 ${number(x)} ${number(y + h - radius)}V${number(y + radius)}A${number(radius)} ${number(radius)} 0 0 1 ${number(x + radius)} ${number(y)}Z`;
  }

  function geometry(item, frame) {
    if (item.hd) return '';
    if (item.ty === 'sh') {
      const shape = sample(item.ks, frame, null);
      return pathFromShape(Array.isArray(shape) ? shape[0] : shape);
    }
    if (item.ty === 'el') {
      const [x = 0, y = 0] = vector(sample(item.p, frame, [0, 0]), 2);
      const [w = 0, h = 0] = vector(sample(item.s, frame, [0, 0]), 2);
      return ellipse(x, y, w / 2, h / 2);
    }
    if (item.ty === 'rc') {
      const [x = 0, y = 0] = vector(sample(item.p, frame, [0, 0]), 2);
      const [w = 0, h = 0] = vector(sample(item.s, frame, [0, 0]), 2);
      const r = finite(sample(item.r, frame, 0));
      return w > 0 && h > 0 ? rectangle(x - w / 2, y - h / 2, w, h, r) : '';
    }
    if (item.ty === 'sr') omit('star/polygon shapes');
    return '';
  }

  const color = value => {
    const [r = 0, g = 0, b = 0, a = 1] = vector(value, 4, [0, 0, 0, 1]);
    return ((Math.round(clamp01(a) * 255) << 24) | (Math.round(clamp01(r) * 255) << 16) | (Math.round(clamp01(g) * 255) << 8) | Math.round(clamp01(b) * 255)) >>> 0;
  };
  function paint(item, frame, path, matrix, alpha, out) {
    if (!path) return;
    const opacity = finite(sample(item.o, frame, 100), 100) / 100;
    if (item.ty === 'fl') {
      out.push({path, matrix, alpha, fill: color(sample(item.c, frame, [0, 0, 0, 1])), fillOpacity: opacity});
      return;
    }
    const dash = [], dashOffset = {value: 0};
    for (const part of item.d ?? []) {
      const value = finite(sample(part.v, frame, 0));
      if (part.n === 'o') dashOffset.value = value;
      else if (part.n === 'd' || part.n === 'g') dash.push(value);
    }
    out.push({
      path, matrix, alpha, stroke: color(sample(item.c, frame, [0, 0, 0, 1])), strokeOpacity: opacity,
      width: finite(sample(item.w, frame, 1), 1), cap: Math.max(0, Math.min(2, finite(item.lc, 1) - 1)),
      join: Math.max(0, Math.min(2, finite(item.lj, 1) - 1)), miter: finite(item.ml, 4),
      ...(dash.length && {dash, dashOffset: dashOffset.value}),
    });
  }

  function collectItems(items, frame, matrix, alpha, container, inheritedStyles) {
    const transform = items.find(item => !item.hd && item.ty === 'tr');
    if (transform) {
      const local = transformMatrix(transform, frame);
      matrix = multiply(matrix, local.matrix);
      alpha *= local.opacity;
    }
    const localStyles = [];
    const activeStyles = () => [...inheritedStyles, ...localStyles];
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index];
      if (item.hd || item.ty === 'tr') continue;
      if (item.ty === 'gr') {
        const group = {children: []};
        container.children.push(group);
        collectItems(item.it ?? [], frame, matrix, alpha, group, activeStyles());
        continue;
      }
      if (item.ty === 'fl' || item.ty === 'st') {
        const style = {item, contribs: []};
        container.children.push(style);
        localStyles.push(style);
        continue;
      }
      if (item.ty === 'gf' || item.ty === 'gs') {
        omit('gradient fills and strokes');
        continue;
      }
      if (item.ty === 'tm') { omit('trim paths'); continue; }
      if (item.ty === 'mm') { omit('merge paths'); continue; }
      if (item.ty === 'rp') { omit('repeaters'); continue; }
      if (item.ty === 'rd') { omit('rounded corners'); continue; }
      const path = geometry(item, frame);
      if (path) for (const style of activeStyles()) style.contribs.push({path, matrix, alpha});
    }
  }

  function emitPaintTree(container, frame, out) {
    for (const child of container.children) {
      if (child.item) for (const contrib of child.contribs) paint(child.item, frame, contrib.path, contrib.matrix, contrib.alpha, out);
      else emitPaintTree(child, frame, out);
    }
  }

  function renderItems(items, frame, matrix, alpha, out) {
    const container = {children: []};
    collectItems(items, frame, matrix, alpha, container, []);
    emitPaintTree(container, frame, out);
  }

  const assetOf = (animation, id) => (animation.assets ?? []).find(asset => asset.id === id);
  function imageUri(asset) {
    if (!asset) return null;
    if (typeof asset.p !== 'string') return null;
    if (asset.p.startsWith('data:')) return asset.p;
    if (typeof asset.u === 'string' && asset.u.startsWith('data:')) return asset.u + asset.p;
    return null;
  }

  function renderLayer(layer, animation, frame, matrix, out) {
    if (layer.hd || frame < (layer.ip ?? -Infinity) || frame > (layer.op ?? Infinity)) return;
    const local = transformMatrix(layer.ks, frame - (layer.st ?? 0));
    const layerMatrix = multiply(matrix, local.matrix), alpha = local.opacity;
    if (layer.tt) omit('track mattes');
    if (layer.hasMask || layer.masksProperties?.length) omit('masks');
    if (layer.ty === 4) {
      renderItems(layer.shapes ?? [], frame - (layer.st ?? 0), layerMatrix, alpha, out);
    } else if (layer.ty === 2) {
      const asset = assetOf(animation, layer.refId), uri = imageUri(asset);
      if (!uri) { omit(asset ? 'external image assets' : 'missing image layers'); return; }
      out.push({image: uri, rect: [0, 0, finite(asset.w, 0), finite(asset.h, 0)], fit: 'fill', matrix: layerMatrix, alpha});
    } else if (layer.ty === 1) {
      // Solid layers are a colored rectangle in composition coordinates.
      const rgb = /^#([\da-f]{6})$/i.exec(layer.sc ?? '')?.[1];
      if (rgb) {
        const fill = (0xff000000 | parseInt(rgb, 16)) >>> 0;
        out.push({path: rectangle(0, 0, finite(layer.sw, animation.w), finite(layer.sh, animation.h), 0), matrix: layerMatrix, alpha, fill});
      }
    } else if (layer.ty === 0) omit('precomposition layers');
    else if (layer.ty === 5) omit('text layers');
    else if (layer.ty !== 3) omit(`layer type ${layer.ty}`);
  }

  function scanItems(items) {
    for (const item of items ?? []) {
      if (item.ty === 'gr') scanItems(item.it);
      else if (item.ty === 'sr') omit('star/polygon shapes');
      else if (item.ty === 'gf' || item.ty === 'gs') omit('gradient fills and strokes');
      else if (item.ty === 'tm') omit('trim paths');
      else if (item.ty === 'mm') omit('merge paths');
      else if (item.ty === 'rp') omit('repeaters');
      else if (item.ty === 'rd') omit('rounded corners');
    }
  }
  function scan(animation) {
    for (const layer of animation.layers ?? []) {
      if (layer.parent != null) omit('parent transforms');
      scanItems(layer.shapes);
      if (layer.ty === 0) omit('precomposition layers');
      else if (layer.ty === 2) {
        const asset = assetOf(animation, layer.refId);
        if (!imageUri(asset)) omit(asset ? 'external image assets' : 'missing image layers');
      } else if (layer.ty === 5) omit('text layers');
      else if (![1, 3, 4].includes(layer.ty)) omit(`layer type ${layer.ty}`);
      if (layer.tt) omit('track mattes');
      if (layer.hasMask || layer.masksProperties?.length) omit('masks');
    }
  }

  const rangeOf = s => s.range ?? {lo: s.anim?.ip ?? 0, hi: s.anim?.op ?? 0};
  const movingFrame = (s, at = p.now()) => s.playing ? s.frame + (at - s.startedAt) / 1000 * (s.anim?.fr ?? 0) * s.speed : s.frame;
  function frameNow(s) {
    const raw = movingFrame(s), {lo, hi} = rangeOf(s), length = Math.max(1e-9, hi - lo);
    if (!s.playing || !s.loop) return raw;
    if (s.speed > 0) return lo + (((raw - lo) % length) + length) % length;
    if (s.speed < 0) return hi - (((hi - raw) % length) + length) % length;
    return raw;
  }
  function freeze(s) {
    s.frame = frameNow(s);
    s.startedAt = p.now();
  }
  function emit(s, type, payload = {}) {
    const f = view.find(s.tag);
    if (f?.stateNode.canonical === s.key && states.get(s.key) === s) view.emit(f, type, payload);
  }
  function finish(s, frame, cancelled) {
    s.playing = false;
    active.delete(s);
    s.frame = frame;
    s.startedAt = p.now();
    emit(s, 'animationFinish', {isCancelled: cancelled});
  }
  function step(s, token) {
    if (s.token !== token || !s.playing) return;
    const f = view.find(s.tag);
    if (f?.stateNode.canonical !== s.key || states.get(s.key) !== s) {
      active.delete(s);
      states.delete(s.key);
      return;
    }
    const raw = movingFrame(s), {lo, hi} = rangeOf(s);
    if (!s.loop && s.speed > 0 && raw >= hi) finish(s, hi, false);
    else if (!s.loop && s.speed < 0 && raw <= lo) finish(s, lo, false);
    if (s.playing) p.after(p.frame, () => step(s, token));
  }
  function schedule(s) {
    const token = (s.token = {});
    p.after(p.frame, () => step(s, token));
  }
  function play(s, startFrame = -1, endFrame = -1, resume = false) {
    const animation = s.anim;
    if (!animation) return;
    freeze(s);
    const custom = startFrame !== -1 && endFrame !== -1;
    if (custom) {
      const backwards = startFrame > endFrame;
      s.range = backwards ? {lo: endFrame, hi: startFrame} : {lo: startFrame, hi: endFrame};
      const magnitude = Math.abs(s.propSpeed);
      s.speed = backwards ? -magnitude : magnitude;
      s.frame = startFrame;
    } else {
      if (!resume && ios) s.speed = s.propSpeed;
      if (!resume || !s.range) s.range = {lo: animation.ip ?? 0, hi: animation.op ?? 0};
      const {lo, hi} = s.range;
      if (s.speed > 0 && s.frame >= hi) s.frame = lo;
      else if (s.speed < 0 && s.frame <= lo) s.frame = hi;
      else if (s.speed > 0 && s.frame < lo) s.frame = lo;
      else if (s.speed < 0 && s.frame > hi) s.frame = hi;
    }
    s.playing = true;
    active.add(s);
    s.startedAt = p.now();
    schedule(s);
  }
  function pause(s) {
    if (!s.playing) return;
    freeze(s);
    s.playing = false;
    active.delete(s);
    if (ios) emit(s, 'animationFinish', {isCancelled: true});
  }
  function reset(s) {
    const wasPlaying = s.playing;
    s.playing = false;
    active.delete(s);
    s.speed = s.propSpeed;
    s.range = null;
    s.frame = s.anim?.ip ?? 0;
    s.startedAt = p.now();
    if (wasPlaying) emit(s, 'animationFinish', {isCancelled: true});
  }

  const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
  function validShapeItems(items) {
    if (items === undefined) return true;
    if (!Array.isArray(items)) return false;
    return items.every(item => record(item) && (item.it === undefined || validShapeItems(item.it)));
  }
  function validAnimationRecords(animation) {
    if (animation.assets !== undefined && (!Array.isArray(animation.assets) || animation.assets.some(asset => !record(asset)))) return false;
    return animation.layers.every(layer => record(layer) && validShapeItems(layer.shapes));
  }

  function parseSource(source) {
    if (typeof source !== 'string' || !source) return {error: 'the JSON source is empty'};
    try {
      const animation = JSON.parse(source);
      const fr = finite(animation?.fr), ip = finite(animation?.ip), op = finite(animation?.op);
      if (!record(animation) || fr <= 0 || !(op > ip) || !Array.isArray(animation.layers) || !validAnimationRecords(animation))
        return {error: 'the JSON source is not a Lottie animation'};
      return {animation};
    } catch {
      return {error: 'Unable to create the lottie animation object from the JSON source'};
    }
  }

  function updateProps(f, s) {
    const props = view.props(f), animation = s.anim;
    if ('progress' in props && props.progress !== s.seenProgress) {
      s.seenProgress = props.progress;
      if (animation) {
        if (ios && s.playing) pause(s);
        else freeze(s);
        s.frame = (animation.ip ?? 0) + clamp01(finite(props.progress, 0)) * ((animation.op ?? 0) - (animation.ip ?? 0));
        s.startedAt = p.now();
      }
    }
    if (!!props.loop !== s.loop) { freeze(s); s.loop = !!props.loop; }
    if ('speed' in props && props.speed !== undefined && props.speed !== s.propSpeed) {
      freeze(s);
      const next = finite(props.speed, 1);
      const wasPlaying = s.playing;
      s.propSpeed = props.speed;
      s.speed = next;
      // iOS starts or pauses when speed changes; Android only stores it.
      if (ios && animation && s.loaded) {
        if (next !== 0 && !wasPlaying) play(s, -1, -1, true);
        else if (next === 0 && wasPlaying) pause(s);
      }
    }
    if ('autoPlay' in props && props.autoPlay !== s.seenAutoPlay) {
      s.seenAutoPlay = props.autoPlay;
      if (props.autoPlay && animation && s.loaded && !s.playing) play(s, -1, -1, true);
    }
  }

  function load(f, s, source) {
    s.loaded = false;
    s.seenProgress = undefined;
    s.source = source;
    s.anim = null;
    s.error = null;
    s.playing = false;
    active.delete(s);
    s.speed = s.propSpeed;
    s.range = null;
    s.frame = 0;
    s.startedAt = p.now();
    const {animation, error} = parseSource(source);
    const generation = (s.generation = (s.generation ?? 0) + 1);
    if (source == null) return;
    if (!animation) {
      s.error = error;
      p.after(0, () => { if (s.generation === generation && states.get(s.key) === s) emit(s, 'animationFailure', {error}); });
      return;
    }
    scan(animation);
    s.anim = animation;
    s.frame = animation.ip ?? 0;
    p.after(0, () => {
      if (s.generation !== generation || states.get(s.key) !== s) return;
      const current = view.find(s.tag);
      if (current?.stateNode.canonical !== s.key) return;
      s.loaded = true;
      emit(s, 'animationLoaded');
      if (view.props(current)?.autoPlay && !s.playing) play(s, -1, -1, true);
    });
  }

  views[TYPE] = f => {
    const tag = view.tag(f), props = view.props(f);
    const key = f.stateNode.canonical;
    let s = states.get(key);
    if (!s) {
      s = {tag, key, frame: 0, startedAt: p.now(), playing: false, speed: 1, propSpeed: 1, loop: false, range: null, generation: 0, source: undefined};
      states.set(key, s);
    }
    if (props.sourceJson !== s.source) load(f, s, props.sourceJson);
    if (!props.sourceJson) {
      if (props.sourceName) omit('sourceName');
      if (props.sourceURL) omit('sourceURL');
      if (props.sourceDotLottieURI) omit('sourceDotLottieURI');
    }
    updateProps(f, s);
    return false;
  };

  commands[TYPE] = (f, name, args) => {
    const s = states.get(f.stateNode.canonical);
    if (!s) return;
    if (name === 'play') play(s, finite(args[0], -1), finite(args[1], -1));
    else if (name === 'pause') pause(s);
    else if (name === 'resume') play(s, -1, -1, true);
    else if (name === 'reset') reset(s);
  };

  draws[TYPE] = f => {
    const s = states.get(f.stateNode.canonical), animation = s?.anim;
    if (!animation) return null;
    const {width, height} = view.rect(f), props = view.props(f);
    if (!(width > 0) || !(height > 0)) return null;
    const cw = finite(animation.w, width), ch = finite(animation.h, height);
    if (!(cw > 0) || !(ch > 0)) return null;
    let factor = 1;
    if ((props.resizeMode ?? 'contain') === 'cover') factor = Math.max(width / cw, height / ch);
    else if ((props.resizeMode ?? 'contain') === 'center') factor = 1;
    else factor = Math.min(width / cw, height / ch);
    const matrix = scale(factor, factor);
    matrix[4] = (width - cw * factor) / 2;
    matrix[5] = (height - ch * factor) / 2;
    const frame = frameNow(s), out = [];
    for (const layer of [...(animation.layers ?? [])].reverse()) renderLayer(layer, animation, frame, matrix, out);
    return out;
  };
})();
