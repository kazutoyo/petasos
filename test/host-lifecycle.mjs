// Regression tests for PR 1: Host lifecycle, two-timer timeout separation (#18), and sticky host failures.
import assert from 'node:assert/strict';
import {chmodSync, existsSync, statSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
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
    if (cmd === 'launch' && process.env.FAKE_LAUNCH_CRASH === '1') {
      console.log('relaunch crash');
      process.exit(42);
    }
    if (cmd === 'launch') {
      console.log('host booted ok');
      reply({});
      continue;
    }
    if (cmd === 'swipe') {
      if (process.env.FAKE_FAST_SWIPE === '1') reply({moved: false});
      else setTimeout(() => reply({moved: false}), 220);
      continue;
    }
    if (cmd === 'perform' && arg?.id === 'fast-log') {
      setTimeout(() => {
        process.stdout.write(
          'fast-log finishing\\n' +
          JSON.stringify({type: 'lc', ok: true, value: {}, virtualMs: 0, inFlight: 0}) + '\\n' +
          JSON.stringify({type: 'repl-eval-complete'}) + '\\n'
        );
      }, 10);
      continue;
    }
    if (cmd === 'perform' && arg?.id === 'late-crash') {
      setTimeout(() => {
        console.log(JSON.stringify({type: 'lc', ok: false, code: 'APP_CRASHED', error: 'the app crashed: boom', virtualMs: 0, inFlight: 0}));
        console.log(JSON.stringify({type: 'repl-eval-complete'}));
      }, 120);
      continue;
    }
    if (cmd === 'perform' && arg?.id === 'unsupported-direct') {
      console.log(JSON.stringify({type: 'lc', ok: false, code: 'UNSUPPORTED_NATIVE', error: 'direct unsupported: Foo.bar', unsupported: ['Foo.bar'], virtualMs: 0, inFlight: 0}));
      console.log(JSON.stringify({type: 'repl-eval-complete'}));
      continue;
    }
    if (cmd === 'perform' && arg?.id === 'late-network') {
      setTimeout(() => {
        console.log(JSON.stringify({type: 'request', id: 1, url: 'https://example.test/late', method: 'GET', headers: {}}));
        reply({});
      }, 150);
      continue;
    }
    if (cmd === 'respond') {
      console.log(JSON.stringify({type: 'lc', ok: false, code: 'UNSUPPORTED_NATIVE', error: 'late native error', unsupported: ['LateModule.foo'], virtualMs: 0, inFlight: 0}));
      console.log(JSON.stringify({type: 'repl-eval-complete'}));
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
      const hadDirect = seen.some(c => c.cmd === 'perform' && c.arg?.id === 'unsupported-direct');
      reply({unsupported: hadDirect ? ['Foo.bar'] : []});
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
    const profile = join(dir, 'timeouts.jsonl');
    const engine = petasos({
      tester: fakeHost,
      bundle: join(dir, 'dummy.hbc'),
      platform: 'ios',
      env: {PETASOS_HOST_TIMEOUT_MS: '2000', PETASOS_PROFILE: profile},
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

    // #57: a late success belongs to the sent request, never to the expired tap.
    const rows = readFileSync(profile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const timeouts = rows.filter(r => r.kind === 'caller-timeout');
    assert.deepEqual(timeouts.map(r => [r.command, r.phase, r.timeoutMs]), [['swipe', 'sent', 60], ['tapAt', 'queued', 80]]);
    for (const row of timeouts) assert.ok(row.requestId && row.elapsedMs > 0);
    const [sent, queued] = timeouts;
    assert.notEqual(sent.requestId, queued.requestId);
    assert.deepEqual(rows.filter(r => r.requestId === sent.requestId).map(r => r.kind), ['command-start', 'caller-timeout', 'command']);
    assert.equal(rows.find(r => r.requestId === sent.requestId && r.kind === 'command').ok, true);
    assert.equal(rows.filter(r => r.requestId === queued.requestId).length, 1);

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
      host.request('launch', {appKey: 'hang-launch'}, opCtx(1500)),
      err => err.code === 'ENGINE_FAILURE' && /Petasos host timed out during launch/.test(err.message) && /boot log before launch hang/.test(err.message),
    );
    await host.stop();
  }

  // 5. Immediate settleAttempt while detached hung command is still in flight + repeated settleAttempt reports once
  {
    const engine = petasos({
      tester: fakeHost,
      bundle: join(dir, 'dummy.hbc'),
      platform: 'ios',
      env: {PETASOS_HOST_TIMEOUT_MS: '220'},
    });
    const ctx = attemptCtx();
    await engine.startAttempt(ctx);

    await assert.rejects(
      engine.perform({id: 'hang'}, {kind: 'tap'}, opCtx(50)),
      err => err.code === 'OPERATION_TIMEOUT',
    );
    // Call settleAttempt immediately (no sleep): watchdog kills host and settleAttempt fails
    await assert.rejects(
      engine.settleAttempt(opCtx(2000)),
      err => err.code === 'ENGINE_FAILURE' && /Petasos host timed out during perform/.test(err.message),
    );
    // Second settleAttempt must NOT re-throw the same already-delivered host failure
    await engine.settleAttempt(opCtx(1000));
    await engine.endAttempt(ctx);
  }

  // 6. Long-budget command is still bounded by shorter PETASOS_HOST_TIMEOUT_MS watchdog
  {
    const engine = petasos({
      tester: fakeHost,
      bundle: join(dir, 'dummy.hbc'),
      platform: 'ios',
      env: {PETASOS_HOST_TIMEOUT_MS: '200'},
    });
    const ctx = attemptCtx();
    await engine.startAttempt(ctx);

    const start = performance.now();
    await assert.rejects(
      engine.perform({id: 'hang'}, {kind: 'tap'}, opCtx(3000)),
      err => err.code === 'ENGINE_FAILURE' && /Petasos host timed out during perform/.test(err.message),
    );
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 1500, `watchdog should kill hung command before caller budget (elapsed=${elapsed}ms)`);
    await engine.endAttempt(ctx);
  }

  // 7. Caught failed relaunch cannot escape settleAttempt
  {
    const env = {PETASOS_HOST_TIMEOUT_MS: '2000'};
    const engine = petasos({
      tester: fakeHost,
      bundle: join(dir, 'dummy.hbc'),
      platform: 'ios',
      env,
    });
    const ctx = attemptCtx();
    await engine.startAttempt(ctx);

    // Build a minimal EngineFixtureContext to invoke device.openApp({ relaunch: true })
    let device;
    engine.fixtures.device({
      app: {bundleId: 'com.test.app'},
      fixture: (_name, impl) => { device = impl; return impl; },
      operation: () => opCtx(1000),
    });
    env.FAKE_LAUNCH_CRASH = '1';
    let caught;
    try {
      await device.openApp('com.test.app', {relaunch: true});
    } catch (e) {
      caught = e;
    }
    assert.ok(caught && /exit code 42/.test(caught.message));
    await assert.rejects(
      engine.settleAttempt(opCtx(1000)),
      err => err.code === 'ENGINE_FAILURE' && /exit code 42/.test(err.message),
    );
    // Repeated settleAttempt delivers the failure only once
    await engine.settleAttempt(opCtx(1000));
    await engine.endAttempt(ctx);
  }

  // 8. Late network respond failure emitted by detached command after settleAttempt queues report
  {
    const profile = join(dir, 'timings.jsonl');
    const engine = petasos({
      tester: fakeHost,
      bundle: join(dir, 'dummy.hbc'),
      platform: 'ios',
      network: async () => ({status: 200, headers: {}, body: 'ok'}),
      env: {PETASOS_PROFILE: profile, PETASOS_HOST_TIMEOUT_MS: '2000'},
    });
    const ctx = attemptCtx();
    await engine.startAttempt(ctx);

    // Detach caller at 40ms while fakeHost emits a network request at 150ms
    await assert.rejects(
      engine.perform({id: 'late-network'}, {kind: 'tap'}, opCtx(40)),
      err => err.code === 'OPERATION_TIMEOUT',
    );
    // Immediately settle: report queues behind perform, then respond runs and reports UNSUPPORTED_NATIVE
    await assert.rejects(
      engine.settleAttempt(opCtx(2000)),
      err => err.code === 'ENGINE_FAILURE' && /late native error|LateModule\.foo/.test(err.message),
    );
    // Repeated settleAttempt must NOT re-throw the same respond failure
    await engine.settleAttempt(opCtx(1000));
    await engine.endAttempt(ctx);
    const timings = readFileSync(profile, 'utf8');
    assert.ok(!timings.includes('example.test'));
    const networkEntry = timings.trim().split('\n').map(line => JSON.parse(line)).find(e => e.kind === 'network');
    assert.equal(networkEntry.method, 'GET');
    assert.equal('url' in networkEntry || 'error' in networkEntry, false);
    assert.equal(statSync(profile).mode & 0o077, 0);
  }

  // 9. Slow network transfer exceeding settlement budget fails closed instead of passing
  {
    const engine = petasos({
      tester: fakeHost,
      bundle: join(dir, 'dummy.hbc'),
      platform: 'ios',
      network: async () => {
        await new Promise(r => setTimeout(r, 1500));
        return {status: 200, headers: {}, body: 'ok'};
      },
      env: {PETASOS_HOST_TIMEOUT_MS: '3000'},
    });
    const ctx = attemptCtx();
    await engine.startAttempt(ctx);

    await assert.rejects(
      engine.perform({id: 'late-network'}, {kind: 'tap'}, opCtx(40)),
      err => err.code === 'OPERATION_TIMEOUT',
    );
    await assert.rejects(
      engine.settleAttempt(opCtx(400)),
      err => err.code === 'ENGINE_FAILURE' && /network transfers did not finish|timed out/i.test(err.message),
    );
    await engine.endAttempt(ctx);
  }

  // 10. Late APP_CRASHED on a detached command cannot escape settleAttempt
  {
    const engine = petasos({
      tester: fakeHost,
      bundle: join(dir, 'dummy.hbc'),
      platform: 'ios',
      env: {PETASOS_HOST_TIMEOUT_MS: '2000'},
    });
    const ctx = attemptCtx();
    await engine.startAttempt(ctx);

    await assert.rejects(
      engine.perform({id: 'late-crash'}, {kind: 'tap'}, opCtx(40)),
      err => err.code === 'OPERATION_TIMEOUT',
    );
    await assert.rejects(
      engine.settleAttempt(opCtx(2000)),
      err => err.code === 'ENGINE_FAILURE' && /the app crashed: boom/.test(err.message),
    );
    // Repeated settleAttempt delivers the crash only once
    await engine.settleAttempt(opCtx(1000));
    await engine.endAttempt(ctx);
  }

  // 11. Direct UNSUPPORTED_NATIVE + persistent report for the same module identifier delivers only once
  {
    const engine = petasos({
      tester: fakeHost,
      bundle: join(dir, 'dummy.hbc'),
      platform: 'ios',
      env: {PETASOS_HOST_TIMEOUT_MS: '2000'},
    });
    const ctx = attemptCtx();
    await engine.startAttempt(ctx);

    await assert.rejects(
      engine.perform({id: 'unsupported-direct'}, {kind: 'tap'}, opCtx(1000)),
      err => err.code === 'ENGINE_FAILURE' && /direct unsupported: Foo\.bar/.test(err.message),
    );
    await assert.rejects(
      engine.settleAttempt(opCtx(1000)),
      err => err.code === 'ENGINE_FAILURE' && /Foo\.bar/.test(err.message),
    );
    // Second settleAttempt calls report -> ['Foo.bar'] which was already delivered -> must NOT throw again
    await engine.settleAttempt(opCtx(1000));
    await engine.endAttempt(ctx);
  }

  // 12. Queued command whose monotonic deadline passed during synchronous event-loop stall must NOT be dispatched
  {
    const engine = petasos({
      tester: fakeHost,
      bundle: join(dir, 'dummy.hbc'),
      platform: 'ios',
      env: {PETASOS_HOST_TIMEOUT_MS: '2000'},
    });
    let stallOnLog = false;
    const ctx = {
      signal: AbortSignal.timeout(10_000),
      artifactsDir: dir,
      appLog() {
        if (!stallOnLog) return;
        stallOnLog = false;
        const end = performance.now() + 90;
        while (performance.now() < end) {}
      },
    };
    await engine.startAttempt(ctx);

    stallOnLog = true;
    const fastPromise = engine.perform({id: 'fast-log'}, {kind: 'tap'}, opCtx(500));
    const queuedTap = engine.performAt({x: 10, y: 10}, {kind: 'tap'}, opCtx(35));

    await Promise.all([
      fastPromise,
      assert.rejects(queuedTap, err => err.code === 'OPERATION_TIMEOUT'),
    ]);

    await engine.settleAttempt(opCtx(2000));
    const cmds = JSON.parse(readFileSync(cmdLog, 'utf8'));
    assert.equal(cmds.some(c => c.cmd === 'tapAt'), false, 'monotonically expired queued command must not be dispatched');
    await engine.endAttempt(ctx);
  }

  // 13. Bounded conservative backoff on consecutive stalled boundary swipes (#19)
  {
    const profile = join(dir, 'backoff.jsonl');
    const engine = petasos({
      tester: fakeHost,
      bundle: join(dir, 'dummy.hbc'),
      platform: 'ios',
      env: {PETASOS_HOST_TIMEOUT_MS: '2000', FAKE_FAST_SWIPE: '1', PETASOS_PROFILE: profile},
    });
    const ctx = attemptCtx();
    const waits = () => !existsSync(profile) ? [] : readFileSync(profile, 'utf8').trim().split('\n')
      .filter(Boolean).map(line => JSON.parse(line)).filter(entry => entry.reason === 'stalled-swipe');
    await engine.startAttempt(ctx);

    await engine.observe(opCtx(1000));
    // Consecutive swipes WITHOUT an intervening observe() must NOT trigger backoff.
    for (let i = 0; i < 6; i++) {
      await engine.performAt({x: 160, y: 320}, {kind: 'swipe', direction: 'down', momentum: 'none'}, opCtx(2000));
    }
    assert.deepEqual(waits(), [], 'expected no backoff without intervening observe()');

    // 5 consecutive swipes in the same direction WITH intervening observe() and an unchanged layout tree:
    // count=0 (0ms), count=1 (0ms), count=2 (25ms), count=3 (50ms), count=4 (100ms).
    for (let i = 0; i < 5; i++) {
      await engine.performAt({x: 160, y: 320}, {kind: 'swipe', direction: 'down', momentum: 'none'}, opCtx(2000));
      await engine.observe(opCtx(1000));
    }
    assert.deepEqual(waits().map(entry => entry.limitMs), [25, 50, 100]);

    // Any non-swipe act() (such as session.back) resets backoff immediately.
    await engine.session.back(opCtx(1000));
    await engine.observe(opCtx(1000));
    await engine.performAt({x: 160, y: 320}, {kind: 'swipe', direction: 'down', momentum: 'none'}, opCtx(2000));
    assert.deepEqual(waits().map(entry => entry.limitMs), [25, 50, 100], 'expected pressBack to reset backoff');

    await engine.settleAttempt(opCtx(2000));
    await engine.endAttempt(ctx);
  }

  console.log('ok  host-lifecycle');
} finally {
  rmSync(dir, {recursive: true, force: true});
}
