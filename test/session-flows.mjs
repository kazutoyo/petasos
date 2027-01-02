// Unit tests for session-flow automation using the real parser, semantic tree and action implementation
// over a small in-memory React Native-like host.
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {act, parseSession} from '../src/session-actions.mts';
import {semanticTree} from '../src/semantic.mts';
import {createFlows, replaySecrets} from '../src/session-flows.mts';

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
      this.root.children = state.signedIn ? signedIn : [...signedOut, ...(state.extraNodes ?? [])];
    },
  };
}

function createHarness(project, resultFor) {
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
    return resultFor ? resultFor(request, screen) : screen;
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
    const harness = createHarness(temporary, request => ({echo: request.value}));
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
    assert.equal(result.results[1].result.echo, '[redacted]');
    assert.ok(!JSON.stringify(result.results).includes('hunter2'));
  }

  // fill-form executes the complete validated selector object, including combined constraints and literal labels.
  {
    const harness = createHarness(temporary);
    const sharedInput = {id: 'shared-input-node', role: 'textbox', name: 'Shared input', testId: 'shared', states: {}, children: []};
    const sharedButton = {id: 'shared-button-node', role: 'button', name: 'Shared button', testId: 'shared', states: {}, children: []};
    const refLikeLabel = {id: 'ref-like-label-node', role: 'textbox', name: '@e1', states: {}, children: []};
    const flagLikeLabel = {id: 'flag-like-label-node', role: 'textbox', name: '--foo', states: {}, children: []};
    harness.state.extraNodes = [sharedInput, sharedButton, refLikeLabel, flagLikeLabel];
    Object.assign(harness.host.nodes, {sharedInput, refLikeLabel, flagLikeLabel});
    writeFileSync(join(temporary, 'constrained.form.json'), JSON.stringify({
      fields: [
        {target: {testId: 'shared', role: 'textbox'}, value: '--name'},
        {target: {label: '@e1'}, value: 'ref-like-value'},
        {target: {label: '--foo'}, value: 'flag-like-value'},
      ],
    }));
    const result = await harness.flows.handle({name: 'fill-form', args: ['constrained.form.json']});
    assert.equal(result.filled, 3);
    assert.deepEqual(result.fields.map(field => field.selector), [
      {testId: 'shared', role: 'textbox'},
      {label: '@e1'},
      {label: '--foo'},
    ]);
    assert.deepEqual(
      harness.state.calls.filter(call => call.command === 'fill').map(call => [call.arg.id, call.arg.text]),
      [
        ['shared-input-node', '--name'],
        ['ref-like-label-node', 'ref-like-value'],
        ['flag-like-label-node', 'flag-like-value'],
      ],
    );
  }

  // Explicit fill values and post-fill observations use unambiguous boundaries and stay inside redaction.
  {
    const input = {id: 'only-input-node', role: 'textbox', name: 'Only input', states: {}, children: []};
    const tree = semanticTree();
    const screen = tree.snapshot({root: {id: 'root', children: [input]}, viewport: {width: 390, height: 844}, keyboardVisible: false});
    const filled = [];
    const call = async (command, arg) => {
      if (command === 'fill') filled.push(arg.text);
      return {};
    };
    const read = async () => screen;
    await act(parseSession('fill', ['--role', 'textbox', '--value', '--name']), screen, tree, read, call);
    assert.deepEqual(filled, ['--name']);

    const secret = 'post-fill-secret';
    const rejectedRead = async () => { throw new Error(`observation echoed ${secret}`); };
    const error = await rejects(
      act(parseSession('fill', ['--role', 'textbox', '--value', secret]), screen, tree, rejectedRead, call),
      /\[redacted\]/,
      [secret],
    );
    assert.equal(error.message.includes(secret), false);
    assert.deepEqual(filled, ['--name', secret]);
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
    assert.deepEqual(saved.steps[0].selectors.target, {role: 'button', label: 'Enable', labelSource: 'name'});
    assert.deepEqual(saved.steps[1].args, ['--id', 'email', '--value', '${PETASOS_SECRET_EMAIL}']);
    assert.deepEqual(saved.steps[2].args, ['--id', 'password', '--value', '${PETASOS_SECRET_PASSWORD}']);
    assert.deepEqual(saved.steps[3].args, ['--id', 'login']);
  }

  // Replay resolves placeholders from the environment and runs through the same serialized execute path.
  {
    process.env.PETASOS_SECRET_EMAIL = 'replay@example.com';
    process.env.PETASOS_SECRET_PASSWORD = 'replay-secret';
    const harness = createHarness(temporary);
    const result = await harness.flows.handle({name: 'replay', args: ['login.flow.json'], secrets: replaySecrets(recording)});
    assert.equal(result.replayed, 4);
    assert.equal(harness.state.signedIn, true);
    assert.deepEqual(harness.state.values, {email: 'replay@example.com', password: 'replay-secret'});
  }

  // Legacy recordings have no explicit value delimiter.
  {
    writeFileSync(join(temporary, 'legacy.flow.json'), JSON.stringify({version: 1, steps: [
      {command: 'fill', args: ['--id', 'email', '${PETASOS_SECRET_EMAIL}']},
    ]}));
    const harness = createHarness(temporary);
    await harness.flows.handle({name: 'replay', args: ['legacy.flow.json'], secrets: {PETASOS_SECRET_EMAIL: '--value'}});
    assert.equal(harness.state.values.email, '--value');
  }

  // Replay keeps flag-like secret values inside the explicit --value boundary after substitution.
  {
    writeFileSync(join(temporary, 'flag-secret.flow.json'), JSON.stringify({version: 1, steps: [
      {command: 'fill', args: ['--id', 'email', '--value', '${PETASOS_SECRET_EMAIL}']},
    ]}));
    const harness = createHarness(temporary);
    await harness.flows.handle({
      name: 'replay',
      args: ['flag-secret.flow.json'],
      secrets: {PETASOS_SECRET_EMAIL: '--name'},
    });
    assert.equal(harness.state.values.email, '--name');
  }

  // Replay never falls back to the server process environment, even when it happens to contain the names.
  {
    const harness = createHarness(temporary);
    await rejects(harness.flows.handle({name: 'replay', args: ['login.flow.json']}), /PETASOS_SECRET_EMAIL/, ['replay@example.com', 'replay-secret']);
  }

  // replaySecrets reads only the placeholders referenced by the validated flow, and missing client variables
  // identify only the variable, never another secret value.
  {
    process.env.PETASOS_SECRET_UNREFERENCED = 'unreferenced-value';
    const secrets = replaySecrets(recording);
    assert.deepEqual(Object.keys(secrets).sort(), ['PETASOS_SECRET_EMAIL', 'PETASOS_SECRET_PASSWORD']);
    assert.equal(secrets.PETASOS_SECRET_EMAIL, 'replay@example.com');
    assert.equal(secrets.PETASOS_SECRET_PASSWORD, 'replay-secret');
    assert.ok(!Object.hasOwn(secrets, 'PETASOS_SECRET_UNREFERENCED'));
    delete process.env.PETASOS_SECRET_UNREFERENCED;

    delete process.env.PETASOS_SECRET_PASSWORD;
    let missing;
    try { replaySecrets(recording); } catch (error) { missing = error; }
    assert.ok(missing, 'expected replaySecrets to reject a missing variable');
    assert.match(missing.message, /PETASOS_SECRET_PASSWORD/);
    assert.ok(!missing.message.includes('replay@example.com'));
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
    await replayed.flows.handle({name: 'replay', args: ['controls.flow.json'], secrets: replaySecrets(join(temporary, 'controls.flow.json'))});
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

  // Recording preserves whether a semantic label came from a name, text or placeholder, so export uses locators e2e actually installs.
  {
    const harness = createHarness(temporary);
    const placeholderInput = {id: 'placeholder-input-node', role: 'textbox', placeholder: 'Work email', states: {}, children: []};
    const textLink = {id: 'text-link-node', role: 'link', text: 'Read more', states: {}, children: []};
    const namedLink = {id: 'named-link-node', role: 'link', name: 'Details', text: 'Read more', states: {}, children: []};
    harness.host.nodes.placeholderInput = placeholderInput;
    harness.host.nodes.textLink = textLink;
    harness.host.nodes.namedLink = namedLink;
    harness.state.extraNodes = [placeholderInput, textLink, namedLink];
    await harness.flows.handle({name: 'record', args: ['start', 'provenance.flow.json']});
    await harness.execute(parseSession('fill', ['--role', 'textbox', '--name', 'Work email', 'typed@example.com']));
    await harness.execute(parseSession('press', ['--role', 'link', '--name', 'Read more']));
    await harness.execute(parseSession('press', ['--role', 'link', '--name', 'Details']));
    await harness.flows.handle({name: 'record', args: ['stop']});
    const saved = JSON.parse(readFileSync(join(temporary, 'provenance.flow.json'), 'utf8'));
    assert.deepEqual(saved.steps[0].selectors.target, {role: 'textbox', label: 'Work email', labelSource: 'placeholder'});
    assert.deepEqual(saved.steps[1].selectors.target, {role: 'link', label: 'Read more', labelSource: 'text'});
    assert.deepEqual(saved.steps[2].selectors.target, {role: 'link', label: 'Details', labelSource: 'name'});

    const exported = await harness.flows.handle({name: 'export', args: ['provenance.flow.json', '--format', 'e2e']});
    assert.match(exported.source, /screen\.getByPlaceholder\("Work email"\)\.fill\(secret\("PETASOS_SECRET_WORK_EMAIL"\)\)/);
    assert.match(exported.source, /screen\.getByText\("Read more"\)\.tap\(\)/);
    assert.match(exported.source, /screen\.getByRole\("link", "Details"\)\.tap\(\)/);
    assert.doesNotMatch(exported.source, /getByRole\("textbox", "Work email"\)/);
    assert.doesNotMatch(exported.source, /getByRole\("link", "Read more"\)/);

    const legacy = join(temporary, 'legacy-provenance.flow.json');
    writeFileSync(legacy, JSON.stringify({version: 1, steps: [
      {command: 'press', args: ['--role', 'link', '--name', 'Read more']},
    ]}));
    await rejects(harness.flows.handle({name: 'export', args: ['legacy-provenance.flow.json', '--format', 'e2e']}), /without recorded label provenance/);

    const unsupported = join(temporary, 'unsupported-selector.flow.json');
    writeFileSync(unsupported, JSON.stringify({version: 1, steps: [
      {command: 'press', args: ['--role', 'scrollview', '--name', 'Feed'], selectors: {
        target: {role: 'scrollview', label: 'Feed', labelSource: 'name'},
      }},
    ]}));
    await rejects(harness.flows.handle({name: 'export', args: ['unsupported-selector.flow.json', '--format', 'e2e']}), /scrollview.*e2e cannot query/);
  }

  {
    const harness = createHarness(temporary);
    await harness.flows.handle({name: 'record', args: ['start', 'hidden-provenance.flow.json']});
    await harness.execute(parseSession('wait', ['--role', 'textbox', '--name', 'Work email', '--hidden']));
    await harness.flows.handle({name: 'record', args: ['stop']});
    const saved = JSON.parse(readFileSync(join(temporary, 'hidden-provenance.flow.json'), 'utf8'));
    assert.deepEqual(saved.steps, [
      {command: 'wait', args: ['--role', 'textbox', '--name', 'Work email', '--hidden']},
    ]);

    const replayed = createHarness(temporary);
    await replayed.flows.handle({name: 'replay', args: ['hidden-provenance.flow.json'], secrets: {}});
    await rejects(harness.flows.handle({name: 'export', args: ['hidden-provenance.flow.json', '--format', 'e2e']}), /without recorded label provenance/);
  }

  // Flow serialization preserves labels that look like refs or options instead of reinterpreting them.
  {
    const harness = createHarness(temporary);
    await harness.flows.handle({name: 'record', args: ['start', 'literal-labels.flow.json']});
    await harness.execute(parseSession('wait', ['--label', '@e1', '--hidden']));
    await harness.execute(parseSession('wait', ['--label', '--foo', '--hidden']));
    await harness.flows.handle({name: 'record', args: ['stop']});
    const saved = JSON.parse(readFileSync(join(temporary, 'literal-labels.flow.json'), 'utf8'));
    assert.deepEqual(saved.steps.map(step => step.args), [
      ['--label', '@e1', '--hidden'],
      ['--label', '--foo', '--hidden'],
    ]);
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
    writeFileSync(join(temporary, 'leak.flow.json'), JSON.stringify({version: 1, steps: [
      {command: 'fill', args: ['--id', 'password', '${PETASOS_SECRET_PASSWORD}']},
    ]}));
    await rejects(echoFlows.handle({
      name: 'replay',
      args: ['leak.flow.json'],
      secrets: {PETASOS_SECRET_PASSWORD: 'replay-leak-me'},
    }), /\[redacted\]/, ['replay-leak-me']);
    await rejects(echoFlows.handle({name: 'export', args: ['login.flow.json', '--format=e2e', 'extra']}), /usage: export/);
  }

  // Explicit {command,args} entries preserve args verbatim, while argv arrays retain their leading-petasos compatibility.
  {
    const seen = [];
    const captureFlows = createFlows({
      project: temporary,
      tree: {targets: new Map()},
      read: async () => ({nodes: []}),
      execute: async request => { seen.push(request); return {}; },
      parseSession,
      required,
    });
    writeFileSync(join(temporary, 'explicit.batch.json'), JSON.stringify({version: 1, steps: [
      {command: 'wait', args: ['petasos', '--visible']},
      {command: 'wait', args: ['wait', '--visible']},
      ['petasos', 'wait', 'array-target', '--visible'],
    ]}));
    const result = await captureFlows.handle({name: 'batch', args: ['explicit.batch.json']});
    assert.equal(result.steps, 3);
    assert.deepEqual(seen.map(request => request.target), [
      {label: 'petasos'},
      {label: 'wait'},
      {label: 'array-target'},
    ]);
  }

  // Relative nested screenshot paths resolve from the invoking client's cwd in both batch and replay.
  {
    const seen = [];
    const captureFlows = createFlows({
      project: temporary,
      tree: {targets: new Map()},
      read: async () => ({nodes: []}),
      execute: async request => { seen.push(request); return {}; },
      parseSession,
      required,
    });
    writeFileSync(join(temporary, 'screenshot.flow.json'), JSON.stringify({version: 1, steps: [
      {command: 'screenshot', args: ['nested.png']},
    ]}));
    const invoking = join(temporary, 'invoking-client-cwd');
    await captureFlows.handle({name: 'batch', args: ['screenshot.flow.json'], cwd: invoking});
    await captureFlows.handle({name: 'replay', args: ['screenshot.flow.json'], cwd: invoking, secrets: {}});
    assert.deepEqual(seen.map(request => request.value), [join(invoking, 'nested.png'), join(invoking, 'nested.png')]);
  }

  // Fill values are redacted from successful nested results as well as failures, without renaming fixed result keys.
  {
    const echoFlows = createFlows({
      project: temporary,
      tree: {targets: new Map()},
      read: async () => ({nodes: []}),
      execute: async request => ({echo: request.value, nested: [request.value]}),
      parseSession,
      required,
    });
    writeFileSync(join(temporary, 'result-leak.batch.json'), JSON.stringify([['fill', '--id', 'password', 'batch-result-secret']]));
    const batch = await echoFlows.handle({name: 'batch', args: ['result-leak.batch.json']});
    assert.equal(batch.results[0].result.echo, '[redacted]');
    assert.equal(batch.results[0].result.nested[0], '[redacted]');
    assert.ok(!JSON.stringify(batch).includes('batch-result-secret'));

    writeFileSync(join(temporary, 'result-leak.flow.json'), JSON.stringify({version: 1, steps: [
      {command: 'fill', args: ['--id', 'password', '${PETASOS_SECRET_PASSWORD}']},
    ]}));
    const replay = await echoFlows.handle({
      name: 'replay',
      args: ['result-leak.flow.json'],
      secrets: {PETASOS_SECRET_PASSWORD: 'replay-result-secret', PETASOS_SECRET_UNREFERENCED: 'not-used'},
    });
    assert.equal(replay.results[0].result.echo, '[redacted]');
    assert.ok(!JSON.stringify(replay).includes('replay-result-secret'));
    assert.ok(!JSON.stringify(replay).includes('not-used'));
  }

  {
    const echoFlows = createFlows({
      project: temporary,
      tree: {targets: new Map()},
      read: async () => ({nodes: []}),
      execute: async request => ({
        ref: '@e1',
        role: 'textbox',
        testId: 'stable-e1',
        labelSource: 'name',
        type: 'added',
        path: '/tmp/e2e/one',
        label: request.value,
        value: request.value,
        text: request.value,
        placeholder: request.value,
        echo: request.value,
        nested: [{ref: '@e1', role: 'textbox', testId: 'stable-e1', labelSource: 'name', echo: request.value}],
        changes: [{type: 'added', line: `@e1 textbox ${JSON.stringify(request.value)} #"stable-e1" focused`}],
        unanswered: [`payload ${request.value} at @e1`],
        diagnostics: {message: `fill ${request.value} at @e1`, error: `bad ${request.value}`},
      }),
      parseSession,
      required,
    });
    writeFileSync(join(temporary, 'schema-redaction.batch.json'), JSON.stringify([['fill', '--id', 'password', 'e']]));
    const batch = await echoFlows.handle({name: 'batch', args: ['schema-redaction.batch.json']});
    const result = batch.results[0].result;
    assert.equal(result.ref, '@e1');
    assert.equal(result.role, 'textbox');
    assert.equal(result.testId, 'stable-e1');
    assert.equal(result.labelSource, 'name');
    assert.equal(result.type, 'added');
    assert.equal(result.path, '/tmp/e2e/one');
    assert.equal(result.label, '[redacted]');
    assert.equal(result.value, '[redacted]');
    assert.equal(result.text, '[redacted]');
    assert.equal(result.placeholder, '[redacted]');
    assert.equal(result.echo, '[redacted]');
    assert.deepEqual(result.nested, [{ref: '@e1', role: 'textbox', testId: 'stable-e1', labelSource: 'name', echo: '[redacted]'}]);
    assert.deepEqual(result.changes, [{type: 'added', line: '@e1 textbox "[redacted]" #"stable-e1" focused'}]);
    assert.deepEqual(result.unanswered, ['payload [redacted] at @e1']);
    assert.deepEqual(result.diagnostics, {message: 'fill [redacted] at @e1', error: 'bad [redacted]'});
  }

  // A failed initial recording write does not activate the recorder, so a corrected path can be retried.
  {
    const harness = createHarness(temporary);
    writeFileSync(join(temporary, 'blocked-parent'), 'not a directory');
    await rejects(harness.flows.handle({name: 'record', args: ['start', 'blocked-parent/recording.flow.json']}), /.+/);
    const retry = await harness.flows.handle({name: 'record', args: ['start', 'retry.flow.json']});
    assert.equal(retry.recording, true);
    await harness.flows.handle({name: 'record', args: ['stop']});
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
