// Shared device presets and CLI/adapter option normalization for PETASOS_DEVICE and PETASOS_CLOCK.

/** @type {Readonly<Record<string, import('./types.d.ts').DeviceProfile>>} */
export const DEVICE_PRESETS = Object.freeze({
  'iphone-17': Object.freeze({
    platform: 'ios', width: 402, height: 874, scale: 3, fontScale: 1,
    insets: Object.freeze({top: 62, bottom: 34, left: 0, right: 0}), colorScheme: 'light',
    brand: 'Apple', manufacturer: 'Apple', model: 'iPhone 17', modelId: 'iPhone18,3',
    deviceName: 'iPhone', designName: null, productName: null,
    osName: 'iOS', osVersion: '27.2', apiLevel: null, keyboardHeight: 328,
  }),
  'iphone-se': Object.freeze({
    platform: 'ios', width: 375, height: 667, scale: 2, fontScale: 1,
    insets: Object.freeze({top: 20, bottom: 0, left: 0, right: 0}), colorScheme: 'light',
    brand: 'Apple', manufacturer: 'Apple', model: 'iPhone SE', modelId: 'iPhone14,6',
    deviceName: 'iPhone SE', designName: null, productName: null,
    osName: 'iOS', osVersion: '27.2', apiLevel: null, keyboardHeight: 216,
  }),
  'ipad-pro': Object.freeze({
    platform: 'ios', width: 1024, height: 1366, scale: 2, fontScale: 1,
    insets: Object.freeze({top: 24, bottom: 20, left: 0, right: 0}), colorScheme: 'light',
    brand: 'Apple', manufacturer: 'Apple', model: 'iPad Pro', modelId: 'iPad16,5',
    deviceName: 'iPad Pro', designName: null, productName: null,
    osName: 'iPadOS', osVersion: '27.2', apiLevel: null, keyboardHeight: 320,
  }),
  'pixel-9': Object.freeze({
    platform: 'android', width: 411.43, height: 923.43, scale: 2.625, fontScale: 1,
    insets: Object.freeze({top: 24, bottom: 24, left: 0, right: 0}), colorScheme: 'light',
    brand: 'google', manufacturer: 'Google', model: 'Pixel 9', modelId: null,
    deviceName: 'Pixel 9', designName: 'tokay', productName: 'tokay',
    osName: 'Android', osVersion: '15', apiLevel: 35, keyboardHeight: 328,
  }),
  'pixel-tablet': Object.freeze({
    platform: 'android', width: 1280, height: 800, scale: 2, fontScale: 1,
    insets: Object.freeze({top: 24, bottom: 24, left: 0, right: 0}), colorScheme: 'light',
    brand: 'google', manufacturer: 'Google', model: 'Pixel Tablet', modelId: null,
    deviceName: 'Pixel Tablet', designName: 'tangorpro', productName: 'tangorpro',
    osName: 'Android', osVersion: '15', apiLevel: 35, keyboardHeight: 320,
  }),
});

export const DEVICE_PRESET_NAMES = Object.freeze(Object.keys(DEVICE_PRESETS));

/** @param {unknown} raw @returns {Record<string, any>} */
export function parseDeviceEnv(raw) {
  if (!raw) return {};
  if (typeof raw !== 'string') return typeof raw === 'object' ? {.../** @type {Record<string, any>} */ (raw)} : {};
  let parsed;
  try { parsed = JSON.parse(raw); } catch (e) { throw new Error(`Invalid PETASOS_DEVICE JSON: ${e instanceof Error ? e.message : String(e)}`); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('PETASOS_DEVICE must be a JSON object');
  return parsed;
}

/** @param {string | Partial<import('./types.d.ts').DeviceProfile> | undefined} input @param {{platform?: 'ios' | 'android', colorScheme?: string}} [opts] @returns {Record<string, any>} */
export function resolveDeviceOption(input, {platform, colorScheme} = {}) {
  /** @type {Record<string, any>} */
  let result = {};
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed.startsWith('{')) {
      result = parseDeviceEnv(trimmed);
    } else {
      const key = trimmed.toLowerCase();
      if (!Object.hasOwn(DEVICE_PRESETS, key)) {
        throw new Error(`Unknown device preset "${input}". Use one of: ${DEVICE_PRESET_NAMES.join(', ')} (or a JSON object)`);
      }
      const preset = DEVICE_PRESETS[key];
      result = {...preset, insets: {...preset.insets}};
    }
  } else if (input != null) {
    if (typeof input !== 'object' || Array.isArray(input)) throw new Error('device option must be a preset name or an object');
    result = {...input, ...(input.insets ? {insets: {...input.insets}} : {})};
  }
  if (platform && !result.platform) result.platform = platform;
  if (colorScheme !== undefined) {
    if (colorScheme !== 'light' && colorScheme !== 'dark') throw new Error(`--color-scheme must be light or dark, got ${JSON.stringify(colorScheme)}`);
    result.colorScheme = colorScheme;
  } else if (result.colorScheme !== undefined && result.colorScheme !== 'light' && result.colorScheme !== 'dark') {
    throw new Error(`device.colorScheme must be light or dark, got ${JSON.stringify(result.colorScheme)}`);
  }
  for (const field of ['width', 'height', 'scale', 'fontScale', 'keyboardHeight']) {
    if (result[field] !== undefined && (typeof result[field] !== 'number' || !Number.isFinite(result[field]) || result[field] <= 0)) {
      throw new Error(`device.${field} must be a positive number, got ${JSON.stringify(result[field])}`);
    }
  }
  return result;
}

/** Merge multiple partial device profiles from lowest to highest precedence, preserving nested insets.
 * @param {...(Record<string, any> | undefined)} parts
 * @returns {Record<string, any>} */
export function mergeDeviceEnvs(...parts) {
  /** @type {Record<string, any>} */
  const merged = {};
  /** @type {Record<string, any> | undefined} */
  let insets;
  for (const part of parts) {
    if (!part) continue;
    Object.assign(merged, part);
    if (part.insets && typeof part.insets === 'object') {
      insets = {...insets, ...part.insets};
    }
  }
  if (insets) merged.insets = insets;
  return merged;
}

/** Validate and normalize a clock override (epoch ms or ISO-8601 date string) for PETASOS_CLOCK.
 * @param {string | number | undefined} input
 * @returns {string | undefined} */
export function resolveClockOption(input) {
  if (input === undefined || input === '') return undefined;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error(`clock must be a finite epoch timestamp or ISO date, got ${input}`);
    return String(Math.trunc(input));
  }
  const s = String(input).trim();
  if (/^-?\d+$/.test(s)) return s;
  const parsed = Date.parse(s);
  if (!Number.isFinite(parsed)) throw new Error(`Invalid clock value "${input}". Use an ISO-8601 timestamp (e.g. 2026-06-01T12:00:00Z) or epoch milliseconds.`);
  return s;
}
