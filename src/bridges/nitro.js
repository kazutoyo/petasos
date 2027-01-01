// NitroModules bridge and JS-backed HybridObjects (NativeStorage, NitroFetch, NitroCronet).
(() => {
  const p = globalThis.__petasos, {modules} = p, ios = __petasosConfig.platform === 'ios';
  const {send, binary, bytes, header, body} = p.network;

  const hybrids = p.hybrids ??= Object.create(null);
  const objects = new WeakSet();
  function hybrid(name, methods) {
    const object = {name, __type: 'HybridObject<' + name + '>', dispose() {},
      equals: other => other === object, toString: () => '[HybridObject ' + name + ']', ...methods};
    objects.add(object);
    return object;
  }
  p.hybrid = hybrid;
  p.registerHybrid = obj => { objects.add(obj); return obj; };
  let installed;
  modules.NitroModules = {
    install() {
      if (installed) {
        globalThis.NitroModulesProxy = installed;
        return;
      }
      const error = p.native.NitroModules?.install();
      if (error) return error;
      const real = globalThis.NitroModulesProxy;
      const methods = {
        createHybridObject: name => hybrids[name]?.() ?? (real ? real.createHybridObject(name) : p.unsupported('NitroModules.' + name)),
        hasHybridObject: name => !!hybrids[name] || !!real?.hasHybridObject(name),
        getAllHybridObjectNames: () => [...new Set([...Object.keys(hybrids), ...(real?.getAllHybridObjectNames() ?? [])])],
        isHybridObject: obj => objects.has(obj) || !!real?.isHybridObject(obj),
        hasNativeState: obj => objects.has(obj) || !!real?.hasNativeState(obj),
        updateMemorySize: obj => objects.has(obj) ? obj : real?.updateMemorySize(obj),
        // Libraries box the proxy itself to use it in worklets. Other runtimes can only take the host's own.
        box: obj => objects.has(obj) ? {unbox: () => obj} : real ? real.box(obj === globalThis.NitroModulesProxy ? real : obj) : p.unsupported('NitroModules.box'),
      };
      installed = globalThis.NitroModulesProxy = new Proxy(methods, {get(target, key) {
        if (Object.hasOwn(target, key)) return target[key];
        const value = real?.[key];
        return typeof value === 'function' ? value.bind(real) : value;
      }});
    },
  };

  const storage = new Map();
  hybrids.NativeStorage = () => hybrid('NativeStorage', {
    getString: key => storage.get(key) ?? '',
    setString(key, value) { storage.set(key, value); },
    removeString(key) { storage.delete(key); },
    getSecureString: key => storage.get(key) ?? '',
    setSecureString(key, value) { storage.set(key, value); },
    removeSecureString(key) { storage.delete(key); },
  });

  function nitroRequest(req, method) {
    const headers = (req.headers ?? []).filter(h => h.key.toLowerCase() !== 'prefetchkey').map(h => [h.key, h.value]);
    const formData = req.bodyFormData?.map(part => ({
      headers: {'content-disposition': 'form-data; name="' + part.name + '"' + (part.fileName ? '; filename="' + part.fileName + '"' : ''),
        ...(part.mimeType && {'content-type': part.mimeType})},
      string: part.value, uri: part.fileUri,
    }));
    const base64 = req.bodyBytes ? btoa(binary(new Uint8Array(req.bodyBytes))) : req.bodyBytesBase64;
    return {url: req.url, method: method ?? req.method ?? 'GET', headers,
      body: body({formData, string: req.bodyString, base64}, headers),
      ...(req.followRedirects === false && {redirect: 'manual'})};
  }
  function info(req, answer, size) {
    const url = answer.url || req.url;
    return {url, httpStatusCode: answer.status, httpStatusText: answer.statusText ?? '',
      allHeaders: Object.fromEntries(answer.headers), allHeadersAsList: answer.headers.map(([key, value]) => ({key, value})),
      urlChain: url === req.url ? [url] : [req.url, url], negotiatedProtocol: '', proxyServer: '',
      receivedByteCount: size, wasCached: false};
  }

  const cache = new Map();
  const cacheKey = req => req.headers?.find(h => h.key.toLowerCase() === 'prefetchkey')?.value;
  function fresh(req, key) {
    const entry = cache.get(key);
    return entry && (entry.at == null || Date.now() - entry.at < (req.prefetchCacheTtlMs ?? 5000)) ? entry.promise : null;
  }
  function createClient() {
    const active = new Map();
    async function load(req, options = {}, started, data, progress) {
      const answer = await new Promise((resolve, reject) => {
        const cancel = send(nitroRequest(req, options.customMethod), req.timeoutMs, result => {
          active.delete(req.requestId);
          if (result.canceled) reject(Error(ios ? 'cancelled' : 'Cronet canceled'));
          else if (result.error) reject(Error(result.error));
          else resolve(result);
        });
        if (req.requestId != null) active.set(req.requestId, cancel);
      });
      const chunk = bytes(atob(answer.body ?? ''));
      const meta = info(req, answer, chunk.length);
      started?.(meta);
      if (chunk.length) data?.(chunk.buffer);
      progress?.(chunk.length, Number(header(answer.headers, 'content-length') ?? -1));
      let bodyString;
      if (!options.responseBytes) {
        try { bodyString = new TextDecoder('utf-8', {fatal: true}).decode(chunk); } catch {}
      }
      const {status} = answer;
      return {url: meta.url, status, statusText: meta.httpStatusText, ok: status >= 200 && status < 300,
        redirected: meta.url !== req.url, headers: meta.allHeadersAsList, bodyString,
        bodyBytes: bodyString == null ? chunk.buffer : undefined};
    }
    async function request(req, ...args) {
      const hit = fresh(req, cacheKey(req));
      if (hit) {
        const result = await hit.catch(() => null);
        if (result) return {...result, headers: [...result.headers, {key: 'nitroPrefetched', value: 'true'}]};
      }
      return load(req, ...args);
    }
    return hybrid('NitroFetchClient', {
      request, requestWithEvents: request,
      requestSync() { throw Error('petasos does not support synchronous requests'); },
      cancelRequest(id) { active.get(id)?.(); },
      clearPrefetchCache() { cache.clear(); },
      async prefetch(req) {
        const key = cacheKey(req);
        if (key == null) throw Error("prefetch: missing 'prefetchKey' header");
        const hit = fresh(req, key);
        if (hit) { await hit; return; }
        const entry = {promise: load(req)};
        cache.set(key, entry);
        try { await entry.promise; entry.at = Date.now(); }
        catch (e) { if (cache.get(key) === entry) cache.delete(key); throw e; }
      },
    });
  }
  hybrids.NitroFetch = () => hybrid('NitroFetch', {createClient});

  function newUrlRequestBuilder(url) {
    const req = {url, headers: [], followRedirects: false}, events = {};
    const builder = hybrid('UrlRequestBuilder', {
      setHttpMethod(method) { req.method = method; },
      addHeader(key, value) { req.headers.push({key, value}); },
      setUploadBody(value) { req[typeof value === 'string' ? 'bodyString' : 'bodyBytes'] = value; },
      disableCache() {}, disableCookies() {}, setPriority() {}, useDefaultClient() {},
      build() {
        let done = false, cancel, meta, location;
        function start() {
          cancel = send(nitroRequest(req), 0, answer => {
            if (done) return;
            if (answer.error) { done = true; events.Failed?.(meta, {message: answer.error}); return; }
            const chunk = bytes(atob(answer.body ?? ''));
            meta = info(req, answer, chunk.length);
            location = answer.redirectUrl ?? header(answer.headers, 'location');
            if (location && answer.status >= 300 && answer.status < 400) return events.RedirectReceived?.(meta, location);
            events.ResponseStarted?.(meta);
            if (!done && chunk.length) events.ReadCompleted?.(meta, chunk.buffer, chunk.length);
            if (!done) { done = true; events.Succeeded?.(meta); }
          });
        }
        return hybrid('UrlRequest', {
          start, read() {}, isDone: () => done,
          followRedirect() {
            const origin = url => url.match(/^https?:\/\/[^/]+/i)?.[0];
            if (!origin(req.url) || origin(req.url) !== origin(location))
              req.headers = req.headers.filter(h => !/^(authorization|cookie|proxy-authorization)$/i.test(h.key));
            const status = meta.httpStatusCode;
            if ((status === 303 && req.method !== 'HEAD') || ([301, 302].includes(status) && req.method === 'POST')) {
              req.method = 'GET';
              delete req.bodyString;
              delete req.bodyBytes;
            }
            req.url = location;
            start();
          },
          cancel() { if (!done) { done = true; cancel?.(); events.Canceled?.(meta); } },
        });
      },
    });
    ['Succeeded', 'Failed', 'Canceled', 'RedirectReceived', 'ResponseStarted', 'ReadCompleted'].forEach(name => {
      builder['on' + name] = callback => { events[name] = callback; };
    });
    return builder;
  }
  hybrids.NitroCronet = () => hybrid('NitroCronet', {newUrlRequestBuilder});
})();
