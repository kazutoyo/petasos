import {isInputNode, sanitizeFillError} from './open-actions.mts';
import {sessionName} from './session-lifecycle.mts';

const RAW_ARGUMENT_COMMANDS = new Set([
  'logs', 'network', 'native', 'clock',
  'record', 'replay', 'export', 'forms', 'fill-form', 'batch',
]);

/**
 * Parse the standalone --session option used by `petasos mcp`.
 * Client command parsing is in parseSession because positional fill values may themselves look like flags.
 */
export function parseSessionOption(args: string[]) {
  const rest: string[] = [];
  let value;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--session' || arg.startsWith('--session=')) {
      if (value !== undefined) throw new Error('Duplicate --session');
      value = arg === '--session' ? args[++i] : arg.slice('--session='.length);
      if (!value) throw new Error('--session needs a value');
    } else rest.push(arg);
  }
  return {session: value === undefined ? undefined : sessionName(value), rest};
}

type SessionRequest = {
  name: string;
  args?: string[];
  interactive: boolean;
  json: boolean;
  diff: boolean;
  session?: string;
  target?: Record<string, unknown>;
  container?: Record<string, unknown>;
  value?: string;
  direction?: string;
  condition?: string;
  timeout?: number;
  from?: {x: number, y: number};
  to?: {x: number, y: number};
  duration?: number;
  action?: string;
  cwd?: string;
  secrets?: Record<string, string>;
};

export function parseSession(name: string, args: string[]): SessionRequest {
  const rest = [...args];
  function take() {
    if (!rest.length) throw new Error('Missing argument for ' + name);
    return rest.shift()!;
  }
  function sessionFlag(flag) {
    if (flag !== '--session' && !flag.startsWith('--session=')) return undefined;
    if (session !== undefined) throw new Error('Duplicate --session');
    const value = flag === '--session' ? take() : flag.slice('--session='.length);
    if (!value) throw new Error('--session needs a value');
    session = sessionName(value);
    return true;
  }
  function selector() {
    const key = take();
    if (key === '--id') return {testId: take()};
    if (key === '--label') return {label: take()};
    if (key === '--role') {
      const role = take();
      if (rest[0] !== '--name') return {role};
      take();
      return {role, label: take()};
    }
    if (!key || key.startsWith('--')) throw new Error('Expected a label, @eN, --id or --role');
    return /^@e\d+$/.test(key) ? {ref: key} : {label: key};
  }
  let target, value, container, direction, condition, from, to, action;
  let timeout = 5000, duration = 300, durationSet = false;
  let interactive = false, json = false, diff = false, session;

  // Diagnostics, clock and flow commands own their argument grammar. The session layer still removes
  // transport flags and validates that every forwarded argument is a string.
  if (RAW_ARGUMENT_COMMANDS.has(name)) {
    const positional: string[] = [];
    while (rest.length) {
      const flag = take();
      if (flag === '--json') json = true;
      else if (sessionFlag(flag)) {}
      else positional.push(flag);
    }
    return {name, args: positional, interactive, json, diff, session};
  }

  if (name === 'diff') {
    if (take() !== 'snapshot') throw new Error('Expected diff snapshot [-i] [--json]');
  } else if (name === 'swipe') {
    const coordinate = () => {
      const text = take(), number = Number(text);
      if (!text.trim() || !Number.isFinite(number)) throw new Error('Expected finite logical coordinates for swipe');
      return number;
    };
    from = {x: coordinate(), y: coordinate()};
    to = {x: coordinate(), y: coordinate()};
  } else if (name === 'key') {
    value = take();
    if (!['Enter', 'Backspace'].includes(value)) throw new Error('Expected key Enter|Backspace');
  } else if (name === 'keyboard') {
    value = take();
    if (value !== 'dismiss') throw new Error('Expected keyboard dismiss');
  } else if (name === 'screenshot') {
    if (rest[0] && !rest[0].startsWith('--')) {
      value = take();
      if (!/\.png$/i.test(value)) throw new Error('Expected screenshot [path.png] [--json]');
    }
  } else if (name === 'scroll') {
    if (!['up', 'down', 'left', 'right', 'until'].includes(rest[0])) container = selector();
    direction = take();
    if (direction === 'until') { target = selector(); direction = 'down'; }
    else if (!['up', 'down', 'left', 'right'].includes(direction)) throw new Error('Expected scroll [container] up|down|left|right|until <selector>');
  } else if (name === 'advance') value = take();
  else if (name === 'wait' && rest[0] === '--idle') condition = take();
  else if (name === 'profile') {
    action = take();
    if (!['start', 'stop'].includes(action)) throw new Error('Expected profile start|stop');
  } else if (['press', 'tap', 'fill', 'wait', 'find', 'inspect', 'explain'].includes(name)) {
    target = selector();
    if (name === 'fill') {
      // A legacy recording can supply the literal --value after secret substitution.
      if (rest.length > 1 && rest[0] === '--value') take();
      value = take();
    }
  }

  while (rest.length) {
    const flag = take();
    if (name === 'swipe' && flag === '--duration') {
      if (durationSet) throw new Error('Duplicate --duration');
      const ms = take();
      if (!/^\d+$/.test(ms) || Number(ms) < 1 || Number(ms) > 5000) throw new Error('Expected swipe duration of 1–5000 ms');
      duration = Number(ms);
      durationSet = true;
    }
    else if (sessionFlag(flag)) {}
    else if ((flag === '-i' || flag === '--interactive') && name !== 'screenshot') interactive = true;
    else if (flag === '--json') json = true;
    else if (flag === '--diff' && !['close', 'reload', 'find', 'diff', 'screenshot', 'inspect', 'explain', 'profile'].includes(name)) diff = true;
    else if (name === 'wait' && flag === '--timeout') {
      const ms = take();
      if (!/^\d+$/.test(ms) || Number(ms) > 60000) throw new Error('Expected timeout of 0–60000 ms');
      timeout = Number(ms);
    } else if (name === 'wait' && !condition && ['--enabled', '--hidden', '--visible'].includes(flag)) condition = flag;
    else throw new Error('Unexpected option for ' + name);
  }
  return {name, target, value, container, direction, condition, timeout, interactive, json, diff, from, to, duration, action, session};
}

type ActionNode = {children: ActionNode[], states: Record<string, unknown>, ref?: string};

function select(screen, query) {
  const matches: ActionNode[] = [];
  function visit(node) {
    if (Object.entries(query).every(([key, value]) => node[key] === value)) matches.push(node);
    for (const child of node.children) visit(child);
  }
  screen.nodes.forEach(visit);
  if (matches.length > 1) throw new Error('Ambiguous selector. Use a unique --id or @eN.');
  return matches[0];
}

export function required(screen, query) {
  const node = select(screen, query);
  if (!node) throw new Error(query.ref ? 'Stale or unknown ref. Run petasos snapshot.' : 'No visible match. Run petasos snapshot.');
  return node;
}

export async function act(request, screen, tree, read, call, networkBusy = () => false) {
  const {name, target, value, container, direction, condition, timeout, from, to, duration} = request;
  if (name === 'find') return {...screen, nodes: [required(screen, target)]};
  if (name === 'swipe') {
    const {width, height} = screen.viewport ?? {};
    const inside = point => point && Number.isFinite(point.x) && Number.isFinite(point.y) &&
      point.x >= 0 && point.x < width && point.y >= 0 && point.y < height;
    if (!inside(from) || !inside(to) || !Number.isInteger(duration) || duration < 1 || duration > 5000)
      throw new Error('Expected swipe coordinates inside the viewport and a duration of 1–5000 ms');
    await call('swipe', {from, to, ms: duration, settle: true});
    return read(32);
  }
  if (name === 'back') {
    await call('back');
    return read(32);
  }
  if (name === 'keyboard') {
    if (value !== 'dismiss') throw new Error('Expected keyboard dismiss');
    await call('dismissKeyboard');
    return read(32);
  }
  if (name === 'key') {
    if (!['Enter', 'Backspace'].includes(value)) throw new Error('Expected key Enter|Backspace');
    await call('press', {key: value});
    return read(32);
  }
  if (name === 'wait') {
    const activity = async () => (await import('./session-clock.mts')).activity(call);
    let stable = 0;
    for (let elapsed = 0; ; ) {
      if (condition === '--idle') {
        const state = await activity();
        const network = await networkBusy();
        if (!state.busy && !network && stable >= 256) return screen;
      } else {
        const node = select(screen, target);
        if (condition === '--hidden' ? !node : node && (condition !== '--enabled' || !node.states.disabled)) return screen;
      }
      if (elapsed >= timeout) throw new Error('Wait timed out after ' + timeout + ' ms of virtual time');
      const step = Math.min(32, timeout - elapsed);
      const next = await read(step);
      if (condition === '--idle') {
        const state = await activity();
        const network = await networkBusy();
        stable = JSON.stringify(next) === JSON.stringify(screen) && !state.busy && !network ? stable + step : 0;
      }
      elapsed += step;
      screen = next;
    }
  }
  if (name === 'scroll') {
    for (let i = 0; i < 100; i++) {
      if (target && select(screen, target)) return screen;
      const area = container ? tree.targets.get(required(screen, container).ref) : null;
      if (container && !area?.scrollable) throw new Error('Expected a scrollable container');
      const {x, y, width, height} = area?.rect ?? {x: 0, y: 0, ...screen.viewport};
      const horizontal = direction === 'left' || direction === 'right';
      const point = fraction => ({x: x + width * (horizontal ? fraction : 0.5), y: y + height * (horizontal ? 0.5 : fraction)});
      const forward = direction === 'down' || direction === 'right';
      const {moved} = await call('swipe', {from: point(forward ? 0.75 : 0.25), to: point(forward ? 0.25 : 0.75), ms: 300, momentum: false, settle: true});
      screen = await read(32);
      if (!target || select(screen, target)) return screen;
      if (!moved) break;
    }
    throw new Error('Scroll stopped before the target became visible');
  }
  if (name === 'advance') {
    if (!/^\d+$/.test(value) || Number(value) > 60000) throw new Error('Expected 0–60000 milliseconds');
    return read(Number(value));
  }
  if (!['press', 'tap', 'fill'].includes(name)) throw new Error('Unknown session command');
  const selected = required(screen, target);
  const node = tree.targets.get(selected.ref);
  if (!node) throw new Error('Match is not a control');
  if (node.states.disabled) throw new Error('Control is disabled');
  if (name === 'fill') {
    if (!isInputNode(node) || typeof value !== 'string') throw new Error('Expected an editable input and a string');
    try {
      await call('fill', {id: node.id, text: value});
      return await read(32);
    } catch (error) { throw sanitizeFillError(error, value); }
  }
  await call('perform', {id: node.id, kind: 'tap'});
  return read(32);
}
