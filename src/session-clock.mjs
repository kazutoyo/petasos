const MAX_WALL_MS = 8_640_000_000_000_000;
const UNIT_MS = Object.freeze({ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000});
const usage = 'Expected clock [status], clock freeze, clock resume, clock set <ISO|ms>, or clock skip <duration>';

/** @returns {never} */
function fail(message) {
  throw new Error(message + '. ' + usage);
}

export function parseDuration(value) {
  const text = String(value ?? '').trim();
  const match = /^(\d+(?:\.\d+)?|\.\d+)(ms|s|m|h|d|w)?$/.exec(text);
  if (!match) fail('Expected a duration such as 500ms, 10s, 5m, 2h or 7d');
  const ms = Number(match[1]) * UNIT_MS[match[2] ?? 'ms'];
  if (!Number.isFinite(ms) || ms > MAX_WALL_MS) fail('Duration is outside the range of Date');
  return Math.round(ms);
}

export function parseClockTime(value) {
  const text = String(value ?? '').trim();
  if (!text) fail('Expected an ISO-8601 time or epoch milliseconds');
  const timestamp = /^[+-]?\d+(?:\.\d+)?$/.test(text) ? Number(text) : Date.parse(text);
  if (!Number.isFinite(timestamp) || Math.abs(timestamp) > MAX_WALL_MS) fail('Expected a valid ISO-8601 time or epoch milliseconds');
  return timestamp;
}

// Parses an interactive clock command and forwards it to the host. The result is a plain JSON value.
export async function clockSession(request, call) {
  const args = request?.args ?? [];
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) throw new Error(usage);
  const [action = 'status', ...rest] = args;
  const none = name => {
    if (rest.length) fail('clock ' + name + ' takes no arguments');
    return {action: name};
  };
  let payload;
  if (action === 'status') payload = none(action);
  else if (action === 'freeze') payload = none(action);
  else if (action === 'resume') payload = none(action);
  else if (action === 'set') {
    if (rest.length !== 1) fail('clock set takes one time');
    payload = {action, at: parseClockTime(rest[0])};
  } else if (action === 'skip') {
    if (rest.length !== 1) fail('clock skip takes one duration');
    payload = {action, ms: parseDuration(rest[0])};
  } else fail('Unknown clock action ' + JSON.stringify(action));

  const result = await call('clock', payload);
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('The host returned no clock status');
  return JSON.parse(JSON.stringify(result));
}

// Reads known in-app work from the host. Network pending work is deliberately separate:
// callers combine this boolean with the network signal they already have.
export async function activity(call) {
  const state = await call('activity');
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('The host returned no activity state');
  const count = value => Number.isFinite(value) && value > 0 ? value : 0;
  const moving = count(state?.animations?.moving?.count);
  const otherAnimations = count(state?.animations?.other?.count);
  const delayedJobs = count(state?.timers?.delayedJobs?.count);
  const nativeQueue = state?.timers?.nativeQueue;
  // Distant one-shot timers and background intervals stay in diagnostic counts, while only imminent
  // non-interval timers block `wait --idle` when the host provides `imminentCount`.
  const nativeTimers = nativeQueue && Object.hasOwn(nativeQueue, 'imminentCount')
    ? count(nativeQueue.imminentCount)
    : count(nativeQueue?.count);
  return {...state, busy: moving + otherAnimations + delayedJobs + nativeTimers > 0};
}
