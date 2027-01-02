import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {answer} from '../src/network.mts';

const root = resolve(import.meta.dirname, '..');
const tester = join(process.env.PETASOS_RN ?? join(root, '.rn'), 'private/react-native-fantom/build/tester-opt/fantom_tester');
const dir = mkdtempSync(join(root, '.network-'));
function bundle() {
  const events = __petasos.expo = [];
  globalThis.__rctDeviceEventEmitter = {emit(name, args) {
    events.push([name, ...args]);
    if (name === 'didReceiveNetworkData' && typeof args[1] === 'object') {
      const reader = __turboModuleProxy('FileReaderModule');
      reader.readAsText(args[1], 'UTF-8').then(value => events.push(['text', value]));
      reader.readAsDataURL(args[1]).then(value => events.push(['data', value]));
    }
  }};
  const networking = __turboModuleProxy('Networking');
  function post(id, data, responseType, timeout = 0) {
    const url = 'https://example.test/' + id;
    if (__petasosConfig.platform === 'ios') {
      networking.sendRequest({method: 'POST', url, headers: {}, data, responseType, timeout}, n => {
        if (id !== n) throw Error('request ID');
      });
    } else networking.sendRequest('POST', url, id, [['Content-Type', 'text/plain']], data, responseType, false, timeout);
  }
  post(1, {string: '雪'}, 'blob');
  post(2, {base64: '/w=='}, 'base64');
  post(3, {formData: [{headers: {'content-disposition': 'form-data; name="field"'}, string: 'ok'}]}, 'text', 32);
  post(4, {}, 'text');
  networking.abortRequest(4);
  __turboModuleProxy('NitroModules').install();
  const proxy = NitroModulesProxy;
  const fetch = proxy.createHybridObject('NitroFetch');
  const client = proxy.box(fetch).unbox().createClient();
  const storage = proxy.createHybridObject('NativeStorage');
  storage.setString('a', 'b');
  events.push(['hybrids', proxy.hasHybridObject('NitroCronet'), proxy.isHybridObject(client), fetch.equals(fetch), storage.getString('a')]);
  const url = 'https://example.test/list';
  const req = {url, headers: [{key: 'PrefetchKey', value: 'list'}]};
  client.prefetch(req);
  client.request(req).then(r => events.push(['cache', r.status, r.redirected, r.headers.at(-1).key, r.bodyString]));
  client.requestWithEvents({url, followRedirects: false}, {responseBytes: true},
    info => events.push(['start', info.httpStatusCode]), chunk => events.push(['chunk', chunk.byteLength]),
    loaded => events.push(['progress', loaded])).then(r => events.push(['bytes', r.bodyBytes.byteLength]));
  client.request({url, requestId: 'cancel'}).catch(e => events.push(['cancel', e.message]));
  client.cancelRequest('cancel');
  const builder = proxy.createHybridObject('NitroCronet').newUrlRequestBuilder(url);
  builder.onFailed((_, e) => events.push(['failed', e.message]));
  builder.build().start();
}

try {
  const script = join(dir, 'app.js'), packed = join(dir, 'app.hbc');
  writeFileSync(script, '(' + bundle + ')();');
  for (const platform of ['ios', 'android']) {
    execFileSync(process.execPath, [join(root, 'src/pack.mts'), platform, script, packed]);
    const respond = (id, body, delay = 0) => ['respond', {id, delay, status: 200, headers: [['content-type', 'text/plain']], url: 'https://example.test/end', body}];
    const input = [['report'], respond(1, '6Zuq'), respond(2, '/w=='), respond(5, 'b2s=', 16), respond(6, '/w=='),
      ['respond', {id: 8, error: 'offline'}], ['advance', {ms: 48}], ['report']].map(args => {
      const source = '$$petasos(...' + JSON.stringify(args) + ')';
      return Buffer.byteLength(source) + '\n' + source;
    }).join('');
    const out = execFileSync(tester, ['--bundlePath', packed, '--interactive', '--minLogLevel', 'error'], {input, encoding: 'utf8'});
    const messages = out.trim().split('\n').map(line => JSON.parse(line));
    const requests = messages.filter(m => m.type === 'request');
    assert.equal(requests.length, 8);
    assert.equal(requests[0].body, '6Zuq');
    assert.equal(requests[1].body, '/w==');
    const form = await answer(async request => Response.json((await request.formData()).get('field')), requests[2], new AbortController().signal);
    assert.equal(Buffer.from(form.body, 'base64').toString(), '"ok"');
    assert.deepEqual(requests[4].headers, []);
    assert.equal(requests[5].redirect, 'manual');
    assert.deepEqual(messages.filter(m => m.type === 'abort').map(m => m.id), [4, 7, 3]);
    const replies = messages.filter(m => m.type === 'lc');
    assert.deepEqual(replies.map(r => r.inFlight), [6, 5, 4, 3, 2, 1, 0, 0]);
    assert.deepEqual(replies.map(r => r.pending), [6, 5, 4, 4, 3, 2, 0, 0]);
    // A timeout after the transfer but before virtual delivery cancels only the delayed callback.
    const delayedInput = [respond(3, 'b2s=', 80), ['advance', {ms: 48}], ['advance', {ms: 80}], ['report']].map(args => {
      const source = '$$petasos(...' + JSON.stringify(args) + ')';
      return Buffer.byteLength(source) + '\n' + source;
    }).join('');
    const delayed = execFileSync(tester, ['--bundlePath', packed, '--interactive', '--minLogLevel', 'error'],
      {input: delayedInput, encoding: 'utf8'}).trim().split('\n').map(line => JSON.parse(line));
    const delayedReplies = delayed.filter(m => m.type === 'lc');
    assert.deepEqual(delayedReplies.map(r => r.pending - r.inFlight), [1, 0, 0, 0]);
    assert.ok(!delayed.some(m => m.type === 'abort' && m.id === 3));
    assert.deepEqual(delayedReplies.at(-1).value.expo.filter(e => e[0] === 'didCompleteNetworkResponse' && e[1] === 3),
      [['didCompleteNetworkResponse', 3, 'The request timed out.', true]]);
    const events = replies.at(-1).value.expo;
    for (const expected of [['text', '雪'], ['data', 'data:text/plain;base64,6Zuq'], ['didReceiveNetworkData', 2, '/w=='],
      ['didSendNetworkData', 1, 3, 3], ['didCompleteNetworkResponse', 3, 'The request timed out.', true],
      ['hybrids', true, true, true, 'b'], ['cache', 200, true, 'nitroPrefetched', 'ok'], ['start', 200],
      ['chunk', 1], ['progress', 1], ['bytes', 1], ['cancel', platform === 'ios' ? 'cancelled' : 'Cronet canceled'], ['failed', 'offline']])
      assert.ok(events.some(e => JSON.stringify(e) === JSON.stringify(expected)), 'Missing ' + expected);
    console.log('PASS', platform, 'Networking, blobs, timeout, abort, NitroFetch, NitroCronet and NativeStorage');
  }
} finally {
  rmSync(dir, {recursive: true});
}

const signal = new AbortController().signal;
const message = {id: 1, method: 'GET', url: 'https://example.test/items', headers: [['authorization', 'test']], body: null};
for (const network of ['none', () => undefined]) {
  const result = await answer(network, message, signal);
  assert.equal(result.error, 'Network request failed: GET https://example.test/items');
}
const redirect = request => {
  if (request.url === message.url) return Response.redirect('https://other.test/list');
  return request.headers.has('authorization') ? undefined : new Response('ok', {headers: {'x-petasos-delay': '1500'}});
};
const followed = await answer(redirect, message, signal);
assert.equal(followed.url, 'https://other.test/list');
assert.equal(followed.delay, 1500);
assert.equal(new Headers(followed.headers).has('x-petasos-delay'), false);
assert.equal((await answer(redirect, {...message, redirect: 'manual'}, signal)).status, 302);
const original = globalThis.fetch;
try {
  const calls = [];
  globalThis.fetch = async request => {
    calls.push(request.url);
    return Response.redirect('data:text/plain,blocked');
  };
  assert.ok((await answer('device', message, signal)).error);
  assert.deepEqual(calls, [message.url]);
} finally {
  globalThis.fetch = original;
}
console.log('PASS offline, redirects, virtual delay header and device scheme restriction');
