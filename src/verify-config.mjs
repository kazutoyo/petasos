// CLI parsing, config loading, selector validation, and plan resolution for `petasos verify`.
import {randomBytes} from 'node:crypto';
import {readFileSync, statSync} from 'node:fs';
import {dirname, isAbsolute, relative, resolve} from 'node:path';
import {DEVICE_PRESETS, mergeDeviceEnvs, resolveClockOption, resolveDeviceOption} from './device.mjs';
import {findProject} from './project.mjs';
import {parseSession} from './session-actions.mjs';
import {replaySecrets} from './session-flows.mjs';
import {redactedErrorMessage} from './session-redaction.mjs';

const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_DEVICES = 16;
const MAX_FONT_SCALES = 8;
const MAX_MATRIX_CASES = 32;
const MAX_CHECKS = 50;
const FONT_SCALE_MIN = 0.5;
const FONT_SCALE_MAX = 4.0;
const MAX_SCROLLS_MIN = 0;
const MAX_SCROLLS_MAX = 50;
const DEFAULT_MAX_SCROLLS = 12;
const SETTLE_MS_MIN = 0;
const SETTLE_MS_MAX = 30000;
const DEFAULT_SETTLE_MS = 3000;
const TIMEOUT_MS_MIN = 1000;
const TIMEOUT_MS_MAX = 120000;
const DEFAULT_TIMEOUT_MS = 30000;
const CONCURRENCY_MIN = 1;
const CONCURRENCY_MAX = 4;
const DEFAULT_CONCURRENCY = 1;
const DEFAULT_FONT_SCALES = [1, 2];

const LINK_PATTERN = /^[a-z][a-z0-9+.-]*:/i;
const REF_SELECTOR_PATTERN = /^@e\d+$/i;
const SECRET_PLACEHOLDER_PATTERN = /\$\{(PETASOS_SECRET_[A-Z0-9_]+)\}/g;

const DIAGNOSTIC_KINDS = new Set(['clipping', 'overlap', 'labels', 'replay', 'screenshots']);
const CONFIG_KEYS = new Set([
  'version', 'link', 'devices', 'fontScales', 'colorScheme', 'clock', 'initialProps',
  'flow', 'settleMs', 'timeoutMs', 'maxScrolls', 'checks', 'diagnostics', 'failOn',
]);
const CHECKS_KEYS = new Set(['reachable']);
const REACHABLE_ENTRY_KEYS = new Set(['selector', 'scrollContainer', 'maxScrolls', 'allowDisabled']);

const BOOL_FLAGS = new Set(['--allow-mismatch', '--json']);
const SINGLE_VALUE_FLAGS = new Set([
  '--config', '--color-scheme', '--flow', '--scroll-container', '--max-scrolls',
  '--settle-ms', '--timeout', '--concurrency', '--clock', '--initial-props',
  '--modules', '--artifacts-dir', '--diagnostics', '--fail-on',
]);
const REPEAT_VALUE_FLAGS = new Set(['--device', '--font-scale', '--reachable']);

/**
 * Error thrown for invalid CLI flags, config files, selectors, flows, or setup (exit code 2).
 */
export class VerifyUsageError extends Error {
  /** @param {string} message @param {string} [code] */
  constructor(message, code = 'INVALID_USAGE') {
    super(message);
    this.name = 'VerifyUsageError';
    this.code = code;
    this.exitCode = 2;
  }
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {string} raw @param {string} name @param {number} min @param {number} max @returns {number} */
function parseIntegerInRange(raw, name, min, max) {
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < min || raw > max) {
      throw new VerifyUsageError(`${name} must be an integer in ${min}..${max}, got ${JSON.stringify(raw)}`, 'INVALID_VALUE');
    }
    return raw;
  }
  const text = String(raw).trim();
  if (!/^-?\d+$/.test(text)) {
    throw new VerifyUsageError(`${name} must be an integer in ${min}..${max}, got ${JSON.stringify(raw)}`, 'INVALID_VALUE');
  }
  const num = Number(text);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    throw new VerifyUsageError(`${name} must be an integer in ${min}..${max}, got ${JSON.stringify(raw)}`, 'INVALID_VALUE');
  }
  return num;
}

/** @param {string | number} raw @returns {number} */
function parseFontScale(raw) {
  const num = typeof raw === 'number' ? raw : (typeof raw === 'string' && raw.trim() !== '' ? Number(raw.trim()) : NaN);
  if (!Number.isFinite(num) || num < FONT_SCALE_MIN || num > FONT_SCALE_MAX) {
    throw new VerifyUsageError(
      `fontScale must be a finite number in [${FONT_SCALE_MIN}, ${FONT_SCALE_MAX}], got ${JSON.stringify(raw)}`,
      'INVALID_FONT_SCALE',
    );
  }
  return num;
}

/** @param {string} raw @returns {string[]} */
function splitList(raw) {
  return raw.split(',').map(part => part.trim()).filter(Boolean);
}

/** @param {string} raw @param {string} flag @returns {import('./types.d.ts').VerifyDiagnosticKind[]} */
function parseDiagnosticsList(raw, flag) {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const items = splitList(trimmed);
  /** @type {import('./types.d.ts').VerifyDiagnosticKind[]} */
  const unique = [];
  for (const item of items) {
    if (!DIAGNOSTIC_KINDS.has(item)) {
      throw new VerifyUsageError(
        `Invalid ${flag} value "${item}". Expected a comma-separated subset of: ${[...DIAGNOSTIC_KINDS].join(', ')}`,
        'INVALID_DIAGNOSTIC',
      );
    }
    const kind = /** @type {import('./types.d.ts').VerifyDiagnosticKind} */ (item);
    if (!unique.includes(kind)) unique.push(kind);
  }
  return unique;
}

/**
 * Parse a verify selector string into a typed query.
 * Rejects ephemeral `@eN` session refs.
 * @param {string} raw
 * @returns {import('./types.d.ts').VerifySelectorQuery}
 */
export function parseSelector(raw) {
  if (typeof raw !== 'string') throw new VerifyUsageError('Selector must be a string', 'INVALID_SELECTOR');
  const trimmed = raw.trim();
  if (!trimmed) throw new VerifyUsageError('Selector must not be empty', 'INVALID_SELECTOR');
  if (REF_SELECTOR_PATTERN.test(trimmed)) {
    throw new VerifyUsageError(
      `Ephemeral ref selector "${trimmed}" is not allowed in verify; use id:<testId>, label:<label>, role:<role>[/<label>], or plain text`,
      'INVALID_SELECTOR',
    );
  }
  if (trimmed.startsWith('id:')) {
    const testId = trimmed.slice(3);
    if (!testId.trim()) throw new VerifyUsageError(`Selector "${raw}" has an empty testId`, 'INVALID_SELECTOR');
    return {testId};
  }
  if (trimmed.startsWith('#')) {
    const testId = trimmed.slice(1);
    if (!testId.trim()) throw new VerifyUsageError(`Selector "${raw}" has an empty testId`, 'INVALID_SELECTOR');
    return {testId};
  }
  if (trimmed.startsWith('label:')) {
    const label = trimmed.slice(6);
    if (!label) throw new VerifyUsageError(`Selector "${raw}" has an empty label`, 'INVALID_SELECTOR');
    return {label};
  }
  if (trimmed.startsWith('role:')) {
    const rest = trimmed.slice(5);
    const slash = rest.indexOf('/');
    if (slash === -1) {
      const role = rest.trim();
      if (!role) throw new VerifyUsageError(`Selector "${raw}" has an empty role`, 'INVALID_SELECTOR');
      return {role};
    }
    const role = rest.slice(0, slash).trim();
    const label = rest.slice(slash + 1);
    if (!role) throw new VerifyUsageError(`Selector "${raw}" has an empty role`, 'INVALID_SELECTOR');
    if (!label) throw new VerifyUsageError(`Selector "${raw}" has an empty label`, 'INVALID_SELECTOR');
    return {role, label};
  }
  return {any: trimmed};
}

/** @param {string} flagName @returns {string} */
function camelFlag(flagName) {
  return flagName.slice(2).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

/**
 * Parse raw CLI arguments for `petasos verify`.
 * @param {string[]} args
 */
export function parseVerifyArgs(args) {
  /** @type {{
   *   link?: string,
   *   config?: string,
   *   devices: string[],
   *   fontScales: string[],
   *   colorScheme?: string,
   *   flow?: string,
   *   reachable: string[],
   *   scrollContainer?: string,
   *   maxScrolls?: string,
   *   settleMs?: string,
   *   timeout?: string,
   *   concurrency?: string,
   *   clock?: string,
   *   initialProps?: string,
   *   modules?: string,
   *   allowMismatch: boolean,
   *   artifactsDir?: string,
   *   diagnostics?: string,
   *   failOn?: string,
   *   json: boolean,
   * }} */
  const parsed = {
    devices: [],
    fontScales: [],
    reachable: [],
    allowMismatch: false,
    json: false,
  };
  /** @type {Set<string>} */
  const seenSingle = new Set();

  for (let i = 0; i < args.length; i++) {
    const raw = args[i];
    if (typeof raw !== 'string') throw new VerifyUsageError('CLI arguments must be strings', 'INVALID_USAGE');
    const eq = raw.indexOf('=');
    const name = eq === -1 ? raw : raw.slice(0, eq);
    const inline = eq === -1 ? undefined : raw.slice(eq + 1);

    if (BOOL_FLAGS.has(name)) {
      if (inline !== undefined) throw new VerifyUsageError(`${name} does not accept a value`, 'INVALID_USAGE');
      parsed[/** @type {'allowMismatch' | 'json'} */ (camelFlag(name))] = true;
      continue;
    }

    if (SINGLE_VALUE_FLAGS.has(name)) {
      if (seenSingle.has(name)) throw new VerifyUsageError(`Duplicate option ${name}`, 'DUPLICATE_OPTION');
      seenSingle.add(name);
      const value = inline !== undefined ? inline : args[++i];
      if (value === undefined || (value === '' && name !== '--diagnostics' && name !== '--fail-on')) {
        throw new VerifyUsageError(`${name} needs a value`, 'MISSING_VALUE');
      }
      parsed[camelFlag(name)] = value;
      continue;
    }

    if (REPEAT_VALUE_FLAGS.has(name)) {
      const value = inline !== undefined ? inline : args[++i];
      if (value === undefined || value === '') {
        throw new VerifyUsageError(`${name} needs a value`, 'MISSING_VALUE');
      }
      if (name === '--device') {
        if (value.trim().startsWith('{')) parsed.devices.push(value);
        else parsed.devices.push(...splitList(value));
      } else if (name === '--font-scale') {
        const parts = splitList(value);
        if (!parts.length) throw new VerifyUsageError('--font-scale needs a value', 'MISSING_VALUE');
        parsed.fontScales.push(...parts);
      } else if (name === '--reachable') {
        parsed.reachable.push(value);
      }
      continue;
    }

    if (name.startsWith('-')) {
      throw new VerifyUsageError(`Unknown option ${name}`, 'UNKNOWN_OPTION');
    }

    if (parsed.link !== undefined) {
      throw new VerifyUsageError(`Unexpected positional argument "${raw}" (only one [link] is allowed)`, 'INVALID_USAGE');
    }
    parsed.link = raw;
  }

  return parsed;
}

/** @param {string} configPath @param {string} [cwd] */
export function loadVerifyConfig(configPath, cwd = process.cwd()) {
  if (typeof configPath !== 'string' || !configPath.trim()) {
    throw new VerifyUsageError('--config needs a path', 'INVALID_CONFIG');
  }
  const file = resolve(cwd, configPath);
  let text;
  try {
    if (statSync(file).size > MAX_CONFIG_BYTES) {
      throw new VerifyUsageError(`Config file ${file} is larger than 1 MB`, 'INVALID_CONFIG');
    }
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error instanceof VerifyUsageError) throw error;
    throw new VerifyUsageError(`Cannot read config file ${file}: ${error instanceof Error ? error.message : String(error)}`, 'INVALID_CONFIG');
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new VerifyUsageError(`Invalid JSON in config file ${file}: ${error instanceof Error ? error.message : String(error)}`, 'INVALID_CONFIG');
  }

  if (!isPlainObject(data)) {
    throw new VerifyUsageError(`Config file ${file} must contain a JSON object`, 'INVALID_CONFIG');
  }
  for (const key of Object.keys(data)) {
    if (!CONFIG_KEYS.has(key)) {
      throw new VerifyUsageError(`Unknown key "${key}" in verify config ${file}`, 'INVALID_CONFIG');
    }
  }
  if (data.version !== 1) {
    throw new VerifyUsageError(`Config file ${file} must have "version": 1, got ${JSON.stringify(data.version)}`, 'INVALID_CONFIG');
  }

  const configDir = dirname(file);
  /** @type {{
   *   path: string,
   *   link?: string,
   *   devices?: Array<string | Record<string, unknown>>,
   *   fontScales?: number[],
   *   colorScheme?: 'light' | 'dark',
   *   clock?: string,
   *   initialProps?: Record<string, unknown>,
   *   flow?: string,
   *   settleMs?: number,
   *   timeoutMs?: number,
   *   maxScrolls?: number,
   *   reachable?: Array<{selector: string, scrollContainer?: string, maxScrolls?: number, allowDisabled?: boolean}>,
   *   diagnostics?: import('./types.d.ts').VerifyDiagnosticKind[],
   *   failOn?: import('./types.d.ts').VerifyDiagnosticKind[],
   * }} */
  const normalized = {path: file};

  if (data.link !== undefined) {
    if (typeof data.link !== 'string') throw new VerifyUsageError('config.link must be a string', 'INVALID_CONFIG');
    normalized.link = validateLink(data.link);
  }

  if (data.devices !== undefined) {
    if (!Array.isArray(data.devices) || data.devices.length === 0) {
      throw new VerifyUsageError('config.devices must be a non-empty array', 'INVALID_CONFIG');
    }
    normalized.devices = data.devices.map((entry, idx) => {
      if (typeof entry === 'string' && entry.trim()) return entry;
      if (isPlainObject(entry)) return entry;
      throw new VerifyUsageError(`config.devices[${idx}] must be a preset name or device object`, 'INVALID_CONFIG');
    });
  }

  if (data.fontScales !== undefined) {
    if (!Array.isArray(data.fontScales) || data.fontScales.length === 0) {
      throw new VerifyUsageError('config.fontScales must be a non-empty array', 'INVALID_CONFIG');
    }
    normalized.fontScales = data.fontScales.map(entry => {
      if (typeof entry !== 'number') {
        throw new VerifyUsageError(`config.fontScales entries must be numbers, got ${JSON.stringify(entry)}`, 'INVALID_CONFIG');
      }
      return parseFontScale(entry);
    });
  }

  if (data.colorScheme !== undefined) {
    if (data.colorScheme !== 'light' && data.colorScheme !== 'dark') {
      throw new VerifyUsageError(`config.colorScheme must be "light" or "dark", got ${JSON.stringify(data.colorScheme)}`, 'INVALID_CONFIG');
    }
    normalized.colorScheme = data.colorScheme;
  }

  if (data.clock !== undefined) {
    if (typeof data.clock !== 'string' && typeof data.clock !== 'number') {
      throw new VerifyUsageError('config.clock must be an ISO-8601 string or epoch ms number', 'INVALID_CONFIG');
    }
    try {
      normalized.clock = resolveClockOption(data.clock);
    } catch (error) {
      throw new VerifyUsageError(error instanceof Error ? error.message : String(error), 'INVALID_CONFIG');
    }
  }

  if (data.initialProps !== undefined) {
    if (!isPlainObject(data.initialProps)) {
      throw new VerifyUsageError('config.initialProps must be a JSON object', 'INVALID_CONFIG');
    }
    normalized.initialProps = data.initialProps;
  }

  if (data.flow !== undefined) {
    if (typeof data.flow !== 'string' || !data.flow.trim()) {
      throw new VerifyUsageError('config.flow must be a non-empty path string', 'INVALID_CONFIG');
    }
    normalized.flow = resolve(configDir, data.flow);
  }

  if (data.settleMs !== undefined) {
    normalized.settleMs = parseIntegerInRange(/** @type {any} */ (data.settleMs), 'config.settleMs', SETTLE_MS_MIN, SETTLE_MS_MAX);
  }
  if (data.timeoutMs !== undefined) {
    normalized.timeoutMs = parseIntegerInRange(/** @type {any} */ (data.timeoutMs), 'config.timeoutMs', TIMEOUT_MS_MIN, TIMEOUT_MS_MAX);
  }
  if (data.maxScrolls !== undefined) {
    normalized.maxScrolls = parseIntegerInRange(/** @type {any} */ (data.maxScrolls), 'config.maxScrolls', MAX_SCROLLS_MIN, MAX_SCROLLS_MAX);
  }

  if (data.checks !== undefined) {
    if (!isPlainObject(data.checks)) {
      throw new VerifyUsageError('config.checks must be an object', 'INVALID_CONFIG');
    }
    for (const key of Object.keys(data.checks)) {
      if (!CHECKS_KEYS.has(key)) {
        throw new VerifyUsageError(`Unknown key "${key}" in config.checks`, 'INVALID_CONFIG');
      }
    }
    if (data.checks.reachable !== undefined) {
      if (!Array.isArray(data.checks.reachable)) {
        throw new VerifyUsageError('config.checks.reachable must be an array', 'INVALID_CONFIG');
      }
      normalized.reachable = data.checks.reachable.map((entry, idx) => {
        if (typeof entry === 'string') {
          parseSelector(entry);
          return {selector: entry};
        }
        if (!isPlainObject(entry)) {
          throw new VerifyUsageError(`config.checks.reachable[${idx}] must be a selector string or object`, 'INVALID_CONFIG');
        }
        for (const key of Object.keys(entry)) {
          if (!REACHABLE_ENTRY_KEYS.has(key)) {
            throw new VerifyUsageError(`Unknown key "${key}" in config.checks.reachable[${idx}]`, 'INVALID_CONFIG');
          }
        }
        if (typeof entry.selector !== 'string') {
          throw new VerifyUsageError(`config.checks.reachable[${idx}].selector must be a string`, 'INVALID_CONFIG');
        }
        parseSelector(entry.selector);
        /** @type {{selector: string, scrollContainer?: string, maxScrolls?: number, allowDisabled?: boolean}} */
        const check = {selector: entry.selector};
        if (entry.scrollContainer !== undefined) {
          if (typeof entry.scrollContainer !== 'string') {
            throw new VerifyUsageError(`config.checks.reachable[${idx}].scrollContainer must be a string`, 'INVALID_CONFIG');
          }
          parseSelector(entry.scrollContainer);
          check.scrollContainer = entry.scrollContainer;
        }
        if (entry.maxScrolls !== undefined) {
          check.maxScrolls = parseIntegerInRange(
            /** @type {any} */ (entry.maxScrolls),
            `config.checks.reachable[${idx}].maxScrolls`,
            MAX_SCROLLS_MIN,
            MAX_SCROLLS_MAX,
          );
        }
        if (entry.allowDisabled !== undefined) {
          if (typeof entry.allowDisabled !== 'boolean') {
            throw new VerifyUsageError(`config.checks.reachable[${idx}].allowDisabled must be a boolean`, 'INVALID_CONFIG');
          }
          check.allowDisabled = entry.allowDisabled;
        }
        return check;
      });
    }
  }

  for (const field of /** @type {const} */ (['diagnostics', 'failOn'])) {
    if (data[field] !== undefined) {
      if (!Array.isArray(data[field])) {
        throw new VerifyUsageError(`config.${field} must be an array`, 'INVALID_CONFIG');
      }
      /** @type {import('./types.d.ts').VerifyDiagnosticKind[]} */
      const list = [];
      for (const item of data[field]) {
        if (typeof item !== 'string' || !DIAGNOSTIC_KINDS.has(item)) {
          throw new VerifyUsageError(
            `Invalid config.${field} value ${JSON.stringify(item)}. Expected a subset of: ${[...DIAGNOSTIC_KINDS].join(', ')}`,
            'INVALID_DIAGNOSTIC',
          );
        }
        const kind = /** @type {import('./types.d.ts').VerifyDiagnosticKind} */ (item);
        if (!list.includes(kind)) list.push(kind);
      }
      normalized[field] = list;
    }
  }

  return normalized;
}

/** @param {string} link @returns {string} */
function validateLink(link) {
  if (!LINK_PATTERN.test(link)) {
    throw new VerifyUsageError(`Invalid link "${link}". Expected a URI with a scheme (e.g. myapp://product/42).`, 'INVALID_LINK');
  }
  try {
    const parsed = new URL(link);
    if (parsed.username || parsed.password) {
      throw new VerifyUsageError('Link must not contain embedded credentials', 'INVALID_LINK');
    }
  } catch (error) {
    if (error instanceof VerifyUsageError) throw error;
    throw new VerifyUsageError(`Invalid link "${link}": ${error instanceof Error ? error.message : String(error)}`, 'INVALID_LINK');
  }
  return link;
}

/** @param {string} raw @returns {Record<string, unknown>} */
function parseInitialPropsJson(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new VerifyUsageError(`Invalid --initial-props JSON: ${error instanceof Error ? error.message : String(error)}`, 'INVALID_VALUE');
  }
  if (!isPlainObject(parsed)) {
    throw new VerifyUsageError('--initial-props must be a JSON object', 'INVALID_VALUE');
  }
  return parsed;
}

/** @param {string} name @returns {string} */
function slugifyDeviceName(name) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'device';
}

/** @returns {string} */
function createRunId() {
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  return `${stamp}-${randomBytes(2).toString('hex')}`;
}

/**
 * Validate flow steps statically (without executing or exposing secret values) and ensure
 * screenshot steps cannot escape the run's artifact directory.
 * @param {string} flowPath
 * @param {string} artifactsDir
 * @param {Record<string, string>} secrets
 */
function validateFlowForVerify(flowPath, artifactsDir, secrets) {
  const secretValues = Object.values(secrets);
  let data;
  try {
    data = JSON.parse(readFileSync(flowPath, 'utf8'));
  } catch (error) {
    throw new VerifyUsageError(`Invalid flow file ${flowPath}: ${redactedErrorMessage(error, secretValues)}`, 'INVALID_FLOW');
  }
  const steps = Array.isArray(data) ? data : (isPlainObject(data) ? data.steps : undefined);
  if (!Array.isArray(steps)) {
    throw new VerifyUsageError(`Invalid flow file ${flowPath}: expected a steps array`, 'INVALID_FLOW');
  }
  for (let i = 0; i < steps.length; i++) {
    const entry = steps[i];
    /** @type {string | undefined} */
    let command;
    /** @type {string[]} */
    let args;
    if (Array.isArray(entry)) {
      const copy = [...entry];
      if (copy[0] === 'petasos') copy.shift();
      command = copy.shift();
      args = copy;
    } else if (isPlainObject(entry) && typeof entry.command === 'string' && Array.isArray(entry.args)) {
      command = entry.command;
      args = [...entry.args];
    } else if (isPlainObject(entry) && Array.isArray(entry.argv)) {
      const copy = [...entry.argv];
      if (copy[0] === 'petasos') copy.shift();
      command = typeof entry.command === 'string' && copy[0] !== entry.command ? entry.command : copy.shift();
      args = copy;
    } else {
      throw new VerifyUsageError(`Flow step ${i + 1} must be an argv array or {command, args}`, 'INVALID_FLOW');
    }
    if (!command || typeof command !== 'string') {
      throw new VerifyUsageError(`Flow step ${i + 1} has no command`, 'INVALID_FLOW');
    }
    const safeArgs = args.map(arg => String(arg).replace(SECRET_PLACEHOLDER_PATTERN, 'PLACEHOLDER'));
    let parsedStep;
    try {
      parsedStep = parseSession(command, safeArgs);
    } catch (error) {
      throw new VerifyUsageError(
        `Flow step ${i + 1} (${command}) is invalid: ${redactedErrorMessage(error, secretValues)}`,
        'INVALID_FLOW',
      );
    }
    if (command === 'screenshot') {
      if (args.some(a => /\$\{PETASOS_SECRET_[A-Z0-9_]+\}/.test(String(a)))) {
        throw new VerifyUsageError(
          `Flow step ${i + 1} (screenshot) must not use secret placeholders in output path`,
          'INVALID_FLOW',
        );
      }
      if (typeof parsedStep.value === 'string') {
        const rawTarget = parsedStep.value;
        if (isAbsolute(rawTarget)) {
          throw new VerifyUsageError(
            `Flow step ${i + 1} (screenshot) must not use an absolute path outside the artifacts directory`,
            'INVALID_FLOW',
          );
        }
        const resolved = resolve(artifactsDir, rawTarget);
        const rel = relative(artifactsDir, resolved);
        if (rel === '..' || rel.startsWith('..\\') || rel.startsWith('../') || isAbsolute(rel)) {
          throw new VerifyUsageError(
            `Flow step ${i + 1} (screenshot) path "${rawTarget}" escapes the artifacts directory`,
            'INVALID_FLOW',
          );
        }
      }
    }
  }
}

/**
 * Resolve CLI arguments (and optional --config JSON) into a validated VerifyPlan.
 * @param {string[]} args
 * @param {string} [cwd]
 * @returns {Promise<import('./types.d.ts').VerifyPlan>}
 */
export async function resolveVerifyPlan(args, cwd = process.cwd()) {
  const absCwd = resolve(cwd);
  const cli = parseVerifyArgs(args);
  const config = cli.config !== undefined ? loadVerifyConfig(cli.config, absCwd) : undefined;

  let project;
  try {
    project = resolve(findProject(absCwd));
  } catch (error) {
    throw new VerifyUsageError(error instanceof Error ? error.message : String(error), 'MISSING_PROJECT');
  }

  const diagnostics = cli.diagnostics !== undefined
    ? parseDiagnosticsList(cli.diagnostics, '--diagnostics')
    : (config?.diagnostics ?? []);
  const failOn = cli.failOn !== undefined
    ? parseDiagnosticsList(cli.failOn, '--fail-on')
    : (config?.failOn ?? []);
  if (diagnostics.length > 0 || failOn.length > 0) {
    const requested = [...new Set([...diagnostics, ...failOn])];
    throw new VerifyUsageError(
      `Unsupported diagnostic(s) in P0: ${requested.join(', ')} (diagnostics are reserved for P1)`,
      'UNSUPPORTED_DIAGNOSTIC',
    );
  }

  const link = cli.link !== undefined ? validateLink(cli.link) : config?.link;

  /** @type {'light' | 'dark' | undefined} */
  let colorScheme = config?.colorScheme;
  if (cli.colorScheme !== undefined) {
    if (cli.colorScheme !== 'light' && cli.colorScheme !== 'dark') {
      throw new VerifyUsageError(`--color-scheme must be light or dark, got ${JSON.stringify(cli.colorScheme)}`, 'INVALID_VALUE');
    }
    colorScheme = cli.colorScheme;
  }

  let clock = config?.clock;
  if (cli.clock !== undefined) {
    try {
      clock = resolveClockOption(cli.clock);
    } catch (error) {
      throw new VerifyUsageError(error instanceof Error ? error.message : String(error), 'INVALID_VALUE');
    }
  }

  const initialProps = cli.initialProps !== undefined ? parseInitialPropsJson(cli.initialProps) : config?.initialProps;
  const maxScrolls = cli.maxScrolls !== undefined
    ? parseIntegerInRange(cli.maxScrolls, '--max-scrolls', MAX_SCROLLS_MIN, MAX_SCROLLS_MAX)
    : (config?.maxScrolls ?? DEFAULT_MAX_SCROLLS);
  const settleMs = cli.settleMs !== undefined
    ? parseIntegerInRange(cli.settleMs, '--settle-ms', SETTLE_MS_MIN, SETTLE_MS_MAX)
    : (config?.settleMs ?? DEFAULT_SETTLE_MS);
  const timeoutMs = cli.timeout !== undefined
    ? parseIntegerInRange(cli.timeout, '--timeout', TIMEOUT_MS_MIN, TIMEOUT_MS_MAX)
    : (config?.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const concurrency = cli.concurrency !== undefined
    ? parseIntegerInRange(cli.concurrency, '--concurrency', CONCURRENCY_MIN, CONCURRENCY_MAX)
    : DEFAULT_CONCURRENCY;

  const artifactsDefault = cli.artifactsDir === undefined;
  const artifactsDir = cli.artifactsDir === undefined
    ? resolve(project, 'build', 'verify', createRunId())
    : resolve(absCwd, cli.artifactsDir);

  if (cli.scrollContainer !== undefined) {
    parseSelector(cli.scrollContainer);
  }

  // Devices
  const defaultDevices = process.platform === 'darwin' ? ['iphone-17', 'pixel-9'] : ['pixel-9'];
  /** @type {Array<string | Record<string, unknown>>} */
  const rawDevices = cli.devices.length > 0 ? cli.devices : (config?.devices ?? defaultDevices);
  if (rawDevices.length === 0) {
    throw new VerifyUsageError('At least one device is required', 'INVALID_DEVICE');
  }
  if (rawDevices.length > MAX_DEVICES) {
    throw new VerifyUsageError(`Too many devices (${rawDevices.length}); maximum is ${MAX_DEVICES}`, 'MATRIX_TOO_LARGE');
  }

  /** @type {import('./types.d.ts').VerifyReport['warnings']} */
  const warnings = [];
  let warnedLinuxIos = false;
  /** @type {Array<{name: string, env: import('./types.d.ts').DeviceProfile}>} */
  const resolvedDevices = [];

  for (const rawDevice of rawDevices) {
    /** @type {Record<string, any>} */
    let partial;
    try {
      partial = resolveDeviceOption(rawDevice, {colorScheme});
    } catch (error) {
      throw new VerifyUsageError(error instanceof Error ? error.message : String(error), 'INVALID_DEVICE');
    }
    if (partial.fontScale !== undefined) {
      parseFontScale(partial.fontScale);
    }
    if (partial.platform !== 'ios' && partial.platform !== 'android') {
      throw new VerifyUsageError(
        `Device ${JSON.stringify(rawDevice)} must specify platform "ios" or "android"`,
        'INVALID_DEVICE',
      );
    }
    const basePreset = partial.platform === 'ios' ? DEVICE_PRESETS['iphone-17'] : DEVICE_PRESETS['pixel-9'];
    const fullEnv = /** @type {import('./types.d.ts').DeviceProfile} */ (mergeDeviceEnvs(
      basePreset,
      partial,
      colorScheme !== undefined ? {colorScheme} : undefined,
    ));

    let name;
    if (typeof rawDevice === 'string' && !rawDevice.trim().startsWith('{')) {
      name = rawDevice.trim().toLowerCase();
    } else {
      name = slugifyDeviceName(String(partial.deviceName ?? partial.model ?? `custom-${fullEnv.platform}`));
    }

    if (fullEnv.platform === 'ios' && process.platform === 'linux' && !warnedLinuxIos) {
      warnedLinuxIos = true;
      warnings.push({
        code: 'ios-fonts-unavailable-on-linux',
        message: 'iOS font metrics and Apple system fonts are unavailable on Linux; results use fallback fonts.',
      });
    }

    resolvedDevices.push({name, env: fullEnv});
  }

  // Font scales
  const rawScales = cli.fontScales.length > 0 ? cli.fontScales : (config?.fontScales ?? DEFAULT_FONT_SCALES);
  /** @type {number[]} */
  const fontScales = [];
  for (const rawScale of rawScales) {
    const scale = parseFontScale(rawScale);
    if (!fontScales.includes(scale)) fontScales.push(scale);
  }
  if (fontScales.length === 0) {
    throw new VerifyUsageError('At least one fontScale is required', 'INVALID_FONT_SCALE');
  }
  if (fontScales.length > MAX_FONT_SCALES) {
    throw new VerifyUsageError(`Too many font scales (${fontScales.length}); maximum is ${MAX_FONT_SCALES}`, 'MATRIX_TOO_LARGE');
  }

  const totalCases = resolvedDevices.length * fontScales.length;
  if (totalCases > MAX_MATRIX_CASES) {
    throw new VerifyUsageError(
      `Verify matrix has ${totalCases} cases (${resolvedDevices.length} devices x ${fontScales.length} font scales); maximum is ${MAX_MATRIX_CASES}`,
      'MATRIX_TOO_LARGE',
    );
  }

  /** @type {import('./types.d.ts').VerifyCase[]} */
  const cases = [];
  /** @type {Set<string>} */
  const usedIds = new Set();
  for (const {name, env} of resolvedDevices) {
    for (const fontScale of fontScales) {
      const baseId = `${slugifyDeviceName(name)}@${fontScale}x`;
      let id = baseId;
      for (let suffix = 2; usedIds.has(id); suffix++) id = `${baseId}-${suffix}`;
      usedIds.add(id);
      const caseEnv = /** @type {import('./types.d.ts').DeviceProfile} */ (mergeDeviceEnvs(env, {fontScale}));
      cases.push({
        id,
        platform: caseEnv.platform,
        device: {
          name,
          model: caseEnv.model,
          width: caseEnv.width,
          height: caseEnv.height,
          scale: caseEnv.scale,
          fontScale: caseEnv.fontScale,
          colorScheme: caseEnv.colorScheme,
        },
        env: caseEnv,
      });
    }
  }

  // Checks
  /** @type {import('./types.d.ts').VerifyCheck[]} */
  const checks = [];
  if (cli.reachable.length > 0) {
    for (const selector of cli.reachable) {
      parseSelector(selector);
      /** @type {import('./types.d.ts').VerifyCheck} */
      const check = {
        selector,
        maxScrolls,
        allowDisabled: false,
      };
      if (cli.scrollContainer !== undefined) check.scrollContainer = cli.scrollContainer;
      checks.push(check);
    }
  } else if (config?.reachable) {
    for (const entry of config.reachable) {
      parseSelector(entry.selector);
      const scrollContainer = cli.scrollContainer !== undefined ? cli.scrollContainer : entry.scrollContainer;
      if (scrollContainer !== undefined) parseSelector(scrollContainer);
      /** @type {import('./types.d.ts').VerifyCheck} */
      const check = {
        selector: entry.selector,
        maxScrolls: cli.maxScrolls !== undefined ? maxScrolls : (entry.maxScrolls ?? maxScrolls),
        allowDisabled: entry.allowDisabled ?? false,
      };
      if (scrollContainer !== undefined) check.scrollContainer = scrollContainer;
      checks.push(check);
    }
  }
  if (checks.length > MAX_CHECKS) {
    throw new VerifyUsageError(`Too many reachable checks (${checks.length}); maximum is ${MAX_CHECKS}`, 'TOO_MANY_CHECKS');
  }

  // Flow and secrets
  const flowPath = cli.flow !== undefined ? resolve(absCwd, cli.flow) : config?.flow;
  /** @type {Record<string, string>} */
  let secrets = {};
  if (flowPath !== undefined) {
    try {
      secrets = replaySecrets(flowPath);
    } catch (error) {
      throw new VerifyUsageError(error instanceof Error ? error.message : String(error), 'INVALID_FLOW');
    }
    validateFlowForVerify(flowPath, artifactsDir, secrets);
  }

  /** @type {import('./types.d.ts').VerifyPlan} */
  const plan = {
    project,
    json: cli.json,
    cases,
    checks,
    warnings,
    matrix: {
      devices: resolvedDevices.map(d => d.name),
      fontScales,
    },
    secrets,
    allowMismatch: cli.allowMismatch,
    concurrency,
    timeoutMs,
    settleMs,
    maxScrolls,
    artifactsDir,
    artifactsDefault,
    diagnostics,
    failOn,
  };
  if (flowPath !== undefined) plan.flowPath = flowPath;
  if (link !== undefined) plan.link = link;
  if (clock !== undefined) plan.clock = clock;
  if (initialProps !== undefined) plan.initialProps = initialProps;
  if (cli.modules !== undefined) plan.modules = cli.modules;
  if (colorScheme !== undefined) plan.colorScheme = colorScheme;
  if (config !== undefined) plan.configPath = config.path;

  return plan;
}
