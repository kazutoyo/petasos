// Session integration for node inspection, hit-test explanation and render profiling.
// CLI parsing and routing live outside this module; it receives the already parsed request.

/**
 * @typedef {{ref?: string, role?: string, label?: string, testId?: string, states?: Record<string, unknown>}} SemanticNode
 * @typedef {Record<string, unknown>} Selector
 * @typedef {{name: 'inspect' | 'explain' | 'profile', target?: Selector, action?: 'start' | 'stop'}} InspectRequest
 * @typedef {{
 *   call: (name: string, arg?: unknown) => Promise<any>,
 *   tree: {targets: Map<string, {id?: string | number}>},
 *   screen: unknown,
 *   required: (screen: unknown, target: Selector | undefined) => SemanticNode,
 * }} InspectContext
 */

/** @param {SemanticNode} node */
function targetSummary(node) {
  return {
    ...(node.ref && {ref: node.ref}),
    ...(node.role && {role: node.role}),
    ...(node.label != null && {label: node.label}),
    ...(node.testId != null && {testId: node.testId}),
    states: {...(node.states ?? {})},
  };
}

/** @param {SemanticNode} node */
function missingHostReference(node) {
  return {
    ok: false,
    inspectable: false,
    target: targetSummary(node),
    reason: 'no-host-reference',
    guidance: 'This semantic node is not an interactive control, so the session tree has no stable host reference for it. Inspect or explain the nearest control instead, or use a control selected by @eN, --id, or --role. Raw non-control host ids need separate CLI/tree support.',
  };
}

/**
 * Run one inspection request against the current interactive session.
 * The returned object is JSON-serializable and never includes input values, raw props or state values.
 *
 * @param {InspectRequest} request
 * @param {InspectContext} context
 */
export async function inspectSession(request, {call, tree, screen, required}) {
  if (!request || typeof request !== 'object') throw new Error('Expected an inspection request');
  if (request.name === 'profile') {
    if (request.action !== 'start' && request.action !== 'stop') throw new Error('Expected profile start or profile stop');
    const result = await call('profile', {action: request.action});
    return {ok: true, name: 'profile', ...result};
  }
  if (request.name !== 'inspect' && request.name !== 'explain') throw new Error('Expected inspect, explain or profile');
  if (!request.target) throw new Error(request.name + ' needs a selector');
  const node = required(screen, request.target);
  const target = targetSummary(node);
  const stored = node.ref ? tree.targets.get(node.ref) : null;
  if (!stored || stored.id == null) return {...missingHostReference(node), name: request.name};
  const result = await call(request.name, {id: stored.id});
  return {ok: true, name: request.name, target, ...result};
}
