import fc from 'fast-check';
import {configureOracles, differs, oracleProperty, pass, violation} from '@tanstack/oracles';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {diffSnapshot, semanticTree} from '../../src/semantic.mjs';
import {parseSession} from '../../src/session-actions.mjs';
import {createFlows} from '../../src/session-flows.mjs';
import {withMemoryMcp, withStdioMcp, callFill} from './oracles/mcp-harness.mjs';
import {expectedFillResults, mcpReach} from './oracles/mcp-model.mjs';
import {
  ITEM_COUNT,
  applyItemAction,
  canonicalSemanticScreen,
  expectedSemanticSteps,
  hostTree,
  initialState,
  semanticReach,
  validateDiff,
} from './oracles/semantic-model.mjs';
import {
  batchReach,
  batchRepresentations,
  canonicalParsedRequest,
  expectedRequests,
} from './oracles/batch-model.mjs';

const MCP_ID = 'petasos.session.mcp.fill-redaction';
const SEMANTIC_ID = 'petasos.session.semantic-refs-diff';
const BATCH_ID = 'petasos.session.batch-representations';

configureOracles({registry: [MCP_ID, SEMANTIC_ID, BATCH_ID]});

const alphanumeric = [...'abcdefghijklmnopqrstuvwxyz0123456789'];
const termAlphabet = [...'abcdeiprstw012'];
const textUnit = fc.constantFrom(...alphanumeric);
const termUnit = fc.constantFrom(...termAlphabet);
const shortText = fc.string({unit: textUnit, minLength: 1, maxLength: 6});
const termText = fc.oneof(
  fc.constantFrom('e', '1', 'id', 'field', 'press', 'wait', 'petasos'),
  fc.string({unit: termUnit, minLength: 1, maxLength: 6}),
);

const mcpAction = fc.record({
  secret: shortText,
  targetTerm: termText,
  outcome: fc.constantFrom('success', 'error'),
  diff: fc.boolean(),
});
const mcpHistory = fc.record({
  transport: fc.constantFrom('memory', 'stdio'),
  actions: fc.array(mcpAction, {minLength: 1, maxLength: 3}),
});
const resolveMcpHistory = history => ({
  transport: history.transport,
  actions: history.actions.map(action => ({
    target: action.outcome === 'error' ? `error-${action.targetTerm}` : action.targetTerm,
    secret: action.secret,
    diff: action.diff,
  })),
});

oracleProperty({
  id: MCP_ID,
  law: {
    statement: 'MCP fill redacts the submitted value from application text and free-text failures without rewriting JSON keys, refs, roles, test IDs, or diff structure.',
    authority: 'docs/session-mcp.md, “Fill values are redacted from bridge responses and errors”; PR68 MCP structured-response contract',
    limits: 'The fixture covers testID-selected fills over the in-memory and stdio MCP transports. It does not prove that arbitrary application-generated text is recognizable as a secret.',
  },
  histories: {
    arbitrary: mcpHistory,
    states: ['single-e', 'single-digit', 'id-term', 'overlapping-terms', 'error', 'stdio', 'diff-redaction'],
    runs: 8,
    fixedSeeds: [20270102],
    bases: 1,
    constructed: [
      {
        name: 'single-e overlaps role and ref text',
        enters: ['single-e', 'overlapping-terms'],
        build: base => ({
          ...base,
          transport: 'memory',
          actions: [{secret: 'e', targetTerm: 'e', outcome: 'success', diff: false}],
        }),
      },
      {
        name: 'one-digit stdio failure',
        enters: ['single-digit', 'error', 'stdio'],
        build: base => ({
          ...base,
          transport: 'stdio',
          actions: [{secret: '1', targetTerm: 'field', outcome: 'error', diff: false}],
        }),
      },
      {
        name: 'id overlap and diff redaction',
        enters: ['id-term', 'overlapping-terms', 'diff-redaction'],
        build: base => ({
          ...base,
          transport: 'memory',
          actions: [
            {secret: 'id', targetTerm: 'id', outcome: 'success', diff: true},
            {secret: 'd', targetTerm: 'id', outcome: 'success', diff: false},
          ],
        }),
      },
    ],
  },
  resolve: resolveMcpHistory,
  model: plan => expectedFillResults(plan),
  reached: plan => mcpReach(plan),
  driver: async (plan, observe) => {
    const withClient = plan.transport === 'stdio' ? withStdioMcp : withMemoryMcp;
    await withClient(async client => {
      for (const [index, action] of plan.actions.entries()) {
        observe(`fill ${index}`, await callFill(client, action, index));
      }
    });
  },
  check: (plan, observations, expected) => {
    const fills = observations.filter(entry => entry.checkpoint.startsWith('fill '));
    const count = differs('fill count', 'fill redaction', fills.length, plan.actions.length, 'the driver did not receive one MCP result for each fill');
    if (count) return count;
    for (const entry of fills) {
      const index = Number(entry.checkpoint.slice('fill '.length));
      const mismatch = differs(entry.checkpoint, 'fill redaction', entry.value, expected[index], 'the MCP fill result does not match the structural redaction model');
      if (mismatch) return mismatch;
    }
    return pass;
  },
  owns: ['src/session-mcp.mjs#mcp'],
  timeout: 30000,
});

const semanticAction = fc.record({
  index: fc.integer({min: 0, max: ITEM_COUNT - 1}),
  kind: fc.constantFrom('remove', 'reappear', 'toggleHidden', 'toggleDisabled', 'cycleLabel', 'setTexts'),
  texts: fc.array(fc.constantFrom('A', 'B', 'C'), {minLength: 0, maxLength: 5}),
});
const semanticHistory = fc.record({
  initial: fc.record({
    roles: fc.integer({min: 0, max: 15}),
    labels: fc.integer({min: 0, max: 255}),
    removed: fc.integer({min: 0, max: 15}),
    hidden: fc.integer({min: 0, max: 15}),
    disabled: fc.integer({min: 0, max: 15}),
    texts: fc.array(fc.constantFrom('A', 'B', 'C'), {minLength: 0, maxLength: 4}),
  }),
  actions: fc.array(semanticAction, {minLength: 1, maxLength: 7}),
});
const semanticBase = {roles: 0, labels: 0, removed: 0, hidden: 0, disabled: 0, texts: []};

oracleProperty({
  id: SEMANTIC_ID,
  law: {
    statement: 'Semantic snapshots give stable host IDs stable refs while visible, never reuse a removed ref, omit hidden controls, propagate visible disabled state, and diffs keep one longest in-order sequence of unchanged lines.',
    authority: 'README.md session selector/ref and diff documentation; src/semantic.mjs ref-stability contract',
    limits: 'The generated host is a flat tree of button/textbox controls with stable host IDs plus unreferenced duplicate text rows for diff laws. It does not cover duplicate host IDs, interactive-only filtering, inherited disabling containers, or host-tree hierarchy.',
  },
  histories: {
    arbitrary: semanticHistory,
    states: ['removal', 'reappearance', 'hidden-control', 'disabled-change'],
    measured: ['identity-change', 'text-change'],
    runs: 10,
    fixedSeeds: [20270102],
    bases: 1,
    constructed: [
      {
        name: 'remove and reappear one stable id',
        enters: ['removal', 'reappearance'],
        build: base => ({
          ...base,
          initial: {...semanticBase},
          actions: [
            {index: 0, kind: 'remove', texts: []},
            {index: 0, kind: 'reappear', texts: []},
          ],
        }),
      },
      {
        name: 'hidden control and disabled change',
        enters: ['hidden-control', 'disabled-change'],
        build: base => ({
          ...base,
          initial: {...semanticBase},
          actions: [
            {index: 1, kind: 'toggleHidden', texts: []},
            {index: 1, kind: 'toggleDisabled', texts: []},
            {index: 1, kind: 'toggleHidden', texts: []},
          ],
        }),
      },
      {
        name: 'identity label change',
        enters: ['hidden-control'],
        build: base => ({
          ...base,
          initial: {...semanticBase},
          actions: [
            {index: 2, kind: 'cycleLabel', texts: []},
            {index: 2, kind: 'toggleHidden', texts: []},
          ],
        }),
      },
      {
        name: 'duplicate text longest diff',
        enters: ['hidden-control'],
        build: base => ({
          ...base,
          initial: {...semanticBase, texts: ['A', 'B']},
          actions: [
            {index: 0, kind: 'setTexts', texts: ['B', 'A', 'C', 'B', 'C']},
            {index: 0, kind: 'toggleHidden', texts: []},
          ],
        }),
      },
    ],
  },
  model: plan => expectedSemanticSteps(plan),
  reached: plan => semanticReach(plan),
  driver: (plan, observe) => {
    const tree = semanticTree();
    const state = initialState(plan);
    let screen = tree.snapshot(hostTree(state));
    observe('snapshot 0', canonicalSemanticScreen(screen));
    for (const [index, action] of plan.actions.entries()) {
      applyItemAction(state, action);
      const next = tree.snapshot(hostTree(state));
      observe(`snapshot ${index + 1}`, canonicalSemanticScreen(next));
      observe(`diff ${index}`, diffSnapshot(screen, next));
      screen = next;
    }
  },
  check: (plan, observations, expected) => {
    for (const entry of observations) {
      if (entry.checkpoint.startsWith('snapshot ')) {
        const index = Number(entry.checkpoint.slice('snapshot '.length));
        const mismatch = differs(entry.checkpoint, 'semantic refs', entry.value, expected[index]?.screen, 'the semantic snapshot differs from the independent stable-ID reference model');
        if (mismatch) return mismatch;
      }
    }
    for (const entry of observations) {
      if (!entry.checkpoint.startsWith('diff ')) continue;
      const index = Number(entry.checkpoint.slice('diff '.length));
      const before = expected[index];
      const after = expected[index + 1];
      if (!before || !after) return violation(entry.checkpoint, 'the trace has a diff without its two reference snapshots', 'snapshot diff');
      const valid = validateDiff(before.lines, after.lines, entry.value);
      if (!valid.ok) {
        return violation(
          entry.checkpoint,
          valid.reason,
          'snapshot diff',
          {actual: entry.value, expected: {beforeLines: before.lines, afterLines: after.lines}},
        );
      }
    }
    return pass;
  },
  owns: ['src/semantic.mjs#semanticTree', 'src/semantic.mjs#diffSnapshot'],
  timeout: 30000,
});

const batchStep = fc.record({
  command: fc.constantFrom('press', 'wait'),
  selectorKind: fc.constantFrom('label', 'testId', 'roleLabel'),
  term: termText,
  role: fc.constantFrom('button', 'textbox', 'pressable'),
  condition: fc.constantFrom('visible', 'hidden', 'enabled'),
  explicitVisible: fc.boolean(),
  useTimeout: fc.boolean(),
  timeout: fc.integer({min: 0, max: 60000}),
});
const batchHistory = fc.record({
  steps: fc.array(batchStep, {minLength: 1, maxLength: 4}),
});

oracleProperty({
  id: BATCH_ID,
  law: {
    statement: 'Batch argv arrays, argv arrays prefixed by petasos, and explicit {command,args} or {command,argv} objects denote the same press/wait session requests, including selector terms that are themselves press, wait, or petasos.',
    authority: 'docs/session-flows.md batch step format and selector grammar',
    limits: 'The oracle covers the press/wait selector subset in isolated in-memory batch execution. It does not cover fill secret substitution, scroll grammar, nested flow rejection, or execution against a native host.',
  },
  histories: {
    arbitrary: batchHistory,
    states: ['term-command-collision', 'petasos-term', 'wait-timeout'],
    measured: ['wait-selector', 'role-label'],
    runs: 8,
    fixedSeeds: [20270102],
    bases: 1,
    constructed: [
      {
        name: 'selector terms collide with command names',
        enters: ['term-command-collision', 'wait-timeout'],
        build: base => ({
          ...base,
          steps: [
            {command: 'press', selectorKind: 'label', term: 'press', role: 'button', condition: 'visible', explicitVisible: false, useTimeout: false, timeout: 0},
            {command: 'wait', selectorKind: 'label', term: 'wait', role: 'button', condition: 'enabled', explicitVisible: false, useTimeout: true, timeout: 32},
          ],
        }),
      },
      {
        name: 'petasos is data rather than always a prefix',
        enters: ['petasos-term'],
        build: base => ({
          ...base,
          steps: [
            {command: 'press', selectorKind: 'label', term: 'petasos', role: 'button', condition: 'visible', explicitVisible: false, useTimeout: false, timeout: 0},
            {command: 'wait', selectorKind: 'testId', term: 'petasos', role: 'button', condition: 'visible', explicitVisible: false, useTimeout: false, timeout: 0},
          ],
        }),
      },
    ],
  },
  resolve: history => ({steps: history.steps}),
  model: plan => ({calls: expectedRequests(plan.steps)}),
  reached: plan => batchReach(plan.steps),
  driver: async (plan, observe) => {
    const project = mkdtempSync(join(tmpdir(), 'petasos-batch-oracle-'));
    try {
      const representations = batchRepresentations(plan.steps);
      const outcomes = {};
      for (const [representation, steps] of Object.entries(representations)) {
        writeFileSync(join(project, `${representation}.json`), JSON.stringify(steps));
        const calls = [];
        const flows = createFlows({
          project,
          tree: {targets: new Map()},
          read: async () => ({nodes: []}),
          execute: async request => {
            calls.push(canonicalParsedRequest(request));
            return {ok: true};
          },
          parseSession,
          required: () => { throw new Error('batch oracle does not resolve screen nodes'); },
        });
        try {
          await flows.handle({name: 'batch', args: [`${representation}.json`]});
          outcomes[representation] = {calls};
        } catch (error) {
          outcomes[representation] = {error: error instanceof Error ? error.message : String(error)};
        }
      }
      observe('batch', outcomes);
    } finally {
      rmSync(project, {recursive: true, force: true});
    }
  },
  check: (plan, observations, expected) => {
    const entry = observations.find(observation => observation.checkpoint === 'batch');
    if (!entry) return violation('batch', 'the driver did not record the batch comparison', 'batch representation equivalence');
    const representations = Object.keys(batchRepresentations(plan.steps));
    const owed = Object.fromEntries(representations.map(name => [name, expected]));
    return differs('batch', 'batch representation equivalence', entry.value, owed, 'one batch representation parsed to different press/wait requests') ?? pass;
  },
  owns: ['src/session-flows.mjs#createFlows', 'src/session-actions.mjs#parseSession'],
  timeout: 30000,
});
