(() => {
  const p = globalThis.__petasos, {modules} = p, ios = __petasosConfig.platform === 'ios';
  const host = globalThis.__petasos.native.NativeFantomCxx;
  const write = message => host.reportTestSuiteResultsJSON(JSON.stringify(message));
  const emit = (name, data) => globalThis.__rctDeviceEventEmitter?.emit(name, data);
  const emitter = {addListener() {}, removeListeners() {}};
  const waiting = new Map();
  let sequence = 0;
  p.inFlight = 0;
  p.respond = answer => {
    const receive = waiting.get(answer.id);
    if (!receive) return;
    waiting.delete(answer.id);
    p.inFlight = waiting.size;
    if (answer.delay > 0) p.after(answer.delay, () => receive(answer));
    else receive(answer);
  };

  p.fetchImage = (url, headers, done) => send({method: 'GET', url, headers: Object.entries(headers ?? {}), body: null, image: true}, 0, done);
  function send(request, timeout, done) {
    const id = ++sequence;
    let active = true;
    function finish(answer) {
      if (!active) return;
      active = false;
      done(answer);
    }
    function cancel(timedOut = false) {
      if (!active) return;
      waiting.delete(id);
      p.inFlight = waiting.size;
      write({type: 'abort', id});
      finish({error: timedOut ? 'The request timed out.' : 'Canceled', timedOut, canceled: !timedOut});
    }
    waiting.set(id, finish);
    p.inFlight = waiting.size;
    write({type: 'request', id, ...request});
    if (timeout > 0) p.after(timeout, () => cancel(true));
    return cancel;
  }

  // Binary strings keep multipart boundaries and blob offsets byte-aligned.
  function binary(bytes) {
    let result = '';
    for (let i = 0; i < bytes.length; i += 8192) result += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return result;
  }
  const utf8 = text => binary(new TextEncoder().encode(text));
  function bytes(raw) {
    const result = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) result[i] = raw.charCodeAt(i);
    return result;
  }
  const blobs = new Map();
  const blobData = ({blobId, offset = 0, size}) => blobs.get(blobId).slice(offset, offset + size);
  modules.BlobModule = {
    getConstants: () => ({}), addNetworkingHandler() {}, addWebSocketHandler() {}, removeWebSocketHandler() {}, sendOverSocket() {},
    release(id) { blobs.delete(id); },
    createFromParts(parts, id) {
      blobs.set(id, parts.map(({type, data}) => type === 'blob' ? blobData(data) : utf8(data)).join(''));
    },
  };
  modules.FileReaderModule = {
    async readAsText(blob, encoding) { return new TextDecoder(encoding || 'utf-8').decode(bytes(blobData(blob))); },
    async readAsDataURL(blob) { return 'data:' + (blob.type || 'application/octet-stream') + ';base64,' + btoa(blobData(blob)); },
  };
  modules.WebSocketModule = {
    ...emitter, send() {}, sendBinary() {}, ping() {}, close() {},
    connect(url, protocols, options, id) { p.after(0, () => emit('websocketFailed', {id, message: 'WebSocket unavailable'})); },
  };

  const pairs = headers => Array.isArray(headers) ? headers : Object.entries(headers ?? {});
  const header = (headers, key) => headers.find(([k]) => k.toLowerCase() === key)?.[1];
  function body(data, headers) {
    if (data?.formData) {
      const boundary = 'petasos-' + Math.random().toString(36).slice(2);
      const type = ['content-type', 'multipart/form-data; boundary=' + boundary];
      const index = headers.findIndex(([k]) => k.toLowerCase() === 'content-type');
      headers[index < 0 ? headers.length : index] = type;
      let raw = '';
      for (const part of data.formData) {
        raw += '--' + boundary + '\r\n';
        for (const [k, v] of pairs(part.headers)) raw += utf8(k + ': ' + v + '\r\n');
        raw += '\r\n' + atob(body(part, headers) ?? '') + '\r\n';
      }
      return btoa(raw + '--' + boundary + '--\r\n');
    }
    if (data?.uri) throw Error('URI uploads are unavailable');
    if (data?.blob) return btoa(blobData(data.blob));
    if (data?.string != null) return btoa(utf8(data.string));
    return data?.base64 ?? null;
  }

  const requests = new Map();
  let nextId = 0;
  function start(method, url, id, headers, data, responseType, incremental, timeout) {
    const event = (name, ...args) => emit(name, [id, ...args]);
    function complete(error = null, timedOut = false) {
      requests.delete(id);
      event('didCompleteNetworkResponse', error, ...(ios || timedOut ? [timedOut] : []));
    }
    let encoded;
    try {
      if (!ios && /^(get|head)$/i.test(method)) data = null;
      if (!ios && (data?.string != null || data?.base64 != null) && !header(headers, 'content-type'))
        throw Error('Payload is set but no content-type header specified');
      encoded = body(data, headers);
    } catch (e) {
      p.after(0, () => complete(e.message));
      return;
    }
    requests.set(id, send({method, url, headers, body: encoded}, timeout, answer => {
      if (answer.canceled) { requests.delete(id); return; }
      if (encoded != null) {
        const size = atob(encoded).length;
        event('didSendNetworkData', size, size);
      }
      if (answer.error) return complete(answer.error, answer.timedOut);
      const raw = atob(answer.body ?? ''), size = raw.length;
      event('didReceiveNetworkResponse', answer.status, Object.fromEntries(answer.headers), answer.url ?? url);
      if (incremental && responseType !== 'text') event('didReceiveNetworkDataProgress', size, size);
      if (responseType === 'blob') {
        const blobId = 'network-' + answer.id;
        blobs.set(blobId, raw);
        event('didReceiveNetworkData', {blobId, offset: 0, size, type: header(answer.headers, 'content-type') ?? ''});
      } else if (responseType === 'base64') event('didReceiveNetworkData', answer.body ?? '');
      else {
        const text = new TextDecoder().decode(bytes(raw));
        if (incremental) event('didReceiveNetworkIncrementalData', text, size, size);
        else event('didReceiveNetworkData', text);
      }
      complete();
    }));
  }
  modules.Networking = {
    ...emitter, clearCookies(done) { done(false); },
    abortRequest(id) { requests.get(id)?.(); },
    sendRequest: ios ? (q, callback) => {
      const id = ++nextId;
      start(q.method, q.url, id, pairs(q.headers), q.data, q.responseType, q.incrementalUpdates, q.timeout);
      callback(id);
    } : start,
  };

  const hybrids = p.hybrids ??= Object.create(null);
  const objects = new WeakSet();
  function hybrid(name, methods) {
    const object = {name, __type: 'HybridObject<' + name + '>', dispose() {},
      equals: other => other === object, toString: () => '[HybridObject ' + name + ']', ...methods};
    objects.add(object);
    return object;
  }
  modules.NitroModules = {
    install() {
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
      globalThis.NitroModulesProxy = new Proxy(methods, {get(target, key) {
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

  // expo/fetch, which Expo SDK 58 also installs as the global fetch. Bodies arrive in one piece.
  class NativeResponse extends expo.SharedObject {
    get status() { return this.answer?.status ?? -1; }
    get statusText() { return this.answer?.statusText ?? ''; }
    get url() { return this.answer?.url ?? this.requested; }
    get redirected() { return this.url !== this.requested; }
    get _rawHeaders() { return this.answer?.headers ?? []; }
    get data() { return bytes(atob(this.answer?.body ?? '')); }
    startStreaming() { return Promise.resolve(this.data); }
    cancelStreaming() {}
    async arrayBuffer() { return this.data.buffer; }
    async text() { return new TextDecoder().decode(this.data); }
  }
  class NativeRequest extends expo.SharedObject {
    constructor(response) { super(); this.response = response; }
    start(url, {method = 'GET', headers = []}, data) {
      return new Promise((resolve, reject) => {
        this.cancel = send({method, url, headers, body: data ? btoa(binary(data)) : null}, 0, answer => {
          if (answer.error) return reject(new Error(answer.error));
          resolve(Object.assign(this.response, {answer, requested: url}));
        });
      });
    }
    cancel() {}
  }
  p.expoModule('ExpoFetchModule', {NativeRequest, NativeResponse});
})();
