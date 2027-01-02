// Zero-dependency Source Map v3 VLQ decoder and resolver.
// Fails closed: invalid, missing, or ambiguous mappings always return null.
import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';

function sha256(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex');
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE64_CHARS.length; i++) BASE64_LOOKUP[BASE64_CHARS.charCodeAt(i)] = i;

const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const SKIP_COMPONENT_NAMES = new Set([
  'unknown', 'function', 'class', 'root', 'host', 'host-text', 'fragment', 'mode',
  'context-consumer', 'context-provider', 'forward-ref', 'ForwardRef', 'profiler',
  'suspense', 'suspense-list', 'memo', 'lazy', 'offscreen', 'throw', 'view-transition', 'activity',
]);

type OriginalPosition = {
  fileName: string,
  lineNumber: number,
  columnNumber: number,
  name?: string,
};
type Segment = number[];
export type ParsedSourceMap = {
  version: 3,
  sources: string[],
  names: string[],
  sourceRoot: string,
  lines: Segment[][],
  preludeLines: number,
};
export type LoadedSourceMap = {
  map: ParsedSourceMap,
  preludeLines: number,
  bundlePath?: string,
  mapPath?: string,
  getBundleSource: () => string | null,
};

/**
 * Decode a single VLQ segment string into an array of signed integers.
 * Returns null if the segment contains invalid Base64 characters or a truncated sequence.
 */
export function decodeVlqSegment(segment: string): number[] | null {
  const values: number[] = [];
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

function joinSourceRoot(source: string, sourceRoot: string): string | null {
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
 */
export function parseSourceMap(input: unknown, options: {preludeLines?: number, sourceRoot?: string} = {}): ParsedSourceMap | null {
  let raw = input;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { return null; }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const map = (raw as Record<string, unknown>);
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
  const lines: Segment[][] = new Array(lineStrings.length);
  let sourceIndex = 0;
  let originalLine = 0;
  let originalColumn = 0;
  let nameIndex = 0;

  for (let lineIdx = 0; lineIdx < lineStrings.length; lineIdx++) {
    const lineStr = lineStrings[lineIdx];
    const segments: Segment[] = [];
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
        if (generatedColumn < 0) return null;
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
 *
 * @param line 1-based generated line number
 * @param column 0-based generated column number
 */
export function resolveOriginalPosition(map: ParsedSourceMap | null | undefined, line: number, column: number = 0, options: {preludeLines?: number} = {}): OriginalPosition | null {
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

  const targetCol = segments[best][0];
  let first = best;
  while (first > 0 && segments[first - 1][0] === targetCol) first--;
  let last = best;
  while (last + 1 < segments.length && segments[last + 1][0] === targetCol) last++;
  if (first !== last) {
    const ref = segments[first];
    for (let i = first + 1; i <= last; i++) {
      const other = segments[i];
      if (other.length !== ref.length ||
          (other.length >= 4 && (other[1] !== ref[1] || other[2] !== ref[2] || other[3] !== ref[3])) ||
          (other.length >= 5 && other[4] !== ref[4])) {
        return null;
      }
    }
  }

  const seg = segments[best];
  if (seg.length < 4) return null;

  const rawSource = map.sources[seg[1]];
  if (typeof rawSource !== 'string' || !rawSource) return null;
  const fileName = joinSourceRoot(rawSource, map.sourceRoot);
  if (!fileName) return null;
  if (seg[2] < 0 || seg[3] < 0) return null;

  const position: OriginalPosition = {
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
 */
export function extractInlineSourceMap(bundleSource: string): {type: 'inline', data: string} | {type: 'file', url: string} | null {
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
 * Replace string literals, template text, and line/block comments with spaces while preserving
 * exact string length and all newline characters (`\n`, `\r`) so offsets match the original source.
 */
function maskStringsAndComments(source: string): string {
  const len = source.length;
  const out: string[] = [];
  let chunkStart = 0;
  const templateBraceStack: number[] = [];
  let inTemplate = false;
  const blank = ch => (ch === '\n' || ch === '\r' ? ch : ' ');
  const flush = end => {
    if (end > chunkStart) out.push(source.slice(chunkStart, end));
  };
  let i = 0;
  while (i < len) {
    if (inTemplate) {
      const ch = source[i];
      if (ch === '\\' && i + 1 < len) {
        out.push(' ', blank(source[i + 1]));
        i += 2;
        chunkStart = i;
        continue;
      }
      if (ch === '`') {
        out.push(' ');
        inTemplate = false;
        i++;
        chunkStart = i;
        continue;
      }
      if (ch === '$' && source[i + 1] === '{') {
        out.push('  ');
        templateBraceStack.push(0);
        inTemplate = false;
        i += 2;
        chunkStart = i;
        continue;
      }
      out.push(blank(ch));
      i++;
      chunkStart = i;
      continue;
    }
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      flush(i);
      out.push('  ');
      i += 2;
      while (i < len && source[i] !== '\n' && source[i] !== '\r') {
        out.push(' ');
        i++;
      }
      chunkStart = i;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      flush(i);
      out.push('  ');
      i += 2;
      while (i < len) {
        if (source[i] === '*' && source[i + 1] === '/') {
          out.push('  ');
          i += 2;
          break;
        }
        out.push(blank(source[i]));
        i++;
      }
      chunkStart = i;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      flush(i);
      out.push(' ');
      i++;
      while (i < len) {
        const c = source[i];
        if (c === '\\' && i + 1 < len) {
          out.push(' ', blank(source[i + 1]));
          i += 2;
          continue;
        }
        out.push(blank(c));
        i++;
        if (c === quote) break;
      }
      chunkStart = i;
      continue;
    }
    if (ch === '`') {
      flush(i);
      out.push(' ');
      inTemplate = true;
      i++;
      chunkStart = i;
      continue;
    }
    if (templateBraceStack.length > 0) {
      if (ch === '{') {
        templateBraceStack[templateBraceStack.length - 1]++;
      } else if (ch === '}') {
        const depth = templateBraceStack[templateBraceStack.length - 1];
        if (depth === 0) {
          templateBraceStack.pop();
          flush(i);
          out.push(' ');
          inTemplate = true;
          i++;
          chunkStart = i;
          continue;
        }
        templateBraceStack[templateBraceStack.length - 1] = depth - 1;
      }
    }
    i++;
  }
  flush(len);
  return out.join('');
}

/**
 * Locate an unambiguous component definition in unminified bundle source.
 * Returns null if there are zero or multiple matches (never guesses when ambiguous).
 * Returned coordinates are 1-based lineNumber and 0-based columnNumber in `bundleSource` (no prelude offset).
 */
export function findComponentDefinition(bundleSource: string, componentName: string): {lineNumber: number, columnNumber: number} | null {
  if (typeof bundleSource !== 'string' || !bundleSource) return null;
  if (typeof componentName !== 'string' || !IDENTIFIER_RE.test(componentName)) return null;
  if (SKIP_COMPONENT_NAMES.has(componentName)) return null;

  const escaped = componentName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const masked = maskStringsAndComments(bundleSource);
  const pattern = new RegExp(
    `(?:\\bfunction\\s+${escaped}\\s*\\(|\\bclass\\s+${escaped}\\s*(?:\\{|extends\\b)|\\b(?:const|let|var)\\s+${escaped}\\s*=\\s*(?:async\\s+)?(?:function\\b|\\([^)]*\\)\\s*=>|[A-Za-z_$][A-Za-z0-9_$]*\\s*=>))`,
    'g',
  );
  const first = pattern.exec(masked);
  if (!first) return null;
  // Fail closed if more than one matching definition exists in the bundle.
  if (pattern.exec(masked)) return null;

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

/** Return the sidecar metadata path written by `src/pack.mts` next to `<out>.hbc`. */
export function sidecarPathFor(hbcPath: string): string {
  return `${hbcPath}.map.json`;
}

/**
 * Load the source map sidecar associated with a packed `.hbc` bundle.
 * Returns null if no sidecar exists or if the sidecar / source map cannot be parsed.
 */
export function loadSourceMapForBundle(hbcPath: string): LoadedSourceMap | null {
  if (typeof hbcPath !== 'string' || !hbcPath) return null;
  const sidecarPath = sidecarPathFor(hbcPath);
  if (!existsSync(sidecarPath)) return null;

  let meta: Record<string, unknown>;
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
  const bundleSha256 = typeof meta.bundleSha256 === 'string' && meta.bundleSha256 ? meta.bundleSha256 : undefined;
  const mapSha256 = typeof meta.mapSha256 === 'string' && meta.mapSha256 ? meta.mapSha256 : undefined;

  let verifiedBundleSource: string | null = null;
  if (bundlePath) {
    if (!bundleSha256 || !existsSync(bundlePath)) return null;
    try {
      const bundleBytes = readFileSync(bundlePath);
      if (sha256(bundleBytes) !== bundleSha256) return null;
      verifiedBundleSource = bundleBytes.toString('utf8');
    } catch {
      return null;
    }
  }

  const getBundleSource = () => verifiedBundleSource;

  let map: ParsedSourceMap | null = null;
  if (mapPath) {
    if (!mapSha256 || !existsSync(mapPath)) return null;
    try {
      const mapBytes = readFileSync(mapPath);
      if (sha256(mapBytes) !== mapSha256) return null;
      map = parseSourceMap(mapBytes.toString('utf8'), {preludeLines});
    } catch {
      map = null;
    }
  } else if (inlineMap) {
    map = parseSourceMap(inlineMap, {preludeLines});
  } else {
    return null;
  }

  if (!map) return null;
  return {map, preludeLines, bundlePath, mapPath, getBundleSource};
}
