import {INTERACTIVE_ROLES} from './open-actions.mts';

// Keep refs only while the same control remains visible. Never recycle a removed ref.
export function semanticTree() {
  let next = 1;
  let previous = new Map();
  const targets = new Map();
  function snapshot({root, viewport, keyboardVisible}, interactive = false, refs = true) {
    const current = new Map();
    targets.clear();
    function visit(node, disabled, parentLabel) {
      const {testId, id} = node;
      const role = node.scrollable ? 'scrollview' : node.role === 'generic' && node.pressable ? 'pressable' : node.role;
      const label = node.name || node.text || node.placeholder;
      const labelSource = node.name ? 'name' : node.text ? 'text' : node.placeholder ? 'placeholder' : undefined;
      const control = INTERACTIVE_ROLES.has(role) || node.pressable || node.scrollable;
      const states = {...node.states};
      delete states.hidden;
      if (disabled) states.disabled = true;
      const descendants = () => (node.children ?? []).flatMap(child => visit(child, states.disabled, control && !node.states?.hidden ? label : parentLabel));
      if (node.states?.hidden) return descendants();
      if (!control && (interactive || (role === 'generic' && !label && !testId) ||
          (role === 'text' && label && label === parentLabel && !testId))) return descendants();
      let ref;
      if (control && refs) {
        const key = JSON.stringify([id, role, testId, label]);
        ref = previous.get(key) ?? '@e' + next++;
        current.set(key, ref);
        targets.set(ref, {...node, states});
      }
      return [{ref, role, label, ...(labelSource ? {labelSource} : {}), testId, states, children: descendants()}];
    }
    const nodes = root.children.flatMap(child => visit(child, false, undefined));
    previous = current;
    return {viewport, keyboardVisible, nodes};
  }
  return {snapshot, targets};
}

function snapshotLines({nodes, keyboardVisible}) {
  const lines = keyboardVisible ? ['Keyboard visible'] : [];
  function print(node, indent) {
    const states = Object.entries(node.states).filter(([k, v]) => v !== false || !['focused', 'disabled'].includes(k)).map(([k, v]) => v === true ? k : k + '=' + v);
    lines.push(indent + [node.ref, node.role, node.label && JSON.stringify(node.label),
      node.testId && '#' + JSON.stringify(node.testId), ...states].filter(Boolean).join(' '));
    for (const child of node.children) print(child, indent + '  ');
  }
  for (const node of nodes) print(node, '');
  return lines;
}

export function formatSnapshot(screen) {
  return snapshotLines(screen).join('\n') || '(no matching elements)';
}

// Compare the same view on both sides, even if the previous command used a different filter.
export function sessionView(screen, interactive) {
  if (!interactive) return screen;
  function controls(node) {
    const children = node.children.flatMap(controls);
    return node.ref ? [{...node, children}] : children;
  }
  return {...screen, nodes: screen.nodes.flatMap(controls)};
}

function uniqueLcsMatches(old, oldStart, oldEnd, current, currentStart, currentEnd) {
  const positions = new Map();
  const seen = new Set();
  for (let i = oldStart; i < oldEnd; i++) {
    if (positions.has(old[i])) return;
    positions.set(old[i], i);
  }
  for (let i = currentStart; i < currentEnd; i++) {
    if (seen.has(current[i])) return;
    seen.add(current[i]);
  }
  const tails: {prior: number, index: number}[] = [];
  const previous = new Map<number, (typeof tails)[number] | undefined>();
  for (let index = currentStart; index < currentEnd; index++) {
    const prior = positions.get(current[index]);
    if (prior === undefined) continue;
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (tails[mid].prior < prior) lo = mid + 1;
      else hi = mid;
    }
    previous.set(index, tails[lo - 1]);
    tails[lo] = {prior, index};
  }
  const matches: {prior: number, index: number}[] = [];
  for (let match = tails.at(-1); match; match = previous.get(match.index)) matches.push(match);
  return matches.reverse();
}

function forwardLcsLengths(old, oldStart, oldEnd, current, currentStart, currentEnd) {
  const width = currentEnd - currentStart;
  let previous = new Array(width + 1).fill(0);
  let row = new Array(width + 1);
  for (let i = oldStart; i < oldEnd; i++) {
    row[0] = 0;
    for (let offset = 1; offset <= width; offset++) {
      row[offset] = old[i] === current[currentStart + offset - 1]
        ? previous[offset - 1] + 1
        : Math.max(previous[offset], row[offset - 1]);
    }
    const completed = row;
    row = previous;
    previous = completed;
  }
  return previous;
}

function reverseLcsLengths(old, oldStart, oldEnd, current, currentStart, currentEnd) {
  const width = currentEnd - currentStart;
  let previous = new Array(width + 1).fill(0);
  let row = new Array(width + 1);
  for (let i = oldEnd - 1; i >= oldStart; i--) {
    row[0] = 0;
    for (let offset = 1; offset <= width; offset++) {
      row[offset] = old[i] === current[currentEnd - offset]
        ? previous[offset - 1] + 1
        : Math.max(previous[offset], row[offset - 1]);
    }
    const completed = row;
    row = previous;
    previous = completed;
  }
  return previous;
}

function hirschbergSplit(old, oldStart, oldEnd, current, currentStart, currentEnd) {
  const middle = oldStart + Math.floor((oldEnd - oldStart) / 2);
  const oldMiddle = Math.min(oldEnd - 1, Math.max(oldStart + 1, middle));
  const width = currentEnd - currentStart;
  const forward = forwardLcsLengths(old, oldStart, oldMiddle, current, currentStart, currentEnd);
  const reverse = reverseLcsLengths(old, oldMiddle, oldEnd, current, currentStart, currentEnd);
  let best = -1, split = 0;
  for (let offset = 0; offset <= width; offset++) {
    const score = forward[offset] + reverse[width - offset];
    if (score >= best) {
      best = score;
      split = offset;
    }
  }
  return {oldMiddle, split};
}

function collectHirschbergMatches(old, oldStart, oldEnd, current, currentStart, currentEnd, matches) {
  const oldLength = oldEnd - oldStart, currentLength = currentEnd - currentStart;
  if (!oldLength || !currentLength) return;
  if (currentLength === 1) {
    for (let i = oldEnd - 1; i >= oldStart; i--) {
      if (old[i] === current[currentStart]) {
        matches.push({prior: i, index: currentStart});
        return;
      }
    }
    return;
  }
  if (oldLength === 1) {
    for (let i = currentStart; i < currentEnd; i++) {
      if (old[oldStart] === current[i]) {
        matches.push({prior: oldStart, index: i});
        return;
      }
    }
    return;
  }
  const {oldMiddle, split} = hirschbergSplit(old, oldStart, oldEnd, current, currentStart, currentEnd);
  const currentMiddle = currentStart + split;
  collectHirschbergMatches(old, oldStart, oldMiddle, current, currentStart, currentMiddle, matches);
  collectHirschbergMatches(old, oldMiddle, oldEnd, current, currentMiddle, currentEnd, matches);
}

export function diffSnapshot(before, after) {
  const old = snapshotLines(before), current = snapshotLines(after);
  // Keep an exact longest common sequence. Unique lines use a sparse LIS, while
  // duplicate-heavy input uses linear-space Hirschberg reconstruction.
  let start = 0, oldEnd = old.length, currentEnd = current.length;
  while (start < oldEnd && start < currentEnd && old[start] === current[start]) start++;
  while (oldEnd > start && currentEnd > start && old[oldEnd - 1] === current[currentEnd - 1]) {
    oldEnd--;
    currentEnd--;
  }
  let matches = uniqueLcsMatches(old, start, oldEnd, current, start, currentEnd);
  if (matches === undefined) {
    matches = [];
    collectHirschbergMatches(old, start, oldEnd, current, start, currentEnd, matches);
  }
  const changes: {type: string, line: string}[] = [];
  let i = start, j = start;
  for (const {prior, index} of [...matches, {prior: oldEnd, index: currentEnd}]) {
    while (i < prior) changes.push({type: 'removed', line: old[i++]});
    while (j < index) changes.push({type: 'added', line: current[j++]});
    i++;
    j++;
  }
  return changes;
}
