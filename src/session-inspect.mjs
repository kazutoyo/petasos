// Session integration for node inspection, hit-test explanation and render profiling.
// CLI parsing and routing live outside this module; it receives the already parsed request.
import {findComponentDefinition, resolveOriginalPosition} from './source-map.mjs';

const NON_COMPONENT_KINDS = new Set([
  'host', 'host-text', 'root', 'fragment', 'mode', 'context-provider', 'context-consumer',
  'offscreen', 'suspense', 'suspense-list', 'profiler', 'throw', 'view-transition', 'activity',
]);

/**
 * @typedef {{ref?: string, role?: string, label?: string, testId?: string, states?: Record<string, unknown>}} SemanticNode
 * @typedef {Record<string, unknown>} Selector
 * @typedef {{name: 'inspect' | 'explain' | 'profile', target?: Selector, action?: 'start' | 'stop'}} InspectRequest
 * @typedef {{fileName: string, lineNumber?: number, columnNumber?: number, resolvedVia?: string}} ResolvedSource
 * @typedef {{depth?: number, kind?: string, name?: string, source?: ResolvedSource, generatedSource?: {lineNumber: number, columnNumber?: number}}} FiberEntry
 * @typedef {{
 *   call: (name: string, arg?: unknown) => Promise<any>,
 *   tree: {targets: Map<string, {id?: string | number}>},
 *   screen: unknown,
 *   required: (screen: unknown, target: Selector | undefined) => SemanticNode,
 *   sourceMap?: import('./source-map.mjs').ParsedSourceMap | null,
 *   bundleSource?: string | null,
 *   getBundleSource?: () => string | null,
 *   resolveSource?: (entry: FiberEntry) => ResolvedSource | null,
 * }} InspectContext
 */

/**
 * Fill missing `entry.source` entries via source-map lookup without ever guessing.
 * @param {any} result
 * @param {Pick<InspectContext, 'sourceMap' | 'bundleSource' | 'getBundleSource' | 'resolveSource'>} options
 */
function applySourceMapResolution(result, {sourceMap, bundleSource, getBundleSource, resolveSource}) {
  const fiber = result?.fiber;
  if (!fiber || !Array.isArray(fiber.ancestry)) return;
  if (!resolveSource && !sourceMap) return;

  let cachedBundle = bundleSource;
  let bundleRead = bundleSource !== undefined;
  const loadBundle = () => {
    if (!bundleRead) {
      bundleRead = true;
      cachedBundle = typeof getBundleSource === 'function' ? getBundleSource() : null;
    }
    return cachedBundle ?? null;
  };

  let changed = false;
  for (const entry of fiber.ancestry) {
    if (entry.source) continue;
    /** @type {ResolvedSource | null} */
    let resolved = null;
    if (resolveSource) {
      resolved = resolveSource(entry);
    } else if (sourceMap) {
      if (entry.generatedSource && typeof entry.generatedSource.lineNumber === 'number') {
        const pos = resolveOriginalPosition(sourceMap, entry.generatedSource.lineNumber, entry.generatedSource.columnNumber ?? 0);
        if (pos) {
          resolved = {
            fileName: pos.fileName,
            lineNumber: pos.lineNumber,
            columnNumber: pos.columnNumber,
            resolvedVia: 'source-map',
          };
        }
      } else if (entry.name && !NON_COMPONENT_KINDS.has(entry.kind)) {
        const src = loadBundle();
        const def = src ? findComponentDefinition(src, entry.name) : null;
        if (def) {
          const pos = resolveOriginalPosition(sourceMap, def.lineNumber, def.columnNumber, {preludeLines: 0});
          if (pos) {
            resolved = {
              fileName: pos.fileName,
              lineNumber: pos.lineNumber,
              columnNumber: pos.columnNumber,
              resolvedVia: 'source-map',
            };
          }
        }
      }
    }
    if (resolved) {
      entry.source = resolved;
      changed = true;
    }
  }
  if (changed) {
    fiber.sourceAvailable = fiber.ancestry.some(entry => Boolean(entry.source));
  }
}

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
export async function inspectSession(request, {call, tree, screen, required, sourceMap, bundleSource, getBundleSource, resolveSource}) {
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
  if (request.name === 'inspect') {
    applySourceMapResolution(result, {sourceMap, bundleSource, getBundleSource, resolveSource});
  }
  return {ok: true, name: request.name, target, ...result};
}
