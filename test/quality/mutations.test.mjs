import {describe, expect, it} from 'vitest';
import {activity, clockSession, parseClockTime, parseDuration} from '../../src/session-clock.mjs';
import {diffSnapshot, formatSnapshot, semanticTree, sessionView} from '../../src/semantic.mjs';

const MAX_WALL_MS = 8_640_000_000_000_000;
const CLOCK_USAGE = 'Expected clock [status], clock freeze, clock resume, clock set <ISO|ms>, or clock skip <duration>';

function thrown(callback) {
  try {
    callback();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the callback to throw');
}

async function rejected(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the promise to reject');
}

function control(id, label, properties = {}) {
  return {id, role: 'button', name: label, states: {}, children: [], ...properties};
}

function text(id, label, properties = {}) {
  return {id, role: 'text', text: label, states: {}, children: [], ...properties};
}

function host(children, properties = {}) {
  return {
    root: {id: 'root', role: 'generic', states: {}, children},
    viewport: {width: 390, height: 844},
    keyboardVisible: false,
    ...properties,
  };
}

function flatten(nodes, output = []) {
  for (const node of nodes) {
    output.push(node);
    flatten(node.children ?? [], output);
  }
  return output;
}

function semanticNode(node) {
  return {role: 'text', states: {}, children: [], ...node};
}

function rows(labels) {
  return {
    keyboardVisible: false,
    nodes: labels.map(label => semanticNode({label})),
  };
}

describe('session clock parsing', () => {
  it('parses every duration unit exactly', () => {
    expect(parseDuration('7ms')).toBe(7);
    expect(parseDuration('2s')).toBe(2_000);
    expect(parseDuration('3m')).toBe(180_000);
    expect(parseDuration('1.5h')).toBe(5_400_000);
    expect(parseDuration('2d')).toBe(172_800_000);
    expect(parseDuration('7w')).toBe(4_233_600_000);
  });

  it('treats a missing unit as milliseconds and trims surrounding whitespace', () => {
    expect(parseDuration('250')).toBe(250);
    expect(parseDuration('  42s  ')).toBe(42_000);
  });

  it('accepts decimal forms and rounds only after unit conversion', () => {
    expect(parseDuration('.5s')).toBe(500);
    expect(parseDuration('.75s')).toBe(750);
    expect(parseDuration('1.5ms')).toBe(2);
    expect(parseDuration('0.4ms')).toBe(0);
    expect(parseDuration('0.5ms')).toBe(1);
    expect(parseDuration('0.0004s')).toBe(0);
    expect(parseDuration('0.0005s')).toBe(1);
  });

  it('accepts the exact Date range boundary and rejects values just beyond it', () => {
    expect(parseDuration(String(MAX_WALL_MS))).toBe(MAX_WALL_MS);
    expect(() => parseDuration(String(MAX_WALL_MS + 1))).toThrow(/outside the range/);
    expect(() => parseDuration('9'.repeat(400))).toThrow(/outside the range/);
  });

  it.each(['', ' ', 'ms', 'x1ms', '-1ms', '+1ms', '1x', '1.', '.', '1e3', 'NaN', 'Infinity'])(
    'rejects invalid duration %j',
    value => {
      expect(() => parseDuration(value)).toThrow(/Expected a duration/);
    },
  );

  it('rejects nullish durations rather than treating them as zero', () => {
    expect(() => parseDuration(null)).toThrow(/Expected a duration/);
    expect(() => parseDuration(undefined)).toThrow(/Expected a duration/);
  });

  it('uses the exact duration and range diagnostics', () => {
    expect(thrown(() => parseDuration('tomorrow')).message).toBe(
      'Expected a duration such as 500ms, 10s, 5m, 2h or 7d. ' + CLOCK_USAGE,
    );
    expect(thrown(() => parseDuration(String(MAX_WALL_MS + 1))).message).toBe(
      'Duration is outside the range of Date. ' + CLOCK_USAGE,
    );
  });

  it('parses ISO times and epoch milliseconds', () => {
    expect(parseClockTime('2030-01-02')).toBe(Date.UTC(2030, 0, 2));
    expect(parseClockTime('2030-01-02T03:04:05.000Z')).toBe(1_893_553_445_000);
    expect(parseClockTime('1970-01-01T00:00:00.001Z')).toBe(1);
    expect(parseClockTime('1893553445000')).toBe(1_893_553_445_000);
  });

  it('parses signed and fractional epoch values without rounding them', () => {
    expect(parseClockTime('0')).toBe(0);
    expect(parseClockTime('-42')).toBe(-42);
    expect(parseClockTime('+1.5')).toBe(1.5);
    expect(parseClockTime('  12.25  ')).toBe(12.25);
  });

  it('accepts both Date range boundaries and rejects values outside them', () => {
    expect(parseClockTime(String(MAX_WALL_MS))).toBe(MAX_WALL_MS);
    expect(parseClockTime(String(-MAX_WALL_MS))).toBe(-MAX_WALL_MS);
    expect(() => parseClockTime(String(MAX_WALL_MS + 1))).toThrow(/valid ISO-8601/);
    expect(() => parseClockTime(String(-MAX_WALL_MS - 1))).toThrow(/valid ISO-8601/);
  });

  it.each(['not a date', '1x', 'x1', 'NaN'])('rejects invalid clock time %j', value => {
    expect(() => parseClockTime(value)).toThrow(/ISO-8601|epoch milliseconds/);
  });

  it('uses distinct exact diagnostics for empty, nullish and invalid clock times', () => {
    expect(thrown(() => parseClockTime('')).message).toBe(
      'Expected an ISO-8601 time or epoch milliseconds. ' + CLOCK_USAGE,
    );
    expect(thrown(() => parseClockTime('   ')).message).toBe(
      'Expected an ISO-8601 time or epoch milliseconds. ' + CLOCK_USAGE,
    );
    expect(thrown(() => parseClockTime(null)).message).toBe(
      'Expected an ISO-8601 time or epoch milliseconds. ' + CLOCK_USAGE,
    );
    expect(thrown(() => parseClockTime('not a date')).message).toBe(
      'Expected a valid ISO-8601 time or epoch milliseconds. ' + CLOCK_USAGE,
    );
  });
});

describe('clockSession', () => {
  it('defaults to status and sends no-argument actions exactly once', async () => {
    const calls = [];
    const call = async (name, payload) => {
      calls.push([name, payload]);
      return {frozen: false};
    };

    await clockSession(undefined, call);
    await clockSession({args: []}, call);
    await clockSession({args: ['status']}, call);
    await clockSession({args: ['freeze']}, call);
    await clockSession({args: ['resume']}, call);

    expect(calls).toEqual([
      ['clock', {action: 'status'}],
      ['clock', {action: 'status'}],
      ['clock', {action: 'status'}],
      ['clock', {action: 'freeze'}],
      ['clock', {action: 'resume'}],
    ]);
  });

  it('parses set and skip arguments into exact host payloads', async () => {
    const calls = [];
    const call = async (name, payload) => {
      calls.push([name, payload]);
      return {frozen: true};
    };

    await clockSession({args: ['set', '2030-01-02T03:04:05.000Z']}, call);
    await clockSession({args: ['skip', '1.5h']}, call);

    expect(calls).toEqual([
      ['clock', {action: 'set', at: 1_893_553_445_000}],
      ['clock', {action: 'skip', ms: 5_400_000}],
    ]);
  });

  it('rejects missing and extra action arguments', async () => {
    const call = async () => ({frozen: false});
    await expect(clockSession({args: ['set']}, call)).rejects.toThrow(/clock set takes one time/);
    await expect(clockSession({args: ['set', '0', 'extra']}, call)).rejects.toThrow(/clock set takes one time/);
    await expect(clockSession({args: ['skip']}, call)).rejects.toThrow(/clock skip takes one duration/);
    await expect(clockSession({args: ['skip', '1s', 'extra']}, call)).rejects.toThrow(/clock skip takes one duration/);
    await expect(clockSession({args: ['freeze', 'extra']}, call)).rejects.toThrow(/clock freeze takes no arguments/);
    await expect(clockSession({args: ['status', 'extra']}, call)).rejects.toThrow(/clock status takes no arguments/);
    await expect(clockSession({args: ['resume', 'extra']}, call)).rejects.toThrow(/clock resume takes no arguments/);
  });

  it('rejects malformed request args and unknown actions', async () => {
    const call = async () => ({frozen: false});
    expect((await rejected(clockSession({args: 'status'}, call))).message).toBe(CLOCK_USAGE);
    expect((await rejected(clockSession({args: ['status', 1]}, call))).message).toBe(CLOCK_USAGE);
    expect((await rejected(clockSession({args: [null]}, call))).message).toBe(CLOCK_USAGE);
    expect((await rejected(clockSession({args: ['restart']}, call))).message).toBe(
      'Unknown clock action "restart". ' + CLOCK_USAGE,
    );
  });

  it('requires a plain object host result and returns a deep JSON copy', async () => {
    const nested = {items: [1, {two: 2}], dropped: undefined};
    const result = {wallMs: 1, nested};
    const returned = await clockSession({args: ['status']}, async () => result);

    expect(returned).toEqual({wallMs: 1, nested: {items: [1, {two: 2}]}});
    expect(returned).not.toBe(result);
    expect(returned.nested).not.toBe(nested);
    expect(returned.nested.items).not.toBe(nested.items);

    for (const invalid of [null, undefined, [], 'status', 0]) {
      await expect(clockSession({args: ['status']}, async () => invalid)).rejects.toThrow(/no clock status/);
    }
  });
});

describe('activity', () => {
  function state({moving = 0, other = 0, delayedJobs = 0, nativeQueue = 0} = {}) {
    return {
      animations: {moving: {count: moving}, other: {status: 'observed', count: other}},
      timers: {delayedJobs: {count: delayedJobs}, nativeQueue: {status: 'observed', count: nativeQueue}},
    };
  }

  it('asks the host for activity and is idle only when no observed work is positive', async () => {
    const calls = [];
    const call = async name => {
      calls.push(name);
      return state();
    };
    expect((await activity(call)).busy).toBe(false);
    expect(calls).toEqual(['activity']);
    expect((await activity(async () => state({moving: 1}))).busy).toBe(true);
    expect((await activity(async () => state({other: 1}))).busy).toBe(true);
    expect((await activity(async () => state({delayedJobs: 1}))).busy).toBe(true);
    expect((await activity(async () => state({nativeQueue: 1}))).busy).toBe(true);
    expect((await activity(async () => state({moving: 0.25}))).busy).toBe(true);
    expect((await activity(async () => state({other: 0.25}))).busy).toBe(true);
    expect((await activity(async () => state({nativeQueue: 0.25}))).busy).toBe(true);
  });

  it('treats non-finite, negative and non-numeric counts as zero', async () => {
    for (const count of [-1, Number.NaN, Number.POSITIVE_INFINITY, '2', null, undefined]) {
      expect((await activity(async () => state({moving: count}))).busy).toBe(false);
      expect((await activity(async () => state({other: count}))).busy).toBe(false);
      expect((await activity(async () => state({delayedJobs: count}))).busy).toBe(false);
      expect((await activity(async () => state({nativeQueue: count}))).busy).toBe(false);
    }
    expect((await activity(async () => state({moving: -2, delayedJobs: 1}))).busy).toBe(true);
    expect((await activity(async () => state({moving: 1, delayedJobs: -2}))).busy).toBe(true);
    expect((await activity(async () => state({other: -2, nativeQueue: 1}))).busy).toBe(true);
    expect((await activity(async () => state({other: 1, nativeQueue: -2}))).busy).toBe(true);
  });

  it('uses imminentCount over count when provided so distant timers and intervals do not block idle', async () => {
    const withCounts = ({count, imminentCount, intervalCount = 0}) => ({
      animations: {moving: {count: 0}, other: {status: 'observed', count: 0}},
      timers: {delayedJobs: {count: 0}, nativeQueue: {status: 'observed', count, imminentCount, intervalCount}},
    });
    expect((await activity(async () => withCounts({count: 3, imminentCount: 0, intervalCount: 2}))).busy).toBe(false);
    expect((await activity(async () => withCounts({count: 3, imminentCount: 1, intervalCount: 2}))).busy).toBe(true);
    expect((await activity(async () => withCounts({count: 3, imminentCount: 0.25}))).busy).toBe(true);
    expect((await activity(async () => withCounts({count: 3, imminentCount: -1}))).busy).toBe(false);
    expect((await activity(async () => withCounts({count: 3, imminentCount: Number.NaN}))).busy).toBe(false);
  });

  it('preserves the host state and tolerates missing nested counters', async () => {
    const original = {timers: {delayedJobs: {count: 2}}, extra: true};
    const result = await activity(async () => original);
    expect(result).toEqual({...original, busy: true});
    expect(result.timers).toBe(original.timers);
    expect((await activity(async () => ({}))).busy).toBe(false);
    expect((await activity(async () => ({animations: {}, timers: {}}))).busy).toBe(false);
    expect((await activity(async () => ({animations: {moving: {}, other: {}}, timers: {delayedJobs: {}, nativeQueue: {}}}))).busy).toBe(false);
    expect((await activity(async () => ({
      animations: {moving: {count: 0}, other: {status: 'unknown', count: null}},
      timers: {delayedJobs: {count: 0}, nativeQueue: {status: 'unknown', count: null}},
    }))).busy).toBe(false);

    for (const invalid of [null, undefined, [], 'activity', 0]) {
      await expect(activity(async () => invalid)).rejects.toThrow(/no activity state/);
    }
  });
});

describe('semantic refs', () => {
  it('keeps a ref stable when state or position changes but identity keys do not', () => {
    const tree = semanticTree();
    const first = tree.snapshot(host([control('save-node', 'Save', {testId: 'save'})]));
    expect(first.nodes[0].ref).toBe('@e1');

    const moved = control('save-node', 'Save', {testId: 'save', states: {disabled: true}});
    const second = tree.snapshot(host([text('title', 'Title'), moved]));
    expect(second.nodes[1].ref).toBe('@e1');
  });

  it('assigns a new ref when any identity key changes', () => {
    for (const change of [
      node => ({...node, id: 'other-node'}),
      node => ({...node, role: 'link'}),
      node => ({...node, testId: 'other-test'}),
      node => ({...node, name: 'Other'}),
    ]) {
      const tree = semanticTree();
      const original = control('save-node', 'Save', {testId: 'save'});
      expect(tree.snapshot(host([original])).nodes[0].ref).toBe('@e1');
      expect(tree.snapshot(host([change(original)])).nodes[0].ref).toBe('@e2');
    }
  });

  it('never recycles a removed ref, even when the same control later returns', () => {
    const tree = semanticTree();
    expect(tree.snapshot(host([control('a', 'A')])).nodes[0].ref).toBe('@e1');
    expect(tree.snapshot(host([control('b', 'B')])).nodes[0].ref).toBe('@e2');
    expect(tree.snapshot(host([control('a', 'A')])).nodes[0].ref).toBe('@e3');
  });

  it('does not allocate refs or targets when refs are disabled', () => {
    const tree = semanticTree();
    expect(tree.snapshot(host([control('save', 'Save')])).nodes[0].ref).toBe('@e1');
    expect(tree.targets.size).toBe(1);

    const snapshot = tree.snapshot(host([control('save', 'Save')]), false, false);
    expect(snapshot.nodes[0].ref).toBeUndefined();
    expect(tree.targets.size).toBe(0);
  });

  it('targets contain the original control with inherited state but without hidden state', () => {
    const tree = semanticTree();
    const button = control('save', 'Save', {states: {hidden: false, disabled: false}});
    const snapshot = tree.snapshot(host([button]));
    const target = tree.targets.get('@e1');

    expect(snapshot.nodes[0].states).toEqual({disabled: false});
    expect(target).toMatchObject({id: 'save', states: {disabled: false}});
    expect(target.states).not.toHaveProperty('hidden');
  });

  it('omits hidden nodes and propagates disabled state to descendants', () => {
    const child = text('child', 'Child detail', {testId: 'child'});
    const parent = control('parent', 'Parent', {
      states: {disabled: true},
      children: [child, text('hidden', 'Hidden', {states: {hidden: true}})],
    });
    const snapshot = semanticTree().snapshot(host([parent]));
    const all = flatten(snapshot.nodes);

    expect(all.map(node => node.label)).toEqual(['Parent', 'Child detail']);
    expect(all[1].states.disabled).toBe(true);
  });

  it('accepts controls without states and omits their repeated text', () => {
    const button = {id: 'save', role: 'button', name: 'Save', children: [text('caption', 'Save')]};
    const {nodes} = semanticTree().snapshot(host([button]));
    expect(nodes).toMatchObject([{label: 'Save', children: []}]);
  });

  it('keeps independently visible children of a hidden scroll container without leaking hidden descendants', () => {
    const tree = semanticTree();
    const container = {
      id: 'scroll',
      role: 'generic',
      scrollable: true,
      name: 'Visible copy',
      states: {hidden: true, disabled: true},
      children: [
        control('visible-input', 'Visible input', {testId: 'visible-input'}),
        text('visible-copy', 'Visible copy'),
        control('covered-action', 'Covered action', {
          states: {hidden: true},
          children: [text('covered-copy', 'Covered copy', {states: {hidden: true}})],
        }),
      ],
    };

    const snapshot = tree.snapshot(host([container]));
    const all = flatten(snapshot.nodes);

    expect(all.map(node => node.label)).toEqual(['Visible input', 'Visible copy']);
    expect(snapshot.nodes[0]).toMatchObject({ref: '@e1', testId: 'visible-input'});
    expect(snapshot.nodes[0].states.disabled).toBe(true);
    expect(tree.targets.get('@e1').states).toMatchObject({disabled: true});
    expect(tree.targets.get('@e1').states).not.toHaveProperty('hidden');
  });

  it('normalizes pressable generics and scrollables to control roles', () => {
    const pressable = {id: 'press', role: 'generic', pressable: true, name: 'Press', states: {}, children: []};
    const scrollable = {id: 'scroll', role: 'generic', scrollable: true, states: {}, children: []};
    const pressableLink = {id: 'link', role: 'link', pressable: true, name: 'Link', states: {}, children: []};
    const snapshot = semanticTree().snapshot(host([pressable, scrollable, pressableLink]));

    expect(snapshot.nodes[0]).toMatchObject({ref: '@e1', role: 'pressable'});
    expect(snapshot.nodes[1]).toMatchObject({ref: '@e2', role: 'scrollview'});
    expect(snapshot.nodes[2]).toMatchObject({ref: '@e3', role: 'link'});
  });

  it('omits structural generics while promoting their control descendants', () => {
    const wrapper = {
      id: 'wrapper',
      role: 'generic',
      states: {},
      children: [control('inside', 'Inside')],
    };
    const snapshot = semanticTree().snapshot(host([wrapper]));

    expect(snapshot.nodes).toHaveLength(1);
    expect(snapshot.nodes[0]).toMatchObject({ref: '@e1', label: 'Inside'});
  });

  it('retains identifiable or labeled non-controls in full snapshots', () => {
    const labeled = {id: 'group', role: 'generic', name: 'Group', states: {}, children: []};
    const identified = {id: 'group-id', role: 'generic', testId: 'group', states: {}, children: []};
    const snapshot = semanticTree().snapshot(host([labeled, identified, text('copy', 'Copy')]));

    expect(snapshot.nodes.map(node => [node.role, node.label, node.testId])).toEqual([
      ['generic', 'Group', undefined],
      ['generic', undefined, 'group'],
      ['text', 'Copy', undefined],
    ]);
  });

  it('interactive snapshots omit non-controls but keep controls nested under them', () => {
    const wrapper = {
      id: 'wrapper',
      role: 'generic',
      testId: 'wrapper',
      states: {},
      children: [control('inside', 'Inside')],
    };
    const snapshot = semanticTree().snapshot(host([wrapper, text('copy', 'Copy')]), true);

    expect(snapshot.nodes).toHaveLength(1);
    expect(snapshot.nodes[0]).toMatchObject({ref: '@e1', label: 'Inside'});
  });

  it('suppresses duplicate child text only when it has no testId', () => {
    const button = control('save', 'Save', {
      children: [
        text('duplicate', 'Save'),
        text('duplicate-id', 'Save', {testId: 'save-text'}),
        text('detail', 'Detail'),
      ],
    });
    const snapshot = semanticTree().snapshot(host([button]));
    const children = snapshot.nodes[0].children;

    expect(children.map(node => [node.label, node.testId])).toEqual([
      ['Save', 'save-text'],
      ['Detail', undefined],
    ]);
  });

  it('propagates a control label through structural wrappers for duplicate suppression', () => {
    const button = control('save', 'Save', {
      children: [{
        id: 'wrapper',
        role: 'generic',
        states: {},
        children: [text('nested-duplicate', 'Save')],
      }],
    });
    const snapshot = semanticTree().snapshot(host([button]));

    expect(snapshot.nodes[0].children).toEqual([]);
  });

  it('does not suppress same-labeled generics or unlabeled text as control duplicates', () => {
    const sameLabeledGeneric = {id: 'same-generic', role: 'generic', name: 'Save', states: {}, children: []};
    const button = control('save', 'Save', {children: [sameLabeledGeneric]});
    const nested = semanticTree().snapshot(host([button]));

    expect(nested.nodes[0].children).toHaveLength(1);
    expect(nested.nodes[0].children[0]).toMatchObject({role: 'generic', label: 'Save'});

    const unlabeled = semanticTree().snapshot(host([{id: 'empty-text', role: 'text', states: {}, children: []}]));
    expect(unlabeled.nodes).toHaveLength(1);
    expect(unlabeled.nodes[0]).toMatchObject({role: 'text', label: undefined});
  });

  it('uses name before text before placeholder as the label and reports that source', () => {
    const node = {
      id: 'input', role: 'textbox', name: 'Name', text: 'Text', placeholder: 'Placeholder', states: {}, children: [],
    };
    expect(semanticTree().snapshot(host([node])).nodes[0]).toMatchObject({label: 'Name', labelSource: 'name'});
    delete node.name;
    expect(semanticTree().snapshot(host([node])).nodes[0]).toMatchObject({label: 'Text', labelSource: 'text'});
    delete node.text;
    expect(semanticTree().snapshot(host([node])).nodes[0]).toMatchObject({label: 'Placeholder', labelSource: 'placeholder'});
    delete node.placeholder;
    const unlabeled = semanticTree().snapshot(host([node])).nodes[0];
    expect(unlabeled.label).toBeUndefined();
    expect(unlabeled).not.toHaveProperty('labelSource');
  });

  it('handles missing states and children and returns viewport and keyboard visibility', () => {
    const snapshot = semanticTree().snapshot(host([{id: 'bare', role: 'button', name: 'Bare'}], {
      viewport: {width: 1, height: 2},
      keyboardVisible: true,
    }));

    expect(snapshot.viewport).toEqual({width: 1, height: 2});
    expect(snapshot.keyboardVisible).toBe(true);
    expect(snapshot.nodes[0]).toMatchObject({states: {}, children: []});
  });
});

describe('snapshot formatting and interactive view', () => {
  it('formats hierarchy, refs, labels, testIds and state values exactly', () => {
    const screen = {
      keyboardVisible: true,
      nodes: [{
        ref: '@e2',
        role: 'button',
        label: 'Save "now"',
        testId: 'save',
        states: {disabled: true, focused: false, selected: false, level: 2},
        children: [{
          role: 'text',
          label: 'Child',
          states: {expanded: true, disabled: false},
          children: [],
        }],
      }],
    };

    expect(formatSnapshot(screen)).toBe([
      'Keyboard visible',
      '@e2 button "Save \\"now\\"" #"save" disabled selected=false level=2',
      '  text "Child" expanded',
    ].join('\n'));
  });

  it('uses the empty snapshot message and omits the keyboard line when hidden', () => {
    expect(formatSnapshot({keyboardVisible: false, nodes: []})).toBe('(no matching elements)');
    expect(formatSnapshot({keyboardVisible: true, nodes: []})).toBe('Keyboard visible');
  });

  it('returns the identical screen object for a non-interactive view', () => {
    const screen = {keyboardVisible: false, nodes: []};
    expect(sessionView(screen, false)).toBe(screen);
  });

  it('flattens interactive views by removing wrappers and promoting controls', () => {
    const leaf = {ref: '@e1', role: 'button', label: 'Leaf', states: {}, children: []};
    const nestedWrapper = {role: 'generic', states: {}, children: [leaf]};
    const controlWithChild = {ref: '@e2', role: 'button', label: 'Parent', states: {}, children: [nestedWrapper]};
    const wrapper = {role: 'generic', states: {}, children: [controlWithChild]};
    const unreferenced = {role: 'text', label: 'Copy', states: {}, children: []};
    const screen = {keyboardVisible: false, nodes: [wrapper, unreferenced]};

    const view = sessionView(screen, true);
    expect(view).not.toBe(screen);
    expect(view.nodes).toHaveLength(1);
    expect(view.nodes[0]).toMatchObject({ref: '@e2', label: 'Parent'});
    expect(view.nodes[0].children).toHaveLength(1);
    expect(view.nodes[0].children[0]).toMatchObject({ref: '@e1', label: 'Leaf'});
    expect(screen.nodes[0]).toBe(wrapper);
  });
});

describe('snapshot diffs', () => {
  it('keeps multiple ordered anchors between replaced boundaries', () => {
    expect(diffSnapshot(rows(['A', 'B', 'C', 'D', 'E']), rows(['X', 'B', 'C', 'D', 'Y']))).toEqual([
      {type: 'removed', line: 'text "A"'},
      {type: 'added', line: 'text "X"'},
      {type: 'removed', line: 'text "E"'},
      {type: 'added', line: 'text "Y"'},
    ]);
  });

  it('returns no changes for equal or empty snapshots', () => {
    expect(diffSnapshot(rows([]), rows([]))).toEqual([]);
    expect(diffSnapshot(rows(['A', 'B']), rows(['A', 'B']))).toEqual([]);
  });

  it('reports a substitution as removal followed by insertion in the same gap', () => {
    expect(diffSnapshot(rows(['A', 'B', 'C']), rows(['A', 'X', 'C']))).toEqual([
      {type: 'removed', line: 'text "B"'},
      {type: 'added', line: 'text "X"'},
    ]);
  });

  it('reports insertions and removals around unchanged anchors', () => {
    expect(diffSnapshot(rows(['A', 'C']), rows(['A', 'B', 'C']))).toEqual([
      {type: 'added', line: 'text "B"'},
    ]);
    expect(diffSnapshot(rows(['A', 'B', 'C']), rows(['A', 'C']))).toEqual([
      {type: 'removed', line: 'text "B"'},
    ]);
  });

  it('pairs duplicate lines by occurrence instead of treating all duplicates as one', () => {
    expect(diffSnapshot(rows(['A', 'B', 'A']), rows(['A', 'A']))).toEqual([
      {type: 'removed', line: 'text "B"'},
    ]);
    expect(diffSnapshot(rows(['A', 'A']), rows(['A', 'B', 'A']))).toEqual([
      {type: 'added', line: 'text "B"'},
    ]);
    expect(diffSnapshot(rows(['A']), rows(['A', 'A']))).toEqual([
      {type: 'added', line: 'text "A"'},
    ]);
    expect(diffSnapshot(rows(['A', 'A']), rows(['A']))).toEqual([
      {type: 'removed', line: 'text "A"'},
    ]);
  });

  it('keeps the longest duplicate sequence instead of pairing occurrences before ordering them', () => {
    expect(diffSnapshot(rows(['A', 'B']), rows(['B', 'A', 'B']))).toEqual([
      {type: 'added', line: 'text "B"'},
    ]);
    expect(diffSnapshot(rows(['A', 'B', 'A']), rows(['B', 'A']))).toEqual([
      {type: 'removed', line: 'text "A"'},
    ]);
  });

  it('represents a move as insertion plus removal without inventing a move type', () => {
    const changes = diffSnapshot(rows(['A', 'B']), rows(['B', 'A']));

    expect(changes).toHaveLength(2);
    expect(changes.every(change => change.line === 'text "B"')).toBe(true);
    expect(new Set(changes.map(change => change.type))).toEqual(new Set(['added', 'removed']));
  });

  it('handles competing duplicate sequences deterministically', () => {
    expect(diffSnapshot(rows(['X', 'A', 'X', 'B', 'X']), rows(['X', 'X', 'A', 'X']))).toEqual([
      {type: 'added', line: 'text "X"'},
      {type: 'removed', line: 'text "X"'},
      {type: 'removed', line: 'text "B"'},
    ]);
  });

  it('keeps dense duplicate runs instead of emitting quadratic noise', () => {
    const duplicates = Array.from({length: 160}, () => 'A');
    const before = rows(['X', ...duplicates, 'Y']);
    const after = rows(['Y', ...duplicates, 'X']);
    const changes = diffSnapshot(before, after);

    expect(changes).toHaveLength(4);
    expect(changes.filter(change => change.type === 'removed').map(change => change.line)).toEqual([
      'text "X"',
      'text "Y"',
    ]);
    expect(changes.filter(change => change.type === 'added').map(change => change.line)).toEqual([
      'text "Y"',
      'text "X"',
    ]);
  });

  it('diffs the keyboard sentinel like any other line', () => {
    const before = {...rows(['A']), keyboardVisible: true};
    const after = rows(['A']);
    expect(diffSnapshot(before, after)).toEqual([{type: 'removed', line: 'Keyboard visible'}]);
    expect(diffSnapshot(after, before)).toEqual([{type: 'added', line: 'Keyboard visible'}]);
  });

  it('diffs indentation changes as different lines', () => {
    const parent = children => ({keyboardVisible: false, nodes: [{role: 'generic', states: {}, children}]});
    const child = semanticNode({label: 'A'});
    expect(diffSnapshot(parent([]), parent([child]))).toEqual([
      {type: 'added', line: '  text "A"'},
    ]);
  });
});
