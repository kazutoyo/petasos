// Target resolution, CLI parsing, log redaction, and secure temp-file handoff for `petasos open` actions.
import {chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

/**
 * @typedef {{kind: 'fill', target: string, value: string} | {kind: 'tap', target: string}} OpenAction
 * @typedef {{
 *   id: string,
 *   role?: string,
 *   name?: string,
 *   text?: string,
 *   testId?: string,
 *   placeholder?: string,
 *   value?: string,
 *   rect?: {x: number, y: number, width: number, height: number},
 *   states?: {hidden?: boolean, disabled?: boolean, focused?: boolean, secure?: boolean},
 *   children?: SemanticTreeNode[],
 * }} SemanticTreeNode
 * @typedef {{node: SemanticTreeNode, ancestors: TreeEntry[], disabled: boolean, hidden: boolean}} TreeEntry
 */

const INPUT_ROLES = new Set(['textbox', 'searchbox']);
export const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'tab', 'menuitem', 'switch', 'checkbox', 'radio', 'combobox', 'textbox', 'searchbox',
]);

const OPEN_FLAGS = ['--semantic', '--interactive', '-i', '--allow-mismatch', '--json'];
const OPEN_VALUES = ['--output', '--session', '--contracts', '--platform', '--device', '--color-scheme', '--clock', '--initial-props', '--modules'];

/**
 * Parse arguments for `petasos open`, preserving `--fill` and `--tap` in exact invocation order.
 * @param {string[]} args
 * @returns {{rest: string[], actions: OpenAction[], [key: string]: any}}
 */
export function parseOpenArgs(args) {
  /** @type {{rest: string[], actions: OpenAction[], [key: string]: any}} */
  const found = {rest: [], actions: []};
  for (let i = 0; i < args.length; i++) {
    const raw = args[i];
    const [name, inline] = raw.split(/=(.*)/s);
    if (OPEN_FLAGS.includes(name)) {
      found[name === '-i' ? 'interactive' : name.slice(2)] = true;
    } else if (OPEN_VALUES.includes(name)) {
      const val = inline ?? args[++i];
      if (!val) throw new Error(`${name} needs a value`);
      found[name.slice(2)] = val;
    } else if (name === '--tap') {
      const target = inline !== undefined ? inline : args[++i];
      if (target === undefined || target === '') throw new Error('--tap needs a target');
      found.actions.push({kind: 'tap', target});
    } else if (name === '--fill') {
      const target = inline !== undefined ? inline : args[++i];
      const value = args[++i];
      if (target === undefined || target === '' || value === undefined) {
        throw new Error('--fill needs a target and a value');
      }
      found.actions.push({kind: 'fill', target, value});
    } else if (name.startsWith('-')) {
      throw new Error(`There is no option ${name}`);
    } else {
      found.rest.push(raw);
    }
  }
  return found;
}

/**
 * Write open actions to a mode-0600 file inside a mode-0700 temporary directory.
 * @param {OpenAction[]} actions
 * @returns {{file: string, dir: string, cleanup: () => void}}
 */
export function createOpenActionsFile(actions) {
  const dir = mkdtempSync(join(tmpdir(), 'petasos-open-'));
  const file = join(dir, 'actions.json');
  try {
    chmodSync(dir, 0o700);
    writeFileSync(file, JSON.stringify(actions), {mode: 0o600, flag: 'wx'});
  } catch (error) {
    rmSync(dir, {recursive: true, force: true});
    throw error;
  }
  return {
    file,
    dir,
    cleanup() {
      rmSync(dir, {recursive: true, force: true});
    },
  };
}

/**
 * Read and immediately unlink the temporary actions handoff file.
 * @param {string | undefined} file
 * @returns {OpenAction[]}
 */
export function consumeOpenActionsFile(file) {
  if (!file) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(parsed)) throw new Error('Invalid open actions payload');
    return parsed;
  } finally {
    rmSync(file, {force: true});
  }
}

/** @param {SemanticTreeNode} node */
export function isInputNode(node) {
  return typeof node.role === 'string' && INPUT_ROLES.has(node.role);
}

/** @param {SemanticTreeNode} node @param {string} target */
function matchesTarget(node, target, allowPlaceholder = false) {
  if (node.testId === target) return true;
  if (node.text === target) return true;
  if (node.name === target) return true;
  if (allowPlaceholder && isInputNode(node) && node.placeholder === target) return true;
  return false;
}

/** @param {SemanticTreeNode} root @returns {TreeEntry[]} */
function collectEntries(root) {
  /** @type {TreeEntry[]} */
  const entries = [];
  /** @param {SemanticTreeNode} node @param {TreeEntry[]} ancestors @param {boolean} ancestorDisabled */
  function visit(node, ancestors, ancestorDisabled) {
    const disabled = ancestorDisabled || !!node.states?.disabled;
    const entry = {node, ancestors, disabled, hidden: !!node.states?.hidden};
    entries.push(entry);
    const nextAncestors = [...ancestors, entry];
    for (const child of node.children ?? []) visit(child, nextAncestors, disabled);
  }
  for (const child of root?.children ?? []) visit(child, [], false);
  return entries;
}

/**
 * Pick the logical node from a single linear chain of matching ancestors ending at a leaf match.
 * Handles RN Android `<Pressable name="追加"><Text text="追加" /></Pressable>` without mispicking an outer non-interactive wrapper.
 * @param {TreeEntry[]} chain
 * @param {string} target
 * @returns {TreeEntry}
 */
function pickChainTarget(chain, target) {
  for (let i = chain.length - 1; i >= 0; i--) {
    const role = chain[i].node.role;
    if (typeof role === 'string' && INTERACTIVE_ROLES.has(role)) return chain[i];
  }
  const leaf = chain[chain.length - 1];
  if (chain.length >= 2 && leaf.node.role === 'text') {
    const parent = chain[chain.length - 2];
    if (parent.node.name === target) return parent;
  }
  return leaf;
}

/** @param {TreeEntry} entry */
function isInteractiveEntry(entry) {
  return typeof entry.node.role === 'string' && INTERACTIVE_ROLES.has(entry.node.role);
}

/**
 * Collapse ancestor-descendant chains (such as nested Pressable -> Text) and repeated matching
 * text children under the same interactive ancestor into distinct logical targets, while
 * preserving genuinely separate targets (including sibling buttons under a non-interactive container).
 * @param {TreeEntry[]} matches
 * @param {string} target
 * @returns {TreeEntry[]}
 */
function collapseNestedMatches(matches, target) {
  if (matches.length <= 1) return matches;
  const matchSet = new Set(matches);
  const leaves = matches.filter(m => !matches.some(other => other !== m && other.ancestors.includes(m)));
  if (leaves.length === 1) {
    const leaf = leaves[0];
    const chain = [...leaf.ancestors.filter(a => matchSet.has(a)), leaf];
    return [pickChainTarget(chain, target)];
  }
  /** @type {TreeEntry[]} */
  const resolved = [];
  const seen = new Set();
  for (const leaf of leaves) {
    const ownAncestors = leaf.ancestors.filter(a =>
      matchSet.has(a) && !leaves.some(other => other !== leaf && other.ancestors.includes(a)));
    let picked = pickChainTarget([...ownAncestors, leaf], target);
    if (picked === leaf && leaf.node.role === 'text') {
      const interactive = leaf.ancestors.findLast(a => !a.hidden && isInteractiveEntry(a));
      if (interactive) picked = interactive;
    }
    if (!seen.has(picked)) {
      seen.add(picked);
      resolved.push(picked);
    }
  }
  return resolved;
}

/** @param {TreeEntry} entry */
export function describeEntry(entry) {
  const n = entry.node;
  const parts = [n.role || 'view'];
  if (n.testId) parts.push(`#${n.testId}`);
  const label = n.text ?? n.name ?? (isInputNode(n) ? n.placeholder : undefined);
  if (label !== undefined) parts.push(JSON.stringify(label.slice(0, 80)));
  if (n.name && n.text && n.name !== n.text) parts.push(`label=${JSON.stringify(n.name.slice(0, 80))}`);
  if (isInputNode(n) && n.placeholder && n.placeholder !== label) parts.push(`placeholder=${JSON.stringify(n.placeholder.slice(0, 80))}`);
  if (n.rect) {
    const {x, y, width, height} = n.rect;
    parts.push(`@${[x, y, width, height].map(Math.round).join(',')}`);
  }
  if (entry.disabled) parts.push('(disabled)');
  return parts.join(' ');
}

/**
 * Resolve an exact visible target for `--tap` or `--fill`.
 * @param {SemanticTreeNode} root
 * @param {string} target
 * @param {{kind: 'tap' | 'fill'}} opts
 */
export function resolveOpenTarget(root, target, {kind}) {
  const entries = collectEntries(root);
  const visible = entries.filter(e => !e.hidden);
  if (kind === 'fill') {
    const editableInputs = visible.filter(e => isInputNode(e.node) && !e.disabled);
    const matchedEditable = collapseNestedMatches(editableInputs.filter(e => matchesTarget(e.node, target, true)), target);
    if (matchedEditable.length === 1) return {status: /** @type {const} */ ('ok'), entry: matchedEditable[0]};
    if (matchedEditable.length > 1) return {status: /** @type {const} */ ('ambiguous'), candidates: matchedEditable};
    const matchedDisabled = collapseNestedMatches(
      visible.filter(e => isInputNode(e.node) && e.disabled && matchesTarget(e.node, target, true)),
      target,
    );
    if (matchedDisabled.length) return {status: /** @type {const} */ ('not-editable'), candidates: matchedDisabled, editableInputs};
    const matchedOther = collapseNestedMatches(
      visible.filter(e => !isInputNode(e.node) && matchesTarget(e.node, target)),
      target,
    );
    if (matchedOther.length) return {status: /** @type {const} */ ('not-input'), candidates: matchedOther, editableInputs};
    return {status: /** @type {const} */ ('missing'), editableInputs};
  }
  const matched = collapseNestedMatches(visible.filter(e => matchesTarget(e.node, target)), target);
  if (matched.length === 1) return {status: /** @type {const} */ ('ok'), entry: matched[0]};
  if (matched.length > 1) return {status: /** @type {const} */ ('ambiguous'), candidates: matched};
  const visibleTargets = visible.filter(e =>
    e.node.testId != null || e.node.text != null || e.node.name != null);
  return {status: /** @type {const} */ ('missing'), visibleTargets};
}

/** @param {TreeEntry[]} list @param {number} [limit] */
function formatEntryList(list, limit = 12) {
  if (!list.length) return 'none';
  const shown = list.slice(0, limit).map(describeEntry).join(', ');
  return list.length > limit ? `${shown}, ... (+${list.length - limit} more)` : shown;
}

/**
 * Format a helpful, fill-value-free diagnostic error for a failed target resolution.
 * @param {ReturnType<typeof resolveOpenTarget>} result
 * @param {string} target
 * @param {'tap' | 'fill'} kind
 */
export function formatOpenTargetError(result, target, kind) {
  const flag = kind === 'fill' ? '--fill' : '--tap';
  const quoted = JSON.stringify(target);
  if (result.status === 'ambiguous') {
    const what = kind === 'fill' ? 'editable inputs' : 'visible targets';
    const lines = result.candidates.map(c => `  - ${describeEntry(c)}`).join('\n');
    return `${flag} target ${quoted} is ambiguous (matched ${result.candidates.length} ${what}):\n${lines}\nUse a unique testID or accessibilityLabel.`;
  }
  if (result.status === 'not-editable') {
    const lines = result.candidates.map(c => `  - ${describeEntry(c)}`).join('\n');
    return `${flag} target ${quoted} matched only non-editable or disabled input(s):\n${lines}`;
  }
  if (result.status === 'not-input') {
    return `${flag} target ${quoted} matched no editable text input (matched non-input: ${formatEntryList(result.candidates, 5)}).\nVisible editable inputs: ${formatEntryList(result.editableInputs)}`;
  }
  if (kind === 'fill') {
    return `${flag} target ${quoted} was not found among visible editable inputs.\nVisible editable inputs: ${formatEntryList(result.editableInputs ?? [])}`;
  }
  return `${flag} target ${quoted} was not found among visible elements.\nVisible targets: ${formatEntryList(result.visibleTargets ?? [])}`;
}

/**
 * Redact fill/type text values before printing step arguments in diagnostic logs.
 * @param {string} name
 * @param {any} arg
 */
export function redactStepArg(name, arg) {
  if (arg === undefined) return '';
  if (name === 'openFill' && arg && typeof arg === 'object') {
    return JSON.stringify({target: arg.target, value: '[redacted]'});
  }
  if ((name === 'fill' || name === 'type') && arg && typeof arg === 'object') {
    return JSON.stringify({...arg, text: '[redacted]'});
  }
  if (name === 'inputText') return JSON.stringify('[redacted]');
  return JSON.stringify(arg);
}

const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Redact submitted fill values from a diagnostic string in a single pass (longest values first).
 * @param {string} text
 * @param {Iterable<string>} values
 */
export function redactFillValues(text, values) {
  const raw = String(text);
  const unique = [...new Set(Array.from(values).filter(v => typeof v === 'string' && v.length > 0))]
    .sort((a, b) => b.length - a.length);
  if (!unique.length) return raw;
  const pattern = new RegExp(unique.map(escapeRegExp).join('|'), 'g');
  return raw.replace(pattern, '[redacted]');
}

/**
 * Ensure a caught step error does not echo submitted fill value(s) in its message.
 * @param {unknown} error
 * @param {string | Iterable<string>} values
 */
export function sanitizeFillError(error, values) {
  const raw = error instanceof Error ? error.message : String(error);
  const list = typeof values === 'string' ? [values] : values;
  const sanitized = redactFillValues(raw, list);
  if (sanitized !== raw) return new Error(sanitized);
  return error instanceof Error ? error : new Error(raw);
}

/**
 * Pick the final `-observe.png` screenshot (or last `.png` fallback) using numeric prefix ordering.
 * @param {string[]} files
 * @returns {string | undefined}
 */
export function selectFinalScreenshot(files) {
  const sorted = files
    .filter(f => f.endsWith('.png'))
    .sort((a, b) => (Number.parseInt(a, 10) - Number.parseInt(b, 10)) || a.localeCompare(b));
  return sorted.findLast(f => f.endsWith('-observe.png')) ?? sorted.at(-1);
}
