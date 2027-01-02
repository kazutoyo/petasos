// Requires the example bundle and host from scripts/test.sh for the chosen platform.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {EventEmitter, once} from 'node:events';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {createRequire} from 'node:module';
import {createConnection, createServer as createNetServer, Socket} from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';
import {diffSnapshot, semanticTree} from '../src/semantic.mts';
import {act, parseSession} from '../src/session-actions.mts';
import {client as sessionClient, serve as serveSession} from '../src/session.mts';
import {endpoint, RELOAD_EXIT_CODE} from '../src/session-lifecycle.mts';

const {PNG} = createRequire(import.meta.url)('pngjs');

const rows = (...labels) => ({nodes: labels.map(label => ({role: 'text', label, states: {}, children: []}))});
assert.deepEqual(diffSnapshot(rows('A', 'B', 'A'), rows('A', 'A')), [{type: 'removed', line: 'text "B"'}]);
assert.equal(diffSnapshot(rows('A', 'B'), rows('B', 'A')).length, 2);
assert.deepEqual(diffSnapshot(rows(), rows()), []);
const tree = semanticTree();
const button = {role: 'button', id: '1', name: 'Go', children: [{role: 'text', text: 'Go'}]};
const screen = {root: {children: [{role: 'generic', states: {disabled: true}, children: [button]},
  {role: 'textbox', states: {hidden: true}}, {role: 'text', text: 'Hi'}]}};
const first = tree.snapshot(screen);
assert.equal(first.nodes.length, 2);
assert.equal(first.nodes[0].children.length, 0);
assert.equal(first.nodes[0].states.disabled, true);
assert.equal(tree.snapshot(screen, true).nodes.length, 1);
tree.snapshot({root: {children: []}});
assert.notEqual(tree.snapshot(screen).nodes[0].ref, first.nodes[0].ref);

for (const [command, args, pattern] of [
  ['swipe', ['0', '0', '1'], /Missing argument/],
  ['swipe', ['0', '0', 'NaN', '1'], /finite logical coordinates/],
  ['swipe', ['0', '0', '1', '1', '--duration', '1.5'], /1–5000 ms/],
  ['swipe', ['0', '0', '1', '1', '--duration', '5001'], /1–5000 ms/],
  ['swipe', ['0', '0', '1', '1', '--duration', '2', '--duration', '3'], /Duplicate --duration/],
  ['key', ['enter'], /key Enter\|Backspace/],
  ['keyboard', ['hide'], /keyboard dismiss/],
  ['back', ['now'], /Unexpected option/],
  ['screenshot', ['shot.jpg'], /path\.png/],
  ['screenshot', ['shot.png', '--diff'], /Unexpected option/],
]) assert.throws(() => parseSession(command, args), pattern);
assert.equal(parseSession('swipe', ['1', '2', '3', '4']).duration, 300);
assert.equal(parseSession('screenshot', ['shot.png', '--json']).json, true);

const actionScreen = {viewport: {width: 100, height: 100}, nodes: []};
const actionAfter = {viewport: {width: 100, height: 100}, nodes: [{role: 'text', label: 'after', states: {}, children: []}]};
const hostCalls = [], clockReads = [];
function runAction(request) {
  return act(request, actionScreen, {targets: new Map()}, async ms => {
    clockReads.push(ms);
    return actionAfter;
  }, async (name, arg) => {
    hostCalls.push([name, arg]);
    return {moved: true};
  });
}
assert.equal(await runAction(parseSession('swipe', ['10', '20', '30', '40', '--duration', '123'])), actionAfter);
assert.deepEqual(hostCalls.splice(0), [['swipe', {from: {x: 10, y: 20}, to: {x: 30, y: 40}, ms: 123, settle: true}]]);
assert.deepEqual(clockReads.splice(0), [32]);
for (const args of [
  ['-1', '20', '30', '40'], ['100', '20', '30', '40'], ['10', '-1', '30', '40'], ['10', '100', '30', '40'],
  ['10', '20', '-1', '40'], ['10', '20', '30', '100'],
]) {
  await assert.rejects(runAction(parseSession('swipe', args)), /inside the viewport/);
  assert.deepEqual(hostCalls, []);
  assert.deepEqual(clockReads, []);
}
await runAction(parseSession('back', []));
assert.deepEqual(hostCalls.splice(0), [['back', undefined]]);
await runAction(parseSession('keyboard', ['dismiss']));
assert.deepEqual(hostCalls.splice(0), [['dismissKeyboard', undefined]]);
await runAction(parseSession('key', ['Enter']));
assert.deepEqual(hostCalls.splice(0), [['press', {key: 'Enter'}]]);
assert.deepEqual(clockReads.splice(0), [32, 32, 32]);


{
  const outer = mkdtempSync(join(tmpdir(), 'petasos-session-client-'));
  const previousCwd = process.cwd();
  const previousSecret = process.env.PETASOS_SECRET_WIRE;
  try {
    const project = join(outer, 'project');
    const invocation = join(outer, 'invoke');
    mkdirSync(project);
    mkdirSync(invocation);
    writeFileSync(join(invocation, 'flow.json'), JSON.stringify({
      version: 1,
      steps: [{command: 'fill', args: ['--id', 'password', '${PETASOS_SECRET_WIRE}']}],
    }));
    process.env.PETASOS_SECRET_WIRE = 'client-value';
    process.chdir(invocation);
    const invoked = process.cwd();
    const path = endpoint(project);
    const requests = [];
    const listener = createNetServer({allowHalfOpen: true}, socket => {
      let body = '';
      socket.setEncoding('utf8').on('data', chunk => { body += chunk; });
      socket.on('end', () => {
        requests.push(JSON.parse(body));
        socket.end('{}');
      });
    });
    listener.listen(path);
    await once(listener, 'listening');
    const originalLog = console.log;
    console.log = () => {};
    try {
      await sessionClient(project, 'batch', ['batch.json', '--json']);
      await sessionClient(project, 'replay', ['flow.json', '--json']);
    } finally {
      console.log = originalLog;
      const closed = once(listener, 'close');
      listener.close();
      await closed;
      rmSync(path, {force: true});
    }
    assert.equal(requests.length, 2);
    assert.equal(requests[0].args[0], resolve(invoked, 'batch.json'));
    assert.equal(requests[0].cwd, invoked);
    assert.equal(requests[0].secrets, undefined);
    assert.equal(requests[1].args[0], resolve(invoked, 'flow.json'));
    assert.equal(requests[1].cwd, invoked);
    assert.deepEqual(requests[1].secrets, {PETASOS_SECRET_WIRE: 'client-value'});
  } finally {
    process.chdir(previousCwd);
    if (previousSecret === undefined) delete process.env.PETASOS_SECRET_WIRE;
    else process.env.PETASOS_SECRET_WIRE = previousSecret;
    rmSync(outer, {recursive: true, force: true});
  }
}

{
  const project = mkdtempSync(join(tmpdir(), 'petasos-session-socket-'));
  const path = endpoint(project);
  const originalSetTimeout = Socket.prototype.setTimeout;
  const originalLog = console.log;
  const timeoutCalls = [];
  let serving;
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  try {
    const screen = {root: {children: []}, viewport: {width: 100, height: 100}, keyboardVisible: false};
    let holdObservations = false;
    let observeStarted = false;
    let notifyObserveStarted;
    let releaseObservation;
    const observationStarted = new Promise(resolve => { notifyObserveStarted = resolve; });
    const observationGate = new Promise(resolve => { releaseObservation = resolve; });
    const call = async name => {
      if (name === 'observe') {
        if (holdObservations) {
          observeStarted = true;
          notifyObserveStarted();
          await observationGate;
        }
        return screen;
      }
      if (name === 'report') return {unsupported: [], omissions: []};
      throw new Error('Unexpected host call ' + name);
    };
    let notifyReceivingTimeout;
    const receivingTimeout = new Promise(resolve => { notifyReceivingTimeout = resolve; });
    Socket.prototype.setTimeout = function (ms, callback) {
      timeoutCalls.push({ms, observeStarted});
      if (ms === 30000) notifyReceivingTimeout();
      return originalSetTimeout.call(this, ms, callback);
    };
    let notifyListening;
    const listening = new Promise(resolve => { notifyListening = resolve; });
    console.log = () => notifyListening();
    serving = serveSession(project, call, child, ['--json'], [], undefined);
    await listening;
    holdObservations = true;
    const socket = createConnection(path);
    const response = new Promise((resolveResponse, rejectResponse) => {
      let data = '';
      socket.setEncoding('utf8').on('data', chunk => { data += chunk; });
      socket.on('end', () => resolveResponse(data));
      socket.on('error', rejectResponse);
    });
    await once(socket, 'connect');
    await receivingTimeout;
    assert.equal(timeoutCalls.some(call => call.ms === 0), false, 'timeout must still be active before end');
    socket.end(JSON.stringify({name: 'advance', value: '32'}));
    await observationStarted;
    assert.ok(
      timeoutCalls.some(call => call.ms === 0 && !call.observeStarted),
      'end must disable the idle timeout before queued command execution',
    );
    releaseObservation();
    const result = JSON.parse(await response);
    assert.equal(result.error, undefined);
    socket.destroy();
  } finally {
    console.log = originalLog;
    Socket.prototype.setTimeout = originalSetTimeout;
    child.emit('exit', 0, null);
    if (serving) await serving.catch(() => {});
    rmSync(path, {force: true});
    rmSync(project, {recursive: true, force: true});
  }
}

async function socketRequest(path, request) {
  const socket = createConnection(path);
  let data = '';
  const response = new Promise((resolveResponse, rejectResponse) => {
    socket.setEncoding('utf8').on('data', chunk => { data += chunk; });
    socket.on('end', () => resolveResponse(data));
    socket.on('close', () => resolveResponse(data));
    socket.on('error', rejectResponse);
  });
  await once(socket, 'connect');
  socket.end(JSON.stringify(request));
  return JSON.parse(await response);
}

async function startIsolatedSession(project, call, child, networkBusy, shutdown) {
  const originalLog = console.log;
  let notifyListening;
  const listening = new Promise(resolve => { notifyListening = resolve; });
  console.log = () => notifyListening();
  const serving = serveSession(project, call, child, ['--json'], [], undefined, networkBusy, shutdown);
  await listening;
  return {serving, restoreLog: () => { console.log = originalLog; }};
}

{
  const project = mkdtempSync(join(tmpdir(), 'petasos-session-hang-'));
  const path = endpoint(project);
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  const screen = {root: {children: []}, viewport: {width: 100, height: 100}, keyboardVisible: false};
  let holdObservations = false;
  let notifyObserveStarted;
  const observationStarted = new Promise(resolve => { notifyObserveStarted = resolve; });
  const never = new Promise(() => {});
  const call = async name => {
    if (name === 'observe') {
      if (holdObservations) {
        notifyObserveStarted();
        await never;
      }
      return screen;
    }
    if (name === 'report') return {unsupported: [], omissions: []};
    throw new Error('Unexpected host call ' + name);
  };
  let restoreLog = () => {};
  let serving;
  const actionSockets = [];
  try {
    let shutdowns = 0;
    ({serving, restoreLog} = await startIsolatedSession(project, call, child, () => false, () => { shutdowns++; }));
    assert.match((await socketRequest(path, null)).error, /command name/);
    holdObservations = true;
    const actionSocket = createConnection(path);
    actionSockets.push(actionSocket);
    actionSocket.on('error', () => {});
    await once(actionSocket, 'connect');
    actionSocket.end(JSON.stringify({name: 'advance', value: '32'}));
    await observationStarted;
    const result = await Promise.race([
      socketRequest(path, {name: 'close'}),
      sleep(1000).then(() => { throw new Error('close waited behind the blocked action'); }),
    ]);
    assert.deepEqual(result, {closed: true});
    assert.equal(shutdowns, 1);
    const outcome = await Promise.race([
      serving.then(() => 'settled', error => 'failed: ' + error.message),
      sleep(1000).then(() => 'timeout'),
    ]);
    assert.equal(outcome, 'settled');
  } finally {
    restoreLog();
    for (const socket of actionSockets) socket.destroy();
    child.emit('exit', 0, null);
    if (serving) await serving.catch(() => {});
    rmSync(path, {force: true});
    rmSync(project, {recursive: true, force: true});
  }
}

{
  const project = mkdtempSync(join(tmpdir(), 'petasos-session-exit-'));
  const path = endpoint(project);
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  const screen = {root: {children: []}, viewport: {width: 100, height: 100}, keyboardVisible: false};
  const call = async name => {
    if (name === 'observe') return screen;
    if (name === 'report') return {unsupported: [], omissions: []};
    throw new Error('Unexpected host call ' + name);
  };
  let restoreLog = () => {};
  try {
    const started = await startIsolatedSession(project, call, child);
    restoreLog = started.restoreLog;
    child.exitCode = 17;
    child.emit('exit', 17, null);
    await assert.rejects(started.serving, /exit code 17/);
  } finally {
    restoreLog();
    rmSync(path, {force: true});
    rmSync(project, {recursive: true, force: true});
  }
}

const root = resolve(import.meta.dirname, '..');

function writeFakeRunnerHost(dir) {
  const file = join(dir, 'fake-host.mjs');
  writeFileSync(file, String.raw`#!/usr/bin/env node
import {appendFileSync} from 'node:fs';
let buffer = Buffer.alloc(0);
const screen = {
  root: {id: 'root', role: 'generic', rect: {x: 0, y: 0, width: 100, height: 100}, states: {}, children: []},
  viewport: {width: 100, height: 100},
  keyboardVisible: false,
};
function reply(value) {
  console.log(JSON.stringify({type: 'lc', ok: true, value, virtualMs: 0, inFlight: 0, pending: 0}));
  console.log(JSON.stringify({type: 'repl-eval-complete'}));
}
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const newline = buffer.indexOf(10);
    if (newline < 0) return;
    const length = Number(buffer.subarray(0, newline).toString());
    if (buffer.length < newline + 1 + length) return;
    const source = buffer.subarray(newline + 1, newline + 1 + length).toString();
    buffer = buffer.subarray(newline + 1 + length);
    const prefix = '$$petasos("';
    if (!source.startsWith(prefix)) continue;
    const split = source.indexOf('", ', prefix.length);
    if (split < 0) continue;
    const command = source.slice(prefix.length, split);
    const raw = source.slice(split + 3, -1);
    const arg = raw === 'undefined' ? undefined : JSON.parse(raw);
    if (command === 'observe') {
      if (process.env.FAKE_HOST_MODE === 'reload' && arg?.advance) {
        // Complete an in-flight wait only after shutdown has ended the command stream.
        process.stdin.once('end', () => reply(screen));
        appendFileSync(process.env.FAKE_HOST_LOG, 'waiting');
        continue;
      }
      if (process.env.FAKE_HOST_MODE === 'hang' && arg?.advance) {
        appendFileSync(process.env.FAKE_HOST_LOG, 'hanging observe\\n');
        continue;
      }
      reply(screen);
      continue;
    }
    if (command === 'report') {
      reply({unsupported: [], omissions: []});
      if (process.env.FAKE_HOST_MODE === 'crash') setTimeout(() => process.exit(17), 20);
      continue;
    }
    reply({});
  }
});
setInterval(() => {}, 1000);
`);
  chmodSync(file, 0o755);
  return file;
}

function startFakeRunner(dir, mode) {
  const project = join(dir, 'project');
  mkdirSync(project);
  const flow = join(dir, 'flow.mjs');
  writeFileSync(flow, 'export default [["launch", {}]]\n');
  const log = join(dir, 'host.log');
  const runner = spawn(process.execPath, [
    join(root, 'src/run.mts'), writeFakeRunnerHost(dir), join(dir, 'dummy.hbc'), flow,
    '--quiet', '--serve', '--json',
  ], {
    env: {...process.env, PETASOS_PROJECT: project, FAKE_HOST_MODE: mode, FAKE_HOST_LOG: log},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  runner.stdout.on('data', chunk => { stdout += chunk; });
  runner.stderr.on('data', chunk => { stderr += chunk; });
  return {project, log, runner, exited: once(runner, 'exit'), output: () => stdout + stderr};
}

async function waitForSessionSocket(path) {
  let lastError;
  for (let i = 0; i < 500; i++) {
    const socket = createConnection(path);
    try {
      await once(socket, 'connect');
      socket.end();
      return;
    } catch (error) {
      lastError = error;
      socket.destroy();
      await sleep(10);
    }
  }
  throw lastError ?? new Error('session socket did not appear');
}

async function runnerExitWithin(exited, ms) {
  return Promise.race([
    exited,
    sleep(ms).then(() => { throw new Error('runner did not terminate in bounded time'); }),
  ]);
}

for (const reload of [false, true]) {
  const dir = mkdtempSync(join(tmpdir(), 'petasos-runner-hang-'));
  const {project, log, runner, exited, output} = startFakeRunner(dir, reload ? 'reload' : 'hang');
  try {
    const path = endpoint(project);
    try { await waitForSessionSocket(path); }
    catch (error) { throw new Error((error instanceof Error ? error.message : String(error)) + '\nrunner output:\n' + output()); }
    const actionSocket = createConnection(path);
    actionSocket.on('error', () => {});
    await once(actionSocket, 'connect');
    actionSocket.end(JSON.stringify(reload ? {name: 'wait', target: {label: 'Missing'}, timeout: 5000} : {name: 'advance', value: '32'}));
    for (let i = 0; i < 100 && !existsSync(log); i++) await sleep(10);
    assert.equal(existsSync(log), true, 'the fake host received the hanging observation');
    const result = await Promise.race([
      socketRequest(path, {name: reload ? 'reload' : 'close'}),
      sleep(1000).then(() => { throw new Error('close waited behind the hanging host action'); }),
    ]);
    assert.deepEqual(result, reload ? {closed: true, reloading: true} : {closed: true});
    const [code, signal] = await runnerExitWithin(exited, 2000);
    assert.equal(code, reload ? RELOAD_EXIT_CODE : 0, output());
    assert.equal(signal, null);
    actionSocket.destroy();
  } finally {
    if (runner.exitCode == null && runner.signalCode == null) runner.kill();
    rmSync(endpoint(project), {force: true});
    rmSync(dir, {recursive: true, force: true});
  }
}

{
  const dir = mkdtempSync(join(tmpdir(), 'petasos-runner-exit-'));
  const {runner, exited, output} = startFakeRunner(dir, 'crash');
  try {
    const [code, signal] = await runnerExitWithin(exited, 2000);
    assert.equal(code, 1, output());
    assert.equal(signal, null);
    assert.match(output(), /exit code 17/);
  } finally {
    if (runner.exitCode == null && runner.signalCode == null) runner.kill();
    rmSync(dir, {recursive: true, force: true});
  }
}

const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'session-')));
const cli = join(root, 'src/cli.mts');
const env = {...process.env, PETASOS_RN: process.env.PETASOS_RN ?? join(root, '.rn')};
const platform = process.argv[2] ?? 'ios';
writeFileSync(join(cwd, 'bundle.sh'), 'cp "$PETASOS_RN/private/react-native-fantom/petasos-$1/app.js" "$2"');
writeFileSync(join(cwd, 'mocks.js'), '');
function run(...args) {
  return spawnSync(process.execPath, [cli, ...args], {cwd, env, timeout: 10000, encoding: 'utf8'});
}
function json(...args) {
  const result = run(...args, '--json');
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
function blackRunRatio(file) {
  const png = PNG.sync.read(readFileSync(file));
  let best = 0;
  for (let y = 0; y < png.height; y++) {
    let black = 0;
    for (let x = 0; x < png.width; x++) {
      const i = (y * png.width + x) * 4;
      if (png.data[i + 3] && png.data[i] < 16 && png.data[i + 1] < 16 && png.data[i + 2] < 16) black++;
    }
    best = Math.max(best, black);
  }
  return best / png.width;
}
function rowNumbers(screen) {
  const rows = [];
  function visit(node) {
    const match = /^Item (\d+)$/.exec(node.label ?? '');
    if (match) rows.push(Number(match[1]));
    node.children.forEach(visit);
  }
  screen.nodes.forEach(visit);
  return rows;
}
const defaults = process.argv.includes('--diff') ? ['--output', 'diff'] : [];
const server = spawn(process.execPath, [cli, 'serve', '--json', '--platform', platform, ...defaults], {cwd, env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 120000});
const exited = once(server, 'exit');
try {
  const lines = createInterface({input: server.stdout});
  const [line] = await Promise.race([once(lines, 'line'), exited.then(() => { throw new Error('serve exited before snapshot'); })]);
  const initial = JSON.parse(line);
  assert.match(run('serve', '--platform', platform).stderr, /already running/);
  assert.match(run('diff', 'snapshot', '-i').stdout, /no changes/);
  assert.match(run('diff', 'bad').stderr, /Expected diff snapshot/);
  assert.match(run('swipe', '0', '0', 'NaN', '1').stderr, /finite logical coordinates/);
  assert.match(run('swipe', '0', '0', '1', '1', '--duration', '0').stderr, /1–5000 ms/);
  assert.match(run('key', 'Escape').stderr, /key Enter\|Backspace/);
  assert.match(run('keyboard', 'hide').stderr, /keyboard dismiss/);
  assert.match(run('screenshot', 'shot.jpg').stderr, /path\.png/);
  const controls = json('snapshot', '-i').nodes;
  assert.equal(controls.length, 3);
  const [email, password, login] = controls.map(n => n.ref);
  assert.equal(initial.nodes.find(n => n.testId === 'login').ref, login);
  assert.match(run('press', login).stderr, /disabled/);
  assert.equal(json('find', '--role', 'textbox', '--name', 'Email').nodes[0].ref, email);
  assert.match(run('find', '--role', 'textbox').stderr, /Ambiguous/);
  assert.match(run('wait', '--id', 'login', '--enabled', '--timeout', '32').stderr, /timed out/);
  json('fill', '--id', 'email', 'me@example.com');
  const filled = json('fill', 'Password', 'secret', '-i');
  assert.ok(!JSON.stringify(filled).includes('secret'));
  if (defaults.length) assert.ok(filled.changes.length);
  else assert.equal(filled.nodes[2].ref, login);
  const securePath = join(cwd, 'secure.png');
  const plainShot = run('screenshot', 'secure.png');
  assert.equal(plainShot.status, 0, plainShot.stderr);
  assert.equal(plainShot.stdout.trim(), securePath);
  assert.equal(readFileSync(securePath).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(blackRunRatio(securePath) > 0.5, 'secure input is masked in the screenshot');
  assert.deepEqual(json('screenshot', 'secure-json.png'), {path: join(cwd, 'secure-json.png')});
  const nestedShot = run('screenshot', 'shots/nested.png');
  assert.equal(nestedShot.status, 0, nestedShot.stderr);
  assert.equal(nestedShot.stdout.trim(), join(cwd, 'shots', 'nested.png'));
  assert.equal(readFileSync(join(cwd, 'shots', 'nested.png')).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  json('fill', '--id', 'email', 'a@');
  json('wait', login, '--enabled');
  assert.equal(json('find', '--id', 'email').nodes[0].states.focused, true);
  json('key', 'Backspace');
  assert.equal(json('find', '--id', 'login').nodes[0].states.disabled, true);
  assert.equal(json('find', '--id', 'email').nodes[0].states.focused, true);
  json('keyboard', 'dismiss');
  assert.notEqual(json('find', '--id', 'email').nodes[0].states.focused, true);
  json('fill', '--id', 'email', 'a@');
  assert.equal(json('find', '--id', 'email').nodes[0].states.focused, true);
  json('key', 'Enter');
  assert.notEqual(json('find', '--id', 'email').nodes[0].states.focused, true);
  json('wait', login, '--enabled');
  const backed = run('back', '--json');
  if (platform === 'ios') assert.match(backed.stderr, /no screen to go back to/);
  else assert.equal(backed.status, 0, backed.stderr);
  const delta = json('diff', 'snapshot', '-i');
  assert.ok(delta.changes.some(c => c.type === 'removed' && c.line.includes(login) && c.line.includes('disabled')));
  assert.ok(delta.changes.some(c => c.type === 'added' && c.line.includes(login)));
  assert.ok(!JSON.stringify(delta).includes('secret'));
  assert.deepEqual(json('diff', 'snapshot').changes, []);
  assert.match(run('fill', login, 'ignored').stderr, /editable/);
  json('wait', login, '--enabled');
  const pressed = json('press', '--role', 'pressable', '--name', 'Log in', '--diff');
  assert.ok(pressed.changes.some(c => c.line.includes('Signing in')));
  assert.ok(!pressed.nodes);
  assert.match(run('wait', 'Cart: 0').stdout, /Cart: 0/);
  json('wait', 'Sign in', '--hidden');
  const diff = run('diff', 'snapshot').stdout;
  assert.match(diff, /^- .*Log in/m);
  assert.match(diff, /^\+ .*Cart: 0/m);
  assert.doesNotMatch(diff, /Signing in/);
  const top = json('snapshot');
  const {width, height} = top.viewport;
  const swiped = json('swipe', String(width / 2), String(height * 0.75), String(width / 2), String(height * 0.25), '--duration', '250');
  if (swiped.nodes) assert.ok(Math.min(...rowNumbers(swiped)) > Math.min(...rowNumbers(top)), 'coordinate swipe scrolls the list');
  else assert.ok(swiped.changes.some(c => c.type === 'added' && /pressable "Item \d+"/.test(c.line)), 'coordinate swipe scrolls the list');
  const defaultShot = json('screenshot');
  assert.deepEqual(defaultShot, {path: join(cwd, 'build', 'session.png')});
  assert.equal(readFileSync(defaultShot.path).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const sinceTop = json('diff', 'snapshot');
  assert.ok(sinceTop.changes.some(c => /Item \d+/.test(c.line)), 'screenshot leaves the explicit diff baseline unchanged');
  json('snapshot');
  assert.deepEqual(json('diff', 'snapshot', '-i').changes, []);
  assert.match(run('tap', login).stderr, /Stale/);
  json('wait', '--idle');
  json('advance', '3200');
  const list = json('find', '--id', 'list').nodes[0];
  assert.equal(list.role, 'scrollview');
  assert.ok(json('scroll', list.ref, 'down', '--diff').changes.length);
  json('scroll', 'up');
  assert.match(run('scroll', '--id', 'list', 'until', 'Item 300').stdout, /Item 300/);
  assert.equal(json('close').closed, true);
  assert.deepEqual(await exited, [0, null], 'serve should exit normally after close');
  assert.match(run('snapshot').stderr, /No session/);
  const single = json('open', '--platform', platform, '--semantic');
  assert.ok(single.semanticTree.nodes.some(n => n.label === 'Sign in'));
  assert.ok(!JSON.stringify(single.semanticTree).includes('@e'));
  console.log('ok  session', platform);
} finally {
  if (server.exitCode == null) server.kill();
  rmSync(cwd, {recursive: true, force: true});
}
