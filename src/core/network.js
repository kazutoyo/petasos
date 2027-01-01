// Core React Native networking: host request bridge, BlobModule, FileReaderModule, WebSocketModule, Networking.
(() => {
  const p = globalThis.__petasos, {modules} = p, ios = __petasosConfig.platform === 'ios';
  const host = globalThis.__petasos.native.NativeFantomCxx;
  const write = message => host.reportTestSuiteResultsJSON(JSON.stringify(message));
  const emit = (name, data) => globalThis.__rctDeviceEventEmitter?.emit(name, data);
  const emitter = {addListener() {}, removeListeners() {}};
  const waiting = new Map(), delayed = new Map();
  const streams = new Map();
  let sequence = 0;
  p.inFlight = 0;
  p.pendingNetwork = 0;
  const counts = () => {
    p.inFlight = waiting.size;
    p.pendingNetwork = waiting.size + delayed.size;
  };
  p.respond = answer => {
    if (answer.events) return answer.events.forEach(p.respond);
    if (answer.stream && answer.stream !== 'start') {
      const receive = streams.get(answer.id);
      if (!receive) return;
      if (answer.stream === 'end') streams.delete(answer.id);
      receive(answer);
      return;
    }
    if (answer.socket != null) return socketEvent(answer);
    const receive = waiting.get(answer.id);
    if (!receive) return;
    waiting.delete(answer.id);
    if (answer.stream === 'start') streams.set(answer.id, receive);
    function deliver() {
      counts();
      receive(answer);
      if (streams.has(answer.id)) write({type: 'streamReady', id: answer.id});
    }
    if (answer.delay > 0) {
      const entry = {receive};
      delayed.set(answer.id, entry);
      counts();
      p.after(answer.delay, () => {
        if (delayed.get(answer.id) !== entry) return;
        delayed.delete(answer.id);
        deliver();
      });
    } else deliver();
  };

  p.fetchImage = (url, headers, done) => send({method: 'GET', url, headers: Object.entries(headers ?? {}), body: null, image: true}, 0, done);
  function send(request, timeout, done) {
    const id = ++sequence;
    let active = true;
    function finish(answer) {
      if (!active) return;
      if (!answer.stream || answer.stream === 'end') active = false;
      done(answer);
    }
    function cancel(timedOut = false) {
      if (!active) return;
      const inTransfer = waiting.delete(id) || streams.delete(id);
      const delayedDelivery = delayed.get(id);
      if (delayedDelivery) delayed.delete(id);
      if (!inTransfer && !delayedDelivery) return;
      counts();
      // A delayed buffered answer is already local. A stream still owns a host reader.
      if (inTransfer) write({type: 'abort', id});
      finish({error: timedOut ? 'The request timed out.' : 'Canceled', timedOut, canceled: !timedOut});
    }
    waiting.set(id, finish);
    counts();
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
    getConstants: () => ({}), addNetworkingHandler() {}, addWebSocketHandler(id) { blobSockets.add(id); },
    removeWebSocketHandler(id) { blobSockets.delete(id); },
    sendOverSocket(blob, id) { modules.WebSocketModule.sendBinary(btoa(blobData(blob)), id); },
    release(id) { blobs.delete(id); },
    createFromParts(parts, id) {
      blobs.set(id, parts.map(({type, data}) => type === 'blob' ? blobData(data) : utf8(data)).join(''));
    },
  };
  modules.FileReaderModule = {
    async readAsText(blob, encoding) { return new TextDecoder(encoding || 'utf-8').decode(bytes(blobData(blob))); },
    async readAsDataURL(blob) { return 'data:' + (blob.type || 'application/octet-stream') + ';base64,' + btoa(blobData(blob)); },
  };
  const blobSockets = new Set(), sockets = new Set();
  function socketEvent({socket: id, event, delay, ...payload}) {
    if (!sockets.has(id)) return;
    if (delay > 0) return p.after(delay, () => socketEvent({socket: id, event, ...payload}));
    if (event === 'Closed' || event === 'Failed') {
      sockets.delete(id);
      blobSockets.delete(id);
    }
    if (payload.type === 'binary' && blobSockets.has(id)) {
      const blobId = 'socket-' + (++sequence), raw = atob(payload.data);
      blobs.set(blobId, raw);
      payload = {type: 'blob', data: {blobId, offset: 0, size: raw.length}};
    }
    emit('websocket' + event, {id, ...payload});
  }
  modules.WebSocketModule = {
    ...emitter,
    connect(url, protocols, options, id) {
      sockets.add(id);
      write({type: 'socket', action: 'connect', url, protocols, headers: options?.headers, id});
    },
    send(data, id) { write({type: 'socket', action: 'send', id, data}); },
    sendBinary(data, id) { write({type: 'socket', action: 'send', id, data, binary: true}); },
    ping(id) { write({type: 'socket', action: 'ping', id}); },
    close(code, reason, id) { write({type: 'socket', action: 'close', id, code, reason}); },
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

  p.network = {send, binary, utf8, bytes, pairs, header, body};

  const requests = new Map();
  let nextId = 0;
  function start(method, url, id, headers, data, responseType, incremental, timeout) {
    const event = (name, ...args) => emit(name, [id, ...args]);
    function complete(error = null, timedOut = false) {
      requests.delete(id);
      event('didCompleteNetworkResponse', error, ...(ios || timedOut ? [timedOut] : []));
    }
    function deliverBinary(requestId, raw) {
      if (responseType === 'blob') {
        const blobId = 'network-' + requestId;
        blobs.set(blobId, raw);
        event('didReceiveNetworkData', {blobId, offset: 0, size: raw.length, type: contentType});
      } else event('didReceiveNetworkData', btoa(raw));
    }
    let encoded, total = -1, contentType = '';
    const parts = [];
    try {
      if (!ios && /^(get|head)$/i.test(method)) data = null;
      if (!ios && (data?.string != null || data?.base64 != null) && !header(headers, 'content-type'))
        throw Error('Payload is set but no content-type header specified');
      encoded = body(data, headers);
    } catch (e) {
      p.after(0, () => complete(e.message));
      return;
    }
    const streaming = incremental ? (responseType === 'text' ? 'text' : 'bytes') : undefined;
    requests.set(id, send({method, url, headers, body: encoded, streaming}, timeout, answer => {
      if (answer.canceled) { requests.delete(id); return; }
      if (answer.stream === 'data') {
        if (responseType === 'text') return event('didReceiveNetworkIncrementalData', answer.data, answer.loaded, total);
        parts.push(atob(answer.data));
        return event('didReceiveNetworkDataProgress', answer.loaded, total);
      }
      if (answer.stream === 'end') {
        if (!answer.error && responseType !== 'text') deliverBinary(answer.id, parts.join(''));
        return complete(answer.error);
      }
      if (encoded != null) {
        const size = atob(encoded).length;
        event('didSendNetworkData', size, size);
      }
      if (answer.error) return complete(answer.error, answer.timedOut);
      const raw = atob(answer.body ?? ''), size = raw.length;
      contentType = header(answer.headers, 'content-type') ?? '';
      const length = Number(header(answer.headers, 'content-length'));
      if (Number.isSafeInteger(length) && length >= 0 && !header(answer.headers, 'content-encoding')) total = length;
      event('didReceiveNetworkResponse', answer.status, Object.fromEntries(answer.headers), answer.url ?? url);
      if (answer.stream === 'start') return;
      if (incremental && responseType !== 'text') event('didReceiveNetworkDataProgress', size, size);
      if (responseType === 'blob' || responseType === 'base64') deliverBinary(answer.id, raw);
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
})();
