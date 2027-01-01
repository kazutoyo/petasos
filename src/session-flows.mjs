// Shared batch, form, recording, replay and e2e-export automation for interactive sessions.
// The session server owns serialization; this module only builds and runs nested session requests.
import {mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {basename, dirname, extname, isAbsolute, resolve} from 'node:path';

/** @typedef {{ref?: string, role?: string, label?: string, testId?: string, states?: Record<string, any>, children?: SemanticNode[]}} SemanticNode */
/** @typedef {{nodes?: SemanticNode[], viewport?: any, keyboardVisible?: boolean}} SemanticScreen */
/** @typedef {{testId?: string, role?: string, label?: string, ref?: string}} SelectorQuery */
/** @typedef {{name: string, args?: string[], target?: SelectorQuery, container?: SelectorQuery, direction?: string, condition?: string, timeout?: number, value?: string, from?: {x: number, y: number}, to?: {x: number, y: number}, duration?: number}} SessionRequest */
/** @typedef {{command: string, args: string[]}} FlowStep */
/** @typedef {(request: any) => Promise<any>} Execute */
/** @typedef {(advance?: number) => Promise<SemanticScreen> | SemanticScreen} ReadScreen */
/** @typedef {(screen: SemanticScreen, query: SelectorQuery) => SemanticNode} RequiredNode */

const FLOW_COMMANDS = new Set(['batch', 'forms', 'fill-form', 'record', 'replay', 'export']);
const LIFECYCLE_COMMANDS = new Set(['close', 'reload', 'serve', 'open', 'mcp']);
const STEP_COMMANDS = new Set([
  'press', 'tap', 'fill', 'wait', 'find', 'scroll', 'swipe', 'back', 'keyboard', 'key', 'advance', 'screenshot', 'snapshot', 'diff',
  'inspect', 'explain', 'profile', 'logs', 'network', 'native', 'clock',
]);
const RECORDED_COMMANDS = new Set(['press', 'tap', 'fill', 'wait', 'scroll', 'swipe', 'back', 'keyboard', 'key', 'advance']);
const INPUT_ROLES = new Set(['textbox', 'searchbox']);
const SUBMIT_ROLES = new Set(['button', 'pressable', 'link']);
const MAX_STEPS = 100;
const MAX_FILE_BYTES = 1024 * 1024;
const SECRET_PATTERN = /\$\{(PETASOS_SECRET_[A-Z0-9_]+)\}/g;
const WHOLE_SECRET_PATTERN = /^\$\{(PETASOS_SECRET_[A-Z0-9_]+)\}$/;
const STRONG_SUBMIT = /(?:sign\s*in|log\s*in|login|submit|send|save|continue|next|create(?:\s+account)?|register|sign\s*up|search|confirm|done|checkout|purchase|pay|ok|ログイン|送信|保存|次へ|確認|登録|検索)/i;
const E2E_ROLES = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'option', 'checkbox', 'radio', 'radiogroup',
  'switch', 'slider', 'spinbutton', 'progressbar', 'meter', 'image', 'heading', 'tab', 'tablist', 'tabpanel',
  'menu', 'menubar', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'toolbar', 'tooltip', 'tree', 'treeitem',
  'list', 'listitem', 'table', 'grid', 'row', 'rowgroup', 'rowheader', 'cell', 'gridcell', 'columnheader',
  'separator', 'group', 'article', 'figure', 'form', 'status', 'alert', 'dialog', 'alertdialog', 'main',
  'navigation', 'banner', 'contentinfo', 'complementary', 'region',
]);

/** @param {string} value */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** @param {unknown} error @param {Iterable<string>} values */
function redactedMessage(error, values) {
  let message = error instanceof Error ? error.message : String(error);
  const secrets = [...new Set([...values].filter(value => value.length > 0))].sort((a, b) => b.length - a.length);
  if (secrets.length) {
    const pattern = new RegExp(secrets.map(escapeRegExp).join('|'), 'g');
    message = message.replace(pattern, '[redacted]');
  }
  return message;
}

/** @param {SemanticScreen} screen @param {(node: SemanticNode) => boolean} predicate */
function flatten(screen, predicate = () => true) {
  /** @type {{node: SemanticNode, parent: SemanticNode | undefined, index: number}[]} */
  const entries = [];
  /** @param {SemanticNode} node @param {SemanticNode | undefined} parent */
  function visit(node, parent) {
    if (!node || typeof node !== 'object') return;
    const entry = {node, parent, index: entries.length};
    if (predicate(node)) entries.push(entry);
    for (const child of node.children ?? []) visit(child, node);
  }
  for (const node of screen.nodes ?? []) visit(node, undefined);
  return entries;
}

/** @param {SemanticScreen} screen @param {string | undefined} role @param {string | undefined} label */
function countRoleLabel(screen, role, label) {
  return flatten(screen, node => node.role === role && node.label === label).length;
}

/** @param {SemanticScreen} screen @param {string | undefined} testId */
function countTestId(screen, testId) {
  return flatten(screen, node => node.testId === testId).length;
}

/** @param {SemanticNode} node */
function inputLike(node) {
  return typeof node.role === 'string' && INPUT_ROLES.has(node.role);
}

/** @param {SemanticNode} node */
function submitLike(node) {
  return typeof node.role === 'string' && SUBMIT_ROLES.has(node.role) && typeof node.label === 'string' && node.label.length > 0;
}

/** @param {SelectorQuery | undefined} query */
function stableQuery(query) {
  if (!query) return undefined;
  if (query.testId !== undefined) return {testId: query.testId};
  if (query.role !== undefined && query.label !== undefined) return {role: query.role, label: query.label};
  if (query.ref !== undefined) return {ref: query.ref};
  if (query.label !== undefined) return {label: query.label};
  if (query.role !== undefined) return {role: query.role};
  return undefined;
}

/** @param {SelectorQuery} query */
function selectorArgs(query) {
  if (query.testId !== undefined) return ['--id', query.testId];
  if (query.role !== undefined && query.label !== undefined) return ['--role', query.role, '--name', query.label];
  if (query.ref !== undefined) return [query.ref];
  if (query.role !== undefined) return ['--role', query.role];
  if (query.label !== undefined) return [query.label];
  throw new Error('Expected a selector');
}

/** @param {string | undefined} value */
function secretBase(value) {
  const normalized = (value ?? 'VALUE')
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_{2,}/g, '_')
    .toUpperCase();
  return 'PETASOS_SECRET_' + (normalized || 'VALUE');
}

/** @param {string} text @param {number} stepNumber @param {string[]} values */
function substituteSecrets(text, stepNumber, values) {
  return text.replace(SECRET_PATTERN, (match, name) => {
    if (!Object.hasOwn(process.env, name)) throw new Error(`Replay step ${stepNumber} requires environment variable ${name}`);
    const value = process.env[name] ?? '';
    values.push(value);
    return value;
  });
}

/** @param {unknown} entry @param {number} index @param {string} kind @returns {{command: string, args: string[]}} */
function normalizeStep(entry, index, kind) {
  /** @type {unknown} */
  let argv;
  if (Array.isArray(entry)) argv = entry;
  else if (entry && typeof entry === 'object') {
    const object = /** @type {{argv?: unknown, command?: unknown, args?: unknown}} */ (entry);
    argv = Array.isArray(object.argv) ? object.argv : object.args;
    if (!Array.isArray(argv) && typeof object.command === 'string') argv = [object.command];
  }
  if (!Array.isArray(argv) || !argv.every(item => typeof item === 'string')) {
    throw new Error(`${kind} step ${index + 1} must be an argv array or {command, args}`);
  }
  const copy = [.../** @type {string[]} */ (argv)];
  if (copy[0] === 'petasos') copy.shift();
  const object = entry && typeof entry === 'object' && !Array.isArray(entry) ? /** @type {{command?: unknown}} */ (entry) : undefined;
  const name = typeof object?.command === 'string' && copy[0] !== object.command ? object.command : copy.shift();
  if (!name) throw new Error(`${kind} step ${index + 1} has no command`);
  if (!STEP_COMMANDS.has(name)) {
    if (FLOW_COMMANDS.has(name)) throw new Error(`${kind} step ${index + 1} uses recursive flow command ${name}`);
    if (LIFECYCLE_COMMANDS.has(name)) throw new Error(`${kind} step ${index + 1} uses lifecycle command ${name}`);
    throw new Error(`${kind} step ${index + 1} uses unsupported session command ${name}`);
  }
  if (copy.length > 20) throw new Error(`${kind} step ${index + 1} has too many arguments`);
  return {command: name, args: copy};
}

/** @param {unknown} data @param {string} kind @returns {{command: string, args: string[]}[]} */
function stepList(data, kind) {
  const container = /** @type {{steps?: unknown, version?: unknown}} */ (data);
  const raw = Array.isArray(data) ? data : container?.steps;
  if (!Array.isArray(raw)) throw new Error(`${kind} file must contain a JSON array of argv arrays or a steps array`);
  if (!Array.isArray(data) && container.version !== undefined && container.version !== 1) throw new Error(`${kind} file version must be 1`);
  if (raw.length > MAX_STEPS) throw new Error(`${kind} supports at most ${MAX_STEPS} steps`);
  return raw.map((entry, index) => normalizeStep(entry, index, kind));
}

/** @param {string} file @param {string} kind */
function readJsonFile(file, kind) {
  let text;
  try {
    if (statSync(file).size > MAX_FILE_BYTES) throw new Error(`${kind} file is larger than 1 MB`);
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error instanceof Error && error.message.includes('larger than 1 MB')) throw error;
    throw new Error(`Cannot read ${kind} file: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON in ${kind} file: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** @param {string} file @param {unknown} value */
function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), {recursive: true});
  const temporary = file + '.tmp-' + process.pid + '-' + Math.random().toString(16).slice(2);
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', {mode: 0o600});
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, {force: true});
    throw error;
  }
}

/**
 * Create session-flow automation bound to one interactive session.
 * Recorder state intentionally lives in this closure, so separate sessions and tests share nothing.
 *
 * @param {{
 *   project: string,
 *   tree: {targets?: Map<string, any>},
 *   read: ReadScreen,
 *   execute: Execute,
 *   parseSession: (name: string, args: string[]) => any,
 *   required: RequiredNode,
 * }} dependencies
 */
export function createFlows({project, tree, read, execute, parseSession, required}) {
  if (typeof project !== 'string' || !project) throw new Error('createFlows requires the app project directory');
  for (const [name, value] of Object.entries({read, execute, parseSession, required})) {
    if (typeof value !== 'function') throw new Error(`createFlows requires ${name}`);
  }

  /** @type {{path: string, steps: FlowStep[], secretNames: Map<string, string>, usedSecretNames: Set<string>} | undefined} */
  let recorder;

  /** @param {string | undefined} path @param {string} command */
  function sessionPath(path, command) {
    if (!path) throw new Error(`${command} needs a path`);
    return isAbsolute(path) ? path : resolve(project, path);
  }

  /** @param {SemanticNode} node @param {SemanticScreen} screen @param {string} command */
  function stableArgsForNode(node, screen, command) {
    if (node.testId && countTestId(screen, node.testId) === 1) return ['--id', node.testId];
    if (node.role && node.label && countRoleLabel(screen, node.role, node.label) === 1) return ['--role', node.role, '--name', node.label];
    throw new Error(`Cannot record ${command}: the target has no unique testId and its role and label are not unique`);
  }

  /** @param {SemanticScreen} screen @param {SelectorQuery | undefined} query @param {string} command */
  function stableArgsForQuery(screen, query, command) {
    if (!query) throw new Error(`Cannot record ${command}: missing target`);
    if (query.testId) return ['--id', query.testId];
    if (query.role && query.label) return ['--role', query.role, '--name', query.label];
    const node = required(screen, query);
    return stableArgsForNode(node, screen, command);
  }

  /** @param {SemanticNode} node @param {string} value @param {{secretNames: Map<string, string>, usedSecretNames: Set<string>}} state */
  function placeholderFor(node, value, state) {
    const existing = state.secretNames.get(value);
    if (existing) return '${' + existing + '}';
    const base = secretBase(node.testId ?? node.label);
    let name = base;
    for (let suffix = 2; state.usedSecretNames.has(name); suffix++) name = base + '_' + suffix;
    state.usedSecretNames.add(name);
    state.secretNames.set(value, name);
    return '${' + name + '}';
  }

  /** @param {SessionRequest} request @param {SemanticScreen} before @param {SemanticScreen} after @returns {FlowStep} */
  function serializeAction(request, before, after) {
    const {name} = request;
    if (!RECORDED_COMMANDS.has(name)) throw new Error(`Cannot record ${name}`);
    if (name === 'press' || name === 'tap' || name === 'fill') {
      const target = required(before, request.target ?? {});
      const args = stableArgsForNode(target, before, name);
      if (name === 'fill') {
        if (!recorder) throw new Error('Recording is not active');
        args.push(placeholderFor(target, request.value ?? '', recorder));
      }
      return {command: name, args};
    }
    if (name === 'wait') {
      if (request.condition === '--idle') {
        const args = ['--idle'];
        if (request.timeout !== undefined && request.timeout !== 5000) args.push('--timeout', String(request.timeout));
        return {command: 'wait', args};
      }
      let targetArgs;
      try {
        targetArgs = stableArgsForQuery(request.condition === '--hidden' ? before : after, request.target, name);
      } catch (error) {
        // A successful `wait --hidden` may have started with the target already absent. In that case the
        // explicit non-ref selector typed by the user is the only faithful representation left.
        if (request.condition !== '--hidden' || request.target?.ref || !request.target) throw error;
        targetArgs = selectorArgs(request.target);
      }
      const args = [...targetArgs];
      if (request.condition) args.push(request.condition);
      if (request.timeout !== undefined && request.timeout !== 5000) args.push('--timeout', String(request.timeout));
      return {command: 'wait', args};
    }
    if (name === 'scroll') {
      const args = [];
      if (request.container) args.push(...stableArgsForQuery(before, request.container, name));
      if (request.target) args.push('until', ...stableArgsForQuery(after, request.target, name));
      else if (request.direction) args.push(request.direction);
      return {command: 'scroll', args};
    }
    if (name === 'swipe') {
      if (!request.from || !request.to) throw new Error('Cannot record swipe: missing coordinates');
      const args = [request.from.x, request.from.y, request.to.x, request.to.y].map(value => String(value));
      if (request.duration !== undefined && request.duration !== 300) args.push('--duration', String(request.duration));
      return {command: 'swipe', args};
    }
    if (name === 'back') return {command: 'back', args: []};
    if (name === 'keyboard' || name === 'key') return {command: name, args: [request.value ?? '']};
    if (name === 'advance') return {command: 'advance', args: [request.value ?? '0']};
    throw new Error(`Cannot record ${name}`);
  }

  /** @param {FlowStep[]} steps @param {string} kind @param {boolean} substitute */
  async function runSteps(steps, kind, substitute) {
    /** @type {any[]} */
    const results = [];
    /** @type {string[]} */
    const secretValues = [];
    for (const [index, step] of steps.entries()) {
      const number = index + 1;
      /** @type {string[]} */
      let args;
      try {
        args = substitute ? step.args.map(arg => substituteSecrets(arg, number, secretValues)) : [...step.args];
      } catch (error) {
        throw new Error(redactedMessage(error, secretValues));
      }
      try {
        const parsed = parseSession(step.command, args);
        // Batch and mapping files are explicit user input, but a failing host must still never echo a fill value.
        if (step.command === 'fill' && typeof parsed.value === 'string') secretValues.push(parsed.value);
        const result = await execute(parsed);
        results.push({step: number, command: step.command, result});
      } catch (error) {
        throw new Error(`${kind} step ${number} (${step.command}) failed: ${redactedMessage(error, secretValues)}`);
      }
    }
    return results;
  }

  /** @param {string} file @param {string} kind */
  function loadSteps(file, kind) {
    return stepList(readJsonFile(file, kind), kind);
  }

  /** @param {SemanticScreen} screen @param {SemanticNode} node */
  function selectorForNode(screen, node) {
    if (node.testId && countTestId(screen, node.testId) === 1) return {testId: node.testId};
    if (node.role && node.label && countRoleLabel(screen, node.role, node.label) === 1) return {role: node.role, label: node.label};
    if (node.ref) return {ref: node.ref};
    return null;
  }

  /** @param {SemanticScreen} screen @param {SemanticNode} node */
  function describeNode(screen, node) {
    const raw = node.ref ? tree.targets?.get(node.ref) : undefined;
    return {
      ref: node.ref ?? null,
      role: node.role ?? null,
      label: node.label ?? null,
      testId: node.testId ?? null,
      selector: selectorForNode(screen, node),
      disabled: node.states?.disabled === true,
      secure: node.states?.secure === true,
      ...(raw?.placeholder !== undefined ? {placeholder: raw.placeholder} : {}),
    };
  }

  /** @param {SemanticScreen} screen */
  async function detectForms(screen) {
    const ordered = flatten(screen, node => inputLike(node) || submitLike(node));
    const inputs = ordered.filter(entry => inputLike(entry.node));
    if (!inputs.length) return {forms: []};

    // Semantic filtering removes layout-only containers, but containers with a form role, label or testId
    // survive and are much better evidence than document order alone.
    /** @type {Map<SemanticNode, SemanticNode | undefined>} */
    const parents = new Map();
    /** @param {SemanticNode} node @param {SemanticNode | undefined} parent */
    function remember(node, parent) {
      parents.set(node, parent);
      for (const child of node.children ?? []) remember(child, node);
    }
    for (const node of screen.nodes ?? []) remember(node, undefined);
    /** @param {SemanticNode} node */
    const ancestors = node => {
      /** @type {SemanticNode[]} */
      const result = [];
      for (let current = parents.get(node); current; current = parents.get(current)) result.push(current);
      return result;
    };
    /** @param {SemanticNode} node @param {SemanticNode} ancestor */
    const isWithin = (node, ancestor) => node === ancestor || ancestors(node).includes(ancestor);
    /** @param {SemanticNode} node */
    const formContainer = node => ancestors(node).find(ancestor =>
      ancestor.role === 'form' || /form/i.test(ancestor.testId ?? '') || /form/i.test(ancestor.label ?? ''));

    /** @type {{inputs: typeof inputs, submit: (typeof inputs)[number] | undefined, first: number}[]} */
    const groups = [];
    /** @type {SemanticNode[]} */
    const containers = [];
    for (const entry of inputs) {
      const container = formContainer(entry.node);
      if (container && !containers.includes(container)) containers.push(container);
    }
    const explicitInputs = new Set();
    for (const container of containers) {
      const grouped = inputs.filter(entry => formContainer(entry.node) === container);
      for (const entry of grouped) explicitInputs.add(entry);
      const candidates = ordered.filter(entry => submitLike(entry.node) && isWithin(entry.node, container));
      const last = Math.max(...grouped.map(entry => entry.index));
      const after = candidates.filter(entry => entry.index > last);
      const submit = after.find(entry => STRONG_SUBMIT.test(entry.node.label ?? '')) ?? after[0]
        ?? candidates.find(entry => STRONG_SUBMIT.test(entry.node.label ?? '')) ?? candidates[0];
      groups.push({inputs: grouped, submit, first: grouped[0]?.index ?? 0});
    }

    // For inputs without explicit grouping evidence, walk in semantic document order. Inputs accumulate
    // until a clearly submit-like control closes a group. Weakly named controls are only candidates at the end.
    const looseInputs = inputs.filter(entry => !explicitInputs.has(entry));
    const looseOrdered = ordered.filter(entry =>
      inputLike(entry.node) ? looseInputs.includes(entry) : !containers.some(container => isWithin(entry.node, container)));
    /** @type {typeof groups} */
    const looseGroups = [];
    /** @type {typeof inputs} */
    let current = [];
    for (const entry of looseOrdered) {
      if (inputLike(entry.node)) current.push(entry);
      else if (submitLike(entry.node) && STRONG_SUBMIT.test(entry.node.label ?? '') && current.length) {
        looseGroups.push({inputs: current, submit: entry, first: current[0]?.index ?? 0});
        current = [];
      }
    }
    if (current.length) looseGroups.push({inputs: current, submit: undefined, first: current[0]?.index ?? 0});
    for (const group of looseGroups) {
      if (group.submit) continue;
      const last = group.inputs.at(-1)?.index ?? -1;
      const nextInput = looseInputs.find(entry => entry.index > last && !group.inputs.includes(entry));
      const candidates = looseOrdered.filter(entry =>
        entry.index > last && submitLike(entry.node) && (!nextInput || entry.index < nextInput.index));
      if (candidates.length === 1) group.submit = candidates[0];
    }
    groups.push(...looseGroups);
    groups.sort((a, b) => a.first - b.first);

    // This deliberately reports structure and never invents field values.
    return {
      forms: groups.map((group, index) => ({
        id: 'form-' + (index + 1),
        inputs: group.inputs.map(entry => describeNode(screen, entry.node)),
        submit: group.submit ? describeNode(screen, group.submit.node) : null,
      })),
    };
  }


  /** @param {unknown} value @param {string} where @returns {Record<string, string>} */
  function selectorObject(value, where) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${where} must be a selector object`);
    const input = /** @type {Record<string, unknown>} */ (value);
    const nestedSelector = input.target ?? input.selector;
    const nested = nestedSelector && typeof nestedSelector === 'object' && !Array.isArray(nestedSelector)
      ? /** @type {Record<string, unknown>} */ (nestedSelector)
      : input;
    /** @type {Record<string, string>} */
    const query = {};
    for (const key of ['ref', 'testId', 'role', 'label']) {
      if (nested[key] !== undefined) {
        if (typeof nested[key] !== 'string' || nested[key] === '') throw new Error(`${where}.${key} must be a non-empty string`);
        query[key] = /** @type {string} */ (nested[key]);
      }
    }
    if (!Object.keys(query).length) throw new Error(`${where} needs ref, testId, role or label`);
    return query;
  }

  /** @param {string} key @param {SemanticScreen} screen @param {string} where @returns {SelectorQuery} */
  function queryFromString(key, screen, where) {
    if (!key) throw new Error(`${where} must not be empty`);
    if (/^@e\d+$/.test(key)) return {ref: key};
    if (key.startsWith('id:')) return {testId: key.slice(3)};
    if (key.startsWith('#')) return {testId: key.slice(1)};
    if (key.startsWith('label:')) return {label: key.slice(6)};
    const roleLabel = /^role:([^/]+)\/(.+)$/.exec(key);
    if (roleLabel) return {role: roleLabel[1], label: roleLabel[2]};
    const matches = flatten(screen, node => node.testId === key || node.label === key);
    if (matches.length === 1) return matches[0].node.testId === key ? {testId: key} : {label: key};
    if (matches.length) throw new Error(`${where} is ambiguous; use id:, label:, role:<role>/<label>, #testId or @eN`);
    throw new Error(`${where} matches no visible node`);
  }

  /** @param {unknown} value @param {SemanticScreen} screen @param {string} where @returns {SelectorQuery} */
  function normalizeMappingSelector(value, screen, where) {
    const query = typeof value === 'string' ? queryFromString(value, screen, where) : selectorObject(value, where);
    if (!query.ref) return query;
    let node;
    try {
      node = required(screen, query);
    } catch (error) {
      throw new Error(`${where}: ${error instanceof Error ? error.message : String(error)}`);
    }
    // Resolve all refs before the first fill mutates the tree. Stable selectors remain valid even
    // if a later controlled-input rerender would have renumbered that ref.
    if (node.testId && countTestId(screen, node.testId) === 1) return {testId: node.testId};
    if (node.role && node.label && countRoleLabel(screen, node.role, node.label) === 1) return {role: node.role, label: node.label};
    return query;
  }

  /** @param {unknown} data @param {SemanticScreen} screen */
  function normalizeFormMapping(data, screen) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('fill-form file must contain a JSON object');
    const object = /** @type {Record<string, unknown>} */ (data);
    /** @type {{query: SelectorQuery, value: string, where: string}[]} */
    const fields = [];
    const addField = (selectorValue, value, where) => {
      if (typeof value !== 'string') throw new Error(`${where}.value must be a string`);
      fields.push({query: normalizeMappingSelector(selectorValue, screen, where), value, where});
    };
    if (Array.isArray(object.fields)) {
      for (const [index, entry] of object.fields.entries()) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`fill-form field ${index + 1} must be an object`);
        const field = /** @type {Record<string, unknown>} */ (entry);
        const where = `fill-form field ${index + 1}`;
        addField(entry, field.value, where);
      }
    } else if (object.fields && typeof object.fields === 'object') {
      for (const [key, value] of Object.entries(/** @type {Record<string, unknown>} */ (object.fields))) {
        addField(key, value, `fill-form field ${JSON.stringify(key)}`);
      }
    } else {
      const entries = Object.entries(object).filter(([key]) => !['version', 'submit', 'fields'].includes(key));
      if (!entries.length) throw new Error('fill-form file has no fields');
      for (const [key, value] of entries) addField(key, value, `fill-form field ${JSON.stringify(key)}`);
    }
    const submit = object.submit === undefined || object.submit === null
      ? undefined
      : normalizeMappingSelector(object.submit, screen, 'fill-form submit');
    if (fields.length + (submit ? 1 : 0) > MAX_STEPS) throw new Error(`fill-form supports at most ${MAX_STEPS} steps including submit`);
    return {fields, submit};
  }

  /** @param {SelectorQuery | undefined} query @param {number} stepNumber */
  function exportLocator(query, stepNumber) {
    if (!query) throw new Error(`Export step ${stepNumber} is missing a target`);
    if (query.testId) return `screen.getByTestId(${JSON.stringify(query.testId)})`;
    if (query.role && query.label) {
      if (query.role === 'text') return `screen.getByText(${JSON.stringify(query.label)})`;
      if (E2E_ROLES.has(query.role)) return `screen.getByRole(${JSON.stringify(query.role)}, ${JSON.stringify(query.label)})`;
      if (query.role === 'pressable') return `screen.getByLabel(${JSON.stringify(query.label)})`;
      throw new Error(`Export step ${stepNumber} uses semantic role ${JSON.stringify(query.role)}, which e2e cannot query without a testId`);
    }
    if (query.ref) throw new Error(`Export step ${stepNumber} uses ephemeral ref ${query.ref}; record stable testId or unique role+label selectors`);
    throw new Error(`Export step ${stepNumber} uses a selector that is not stable enough for e2e`);
  }

  /** @param {FlowStep[]} steps @param {string} sourcePath */
  function exportE2e(steps, sourcePath) {
    /** @type {string[]} */
    const lines = [];
    let usesSecret = false;
    for (const [index, step] of steps.entries()) {
      const number = index + 1;
      let parsed;
      try {
        parsed = parseSession(step.command, step.args);
      } catch (error) {
        throw new Error(`Export step ${number} (${step.command}) is invalid: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (step.command === 'press' || step.command === 'tap') {
        lines.push(`await ${exportLocator(parsed.target, number)}.tap()`);
      } else if (step.command === 'fill') {
        const secret = WHOLE_SECRET_PATTERN.exec(parsed.value ?? '');
        if (!secret) throw new Error(`Export step ${number} fill does not use a PETASOS_SECRET placeholder; refusing to put a raw fill value in test source`);
        usesSecret = true;
        lines.push(`await ${exportLocator(parsed.target, number)}.fill(secret(${JSON.stringify(secret[1])}))`);
      } else if (step.command === 'wait') {
        if (parsed.condition === '--idle') throw new Error(`Export step ${number} uses wait --idle, which has no e2e equivalent`);
        const locator = exportLocator(parsed.target, number);
        const options = parsed.timeout !== undefined && parsed.timeout !== 5000 ? `{ timeout: ${parsed.timeout} }` : '';
        const assertion = parsed.condition === '--hidden' ? 'toBeHidden' : parsed.condition === '--enabled' ? 'toBeEnabled' : 'toBeVisible';
        lines.push(`await expect(${locator}).${assertion}(${options})`);
      } else if (step.command === 'scroll') {
        if (parsed.target) {
          const target = exportLocator(parsed.target, number);
          lines.push(parsed.container
            ? `await ${exportLocator(parsed.container, number)}.scrollUntilVisible(${target})`
            : `await screen.scrollUntilVisible(${target})`);
        } else {
          const direction = JSON.stringify(parsed.direction);
          lines.push(parsed.container
            ? `await ${exportLocator(parsed.container, number)}.swipe({ direction: ${direction} })`
            : `await screen.swipe({ direction: ${direction} })`);
        }
      } else if (step.command === 'swipe') {
        const duration = parsed.duration ?? 300;
        if (duration < 16) throw new Error(`Export step ${number} uses a swipe duration below e2e's 16 ms minimum`);
        const point = pointValue => `{ x: ${pointValue.x}, y: ${pointValue.y} }`;
        const durationText = duration === 300 ? '' : `, duration: ${duration}`;
        lines.push(`await screen.swipe({ from: ${point(parsed.from)}, to: ${point(parsed.to)}${durationText} })`);
      } else if (step.command === 'back') {
        lines.push('await app.back()');
      } else if (step.command === 'keyboard' || step.command === 'key') {
        throw new Error(`Export step ${number} uses ${step.command}, which has no targetless public e2e fixture in petasos`);
      } else if (step.command === 'advance') {
        throw new Error(`Export step ${number} uses advance, which has no e2e equivalent; Petasos advances virtual time while e2e waits`);
      } else {
        throw new Error(`Export step ${number} uses ${step.command}, which has no e2e action equivalent`);
      }
    }
    const title = 'recorded ' + basename(sourcePath, extname(sourcePath));
    const helper = usesSecret ? `
const secret = (name: string): string => {
  const value = process.env[name]
  if (value === undefined) throw new Error(\`Missing environment variable \${name}\`)
  return value
}
` : '';
    const fixtures = steps.some(step => step.command === 'back') ? '{ app, screen }' : '{ screen }';
    return `import { expect, test } from 'e2e'
${helper}
test(${JSON.stringify(title)}, async (${fixtures}) => {
${lines.map(line => '  ' + line).join('\n') || '  // The recording contains no steps.'}
})
`;
  }

  /** @param {{name: string, args?: string[]}} request */
  async function handle(request) {
    const args = request.args ?? [];
    if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string')) throw new Error(`${request.name} args must be strings`);
    if (request.name === 'forms') {
      if (args.length) throw new Error('forms takes no arguments');
      return detectForms(await read());
    }
    if (request.name === 'batch') {
      if (args.length !== 1) throw new Error('usage: batch <path>');
      const file = sessionPath(args[0], 'batch');
      const steps = loadSteps(file, 'batch');
      const results = await runSteps(steps, 'batch', false);
      return {path: file, steps: results.length, results};
    }
    if (request.name === 'fill-form') {
      if (args.length !== 1) throw new Error('usage: fill-form <path>');
      const file = sessionPath(args[0], 'fill-form');
      const mapping = normalizeFormMapping(readJsonFile(file, 'fill-form'), await read());
      /** @type {{step: number, command: string, selector: SelectorQuery}[]} */
      const completed = [];
      /** @type {string[]} */
      const values = [];
      let results = [];
      for (const [index, field] of mapping.fields.entries()) {
        const number = index + 1;
        const node = required(await read(), field.query);
        if (!inputLike(node)) throw new Error(`fill-form field ${number} is not an editable input`);
        if (node.states?.disabled) throw new Error(`fill-form field ${number} is disabled`);
        values.push(field.value);
        try {
          const result = await execute(parseSession('fill', [...selectorArgs(field.query), field.value]));
          results.push({step: number, command: 'fill', result});
        } catch (error) {
          throw new Error(`fill-form field ${number} failed: ${redactedMessage(error, values)}`);
        }
        completed.push({step: number, command: 'fill', selector: stableQuery(field.query) ?? {}});
      }
      let submitted = false;
      if (mapping.submit) {
        try {
          const result = await execute(parseSession('press', selectorArgs(mapping.submit)));
          results.push({step: results.length + 1, command: 'press', result});
          submitted = true;
        } catch (error) {
          throw new Error(`fill-form submit failed: ${redactedMessage(error, values)}`);
        }
      }
      return {path: file, filled: completed.length, submitted, fields: completed, results};
    }
    if (request.name === 'record') {
      const [action, path, extra] = args;
      if (action === 'start') {
        if (!path || extra !== undefined) throw new Error('usage: record start <path>');
        if (recorder) throw new Error('Recording is already active');
        const file = sessionPath(path, 'record start');
        recorder = {path: file, steps: [], secretNames: new Map(), usedSecretNames: new Set()};
        writeJsonAtomic(file, {version: 1, steps: []});
        return {recording: true, path: file, steps: 0};
      }
      if (action === 'stop') {
        if (path !== undefined) throw new Error('usage: record stop');
        if (!recorder) throw new Error('Recording is not active');
        const done = recorder;
        writeJsonAtomic(done.path, {version: 1, steps: done.steps});
        recorder = undefined;
        return {recording: false, path: done.path, steps: done.steps.length};
      }
      throw new Error('usage: record start <path>|stop');
    }
    if (request.name === 'replay') {
      if (args.length !== 1) throw new Error('usage: replay <path>');
      const file = sessionPath(args[0], 'replay');
      const steps = loadSteps(file, 'replay');
      const results = await runSteps(steps, 'replay', true);
      return {path: file, replayed: results.length, results};
    }
    if (request.name === 'export') {
      const [path, flag, format] = args;
      const splitForm = args.length === 3 && flag === '--format';
      const equalsForm = args.length === 2 && flag?.startsWith('--format=');
      if (!path || (!splitForm && !equalsForm)) throw new Error('usage: export <path> --format e2e');
      const actualFormat = splitForm ? format : flag.slice('--format='.length);
      if (actualFormat !== 'e2e') throw new Error(`Unsupported export format ${JSON.stringify(actualFormat)}; use --format e2e`);
      const file = sessionPath(path, 'export');
      const steps = loadSteps(file, 'export');
      return {path: file, format: 'e2e', steps: steps.length, source: exportE2e(steps, file)};
    }
    throw new Error(`Unknown session flow command ${request.name}`);
  }

  /**
   * Record one successful router action. `before` is the semantic screen that resolved the action,
   * so ephemeral @eN refs can be rewritten to stable selectors before they go stale.
   *
   * @param {SessionRequest} request
   * @param {SemanticScreen} before
   * @param {SemanticScreen} [after] Screen containing newly reached wait and scroll targets.
   */
  function recordAction(request, before, after = before) {
    if (!recorder || !RECORDED_COMMANDS.has(request.name)) return {recording: recorder !== undefined, recorded: false};
    const step = serializeAction(request, before, after);
    recorder.steps.push(step);
    if (recorder.steps.length > MAX_STEPS) {
      recorder.steps.pop();
      throw new Error(`Recording supports at most ${MAX_STEPS} steps`);
    }
    writeJsonAtomic(recorder.path, {version: 1, steps: recorder.steps});
    return {recording: true, recorded: true, steps: recorder.steps.length, step};
  }

  return {handle, record: recordAction};
}
