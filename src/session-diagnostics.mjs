// Session-only diagnostics: bounded console and network history, deterministic network overrides,
// and privacy-safe native invocation counts. This module never records request headers or bodies.
import {STATUS_CODES} from 'node:http';
import {evaluateCoverageContracts} from './contract.mjs';
import {answer as answerNetwork} from './network.mjs';
import {redactFillValues} from './open-actions.mjs';

const LOG_LIMIT = 200;
const NETWORK_LIMIT = 200;
const NATIVE_METHOD_LIMIT = 512;
const CONTRACT_HISTORY_LIMIT = 32;
const TEXT_LIMIT = 4000;
const NAME_LIMIT = 200;
const URL_IN_TEXT = /\b(?:[a-z][a-z0-9+.-]*:\/\/|data:)[^\s<>"'`]+/gi;

function withoutUrlSecrets(candidate) {
  let suffix = '';
  while (/[),.;:!?\]]$/.test(candidate)) {
    suffix = candidate.slice(-1) + suffix;
    candidate = candidate.slice(0, -1);
  }
  try {
    const url = new URL(candidate);
    if (url.protocol === 'data:') return 'data:' + suffix;
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.href + suffix;
  } catch {
    return candidate.replace(/[?#].*$/, '').replace(/(:\/\/)[^/@\s]+@/, '$1') + suffix;
  }
}

/**
 * Remove URL credentials, queries, fragments and data payloads, then redact values submitted through fill/type.
 * @param {unknown} text @param {Iterable<string>} [secrets]
 */
export function sanitizeDiagnosticText(text, secrets = []) {
  return redactFillValues(String(text).replace(URL_IN_TEXT, withoutUrlSecrets), secrets).slice(0, TEXT_LIMIT);
}

/**
 * The request URL form kept in diagnostics: scheme, host and path only.
 * @param {unknown} raw @param {Iterable<string>} [secrets]
 */
export function sanitizeDiagnosticUrl(raw, secrets = []) {
  return redactFillValues(withoutUrlSecrets(String(raw)), secrets).slice(0, TEXT_LIMIT);
}

const strings = value => Array.isArray(value) ? value.map(String) : [];
const integer = (raw, name, minimum, maximum) => {
  if (!/^\d+$/.test(raw ?? '')) throw new Error(`Expected ${name} to be an integer from ${minimum} to ${maximum}`);
  const value = Number(raw);
  if (value < minimum || value > maximum) throw new Error(`Expected ${name} to be an integer from ${minimum} to ${maximum}`);
  return value;
};

/**
 * Create the diagnostics state for one runner. Nothing in this object is shared with another run.
 * @param {{secrets?: Iterable<string>, contracts?: {entries: import('./types.d.ts').ContractEntry[], allowValues?: string[], file?: string} | null}} [options]
 */
export function createSessionDiagnostics({secrets = [], contracts = null} = {}) {
  const logs = [];
  const requests = [];
  const activeRequests = new Map();
  const nativeCounts = new Map();
  const nativeModules = new Set();
  /** @type {Map<string, import('./types.d.ts').ContractEntry>} */
  const observedContracts = new Map();
  /** @type {Map<string, import('./types.d.ts').ContractEntry[]>} */
  const observedContractHistory = new Map();
  /** @type {Map<string, Set<string>>} */
  const observedContractShapeKeys = new Map();
  const controlledErrors = new Set();
  /** @type {{offline: boolean, delayMs: number, failStatus: number | null}} */
  const overrides = {offline: false, delayMs: 0, failStatus: null};
  let logsDropped = 0;
  let requestsDropped = 0;
  let requestsTotal = 0;
  let nativeTotal = 0;
  let nativeDropped = 0;
  let contractsDropped = false;

  function recordConsole(message) {
    const level = String(message.level ?? 'info').toLowerCase();
    if (!['warn', 'warning', 'error', 'fatal'].includes(level)) return;
    if (logs.length >= LOG_LIMIT) {
      logsDropped++;
      return;
    }
    logs.push({level: level === 'warning' ? 'warn' : level, message: sanitizeDiagnosticText(message.message ?? '', secrets)});
  }

  function recordRequest(message) {
    const entry = {
      id: message.id,
      method: String(message.method ?? 'GET').toUpperCase(),
      url: sanitizeDiagnosticUrl(message.url, secrets),
    };
    requestsTotal++;
    if (activeRequests.size >= NETWORK_LIMIT) activeRequests.delete(activeRequests.keys().next().value);
    activeRequests.set(message.id, entry);
    requests.push(entry);
    if (requests.length > NETWORK_LIMIT) {
      requests.shift();
      requestsDropped++;
    }
  }

  function recordResult(result) {
    const entry = activeRequests.get(result.id) ?? [...requests].reverse().find(item => item.id === result.id);
    activeRequests.delete(result.id);
    if (!entry) return;
    if (result.error) entry.error = sanitizeDiagnosticText(result.error, secrets);
    else if (typeof result.status === 'number') entry.status = result.status;
  }

  async function answer(network, message, signal) {
    recordRequest(message);
    const delayMs = overrides.delayMs;
    let result;
    if (overrides.offline) {
      controlledErrors.add(message.id);
      result = {id: message.id, error: `Network request failed: ${message.method} ${message.url}`};
    } else if (overrides.failStatus != null) {
      result = {
        id: message.id,
        url: message.url,
        status: overrides.failStatus,
        statusText: STATUS_CODES[overrides.failStatus] ?? 'Session status override',
        headers: [],
        body: null,
      };
    } else {
      result = await answerNetwork(network, message, signal);
    }
    if (delayMs > 0) {
      const existing = Number(result.delay);
      result = {...result, delay: (Number.isFinite(existing) && existing > 0 ? existing : 0) + delayMs};
    }
    recordResult(result);
    return result;
  }

  function recordNativeCall(message) {
    if (Number.isSafeInteger(message.overflow) && message.overflow > 0) {
      const overflow = Math.min(message.overflow, 1000000);
      nativeTotal += overflow;
      nativeDropped += overflow;
      return;
    }
    if (typeof message.module !== 'string' || typeof message.method !== 'string') return;
    const count = Number.isSafeInteger(message.count) && message.count > 0 ? Math.min(message.count, 1000000) : 1;
    nativeTotal += count;
    const module = message.module.slice(0, NAME_LIMIT);
    nativeModules.add(module);
    const name = `${module}.${message.method.slice(0, NAME_LIMIT)}`;
    const existing = nativeCounts.get(name);
    if (existing) nativeCounts.set(name, existing + count);
    else if (nativeCounts.size < NATIVE_METHOD_LIMIT) nativeCounts.set(name, count);
    else nativeDropped += count;
  }

  function recordNativeContract(message) {
    if (Number.isSafeInteger(message.overflow) && message.overflow > 0) {
      contractsDropped = true;
      return;
    }
    if (typeof message.module !== 'string' || typeof message.method !== 'string') return;
    if (!message.shape || typeof message.shape !== 'object' || Array.isArray(message.shape)) return;
    const module = message.module.slice(0, NAME_LIMIT);
    const method = message.method.slice(0, NAME_LIMIT);
    const name = `${module}.${method}`;
    if (!observedContracts.has(name) && observedContracts.size >= NATIVE_METHOD_LIMIT) {
      contractsDropped = true;
      return;
    }
    /** @type {import('./types.d.ts').ContractEntry} */
    const entry = {module, method, source: 'simplified', shape: message.shape};
    observedContracts.set(name, entry);
    let history = observedContractHistory.get(name);
    let seen = observedContractShapeKeys.get(name);
    if (!history || !seen) {
      history = [];
      seen = new Set();
      observedContractHistory.set(name, history);
      observedContractShapeKeys.set(name, seen);
    }
    let shapeKey;
    try { shapeKey = JSON.stringify(message.shape); } catch { contractsDropped = true; return; }
    if (!seen.has(shapeKey)) {
      if (history.length >= CONTRACT_HISTORY_LIMIT) {
        contractsDropped = true;
      } else {
        seen.add(shapeKey);
        history.push(entry);
      }
    }
  }

  const copyOverrides = () => ({offline: overrides.offline, delayMs: overrides.delayMs, failStatus: overrides.failStatus});
  const copyRequest = entry => Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined));
  const logsSnapshot = () => ({
    logs: logs.map(({level, message}) => ({level, message: sanitizeDiagnosticText(message, secrets)})),
    dropped: logsDropped,
    limit: LOG_LIMIT,
  });
  const networkSnapshot = () => ({
    entries: requests.map(copyRequest),
    total: requestsTotal,
    dropped: requestsDropped,
    limit: NETWORK_LIMIT,
    overrides: copyOverrides(),
  });
  const nativeSnapshot = () => ({
    calls: [...nativeCounts].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => ({name, count})),
    total: nativeTotal,
    dropped: nativeDropped,
    limit: NATIVE_METHOD_LIMIT,
  });

  function networkCommand(args) {
    const usage = 'Expected network list|offline|reset|delay <ms>|fail <status>';
    const [action, value, extra] = args;
    if (!action || extra !== undefined) throw new Error(usage);
    if (action === 'list') {
      if (value !== undefined) throw new Error(usage);
      return networkSnapshot();
    }
    if (action === 'offline') {
      if (value !== undefined) throw new Error(usage);
      overrides.offline = true;
      return {overrides: copyOverrides()};
    }
    if (action === 'reset') {
      if (value !== undefined) throw new Error(usage);
      overrides.offline = false;
      overrides.delayMs = 0;
      overrides.failStatus = null;
      return {overrides: copyOverrides()};
    }
    if (action === 'delay') {
      if (value === undefined) throw new Error(usage);
      overrides.delayMs = integer(value, 'milliseconds', 0, 60000);
      return {overrides: copyOverrides()};
    }
    if (action === 'fail') {
      if (value === undefined) throw new Error(usage);
      overrides.failStatus = integer(value, 'HTTP status', 400, 599);
      return {overrides: copyOverrides()};
    }
    throw new Error(usage);
  }

  async function nativeReport(call) {
    const report = await call('report');
    if (!report || typeof report !== 'object' || Array.isArray(report)) throw new Error('The host returned no native report');
    return {
      missingModules: strings(report.turboModules),
      unsupported: strings(report.unsupported),
      ignored: strings(report.ignored),
      empty: strings(report.empty),
      omissions: strings(report.omissions),
      minified: report.minified === true,
    };
  }

  async function nativeCommand(args, call) {
    const usage = 'Expected native calls|missing|coverage|contracts';
    const [action, extra] = args;
    if (!action || extra !== undefined) throw new Error(usage);
    if (action === 'calls') return nativeSnapshot();
    if (action === 'contracts') {
      const entries = [...observedContracts.values()].sort((a, b) => `${a.module}.${a.method}`.localeCompare(`${b.module}.${b.method}`));
      return {
        entries,
        attached: contracts ? {file: contracts.file ?? null, count: contracts.entries.length} : null,
      };
    }
    if (!['missing', 'coverage'].includes(action)) throw new Error(usage);
    const report = await nativeReport(call);
    if (action === 'missing') return report;
    const calls = nativeSnapshot();
    /** @type {import('./types.d.ts').ContractEntry[]} */
    const observedHistory = [];
    for (const history of observedContractHistory.values()) {
      for (const entry of history) observedHistory.push(entry);
    }
    const verification = contracts
      ? evaluateCoverageContracts(contracts.entries, observedHistory, nativeCounts.keys(), {
          file: contracts.file,
          uncountedCalls: calls.dropped,
          overflow: contractsDropped,
        })
      : {
          status: 'unknown',
          evidence: 'none',
          reason: 'No device-recorded native contract comparison is attached to this session.',
        };
    return {
      verification,
      coverage: {
        modules: nativeModules.size,
        methods: calls.calls.length,
        calls: calls.total,
        uncountedCalls: calls.dropped,
        missingModules: report.missingModules.length,
        unsupported: report.unsupported.length,
      },
    };
  }

  async function handle(request, call) {
    if (!request || typeof request !== 'object') throw new Error('Expected a diagnostics request object');
    const args = request.args ?? [];
    if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) throw new Error('Expected diagnostics args to be strings');
    if (request.name === 'logs') {
      if (args.length) throw new Error('Expected logs without arguments');
      return logsSnapshot();
    }
    if (request.name === 'network') return networkCommand(args);
    if (request.name === 'native') return nativeCommand(args, call);
    throw new Error('Expected diagnostics request name logs, network or native');
  }

  return {
    answer,
    handle,
    recordConsole,
    recordNativeCall,
    recordNativeContract,
    /** Offline failures are intentional simulation, not unanswered application mocks. */
    controlledError(id) {
      const yes = controlledErrors.has(id);
      controlledErrors.delete(id);
      return yes;
    },
  };
}
