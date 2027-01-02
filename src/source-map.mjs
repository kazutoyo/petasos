// Zero-dependency Source Map v3 VLQ decoder and resolver.
// Fails closed: invalid, missing, or ambiguous mappings always return null.
import {existsSync, readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE64_CHARS.length; i++) BASE64_LOOKUP[BASE64_CHARS.charCodeAt(i)] = i;

const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const SKIP_COMPONENT_NAMES = new Set([
  'unknown', 'function', 'class', 'root', 'host', 'host-text', 'fragment', 'mode',
  'context-consumer', 'context-provider', 'forward-ref', 'ForwardRef', 'profiler',
  'suspense', 'suspense-list', 'memo', 'lazy', 'offscreen', 'throw', 'view-transition', 'activity',
]);

/**
 * @typedef {{
 *   fileName: string,
 *   lineNumber: number,
 *   columnNumber: number,
 *   name?: string,
 * }} OriginalPosition
 *
 * @typedef {number[]} Segment
 *
 * @typedef {{
 *   version: 3,
 *   sources: string[],
 *   names: string[],
 *   sourceRoot: string,
 *   lines: Segment[][],
 *   preludeLines: number,
 * }} ParsedSourceMap
 *
 * @typedef {{
 *   map: ParsedSourceMap,
 *   preludeLines: number,
 *   bundlePath?: string,
 *   mapPath?: string,
 *   getBundleSource: () => string | null,
 * }} LoadedSourceMap
 */

/**
 * Decode a single VLQ segment string into an array of signed integers.
 * Returns null if the segment contains invalid Base64 characters or a truncated sequence.
 * @param {string} segment
 * @returns {number[] | null}
 */
export function decodeVlqSegment(segment) {
  /** @type {number[]} */
  const values = [];
  let i = 0;
  while (i < segment.length) {
    let result = 0;
    let shift = 0;
    let continuation = false;
    do {
      if (i >= segment.length) return null;
      const code = segment.charCodeAt(i++);
      if (code >= 128) return null;
      const digit = BASE64_LOOKUP[code];
      if (digit === -1) return null;
      continuation = (digit & 32) !== 0;
      result += (digit & 31) << shift;
      shift += 5;
      if (shift > 35) return null;
    } while (continuation);
    const isNegative = (result & 1) === 1;
    const magnitude = result >>> 1;
    values.push(isNegative ? -magnitude : magnitude);
  }
  return values;
}

/**
 * @param {string} source
 * @param {string} sourceRoot
 * @returns {string | null}
 */
function joinSourceRoot(source, sourceRoot) {
  if (!source) return null;
  if (!sourceRoot) return source;
  if (source.startsWith('/') || /^[a-z][a-z0-9+.-]*:\/\//i.test(source)) return source;
  const root = sourceRoot.replace(/\/+$/, '');
  const rel = source.replace(/^\.\//, '');
  return `${root}/${rel}`;
}

/**
 * Parse a Source Map v3 JSON string or object into a lookup structure.
 * Returns null on invalid or unsupported input.
 * @param {unknown} input
 * @param {{preludeLines?: number, sourceRoot?: string}} [options]
 * @returns {ParsedSourceMap | null}
 */
export function parseSourceMap(input, options = {}) {
  let raw = input;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { return null; }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const map = /** @type {Record<string, unknown>} */ (raw);
  if (map.version !== 3) return null;
  if (!Array.isArray(map.sources) || typeof map.mappings !== 'string') return null;

  const sources = map.sources.map(s => (typeof s === 'string' ? s : ''));
  const names = Array.isArray(map.names) ? map.names.map(n => (typeof n === 'string' ? n : '')) : [];
  const sourceRoot = typeof options.sourceRoot === 'string'
    ? options.sourceRoot
    : (typeof map.sourceRoot === 'string' ? map.sourceRoot : '');
  const preludeLines = typeof options.preludeLines === 'number' && Number.isInteger(options.preludeLines) && options.preludeLines >= 0
    ? options.preludeLines
    : 0;

  const lineStrings = map.mappings.split(';');
  /** @type {Segment[][]} */
  const lines = new Array(lineStrings.length);
  let sourceIndex = 0;
  let originalLine = 0;
  let originalColumn = 0;
  let nameIndex = 0;

  for (let lineIdx = 0; lineIdx < lineStrings.length; lineIdx++) {
    const lineStr = lineStrings[lineIdx];
    /** @type {Segment[]} */
    const segments = [];
    if (lineStr) {
      let generatedColumn = 0;
      const parts = lineStr.split(',');
      let sorted = true;
      let prevCol = -1;
      for (let partIdx = 0; partIdx < parts.length; partIdx++) {
        const part = parts[partIdx];
        if (!part) continue;
        const fields = decodeVlqSegment(part);
        if (!fields || (fields.length !== 1 && fields.length !== 4 && fields.length !== 5)) return null;
        generatedColumn += fields[0];
        if (generatedColumn < prevCol) sorted = false;
        prevCol = generatedColumn;
        if (fields.length === 1) {
          segments.push([generatedColumn]);
        } else {
          sourceIndex += fields[1];
          originalLine += fields[2];
          originalColumn += fields[3];
          if (fields.length === 5) {
            nameIndex += fields[4];
            segments.push([generatedColumn, sourceIndex, originalLine, originalColumn, nameIndex]);
          } else {
            segments.push([generatedColumn, sourceIndex, originalLine, originalColumn]);
          }
        }
      }
      if (!sorted) segments.sort((a, b) => a[0] - b[0]);
    }
    lines[lineIdx] = segments;
  }

  return {version: 3, sources, names, sourceRoot, lines, preludeLines};
}

/**
 * Resolve a 1-based generated line and 0-based generated column to its original source position.
 * Subtracts `options.preludeLines ?? map.preludeLines` before looking up the mapping.
 * Returns null if the position is unmapped, out of range, or invalid.
 * @param {ParsedSourceMap | null | undefined} map
 * @param {number} line 1-based generated line number
 * @param {number} [column=0] 0-based generated column number
 * @param {{preludeLines?: number}} [options]
 * @returns {OriginalPosition | null}
 */
export function resolveOriginalPosition(map, line, column = 0, options = {}) {
  if (!map || typeof line !== 'number' || !Number.isFinite(line) || line < 1) return null;
  if (typeof column !== 'number' || !Number.isFinite(column) || column < 0) return null;

  const preludeLines = typeof options.preludeLines === 'number' && Number.isInteger(options.preludeLines) && options.preludeLines >= 0
    ? options.preludeLines
    : map.preludeLines;
  const adjustedLine = Math.trunc(line) - preludeLines;
  const lineIdx = adjustedLine - 1;
  if (lineIdx < 0 || lineIdx >= map.lines.length) return null;

  const segments = map.lines[lineIdx];
  if (!segments || segments.length === 0) return null;

  const col = Math.trunc(column);
  let lo = 0;
  let hi = segments.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (segments[mid][0] <= col) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best === -1) return null;

  const seg = segments[best];
  if (seg.length < 4) return null;

  const rawSource = map.sources[seg[1]];
  if (typeof rawSource !== 'string' || !rawSource) return null;
  const fileName = joinSourceRoot(rawSource, map.sourceRoot);
  if (!fileName) return null;
  if (seg[2] < 0 || seg[3] < 0) return null;

  /** @type {OriginalPosition} */
  const position = {
    fileName,
    lineNumber: seg[2] + 1,
    columnNumber: seg[3],
  };
  if (seg.length >= 5) {
    const name = map.names[seg[4]];
    if (typeof name === 'string' && name) position.name = name;
  }
  return position;
}

/**
 * Extract the last `//# sourceMappingURL=...` directive from bundle source code.
 * Supports inline base64 JSON data URLs and relative file paths.
 * @param {string} bundleSource
 * @returns {{type: 'inline', data: string} | {type: 'file', url: string} | null}
 */
export function extractInlineSourceMap(bundleSource) {
  if (typeof bundleSource !== 'string' || !bundleSource) return null;
  const marker = 'sourceMappingURL=';
  let searchFrom = bundleSource.length;
  while (searchFrom > 0) {
    const idx = bundleSource.lastIndexOf(marker, searchFrom - 1);
    if (idx === -1) return null;
    const lineStart = bundleSource.lastIndexOf('\n', idx) + 1;
    const prefix = bundleSource.slice(lineStart, idx);
    if (/^\/\/[#@]\s*$/.test(prefix)) {
      const lineEnd = bundleSource.indexOf('\n', idx);
      const rawUrl = (lineEnd === -1 ? bundleSource.slice(idx + marker.length) : bundleSource.slice(idx + marker.length, lineEnd)).trim();
      if (!rawUrl) return null;
      const dataMatch = /^data:application\/json(?:;[^;,]*)*;base64,([A-Za-z0-9+/=]+)$/.exec(rawUrl);
      if (dataMatch) {
        try {
          return {type: 'inline', data: Buffer.from(dataMatch[1], 'base64').toString('utf8')};
        } catch {
          return null;
        }
      }
      if (/^(?:data:|https?:\/\/)/i.test(rawUrl)) return null;
      return {type: 'file', url: rawUrl};
    }
    searchFrom = idx;
  }
  return null;
}

/**
 * Locate an unambiguous component definition in unminified bundle source.
 * Returns null if there are zero or multiple matches (never guesses when ambiguous).
 * Returned coordinates are 1-based lineNumber and 0-based columnNumber in `bundleSource` (no prelude offset).
 * @param {string} bundleSource
 * @param {string} componentName
 * @returns {{lineNumber: number, columnNumber: number} | null}
 */
export function findComponentDefinition(bundleSource, componentName) {
  if (typeof bundleSource !== 'string' || !bundleSource) return null;
  if (typeof componentName !== 'string' || !IDENTIFIER_RE.test(componentName)) return null;
  if (SKIP_COMPONENT_NAMES.has(componentName)) return null;

  const pattern = new RegExp(
    `(?:\\bfunction\\s+${componentName}\\s*\\(|\\bclass\\s+${componentName}\\s*(?:\\{|extends\\b)|\\b(?:const|let|var)\\s+${componentName}\\s*=\\s*(?:async\\s+)?(?:function\\b|\\([^)]*\\)\\s*=>|[A-Za-z_$][A-Za-z0-9_$]*\\s*=>))`,
    'g',
  );
  const first = pattern.exec(bundleSource);
  if (!first) return null;
  // Fail closed if more than one matching definition exists in the bundle.
  if (pattern.exec(bundleSource)) return null;

  const index = first.index;
  let lineNumber = 1;
  let lineStart = 0;
  for (let i = 0; i < index; i++) {
    if (bundleSource.charCodeAt(i) === 10) {
      lineNumber++;
      lineStart = i + 1;
    }
  }
  return {lineNumber, columnNumber: index - lineStart};
}

/**
 * Return the sidecar metadata path written by `src/pack.mjs` next to `<out>.hbc`.
 * @param {string} hbcPath
 * @returns {string}
 */
export function sidecarPathFor(hbcPath) {
  return `${hbcPath}.map.json`;
}

/**
 * Load the source map sidecar associated with a packed `.hbc` bundle.
 * Returns null if no sidecar exists or if the sidecar / source map cannot be parsed.
 * @param {string} hbcPath
 * @returns {LoadedSourceMap | null}
 */
export function loadSourceMapForBundle(hbcPath) {
  if (typeof hbcPath !== 'string' || !hbcPath) return null;
  const sidecarPath = sidecarPathFor(hbcPath);
  if (!existsSync(sidecarPath)) return null;

  /** @type {Record<string, unknown>} */
  let meta;
  try {
    const parsed = JSON.parse(readFileSync(sidecarPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    meta = parsed;
  } catch {
    return null;
  }

  const preludeLines = typeof meta.preludeLines === 'number' && Number.isInteger(meta.preludeLines) && meta.preludeLines >= 0
    ? meta.preludeLines
    : 0;
  const bundlePath = typeof meta.bundlePath === 'string' && meta.bundlePath ? meta.bundlePath : undefined;
  const mapPath = typeof meta.mapPath === 'string' && meta.mapPath ? meta.mapPath : undefined;
  const inlineMap = typeof meta.inlineMap === 'string' && meta.inlineMap ? meta.inlineMap : undefined;

  let bundleSourceLoaded = false;
  /** @type {string | null} */
  let cachedBundleSource = null;
  const getBundleSource = () => {
    if (bundleSourceLoaded) return cachedBundleSource;
    bundleSourceLoaded = true;
    if (!bundlePath || !existsSync(bundlePath)) return null;
    try {
      cachedBundleSource = readFileSync(bundlePath, 'utf8');
      return cachedBundleSource;
    } catch {
      return null;
    }
  };

  /** @type {ParsedSourceMap | null} */
  let map = null;
  if (mapPath && existsSync(mapPath)) {
    try {
      map = parseSourceMap(readFileSync(mapPath, 'utf8'), {preludeLines});
    } catch {
      map = null;
    }
  } else if (inlineMap) {
    map = parseSourceMap(inlineMap, {preludeLines});
  } else if (bundlePath && existsSync(bundlePath)) {
    const adjacentMap = `${bundlePath}.map`;
    if (existsSync(adjacentMap)) {
      try {
        map = parseSourceMap(readFileSync(adjacentMap, 'utf8'), {preludeLines});
      } catch {
        map = null;
      }
    } else {
      const src = getBundleSource();
      const extracted = src ? extractInlineSourceMap(src) : null;
      if (extracted?.type === 'inline') {
        map = parseSourceMap(extracted.data, {preludeLines});
      } else if (extracted?.type === 'file') {
        const refPath = resolve(dirname(bundlePath), extracted.url);
        if (existsSync(refPath)) {
          try {
            map = parseSourceMap(readFileSync(refPath, 'utf8'), {preludeLines});
          } catch {
            map = null;
          }
        }
      }
    }
  }

  if (!map) return null;
  return {map, preludeLines, bundlePath, mapPath, getBundleSource};
}
