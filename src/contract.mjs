// Mock-to-device contract recording and verification (Roadmap Step 5).
// Privacy-safe by default: records structural types/shapes only, unless a module.method is listed in allowValues.

/** @typedef {import('./types.d.ts').ContractShape} ContractShape */
/** @typedef {import('./types.d.ts').ContractEntry} ContractEntry */
/** @typedef {import('./types.d.ts').ContractMismatch} ContractMismatch */

/** Extract a deterministic structural shape from a JS value.
 * @param {unknown} value
 * @param {{allowValues?: boolean, maxDepth?: number}} [opts]
 * @returns {ContractShape} */
export function shapeOf(value, {allowValues = false, maxDepth = 6} = {}) {
  if (value === null) return {kind: 'null'};
  if (value === undefined) return {kind: 'undefined'};
  if (value instanceof Error) {
    /** @type {any} */ const err = value;
    return {kind: 'error', name: value.name || 'Error', ...(err.code != null ? {code: String(err.code)} : {})};
  }
  if (typeof value === 'boolean') return allowValues ? {kind: 'boolean', value} : {kind: 'boolean'};
  if (typeof value === 'number') return allowValues ? {kind: 'number', value} : {kind: 'number'};
  if (typeof value === 'string') return allowValues ? {kind: 'string', value} : {kind: 'string'};
  const t = typeof value;
  if (t === 'function') return {kind: 'function'};
  if (t !== 'object') return {kind: 'unknown'};
  if (maxDepth <= 0) return {kind: 'unknown'};
  if (Array.isArray(value)) {
    if (!value.length) return {kind: 'array', items: {kind: 'unknown'}};
    const itemShapes = value.map(v => shapeOf(v, {allowValues, maxDepth: maxDepth - 1}));
    return {kind: 'array', items: mergeShapes(itemShapes)};
  }
  /** @type {Record<string, ContractShape>} */
  const keys = {};
  for (const key of Object.keys(/** @type {Record<string, unknown>} */ (value)).sort()) {
    keys[key] = shapeOf(/** @type {Record<string, unknown>} */ (value)[key], {allowValues, maxDepth: maxDepth - 1});
  }
  return {kind: 'object', keys};
}

/** Merge multiple element shapes into a single shape or deduplicated union.
 * @param {ContractShape[]} shapes
 * @returns {ContractShape} */
function mergeShapes(shapes) {
  const unique = [];
  const seen = new Set();
  for (const s of shapes) {
    const key = JSON.stringify(s);
    if (!seen.has(key)) { seen.add(key); unique.push(s); }
  }
  if (unique.length === 1) return unique[0];
  return {kind: 'union', variants: unique};
}

/** Create a contract recorder for native module calls.
 * @param {{allowValues?: Iterable<string> | boolean, source?: 'device' | 'native-source' | 'simplified'}} [opts] */
export function createRecorder({allowValues = [], source = 'device'} = {}) {
  const allowed = typeof allowValues === 'boolean' ? allowValues : new Set(allowValues);
  /** @type {Map<string, ContractEntry>} */
  const map = new Map();
  return {
    /** @param {string} module @param {string} method @param {unknown} result @param {{error?: unknown}} [meta] */
    record(module, method, result, meta = {}) {
      const id = `${module}.${method}`;
      const keepValue = allowed === true || (allowed instanceof Set && allowed.has(id));
      const isError = 'error' in meta && meta.error !== undefined;
      const shape = isError
        ? shapeOf(meta.error instanceof Error ? meta.error : new Error(String(meta.error)), {allowValues: keepValue})
        : shapeOf(result, {allowValues: keepValue});
      map.set(id, {module, method, source, shape});
    },
    /** @returns {ContractEntry[]} */
    entries() {
      return [...map.values()].sort((a, b) => `${a.module}.${a.method}`.localeCompare(`${b.module}.${b.method}`));
    },
  };
}

/** Compare two structural shapes recursively and push mismatches.
 * @param {ContractShape} expected
 * @param {ContractShape} actual
 * @param {string} module
 * @param {string} method
 * @param {string} path
 * @param {ContractMismatch[]} out */
function diffShape(expected, actual, module, method, path, out) {
  if (expected.kind === 'unknown' || actual.kind === 'unknown') return;
  if (expected.kind === 'union' && Array.isArray(expected.variants)) {
    const matched = expected.variants.some(variant => {
      /** @type {ContractMismatch[]} */ const probe = [];
      diffShape(variant, actual, module, method, path, probe);
      return probe.length === 0;
    });
    if (!matched) out.push({module, method, path, kind: 'type-mismatch', expected: JSON.stringify(expected), actual: JSON.stringify(actual)});
    return;
  }
  if (expected.kind !== actual.kind) {
    const kind = expected.kind === 'error' || actual.kind === 'error' ? 'error-mismatch' : 'type-mismatch';
    out.push({module, method, path, kind, expected: expected.kind, actual: actual.kind});
    return;
  }
  if (expected.kind === 'error') {
    if (expected.code !== undefined && expected.code !== actual.code) {
      out.push({module, method, path: `${path}.code`, kind: 'value-mismatch', expected: String(expected.code), actual: String(actual.code)});
    }
    return;
  }
  if ('value' in expected && expected.value !== undefined) {
    if (!('value' in actual) || actual.value !== expected.value) {
      out.push({module, method, path, kind: 'value-mismatch', expected: JSON.stringify(expected.value), actual: JSON.stringify(actual.value)});
    }
    return;
  }
  if (expected.kind === 'array' && expected.items && actual.items) {
    diffShape(expected.items, actual.items, module, method, `${path}[]`, out);
    return;
  }
  if (expected.kind === 'object' && expected.keys && actual.keys) {
    for (const [key, expChild] of Object.entries(expected.keys)) {
      if (!Object.hasOwn(actual.keys, key)) {
        out.push({module, method, path: `${path}.${key}`, kind: 'missing-key', expected: expChild.kind, actual: 'missing'});
      } else {
        diffShape(expChild, actual.keys[key], module, method, `${path}.${key}`, out);
      }
    }
  }
}

/** Compare expected (device-recorded) contracts against actual (petasos mock) contracts.
 * @param {ContractEntry[]} expected
 * @param {ContractEntry[]} actual
 * @returns {{ok: boolean, checked: number, mismatches: ContractMismatch[]}} */
export function compareContracts(expected, actual) {
  /** @type {Map<string, ContractEntry>} */
  const actualById = new Map(actual.map(e => [`${e.module}.${e.method}`, e]));
  /** @type {ContractMismatch[]} */
  const mismatches = [];
  let checked = 0;
  for (const exp of expected) {
    checked++;
    const id = `${exp.module}.${exp.method}`;
    const act = actualById.get(id);
    if (!act) {
      mismatches.push({module: exp.module, method: exp.method, path: '$', kind: 'missing-entry', expected: exp.shape.kind, actual: 'missing'});
      continue;
    }
    diffShape(exp.shape, act.shape, exp.module, exp.method, '$', mismatches);
  }
  return {ok: mismatches.length === 0, checked, mismatches};
}
