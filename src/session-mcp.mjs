import {readFileSync} from 'node:fs';

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const LATEST_PROTOCOL_VERSION = '2025-11-25';
const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07']);
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const MAX_LINE = 1024 * 1024;

/** @typedef {Record<string, unknown>} JsonObject */
/** @typedef {(name: string, args: string[]) => Promise<JsonObject>} Send */
/** @typedef {{ref?: string, label?: string, testId?: string, role?: string}} Selector */
/** @typedef {{command: string, args: string[], secrets: string[]}} Plan */

class ValidationError extends Error {}

/** @param {string} path @param {string} expected @returns {never} */
function invalid(path, expected) {
  throw new ValidationError(`Invalid ${path}: expected ${expected}`);
}

/** @param {unknown} value @returns {value is JsonObject} */
function object(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** @param {JsonObject} input @param {string[]} allowed @param {string} path */
function exactKeys(input, allowed, path) {
  const extra = Object.keys(input).find(key => !allowed.includes(key));
  if (extra) invalid(path, 'only ' + allowed.join(', '));
}

/** @param {JsonObject} input @param {string} key @param {string} path */
function optionalBoolean(input, key, path) {
  if (input[key] !== undefined && typeof input[key] !== 'boolean') invalid(`${path}.${key}`, 'a boolean');
}

/** @param {unknown} value @param {string} path @returns {string} */
function stringValue(value, path) {
  if (typeof value !== 'string') invalid(path, 'a string');
  return value;
}

/** @param {unknown} value @param {string} path @returns {Selector} */
function selector(value, path = 'selector') {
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
  return /** @type {Selector} */ (value);
}

/** @param {Selector} value @param {string} path */
function selectorArgs(value, path = 'selector') {
  if (value.ref !== undefined) return [/** @type {string} */ (value.ref)];
  if (value.testId !== undefined) return ['--id', /** @type {string} */ (value.testId)];
  if (value.role !== undefined) {
    return value.label === undefined
      ? ['--role', /** @type {string} */ (value.role)]
      : ['--role', /** @type {string} */ (value.role), '--name', /** @type {string} */ (value.label)];
  }
  const label = /** @type {string} */ (value.label);
  if (label.startsWith('--')) invalid(`${path}.label`, 'a label that does not start with --');
  return [label];
}

/** @param {JsonObject} input @param {string[]} allowed @param {{diff?: boolean}} options */
function outputFlags(input, allowed, options = {}) {
  exactKeys(input, allowed, 'arguments');
  optionalBoolean(input, 'interactive', 'arguments');
  if (options.diff) optionalBoolean(input, 'diff', 'arguments');
  /** @type {string[]} */
  const args = [];
  if (input.interactive === true) args.push('-i');
  if (options.diff && input.diff === true) args.push('--diff');
  return args;
}

/** @param {unknown} input @returns {JsonObject} */
function toolInput(input) {
  const value = input === undefined ? {} : input;
  if (!object(value)) invalid('arguments', 'an object');
  return value;
}

/** @param {unknown} input @returns {Plan} */
function snapshotPlan(input) {
  const value = toolInput(input);
  return {command: 'snapshot', args: outputFlags(value, ['interactive']), secrets: []};
}

/** @param {unknown} input @returns {Plan} */
function diffPlan(input) {
  const value = toolInput(input);
  return {command: 'diff', args: ['snapshot', ...outputFlags(value, ['interactive'])], secrets: []};
}

/** @param {unknown} input @param {'press' | 'find'} command @returns {Plan} */
function targetedPlan(input, command) {
  const value = toolInput(input);
  const flags = outputFlags(value, ['selector', 'interactive', ...(command === 'press' ? ['diff'] : [])], {diff: command === 'press'});
  if (value.selector === undefined) invalid('arguments.selector', 'a selector');
  const selected = selector(value.selector);
  return {command, args: [...selectorArgs(selected), ...flags], secrets: []};
}

/** @param {unknown} input @returns {Plan} */
function fillPlan(input) {
  const value = toolInput(input);
  const flags = outputFlags(value, ['selector', 'value', 'interactive', 'diff'], {diff: true});
  if (value.selector === undefined) invalid('arguments.selector', 'a selector');
  const text = value.value;
  if (typeof text !== 'string') invalid('arguments.value', 'a string');
  const selected = selector(value.selector);
  return {command: 'fill', args: [...selectorArgs(selected), text, ...flags], secrets: text ? [text] : []};
}

/** @param {unknown} value @param {string} path @returns {number} */
function timeoutValue(value, path) {
  if (!Number.isInteger(value) || /** @type {number} */ (value) < 0 || /** @type {number} */ (value) > 60000) invalid(path, 'an integer from 0 to 60000');
  return /** @type {number} */ (value);
}

/** @param {unknown} input @returns {Plan} */
function waitPlan(input) {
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
  if (value.condition !== undefined && !['visible', 'hidden', 'enabled'].includes(/** @type {string} */ (value.condition))) invalid('arguments.condition', 'visible, hidden, or enabled');
  const condition = value.condition === 'hidden' ? ['--hidden'] : value.condition === 'enabled' ? ['--enabled'] : [];
  const selected = selector(value.selector);
  return {command: 'wait', args: [...selectorArgs(selected), ...condition, ...timeout, ...flags], secrets: []};
}

/** @param {unknown} input @returns {Plan} */
function scrollPlan(input) {
  const value = toolInput(input);
  const flags = outputFlags(value, ['direction', 'until', 'container', 'interactive', 'diff'], {diff: true});
  const hasDirection = value.direction !== undefined;
  const hasUntil = value.until !== undefined;
  if (hasDirection === hasUntil) invalid('arguments', 'exactly one of direction or until');
  if (hasDirection && !['up', 'down', 'left', 'right'].includes(/** @type {string} */ (value.direction))) invalid('arguments.direction', 'up, down, left, or right');
  const args = [];
  if (value.container !== undefined) {
    const container = selector(value.container, 'container');
    if (container.label !== undefined && container.role === undefined && ['up', 'down', 'left', 'right', 'until'].includes(container.label)) invalid('container.label', 'a container label that is not a scroll keyword');
    args.push(...selectorArgs(container, 'container'));
  }
  if (hasUntil) args.push('until', ...selectorArgs(selector(value.until, 'until'), 'until'));
  else args.push(/** @type {string} */ (value.direction));
  return {command: 'scroll', args: [...args, ...flags], secrets: []};
}

/** @param {unknown} input @returns {Plan} */
function advancePlan(input) {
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
    label: {type: 'string', minLength: 1, description: 'Visible accessibility label or text. With role, it is the required name.'},
    testId: {type: 'string', minLength: 1, description: 'The testID of exactly one visible element.'},
    role: {type: 'string', minLength: 1, description: 'A semantic role such as button, textbox, pressable, or scrollview.'},
  },
  anyOf: [{required: ['ref']}, {required: ['label']}, {required: ['testId']}, {required: ['role']}],
};
const interactiveSchema = {type: 'boolean', description: 'Return interactive controls only.'};
const diffFlagSchema = {type: 'boolean', description: 'Return changes instead of a full snapshot.'};
const timeoutSchema = {type: 'integer', minimum: 0, maximum: 60000, description: 'Virtual milliseconds to wait.'};

/** @type {{name: string, title: string, description: string, inputSchema: JsonObject, annotations?: JsonObject, plan: (input: unknown) => Plan}[]} */
const definitions = [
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
      properties: {selector: selectorSchema, value: {type: 'string', description: 'Text to enter.'}, interactive: interactiveSchema, diff: diffFlagSchema},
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
        idle: {type: 'boolean', description: 'When true, wait for the semantic tree to stop changing.'},
        timeout: timeoutSchema,
        interactive: interactiveSchema,
        diff: diffFlagSchema,
      },
      anyOf: [{required: ['selector']}, {required: ['idle']}],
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

/** @param {string} text @param {string[]} secrets */
function redactText(text, secrets) {
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    if (secret) text = text.split(secret).join('[redacted]');
  }
  return text;
}

/** @param {string} text @param {string[]} secrets */
function redactTextPreservingRefs(text, secrets) {
  return text.split(/(@e\d+)/g).map(part =>
    /^@e\d+$/.test(part) && !secrets.includes(part) ? part : redactText(part, secrets)
  ).join('');
}

/** @param {string} line @param {string[]} secrets */
function redactDiffLine(line, secrets) {
  return line.replace(/"(?:\\.|[^"\\])*"/g, (token, offset) => {
    if (line[offset - 1] === '#') return token;
    try {
      return JSON.stringify(redactText(JSON.parse(token), secrets));
    } catch {
      return token;
    }
  });
}

const REDACTED_STRING_KEYS = new Set(['label', 'value', 'text', 'message', 'error', 'reason']);
const REDACTED_LIST_KEYS = new Set(['unanswered', 'unsupported', 'omissions']);

/** @param {unknown} value @param {string[]} secrets @param {string | undefined} [key] @returns {unknown} */
function redactJson(value, secrets, key) {
  if (typeof value === 'string') {
    if (key === 'line') return redactDiffLine(value, secrets);
    if (key !== undefined && REDACTED_STRING_KEYS.has(key)) return redactText(value, secrets);
    if (key !== undefined && REDACTED_LIST_KEYS.has(key)) return redactTextPreservingRefs(value, secrets);
    return value;
  }
  if (Array.isArray(value)) return value.map(item => redactJson(item, secrets, key));
  if (object(value)) {
    return Object.fromEntries(Object.entries(value).map(([childKey, item]) => [childKey, redactJson(item, secrets, childKey)]));
  }
  return value;
}

/** @param {unknown} error @param {string[]} secrets */
function safeErrorMessage(error, secrets) {
  const raw = error instanceof Error ? error.message : String(error);
  return redactTextPreservingRefs(raw, secrets).replace(/\s+$/, '').slice(0, 4000) || 'Session command failed';
}

/** @param {unknown} id @param {unknown} result */
function resultMessage(id, result) {
  return {jsonrpc: '2.0', id, result};
}

/** @param {unknown} id @param {number} code @param {string} message */
function errorMessage(id, code, message) {
  return {jsonrpc: '2.0', id, error: {code, message}};
}

/** @param {unknown} result @returns {JsonObject} */
function toolSuccess(result) {
  const value = object(result) ? result : {};
  return {content: [{type: 'text', text: JSON.stringify(value, null, 2)}], structuredContent: value};
}

/** @param {string} message @returns {JsonObject} */
function toolFailure(message) {
  return {content: [{type: 'text', text: message}], isError: true};
}

/** @param {import('node:stream').Writable} output */
function createWriter(output) {
  let failure;
  let chain = Promise.resolve();
  return {
    /** @param {unknown} message */
    write(message) {
      const line = JSON.stringify(message) + '\n';
      chain = chain.then(() => new Promise((resolve, reject) => {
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

/** @param {string} requested @returns {string} */
function negotiateVersion(requested) {
  return SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : LATEST_PROTOCOL_VERSION;
}

/** @param {unknown} id @returns {boolean} */
function validId(id) {
  return id === null || typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
}

/**
 * @param {Send} send
 * @param {{input?: import('node:stream').Readable, output?: import('node:stream').Writable}} [options]
 */
export async function mcp(send, options = {}) {
  if (typeof send !== 'function') throw new TypeError('mcp(send) needs a send function');
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const writer = createWriter(output);
  let queue = Promise.resolve();
  let initialized = false;

  /** @param {unknown} id @param {unknown} result */
  function respond(id, result) { writer.write(resultMessage(id, result)); }
  /** @param {unknown} id @param {number} code @param {string} message */
  function reject(id, code, message) { writer.write(errorMessage(id, code, message)); }

  /** @param {JsonObject} message */
  function request(message) {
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
        respond(id, toolSuccess(redactJson(result, plan.secrets)));
      } catch (error) {
        respond(id, toolFailure(safeErrorMessage(error, plan.secrets)));
      }
    });
  }

  /** @param {string} line */
  function receive(line) {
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
