// Focused tests for e2e adapter labeled screenshots: Unicode, traversal avoidance, collisions, symlinks, UUID fallback.
import assert from 'node:assert/strict';
import {chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join, resolve} from 'node:path';
import {petasos} from '../adapters/e2e/index.ts';
import {reserveScreenshotFile, sanitizeScreenshotStem} from '../adapters/e2e/screenshot.ts';

const UUID_PNG = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/i;

// 1. Stem sanitization: ASCII, Japanese/Unicode, NFD->NFC, traversal, reserved names, UTF-8 byte truncation, UUID fallback
{
  assert.equal(sanitizeScreenshotStem('01-empty'), '01-empty');
  assert.equal(sanitizeScreenshotStem('01-empty.png'), '01-empty');
  assert.equal(sanitizeScreenshotStem('01-empty.PNG'), '01-empty');
  assert.equal(sanitizeScreenshotStem('signed in'), 'signed-in');
  assert.equal(sanitizeScreenshotStem('01-初期画面'), '01-初期画面');
  assert.equal(sanitizeScreenshotStem('追加後（確認）'), '追加後-確認');
  assert.equal(sanitizeScreenshotStem('cafe\u0301'), 'café');
  assert.equal(sanitizeScreenshotStem('checkout/01-cart'), 'checkout-01-cart');
  assert.equal(sanitizeScreenshotStem('../../etc/passwd'), 'etc-passwd');
  assert.equal(sanitizeScreenshotStem('..\\secret\\file'), 'secret-file');

  // Invalid / traversal-only / reserved -> undefined (triggers UUID fallback)
  for (const emptyLike of [undefined, '', '   ', '.', '..', '../..', '/', '\\', '.png', '..png', '...png', '---', '\0\n\t', 'CON', 'nul.txt', 'COM1']) {
    assert.equal(sanitizeScreenshotStem(emptyLike), undefined, `expected undefined for ${JSON.stringify(emptyLike)}`);
  }

  // Long Japanese label truncated cleanly by UTF-8 byte length <= 120 without splitting characters
  const longJa = sanitizeScreenshotStem('あ'.repeat(100));
  assert.ok(longJa && Buffer.byteLength(longJa, 'utf8') <= 120);
  assert.equal(longJa, 'あ'.repeat(40));
}

// 2. Reservation collisions: existing files, directories, valid/dangling symlinks, traversal defense
{
  const rootDir = mkdtempSync(join(tmpdir(), 'petasos-shot-reserve-'));
  const artifactsDir = join(rootDir, 'artifacts');
  const outsideExisting = join(rootDir, 'outside-existing.txt');
  const outsideDangling = join(rootDir, 'outside-dangling.png');
  mkdirSync(artifactsDir, {recursive: true});
  writeFileSync(outsideExisting, 'DO-NOT-OVERWRITE');
  try {
    // Existing regular file
    writeFileSync(join(artifactsDir, '01-empty.png'), 'existing');
    // Existing symlink pointing to an existing outside file
    symlinkSync(outsideExisting, join(artifactsDir, '01-empty-2.png'));
    // Existing dangling symlink pointing to a non-existent outside path
    symlinkSync(outsideDangling, join(artifactsDir, '01-empty-3.png'));
    // Existing directory with colliding name
    mkdirSync(join(artifactsDir, '01-empty-4.png'));

    const reserved = reserveScreenshotFile(artifactsDir, '01-empty');
    assert.equal(reserved.file, '01-empty-5.png');
    assert.equal(dirname(reserved.fullPath), resolve(artifactsDir));
    assert.equal(basename(reserved.file), reserved.file);
    assert.ok(!isAbsolute(reserved.file));
    assert.equal(readFileSync(outsideExisting, 'utf8'), 'DO-NOT-OVERWRITE');
    assert.equal(existsSync(outsideDangling), false);
    assert.equal(lstatSync(join(artifactsDir, '01-empty-2.png')).isSymbolicLink(), true);
    assert.equal(lstatSync(join(artifactsDir, '01-empty-3.png')).isSymbolicLink(), true);

    // Traversal label stays strictly inside artifactsDir
    const trav = reserveScreenshotFile(artifactsDir, '../../outside-escape');
    assert.equal(trav.file, 'outside-escape.png');
    assert.equal(dirname(trav.fullPath), resolve(artifactsDir));
    assert.equal(existsSync(join(rootDir, 'outside-escape.png')), false);

    // Unlabeled / traversal-only -> UUID fallback
    const fallback1 = reserveScreenshotFile(artifactsDir, undefined);
    const fallback2 = reserveScreenshotFile(artifactsDir, '../..');
    assert.match(fallback1.file, UUID_PNG);
    assert.match(fallback2.file, UUID_PNG);
    assert.notEqual(fallback1.file, fallback2.file);
  } finally {
    rmSync(rootDir, {recursive: true, force: true});
  }
}

// 3. Actual adapter output: concurrent calls across concurrent attempts, Japanese labels, symlink safety, failure cleanup
{
  const dir = mkdtempSync(join(tmpdir(), 'petasos-shot-adapter-'));
  const artifactsDir = join(dir, 'artifacts');
  const outsideFile = join(dir, 'secret.txt');
  writeFileSync(outsideFile, 'SAFE');
  mkdirSync(artifactsDir, {recursive: true});
  symlinkSync(outsideFile, join(artifactsDir, '01-empty.png'));
  const fakeTester = join(dir, 'shot-tester.mjs');
  const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  writeFileSync(fakeTester, `#!/usr/bin/env node
import {writeFileSync} from 'node:fs';
let count = 0;
let buf = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const nl = buf.indexOf(10);
    if (nl < 0) break;
    const len = Number(buf.subarray(0, nl).toString());
    if (buf.length < nl + 1 + len) break;
    const body = buf.subarray(nl + 1, nl + 1 + len).toString();
    buf = buf.subarray(nl + 1 + len);
    const m = /^\\$\\$petasos\\("([^"]+)", (.*)\\)$/.exec(body);
    if (!m) continue;
    const [, cmd, raw] = m;
    const arg = raw === 'undefined' ? undefined : JSON.parse(raw);
    if (cmd === 'screenshot') {
      if (process.env.SHOT_MODE === 'fail') {
        console.log(JSON.stringify({type: 'lc', ok: false, code: 'INTERNAL', error: 'screenshot failed'}));
        console.log(JSON.stringify({type: 'repl-eval-complete'}));
        continue;
      }
      const id = ++count;
      const delayMs = Number(process.env.SHOT_DELAY_MS ?? '15');
      const payload = process.env.SHOT_PAYLOAD
        ? Buffer.from(process.env.SHOT_PAYLOAD, 'utf8')
        : Buffer.from(${JSON.stringify(PNG_1X1)}, 'base64');
      setTimeout(() => {
        writeFileSync(arg, payload);
        console.log(JSON.stringify({type: 'lc', ok: true, value: {id}, virtualMs: 0, inFlight: 0}));
        console.log(JSON.stringify({type: 'repl-eval-complete'}));
      }, delayMs);
    } else if (cmd === 'report') {
      console.log(JSON.stringify({type: 'lc', ok: true, value: {unsupported: []}, virtualMs: 0, inFlight: 0}));
      console.log(JSON.stringify({type: 'repl-eval-complete'}));
    } else {
      console.log(JSON.stringify({type: 'lc', ok: true, value: {}, virtualMs: 0, inFlight: 0}));
      console.log(JSON.stringify({type: 'repl-eval-complete'}));
    }
  }
});
`);
  chmodSync(fakeTester, 0o755);
  try {
    const e1 = petasos({tester: fakeTester, bundle: join(dir, 'dummy.hbc'), platform: 'ios'});
    const e2 = petasos({tester: fakeTester, bundle: join(dir, 'dummy.hbc'), platform: 'ios'});
    const ctx1 = {signal: AbortSignal.timeout(10_000), artifactsDir, appLog() {}};
    const ctx2 = {signal: AbortSignal.timeout(10_000), artifactsDir, appLog() {}};
    await Promise.all([e1.startAttempt(ctx1), e2.startAttempt(ctx2)]);
    const op = () => ({signal: AbortSignal.timeout(10_000), timeoutMs: 5000});

    // Two concurrent attempts + multiple concurrent calls sharing artifactsDir with an existing symlink at 01-empty.png
    const concurrent = await Promise.all([
      e1.artifacts.screenshot('01-empty', op()),
      e2.artifacts.screenshot('01-empty', op()),
      e1.artifacts.screenshot('01-empty', op()),
      e2.artifacts.screenshot('01-empty', op()),
      e1.artifacts.screenshot('02-追加後', op()),
      e2.artifacts.screenshot('02-追加後', op()),
      e1.artifacts.screenshot('../../traversal-attempt', op()),
      e2.artifacts.screenshot(undefined, op()),
    ]);
    assert.equal(new Set(concurrent).size, concurrent.length, `expected unique filenames, got ${JSON.stringify(concurrent)}`);
    const emptyFiles = concurrent.slice(0, 4).sort();
    assert.deepEqual(emptyFiles, ['01-empty-2.png', '01-empty-3.png', '01-empty-4.png', '01-empty-5.png']);
    assert.deepEqual(concurrent.slice(4, 6).sort(), ['02-追加後-2.png', '02-追加後.png']);
    assert.equal(concurrent[6], 'traversal-attempt.png');
    assert.match(concurrent[7], UUID_PNG);
    assert.equal(readFileSync(outsideFile, 'utf8'), 'SAFE');
    for (const rel of concurrent) {
      assert.ok(!isAbsolute(rel) && !rel.includes('/') && !rel.includes('\\') && !rel.includes('..'));
      const bytes = readFileSync(join(artifactsDir, rel));
      assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a');
    }

    // Failed screenshot leaves no placeholder file in artifactsDir
    const eFail = petasos({tester: fakeTester, bundle: join(dir, 'dummy.hbc'), platform: 'ios', env: {SHOT_MODE: 'fail'}});
    const ctxFail = {signal: AbortSignal.timeout(10_000), artifactsDir, appLog() {}};
    await eFail.startAttempt(ctxFail);
    await assert.rejects(eFail.artifacts.screenshot('fail-shot', op()), /screenshot failed/);
    assert.equal(existsSync(join(artifactsDir, 'fail-shot.png')), false);
    await eFail.endAttempt(ctxFail);

    // 4. Late host write after caller timeout must NOT overwrite another adapter's published screenshot
    const raceArtifactsDir = join(dir, 'race-artifacts');
    mkdirSync(raceArtifactsDir, {recursive: true});
    const slowAdapter = petasos({
      tester: fakeTester,
      bundle: join(dir, 'dummy.hbc'),
      platform: 'ios',
      env: {SHOT_DELAY_MS: '180', SHOT_PAYLOAD: 'SLOW'},
    });
    const fastAdapter = petasos({
      tester: fakeTester,
      bundle: join(dir, 'dummy.hbc'),
      platform: 'ios',
      env: {SHOT_DELAY_MS: '0', SHOT_PAYLOAD: 'FAST'},
    });
    const slowCtx = {signal: AbortSignal.timeout(10_000), artifactsDir: raceArtifactsDir, appLog() {}};
    const fastCtx = {signal: AbortSignal.timeout(10_000), artifactsDir: raceArtifactsDir, appLog() {}};
    await Promise.all([slowAdapter.startAttempt(slowCtx), fastAdapter.startAttempt(fastCtx)]);
    try {
      await assert.rejects(
        slowAdapter.artifacts.screenshot('same', {signal: AbortSignal.timeout(10_000), timeoutMs: 40}),
        err => err?.code === 'OPERATION_TIMEOUT',
      );
      const fastFile = await fastAdapter.artifacts.screenshot('same', op());
      assert.equal(fastFile, 'same.png');
      assert.equal(readFileSync(join(raceArtifactsDir, fastFile), 'utf8'), 'FAST');
      // Wait for slowAdapter's host to finish its late write
      await new Promise(r => setTimeout(r, 260));
      assert.equal(readFileSync(join(raceArtifactsDir, fastFile), 'utf8'), 'FAST');
      assert.deepEqual(readdirSync(raceArtifactsDir), ['same.png']);
    } finally {
      await Promise.all([slowAdapter.endAttempt(slowCtx), fastAdapter.endAttempt(fastCtx)]);
    }

    await Promise.all([e1.endAttempt(ctx1), e2.endAttempt(ctx2)]);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

console.log('ok  screenshot-labels');
