// Runs a list of steps against a packed bundle and times it. For work on petasos itself. Apps are tested through adapters/.
// usage: node run.mts <tester> <packed bundle> <flow.mjs> [--quiet] [--shots=<dir>]
import {semanticTree, formatSnapshot} from './semantic.mts';
import {sockets} from './sockets.mts';
import {answer, streams} from './network.mts';
import {formatOpenTargetError, redactFillValues, redactStepArg, resolveOpenTarget, sanitizeFillError} from './open-actions.mts';
import {createSessionDiagnostics, sanitizeDiagnosticText} from './session-diagnostics.mts';
import {parseContracts} from './contract.mts';
import {spawn} from 'node:child_process';
import {mkdirSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';

const [tester, bundle, flowPath, ...flags] = process.argv.slice(2);
const quiet = flags.includes('--quiet');
const serving = flags.includes('--serve');
const shots = flags.find(f => f.startsWith('--shots='))?.slice(8);
const {default: flow, network = 'none', websocket = 'none'} = await import(pathToFileURL(resolve(flowPath)).href);
const t0 = performance.now();
const childEnv = {...process.env};
delete childEnv.PETASOS_OPEN_ACTIONS_FILE;
delete childEnv.PETASOS_CONTRACTS;
const attachedContracts = serving && process.env.PETASOS_CONTRACTS
  ? {...parseContracts(JSON.parse(readFileSync(process.env.PETASOS_CONTRACTS, 'utf8'))), file: process.env.PETASOS_CONTRACTS}
  : null;
const child = spawn(tester, ['--bundlePath', bundle, '--interactive', '--minLogLevel', 'error', '--featureFlags', '{}'], {stdio: ['pipe', 'pipe', quiet ? 'ignore' : 'inherit'], env: childEnv});
let hostShutdown = false;
let hostExit;
const hostClosed = new Promise(resolve => child.once('close', (code, signal) => {
  hostExit = {code, signal, beforeShutdown: !hostShutdown};
  resolve(null);
}));
const hostStopped = () => child.exitCode != null || child.signalCode != null || child.stdin.destroyed;
child.stdin.on('error', error => {
  if (!('code' in error) || error.code !== 'EPIPE') throw error;
});
const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
let virtualMs = 0, logsDropped = 0;
const MAX_LOGS = 200;
const pending = new Map(), unanswered = new Set(), logs: {level: string, message: string}[] = [];
const submittedFillValues = new Set<string>();
const diagnostics = createSessionDiagnostics({secrets: submittedFillValues, contracts: attachedContracts});
function noteFailure(message) {
  if (serving && unanswered.size >= MAX_LOGS) return;
  unanswered.add(serving ? sanitizeDiagnosticText(message, submittedFillValues) : message);
}
const events: object[] = [];
const acknowledgements: (() => void)[] = [];
let overflow = false;
function enqueue(event) {
  if (events.length >= 1024) {
    overflow = true;
    child.kill();
    return;
  }
  events.push(event);
}
const connections = sockets(websocket, enqueue);
const streaming = streams(event => new Promise<void>(resolve => {
  enqueue(event);
  acknowledgements.push(resolve);
}), error => noteFailure(error.message));
function abortPendingWork() {
  streaming.stop();
  for (const item of pending.values()) {
    item.controller.abort();
    void item.result.then(result => {
      if (result?.source) void result.source.cancel().catch(() => {});
    }, () => {});
  }
  pending.clear();
}
function beginHostShutdown() {
  if (hostShutdown) return;
  hostShutdown = true;
  abortPendingWork();
  connections.stop();
  try { child.stdin.end(); } catch {}
}
async function deliverEvents() {
  const batch = events.splice(0);
  const ready = acknowledgements.splice(0);
  try { await command('respond', {events: batch}); }
  finally { for (const resolve of ready) resolve(); }
}
child.once('close', streaming.stop);
child.once('close', connections.stop);
async function call(name, arg) {
  rememberFillValue(name, arg);
  if (events.length) await deliverEvents();
  const value = await command(name, arg);
  let batches = 0;
  while (pending.size || (events.length && batches++ < 32)) {
    if (!pending.size) { await deliverEvents(); continue; }
    const result = await Promise.race([...pending.values()].map(item => item.result));
    const {text} = pending.get(result.id);
    if (result.error && !(serving && diagnostics.controlledError(result.id))) noteFailure(result.error);
    const {source, ...headers} = result;
    if (source) streaming.register(result.id, source, text);
    try { await command('respond', headers); }
    catch (error) { streaming.cancel(result.id); throw error; }
    finally { pending.delete(result.id); }
  }
  return value;
}
async function command(name, arg) {
  if (hostShutdown || hostStopped() || child.stdin.writableEnded) throw new Error('The host is shutting down');
  const source = `$$petasos(${JSON.stringify(name)}, ${JSON.stringify(arg)})`;
  child.stdin.write(Buffer.byteLength(source) + '\n' + source);
  for (let result; ;) {
    const {value: line, done} = await lines.next();
    if (done) throw new Error(overflow ? 'Network event queue overflow' : 'the host exited');
    let message;
    try { message = JSON.parse(line); } catch { message = {line}; }
    if (message.type === 'socket') connections.handle(message);
    else if (message.type === 'native-call') { if (serving) diagnostics.recordNativeCall(message); }
    else if (message.type === 'native-contract') { if (serving) diagnostics.recordNativeContract(message); }
    else if (message.type === 'request') {
      const controller = new AbortController();
      pending.set(message.id, {controller, text: message.streaming === 'text', result: serving ? diagnostics.answer(network, message, controller.signal) : answer(network, message, controller.signal)});
    } else if (message.type === 'streamReady') {
      streaming.ready(message.id);
    } else if (message.type === 'abort') {
      streaming.cancel(message.id);
      pending.get(message.id)?.controller.abort();
      pending.delete(message.id);
    } else if (message.type === 'lc') { result = message; virtualMs = message.virtualMs; }
    else if (message.type === 'console-log') {
      const level = String(message.level ?? 'info').toLowerCase();
      if (['warn', 'warning', 'error', 'fatal'].includes(level)) {
        if (serving) diagnostics.recordConsole(message);
        if (logs.length < MAX_LOGS) {
          logs.push({level: level === 'warning' ? 'warn' : level, message: String(message.message ?? '').slice(0, 4000)});
        } else {
          logsDropped++;
        }
      }
      if (!quiet) console.log('  ', line.slice(0, 400));
    }
    else if (message.type !== 'repl-eval-complete') { if (!quiet) console.log('  ', line.slice(0, 400)); }
    else if (result?.ok) return result.value;
    else throw new Error(`${result?.code}: ${result?.error}\n${result?.stack}`);
  }
}
const walk = n => [n, ...n.children.flatMap(walk)];
const find = async (sel, advance) => walk((await call('observe', {advance})).root).find(n => !n.states.hidden && (sel.id != null ? n.testId === sel.id : (n.text ?? n.name) === sel.text));
async function waitFor(sel, wanted = true, timeout = 5000) {
  for (let t = 0; ; t += 96) {
    const node = await find(sel, t ? 96 : 0);
    if (!!node === wanted) return node;
    if (t > timeout) throw new Error(`timeout: ${JSON.stringify(sel)} is ${wanted ? 'not ' : ''}visible`);
  }
}
async function waitForOpenTarget(target, kind, timeout = 3000) {
  let ambiguousOnce = false;
  for (let t = 0; ; t += 250) {
    const {root} = await call('observe', {advance: t ? 250 : 0});
    const res = resolveOpenTarget(root, target, {kind});
    if (res.status === 'ok') return res.entry.node;
    if (res.status === 'ambiguous') {
      if (ambiguousOnce || t >= timeout) throw new Error(formatOpenTargetError(res, target, kind));
      ambiguousOnce = true;
      continue;
    }
    ambiguousOnce = false;
    if (t >= timeout) throw new Error(formatOpenTargetError(res, target, kind));
  }
}
function rememberFillValue(name, arg) {
  if (name === 'openFill' && typeof arg?.value === 'string' && arg.value.length > 0) {
    submittedFillValues.add(arg.value);
  } else if ((name === 'fill' || name === 'type') && typeof arg?.text === 'string' && arg.text.length > 0) {
    submittedFillValues.add(arg.text);
  } else if (name === 'inputText' && typeof arg === 'string' && arg.length > 0) {
    submittedFillValues.add(arg);
  }
}
const steps = {
  assertVisible: async sel => { await waitFor(sel); },
  assertNotVisible: async sel => { await waitFor(sel, false); },
  tapOn: async sel => call('perform', {id: (await waitFor(sel)).id, kind: 'tap'}),
  openTap: async ({target}) => call('perform', {id: (await waitForOpenTarget(target, 'tap')).id, kind: 'tap'}),
  openFill: async ({target, value}) => {
    const node = await waitForOpenTarget(target, 'fill');
    if (typeof value === 'string' && value.length > 0) submittedFillValues.add(value);
    try {
      return await call('fill', {id: node.id, text: value});
    } catch (err) {
      throw sanitizeFillError(err, value);
    }
  },
  // Touches the screen where the view is, like a finger, whatever lies on top of it.
  touch: async sel => { const {rect: r} = await waitFor(sel); await call('tapAt', {x: r.x + r.width / 2, y: r.y + r.height / 2}); },
  inputText: text => call('type', {text}),
  scrollUntilVisible: async ({list, id}) => {
    const {rect: r} = await waitFor({id: list}), x = r.x + r.width / 2;
    for (let i = 0; i < 100; i++) {
      if (await find({id}, 16)) return;
      await call('swipe', {from: {x, y: r.y + r.height * 0.8}, to: {x, y: r.y + r.height * 0.3}, ms: 300, momentum: false});
    }
    throw new Error(`not found by scrolling: ${id}`);
  },
};
function print(n, indent = '') {
  const {x, y, width, height} = n.rect, label = n.text ?? n.name ?? n.placeholder;
  console.log(`${indent}${n.role} ${[x, y, width, height].map(Math.round)}${n.testId ? ' #' + n.testId : ''}${label ? ' ' + JSON.stringify(label.slice(0, 80)) : ''}${n.states.hidden ? ' hidden' : ''}`);
  for (const child of n.children) print(child, indent + '  ');
}
let semantic;
let failed = 0, first, shot = 0, launched = false;
if (shots) mkdirSync(shots, {recursive: true});
for (const [name, arg, meta] of flow) {
  if (serving && (name === 'observe' || name === 'report')) continue; // serve takes the first snapshot at startup
  if (failed && name !== 'report' && !(meta?.onFailure && launched && !hostStopped())) continue;
  const t = performance.now();
  let error;
  try {
    if (name !== 'openFill') rememberFillValue(name, arg);
    const commandArg = name === 'launch' && serving ? {
      ...arg, redactSecure: true,
      initialProps: {
        ...arg?.initialProps,
        __petasosDiagnostics: true,
        ...(attachedContracts && {__petasosContracts: {allowValues: attachedContracts.allowValues}}),
      },
    } : name === 'observe' && flags.includes('--semantic') ? {...arg, semantic: true} : arg;
    const value = await (steps[name] ? steps[name](arg) : call(name, commandArg));
    if (name === 'launch') launched = true;
    if (name === 'report') console.log(JSON.stringify({__petasosReport: true, semanticTree: semantic, ...value, unanswered: [...unanswered], logs, ...(logsDropped && {logsDropped})}));
    if (name === 'observe') {
      if (flags.includes('--semantic')) {
        semantic = semanticTree().snapshot(value, flags.includes('--interactive'), false);
        console.log(formatSnapshot(semantic));
      } else print(value.root);
    }
  } catch (e) { error = sanitizeFillError(e, submittedFillValues); failed++; }
  first ??= performance.now() - t0;
  const shownArg = redactStepArg(name, arg);
  if (!quiet || error) console.log(`${error ? 'FAIL' : 'ok  '} ${(performance.now() - t).toFixed(1).padStart(7)}ms  ${name}${shownArg ? ' ' + shownArg : ''}${error ? '\n' + error.message : ''}`);
  if (shots && !hostStopped()) await call('screenshot', resolve(shots, `${String(++shot).padStart(2, '0')}-${name}.png`)).catch(e => console.log(`no picture: ${redactFillValues(e.message, submittedFillValues).split('\n')[0]}`));
  if (error && hostStopped()) break;
}
if (serving && !failed) {
  try {
    const {serve} = await import('./session.mts');
    await ( (serve as (...args: any[]) => Promise<void>))(process.env.PETASOS_PROJECT, call, child, flags, unanswered, diagnostics.handle, () => pending.size > 0 || streaming.busy(), beginHostShutdown, {bundlePath: bundle});
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    failed++;
  }
}
const totalMs = performance.now() - t0;
beginHostShutdown();
const hostKillTimer = setTimeout(() => child.kill('SIGKILL'), 250);
await hostClosed;
clearTimeout(hostKillTimer);
if (hostExit?.beforeShutdown && (hostExit.code !== 0 || hostExit.signal) && !failed) {
  console.error('Petasos host exited unexpectedly with ' + (hostExit.signal ? 'signal ' + hostExit.signal : 'exit code ' + hostExit.code));
  failed++;
}
if (!serving) console.log(JSON.stringify({failed, steps: flow.length, firstScreenMs: +first.toFixed(1), totalMs: +totalMs.toFixed(1), virtualMs}));
process.exitCode = failed ? 1 : typeof process.exitCode === 'number' ? process.exitCode : 0;
