// Core React Native image pipeline (ImageLoader, RCTImageView) and shared drawing/text-measurement primitives.
(() => {
  const p = globalThis.__petasos, {view, views} = p, ios = globalThis.__petasosConfig.platform === 'ios';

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
  p.image = {load, sourceOf, bind: image};
  views.RCTImageView = f => {
    const source = sourceOf(view.props(f).source ?? view.props(f).src);
    return image(f, source, (type, found, now = f) => {
      const payload = type === 'load' ? {source: {uri: source.uri, url: source.uri, ...found}} : type === 'error' ? {error: 'the image could not be loaded'} : {};
      view.emit(now, type, payload);
      if (type !== 'loadStart') view.emit(now, 'loadEnd', {});
    });
  };

  const box = p.box = (x, y, w, h, r = 0) => { r = Math.min(r, w / 2, h / 2); return `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`; };

  // React Native CSS linear gradients arrive in experimental_backgroundImage as a style string.
  // The host already paints a linear gradient rectangle; parse the CSS subset RN documents.
  function cssColor(input) {
    if (typeof input === 'number') return input >>> 0;
    if (typeof input !== 'string') return null;
    const s = input.trim().toLowerCase();
    const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.exec(s)?.[1];
    if (hex) {
      const rgba = hex.length <= 4 ? [...hex].map(c => c + c).join('') : hex;
      return parseInt((rgba.slice(6) || 'ff') + rgba.slice(0, 6), 16) >>> 0;
    }
    const rgb = /^rgba?\(([^)]+)\)$/.exec(s)?.[1];
    if (rgb) {
      const parts = rgb.split(',').map(part => part.trim());
      if (parts.length < 3) return null;
      const clamp = v => Math.max(0, Math.min(255, v));
      const channel = part => {
        const raw = parseFloat(part);
        if (!Number.isFinite(raw)) return NaN;
        return clamp(Math.round(part.endsWith('%') ? raw * 2.55 : raw));
      };
      const [r, g, b] = parts.slice(0, 3).map(channel);
      const a = parts.length > 3 ? Math.round(Math.max(0, Math.min(1, parseFloat(parts[3]))) * 255) : 255;
      if ([r, g, b, a].some(v => !Number.isFinite(v))) return null;
      return ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
    }
    const named = {black: 0xff000000, white: 0xffffffff, transparent: 0, red: 0xffff0000, green: 0xff008000, blue: 0xff0000ff};
    return named[s] ?? null;
  }
  function splitArgs(input) {
    const args = [];
    let depth = 0, start = 0;
    for (let i = 0; i <= input.length; i++) {
      const c = input[i];
      if (c === '(') depth++;
      else if (c === ')') depth--;
      if ((c === ',' && !depth) || i === input.length) {
        args.push(input.slice(start, i).trim());
        start = i + 1;
      }
    }
    return args;
  }
  function parseStop(part) {
    const m = /^([a-z]+\([^)]*\)|\S+)(?:\s+(-?\d+(?:\.\d+)?)%)?\s*$/i.exec(part.trim());
    if (!m) return {color: null, at: null};
    const at = m[2] != null ? Math.max(0, Math.min(1, Number(m[2]) / 100)) : null;
    return {color: cssColor(m[1]), at};
  }
  function resolveStops(stops) {
    if (!stops.length) return stops;
    if (stops[0].at == null) stops[0].at = 0;
    if (stops.at(-1).at == null) stops.at(-1).at = 1;
    let prev = 0;
    for (let i = 1; i < stops.length; i++) {
      if (stops[i].at == null) continue;
      if (i > prev + 1) {
        const start = stops[prev].at, end = stops[i].at, span = i - prev;
        for (let k = prev + 1; k < i; k++) stops[k].at = start + (end - start) * (k - prev) / span;
      }
      prev = i;
    }
    return stops;
  }
  function linearGradient(value, width, height) {
    const body = /^\s*linear-gradient\((.*)\)\s*$/is.exec(value)?.[1];
    if (!body) return null;
    const args = splitArgs(body);
    let angle = 180;
    if (/^-?\d+(?:\.\d+)?deg$/i.test(args[0])) angle = parseFloat(args.shift());
    else if (/^to\s+/i.test(args[0])) {
      const words = args.shift().slice(2).trim().toLowerCase().split(/\s+/);
      const x = words.includes('right') ? 1 : words.includes('left') ? -1 : 0;
      const y = words.includes('bottom') ? 1 : words.includes('top') ? -1 : 0;
      if (x && y) angle = Math.atan2(x * height, -y * width) * 180 / Math.PI;
      else if (x || y) angle = Math.atan2(x, -y) * 180 / Math.PI;
    }
    const stops = resolveStops(args.map(parseStop));
    if (stops.length < 2 || stops.some(stop => stop.color == null)) return null;
    const radians = angle * Math.PI / 180, dx = Math.sin(radians), dy = -Math.cos(radians);
    const half = Math.abs(dx) * width / 2 + Math.abs(dy) * height / 2;
    const cx = width / 2, cy = height / 2;
    return {gradient: stops.map(stop => stop.color), stops: stops.map(stop => stop.at),
      line: [cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half], rect: [0, 0, width, height]};
  }
  p.cssBackground = f => {
    const {width, height} = view.rect(f, false);
    if (!(width > 0) || !(height > 0)) return null;
    const style = view.style(view.props(f));
    const value = style.experimental_backgroundImage ?? style.backgroundImage;
    const first = Array.isArray(value) ? value[0] : value;
    return typeof first === 'string' && first.includes('linear-gradient') ? linearGradient(first, width, height) : null;
  };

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
  // Keep visible characters intact on narrow lines and when removing text for an ellipsis.
  let segmenter;
  function clusters(text) {
    if (/^[\x00-\x7f]*$/.test(text)) return [...text];
    if (globalThis.Intl?.Segmenter) {
      segmenter ??= new Intl.Segmenter(undefined, {granularity: 'grapheme'});
      return Array.from(segmenter.segment(text), s => s.segment);
    }
    // Hermes without Segmenter: preserve combining accents, kana marks and joined emoji.
    const parts = [];
    for (const c of text) {
      const last = parts[parts.length - 1];
      if (last && (/[\u0300-\u036f\u3099\u309a\ufe00-\ufe0f\u200d\u20e3]/.test(c) ||
          last.endsWith('\u200d') || (c.codePointAt(0) >= 0x1f3fb && c.codePointAt(0) <= 0x1f3ff))) {
        parts[parts.length - 1] += c;
      } else parts.push(c);
    }
    return parts;
  }
  p.lines = (text, size, weight, maxW, limit) => {
    const metrics = line => measure(line, size, weight);
    const lines = [], lineHeight = metrics('M').height;
    let width = 0;
    paragraphs: for (const part of text.split(/\r?\n/)) {
      const chars = clusters(part);
      let start = 0;
      do {
        if (lines.length === limit) {
          if (ios) {
            const tail = clusters(lines.pop());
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
})();
