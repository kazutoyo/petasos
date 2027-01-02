// Independent reference model for the semantic-session oracle. Nothing in this file imports
// production semantic helpers; production is only given the host trees derived from this state.

export const ITEM_COUNT = 4;
const LABELS = ['Alpha', 'Alpha-one', 'A'];
const ROLES = ['button', 'textbox'];

export function initialState(history) {
  return {
    controls: Array.from({length: ITEM_COUNT}, (_, index) => ({
      id: `node-${index}`,
      role: ROLES[(history.initial.roles >> index) & 1],
      testId: `control-${index}`,
      label: LABELS[(history.initial.labels >> (index * 2)) & 3] ?? 'Alpha',
      missing: Boolean(history.initial.removed & (1 << index)),
      hidden: Boolean(history.initial.hidden & (1 << index)),
      disabled: Boolean(history.initial.disabled & (1 << index)),
    })),
    texts: [...history.initial.texts],
  };
}

export function applyItemAction(state, action) {
  if (action.kind === 'setTexts') {
    state.texts = [...action.texts];
    return state;
  }
  const item = state.controls[action.index % state.controls.length];
  if (!item) return state;
  if (action.kind === 'remove') item.missing = true;
  else if (action.kind === 'reappear') item.missing = false;
  else if (action.kind === 'toggleHidden') item.hidden = !item.hidden;
  else if (action.kind === 'toggleDisabled') item.disabled = !item.disabled;
  else if (action.kind === 'cycleLabel') {
    const at = LABELS.indexOf(item.label);
    item.label = LABELS[(at + 1 + LABELS.length) % LABELS.length];
  }
  return state;
}

export function hostTree(state) {
  return {
    root: {
      id: 'root', role: 'generic', states: {},
      children: [
        ...state.controls.filter(item => !item.missing).map(item => ({
          id: item.id,
          role: item.role,
          testId: item.testId,
          name: item.label,
          states: {disabled: item.disabled, hidden: item.hidden},
          children: [],
        })),
        ...state.texts.map((label, index) => ({
          id: `text-${index}`,
          role: 'text',
          text: label,
          states: {},
          children: [],
        })),
      ],
    },
    viewport: {width: 390, height: 844},
    keyboardVisible: false,
  };
}

function controlKey(item) {
  return JSON.stringify([item.id, item.role, item.testId, item.label]);
}

function referenceAllocator() {
  return {previous: new Map(), next: 1};
}

function projectState(state, allocator) {
  const current = new Map();
  const nodes = [];
  for (const item of state.controls) {
    if (item.missing || item.hidden) continue;
    const key = controlKey(item);
    let ref = allocator.previous.get(key);
    if (ref === undefined) ref = '@e' + allocator.next++;
    current.set(key, ref);
    nodes.push({
      ref,
      role: item.role,
      label: item.label,
      testId: item.testId,
      states: {disabled: item.disabled},
      children: [],
    });
  }
  for (const label of state.texts) {
    nodes.push({ref: null, role: 'text', label, testId: null, states: {}, children: []});
  }
  allocator.previous = current;
  return {
    viewport: {width: 390, height: 844},
    keyboardVisible: false,
    nodes,
  };
}

function stateToken(parts) {
  return parts.filter(Boolean).join(' ');
}

export function formatNodeLine(node, indent = '') {
  const states = Object.entries(node.states).map(([key, value]) => {
    if (value === false && ['focused', 'disabled'].includes(key)) return undefined;
    return value === true ? key : `${key}=${value}`;
  });
  return indent + stateToken([
    node.ref ?? undefined,
    node.role,
    node.label == null ? undefined : JSON.stringify(node.label),
    node.testId == null ? undefined : '#' + JSON.stringify(node.testId),
    ...states,
  ]);
}

export function snapshotLines(screen) {
  const lines = screen.keyboardVisible ? ['Keyboard visible'] : [];
  function visit(node, indent) {
    lines.push(formatNodeLine(node, indent));
    for (const child of node.children ?? []) visit(child, indent + '  ');
  }
  for (const node of screen.nodes) visit(node, '');
  return lines;
}

export function expectedSemanticSteps(history) {
  const state = initialState(history);
  const allocator = referenceAllocator();
  const steps = [];
  const project = () => {
    const screen = projectState(state, allocator);
    return {screen, lines: snapshotLines(screen)};
  };
  steps.push(project());
  for (const action of history.actions) {
    applyItemAction(state, action);
    steps.push(project());
  }
  return steps;
}

export function semanticReach(history) {
  const state = initialState(history);
  const reached = new Set();
  if (state.controls.some(item => item.hidden && !item.missing)) reached.add('hidden-control');
  if (state.controls.some(item => item.missing)) reached.add('removal');
  for (const action of history.actions) {
    if (action.kind === 'setTexts') {
      if (JSON.stringify(state.texts) !== JSON.stringify(action.texts)) reached.add('text-change');
      applyItemAction(state, action);
      continue;
    }
    const item = state.controls[action.index % state.controls.length];
    if (action.kind === 'remove' && !item.missing) reached.add('removal');
    if (action.kind === 'reappear' && item.missing) reached.add('reappearance');
    if (action.kind === 'toggleHidden') reached.add('hidden-control');
    if (action.kind === 'toggleDisabled') reached.add('disabled-change');
    if (action.kind === 'cycleLabel') reached.add('identity-change');
    applyItemAction(state, action);
  }
  return [...reached].sort();
}

export function canonicalSemanticScreen(screen) {
  const node = item => ({
    ref: item.ref ?? null,
    role: item.role ?? null,
    label: item.label ?? null,
    testId: item.testId ?? null,
    states: Object.fromEntries(Object.entries(item.states ?? {}).sort(([a], [b]) => a < b ? -1 : 1)),
    children: (item.children ?? []).map(node),
  });
  return {
    viewport: screen.viewport ?? null,
    keyboardVisible: screen.keyboardVisible === true,
    nodes: (screen.nodes ?? []).map(node),
  };
}

function countLines(lines) {
  const counts = new Map();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
}

function sameCounts(a, b) {
  if (a.size !== b.size) return false;
  for (const [key, count] of a) if (b.get(key) !== count) return false;
  return true;
}

function subtractCounts(lines, removed) {
  const counts = countLines(lines);
  for (const line of removed) {
    const count = counts.get(line) ?? 0;
    if (count === 0) return null;
    if (count === 1) counts.delete(line);
    else counts.set(line, count - 1);
  }
  return counts;
}

function addCounts(counts, added) {
  const result = new Map(counts);
  for (const line of added) result.set(line, (result.get(line) ?? 0) + 1);
  return result;
}

function lcsLength(before, after) {
  const widths = Array.from({length: before.length + 1}, () => Array(after.length + 1).fill(0));
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      widths[i][j] = before[i] === after[j]
        ? widths[i + 1][j + 1] + 1
        : Math.max(widths[i + 1][j], widths[i][j + 1]);
    }
  }
  return widths[0][0];
}

function subsequences(lines) {
  const result = [];
  const total = 1 << lines.length;
  for (let mask = 0; mask < total; mask++) {
    const sequence = [];
    for (let index = 0; index < lines.length; index++) if (mask & (1 << index)) sequence.push(lines[index]);
    result.push(sequence);
  }
  return result;
}

function keptMatchingExists(before, after, keptCounts) {
  const beforeSequences = subsequences(before).filter(sequence => sameCounts(countLines(sequence), keptCounts));
  if (!beforeSequences.length) return false;
  const afterSequences = new Set(subsequences(after).map(sequence => JSON.stringify(sequence)));
  return beforeSequences.some(sequence => afterSequences.has(JSON.stringify(sequence)));
}

// A diff is valid when the lines it keeps are one longest in-order common sequence.
// This judges the semantic contract without copying the production dynamic-programming implementation.
export function validateDiff(beforeLines, afterLines, changes) {
  if (!Array.isArray(changes)) return {ok: false, reason: 'changes is not an array'};
  for (const change of changes) {
    if (!change || typeof change !== 'object' || (change.type !== 'added' && change.type !== 'removed') || typeof change.line !== 'string') {
      return {ok: false, reason: 'a change is not typed line data'};
    }
  }
  const removed = changes.filter(change => change.type === 'removed').map(change => change.line);
  const added = changes.filter(change => change.type === 'added').map(change => change.line);
  const keptBefore = subtractCounts(beforeLines, removed);
  if (!keptBefore) return {ok: false, reason: 'a removed line was not present before'};
  const keptAfter = subtractCounts(afterLines, added);
  if (!keptAfter) return {ok: false, reason: 'an added line was not present after'};
  if (!sameCounts(keptBefore, keptAfter)) return {ok: false, reason: 'removed and added lines do not transform the before multiset into the after multiset'};
  const reconstructed = addCounts(keptBefore, added);
  if (!sameCounts(reconstructed, countLines(afterLines))) return {ok: false, reason: 'the changed multiset is not the after multiset'};
  const keptCount = [...keptBefore.values()].reduce((sum, count) => sum + count, 0);
  const longest = lcsLength(beforeLines, afterLines);
  if (keptCount !== longest) return {ok: false, reason: `the diff keeps ${keptCount} line(s), not a longest common sequence of ${longest}`};
  if (!keptMatchingExists(beforeLines, afterLines, keptBefore)) return {ok: false, reason: 'the kept lines cannot be paired in order'};
  return {ok: true};
}
