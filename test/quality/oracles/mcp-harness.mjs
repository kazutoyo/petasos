import {spawn} from 'node:child_process';
import {PassThrough} from 'node:stream';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {mcp} from '../../../src/session-mcp.mjs';
import {fixtureSend} from './fixture-send.mjs';

function lineMessages(readable, onClose) {
  const inbox = [];
  const waiters = [];
  let text = '';
  readable.setEncoding('utf8');
  readable.on('data', chunk => {
    text += chunk;
    for (;;) {
      const newline = text.indexOf('\n');
      if (newline < 0) break;
      const line = text.slice(0, newline);
      text = text.slice(newline + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); }
      catch (error) { message = {protocolError: `invalid JSON from MCP server: ${line}`}; }
      if (waiters.length) waiters.shift()(message);
      else inbox.push(message);
    }
  });
  readable.on('end', () => onClose?.());
  return {
    next() {
      if (inbox.length) return Promise.resolve(inbox.shift());
      return new Promise(resolve => waiters.push(resolve));
    },
  };
}

function attachClient(write, messages) {
  let nextId = 0;
  return {
    write,
    async request(method, params) {
      const id = ++nextId;
      write({jsonrpc: '2.0', id, method, params});
      return messages.next();
    },
  };
}

export async function withMemoryMcp(run) {
  const input = new PassThrough();
  const output = new PassThrough();
  const done = mcp(fixtureSend, {input, output});
  const messages = lineMessages(output);
  const client = attachClient(message => input.write(JSON.stringify(message) + '\n'), messages);
  try { return await run(client); }
  finally {
    input.end();
    await done;
  }
}

const moduleUrl = pathToFileURL(resolve(import.meta.dirname, '../../../src/session-mcp.mjs')).href;
const fixtureUrl = pathToFileURL(resolve(import.meta.dirname, './fixture-send.mjs')).href;
const stdioProgram = `
import {mcp} from ${JSON.stringify(moduleUrl)};
import {fixtureSend} from ${JSON.stringify(fixtureUrl)};
await mcp(fixtureSend);
`;

export async function withStdioMcp(run) {
  const child = spawn(process.execPath, ['--input-type=module', '--eval', stdioProgram], {stdio: ['pipe', 'pipe', 'pipe']});
  const stderr = [];
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => stderr.push(chunk));
  const exit = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({code, signal}));
  });
  const messages = lineMessages(child.stdout);
  const client = attachClient(message => child.stdin.write(JSON.stringify(message) + '\n'), messages);
  try { return await run(client); }
  finally {
    child.stdin.end();
    const ended = await exit;
    if (ended.code !== 0 || ended.signal !== null) {
      throw new Error(`stdio MCP child exited with code ${ended.code} signal ${ended.signal}: ${stderr.join('')}`);
    }
  }
}

export async function callFill(client, action, index) {
  if (index === 0) {
    const initialize = await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: {name: 'petasos-oracle', version: '0'},
    });
    if (initialize.error) throw new Error('MCP initialize failed: ' + initialize.error.message);
    client.write({jsonrpc: '2.0', method: 'notifications/initialized', params: {}});
  }
  const response = await client.request('tools/call', {
    name: 'fill',
    arguments: {
      selector: {testId: action.target},
      value: action.secret,
      ...(action.diff ? {diff: true} : {}),
    },
  });
  if (response.error) return {protocolError: response.error};
  return response.result;
}
