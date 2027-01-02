import {resolve} from 'node:path';
import {packageRoot} from './package-paths.mts';
import {readFileSync} from 'node:fs';
import {redactedErrorMessage, redactSessionJson} from './session-redaction.mts';

const version = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8')).version;
const LATEST_PROTOCOL_VERSION = '2025-11-25';
const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07']);
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const MAX_LINE = 1024 * 1024;

type JsonObject = Record<string, unknown>;
type Send = (name: string, args: string[]) => Promise<JsonObject>;
type Selector = {ref?: string, label?: string, testId?: string, role?: string};
type Plan = {command: string, args: string[], secrets: string[]};

class ValidationError extends Error {}

function invalid(path: string, expected: string): never {
  throw new ValidationError(`Invalid ${path}: expected ${expected}`);
}

function object(value: unknown): value is JsonObject {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(input: JsonObject, allowed: string[], path: string) {
  const extra = Object.keys(input).find(key => !allowed.includes(key));
  if (extra) invalid(path, 'only ' + allowed.join(', '));
}

function optionalBoolean(input: JsonObject, key: string, path: string) {
  if (input[key] !== undefined && typeof input[key] !== 'boolean') invalid(`${path}.${key}`, 'a boolean');
}

function stringValue(value: unknown, path: string): string {
  if (typeof value !== 'string') invalid(path, 'a string');
  return value;
}

function selector(value: unknown, path: string = 'selector'): Selector {
  if (!object(value)) invalid(path, 'a selector object');
  exactKeys(value, ['ref', 'label', 'testId', 'role'], path);
  const keys = Object.keys(value);
  if (value.ref !== undefined) {
    if (keys.length !== 1) invalid(path, 'ref without other selector keys');
    if (!/^@e\d+$/.test(stringValue(value.ref, `${path}.ref`))) invalid(`${path}.ref`, 'an @eN reference');
  } else if (value.testId !== undefined) {
    if (keys.length !== 1) invalid(path, 'testId without other selector keys');
    if (!stringValue(value.testId, `${path}.testId`)) invalid(`${path}.testId`, 'a non-empty string');
  } else if (value.role !== undefined) {
    if (keys.some(key => key === 'ref' || key === 'testId')) invalid(path, 'role only with an optional label');
    if (!stringValue(value.role, `${path}.role`)) invalid(`${path}.role`, 'a non-empty string');
    if (value.label !== undefined && !stringValue(value.label, `${path}.label`)) invalid(`${path}.label`, 'a non-empty string');
  } else if (value.label !== undefined) {
    if (keys.length !== 1) invalid(path, 'label without other selector keys');
    if (!stringValue(value.label, `${path}.label`)) invalid(`${path}.label`, 'a non-empty string');
  } else invalid(path, 'ref, label, testId, or role');
  return (value as Selector);
}

function selectorArgs(value: Selector, path: string = 'selector') {
  if (value.ref !== undefined) return [ (value.ref as string)];
  if (value.testId !== undefined) return ['--id',  (value.testId as string)];
  if (value.role !== undefined) {
    return value.label === undefined
      ? ['--role',  (value.role as string)]
      : ['--role',  (value.role as string), '--name',  (value.label as string)];
  }
  return ['--label',  (value.label as string)];
}

function outputFlags(input: JsonObject, allowed: string[], options: {diff?: boolean} = {}) {
  exactKeys(input, allowed, 'arguments');
  optionalBoolean(input, 'interactive', 'arguments');
  if (options.diff) optionalBoolean(input, 'diff', 'arguments');
  const args: string[] = [];
  if (input.interactive === true) args.push('-i');
  if (options.diff && input.diff === true) args.push('--diff');
  return args;
}

function toolInput(input: unknown): JsonObject {
  const value = input === undefined ? {} : input;
  if (!object(value)) invalid('arguments', 'an object');
  return value;
}

function snapshotPlan(input: unknown): Plan {
  const value = toolInput(input);
  return {command: 'snapshot', args: outputFlags(value, ['interactive']), secrets: []};
}

function diffPlan(input: unknown): Plan {
  const value = toolInput(input);
  return {command: 'diff', args: ['snapshot', ...outputFlags(value, ['interactive'])], secrets: []};
}

function targetedPlan(input: unknown, command: 'press' | 'find'): Plan {
  const value = toolInput(input);
  const flags = outputFlags(value, ['selector', 'interactive', ...(command === 'press' ? ['diff'] : [])], {diff: command === 'press'});
  if (value.selector === undefined) invalid('arguments.selector', 'a selector');
  const selected = selector(value.selector);
  return {command, args: [...selectorArgs(selected), ...flags], secrets: []};
}

function fillPlan(input: unknown): Plan {
  const value = toolInput(input);
  const flags = outputFlags(value, ['selector', 'value', 'interactive', 'diff'], {diff: true});
  if (value.selector === undefined) invalid('arguments.selector', 'a selector');
  const text = value.value;
  if (typeof text !== 'string') invalid('arguments.value', 'a string');
  const selected = selector(value.selector);
  return {command: 'fill', args: [...selectorArgs(selected), '--value', text, ...flags], secrets: text ? [text] : []};
}

function timeoutValue(value: unknown, path: string): number {
  if (!Number.isInteger(value) ||  (value as number) < 0 ||  (value as number) > 60000) invalid(path, 'an integer from 0 to 60000');
  return (value as number);
}

function waitPlan(input: unknown): Plan {
  const value = toolInput(input);
  const flags = outputFlags(value, ['selector', 'condition', 'timeout', 'idle', 'interactive', 'diff'], {diff: true});
  if (value.timeout !== undefined) timeoutValue(value.timeout, 'arguments.timeout');
  if (value.idle !== undefined && typeof value.idle !== 'boolean') invalid('arguments.idle', 'a boolean');
  const timeout = value.timeout === undefined ? [] : ['--timeout', String(value.timeout)];
  if (value.idle === true) {
    if (value.selector !== undefined || value.condition !== undefined) invalid('arguments', 'either idle or a selector, not both');
    return {command: 'wait', args: ['--idle', ...timeout, ...flags], secrets: []};
  }
  if (value.idle === false) invalid('arguments.idle', 'true when present');
  if (value.selector === undefined) invalid('arguments.selector', 'a selector, or set idle to true');
  if (value.condition !== undefined && !['visible', 'hidden', 'enabled'].includes( (value.condition as string))) invalid('arguments.condition', 'visible, hidden, or enabled');
  const condition = value.condition === 'hidden' ? ['--hidden'] : value.condition === 'enabled' ? ['--enabled'] : [];
  const selected = selector(value.selector);
  return {command: 'wait', args: [...selectorArgs(selected), ...condition, ...timeout, ...flags], secrets: []};
}

function scrollPlan(input: unknown): Plan {
  const value = toolInput(input);
  const flags = outputFlags(value, ['direction', 'until', 'container', 'interactive', 'diff'], {diff: true});
  const hasDirection = value.direction !== undefined;
  const hasUntil = value.until !== undefined;
  if (hasDirection === hasUntil) invalid('arguments', 'exactly one of direction or until');
  if (hasDirection && !['up', 'down', 'left', 'right'].includes( (value.direction as string))) invalid('arguments.direction', 'up, down, left, or right');
  const args: string[] = [];
  if (value.container !== undefined) {
    const container = selector(value.container, 'container');
    args.push(...selectorArgs(container, 'container'));
  }
  if (hasUntil) args.push('until', ...selectorArgs(selector(value.until, 'until'), 'until'));
  else args.push( (value.direction as string));
  return {command: 'scroll', args: [...args, ...flags], secrets: []};
}

function advancePlan(input: unknown): Plan {
  const value = toolInput(input);
  const flags = outputFlags(value, ['ms', 'interactive', 'diff'], {diff: true});
  const ms = timeoutValue(value.ms, 'arguments.ms');
  return {command: 'advance', args: [String(ms), ...flags], secrets: []};
}

const selectorSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ref: {type: 'string', pattern: '^@e\\d+$', description: 'A current element reference returned by snapshot or find.'},
    label: {type: 'string', minLength: 1, description: 'Literal visible accessibility label or text, even if it looks like @eN or starts with --. With role, it is the required name.'},
    testId: {type: 'string', minLength: 1, description: 'The testID of exactly one visible element.'},
    role: {type: 'string', minLength: 1, description: 'A semantic role such as button, textbox, pressable, or scrollview.'},
  },
  anyOf: [{required: ['ref']}, {required: ['label']}, {required: ['testId']}, {required: ['role']}],
};
const interactiveSchema = {type: 'boolean', description: 'Return interactive controls only.'};
const diffFlagSchema = {type: 'boolean', description: 'Return changes instead of a full snapshot.'};
const timeoutSchema = {type: 'integer', minimum: 0, maximum: 60000, description: 'Virtual milliseconds to wait.'};

const definitions: {name: string, title: string, description: string, inputSchema: JsonObject, annotations?: JsonObject, plan: (input: unknown) => Plan}[] = [
  {
    name: 'snapshot',
    title: 'Read session snapshot',
    description: 'Read a semantic snapshot of the running Petasos session. Use refs from this result in later selectors.',
    inputSchema: {type: 'object', additionalProperties: false, properties: {interactive: interactiveSchema}},
    annotations: {readOnlyHint: true, idempotentHint: true, openWorldHint: false},
    plan: snapshotPlan,
  },
  {
    name: 'diff',
    title: 'Diff session snapshot',
    description: 'Show semantic snapshot changes since the session started, the last snapshot, or the last diff.',
    inputSchema: {type: 'object', additionalProperties: false, properties: {interactive: interactiveSchema}},
    annotations: {readOnlyHint: true, idempotentHint: true, openWorldHint: false},
    plan: diffPlan,
  },
  {
    name: 'press',
    title: 'Press control',
    description: 'Press a visible control selected by ref, label, testID, or role and name.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['selector'],
      properties: {selector: selectorSchema, interactive: interactiveSchema, diff: diffFlagSchema},
    },
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
    plan: input => targetedPlan(input, 'press'),
  },
  {
    name: 'fill',
    title: 'Fill input',
    description: 'Replace the text of an editable input. Values are redacted from tool responses and errors.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['selector', 'value'],
      properties: {selector: selectorSchema, value: {type: 'string', description: 'Literal text to enter, including text that starts with --.'}, interactive: interactiveSchema, diff: diffFlagSchema},
    },
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
    plan: fillPlan,
  },
  {
    name: 'wait',
    title: 'Wait for session state',
    description: 'Wait for a selector to be visible, hidden, or enabled, or wait for the semantic tree to become idle.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        selector: selectorSchema,
        condition: {type: 'string', enum: ['visible', 'hidden', 'enabled'], description: 'Condition for a selector wait. Defaults to visible.'},
        idle: {type: 'boolean', const: true, description: 'When true, wait for the semantic tree to stop changing.'},
        timeout: timeoutSchema,
        interactive: interactiveSchema,
        diff: diffFlagSchema,
      },
      oneOf: [
        {required: ['selector'], not: {required: ['idle']}},
        {required: ['idle'], not: {anyOf: [{required: ['selector']}, {required: ['condition']}]}},
      ],
    },
    annotations: {readOnlyHint: true, idempotentHint: true, openWorldHint: false},
    plan: waitPlan,
  },
  {
    name: 'scroll',
    title: 'Scroll session content',
    description: 'Scroll up, down, left, or right, optionally within a container, or scroll down until a target appears.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        direction: {type: 'string', enum: ['up', 'down', 'left', 'right']},
        until: selectorSchema,
        container: selectorSchema,
        interactive: interactiveSchema,
        diff: diffFlagSchema,
      },
      anyOf: [{required: ['direction']}, {required: ['until']}],
    },
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
    plan: scrollPlan,
  },
  {
    name: 'find',
    title: 'Find element',
    description: 'Find exactly one visible element by ref, label, testID, or role and name.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['selector'],
      properties: {selector: selectorSchema, interactive: interactiveSchema},
    },
    annotations: {readOnlyHint: true, idempotentHint: true, openWorldHint: false},
    plan: input => targetedPlan(input, 'find'),
  },
  {
    name: 'advance',
    title: 'Advance virtual time',
    description: 'Advance virtual time in the running session by up to 60000 milliseconds.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['ms'],
      properties: {ms: {type: 'integer', minimum: 0, maximum: 60000}, interactive: interactiveSchema, diff: diffFlagSchema},
    },
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
    plan: advancePlan,
  },
];
const byName = new Map(definitions.map(definition => [definition.name, definition]));
const listedTools = definitions.map(({name, title, description, inputSchema, annotations}) => ({name, title, description, inputSchema, annotations}));

function safeErrorMessage(error: unknown, secrets: string[]) {
  return redactedErrorMessage(error, secrets).replace(/\s+$/, '').slice(0, 4000) || 'Session command failed';
}

function resultMessage(id: unknown, result: unknown) {
  return {jsonrpc: '2.0', id, result};
}

function errorMessage(id: unknown, code: number, message: string) {
  return {jsonrpc: '2.0', id, error: {code, message}};
}

function toolSuccess(result: unknown): JsonObject {
  const value = object(result) ? result : {};
  return {content: [{type: 'text', text: JSON.stringify(value, null, 2)}], structuredContent: value};
}

function toolFailure(message: string): JsonObject {
  return {content: [{type: 'text', text: message}], isError: true};
}

function createWriter(output: import('node:stream').Writable) {
  let failure;
  let chain = Promise.resolve();
  return {
    write(message: unknown) {
      const line = JSON.stringify(message) + '\n';
      chain = chain.then(() => new Promise<void>((resolve, reject) => {
        if (failure) { resolve(undefined); return; }
        output.write(line, error => error ? reject(error) : resolve(undefined));
      })).catch(error => { failure ??= error; });
    },
    async flush() {
      await chain;
      if (failure) throw failure;
    },
  };
}

function negotiateVersion(requested: string): string {
  return SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : LATEST_PROTOCOL_VERSION;
}

function validId(id: unknown): boolean {
  return id === null || typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
}

export async function mcp(send: Send, options: {input?: import('node:stream').Readable, output?: import('node:stream').Writable} = {}) {
  if (typeof send !== 'function') throw new TypeError('mcp(send) needs a send function');
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const writer = createWriter(output);
  let queue = Promise.resolve();
  let initialized = false;

  function respond(id: unknown, result: unknown) { writer.write(resultMessage(id, result)); }
  function reject(id: unknown, code: number, message: string) { writer.write(errorMessage(id, code, message)); }

  function request(message: JsonObject) {
    const {id, method, params} = message;
    if (method === 'initialize') {
      if (initialized) { reject(id, INVALID_REQUEST, 'Already initialized'); return; }
      if (params !== undefined && !object(params)) { reject(id, INVALID_PARAMS, 'Invalid initialize params'); return; }
      const requested = object(params) && typeof params.protocolVersion === 'string' ? params.protocolVersion : LATEST_PROTOCOL_VERSION;
      initialized = true;
      respond(id, {
        protocolVersion: negotiateVersion(requested),
        capabilities: {tools: {listChanged: false}},
        serverInfo: {name: 'petasos-session', version},
        instructions: 'Operate an already-running Petasos session. Use snapshot or find for current @e refs before press, fill, scroll, or wait. Fill values are redacted from responses.',
      });
      return;
    }
    if (method === 'ping') { respond(id, {}); return; }
    if (method === 'tools/list') { respond(id, {tools: listedTools}); return; }
    if (method !== 'tools/call') { reject(id, METHOD_NOT_FOUND, 'Method not found'); return; }
    if (!object(params)) { reject(id, INVALID_PARAMS, 'Invalid tools/call params'); return; }
    if (typeof params.name !== 'string') { reject(id, INVALID_PARAMS, 'Invalid tool name'); return; }
    const definition = byName.get(params.name);
    if (!definition) { reject(id, INVALID_PARAMS, 'Unknown tool'); return; }
    let plan;
    try { plan = definition.plan(params.arguments); }
    catch (error) {
      reject(id, INVALID_PARAMS, error instanceof ValidationError ? error.message : 'Invalid tool arguments');
      return;
    }
    queue = queue.then(async () => {
      try {
        const result = await send(plan.command, plan.args);
        if (!object(result)) throw new Error('Invalid session response');
        respond(id, toolSuccess(redactSessionJson(result, plan.secrets)));
      } catch (error) {
        respond(id, toolFailure(safeErrorMessage(error, plan.secrets)));
      }
    });
  }

  function receive(line: string) {
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (!line) return;
    let message;
    try { message = JSON.parse(line); }
    catch { reject(null, PARSE_ERROR, 'Parse error'); return; }
    if (!object(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      reject(object(message) && validId(message.id) ? message.id : null, INVALID_REQUEST, 'Invalid request');
      return;
    }
    if (!Object.hasOwn(message, 'id')) return; // MCP notifications, including notifications/initialized, need no response.
    if (!validId(message.id)) { reject(null, INVALID_REQUEST, 'Invalid request id'); return; }
    request(message);
  }

  let buffer = '';
  let discarding = false;
  input.setEncoding('utf8');
  for await (const chunk of input) {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf('\n');
      if (newline < 0) break;
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (discarding) {
        discarding = false;
        reject(null, PARSE_ERROR, 'Parse error');
      } else if (line.length <= MAX_LINE) receive(line);
      else reject(null, PARSE_ERROR, 'Parse error');
    }
    if (!discarding && buffer.length > MAX_LINE) {
      discarding = true;
      buffer = '';
    }
  }
  if (discarding) reject(null, PARSE_ERROR, 'Parse error');
  else if (buffer) receive(buffer);
  await queue;
  await writer.flush();
}
