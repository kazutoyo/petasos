// End-to-end CLI routing for concurrent named sessions. Requires the local Petasos host; no simulator or emulator.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {parseSession} from '../src/session-actions.mts';

assert.equal(parseSession('fill', ['Password', '--session', '--json', '--session', 'alpha']).value, '--session');
assert.equal(parseSession('fill', ['Password', '--session', '--json', '--session', 'alpha']).session, 'alpha');
assert.deepEqual(parseSession('network', ['list', '--json', '--session', 'alpha']).args, ['list']);
assert.equal(parseSession('clock', ['skip', '1s', '--session=alpha']).session, 'alpha');
assert.throws(() => parseSession('snapshot', ['--session', 'bad name']), /--session/);

const root = resolve(import.meta.dirname, '..');
const cli = join(root, 'src/cli.mts');
const platform = process.argv[2] ?? 'ios';
const cwd = mkdtempSync(join(tmpdir(), 'petasos-session-integration-'));
const project = join(cwd, 'petasos');
mkdirSync(project);
writeFileSync(join(project, 'bundle.sh'), 'cp "$PETASOS_RN/private/react-native-fantom/petasos-$1/app.js" "$2"');
writeFileSync(join(project, 'mocks.js'), '');
const env = {
  ...process.env,
  PETASOS_RN: process.env.PETASOS_RN ?? join(root, '.rn'),
  PETASOS_SECRET_EMAIL: 'replayed@example.com',
  PETASOS_SECRET_PASSWORD: 'replayed-secret',
};
const serveEnv = {
  ...env,
  // Neither server value can enable the login button. Replay must use both client values.
  PETASOS_SECRET_EMAIL: 'invalid',
  PETASOS_SECRET_PASSWORD: 'x',
};

function run(...args) {
  return spawnSync(process.execPath, [cli, ...args], {cwd, env, timeout: 10000, encoding: 'utf8'});
}
function json(...args) {
  const result = run(...args, '--json');
  assert.equal(result.status, 0, `${args.join(' ')}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}
function withTimeout(promise, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out waiting for ' + label)), 30000);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
function serveSession(session, extra = []) {
  const child = spawn(process.execPath, [cli, 'serve', '--json', '--platform', platform, '--session', session, ...extra], {
    cwd, env: serveEnv, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stderr = [];
  child.stderr.on('data', chunk => stderr.push(String(chunk)));
  const lines = [];
  const waiters = [];
  createInterface({input: child.stdout}).on('line', line => {
    if (waiters.length) waiters.shift()(line);
    else lines.push(line);
  });
  const exit = new Promise(resolve => child.once('exit', (code, signal) => resolve({code, signal})));
  return {
    child,
    exit,
    stderr: () => stderr.join(''),
    async nextJson(label) {
      const line = await withTimeout(lines.length ? Promise.resolve(lines.shift()) : new Promise(resolve => waiters.push(resolve)), label);
      return JSON.parse(line);
    },
  };
}
function attachMcp(session) {
  const child = spawn(process.execPath, [cli, 'mcp', '--session', session], {cwd, env, stdio: ['pipe', 'pipe', 'pipe']});
  const stderr = [];
  child.stderr.on('data', chunk => stderr.push(String(chunk)));
  const inbox = [];
  const waiters = [];
  let text = '';
  child.stdout.on('data', chunk => {
    text += chunk;
    for (;;) {
      const newline = text.indexOf('\n');
      if (newline < 0) break;
      const line = text.slice(0, newline);
      text = text.slice(newline + 1);
      const message = JSON.parse(line);
      if (waiters.length) waiters.shift()(message);
      else inbox.push(message);
    }
  });
  const exit = new Promise(resolve => child.once('exit', (code, signal) => resolve({code, signal})));
  let id = 0;
  return {
    stderr: () => stderr.join(''),
    async request(method, params) {
      const requestId = ++id;
      child.stdin.write(JSON.stringify({jsonrpc: '2.0', id: requestId, method, params}) + '\n');
      const message = await withTimeout(inbox.length ? Promise.resolve(inbox.shift()) : new Promise(resolve => waiters.push(resolve)), method);
      assert.equal(message.id, requestId);
      return message;
    },
    write(message) { child.stdin.write(JSON.stringify(message) + '\n'); },
    async close() {
      child.stdin.end();
      assert.deepEqual(await withTimeout(exit, 'mcp exit'), {code: 0, signal: null});
    },
  };
}
const labels = screen => JSON.stringify(screen.nodes ?? []);

const alpha = serveSession('alpha');
const beta = serveSession('beta', ['--output', 'none']);
try {
  const [alphaInitial, betaInitial] = await Promise.all([
    alpha.nextJson('alpha initial snapshot'),
    beta.nextJson('beta initial snapshot'),
  ]);
  assert.match(labels(alphaInitial), /Sign in/);
  assert.match(labels(betaInitial), /Sign in/);

  // Actions on beta default to silent output because this session was started with --output=none.
  assert.equal(json('find', '--id', 'email', '--session', 'beta').nodes[0].testId, 'email');
  const silent = json('advance', '32', '--session', 'beta');
  assert.equal(silent.nodes, undefined);
  assert.equal(silent.changes, undefined);
  assert.equal(run('advance', '32', '--session', 'beta').stdout.trim(), '');

  // A positional fill value may itself be `--session`; only the trailing option selects the session.
  json('fill', '--id', 'email', 'alpha@example.com', '--session', 'alpha');
  const tricky = run('fill', 'Password', '--session', '--json', '--session', 'alpha');
  assert.equal(tricky.status, 0, tricky.stderr);
  assert.ok(!tricky.stdout.includes('alpha@example.com'));
  json('wait', '--id', 'login', '--enabled', '--session', 'alpha');

  const inspection = json('inspect', '--id', 'login', '--session', 'alpha');
  assert.equal(inspection.ok, true);
  assert.equal(inspection.target.testId, 'login');
  assert.ok(inspection.bounds.rect.width > 0);
  const explanation = json('explain', '--id', 'login', '--session', 'alpha');
  assert.equal(explanation.ok, true);
  assert.equal(typeof explanation.actionable, 'boolean');

  const profileStart = json('profile', 'start', '--session', 'alpha');
  assert.equal(profileStart.profiling, true);
  const pressed = json('press', '--role', 'pressable', '--name', 'Log in', '--diff', '--session', 'alpha');
  assert.ok(pressed.changes.length > 0);
  const profileStop = json('profile', 'stop', '--session', 'alpha');
  assert.equal(profileStop.profiling, false);
  assert.ok(profileStop.totals.commits >= 0);
  json('wait', 'Cart: 0', '--session', 'alpha');

  // Clock, logs, network and native diagnostics all route through the same serialized session socket.
  const clock = json('clock', 'status', '--session', 'alpha');
  assert.equal(typeof clock.wallMs, 'number');
  assert.equal(clock.frozen, false);
  const frozen = json('clock', 'freeze', '--session', 'alpha');
  assert.equal(frozen.frozen, true);
  const skipped = json('clock', 'skip', '1s', '--session', 'alpha');
  assert.ok(skipped.wallMs >= frozen.wallMs + 1000);
  assert.match(run('clock', 'status', '--session', 'alpha').stdout, /wallMs=/);
  assert.ok(Array.isArray(json('logs', '--session', 'alpha').logs));
  const network = json('network', 'list', '--session', 'alpha');
  assert.ok(Array.isArray(network.entries));
  assert.equal(json('network', 'offline', '--session', 'alpha').overrides.offline, true);
  assert.equal(json('network', 'reset', '--session', 'alpha').overrides.offline, false);
  assert.equal(typeof json('native', 'coverage', '--session', 'alpha').coverage.methods, 'number');
  assert.ok(Array.isArray(json('native', 'calls', '--session', 'alpha').calls));

  // The other named session did not follow alpha's navigation.
  const betaBefore = json('snapshot', '--session', 'beta');
  assert.match(labels(betaBefore), /Sign in/);
  assert.doesNotMatch(labels(betaBefore), /Cart: 0/);

  // Diagnostics must not become snapshot diffs: beta's baseline still predates these fills.
  json('fill', '--id', 'email', 'beta@example.com', '--session', 'beta');
  json('fill', 'Password', 'beta-secret', '--session', 'beta');
  json('logs', '--session', 'beta');
  json('network', 'list', '--session', 'beta');
  const betaDiff = json('diff', 'snapshot', '-i', '--session', 'beta');
  assert.ok(betaDiff.changes.length > 0, 'diagnostics mutated the diff baseline');

  // Reload restarts only the alpha runner in the same parent serve process.
  const reloading = json('reload', '--session', 'alpha');
  assert.equal(reloading.closed, true);
  assert.equal(reloading.reloading, true);
  const restarted = await alpha.nextJson('alpha restarted snapshot');
  assert.match(labels(restarted), /Sign in/);
  assert.doesNotMatch(labels(restarted), /Cart: 0/);
  const betaAfterReload = json('snapshot', '--session', 'beta');
  assert.match(labels(betaAfterReload), /Sign in/);
  assert.doesNotMatch(labels(betaAfterReload), /Cart: 0/);

  // An MCP client attaches to the still-running named beta session through the same Unix socket.
  const bridge = attachMcp('beta');
  const initialize = await bridge.request('initialize', {
    protocolVersion: '2025-03-26', capabilities: {}, clientInfo: {name: 'session-integration', version: '0'},
  });
  assert.equal(initialize.result.serverInfo.name, 'petasos-session');
  bridge.write({jsonrpc: '2.0', method: 'notifications/initialized', params: {}});
  const tools = await bridge.request('tools/list', {});
  assert.ok(tools.result.tools.some(tool => tool.name === 'snapshot'));
  const snapshot = await bridge.request('tools/call', {name: 'snapshot', arguments: {}});
  assert.equal(snapshot.error, undefined, bridge.stderr());
  assert.match(JSON.stringify(snapshot.result.structuredContent.nodes), /Sign in/);
  await bridge.close();

  // Flow commands route through the nested, serialized execute path and use stable per-session files.
  const forms = json('forms', '--session', 'alpha');
  assert.deepEqual(forms.forms[0].inputs.map(input => input.testId), ['email', 'password']);
  writeFileSync(join(cwd, 'integration-form.json'), JSON.stringify({
    fields: {email: 'form@example.com', password: 'form-secret'},
  }));
  const filledForm = json('fill-form', 'integration-form.json', '--session', 'alpha');
  assert.equal(filledForm.filled, 2);
  assert.equal(filledForm.submitted, false);

  assert.equal(json('record', 'start', 'integration.flow.json', '--session', 'alpha').recording, true);
  json('fill', '--id', 'email', 'recorded@example.com', '--session', 'alpha');
  json('fill', '--id', 'password', 'recorded-secret', '--session', 'alpha');
  json('press', '--id', 'login', '--session', 'alpha');
  json('wait', 'Cart: 0', '--session', 'alpha');
  assert.equal(json('record', 'stop', '--session', 'alpha').steps, 4);
  const recordingText = readFileSync(join(cwd, 'integration.flow.json'), 'utf8');
  assert.ok(!recordingText.includes('recorded@example.com'));
  assert.ok(!recordingText.includes('recorded-secret'));
  assert.match(recordingText, /PETASOS_SECRET_EMAIL/);
  assert.match(recordingText, /PETASOS_SECRET_PASSWORD/);

  const replayed = json('replay', 'integration.flow.json', '--session', 'beta');
  assert.equal(replayed.replayed, 4);
  json('wait', 'Cart: 0', '--session', 'beta');
  const exported = json('export', 'integration.flow.json', '--format', 'e2e', '--session', 'alpha');
  assert.match(exported.source, /secret\("PETASOS_SECRET_EMAIL"\)/);
  assert.ok(!exported.source.includes('recorded@example.com'));
  assert.ok(!exported.source.includes('recorded-secret'));
  writeFileSync(join(cwd, 'integration-batch.json'), JSON.stringify([
    ['wait', 'Cart: 0'],
    ['snapshot'],
  ]));
  assert.equal(json('batch', 'integration-batch.json', '--session', 'beta').steps, 2);
  assert.match(run('export', 'integration.flow.json', '--format', 'e2e', '--session', 'alpha').stdout, /import \{ expect, test \} from 'e2e'/);
  assert.match(run('batch', 'integration-batch.json', '--session', 'beta').stdout, /ran 2 step/);

  assert.equal(json('close', '--session', 'alpha').closed, true);
  assert.equal(json('close', '--session', 'beta').closed, true);
  assert.deepEqual(await withTimeout(alpha.exit, 'alpha serve exit'), {code: 0, signal: null});
  assert.deepEqual(await withTimeout(beta.exit, 'beta serve exit'), {code: 0, signal: null});
  assert.match(run('snapshot', '--session', 'alpha').stderr, /No session/);
  const controls = serveSession('controls', ['--output', 'interactive']);
  try {
    const initial = await controls.nextJson('interactive snapshot');
    assert.doesNotMatch(labels(initial), /Sign in/);
    assert.match(labels(initial), /Email/);
    assert.doesNotMatch(labels(json('advance', '32', '--session', 'controls')), /Sign in/);
    json('close', '--session', 'controls');
    await withTimeout(controls.exit, 'interactive serve exit');
  } finally {
    if (controls.child.exitCode == null) controls.child.kill();
  }
  console.log('ok  session-integration', platform);
} finally {
  if (alpha.child.exitCode == null) alpha.child.kill();
  if (beta.child.exitCode == null) beta.child.kill();
  rmSync(cwd, {recursive: true, force: true});
}
