// Regression tests for PR 1: Host lifecycle, two-timer timeout separation (#18), and sticky host failures.
import assert from 'node:assert/strict';
import {chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {petasos} from '../adapters/e2e/index.ts';

const dir = mkdtempSync(join(tmpdir(), 'petasos-lifecycle-'));
const cmdLog = join(dir, 'cmds.json');
const fakeHost = join(dir, 'fake-host.mjs');
writeFileSync(fakeHost, `#!/usr/bin/env node
import {writeFileSync} from 'node:fs';
const seen = [];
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
    seen.push({cmd, arg});
    writeFileSync(${JSON.stringify(cmdLog)}, JSON.stringify(seen));
    const reply = value => {
      console.log(JSON.stringify({type: 'lc', ok: true, value, virtualMs: 0, inFlight: 0}));
      console.log(JSON.stringify({type: 'repl-eval-complete'}));
    };
    if (cmd === 'launch' && arg?.appKey === 'hang-launch') {
      console.log('boot log before launch hang');
      setInterval(() => {}, 1000);
      continue;
    }
    if (cmd === 'launch') {
      console.log('host booted ok');
      reply({});
      continue;
    }
    if (cmd === 'swipe') {
      setTimeout(() => reply({}), 220);
      continue;
    }
    if (cmd === 'perform' && arg?.id === 'hang') {
      console.log('stuck inside perform');
      setInterval(() => {}, 1000);
      continue;
    }
    if (cmd === 'perform' && arg?.id === 'crash') {
      process.exit(42);
    }
    if (cmd === 'observe') {
      reply({
        root: {id: 'root', role: 'generic', rect: {x: 0, y: 0, width: 320, height: 640}, states: {}, children: []},
        viewport: {width: 320, height: 640},
        keyboardVisible: false,
      });
      continue;
    }
    if (cmd === 'report') {
      reply({unsupported: []});
      continue;
    }
    reply({});
  }
});
`);
chmodSync(fakeHost, 0o755);

const attemptCtx = () => ({signal: AbortSignal.timeout(10_000), artifactsDir: dir, appLog() {}});
const opCtx = timeoutMs => ({signal: AbortSignal.timeout(timeoutMs + 2000), timeoutMs});

try {
  // 1. Caller deadline < host watchdog rejects with OPERATION_TIMEOUT, keeps host alive, and skips unsent queued commands (#18)
  {
    const engine = petasos({
      tester: fakeHost,
      bundle: join(dir, 'dummy.hbc'),
      platform: 'ios',
      env: {PETASOS_HOST_TIMEOUT_MS: '2000'},
    });
    const ctx = attemptCtx();
    await engine.startAttempt(ctx);

    // Slow swipe (220ms) with short caller budget (60ms) -> OPERATION_TIMEOUT, host stays alive
    const swipePromise = engine.performAt({x: 100, y: 300}, {kind: 'swipeTo', target: {x: 100, y: 100}}, opCtx(60));
    // Queued behind swipe with 80ms caller budget -> expires in queue, MUST NOT be sent to host
    const queuedTap = engine.performAt({x: 10, y: 10}, {kind: 'tap'}, opCtx(80));

    await assert.rejects(swipePromise, err => err.code === 'OPERATION_TIMEOUT' && /did not finish swipe/.test(err.message));
    await assert.rejects(queuedTap, err => err.code === 'OPERATION_TIMEOUT');

    // Host is still healthy: observe drains after the 220ms swipe completes and succeeds
    const snap = await engine.observe(opCtx(2000));
    assert.equal(snap.viewport.width, 320);

    // Verify queued tapAt was never written to host stdin
    const cmds = JSON.parse(readFileSync(cmdLog, 'utf8'));
    assert.equal(cmds.some(c => c.cmd === 'tapAt'), false, 'expired queued command must not be sent');

    await engine.settleAttempt(opCtx(2000));
    await engine.endAttempt(ctx);
  }

  // 2. Host watchdog kills a genuinely hung host even after caller timed out with OPERATION_TIMEOUT,
  //    and settleAttempt fails with the sticky host timeout + log tail.
  {
    const engine = petasos({
      tester: fakeHost,
      bundle: join(dir, 'dummy.hbc'),
      platform: 'ios',
      env: {PETASOS_HOST_TIMEOUT_MS: '250'},
    });
    const ctx = attemptCtx();
    await engine.startAttempt(ctx);

    await assert.rejects(
      engine.perform({id: 'hang'}, {kind: 'tap'}, opCtx(50)),
      err => err.code === 'OPERATION_TIMEOUT',
    );
    // Wait for watchdog (250ms) to kill the hung host, then settleAttempt must fail with log tail
    await new Promise(r => setTimeout(r, 320));
    await assert.rejects(
      engine.settleAttempt(opCtx(1000)),
      err => err.code === 'ENGINE_FAILURE' && /Petasos host timed out during perform/.test(err.message) && /stuck inside perform/.test(err.message),
    );
    await engine.endAttempt(ctx);
  }

  // 3. Sticky host failure: catching a host crash in try/catch must NOT allow settleAttempt() to pass
  {
    const engine = petasos({
      tester: fakeHost,
      bundle: join(dir, 'dummy.hbc'),
      platform: 'ios',
    });
    const ctx = attemptCtx();
    await engine.startAttempt(ctx);

    let caught;
    try {
      await engine.perform({id: 'crash'}, {kind: 'tap'}, opCtx(1000));
    } catch (e) {
      caught = e;
    }
    assert.ok(caught && /exit code 42/.test(caught.message));
    // Even though the test caught the crash, settleAttempt MUST fail!
    await assert.rejects(
      engine.settleAttempt(opCtx(1000)),
      err => err.code === 'ENGINE_FAILURE' && /exit code 42/.test(err.message),
    );
    await engine.endAttempt(ctx);
  }

  // 4. Pre-launch timeout fails terminally with log tail even when timeoutMs < PETASOS_HOST_TIMEOUT_MS
  {
    const {spawnHost} = await import('../adapters/e2e/host.ts');
    const host = spawnHost(
      fakeHost,
      join(dir, 'dummy.hbc'),
      {...process.env, PETASOS_HOST_TIMEOUT_MS: '5000'},
      attemptCtx(),
    );
    await assert.rejects(
      host.request('launch', {appKey: 'hang-launch'}, opCtx(120)),
      err => err.code === 'ENGINE_FAILURE' && /Petasos host timed out during launch/.test(err.message) && /boot log before launch hang/.test(err.message),
    );
    await host.stop();
  }

  console.log('ok  host-lifecycle');
} finally {
  rmSync(dir, {recursive: true, force: true});
}
