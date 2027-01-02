// Unit tests for the session interface plus host tests for wall-clock control and activity.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {activity, clockSession, parseClockTime, parseDuration} from '../src/session-clock.mjs';

assert.equal(parseDuration('7d'), 604_800_000);
assert.equal(parseDuration('1.5h'), 5_400_000);
assert.equal(parseDuration('250'), 250);
assert.equal(parseClockTime('2030-01-02T03:04:05.000Z'), 1_893_553_445_000);
assert.equal(parseClockTime('1893553445000'), 1_893_553_445_000);
assert.throws(() => parseDuration('tomorrow'), /duration/);
assert.throws(() => parseClockTime('not a date'), /ISO-8601/);

{
  const calls = [];
  const status = {wallMs: 1_893_553_445_000, iso: '2030-01-02T03:04:05.000Z', frozen: false, monotonicMs: 32};
  const call = async (name, payload) => {
    calls.push([name, payload]);
    return status;
  };
  assert.deepEqual(await clockSession({args: []}, call), status);
  assert.deepEqual(await clockSession({args: ['freeze']}, call), status);
  assert.deepEqual(await clockSession({args: ['set', '2030-01-02T03:04:05.000Z']}, call), status);
  assert.deepEqual(await clockSession({args: ['skip', '7d']}, call), status);
  assert.deepEqual(calls.map(([, payload]) => payload), [
    {action: 'status'},
    {action: 'freeze'},
    {action: 'set', at: 1_893_553_445_000},
    {action: 'skip', ms: 604_800_000},
  ]);
  await assert.rejects(() => clockSession({args: ['skip', '7d', 'extra']}, call), /clock skip/);
  await assert.rejects(() => clockSession({args: ['restart']}, call), /Unknown clock action/);
}

{
  const unknown = {status: 'unknown', count: null, nextInMs: null};
  const idleState = {
    animations: {moving: {count: 0, tags: [], scheduledFrames: 0, nextInMs: null}, other: unknown},
    timers: {delayedJobs: {count: 0, nextInMs: null, movingFrames: 0, unclassified: 0}, nativeQueue: unknown},
  };
  assert.deepEqual(await activity(async () => idleState), {...idleState, busy: false});
  const busyState = JSON.parse(JSON.stringify(idleState));
  busyState.timers.delayedJobs.count = 1;
  assert.equal((await activity(async () => busyState)).busy, true);
  busyState.timers.delayedJobs.count = 0;
  busyState.animations.moving.count = 1;
  assert.equal((await activity(async () => busyState)).busy, true);
  busyState.animations.moving.count = 0;
  busyState.timers.nativeQueue = {status: 'observed', count: 1, nextInMs: 64};
  assert.equal((await activity(async () => busyState)).busy, true);
  busyState.timers.nativeQueue = {status: 'observed', count: 0, nextInMs: null};
  busyState.animations.other = {status: 'observed', count: 1, nextInMs: 16};
  assert.equal((await activity(async () => busyState)).busy, true);
}

const root = resolve(import.meta.dirname, '..');
const tester = join(process.env.PETASOS_RN ?? join(root, '.rn'), 'private/react-native-fantom/build/tester-opt/fantom_tester');
const dir = mkdtempSync(join(tmpdir(), 'petasos-session-clock-'));
const targetIso = '2030-01-02T03:04:05.000Z';
const targetMs = Date.parse(targetIso);

function app() {
  const p = globalThis.__petasos;
  p.expo = [];
  p.expo.push(['start', Date.now(), new Date().toISOString()]);
  setTimeout(() => p.expo.push(['frozenProbe', Date.now()]), 64);
  setTimeout(() => p.expo.push(['timer', Date.now()]), 1000);
  p.after(600, () => p.expo.push(['job', Date.now()]));
}

try {
  const script = join(dir, 'app.js'), packed = join(dir, 'app.hbc');
  writeFileSync(script, '(' + app + ')();');
  for (const platform of ['ios', 'android']) {
    execFileSync(process.execPath, [join(root, 'src/pack.mjs'), platform, script, packed]);
    const steps = [
      ['clock', {action: 'status'}],
      ['activity'],
      ['advance', {ms: 32}],
      ['clock', {action: 'freeze'}],
      ['advance', {ms: 64}],
      ['clock', {action: 'status'}],
      ['clock', {action: 'resume'}],
      ['advance', {ms: 16}],
      ['clock', {action: 'set', at: targetIso}],
      ['advance', {ms: 16}],
      ['clock', {action: 'skip', ms: 604_800_000}],
      ['report'],
      ['advance', {ms: 500}],
      ['report'],
      ['advance', {ms: 400}],
      ['report'],
      ['activity'],
    ];
    const input = steps.map(args => {
      const source = '$$petasos(...' + JSON.stringify(args) + ')';
      return Buffer.byteLength(source) + '\n' + source;
    }).join('');
    const out = execFileSync(tester, ['--bundlePath', packed, '--interactive', '--minLogLevel', 'error'], {
      input,
      encoding: 'utf8',
      timeout: 5000,
    });
    const messages = out.trim().split('\n').map(line => JSON.parse(line));
    const replies = messages.filter(m => m.type === 'lc');
    assert.equal(replies.length, steps.length, out);
    assert.ok(replies.every(r => r.ok), out);

    const initial = replies[0].value;
    assert.equal(initial.frozen, false);
    assert.equal(initial.monotonicMs, 0);
    assert.equal(initial.iso, new Date(initial.wallMs).toISOString());
    const firstActivity = replies[1].value;
    assert.equal(firstActivity.animations.moving.count, 0);
    assert.equal(firstActivity.timers.delayedJobs.count, 1);
    assert.equal(firstActivity.timers.delayedJobs.nextInMs, 600);
    assert.equal(firstActivity.timers.nativeQueue.status, 'observed');
    assert.equal(firstActivity.timers.nativeQueue.count, 2);
    assert.equal(firstActivity.timers.nativeQueue.nextInMs, 64);
    assert.equal(firstActivity.animations.other.status, 'observed');
    assert.equal(firstActivity.animations.other.count, 0);
    assert.equal(firstActivity.animations.other.nextInMs, null);
    JSON.parse(JSON.stringify(firstActivity));

    const frozen = replies[3].value;
    assert.equal(frozen.wallMs, initial.wallMs + 32);
    assert.equal(frozen.frozen, true);
    const stillFrozen = replies[5].value;
    assert.equal(stillFrozen.wallMs, frozen.wallMs);
    assert.equal(stillFrozen.monotonicMs, frozen.monotonicMs + 64);
    assert.equal(replies[6].value.wallMs, frozen.wallMs);
    assert.equal(replies[6].value.frozen, false);

    const set = replies[8].value;
    assert.equal(set.wallMs, targetMs);
    assert.equal(set.iso, targetIso);
    const skipped = replies[10].value;
    assert.equal(skipped.wallMs, targetMs + 16 + 604_800_000);
    assert.equal(skipped.monotonicMs, set.monotonicMs + 16);

    // The seven-day wall-clock skip is O(1) and does not fire either delayed work or native timers.
    assert.deepEqual(replies[11].value.expo.map(e => e[0]), ['start', 'frozenProbe']);
    assert.equal(replies[11].value.expo[0][1], initial.wallMs);
    assert.equal(replies[11].value.expo[1][1], frozen.wallMs);
    // The petasos scheduler job still fires at its original monotonic deadline.
    assert.deepEqual(replies[13].value.expo.map(e => e[0]), ['start', 'frozenProbe', 'job']);
    // Native timer semantics are unchanged: the timer fires only when advance reaches it.
    assert.deepEqual(replies[15].value.expo.map(e => e[0]), ['start', 'frozenProbe', 'job', 'timer']);
    const lastActivity = replies[16].value;
    assert.equal(lastActivity.timers.delayedJobs.count, 0);
    assert.equal(lastActivity.timers.nativeQueue.status, 'observed');
    assert.equal(lastActivity.timers.nativeQueue.count, 0);
    assert.equal(lastActivity.timers.nativeQueue.nextInMs, null);
    assert.equal(lastActivity.animations.moving.count, 0);
    assert.equal(lastActivity.animations.other.status, 'observed');
    assert.equal(lastActivity.animations.other.count, 0);
    assert.equal(lastActivity.animations.other.nextInMs, null);
    console.log('PASS', platform, 'session clock and activity');
  }

  // Dedicated host check for timer cancel/interval, rAF, NativeAnimatedModule, and animationSources.
  function queueApp() {
    const p = globalThis.__petasos;
    globalThis.performance ??= {now: () => p.now()};
    const events = p.expo = [];
    const cancelled = setTimeout(() => events.push('shouldNotFire'), 500);
    clearTimeout(cancelled);
    const interval = setInterval(() => events.push('tick'), 64);
    p.stopTestInterval = () => clearInterval(interval);
    setTimeout(() => events.push('oneshot'), 32);
    const rafCancelled = requestAnimationFrame(() => events.push('rafCancelled'));
    cancelAnimationFrame(rafCancelled);
    requestAnimationFrame(() => events.push('rafFired'));
    const animated = globalThis.__turboModuleProxy('NativeAnimatedTurboModule') ?? globalThis.__turboModuleProxy('NativeAnimatedModule');
    if (animated?.startAnimatingNode) {
      animated.startAnimatingNode(101, 1, {type: 'timing', toValue: 1, duration: 100}, () => events.push('animDone'));
      animated.startAnimatingNode(102, 1, {type: 'timing', toValue: 1, duration: 100}, () => events.push('animStopped'));
      p.stopAnim = () => animated.stopAnimation(102);
      p.hasNativeAnimated = true;
    } else {
      p.hasNativeAnimated = false;
    }
    let extraCount = 2;
    (p.animationSources ??= []).push(() => ({count: extraCount, nextInMs: extraCount ? 16 : null}));
    p.clearExtra = () => { extraCount = 0; };
  }
  const queueScript = join(dir, 'queue.js'), queuePacked = join(dir, 'queue.hbc');
  writeFileSync(queueScript, '(' + queueApp + ')();');
  for (const platform of ['ios', 'android']) {
    execFileSync(process.execPath, [join(root, 'src/pack.mjs'), platform, queueScript, queuePacked]);
    const steps = [
      ['activity'],
      ['advance', {ms: 16}],
      ['activity'],
      ['advance', {ms: 16}],
      ['activity'],
      ['advance', {ms: 32}],
      ['activity'],
      ['report'],
    ];
    const input = steps.map(args => {
      const source = '$$petasos(...' + JSON.stringify(args) + ')';
      return Buffer.byteLength(source) + '\n' + source;
    }).join('');
    const out = execFileSync(tester, ['--bundlePath', queuePacked, '--interactive', '--minLogLevel', 'error'], {
      input,
      encoding: 'utf8',
      timeout: 5000,
    });
    const replies = out.trim().split('\n').map(line => JSON.parse(line)).filter(m => m.type === 'lc');
    assert.equal(replies.length, steps.length, out);
    assert.ok(replies.every(r => r.ok), out);
    const a0 = replies[0].value;
    assert.equal(a0.timers.nativeQueue.status, 'observed');
    assert.equal(a0.timers.nativeQueue.count, 2); // interval + oneshot timeout (cancelled excluded)
    assert.equal(a0.timers.nativeQueue.nextInMs, 32);
    assert.equal(a0.animations.other.status, 'observed');
    assert.ok(a0.animations.other.count >= 3, JSON.stringify(a0)); // rAF + animationSources(2) (+ optional NativeAnimated)
    const a1 = replies[2].value;
    assert.equal(a1.timers.nativeQueue.count, 2);
    assert.equal(a1.timers.nativeQueue.nextInMs, 16);
    assert.equal(a1.animations.other.count, a0.animations.other.count - 1); // rAF fired and cleared
    const a2 = replies[4].value;
    assert.equal(a2.timers.nativeQueue.count, 1); // one-shot timeout was removed
    assert.equal(a2.timers.nativeQueue.nextInMs, 32);
    const a3 = replies[6].value;
    assert.equal(a3.timers.nativeQueue.count, 1); // interval rescheduled after firing
    assert.equal(a3.timers.nativeQueue.nextInMs, 64);
    assert.ok(replies[7].value.expo.includes('oneshot'));
    assert.ok(replies[7].value.expo.includes('tick'));
    assert.ok(replies[7].value.expo.includes('rafFired'));
    assert.ok(!replies[7].value.expo.includes('rafCancelled'));
    assert.ok(!replies[7].value.expo.includes('shouldNotFire'));
    console.log('PASS', platform, 'timer and animation queue observation');
  }
  console.log('ok  session-clock');
} finally {
  rmSync(dir, {recursive: true, force: true});
}
