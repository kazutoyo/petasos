import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {mcp} from '../src/session-mcp.mts';
import {act, parseSession} from '../src/session-actions.mts';
import {semanticTree} from '../src/semantic.mts';

function harness(send) {
  const input = new PassThrough();
  const output = new PassThrough();
  const inbox = [];
  const waiters = [];
  let text = '';
  output.on('data', chunk => {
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
  const done = mcp(send, {input, output});
  let nextId = 0;
  return {
    write(message) { input.write(JSON.stringify(message) + '\n'); },
    raw(line) { input.write(line + '\n'); },
    next() {
      if (inbox.length) return Promise.resolve(inbox.shift());
      return new Promise(resolve => waiters.push(resolve));
    },
    async request(method, params) {
      const id = ++nextId;
      this.write({jsonrpc: '2.0', id, method, params});
      const message = await this.next();
      assert.equal(message.id, id);
      return message;
    },
    async close() {
      input.end();
      await done;
    },
  };
}

const calls = [];
let fillMode = 'echo';
let semanticFill;
function createSemanticFill() {
  const input = {id: 'only-input-node', role: 'textbox', name: 'Only input', states: {}, children: []};
  const tree = semanticTree();
  const screen = tree.snapshot({root: {id: 'root', children: [input]}, viewport: {width: 390, height: 844}, keyboardVisible: false});
  const filled = [];
  return {
    filled,
    async send(args) {
      const request = parseSession('fill', args);
      await act(request, screen, tree, async () => screen, async (command, arg) => {
        if (command === 'fill') filled.push(arg.text);
        return {};
      });
      return screen;
    },
  };
}
async function send(name, args) {
  calls.push([name, args]);
  if (name === 'fill' && fillMode === 'semantic') return semanticFill.send(args);
  const fillText = name === 'fill' ? parseSession(name, args).value : undefined;
  if (name === 'fill' && fillMode === 'error') throw new Error(`Could not fill @e1 with ${fillText}\n${fillText}`);
  if (name === 'fill' && fillMode === 'diff') return {changes: [{type: 'added', line: `@e1 textbox ${JSON.stringify(fillText)} #"stable" focused`}]};
  if (name === 'fill') return {
    viewport: {width: 390, height: 844},
    keyboardVisible: false,
    nodes: [{ref: '@e1', role: 'textbox', label: fillText, testId: 'stable-test-id', states: {}, children: []}],
    value: fillText,
    unsupported: [`payload ${fillText}`],
    omissions: [`payload ${fillText}`],
    unanswered: [`payload ${fillText} at @e1`],
  };
  if (name === 'diff') return {changes: []};
  return {viewport: {width: 390, height: 844}, keyboardVisible: false, nodes: [], unsupported: [], omissions: [], unanswered: []};
}

const client = harness(send);
const initialize = await client.request('initialize', {
  protocolVersion: '2025-03-26',
  capabilities: {},
  clientInfo: {name: 'session-mcp-test', version: '0'},
});
assert.equal(initialize.result.protocolVersion, '2025-03-26');
assert.equal(initialize.result.serverInfo.name, 'petasos-session');
assert.ok(initialize.result.capabilities.tools);
client.write({jsonrpc: '2.0', method: 'notifications/initialized', params: {}});
assert.deepEqual((await client.request('ping')).result, {});

const listed = await client.request('tools/list', {});
assert.deepEqual(listed.result.tools.map(tool => tool.name), ['snapshot', 'diff', 'press', 'fill', 'wait', 'scroll', 'find', 'advance']);
for (const tool of listed.result.tools) assert.equal(tool.inputSchema.type, 'object');
const waitTool = listed.result.tools.find(tool => tool.name === 'wait');
assert.equal(waitTool.inputSchema.properties.idle.const, true);
assert.equal(waitTool.inputSchema.oneOf.length, 2);

async function callTool(name, args) {
  const response = await client.request('tools/call', {name, arguments: args});
  assert.equal(response.error, undefined);
  return response.result;
}

let result = await callTool('snapshot', {interactive: true});
assert.deepEqual(calls.at(-1), ['snapshot', ['-i']]);
assert.deepEqual(result.structuredContent.nodes, []);
assert.equal(result.isError, undefined);

await callTool('diff', {interactive: true});
assert.deepEqual(calls.at(-1), ['diff', ['snapshot', '-i']]);

await callTool('press', {selector: {role: 'button', label: 'Log in'}, diff: true});
assert.deepEqual(calls.at(-1), ['press', ['--role', 'button', '--name', 'Log in', '--diff']]);

await callTool('press', {selector: {label: '@e1'}});
assert.deepEqual(calls.at(-1), ['press', ['--label', '@e1']]);
assert.deepEqual(parseSession('press', calls.at(-1)[1]).target, {label: '@e1'});
await callTool('press', {selector: {label: '--foo'}});
assert.deepEqual(calls.at(-1), ['press', ['--label', '--foo']]);
assert.deepEqual(parseSession('press', calls.at(-1)[1]).target, {label: '--foo'});

fillMode = 'semantic';
semanticFill = createSemanticFill();
result = await callTool('fill', {selector: {role: 'textbox'}, value: '--name'});
fillMode = 'echo';
assert.deepEqual(calls.at(-1), ['fill', ['--role', 'textbox', '--value', '--name']]);
assert.deepEqual(parseSession('fill', calls.at(-1)[1]).target, {role: 'textbox'});
assert.equal(parseSession('fill', calls.at(-1)[1]).value, '--name');
assert.deepEqual(semanticFill.filled, ['--name']);
assert.equal(result.isError, undefined);

result = await callTool('fill', {selector: {testId: 'password'}, value: 's3cr3t'});
assert.deepEqual(calls.at(-1), ['fill', ['--id', 'password', '--value', 's3cr3t']]);
assert.ok(!JSON.stringify(result).includes('s3cr3t'));
assert.ok(JSON.stringify(result).includes('[redacted]'));

fillMode = 'error';
result = await callTool('fill', {selector: {testId: 'password'}, value: 's3cr3t'});
assert.equal(result.isError, true);
assert.ok(!JSON.stringify(result).includes('s3cr3t'));
assert.match(result.content[0].text, /\[redacted\]/);
assert.ok(result.content[0].text.includes('@e1'));
fillMode = 'echo';

for (const secret of ['e', '1', 'id', 'nodes', 'ref', 'label']) {
  result = await callTool('fill', {selector: {testId: 'password'}, value: secret});
  const content = result.structuredContent;
  assert.deepEqual(Object.keys(content.nodes[0]).sort(), ['children', 'label', 'ref', 'role', 'states', 'testId']);
  assert.equal(content.nodes[0].ref, '@e1');
  assert.equal(content.nodes[0].role, 'textbox');
  assert.equal(content.nodes[0].testId, 'stable-test-id');
  assert.equal(content.nodes[0].label, '[redacted]');
  assert.equal(content.value, '[redacted]');
  assert.equal(content.unsupported[0], 'payload [redacted]');
  assert.equal(content.omissions[0], 'payload [redacted]');
  assert.equal(content.unanswered[0], 'payload [redacted] at @e1');
}

result = await callTool('fill', {selector: {testId: 'password'}, value: 'alice@e1.com'});
assert.equal(result.structuredContent.unanswered[0], 'payload [redacted] at @e1');
assert.equal(result.structuredContent.nodes[0].ref, '@e1');
assert.ok(!JSON.stringify(result).includes('alice@e1.com'));

fillMode = 'error';
result = await callTool('fill', {selector: {testId: 'password'}, value: 'p@e2ssword'});
assert.equal(result.isError, true);
assert.equal(result.content[0].text, 'Could not fill @e1 with [redacted]\n[redacted]');
assert.ok(!JSON.stringify(result).includes('p@e2ssword'));
fillMode = 'echo';

fillMode = 'diff';
result = await callTool('fill', {selector: {testId: 'password'}, value: 'e', diff: true});
assert.deepEqual(result.structuredContent.changes, [
  {type: 'added', line: '@e1 textbox "[redacted]" #"stable" focused'},
]);
fillMode = 'echo';

await callTool('wait', {selector: {role: 'button', label: 'Log in'}, condition: 'enabled', timeout: 250, interactive: true, diff: true});
assert.deepEqual(calls.at(-1), ['wait', ['--role', 'button', '--name', 'Log in', '--enabled', '--timeout', '250', '-i', '--diff']]);
await callTool('wait', {idle: true, timeout: 32});
assert.deepEqual(calls.at(-1), ['wait', ['--idle', '--timeout', '32']]);

await callTool('scroll', {direction: 'down', diff: true});
assert.deepEqual(calls.at(-1), ['scroll', ['down', '--diff']]);
await callTool('scroll', {container: {testId: 'list'}, until: {label: 'Item 300'}});
assert.deepEqual(calls.at(-1), ['scroll', ['--id', 'list', 'until', '--label', 'Item 300']]);

await callTool('find', {selector: {ref: '@e2'}, interactive: true});
assert.deepEqual(calls.at(-1), ['find', ['@e2', '-i']]);
await callTool('advance', {ms: 32, interactive: true, diff: true});
assert.deepEqual(calls.at(-1), ['advance', ['32', '-i', '--diff']]);

const beforeInvalid = calls.length;
for (const [name, args] of [
  ['press', {selector: {label: ''}}],
  ['snapshot', null],
  ['press', {selector: {label: 'Ok', testId: 'both'}}],
  ['press', {selector: {role: 'button', testId: 'both'}}],
  ['fill', {selector: {label: 'Password'}, value: 42}],
  ['wait', {idle: true, selector: {label: 'Done'}}],
  ['scroll', {direction: 'down', until: {label: 'Done'}}],
  ['advance', {ms: 60001}],
]) {
  const response = await client.request('tools/call', {name, arguments: args});
  assert.equal(response.error?.code, -32602, `${name} ${JSON.stringify(args)}`);
}
assert.equal(calls.length, beforeInvalid);
assert.equal((await client.request('tools/call', {name: 'exec', arguments: {}})).error?.code, -32602);
assert.equal((await client.request('session/exec', {})).error?.code, -32601);
client.raw('not json');
const parseError = await client.next();
assert.equal(parseError.id, null);
assert.equal(parseError.error.code, -32700);
for (const [name, args] of calls) {
  assert.equal(args.includes('--json'), false);
  assert.equal(parseSession(name, args).name, name);
}
await client.close();

let releaseFirst;
let firstStarted;
const firstIsRunning = new Promise(resolve => { firstStarted = resolve; });
const gate = new Promise(resolve => { releaseFirst = resolve; });
const started = [];
const ordered = harness(async (name, args) => {
  started.push([name, args]);
  if (started.length === 1) {
    firstStarted();
    await gate;
  }
  return {nodes: []};
});
ordered.write({jsonrpc: '2.0', id: 10, method: 'tools/call', params: {name: 'press', arguments: {selector: {label: 'First'}}}});
ordered.write({jsonrpc: '2.0', id: 11, method: 'tools/call', params: {name: 'press', arguments: {selector: {label: 'Second'}}}});
await firstIsRunning;
await new Promise(resolve => setImmediate(resolve));
assert.equal(started.length, 1);
const firstResponse = ordered.next();
const secondResponse = ordered.next();
releaseFirst();
assert.equal((await firstResponse).id, 10);
assert.equal((await secondResponse).id, 11);
assert.deepEqual(started.map(([, args]) => args), [['--label', 'First'], ['--label', 'Second']]);
await ordered.close();

console.log('ok  session-mcp');
