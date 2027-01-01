// Unit tests for session-flow automation using the real parser, semantic tree and action implementation
// over a small in-memory React Native-like host.
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {act, parseSession} from '../src/session-actions.mjs';
import {semanticTree} from '../src/semantic.mjs';
import {createFlows} from '../src/session-flows.mjs';

const temporary = mkdtempSync(join(tmpdir(), 'petasos-flows-'));

function select(screen, query) {
  const matches = [];
  function visit(node) {
    if (Object.entries(query).every(([key, value]) => node[key] === value)) matches.push(node);
    for (const child of node.children ?? []) visit(child);
  }
  for (const node of screen.nodes) visit(node);
  if (matches.length > 1) throw new Error('Ambiguous selector. Use a unique --id or @eN.');
  return matches[0];
}
function required(screen, query) {
  const node = select(screen, query);
  if (!node) throw new Error(query.ref ? 'Stale or unknown ref. Run petasos snapshot.' : 'No visible match. Run petasos snapshot.');
  return node;
}

function hostTree(state) {
  const email = {id: 'email-node', role: 'textbox', name: 'Email', testId: 'email', states: {}, children: []};
  const password = {id: 'password-node', role: 'textbox', name: 'Password', testId: 'password', states: {secure: true}, children: []};
  const login = {id: 'login-node', role: 'button', name: 'Log in', testId: 'login', states: {disabled: true}, children: [
    {id: 'login-text', role: 'text', text: 'Log in', states: {}, children: []},
  ]};
  const enable = {id: 'enable-node', role: 'button', name: 'Enable', states: {}, children: [
    {id: 'enable-text', role: 'text', text: 'Enable', states: {}, children: []},
  ]};
  const sameA = {id: 'same-a', role: 'button', name: 'Same', states: {}, children: []};
  const sameB = {id: 'same-b', role: 'button', name: 'Same', states: {}, children: []};
  const newsletter = {id: 'newsletter-node', role: 'textbox', name: 'Newsletter email', testId: 'newsletter', states: {}, children: []};
  const subscribe = {id: 'subscribe-node', role: 'button', name: 'Subscribe', states: {}, children: []};
  const loginForm = {id: 'login-form-node', role: 'generic', testId: 'login-form', states: {}, children: [email, password, login]};
  const newsletterForm = {id: 'newsletter-form-node', role: 'generic', testId: 'newsletter-form', states: {}, children: [newsletter, subscribe]};
  const signedOut = [
    {id: 'title', role: 'text', text: 'Sign in', states: {}, children: []},
    loginForm, newsletterForm, enable, sameA, sameB,
  ];
  const signedIn = [
    {id: 'welcome', role: 'text', text: 'Welcome back', states: {}, children: []},
    {id: 'cart', role: 'text', text: 'Cart: 0', states: {}, children: []},
  ];
  return {
    root: {id: 'root', role: 'generic', states: {}, children: signedOut},
    nodes: {email, password, login, enable, sameA, sameB, newsletter, subscribe},
    show() {
      login.states.disabled = !(state.values.email && state.values.password);
      this.root.children = state.signedIn ? signedIn : signedOut;
    },
  };
}

function createHarness(project) {
  const state = {values: {}, signedIn: false, calls: []};
  const host = hostTree(state);
  const tree = semanticTree();
  host.show();
  const read = async () => {
    host.show();
    return tree.snapshot({root: host.root, viewport: {width: 390, height: 844}, keyboardVisible: false});
  };
  const call = async (command, arg) => {
    state.calls.push({command, arg});
    if (command === 'fill') {
      const node = Object.values(host.nodes).find(item => item.id === arg.id);
      if (!node) throw new Error('unknown input');
      if (node === host.nodes.email) state.values.email = arg.text;
      if (node === host.nodes.password) state.values.password = arg.text;
      return {};
    }
    if (command === 'perform') {
      if (arg.id === 'login-node' && state.values.email && state.values.password) state.signedIn = true;
      return {};
    }
    if (command === 'back' || command === 'dismissKeyboard' || command === 'press') return {};
    if (command === 'swipe') return {moved: true};
    throw new Error('unexpected host command ' + command);
  };
  /** @type {any} */
  let flows;
  async function execute(request) {
    const before = await read();
    const screen = request.name === 'snapshot' || request.name === 'diff' ? before : await act(request, before, tree, read, call);
    await flows.record(request, before);
    return screen;
  }
  flows = createFlows({project, tree, read, execute, parseSession, required});
  return {state, host, tree, read, execute, flows};
}

async function rejects(promise, pattern, forbidden = []) {
  const error = await promise.then(() => null, error => error);
  assert.ok(error, 'expected rejection');
  assert.match(error.message, pattern);
  for (const value of forbidden) assert.ok(!error.message.includes(value), `error leaked ${value}`);
  return error;
}

try {
  // forms reports inputs, grouping, disabled/secure state and a likely submit without inventing values.
  {
    const harness = createHarness(temporary);
    const forms = await harness.flows.handle({name: 'forms', args: []});
    assert.equal(forms.forms.length, 2);
    const [form, letter] = forms.forms;
    assert.deepEqual(form.inputs.map(input => input.testId), ['email', 'password']);
    assert.deepEqual(form.inputs[0].selector, {testId: 'email'});
    assert.equal(form.inputs[1].secure, true);
    assert.equal(form.submit.testId, 'login');
    assert.equal(form.submit.disabled, true);
    assert.deepEqual(letter.inputs.map(input => input.testId), ['newsletter']);
    assert.equal(letter.submit.label, 'Subscribe');
    assert.ok(!('value' in form.inputs[0]) && !('value' in form.inputs[1]));
  }

  // fill-form consumes explicit selectors/values, fills in order and presses only the explicit submit.
  {
    const harness = createHarness(temporary);
    const file = join(temporary, 'login-form.json');
    writeFileSync(file, JSON.stringify({
      fields: [
        {testId: 'email', value: 'me@example.com'},
        {selector: {role: 'textbox', label: 'Password'}, value: 'hunter2'},
      ],
      submit: {testId: 'login'},
    }));
    const result = await harness.flows.handle({name: 'fill-form', args: ['login-form.json']});
    assert.equal(result.filled, 2);
    assert.equal(result.submitted, true);
    assert.equal(harness.state.signedIn, true);
    assert.deepEqual(harness.state.values, {email: 'me@example.com', password: 'hunter2'});
    assert.ok(!JSON.stringify({fields: result.fields}).includes('hunter2'));
  }

  // Recording rewrites refs and labels to stable selectors and writes placeholders instead of fill values.
  const recording = join(temporary, 'login.flow.json');
  {
    const harness = createHarness(temporary);
    const started = await harness.flows.handle({name: 'record', args: ['start', 'login.flow.json']});
    assert.equal(started.recording, true);
    const snapshot = await harness.read();
    const enableRef = flattenRefs(snapshot).find(node => node.label === 'Enable').ref;
    await harness.execute(parseSession('press', [enableRef]));
    await harness.execute(parseSession('fill', ['--id', 'email', 'me@example.com']));
    await harness.execute(parseSession('fill', ['--id', 'password', 'hunter2']));
    await harness.execute(parseSession('press', ['--id', 'login']));
    const stopped = await harness.flows.handle({name: 'record', args: ['stop']});
    assert.equal(stopped.steps, 4);
    const text = readFileSync(recording, 'utf8');
    assert.ok(!text.includes('me@example.com'));
    assert.ok(!text.includes('hunter2'));
    const saved = JSON.parse(text);
    assert.equal(saved.version, 1);
    assert.deepEqual(saved.steps.map(step => step.command), ['press', 'fill', 'fill', 'press']);
    assert.deepEqual(saved.steps[0].args, ['--role', 'button', '--name', 'Enable']);
    assert.deepEqual(saved.steps[1].args, ['--id', 'email', '${PETASOS_SECRET_EMAIL}']);
    assert.deepEqual(saved.steps[2].args, ['--id', 'password', '${PETASOS_SECRET_PASSWORD}']);
    assert.deepEqual(saved.steps[3].args, ['--id', 'login']);
  }

  // Replay resolves placeholders from the environment and runs through the same serialized execute path.
  {
    process.env.PETASOS_SECRET_EMAIL = 'replay@example.com';
    process.env.PETASOS_SECRET_PASSWORD = 'replay-secret';
    const harness = createHarness(temporary);
    const result = await harness.flows.handle({name: 'replay', args: ['login.flow.json']});
    assert.equal(result.replayed, 4);
    assert.equal(harness.state.signedIn, true);
    assert.deepEqual(harness.state.values, {email: 'replay@example.com', password: 'replay-secret'});
  }

  // Missing replay secrets identify only the variable, never another secret value.
  {
    delete process.env.PETASOS_SECRET_PASSWORD;
    const harness = createHarness(temporary);
    await rejects(harness.flows.handle({name: 'replay', args: ['login.flow.json']}), /PETASOS_SECRET_PASSWORD/, ['replay@example.com']);
    process.env.PETASOS_SECRET_PASSWORD = 'replay-secret';
  }

  // Coordinate and navigation controls record exact arguments, replay, and export where e2e has an equivalent.
  {
    const harness = createHarness(temporary);
    await harness.flows.handle({name: 'record', args: ['start', 'controls.flow.json']});
    await harness.execute(parseSession('swipe', ['200', '650', '200', '250', '--duration', '250']));
    await harness.execute(parseSession('back', []));
    await harness.execute(parseSession('keyboard', ['dismiss']));
    await harness.execute(parseSession('key', ['Enter']));
    await harness.flows.handle({name: 'record', args: ['stop']});
    const saved = JSON.parse(readFileSync(join(temporary, 'controls.flow.json'), 'utf8'));
    assert.deepEqual(saved.steps, [
      {command: 'swipe', args: ['200', '650', '200', '250', '--duration', '250']},
      {command: 'back', args: []},
      {command: 'keyboard', args: ['dismiss']},
      {command: 'key', args: ['Enter']},
    ]);

    const replayed = createHarness(temporary);
    await replayed.flows.handle({name: 'replay', args: ['controls.flow.json']});
    assert.deepEqual(replayed.state.calls.map(call => call.command), ['swipe', 'back', 'dismissKeyboard', 'press']);

    writeFileSync(join(temporary, 'navigation.flow.json'), JSON.stringify({version: 1, steps: saved.steps.slice(0, 2)}));
    const exported = await replayed.flows.handle({name: 'export', args: ['navigation.flow.json', '--format', 'e2e']});
    assert.match(exported.source, /async \(\{ app, screen \}\)/);
    assert.match(exported.source, /screen\.swipe\(\{ from: \{ x: 200, y: 650 \}, to: \{ x: 200, y: 250 \}, duration: 250 \}\)/);
    assert.match(exported.source, /await app\.back\(\)/);
    await rejects(replayed.flows.handle({name: 'export', args: ['controls.flow.json', '--format', 'e2e']}), /keyboard.*no targetless public e2e fixture/);
  }

  // Export returns repository e2e syntax with secret lookup code, never literal recorded values.
  {
    const harness = createHarness(temporary);
    const exported = await harness.flows.handle({name: 'export', args: ['login.flow.json', '--format', 'e2e']});
    assert.equal(exported.format, 'e2e');
    assert.match(exported.source, /import \{ expect, test \} from 'e2e'/);
    assert.match(exported.source, /screen\.getByRole\("button", "Enable"\)\.tap\(\)/);
    assert.match(exported.source, /screen\.getByTestId\("email"\)\.fill\(secret\("PETASOS_SECRET_EMAIL"\)\)/);
    assert.match(exported.source, /screen\.getByTestId\("login"\)\.tap\(\)/);
    assert.ok(!exported.source.includes('me@example.com'));
    assert.ok(!exported.source.includes('hunter2'));

    const bad = join(temporary, 'advance.flow.json');
    writeFileSync(bad, JSON.stringify({version: 1, steps: [{command: 'advance', args: ['32']}]}));
    await rejects(harness.flows.handle({name: 'export', args: ['advance.flow.json', '--format', 'e2e']}), /advance.*no e2e equivalent/);
    const raw = join(temporary, 'raw.flow.json');
    writeFileSync(raw, JSON.stringify({version: 1, steps: [{command: 'fill', args: ['--id', 'password', 'raw-secret']}]}));
    await rejects(harness.flows.handle({name: 'export', args: ['raw.flow.json', '--format', 'e2e']}), /refusing to put a raw fill value/, ['raw-secret']);
  }

  // Batch files are argv arrays, run in order through execute, and refuse recursion/lifecycle/unknown commands.
  {
    const harness = createHarness(temporary);
    writeFileSync(join(temporary, 'login.batch.json'), JSON.stringify([
      ['fill', '--id', 'email', 'batch@example.com'],
      ['fill', '--id', 'password', 'batch-secret'],
      ['press', '--id', 'login'],
      ['wait', 'Cart: 0'],
    ]));
    const result = await harness.flows.handle({name: 'batch', args: ['login.batch.json']});
    assert.equal(result.steps, 4);
    assert.equal(harness.state.signedIn, true);

    writeFileSync(join(temporary, 'recursive.batch.json'), JSON.stringify([['batch', 'login.batch.json']]));
    await rejects(harness.flows.handle({name: 'batch', args: ['recursive.batch.json']}), /recursive flow command/);
    writeFileSync(join(temporary, 'close.batch.json'), JSON.stringify([['close']]));
    await rejects(harness.flows.handle({name: 'batch', args: ['close.batch.json']}), /lifecycle command/);
    writeFileSync(join(temporary, 'reload.batch.json'), JSON.stringify([['reload']]));
    await rejects(harness.flows.handle({name: 'batch', args: ['reload.batch.json']}), /lifecycle command reload/);
    writeFileSync(join(temporary, 'arbitrary.batch.json'), JSON.stringify([['shell', 'echo', 'no']]));
    await rejects(harness.flows.handle({name: 'batch', args: ['arbitrary.batch.json']}), /unsupported session command/);

    const failing = createHarness(temporary);
    writeFileSync(join(temporary, 'failure.batch.json'), JSON.stringify([
      ['press', '--id', 'missing'],
      ['fill', '--id', 'email', 'not-run@example.com'],
    ]));
    await rejects(failing.flows.handle({name: 'batch', args: ['failure.batch.json']}), /batch step 1 \(press\) failed/);
    assert.equal(failing.state.values.email, undefined);

    writeFileSync(join(temporary, 'long.batch.json'), JSON.stringify(Array.from({length: 101}, () => ['snapshot'])));
    await rejects(harness.flows.handle({name: 'batch', args: ['long.batch.json']}), /at most 100 steps/);
  }

  // Batch execution redacts explicit fill values even when a host or execute implementation echoes them.
  {
    const echoFlows = createFlows({
      project: temporary,
      tree: {targets: new Map()},
      read: async () => ({nodes: []}),
      execute: async request => { throw new Error(`host echoed ${request.value}`); },
      parseSession,
      required,
    });
    writeFileSync(join(temporary, 'leak.batch.json'), JSON.stringify([['fill', '--id', 'password', 'leak-me']]));
    const error = await rejects(echoFlows.handle({name: 'batch', args: ['leak.batch.json']}), /\[redacted\]/, ['leak-me']);
    assert.doesNotMatch(error.message, /leak-me/);
    await rejects(echoFlows.handle({name: 'export', args: ['login.flow.json', '--format=e2e', 'extra']}), /usage: export/);
  }

  // Recorder state is per createFlows/session instance.
  {
    const first = createHarness(temporary);
    const second = createHarness(temporary);
    await first.flows.handle({name: 'record', args: ['start', 'isolated.flow.json']});
    await rejects(second.flows.handle({name: 'record', args: ['stop']}), /Recording is not active/);
    await first.flows.handle({name: 'record', args: ['stop']});
  }

  // A successful action through an ephemeral ref is not silently recorded when no stable selector exists.
  {
    const harness = createHarness(temporary);
    await harness.flows.handle({name: 'record', args: ['start', 'duplicate.flow.json']});
    const duplicate = flattenRefs(await harness.read()).find(node => node.label === 'Same');
    await rejects(harness.execute(parseSession('press', [duplicate.ref])), /role and label are not unique/);
    await harness.flows.handle({name: 'record', args: ['stop']});
  }

  console.log('ok  session-flows');
} finally {
  delete process.env.PETASOS_SECRET_EMAIL;
  delete process.env.PETASOS_SECRET_PASSWORD;
  rmSync(temporary, {recursive: true, force: true});
}

function flattenRefs(screen) {
  const nodes = [];
  function visit(node) {
    nodes.push(node);
    for (const child of node.children ?? []) visit(child);
  }
  for (const node of screen.nodes) visit(node);
  return nodes;
}
