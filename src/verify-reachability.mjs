// Reachability evaluator for `petasos verify` (P0).
// Observes via `call` directly, never presses/fills/mutates the app except bounded `swipe` scrolls,
// and runs read-only `diagnoseTarget` on failures to classify root causes honestly.
import {INTERACTIVE_ROLES} from './open-actions.mjs';
import {parseSelector} from './verify-config.mjs';

/**
 * @typedef {import('./types.d.ts').Rect} Rect
 * @typedef {import('./types.d.ts').TargetDiagnosis} TargetDiagnosis
 * @typedef {import('./types.d.ts').VerifyCheck} VerifyCheck
 * @typedef {import('./types.d.ts').VerifyCheckResult} VerifyCheckResult
 * @typedef {import('./types.d.ts').VerifySelectorQuery} VerifySelectorQuery
 * @typedef {{
 *   id: string,
 *   role: string,
 *   rawRole: string,
 *   label?: string,
 *   rawName?: string,
 *   rawText?: string,
 *   rawPlaceholder?: string,
 *   testId?: string,
 *   rect: Rect,
 *   scrollable: boolean,
 *   pressable: boolean,
 *   interactive: boolean,
 *   disabled: boolean,
 *   hidden: boolean,
 *   ancestors: ObservedEntry[],
 * }} ObservedEntry
 * @typedef {{
 *   status: 'pass',
 *   target: NonNullable<VerifyCheckResult['target']>,
 * } | {
 *   status: 'fail',
 *   terminal: boolean,
 *   reason: NonNullable<VerifyCheckResult['reason']>,
 *   target?: VerifyCheckResult['target'],
 * }} EvalResult
 * @typedef {{
 *   check: VerifyCheck,
 *   index: number,
 *   selector: VerifySelectorQuery,
 *   containerSelector: VerifySelectorQuery | null,
 *   containerKey: string,
 *   explicitNonInteractiveRole: boolean,
 *   maxScrolls: number,
 *   resolved: boolean,
 *   terminal: boolean,
 *   scrollSteps: number,
 *   scrollMoved: boolean,
 *   lastEval: EvalResult | null,
 *   containerError: VerifyCheckResult['reason'] | null,
 *   result: VerifyCheckResult | null,
 * }} CheckState
 */

const EPS = 1;
const CONTROL_ROLES = new Set([...INTERACTIVE_ROLES, 'pressable', 'scrollview']);

/** @param {Rect} a @param {Rect} b @returns {Rect} */
function intersectRect(a, b) {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y),
  };
}

/** @param {any} root @returns {ObservedEntry[]} */
function collectObservedEntries(root) {
  /** @type {ObservedEntry[]} */
  const entries = [];
  /** @param {any} node @param {ObservedEntry[]} ancestors @param {boolean} ancestorDisabled */
  function visit(node, ancestors, ancestorDisabled) {
    if (!node) return;
    const rawRole = typeof node.role === 'string' ? node.role : 'generic';
    const scrollable = Boolean(node.scrollable);
    const pressable = Boolean(node.pressable);
    const role = scrollable ? 'scrollview' : rawRole === 'generic' && pressable ? 'pressable' : rawRole;
    const rawName = typeof node.name === 'string' ? node.name : undefined;
    const rawText = typeof node.text === 'string' ? node.text : undefined;
    const rawPlaceholder = typeof node.placeholder === 'string' ? node.placeholder : undefined;
    const label = rawName || rawText || rawPlaceholder || undefined;
    const testId = typeof node.testId === 'string' ? node.testId : undefined;
    const disabled = ancestorDisabled || Boolean(node.states?.disabled);
    const hidden = Boolean(node.states?.hidden);
    const rect = node.rect && typeof node.rect === 'object'
      ? {x: Number(node.rect.x) || 0, y: Number(node.rect.y) || 0, width: Number(node.rect.width) || 0, height: Number(node.rect.height) || 0}
      : {x: 0, y: 0, width: 0, height: 0};
    /** @type {ObservedEntry} */
    const entry = {
      id: String(node.id),
      role,
      rawRole,
      ...(label !== undefined && {label}),
      ...(rawName !== undefined && {rawName}),
      ...(rawText !== undefined && {rawText}),
      ...(rawPlaceholder !== undefined && {rawPlaceholder}),
      ...(testId !== undefined && {testId}),
      rect,
      scrollable,
      pressable,
      interactive: CONTROL_ROLES.has(role) || pressable || scrollable,
      disabled,
      hidden,
      ancestors,
    };
    entries.push(entry);
    const nextAncestors = [...ancestors, entry];
    for (const child of node.children ?? []) visit(child, nextAncestors, disabled);
  }
  for (const child of root?.children ?? []) visit(child, [], false);
  return entries;
}

/** @param {ObservedEntry} entry @param {VerifySelectorQuery} sel */
function matchesSelector(entry, sel) {
  if (sel.testId !== undefined && entry.testId !== sel.testId) return false;
  if (sel.role !== undefined && entry.role !== sel.role && entry.rawRole !== sel.role) return false;
  if (sel.label !== undefined) {
    if (entry.label !== sel.label && entry.rawName !== sel.label && entry.rawText !== sel.label && entry.rawPlaceholder !== sel.label) {
      return false;
    }
  }
  if (sel.any !== undefined) {
    if (entry.testId !== sel.any && entry.label !== sel.any && entry.rawName !== sel.any && entry.rawText !== sel.any && entry.rawPlaceholder !== sel.any) {
      return false;
    }
  }
  return true;
}

/**
 * Collapse matching ancestor-descendant chains (such as Pressable -> Text) into distinct logical targets
 * while keeping sibling matches separate so real ambiguity always fails.
 * @param {ObservedEntry[]} entries
 * @param {VerifySelectorQuery} sel
 * @returns {ObservedEntry[]}
 */
function findLogicalMatches(entries, sel) {
  const visible = entries.filter(e => !e.hidden);
  const matched = visible.filter(e => matchesSelector(e, sel));
  if (matched.length <= 1) return matched;
  const allowCollapse = sel.testId === undefined && (sel.role === undefined || CONTROL_ROLES.has(sel.role));
  if (!allowCollapse) return matched;
  const matchSet = new Set(matched);
  const leaves = matched.filter(m => !matched.some(other => other !== m && other.ancestors.includes(m)));
  /** @type {ObservedEntry[]} */
  const resolved = [];
  const seen = new Set();
  for (const leaf of leaves) {
    const ownAncestors = leaf.ancestors.filter(a =>
      matchSet.has(a) && !leaves.some(other => other !== leaf && other.ancestors.includes(a)));
    const chain = [...ownAncestors, leaf];
    let picked = leaf;
    for (let i = chain.length - 1; i >= 0; i--) {
      if (chain[i].interactive) { picked = chain[i]; break; }
    }
    if (picked === leaf && leaf.rawRole === 'text') {
      const interactiveAnc = leaf.ancestors.findLast(a => !a.hidden && a.interactive && matchesSelector(a, sel));
      if (interactiveAnc) picked = interactiveAnc;
    }
    if (!seen.has(picked.id)) {
      seen.add(picked.id);
      resolved.push(picked);
    }
  }
  return resolved;
}

/** @param {string | undefined} reason @returns {NonNullable<VerifyCheckResult['reason']>} */
function mapHitReason(reason) {
  if (!reason) return 'covered';
  if (reason === 'disabled') return 'disabled';
  if (reason === 'transparent' || reason === 'hidden by a containing view') return 'transparent';
  if (reason === 'zero-sized') return 'zero-sized';
  if (reason === 'off screen') return 'off-screen-unreachable';
  if (reason === 'clipped by an ancestor') return 'clipped';
  if (reason.startsWith('covered by') || reason.startsWith('no view receives') || reason.startsWith('no item receives')) {
    return 'covered';
  }
  return 'covered';
}

/**
 * Evaluate a single check against the current observed tree.
 * Uses `inspect` on the unique candidate so clipping checks use true unclipped `rect` + `visibleRect` on both iOS and Android.
 * @param {CheckState} state
 * @param {ObservedEntry[]} entries
 * @param {(name: string, arg?: any) => Promise<any>} call
 * @returns {Promise<EvalResult>}
 */
async function evaluateCheck(state, entries, call) {
  const matches = findLogicalMatches(entries, state.selector);
  if (matches.length === 0) return {status: 'fail', terminal: false, reason: 'unmounted'};
  if (matches.length > 1) return {status: 'fail', terminal: true, reason: 'ambiguous'};
  const candidate = matches[0];
  if (!candidate.interactive && !state.explicitNonInteractiveRole) {
    return {
      status: 'fail',
      terminal: true,
      reason: 'not-a-control',
      target: {
        role: candidate.role,
        ...(candidate.label !== undefined && {label: candidate.label}),
        ...(candidate.testId !== undefined && {testId: candidate.testId}),
        bounds: {rect: candidate.rect, visibleRect: candidate.rect},
      },
    };
  }
  const info = await call('inspect', {id: candidate.id});
  /** @type {Rect} */
  const rect = info?.bounds?.rect ?? candidate.rect;
  /** @type {Rect} */
  const visibleRect = info?.bounds?.visibleRect ?? rect;
  /** @type {Rect} */
  const viewport = info?.bounds?.viewport ?? {x: 0, y: 0, width: 0, height: 0};
  /** @type {NonNullable<VerifyCheckResult['target']>} */
  const target = {
    role: candidate.role,
    ...(candidate.label !== undefined && {label: candidate.label}),
    ...(candidate.testId !== undefined && {testId: candidate.testId}),
    bounds: {rect, visibleRect},
  };
  const hitTest = info?.hitTest ?? {};
  const htReason = typeof hitTest.reason === 'string' ? hitTest.reason : undefined;
  const allowDisabled = state.check.allowDisabled;

  if (htReason === 'disabled' && !allowDisabled) {
    return {status: 'fail', terminal: true, reason: 'disabled', target};
  }
  if (htReason === 'transparent' || htReason === 'hidden by a containing view') {
    return {status: 'fail', terminal: false, reason: 'transparent', target};
  }
  if (rect.width <= 0 || rect.height <= 0 || htReason === 'zero-sized') {
    return {status: 'fail', terminal: false, reason: 'zero-sized', target};
  }
  if (visibleRect.width <= 0 || visibleRect.height <= 0) {
    const onScreen = viewport.width > 0 && viewport.height > 0 ? intersectRect(rect, viewport) : {width: 0, height: 0};
    const reason = htReason === 'off screen' || !(onScreen.width > 0 && onScreen.height > 0)
      ? 'off-screen-unreachable'
      : 'clipped';
    return {status: 'fail', terminal: false, reason, target};
  }
  const unclipped = visibleRect.width >= rect.width - EPS && visibleRect.height >= rect.height - EPS;
  if (!unclipped) {
    return {status: 'fail', terminal: false, reason: 'clipped', target};
  }
  const actionableOk = candidate.interactive
    ? (hitTest.actionable === true || (allowDisabled && htReason === 'disabled'))
    : (hitTest.actionable === true || hitTest.actionable === null || (allowDisabled && htReason === 'disabled'));
  if (!actionableOk) {
    return {status: 'fail', terminal: false, reason: mapHitReason(htReason), target};
  }
  return {status: 'pass', target};
}

/**
 * Perform one vertical swipe across the given visible rectangle.
 * @param {Rect} rect
 * @param {'down' | 'up'} direction
 * @param {(name: string, arg?: any) => Promise<any>} call
 * @returns {Promise<boolean>}
 */
async function swipeVertical(rect, direction, call) {
  if (!(rect.width > 0 && rect.height > 0)) return false;
  const x = rect.x + rect.width * 0.5;
  const fromY = rect.y + rect.height * (direction === 'down' ? 0.75 : 0.25);
  const toY = rect.y + rect.height * (direction === 'down' ? 0.25 : 0.75);
  const res = await call('swipe', {
    from: {x, y: fromY},
    to: {x, y: toY},
    ms: 300,
    momentum: false,
    settle: true,
  });
  return Boolean(res?.moved);
}

/**
 * Resolve the swipe rectangle for a container group.
 * @param {CheckState} sample
 * @param {ObservedEntry[]} entries
 * @param {{width: number, height: number}} viewport
 * @param {(name: string, arg?: any) => Promise<any>} call
 * @returns {Promise<{rect?: Rect, error?: VerifyCheckResult['reason'], isDefault: boolean}>}
 */
async function resolveSwipeTarget(sample, entries, viewport, call) {
  if (!sample.containerSelector) {
    return {rect: {x: 0, y: 0, width: viewport.width, height: viewport.height}, isDefault: true};
  }
  const matches = findLogicalMatches(entries, sample.containerSelector);
  if (matches.length === 0) return {error: 'scroll-container-not-found', isDefault: false};
  if (matches.length > 1) return {error: 'ambiguous', isDefault: false};
  const container = matches[0];
  if (!container.scrollable) return {error: 'scroll-container-not-scrollable', isDefault: false};
  const info = await call('inspect', {id: container.id});
  const viewportRect = {x: 0, y: 0, width: viewport.width, height: viewport.height};
  const rawRect = info?.bounds?.visibleRect ?? container.rect;
  return {rect: intersectRect(rawRect, viewportRect), isDefault: false};
}

/**
 * Try swiping a container group once. For the default container, retry inside smaller scrollviews.
 * They may contain the viewport center but miss the gesture start at 25% or 75%.
 * @param {CheckState} sample
 * @param {ObservedEntry[]} entries
 * @param {{width: number, height: number}} viewport
 * @param {'down' | 'up'} direction
 * @param {(name: string, arg?: any) => Promise<any>} call
 * @returns {Promise<{moved: boolean, error?: VerifyCheckResult['reason']}>}
 */
async function swipeGroupOnce(sample, entries, viewport, direction, call) {
  const target = await resolveSwipeTarget(sample, entries, viewport, call);
  if (target.error) return {moved: false, error: target.error};
  if (!target.rect) return {moved: false};
  if (await swipeVertical(target.rect, direction, call)) return {moved: true};
  if (!target.isDefault) return {moved: false};
  const viewportRect = {x: 0, y: 0, width: viewport.width, height: viewport.height};
  for (const entry of entries) {
    if (entry.hidden || !entry.scrollable) continue;
    const info = await call('inspect', {id: entry.id});
    const vis = intersectRect(info?.bounds?.visibleRect ?? entry.rect, viewportRect);
    if (!(vis.width > 0 && vis.height > 0)) continue;
    if (vis.width === viewport.width && vis.height === viewport.height) continue;
    if (await swipeVertical(vis, direction, call)) return {moved: true};
  }
  return {moved: false};
}

/**
 * @param {TargetDiagnosis | null} diagnosis
 * @param {CheckState} state
 * @returns {NonNullable<VerifyCheckResult['reason']>}
 */
function classifyFailureReason(diagnosis, state) {
  if (state.lastEval?.status === 'fail' && state.lastEval.reason === 'ambiguous') return 'ambiguous';
  if (state.containerError) return state.containerError;
  if (!diagnosis || diagnosis.mounted === false) return 'unmounted';
  if ((diagnosis.matchCount ?? 0) > 1) return 'ambiguous';
  const match = diagnosis.matches?.[0];
  if (!match) {
    return state.lastEval?.status === 'fail' ? state.lastEval.reason : 'unmounted';
  }
  if (!match.interactive && !state.explicitNonInteractiveRole) return 'not-a-control';
  const htReason = match.hitTest?.reason ?? '';
  if (htReason === 'disabled' && !state.check.allowDisabled) return 'disabled';
  if (htReason === 'transparent' || htReason === 'hidden by a containing view') return 'transparent';
  if (htReason === 'zero-sized') return 'zero-sized';
  if (htReason === 'off screen') return 'off-screen-unreachable';
  if (htReason === 'clipped by an ancestor') return 'clipped';
  if (htReason.startsWith('covered by') || htReason.startsWith('no view receives') || htReason.startsWith('no item receives')) {
    return 'covered';
  }
  if (match.clipping?.clipped === true) return 'clipped';
  if (state.lastEval?.status === 'fail' && state.lastEval.reason !== 'unmounted') return state.lastEval.reason;
  return 'off-screen-unreachable';
}

/**
 * Evaluate explicit reachable-control checks against the running headless host.
 *
 * @param {VerifyCheck[]} checks
 * @param {(name: string, arg?: any) => Promise<any>} call
 * @returns {Promise<VerifyCheckResult[]>}
 */
export async function checkReachability(checks, call) {
  if (!checks.length) return [];

  /** @type {CheckState[]} */
  const states = checks.map((check, index) => {
    const selector = parseSelector(check.selector);
    const containerSelector = check.scrollContainer ? parseSelector(check.scrollContainer) : null;
    const explicitNonInteractiveRole = selector.role !== undefined && !CONTROL_ROLES.has(selector.role);
    const maxScrolls = Math.max(0, Math.trunc(Number(check.maxScrolls) || 0));
    return {
      check,
      index,
      selector,
      containerSelector,
      containerKey: check.scrollContainer ?? '__default__',
      explicitNonInteractiveRole,
      maxScrolls,
      resolved: false,
      terminal: false,
      scrollSteps: 0,
      scrollMoved: false,
      lastEval: null,
      containerError: null,
      result: null,
    };
  });

  // Phase 0: initial viewport
  let observed = await call('observe', {semantic: true});
  let viewport = observed?.viewport ?? {width: 0, height: 0};
  let entries = collectObservedEntries(observed?.root);

  for (const state of states) {
    const evalRes = await evaluateCheck(state, entries, call);
    state.lastEval = evalRes;
    if (evalRes.status === 'pass') {
      state.resolved = true;
      state.result = {
        kind: 'reachable',
        selector: state.check.selector,
        ok: true,
        via: 'initial',
        scrollSteps: 0,
        target: evalRes.target,
      };
    } else if (evalRes.terminal) {
      state.terminal = true;
    }
  }

  // Group remaining non-terminal scrollable checks by effective scroll container
  /** @type {Map<string, CheckState[]>} */
  const groups = new Map();
  for (const state of states) {
    if (state.resolved || state.terminal || state.maxScrolls <= 0) continue;
    let group = groups.get(state.containerKey);
    if (!group) {
      group = [];
      groups.set(state.containerKey, group);
    }
    group.push(state);
  }

  /**
   * Run one directional sweep for a group.
   * @param {CheckState[]} group
   * @param {'down' | 'up'} direction
   */
  async function sweepGroup(group, direction) {
    const active = () => group.filter(s => !s.resolved && !s.terminal && !s.containerError);
    const maxAttempts = Math.max(0, ...active().map(s => s.maxScrolls));
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const pending = active().filter(s => attempt <= s.maxScrolls);
      if (!pending.length) break;
      const outcome = await swipeGroupOnce(pending[0], entries, viewport, direction, call);
      if (outcome.error) {
        for (const state of pending) state.containerError = outcome.error;
        break;
      }
      if (outcome.moved) {
        for (const state of pending) {
          state.scrollSteps += 1;
          state.scrollMoved = true;
        }
      }
      observed = await call('observe', {advance: 32, semantic: true});
      viewport = observed?.viewport ?? viewport;
      entries = collectObservedEntries(observed?.root);
      for (const state of pending) {
        const evalRes = await evaluateCheck(state, entries, call);
        state.lastEval = evalRes;
        if (evalRes.status === 'pass') {
          state.resolved = true;
          state.result = {
            kind: 'reachable',
            selector: state.check.selector,
            ok: true,
            via: 'scroll',
            scrollSteps: state.scrollSteps,
            scrollMoved: state.scrollMoved,
            target: evalRes.target,
          };
        } else if (evalRes.terminal) {
          state.terminal = true;
        }
      }
      if (!outcome.moved) break;
    }
  }

  // Phases 1 & 2: downward sweep then upward sweep per container group
  let firstGroup = true;
  for (const group of groups.values()) {
    if (!firstGroup) {
      for (const state of group) {
        if (state.resolved || state.terminal) continue;
        const evalRes = await evaluateCheck(state, entries, call);
        state.lastEval = evalRes;
        if (evalRes.status === 'pass') {
          state.resolved = true;
          state.result = {
            kind: 'reachable',
            selector: state.check.selector,
            ok: true,
            via: state.scrollSteps > 0 ? 'scroll' : 'initial',
            scrollSteps: state.scrollSteps,
            ...(state.scrollMoved && {scrollMoved: true}),
            target: evalRes.target,
          };
        } else if (evalRes.terminal) {
          state.terminal = true;
        }
      }
    }
    firstGroup = false;
    await sweepGroup(group, 'down');
    await sweepGroup(group, 'up');
  }

  // Phase 3: read-only mounted-tree diagnosis for every unresolved check
  for (const state of states) {
    if (state.resolved && state.result) continue;
    /** @type {TargetDiagnosis} */
    const diagnosis = await call('diagnoseTarget', {...state.selector, limit: 5});
    const reason = classifyFailureReason(diagnosis, state);
    const match = diagnosis?.matches?.[0];
    const target = state.lastEval?.status === 'fail' && state.lastEval.target
      ? state.lastEval.target
      : match
        ? {
            role: match.identity.role,
            ...(match.identity.name || match.identity.text ? {label: match.identity.name ?? match.identity.text} : {}),
            ...(match.identity.testId !== undefined ? {testId: match.identity.testId} : {}),
            bounds: {rect: match.bounds.rect, visibleRect: match.bounds.visibleRect},
          }
        : undefined;
    state.result = {
      kind: 'reachable',
      selector: state.check.selector,
      ok: false,
      scrollSteps: state.scrollSteps,
      scrollMoved: state.scrollMoved,
      reason,
      ...(target && {target}),
      diagnosis,
    };
  }

  return states.map(state => /** @type {VerifyCheckResult} */ (state.result));
}
