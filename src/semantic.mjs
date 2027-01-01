import {INTERACTIVE_ROLES} from './open-actions.mjs';

// Keep refs only while the same control remains visible. Never recycle a removed ref.
export function semanticTree() {
  let next = 1;
  let previous = new Map();
  const targets = new Map();
  function snapshot({root, viewport, keyboardVisible}, interactive = false, refs = true) {
    const current = new Map();
    targets.clear();
    function visit(node, disabled, parentLabel) {
      if (node.states?.hidden) return [];
      const {testId, id} = node;
      const role = node.scrollable ? 'scrollview' : node.role === 'generic' && node.pressable ? 'pressable' : node.role;
      const label = node.name || node.text || node.placeholder;
      const labelSource = node.name ? 'name' : node.text ? 'text' : node.placeholder ? 'placeholder' : undefined;
      const control = INTERACTIVE_ROLES.has(role) || node.pressable || node.scrollable;
      const states = {...node.states};
      delete states.hidden;
      if (disabled) states.disabled = true;
      const descendants = () => (node.children ?? []).flatMap(child => visit(child, states.disabled, control ? label : parentLabel));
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

export function diffSnapshot(before, after) {
  const old = snapshotLines(before), current = snapshotLines(after);
  // Pair equal lines by occurrence, then keep the longest sequence still in order.
  // This bounds memory on long lists and represents moves as removal + insertion.
  const positions = new Map();
  for (let i = old.length - 1; i >= 0; i--) {
    if (!positions.has(old[i])) positions.set(old[i], []);
    positions.get(old[i]).push(i);
  }
  const tails = [], previous = new Map();
  for (const [index, line] of current.entries()) {
    const prior = positions.get(line)?.pop();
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
  const matches = [];
  for (let match = tails.at(-1); match; match = previous.get(match.index)) matches.push(match);
  const changes = [];
  let i = 0, j = 0;
  for (const {prior, index} of [...matches.reverse(), {prior: old.length, index: current.length}]) {
    while (i < prior) changes.push({type: 'removed', line: old[i++]});
    while (j < index) changes.push({type: 'added', line: current[j++]});
    i++;
    j++;
  }
  return changes;
}
