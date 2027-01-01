import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {once} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import {createServer} from 'node:http'
import {WebSocketServer} from 'ws'
import {spawnHost} from '../adapters/e2e/host.ts'

function app(url) {
  const events = __petasos.expo = []
  const ws = __turboModuleProxy('WebSocketModule')
  const http = __turboModuleProxy('Networking')
  globalThis.__rctDeviceEventEmitter = {emit(name, payload) {
    if (name === 'websocketOpen') ws.send('hello', payload.id)
    if (name === 'websocketMessage') {
      events.push(payload.data)
      if (payload.data === 'push') ws.close(1000, 'done', payload.id)
    }
    if (name === 'websocketClosed' || name === 'websocketFailed') events.push(name)
    if (name === 'didReceiveNetworkIncrementalData') events.push(payload[1])
  }}
  ws.connect(url, [], {}, 0)
  const uri = 'https://example.test/events'
  if (__petasosConfig.platform === 'ios')
    http.sendRequest({method:'GET', url:uri, headers:{}, responseType:'text', incrementalUpdates:true}, () => {})
  else http.sendRequest('GET', uri, 1, [], null, 'text', true, 0)
  const {NativeResponse, NativeRequest} = expo.modules.ExpoFetchModule
  const response = new NativeResponse()
  new NativeRequest(response).start(uri, {}).then(() => {
    response.addListener('didReceiveResponseData', chunk => events.push('bytes:' + chunk.length))
    response.addListener('didComplete', () => events.push('done'))
    response.startStreaming().then(data => { if (data) events.push('buffered') })
  })
}

function rnApp(url, endpoint) {
  const events = __petasos.expo = []
  const rejected = new WebSocket(url + '/missing')
  rejected.onerror = () => events.push('rejected')
  rejected.onclose = () => events.push('rejected-close')
  const ws = new WebSocket(url)
  ws.onopen = () => ws.send('hello')
  ws.onmessage = e => {
    events.push(e.data)
    if (e.data === 'push') ws.close()
  }
  ws.onclose = () => events.push('closed')
  ws.onerror = () => events.push('error')
  const xhr = new XMLHttpRequest()
  xhr.open('GET', endpoint)
  xhr.onprogress = () => {
    events.push(xhr.responseText)
    xhr.abort()
  }
  xhr.send()
  const lines = new XMLHttpRequest()
  lines.open('GET', endpoint + '/ndjson')
  lines.onprogress = () => {
    if (!lines.responseText.endsWith('\n')) return
    events.push('line:' + JSON.parse(lines.responseText).token)
    lines.abort()
  }
  lines.send()
}

const tester = process.env.PETASOS_TESTER ?? join(process.env.PETASOS_RN ?? '.rn', 'private/react-native-fantom/build/tester-opt/fantom_tester')
const dir = mkdtempSync(join(tmpdir(), 'petasos-realtime-'))
let canceled = false
const http = createServer((req, res) => {
  if (req.url === '/events/ndjson') {
    res.writeHead(200, {'Content-Type':'application/x-ndjson'})
    res.write('{"token":"雪"}\n')
    return // Stay open until the client aborts after receiving the first record.
  }
  res.writeHead(200, {'Content-Type': 'text/event-stream'})
  res.on('close', () => { canceled = true })
  res.write('data: ok\n\n')
})
http.listen(0, '127.0.0.1')
await once(http, 'listening')
const server = new WebSocketServer({server:http, path:'/chat'})
server.on('connection', socket => socket.on('message', data => {
  socket.send(data.toString())
  socket.send('push')
}))
const url = 'ws://127.0.0.1:' + http.address().port + '/chat'
const endpoint = 'http://127.0.0.1:' + http.address().port + '/events'
const mock = socket => {
  socket.accept()
  socket.onMessage(data => { socket.send(data); socket.send('push') })
}
try {
  for (const platform of ['ios', 'android']) {
    const input = join(dir, 'app.js'), bundle = input + '.hbc'
    writeFileSync(input, '(' + app + ')(' + JSON.stringify(url) + ');')
    execFileSync(process.execPath, ['src/pack.mjs', platform, input, bundle])
    for (const [websocket, mime] of [['none', 'text/event-stream'], [mock, 'application/x-ndjson'], ['device', null]]) {
      const ctx = {signal:AbortSignal.timeout(5000), timeoutMs:3000, appLog() {}}
      const sources = []
      const network = () => new Response(new ReadableStream({start(c) { sources.push(c) }}),
        {headers: mime ? {'content-type':mime + '; charset=utf-8'} : {}})
      const host = spawnHost(tester, bundle, process.env, ctx, network, undefined, websocket)
      async function until(expected) {
        for (let i = 0; i < 100; i++) {
          const {expo} = await host.request('report', {}, ctx)
          if (expo.includes(expected)) return expo
          await sleep(10)
        }
        assert.fail('missing ' + expected)
      }
      try {
        const events = await until(websocket === 'none' ? 'websocketFailed' : 'websocketClosed')
        if (websocket !== 'none') assert.deepEqual(events, ['hello','push','websocketClosed'])
        assert.equal(sources.length, 2)
        assert.equal(host.hasPendingWork(), false, 'headers should arrive before EOF: ' + mime)
        const bytes = new TextEncoder().encode('雪')
        for (const c of sources) { c.enqueue(bytes.slice(0,1)); c.enqueue(bytes.slice(1)) }
        await until('雪')
        await until('bytes:2')
        for (const c of sources) c.close()
        await until('done')
      } finally { await host.stop() }
    }
    // The CLI drains posted events between steps without waiting for a stream to end.
    const flow = join(dir, 'flow.mjs')
    writeFileSync(flow, `
      export const websocket = ${mock}
      export function network() {
        return new Response(new ReadableStream({
          start(c) { c.enqueue(new TextEncoder().encode('data: ok')) }
        }), {headers:{'content-type':'text/event-stream'}})
      }
      export default [['advance',{ms:16}], ['advance',{ms:16}], ['report']]
    `)
    const output = execFileSync(process.execPath, ['src/run.mjs', tester, bundle, flow, '--quiet'],
      {encoding:'utf8', timeout: 5000})
    const report = output.trim().split('\n').map(line => JSON.parse(line)).find(row => row.__petasosReport)
    assert.ok(report.expo.includes('push'))
    assert.ok(report.expo.includes('data: ok'))

    // An open stream and socket must not block the next command or leak into another attempt.
    {
      let canceled = 0, closed = 0
      const ctx = {signal: AbortSignal.timeout(5000), timeoutMs: 3000, appLog() {}}
      const network = () => new Response(new ReadableStream({cancel() { canceled++ }}),
        {headers: {'content-type':'text/event-stream'}})
      const host = spawnHost(tester, bundle, process.env, ctx, network, undefined, socket => {
        socket.onClose(() => closed++)
        socket.accept()
        socket.send('later', {delay: 160})
        socket.send(new Uint8Array([0, 255]))
      })
      try {
        for (let i = 0; i < 50; i++) {
          const {expo} = await host.request('report', {}, ctx)
          if (expo.includes('AP8=') && !host.hasPendingWork()) break
          await sleep(10)
        }
        assert.deepEqual((await host.request('report', {}, ctx)).expo, ['AP8='])
        await host.request('advance', {ms:160}, ctx)
        assert.deepEqual((await host.request('report', {}, ctx)).expo, ['AP8=', 'later'])
      } finally { await host.stop() }
      assert.equal(closed, 1)
      assert.equal(canceled, 2)
    }
    const example = join(process.env.PETASOS_RN ?? '.rn', 'bundles', 'index-' + platform + '.js')
    writeFileSync(input, readFileSync(example, 'utf8') + ';(' + rnApp + ')(...' + JSON.stringify([url, endpoint]) + ');')
    execFileSync(process.execPath, ['src/pack.mjs', platform, input, bundle, '--modules=core'])
    canceled = false
    const ctx = {signal: AbortSignal.timeout(8000), timeoutMs: 4000, appLog() {}}
    const host = spawnHost(tester, bundle, process.env, ctx, 'device', undefined, 'device')
    try {
      let events
      for (let i = 0; i < 100; i++) {
        events = (await host.request('report', {}, ctx)).expo
        if (events?.includes('closed') && events.includes('rejected-close') && events.includes('line:雪') && canceled) break
        await sleep(10)
      }
      assert.deepEqual(events.filter(e => e.startsWith('rejected')), ['rejected', 'rejected-close'])
      assert.deepEqual(events.filter(e => !e.startsWith('data:') && !e.startsWith('line:') && !e.startsWith('rejected')), ['hello', 'push', 'closed'])
      assert.ok(events.includes('line:雪'))
      assert.ok(events.includes('data: ok\n\n'))
      assert.ok(canceled)
    } finally { await host.stop() }
    console.log('PASS', platform, 'WebSocket, XHR SSE and NDJSON, Expo Fetch')
  }
} finally {
  server.close()
  http.close()
  http.closeAllConnections()
  rmSync(dir, {recursive:true, force:true})
}
