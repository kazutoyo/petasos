// Target resolution, CLI parsing, log redaction, and secure temp-file handoff for `petasos open` actions.
import {chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

export type OpenAction = {kind: 'fill', target: string, value: string} | {kind: 'tap', target: string};
type SemanticTreeNode = {
  id: string,
  role?: string,
  name?: string,
  text?: string,
  testId?: string,
  placeholder?: string,
  value?: string,
  rect?: {x: number, y: number, width: number, height: number},
  states?: {hidden?: boolean, disabled?: boolean, focused?: boolean, secure?: boolean},
  children?: SemanticTreeNode[],
};
type TreeEntry = {node: SemanticTreeNode, ancestors: TreeEntry[], disabled: boolean, hidden: boolean};

const INPUT_ROLES = new Set(['textbox', 'searchbox']);
export const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'tab', 'menuitem', 'switch', 'checkbox', 'radio', 'combobox', 'textbox', 'searchbox',
]);

const OPEN_FLAGS = ['--semantic', '--interactive', '-i', '--allow-mismatch', '--json'];
const OPEN_VALUES = ['--output', '--session', '--contracts', '--platform', '--device', '--color-scheme', '--clock', '--initial-props', '--modules'];

/** Parse arguments for `petasos open`, preserving `--fill` and `--tap` in exact invocation order. */
export function parseOpenArgs(args: string[]): {rest: string[], actions: OpenAction[], [key: string]: any} {
  const found: {rest: string[], actions: OpenAction[], [key: string]: any} = {rest: [], actions: []};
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

/** Write open actions to a mode-0600 file inside a mode-0700 temporary directory. */
export function createOpenActionsFile(actions: OpenAction[]): {file: string, dir: string, cleanup: () => void} {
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

/** Read and immediately unlink the temporary actions handoff file. */
export function consumeOpenActionsFile(file: string | undefined): OpenAction[] {
  if (!file) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(parsed)) throw new Error('Invalid open actions payload');
    return parsed;
  } finally {
    rmSync(file, {force: true});
  }
}

export function isInputNode(node: SemanticTreeNode) {
  return typeof node.role === 'string' && INPUT_ROLES.has(node.role);
}

function matchesTarget(node: SemanticTreeNode, target: string, allowPlaceholder = false) {
  if (node.testId === target) return true;
  if (node.text === target) return true;
  if (node.name === target) return true;
  if (allowPlaceholder && isInputNode(node) && node.placeholder === target) return true;
  return false;
}

function collectEntries(root: SemanticTreeNode): TreeEntry[] {
  const entries: TreeEntry[] = [];
  function visit(node: SemanticTreeNode, ancestors: TreeEntry[], ancestorDisabled: boolean) {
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
 */
function pickChainTarget(chain: TreeEntry[], target: string): TreeEntry {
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

function isInteractiveEntry(entry: TreeEntry) {
  return typeof entry.node.role === 'string' && INTERACTIVE_ROLES.has(entry.node.role);
}

/**
 * Collapse ancestor-descendant chains (such as nested Pressable -> Text) and repeated matching
 * text children under the same interactive ancestor into distinct logical targets, while
 * preserving genuinely separate targets (including sibling buttons under a non-interactive container).
 */
function collapseNestedMatches(matches: TreeEntry[], target: string): TreeEntry[] {
  if (matches.length <= 1) return matches;
  const matchSet = new Set(matches);
  const leaves = matches.filter(m => !matches.some(other => other !== m && other.ancestors.includes(m)));
  if (leaves.length === 1) {
    const leaf = leaves[0];
    const chain = [...leaf.ancestors.filter(a => matchSet.has(a)), leaf];
    return [pickChainTarget(chain, target)];
  }
  const resolved: TreeEntry[] = [];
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

export function describeEntry(entry: TreeEntry) {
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

/** Resolve an exact visible target for `--tap` or `--fill`. */
export function resolveOpenTarget(root: SemanticTreeNode, target: string, {kind}: {kind: 'tap' | 'fill'}) {
  const entries = collectEntries(root);
  const visible = entries.filter(e => !e.hidden);
  if (kind === 'fill') {
    const editableInputs = visible.filter(e => isInputNode(e.node) && !e.disabled);
    const matchedEditable = collapseNestedMatches(editableInputs.filter(e => matchesTarget(e.node, target, true)), target);
    if (matchedEditable.length === 1) return {status: ('ok' as const), entry: matchedEditable[0]};
    if (matchedEditable.length > 1) return {status: ('ambiguous' as const), candidates: matchedEditable};
    const matchedDisabled = collapseNestedMatches(
      visible.filter(e => isInputNode(e.node) && e.disabled && matchesTarget(e.node, target, true)),
      target,
    );
    if (matchedDisabled.length) return {status: ('not-editable' as const), candidates: matchedDisabled, editableInputs};
    const matchedOther = collapseNestedMatches(
      visible.filter(e => !isInputNode(e.node) && matchesTarget(e.node, target)),
      target,
    );
    if (matchedOther.length) return {status: ('not-input' as const), candidates: matchedOther, editableInputs};
    return {status: ('missing' as const), editableInputs};
  }
  const matched = collapseNestedMatches(visible.filter(e => matchesTarget(e.node, target)), target);
  if (matched.length === 1) return {status: ('ok' as const), entry: matched[0]};
  if (matched.length > 1) return {status: ('ambiguous' as const), candidates: matched};
  const visibleTargets = visible.filter(e =>
    e.node.testId != null || e.node.text != null || e.node.name != null);
  return {status: ('missing' as const), visibleTargets};
}

function formatEntryList(list: TreeEntry[], limit: number = 12) {
  if (!list.length) return 'none';
  const shown = list.slice(0, limit).map(describeEntry).join(', ');
  return list.length > limit ? `${shown}, ... (+${list.length - limit} more)` : shown;
}

/** Format a helpful, fill-value-free diagnostic error for a failed target resolution. */
export function formatOpenTargetError(result: ReturnType<typeof resolveOpenTarget>, target: string, kind: 'tap' | 'fill') {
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

/** Redact fill/type text values before printing step arguments in diagnostic logs. */
export function redactStepArg(name: string, arg: any) {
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

/** Redact submitted fill values from a diagnostic string in a single pass (longest values first). */
export function redactFillValues(text: string, values: Iterable<string>) {
  const raw = String(text);
  const unique = [...new Set(Array.from(values).filter(v => typeof v === 'string' && v.length > 0))]
    .sort((a, b) => b.length - a.length);
  if (!unique.length) return raw;
  const pattern = new RegExp(unique.map(escapeRegExp).join('|'), 'g');
  return raw.replace(pattern, '[redacted]');
}

/** Ensure a caught step error does not echo submitted fill value(s) in its message. */
export function sanitizeFillError(error: unknown, values: string | Iterable<string>) {
  const raw = error instanceof Error ? error.message : String(error);
  const list = typeof values === 'string' ? [values] : values;
  const sanitized = redactFillValues(raw, list);
  if (sanitized !== raw) return new Error(sanitized);
  return error instanceof Error ? error : new Error(raw);
}

/** Pick the final `-observe.png` screenshot (or last `.png` fallback) using numeric prefix ordering. */
export function selectFinalScreenshot(files: string[]): string | undefined {
  const sorted = files
    .filter(f => f.endsWith('.png'))
    .sort((a, b) => (Number.parseInt(a, 10) - Number.parseInt(b, 10)) || a.localeCompare(b));
  return sorted.findLast(f => f.endsWith('-observe.png')) ?? sorted.at(-1);
}
