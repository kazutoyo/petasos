import WebSocket from 'ws'

// One registry per host. A socket never participates in the HTTP idle barrier.
/** @param {import('./network.mjs').SocketMode} mode */
export function sockets(mode, deliver) {
  const active = new Map()
  function handle({id, action, url, protocols, headers, data, binary, code, reason}) {
    if (action !== 'connect') {
      const socket = active.get(id)
      if (!socket) return
      try {
        if (action === 'send') Promise.resolve(socket.send(binary ? Buffer.from(data, 'base64') : data)).catch(() => socket.fail())
        if (action === 'ping') socket.ping()
        if (action === 'close') socket.close(code, reason)
      } catch { socket.fail() }
      return
    }
    if (active.has(id)) return active.get(id).fail()
    let open = false
    let dispose = () => {}
    let receive = _data => {}
    const live = () => active.get(id) === socket
    function finish(event) {
      if (!live()) return
      active.delete(id)
      try { dispose() } catch { /* Still deliver the terminal event. */ }
      deliver({socket: id, ...event})
    }
    const fail = (message = 'WebSocket unavailable') => finish({event: 'Failed', message: String(message)})
    const socket = {
      send: data => receive(data),
      ping: () => {},
      close: (code = 1000, reason = '') => finish({event: 'Closed', code, reason}),
      fail, stop: () => dispose(),
    }
    active.set(id, socket)
    function accept(protocol = '') {
      if (!live() || open) return
      open = true
      deliver({socket: id, event: 'Open', protocol})
    }
    function push(value, {delay = 0} = {}) {
      if (!live() || !open) return
      const text = typeof value === 'string'
      deliver({socket: id, event: 'Message', type: text ? 'text' : 'binary',
        data: text ? value : Buffer.from(value).toString('base64'), delay})
    }
    try {
      if (typeof url !== 'string' || active.size > 128 || !/^wss?:\/\//i.test(url)) return fail()
      if (typeof mode === 'function') {
        const result = mode({url, protocols: protocols ?? [], headers: headers ?? {}, accept, send: push,
          close: socket.close, fail, onMessage(fn) { receive = fn }, onClose(fn) { if (live()) dispose = fn; else fn() }})
        Promise.resolve(result).then(() => { if (!open) fail() }).catch(() => fail())
      } else if (mode === 'device') {
        const ws = new WebSocket(url, protocols ?? [], {headers, handshakeTimeout: 10000, maxPayload: 16 << 20})
        dispose = () => { if (ws.readyState !== WebSocket.CLOSED) ws.terminate() }
        socket.send = data => ws.send(data)
        socket.ping = () => ws.ping()
        socket.close = (code, reason) => ws.close(code, reason)
        ws.on('open', () => accept(ws.protocol))
        ws.on('message', (data, binary) => push(binary ? data : data.toString()))
        ws.on('error', () => fail('WebSocket connection failed'))
        ws.on('close', (code, reason) => finish({event: 'Closed', code, reason: reason.toString()}))
      } else fail()
    } catch { fail() }
  }
  return {handle, stop() {
    const sockets = [...active.values()]
    active.clear()
    for (const socket of sockets) {
      try { socket.stop() } catch { /* Continue releasing the remaining sockets. */ }
    }
  }}
}
