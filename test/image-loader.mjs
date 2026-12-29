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

  // Concurrent unauthenticated + authenticated requests on the same URI must NOT coalesce
  loader.getSize('https://example.test/protected.png')
    .then(size => { results.unauthSize = size; })
    .catch(err => { results.unauthErr = err.message; });
  loader.getSizeWithHeaders('https://example.test/protected.png', {Authorization: 'Bearer secret'})
    .then(size => { results.protectedSize = size; })
    .catch(err => { results.protectedErr = err.message; });

  if (!ios) {
    // Standalone prefetch abort cancels the underlying network request and rejects
    loader.prefetchImage('https://example.test/aborted.png', 99)
      .then(ok => { results.abortedOk = ok; })
      .catch(err => { results.abortedErr = err.message; });
    loader.abortRequest(99);

    // Shared in-flight abort cancels only the aborted prefetch, leaving getSize alive
    loader.getSize('https://example.test/shared.png')
      .then(size => { results.sharedGetSize = size; })
      .catch(err => { results.sharedGetSizeErr = err.message; });
    loader.prefetchImage('https://example.test/shared.png', 100)
      .then(ok => { results.sharedPrefetchOk = ok; })
      .catch(err => { results.sharedPrefetchErr = err.message; });
    loader.abortRequest(100);
  }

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
      respond(1, 200, redPngB64), // red.png
      respond(2, 200, redPngB64), // auth.png
      respond(3, 404, null),      // missing.png
      respond(4, 401, null),      // protected.png (unauth)
      respond(5, 200, redPngB64), // protected.png (with Authorization)
      ...(platform === 'android' ? [respond(7, 200, redPngB64)] : []), // shared.png (id 6 was aborted.png!)
      ['advance', {ms: 128}],
      ['report'],
    ].map(args => {
      const source = '$$petasos(...' + JSON.stringify(args) + ')';
      return Buffer.byteLength(source) + '\n' + source;
    }).join('');

    const out = execFileSync(tester, ['--bundlePath', packed, '--interactive', '--minLogLevel', 'error'], {input, encoding: 'utf8'});
    const messages = out.trim().split('\n').map(line => JSON.parse(line));
    const requests = messages.filter(m => m.type === 'request');
    const aborts = messages.filter(m => m.type === 'abort');
    // iOS: 5 requests (red, auth, missing, protected unauth, protected auth)
    // Android: 7 requests (+ aborted, shared) and 1 abort (id 6 = aborted.png, NOT shared.png!)
    assert.equal(requests.length, platform === 'ios' ? 5 : 7, `unexpected request count on ${platform}: ${requests.length}`);
    assert.equal(requests[0].url, 'https://example.test/red.png');
    assert.equal(requests[0].image, true);
    assert.equal(requests[1].url, 'https://example.test/auth.png');
    assert.deepEqual(requests[1].headers, [['Authorization', 'Bearer tok']]);
    assert.equal(requests[2].url, 'https://example.test/missing.png');
    assert.equal(requests[3].url, 'https://example.test/protected.png');
    assert.deepEqual(requests[3].headers, []);
    assert.equal(requests[4].url, 'https://example.test/protected.png');
    assert.deepEqual(requests[4].headers, [['Authorization', 'Bearer secret']]);
    if (platform === 'android') {
      assert.deepEqual(aborts.map(a => a.id), [6], `expected only aborted.png (id 6) to abort, got ${JSON.stringify(aborts)}`);
    }

    const replies = messages.filter(m => m.type === 'lc');
    const results = replies.at(-1).value.expo;
    const expectedSize = platform === 'ios' ? [60, 40] : {width: 60, height: 40};
    assert.deepEqual(results.getSize, expectedSize);
    assert.deepEqual(results.getSizeWithHeaders, {width: 60, height: 40});
    assert.deepEqual(results.dataSize, expectedSize);
    assert.match(results.missingErr, /Could not load image/);
    assert.match(results.unauthErr, /Could not load image/);
    assert.deepEqual(results.protectedSize, {width: 60, height: 40});
    assert.equal(results.prefetch, true);
    if (platform === 'ios') {
      assert.equal(results.prefetchMeta, true);
    } else {
      assert.equal(results.abortOk, true);
      assert.match(results.abortedErr, /aborted/i);
      assert.equal(results.abortedOk, undefined);
      assert.match(results.sharedPrefetchErr, /aborted/i);
      assert.deepEqual(results.sharedGetSize, {width: 60, height: 40});
    }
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
