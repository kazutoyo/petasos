// Requires the example bundle and host from scripts/test.sh for the chosen platform.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {createRequire} from 'node:module';
import {diffSnapshot, semanticTree} from '../src/semantic.mjs';
import {act, parseSession} from '../src/session-actions.mjs';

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

const root = resolve(import.meta.dirname, '..');
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'session-')));
const cli = join(root, 'src/cli.mjs');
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
const server = spawn(process.execPath, [cli, 'serve', '--json', '--platform', platform, ...defaults], {cwd, env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 20000});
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
  assert.equal((await exited)[0], 0);
  assert.match(run('snapshot').stderr, /No session/);
  const single = json('open', '--platform', platform, '--semantic');
  assert.ok(single.semanticTree.nodes.some(n => n.label === 'Sign in'));
  assert.ok(!JSON.stringify(single.semanticTree).includes('@e'));
  console.log('ok  session', platform);
} finally {
  if (server.exitCode == null) server.kill();
  rmSync(cwd, {recursive: true, force: true});
}
