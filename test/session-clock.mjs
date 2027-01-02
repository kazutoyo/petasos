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
    assert.equal(firstActivity.timers.nativeQueue.status, 'unknown');
    assert.equal(firstActivity.animations.other.status, 'unknown');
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
    assert.equal(lastActivity.animations.moving.count, 0);
    console.log('PASS', platform, 'session clock and activity');
  }
  console.log('ok  session-clock');
} finally {
  rmSync(dir, {recursive: true, force: true});
}
