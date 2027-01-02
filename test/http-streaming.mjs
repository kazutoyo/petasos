// Verify delivery through the packed runtime, including delayed headers and split binary chunks.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as sleep} from 'node:timers/promises'
import {spawnHost} from '../adapters/e2e/host.ts'
import {streams} from '../src/network.mjs'

{
  const delivered = [], failures = []
  const streaming = streams(async event => { delivered.push(event) }, error => failures.push(error))
  async function eventually(predicate) {
    for (let i = 0; i < 100; i++) {
      if (predicate()) return
      await sleep(1)
    }
    assert.fail('timed out waiting for stream event')
  }
  let controller
  const body = new ReadableStream({start(c) { controller = c }})
  streaming.register(901, body, false)
  assert.equal(streaming.busy(), true, 'an unfinished response body is network work')
  streaming.ready(901)
  controller.enqueue(Uint8Array.of(7))
  await eventually(() => delivered.some(event => event.stream === 'data'))
  assert.equal(streaming.busy(), true, 'an open reader stays busy after its first chunk')
  controller.close()
  await eventually(() => delivered.some(event => event.stream === 'end'))
  await eventually(() => !streaming.busy())
  streaming.register(902, new ReadableStream({start() {}}), false)
  streaming.ready(902)
  assert.equal(streaming.busy(), true)
  streaming.cancel(902)
  assert.equal(streaming.busy(), false, 'cancellation releases the busy reader')
  assert.deepEqual(failures, [])
  console.log('PASS stream busy lifecycle')
}

function app() {
  const events = __petasos.expo = []
  globalThis.__rctDeviceEventEmitter = {emit(name, args) {
    if (name === 'didReceiveNetworkDataProgress') events.push('progress:' + args.slice(1).join('/'))
    if (name === 'didReceiveNetworkData') events.push('xhr:' + args[1])
  }}
  const http = __turboModuleProxy('Networking')
  const url = 'https://example.test/binary'
  if (__petasosConfig.platform === 'ios')
    http.sendRequest({method:'GET', url, headers:{}, responseType:'base64', incrementalUpdates:true}, () => {})
  else http.sendRequest('GET', url, 1, [], null, 'base64', true, 0)
  const {NativeResponse, NativeRequest} = expo.modules.ExpoFetchModule
  for (const path of ['bytes', 'json', 'error', 'abort']) start(path)
  function start(path) {
    const response = new NativeResponse()
    new NativeRequest(response).start('https://example.test/' + path, {}).then(async () => {
      events.push('headers:' + path)
      if (path === 'json') {
        events.push('json:' + JSON.parse(await response.text()).value)
        return
      }
      response.addListener('didReceiveResponseData', data => {
        events.push(path + ':' + Array.from(data).join(','))
        if (path === 'abort') response.cancelStreaming()
      })
      response.addListener('didFailWithError', () => events.push('failed:' + path))
      response.addListener('didComplete', () => events.push('end:' + path))
      await response.startStreaming()
    })
  }
}

const tester = process.env.PETASOS_TESTER ?? join(process.env.PETASOS_RN ?? '.rn', 'private/react-native-fantom/build/tester-opt/fantom_tester')
const dir = mkdtempSync(join(tmpdir(), 'petasos-http-'))
try {
  const input = join(dir, 'app.js'), bundle = input + '.hbc'
  writeFileSync(input, '(' + app + ')();')
  for (const platform of ['ios', 'android']) {
    execFileSync(process.execPath, ['src/pack.mjs', platform, input, bundle])
    const sources = new Map(), canceled = []
    const network = request => {
      const path = new URL(request.url).pathname.slice(1)
      const headers = path === 'json' ? {'Content-Type':'application/json', 'x-petasos-delay':'160'} :
        {'Content-Type':'application/octet-stream', 'Content-Length':'4'}
      return new Response(new ReadableStream({
        start(c) { sources.set(path, c) }, cancel() { canceled.push(path) },
      }), {headers})
    }
    const ctx = {signal:AbortSignal.timeout(6000), timeoutMs:3000, appLog() {}}
    const host = spawnHost(tester, bundle, process.env, ctx, network)
    async function until(...expected) {
      let events
      for (let i = 0; i < 100; i++) {
        events = (await host.request('report', {}, ctx)).expo
        if (expected.every(item => events.includes(item))) return events
        await sleep(10)
      }
      assert.fail(JSON.stringify({expected, events}))
    }
    try {
      const initial = await until('headers:bytes','headers:error','headers:abort')
      assert.ok(!initial.includes('headers:json'))
      for (const name of ['binary','bytes','abort']) sources.get(name).enqueue(Uint8Array.of(255))
      sources.get('error').error(Error('interrupted'))
      sources.get('json').enqueue(new TextEncoder().encode('{"value":'))
      const partial = await until('progress:1/4','bytes:255','abort:255','failed:error')
      assert.ok(!partial.some(item => item.startsWith('xhr:')))
      assert.deepEqual(canceled, ['abort'])
      await host.request('advance', {ms:160}, ctx)
      await until('headers:json')
      sources.get('json').enqueue(new TextEncoder().encode('"雪"}'))
      for (const name of ['binary','bytes']) sources.get(name).enqueue(Uint8Array.of(0,1,2))
      await until('bytes:0,1,2','progress:4/4')
      for (const name of ['binary','bytes','json']) sources.get(name).close()
      await until('xhr:/wABAg==','end:bytes','json:雪')
      console.log('PASS', platform, 'HTTP binary progress, delayed JSON, error and cancellation')
    } finally { await host.stop() }
  }
} finally { rmSync(dir, {recursive:true, force:true}) }
