// Focused adapter regressions: stalled swipe end detection (#19), respond timeout (#42), and polling caps (#43).
import assert from 'node:assert/strict';
import {chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {petasos} from '../adapters/e2e/index.ts';

const dir = mkdtempSync(join(tmpdir(), 'petasos-e2e-adapter-'));
const fakeHost = join(dir, 'adapter-host.mjs');
const commandLog = join(dir, 'commands.json');
writeFileSync(fakeHost, `#!/usr/bin/env node
import {appendFileSync} from 'node:fs';
let virtualMs = 0;
let swipes = 0;
let moved = 0;
let outsideWidth = 20;
let requested = false;
let delayedUntil = 0;
let delayedRows = false;
const mode = process.env.ADAPTER_FAKE_MODE ?? 'stable';
const rowsFor = () => {
  const movedRows = delayedRows || (mode !== 'clipped' && moved > 0);
  const offset = movedRows ? Math.min(moved, 3) * 24 : 0;
  return [0, 1, 2, 3, 4, 5].map(i => ({
    id: 'row' + i, role: 'text', text: 'Row ' + i, states: {},
    rect: {x: 0, y: 120 + i * 60 - offset, width: 48, height: 60}, children: [],
  }));
};
const tree = () => ({
  viewport: {width: 320, height: 640}, keyboardVisible: false,
  root: {id: 'root', role: 'generic', rect: {x: 0, y: 0, width: 320, height: 640}, states: {}, children: [
    {id: 'counter', role: 'text', text: 'outside', states: {}, rect: {x: 130, y: 8, width: outsideWidth, height: 30}, children: []},
    {id: 'list', testId: 'list', role: 'generic', states: {}, rect: {x: 0, y: 100, width: 320, height: 420}, children: rowsFor()},
  ]},
});
const reply = value => {
  const inFlight = mode === 'in-flight' ? 1 : 0;
  const pending = inFlight + (delayedUntil > virtualMs ? 1 : 0);
  console.log(JSON.stringify({type: 'lc', ok: true, value, virtualMs, inFlight, pending}));
  console.log(JSON.stringify({type: 'repl-eval-complete'}));
};
const record = (cmd, arg) => appendFileSync(${JSON.stringify(commandLog)}, JSON.stringify({cmd, arg}) + '\\n');
function run(cmd, arg) {
  record(cmd, arg);
  if (cmd === 'launch' && mode === 'logs') {
    for (const level of ['info', 'warn', 'warning', 'error', 'fatal'])
      console.log(JSON.stringify({type: 'console-log', level, message: 'probe-' + level}));
    console.log('plain output');
  }
  if (cmd === 'launch') return reply({});
  if (cmd === 'perform' && mode === 'stale' && virtualMs < 1000) {
    console.log(JSON.stringify({type: 'lc', ok: false, code: 'NODE_STALE', error: 'View is gone'}));
    return console.log(JSON.stringify({type: 'repl-eval-complete'}));
  }
  if (cmd === 'observe') {
    virtualMs += arg?.advance ?? 0;
    if (delayedUntil && virtualMs >= delayedUntil) delayedRows = true;
    return reply(tree());
  }
  if (cmd === 'swipe') {
    swipes++;
    outsideWidth += 3;
    if (mode === 'slow-clock') virtualMs += 16;
    else if (mode !== 'frozen') virtualMs += (mode === 'clipped' || mode === 'counter' ? 1200 : (arg?.ms ?? 100)) + 16;
    let swipeMoved = false;
    if (((mode === 'move-then-stop' || mode === 'legacy') && moved < 3) || (mode === 'clipped' && moved < 3)) {
      moved++;
      swipeMoved = true;
    }
    if (mode === 'delayed' && !requested) {
      requested = true;
      console.log(JSON.stringify({type: 'request', id: 1, url: 'https://example.test/page', method: 'GET', headers: []}));
    }
    return reply(mode === 'legacy' ? {} : {moved: swipeMoved});
  }
  if (cmd === 'perform' && arg?.id === 'fetch') {
    console.log(JSON.stringify({type: 'request', id: 1, url: 'https://example.test/slow', method: 'GET', headers: []}));
    return reply({});
  }
  if (cmd === 'respond') {
    if (mode === 'delayed') {
      delayedUntil = virtualMs + (arg?.delay ?? 0);
      return reply({});
    }
    const busy = Number(process.env.ADAPTER_RESPOND_BUSY ?? 0);
    if (busy) {
      setTimeout(() => reply({}), busy);
      return;
    }
    return reply({});
  }
  if (cmd === 'report') return reply({unsupported: []});
  reply({});
}
let buffer = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const nl = buffer.indexOf(10);
    if (nl < 0) return;
    const len = Number(buffer.subarray(0, nl).toString());
    if (buffer.length < nl + 1 + len) return;
    const body = buffer.subarray(nl + 1, nl + 1 + len).toString();
    buffer = buffer.subarray(nl + 1 + len);
    const m = /^\\$\\$petasos\\("([^"]+)", (.*)\\)$/.exec(body);
    if (m) run(m[1], m[2] === 'undefined' ? undefined : JSON.parse(m[2]));
  }
});
`);
chmodSync(fakeHost, 0o755);

const attemptCtx = () => ({signal: AbortSignal.timeout(20_000), artifactsDir: dir, appLog() {}});
const opCtx = (timeoutMs = 5000) => ({signal: AbortSignal.timeout(timeoutMs + 5000), timeoutMs});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const baseOptions = mode => ({
  tester: fakeHost,
  bundle: join(dir, 'dummy.hbc'),
  platform: 'ios',
  env: {...process.env, ADAPTER_FAKE_MODE: mode},
  network: async () => new Response('[]', {headers: {'x-petasos-delay': '4000'}}),
});
const waits = file => readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.kind === 'wait');
async function start(mode) {
  const engine = petasos(baseOptions(mode));
  await engine.startAttempt(attemptCtx());
  return engine;
}
const swipeDown = (engine, timeoutMs = 5000) => engine.perform({id: 'list'}, {kind: 'swipe', direction: 'down', momentum: 'slow'}, opCtx(timeoutMs));

try {
  // #53: only coordinate swipes can opt out of momentum.
  for (const coordinateSwipeMomentum of [undefined, false, true]) {
    const engine = petasos({...baseOptions('stable'), coordinateSwipeMomentum});
    await engine.startAttempt(attemptCtx());
    await engine.observe(opCtx());
    await engine.performAt({x: 80, y: 400}, {kind: 'swipeTo', target: {x: 80, y: 200}, durationMs: 400}, opCtx());
    await swipeDown(engine);
    await engine.endAttempt(attemptCtx());
    const commands = readFileSync(commandLog, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const [coordinate, directional] = commands.filter(c => c.cmd === 'swipe').slice(-2);
    assert.equal(coordinate.arg.momentum ?? true, coordinateSwipeMomentum ?? true);
    assert.equal(coordinate.arg.ms, 400);
    assert.equal(coordinate.arg.settle, true);
    assert.equal(directional.arg.momentum, true);
  }
  assert.throws(() => petasos({coordinateSwipeMomentum: 'false'}), /coordinateSwipeMomentum/);
  for (const value of [0, -16, 15, 16.5, 33, NaN, Infinity])
    assert.throws(() => petasos({videoFrameIntervalMs: value}), /videoFrameIntervalMs/);

  // #51: stale retries advance time until the row stabilizes. A successful tap resets polling.
  {
    const engine = petasos({...baseOptions('stale'), maxPollAdvanceMs: 500});
    await engine.startAttempt(attemptCtx());
    const tap = () => engine.perform({id: 'row0'}, {kind: 'tap'}, opCtx());
    await engine.observe(opCtx());
    for (let i = 0; i < 2; i++) {
      await assert.rejects(tap(), {code: 'NODE_STALE'});
      await engine.observe(opCtx());
    }
    await tap();
    await engine.observe(opCtx());
    await engine.endAttempt(attemptCtx());
    const reads = readFileSync(commandLog, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(c => c.cmd === 'observe');
    assert.deepEqual(reads.slice(-4).map(c => c.arg.advance), [0, 500, 500, 0]);
  }

  // #52: the report receives console messages without the host protocol envelope.
  {
    const logs = [];
    const engine = petasos(baseOptions('logs'));
    await engine.startAttempt({...attemptCtx(), appLog: entry => logs.push(entry)});
    await engine.endAttempt(attemptCtx());
    assert.deepEqual(logs.map(({level, text}) => [level, text]), [
      ['info', 'probe-info'], ['warning', 'probe-warn'], ['warning', 'probe-warning'],
      ['error', 'probe-error'], ['error', 'probe-fatal'], ['info', 'plain output'],
    ]);
  }

  // #19: unchanged rows in the swipe path accumulate virtual time and end scrolling after 3 seconds.
  for (const [platform, step] of [['ios', 222], ['android', 123]]) {
    const profile = join(dir, platform + '-swipe.jsonl');
    const options = {...baseOptions('stable'), platform};
    options.env.PETASOS_PROFILE = profile;
    const engine = petasos(options);
    await engine.startAttempt(attemptCtx());
    await engine.observe(opCtx());
    let error;
    let completed = 0;
    for (let i = 0; i < 40; i++) {
      try {
        await swipeDown(engine);
        completed++;
      } catch (e) {
        error = e;
        break;
      }
      await engine.observe(opCtx());
    }
    assert.ok(error, 'stable list should reach swipe end detection');
    assert.equal(error.code, 'NOT_ACTIONABLE');
    assert.match(error.message, /Swiping down moves nothing any more after 3\d\d\dms of virtual time/);
    assert.equal(completed, Math.ceil(3000 / step));
    await engine.endAttempt(attemptCtx());
    const backoffs = waits(profile);
    const scheduled = backoffs.reduce((sum, r) => sum + r.limitMs, 0);
    console.log(platform, completed, 'swipes, scheduled backoff (ms)', scheduled);
    assert.ok(scheduled <= 250);
    assert.equal(backoffs.length, completed - 2);
    assert.ok(backoffs.every((r, i) => r.reason === 'stalled-swipe' && r.elapsedMs > 0 &&
      r.stallCount === i + 2 && r.virtualMs === r.stallCount * step));
  }

  // #60: keep conservative backoff when movement, timing or network idleness is uncertain.
  for (const mode of ['frozen', 'slow-clock', 'legacy', 'burst', 'in-flight']) {
    const profile = join(dir, mode + '.jsonl');
    const options = baseOptions(mode);
    options.env.PETASOS_PROFILE = profile;
    const engine = petasos(options);
    await engine.startAttempt(attemptCtx());
    await engine.observe(opCtx());
    for (let i = 0; i < (mode === 'legacy' ? 8 : 5); i++) {
      if (mode === 'burst') await swipeDown(engine);
      await swipeDown(engine);
      await engine.observe(opCtx());
    }
    await engine.endAttempt(attemptCtx());
    assert.deepEqual(waits(profile).map(r => r.limitMs), [25, 50, 100]);
  }

  {
    const engine = await start('clipped');
    await engine.observe(opCtx());
    for (let i = 0; i < 4; i++) {
      await swipeDown(engine);
      await engine.observe(opCtx());
    }
    await engine.endAttempt(attemptCtx());
  }

  {
    const engine = await start('counter');
    await engine.observe(opCtx());
    let error;
    let completed = 0;
    for (let i = 0; i < 8; i++) {
      try {
        await engine.performAt({x: 160, y: 320}, {kind: 'swipe', direction: 'down', momentum: 'slow'}, opCtx());
        completed++;
      } catch (e) {
        error = e;
        break;
      }
      await engine.observe(opCtx());
    }
    assert.ok(error, 'stationary viewport scroller should reach end detection despite the outside counter');
    assert.equal(error.code, 'NOT_ACTIONABLE');
    assert.ok(completed <= 5, `outside counter hid end detection: ${completed}`);
    await engine.endAttempt(attemptCtx());
  }

  // #19: repeated manual swipes without intervening observations do not accumulate end detection.
  {
    const engine = await start('stable');
    await engine.observe(opCtx());
    for (let i = 0; i < 32; i++) await swipeDown(engine);
    await engine.observe(opCtx());
    await swipeDown(engine); // invalidates the unobserved batch and starts fresh rather than throwing
    await engine.endAttempt(attemptCtx());
  }

  // #19: movement resets progress, so a list that moves for three swipes needs a full stable 3s afterwards.
  {
    const engine = await start('move-then-stop');
    await engine.observe(opCtx());
    let error;
    let completed = 0;
    for (let i = 0; i < 40; i++) {
      try {
        await swipeDown(engine);
        completed++;
      } catch (e) {
        error = e;
        break;
      }
      await engine.observe(opCtx());
    }
    assert.ok(error, 'move-then-stop list should eventually reach end detection');
    assert.ok(completed >= 15, `movement was not credited as resetting progress: ${completed}`);
    await engine.endAttempt(attemptCtx());
  }

  {
    const engine = await start('legacy');
    await engine.observe(opCtx());
    let error;
    for (let i = 0; i < 40; i++) {
      try {
        await swipeDown(engine);
      } catch (e) {
        error = e;
        break;
      }
      await engine.observe(opCtx());
    }
    assert.ok(error, 'legacy host without a moved signal should keep fingerprint end detection');
    assert.equal(error.code, 'NOT_ACTIONABLE');
    await engine.endAttempt(attemptCtx());
  }

  // #19: a delayed x-petasos-delay page load is pending work, not proof of a stable end.
  {
    const engine = await start('delayed');
    await engine.observe(opCtx());
    for (let i = 0; i < 17; i++) { // about 3.7 virtual seconds of swiping; the page arrives after 4 seconds
      await swipeDown(engine);
      await engine.observe(opCtx());
    }
    // No NOT_ACTIONABLE before the delayed page can arrive. Afterwards the fake host has shifted rows.
    await swipeDown(engine);
    await engine.endAttempt(attemptCtx());
  }

  // #43: validation and capping. First/non-polling reads still advance by zero; the idle excess is discarded.
  {
    for (const value of [0, 499.9, Number.NaN, Number.POSITIVE_INFINITY])
      assert.throws(() => petasos({...baseOptions('stable'), maxPollAdvanceMs: value}), /maxPollAdvanceMs must be a finite number of at least 500/);
    const engine = petasos({...baseOptions('stable'), maxPollAdvanceMs: 500});
    await engine.startAttempt(attemptCtx());
    await engine.observe(opCtx());
    await sleep(540);
    await engine.observe(opCtx());
    await engine.viewportIntersection({id: 'list'}, opCtx());
    await engine.endAttempt(attemptCtx());
    const observes = readFileSync(commandLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(c => c.cmd === 'observe').map(c => c.arg.advance);
    assert.equal(observes.at(-2), 500);
    assert.equal(observes.at(-1), 0);
  }

  // Only "1" lets a polling read overtake an outstanding response. Check host order, not elapsed time.
  for (const flag of ['0', '1']) {
    const options = baseOptions('stable');
    const response = Promise.withResolvers();
    const profile = join(dir, 'network-' + flag + '.jsonl');
    const engine = petasos({
      ...options,
      env: {...options.env, PETASOS_NO_NETWORK_WAIT: flag, PETASOS_PROFILE: profile},
      network: () => response.promise,
    });
    await engine.startAttempt(attemptCtx());
    try {
      await engine.perform({id: 'fetch'}, {kind: 'tap'}, opCtx());
      await engine.observe(opCtx()); // first read after an action never advances time
      const poll = engine.observe(opCtx());
      response.resolve(new Response('[]'));
      await poll;
      await engine.observe(opCtx());
      const commands = readFileSync(commandLog, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const blocked = waits(profile);
      assert.equal(blocked.length, flag === '1' ? 0 : 1);
      if (flag === '0') {
        assert.equal(blocked[0].reason, 'pre-observe-network');
        assert.equal(blocked[0].limitMs, 300);
        assert.ok(blocked[0].elapsedMs >= 0);
      }
      const reads = commands.slice(commands.findLastIndex(c => c.cmd === 'perform') + 1);
      assert.equal(reads[0].arg.advance, 0);
      assert.deepEqual(reads.map(c => c.cmd), flag === '1'
        ? ['observe', 'observe', 'respond', 'observe']
        : ['observe', 'respond', 'observe', 'observe'], 'PETASOS_NO_NETWORK_WAIT=' + flag);
    } finally {
      await engine.endAttempt(attemptCtx());
    }
  }

  // #42: respond may take longer than the old five-second internal deadline when the host watchdog allows it.
  {
    const engine = petasos({...baseOptions('stable'), env: {...process.env, ADAPTER_FAKE_MODE: 'stable', ADAPTER_RESPOND_BUSY: '5100', PETASOS_HOST_TIMEOUT_MS: '6000'}});
    await engine.startAttempt(attemptCtx());
    await engine.perform({id: 'fetch'}, {kind: 'tap'}, opCtx());
    const started = performance.now();
    await engine.observe(opCtx(8000));
    assert.ok(performance.now() - started >= 5000, 'respond did not exercise the >5s path');
    await engine.endAttempt(attemptCtx());
  }

  // #42: a short host watchdog still makes a stuck respond terminal.
  {
    const engine = petasos({...baseOptions('stable'), env: {...process.env, ADAPTER_FAKE_MODE: 'stable', ADAPTER_RESPOND_BUSY: '700', PETASOS_HOST_TIMEOUT_MS: '300'}});
    await engine.startAttempt(attemptCtx());
    await engine.perform({id: 'fetch'}, {kind: 'tap'}, opCtx());
    await assert.rejects(engine.observe(opCtx(2000)), err => err.code === 'ENGINE_FAILURE' && /timed out during respond/.test(err.message));
    await engine.endAttempt(attemptCtx());
  }

  console.log('PASS e2e adapter virtual swipe end, delayed pagination, polling cap, and respond timeout regressions');
} finally {
  rmSync(dir, {recursive: true, force: true});
}
