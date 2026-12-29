// Regression tests for PR 4 (#12 ImageLoader TurboModule mock on iOS & Android).
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';

const root = resolve(import.meta.dirname, '..');
const tester = join(process.env.PETASOS_RN ?? join(root, '.rn'), 'private/react-native-fantom/build/tester-opt/fantom_tester');
// 60 x 40 red PNG
const redPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAADwAAAAoCAIAAAAt2Q6oAAAATUlEQVR4nO3OAQkAMBDEsPNv+iejHRQiILvtO/ygtBg/KC3GD0qL8YPSYvygtBg/KC3GD0qL8YPSYvygtBg/KC3GD0qL8YPSYvygtNgDHypXKIKLo1cAAAAASUVORK5CYII=';

function appScript(b64) {
  const results = __petasos.expo = {};
  const loader = __turboModuleProxy('ImageLoader');
  const ios = __petasosConfig.platform === 'ios';

  loader.getSize('https://example.test/red.png')
    .then(size => { results.getSize = size; })
    .catch(err => { results.getSizeErr = err.message; });

  loader.getSizeWithHeaders('https://example.test/auth.png', {Authorization: 'Bearer tok'})
    .then(size => { results.getSizeWithHeaders = size; })
    .catch(err => { results.getSizeWithHeadersErr = err.message; });

  loader.getSize('https://example.test/missing.png')
    .then(size => { results.missingSize = size; })
    .catch(err => { results.missingErr = err.message; });

  const dataUri = 'data:image/png;base64,' + b64;
  loader.getSize(dataUri)
    .then(size => { results.dataSize = size; })
    .catch(err => { results.dataErr = err.message; });

  __petasos.after(64, () => {
    const prefetch = ios
      ? loader.prefetchImage('https://example.test/red.png')
      : loader.prefetchImage('https://example.test/red.png', 7);
    prefetch.then(ok => { results.prefetch = ok; }).catch(err => { results.prefetchErr = err.message; });

    if (ios) {
      loader.prefetchImageWithMetadata('https://example.test/red.png', 'App', 1)
        .then(ok => { results.prefetchMeta = ok; });
    } else {
      loader.abortRequest(7);
      results.abortOk = true;
    }

    loader.queryCache(['https://example.test/red.png', 'https://example.test/missing.png', dataUri])
      .then(cache => { results.cache = cache; });
  });
}

const dir = mkdtempSync(join(root, '.image-loader-'));
try {
  const script = join(dir, 'app.js');
  const packed = join(dir, 'app.hbc');
  writeFileSync(script, `(${appScript})(${JSON.stringify(redPngB64)});`);

  for (const platform of ['ios', 'android']) {
    execFileSync(process.execPath, [join(root, 'src/pack.mjs'), platform, script, packed]);
    const respond = (id, status, body) => ['respond', {id, status, headers: [['content-type', 'image/png']], url: 'https://example.test/' + id, body}];
    const input = [
      ['report'],
      respond(1, 200, redPngB64),
      respond(2, 200, redPngB64),
      respond(3, 404, null),
      ['advance', {ms: 128}],
      ['report'],
    ].map(args => {
      const source = '$$petasos(...' + JSON.stringify(args) + ')';
      return Buffer.byteLength(source) + '\n' + source;
    }).join('');

    const out = execFileSync(tester, ['--bundlePath', packed, '--interactive', '--minLogLevel', 'error'], {input, encoding: 'utf8'});
    const messages = out.trim().split('\n').map(line => JSON.parse(line));
    const requests = messages.filter(m => m.type === 'request');
    // Only 3 network requests: red.png, auth.png, missing.png (prefetch reused cache, data URI stayed local)
    assert.equal(requests.length, 3, `expected 3 requests on ${platform}, got ${requests.length}`);
    assert.equal(requests[0].url, 'https://example.test/red.png');
    assert.equal(requests[0].image, true);
    assert.equal(requests[1].url, 'https://example.test/auth.png');
    assert.deepEqual(requests[1].headers, [['Authorization', 'Bearer tok']]);
    assert.equal(requests[2].url, 'https://example.test/missing.png');

    const replies = messages.filter(m => m.type === 'lc');
    const results = replies.at(-1).value.expo;
    const expectedSize = platform === 'ios' ? [60, 40] : {width: 60, height: 40};
    assert.deepEqual(results.getSize, expectedSize);
    assert.deepEqual(results.getSizeWithHeaders, {width: 60, height: 40});
    assert.deepEqual(results.dataSize, expectedSize);
    assert.match(results.missingErr, /Could not load image/);
    assert.equal(results.prefetch, true);
    if (platform === 'ios') assert.equal(results.prefetchMeta, true);
    else assert.equal(results.abortOk, true);
    assert.deepEqual(results.cache, {
      'https://example.test/red.png': 'memory',
      ['data:image/png;base64,' + redPngB64]: 'memory',
    });
    assert.deepEqual(replies.at(-1).value.unsupported, []);
    console.log(`ok  image-loader (${platform})`);
  }
} finally {
  rmSync(dir, {recursive: true, force: true});
}
