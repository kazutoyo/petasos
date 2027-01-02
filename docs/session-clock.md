# Session clock and activity

Petasos has two related but distinct clocks:

- **Monotonic virtual time** drives frames, animations, `performance.now()`, React Native timers and petasos' own delayed jobs. The existing `advance` host command is the only clock operation that moves it. It still advances one frame at a time, so timers and animations interleave exactly as before.
- **Wall-clock time** is what `Date.now()` and `new Date()` report. It normally follows monotonic virtual time, but `freeze`, `set` and `skip` change only the wall-clock offset.

This separation makes a jump such as seven days an O(1) operation. It changes the instant that application code sees through `Date`; it does not walk millions of frames, fire timers whose monotonic deadlines were crossed, drop those timers, or retime animations. A `setTimeout(..., 1000)` still fires when `advance` reaches one second of monotonic virtual time.

## Clock commands

Interactive integration accepts these argument forms:

```text
clock [status]
clock freeze
clock resume
clock set <ISO-8601 time or epoch milliseconds>
clock skip <duration>
```

Durations are a number optionally followed by `ms`, `s`, `m`, `h`, `d` or `w`; a bare number is milliseconds. Examples: `500ms`, `10s`, `5m`, `2h`, `7d`.

`freeze` keeps `Date` at its current instant while monotonic virtual time, frames, animations and timers continue. `resume` continues the wall clock from the frozen instant rather than jumping forward to catch up. `set` moves the wall clock to an absolute instant. `skip` moves it forward by a relative duration. All four are O(1).

The host command is:

```js
await call('clock', {action: 'status'});
await call('clock', {action: 'freeze'});
await call('clock', {action: 'resume'});
await call('clock', {action: 'set', at: 1893553445000});
await call('clock', {action: 'skip', ms: 604800000});
```

Every successful clock command returns the current status:

```json
{
  "wallMs": 1893553445000,
  "iso": "2030-01-02T03:04:05.000Z",
  "frozen": false,
  "monotonicMs": 128
}
```

`monotonicMs` is the frame/timer clock. `wallMs` and `iso` are the `Date` clock.

## Session integration

`src/session-clock.mjs` exports:

```js
import {clockSession, activity} from './session-clock.mjs';

const status = await clockSession({args: ['skip', '7d']}, call);
```

`clockSession(request, call)` expects `request.args` to be the command's string arguments (without the word `clock`), validates them, calls the host command and returns a plain JSON object. Invalid syntax or an invalid host result throws for the session layer to format. It does not print and does not own session state.

## Activity and idle

The host also exposes:

```js
const state = await call('activity');
```

The result is serializable and has this shape:

```json
{
  "monotonicMs": 128,
  "wallMs": 1893553445000,
  "animations": {
    "moving": {"count": 0, "tags": [], "scheduledFrames": 0, "nextInMs": null},
    "other": {"status": "unknown", "count": null, "nextInMs": null}
  },
  "timers": {
    "delayedJobs": {"count": 1, "nextInMs": 472, "movingFrames": 0, "unclassified": 1},
    "nativeQueue": {"status": "unknown", "count": null, "nextInMs": null}
  }
}
```

`animations.moving` is petasos-owned movement state, currently programmatic and momentum scroll movement. `timers.delayedJobs` is petasos' explicit delayed-job queue. Its unclassified jobs can belong to keyboard transitions, gestures, network delays/timeouts or native-module mocks; the queue does not label them today.

The exported helper adds the idle signal:

```js
const state = await activity(call);
if (!state.busy && networkPending === 0) {
  // no known in-app work and no known network work
}
```

`busy` means there is **known** work: a moving animation or a delayed petasos job. It does not read the adapter's network pending count; the session integration already tracks network separately and should combine the two signals with `networkPending === 0`. A network delay or timeout that has already entered petasos' delayed-job queue can still appear as an unclassified delayed job, so the two signals may overlap.

A false `busy` is not proof that the whole application is idle. The native JavaScript timer queue is opaque to petasos, so `timers.nativeQueue.status` is explicitly `"unknown"`. Animation state outside petasos-owned movement — for example React Native Animated, Reanimated, native layout animations or a library's own animation loop — is likewise explicit under `animations.other`. Do not treat those `null` counts as zero.

## Limitations

- `skip` and `set` do not emit a system time-change event and do not alter timezone, locale or calendar behavior; they change only the instant reported by the patched `Date`.
- `freeze` freezes only `Date`, not animations, frames, `performance.now()` or timers.
- `advance <ms>` preserves the existing semantics and cost: it steps frames until at least `ms` of monotonic virtual time has elapsed and fires timers that become due. Use clock `skip` for a wall-clock jump, not to fast-forward timer execution.
- Petasos cannot currently inspect or enumerate React Native's host-managed timer queue. Timer-based work can therefore exist while `activity().busy` is false.
- Delayed jobs are counted but not semantically labeled; `unclassified` is a count, not an explanation.
- Unknown animation and timer fields are deliberately explicit. Integrations should surface or conservatively handle that uncertainty rather than treating unknown work as idle.
