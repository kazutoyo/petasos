// Mock-to-device contract recording and verification (Roadmap Step 5).
// Privacy-safe by default: records structural types/shapes only, unless a module.method is listed in allowValues.

/** @typedef {import('./types.d.ts').ContractShape} ContractShape */
/** @typedef {import('./types.d.ts').ContractEntry} ContractEntry */
/** @typedef {import('./types.d.ts').ContractMismatch} ContractMismatch */
/** @typedef {import('./types.d.ts').NativeCoverageVerification} NativeCoverageVerification */

const VALID_SOURCES = new Set(['device', 'native-source', 'simplified']);
const VALID_KINDS = new Set([
  'null', 'undefined', 'boolean', 'number', 'string',
  'array', 'object', 'function', 'error', 'union', 'unknown',
]);

/** Validate a ContractShape object recursively.
 * @param {unknown} shape
 * @param {string} path
 * @returns {ContractShape} */
export function validateContractShape(shape, path = '$') {
  if (!shape || typeof shape !== 'object' || Array.isArray(shape)) {
    throw new Error(`Invalid contract shape at ${path}: expected an object`);
  }
  const s = /** @type {Record<string, unknown>} */ (shape);
  if (typeof s.kind !== 'string' || !VALID_KINDS.has(s.kind)) {
    throw new Error(`Invalid contract shape kind at ${path}: ${String(s.kind)}`);
  }
  if (s.truncated !== undefined && typeof s.truncated !== 'boolean') {
    throw new Error(`Invalid contract shape truncated flag at ${path}: expected a boolean`);
  }
  if (s.kind === 'array' && s.items !== undefined) {
    validateContractShape(s.items, `${path}[]`);
  }
  if (s.kind === 'object' && s.keys !== undefined) {
    if (!s.keys || typeof s.keys !== 'object' || Array.isArray(s.keys)) {
      throw new Error(`Invalid contract object keys at ${path}`);
    }
    for (const [k, v] of Object.entries(/** @type {Record<string, unknown>} */ (s.keys))) {
      validateContractShape(v, `${path}.${k}`);
    }
  }
  if (s.kind === 'union' && s.variants !== undefined) {
    if (!Array.isArray(s.variants)) {
      throw new Error(`Invalid contract union variants at ${path}`);
    }
    s.variants.forEach((v, i) => validateContractShape(v, `${path}|${i}`));
  }
  return /** @type {ContractShape} */ (shape);
}

/** Check whether a ContractShape contains any literal expected value.
 * @param {ContractShape} shape
 * @returns {boolean} */
export function shapeHasLiteralValue(shape) {
  if (!shape || typeof shape !== 'object') return false;
  if ('value' in shape && shape.value !== undefined) return true;
  if (shape.kind === 'array' && shape.items) return shapeHasLiteralValue(shape.items);
  if (shape.kind === 'object' && shape.keys) {
    return Object.values(shape.keys).some(shapeHasLiteralValue);
  }
  if (shape.kind === 'union' && Array.isArray(shape.variants)) {
    return shape.variants.some(shapeHasLiteralValue);
  }
  return false;
}

/** Parse and validate a contract file (either ContractEntry[] or {version?: 1, allowValues?: string[], entries: ContractEntry[]}).
 * @param {unknown} raw
 * @returns {{entries: ContractEntry[], allowValues: string[]}} */
export function parseContracts(raw) {
  let rawEntries;
  /** @type {Set<string>} */
  const allowValues = new Set();
  if (Array.isArray(raw)) {
    rawEntries = raw;
  } else if (raw && typeof raw === 'object') {
    const obj = /** @type {Record<string, unknown>} */ (raw);
    if (obj.version !== undefined && obj.version !== 1) {
      throw new Error(`Unsupported contract file version: ${String(obj.version)}`);
    }
    if (!Array.isArray(obj.entries)) {
      throw new Error('Contract file must be an array of entries or an object with an entries array');
    }
    if (obj.allowValues !== undefined) {
      if (!Array.isArray(obj.allowValues) || obj.allowValues.some(v => typeof v !== 'string')) {
        throw new Error('Contract file allowValues must be an array of strings');
      }
      for (const id of obj.allowValues) allowValues.add(id);
    }
    rawEntries = obj.entries;
  } else {
    throw new Error('Contract file must be a JSON array or object');
  }
  /** @type {ContractEntry[]} */
  const entries = [];
  for (let i = 0; i < rawEntries.length; i++) {
    const item = rawEntries[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`Invalid contract entry at index ${i}: expected an object`);
    }
    const rec = /** @type {Record<string, unknown>} */ (item);
    if (typeof rec.module !== 'string' || !rec.module) {
      throw new Error(`Invalid contract entry at index ${i}: module must be a non-empty string`);
    }
    if (typeof rec.method !== 'string' || !rec.method) {
      throw new Error(`Invalid contract entry at index ${i}: method must be a non-empty string`);
    }
    if (typeof rec.source !== 'string' || !VALID_SOURCES.has(rec.source)) {
      throw new Error(`Invalid contract entry at index ${i}: source must be device, native-source or simplified`);
    }
    const shape = validateContractShape(rec.shape, `${rec.module}.${rec.method}`);
    if (shapeHasLiteralValue(shape)) allowValues.add(`${rec.module}.${rec.method}`);
    entries.push({
      module: rec.module,
      method: rec.method,
      source: /** @type {'device' | 'native-source' | 'simplified'} */ (rec.source),
      shape,
    });
  }
  return {entries, allowValues: [...allowValues].sort()};
}

/** Wrap a native module object so calls (sync and Promise-returning) record privacy-safe shapes.
 * Safe to use in React Native / Hermes on a real device or in Node tests.
 * @template {object} T
 * @param {string} moduleName
 * @param {T} target
 * @param {{record: (module: string, method: string, result: unknown, meta?: {error?: unknown}) => void}} recorder
 * @returns {T} */
export function instrumentModule(moduleName, target, recorder) {
  if (!target || (typeof target !== 'object' && typeof target !== 'function')) return target;
  const wrappedFns = new Map();
  return new Proxy(target, {
    get(obj, key, receiver) {
      const value = Reflect.get(obj, key, receiver);
      if (typeof key !== 'string' || typeof value !== 'function') return value;
      const cached = wrappedFns.get(key);
      if (cached?.value === value) return cached.proxy;
      const proxy = new Proxy(value, {
        apply(fn, thisArg, args) {
          let result;
          try {
            result = Reflect.apply(fn, thisArg, args);
          } catch (error) {
            try { recorder.record(moduleName, key, undefined, {error}); } catch {}
            throw error;
          }
          if (result && (typeof result === 'object' || typeof result === 'function') && typeof result.then === 'function') {
            result.then(
              resolved => { try { recorder.record(moduleName, key, resolved); } catch {} },
              error => { try { recorder.record(moduleName, key, undefined, {error}); } catch {} },
            );
          } else {
            try { recorder.record(moduleName, key, result); } catch {}
          }
          return result;
        },
      });
      wrappedFns.set(key, {value, proxy});
      return proxy;
    },
  });
}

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
 * @param {ContractMismatch[]} out
 * @param {{incomplete: boolean}} [state] */
function diffShape(expected, actual, module, method, path, out, state = {incomplete: false}) {
  if (expected.kind === 'unknown' || actual.kind === 'unknown') {
    state.incomplete = true;
    return;
  }
  if (actual.kind === 'union' && Array.isArray(actual.variants)) {
    if (actual.variants.length === 0) {
      state.incomplete = true;
      return;
    }
    for (const variant of actual.variants) {
      diffShape(expected, variant, module, method, path, out, state);
    }
    return;
  }
  if (expected.kind === 'union' && Array.isArray(expected.variants)) {
    let matchedComplete = false;
    let matchedIncomplete = false;
    for (const variant of expected.variants) {
      /** @type {ContractMismatch[]} */ const probe = [];
      const probeState = {incomplete: false};
      diffShape(variant, actual, module, method, path, probe, probeState);
      if (probe.length === 0) {
        if (probeState.incomplete) matchedIncomplete = true;
        else matchedComplete = true;
      }
    }
    if (!matchedComplete && !matchedIncomplete) {
      out.push({module, method, path, kind: 'type-mismatch', expected: JSON.stringify(expected), actual: JSON.stringify(actual)});
    } else if (!matchedComplete && matchedIncomplete) {
      state.incomplete = true;
    }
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
  if (expected.truncated || actual.truncated) {
    state.incomplete = true;
  }
  if (expected.kind === 'array' && expected.items && actual.items) {
    diffShape(expected.items, actual.items, module, method, `${path}[]`, out, state);
    return;
  }
  if (expected.kind === 'object' && expected.keys && actual.keys) {
    for (const [key, expChild] of Object.entries(expected.keys)) {
      if (!Object.hasOwn(actual.keys, key)) {
        if (actual.truncated) {
          state.incomplete = true;
        } else {
          out.push({module, method, path: `${path}.${key}`, kind: 'missing-key', expected: expChild.kind, actual: 'missing'});
        }
      } else {
        diffShape(expChild, actual.keys[key], module, method, `${path}.${key}`, out, state);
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

/** Evaluate session native coverage against an attached contract file.
 * Only entries with `source === 'device'` count as device verification evidence.
 * @param {ContractEntry[]} expectedEntries
 * @param {ContractEntry[]} actualEntries
 * @param {Iterable<string>} calledMethods
 * @param {{file?: string, uncountedCalls?: number, overflow?: boolean}} [opts]
 * @returns {NativeCoverageVerification} */
export function evaluateCoverageContracts(expectedEntries, actualEntries, calledMethods, {file, uncountedCalls = 0, overflow = false} = {}) {
  /** @type {Map<string, ContractEntry>} */
  const expectedById = new Map(expectedEntries.map(e => [`${e.module}.${e.method}`, e]));
  /** @type {Map<string, ContractEntry[]>} */
  const actualById = new Map();
  for (const entry of actualEntries) {
    const id = `${entry.module}.${entry.method}`;
    let list = actualById.get(id);
    if (!list) {
      list = [];
      actualById.set(id, list);
    }
    list.push(entry);
  }
  const observedIds = new Set([...calledMethods, ...actualById.keys()]);
  const deviceExpectedCount = expectedEntries.filter(e => e.source === 'device').length;
  const uncounted = Number.isFinite(uncountedCalls) && uncountedCalls > 0 ? uncountedCalls : 0;
  const discarded = uncounted > 0 || Boolean(overflow);

  /** @type {ContractMismatch[]} */
  const mismatches = [];
  /** @type {string[]} */
  const unverifiedCalls = [];
  const sources = {device: 0, 'native-source': 0, simplified: 0};
  let checked = 0;
  let matched = 0;
  let deviceMatched = 0;

  for (const id of [...observedIds].sort()) {
    const exp = expectedById.get(id);
    const actualList = actualById.get(id);
    if (!exp) {
      unverifiedCalls.push(id);
      continue;
    }
    if (!actualList || actualList.length === 0) {
      // Called in session, but no response shape was observed (e.g. pending async or unrecorded).
      unverifiedCalls.push(id);
      continue;
    }
    checked++;
    sources[exp.source]++;
    const before = mismatches.length;
    const state = {incomplete: false};
    for (const act of actualList) {
      diffShape(exp.shape, act.shape, exp.module, exp.method, '$', mismatches, state);
    }
    if (mismatches.length === before) {
      if (state.incomplete) {
        unverifiedCalls.push(id);
      } else {
        matched++;
        if (exp.source === 'device') deviceMatched++;
        else unverifiedCalls.push(id);
      }
    }
  }

  /** @type {'verified' | 'partial' | 'mismatch' | 'unknown'} */
  let status;
  /** @type {'device-contract' | 'contract' | 'none'} */
  let evidence;
  let reason;

  if (mismatches.length > 0) {
    status = 'mismatch';
    evidence = deviceExpectedCount > 0 ? 'device-contract' : 'contract';
    reason = `${mismatches.length} native contract mismatch(es) detected against the attached contract.`;
  } else if (deviceExpectedCount === 0) {
    status = 'unknown';
    evidence = 'none';
    reason = 'Attached contract contains no device-recorded entries.';
  } else if (deviceMatched === 0) {
    status = 'unknown';
    evidence = 'device-contract';
    reason = discarded
      ? 'No observed session native calls matched a device-recorded contract entry, and additional calls or observations were discarded.'
      : 'No observed session native calls matched a device-recorded contract entry.';
  } else if (unverifiedCalls.length === 0 && !discarded) {
    status = 'verified';
    evidence = 'device-contract';
    reason = `All ${deviceMatched} observed session native call(s) matched device-recorded contracts.`;
  } else if (unverifiedCalls.length === 0 && discarded) {
    status = 'partial';
    evidence = 'device-contract';
    reason = `${deviceMatched} observed session native call(s) matched device-recorded contracts, but additional calls or contract observations were discarded (uncountedCalls: ${uncounted}).`;
  } else {
    status = 'partial';
    evidence = 'device-contract';
    reason = discarded
      ? `${deviceMatched} of ${deviceMatched + unverifiedCalls.length} observed session native call(s) matched device-recorded contracts, and additional calls or contract observations were discarded (uncountedCalls: ${uncounted}).`
      : `${deviceMatched} of ${deviceMatched + unverifiedCalls.length} observed session native call(s) matched device-recorded contracts.`;
  }

  return {
    status,
    evidence,
    reason,
    ...(file !== undefined && {file}),
    checked,
    matched,
    deviceMatched,
    mismatches,
    unverifiedCalls,
    sources,
  };
}
