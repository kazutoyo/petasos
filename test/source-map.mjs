import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  decodeVlqSegment,
  extractInlineSourceMap,
  findComponentDefinition,
  loadSourceMapForBundle,
  parseSourceMap,
  resolveOriginalPosition,
  sidecarPathFor,
} from '../src/source-map.mjs';

function encodeVlq(value) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let vlq = value < 0 ? ((-value) << 1) | 1 : value << 1;
  let out = '';
  do {
    let digit = vlq & 31;
    vlq >>>= 5;
    if (vlq > 0) digit |= 32;
    out += chars[digit];
  } while (vlq > 0);
  return out;
}

function encodeMappings(lines) {
  let prevSrc = 0;
  let prevOrigLine = 0;
  let prevOrigCol = 0;
  let prevName = 0;
  return lines.map(segs => {
    let prevGenCol = 0;
    return segs.map(seg => {
      let encoded = encodeVlq(seg[0] - prevGenCol);
      prevGenCol = seg[0];
      if (seg.length >= 4) {
        encoded += encodeVlq(seg[1] - prevSrc);
        prevSrc = seg[1];
        encoded += encodeVlq(seg[2] - prevOrigLine);
        prevOrigLine = seg[2];
        encoded += encodeVlq(seg[3] - prevOrigCol);
        prevOrigCol = seg[3];
      }
      if (seg.length >= 5) {
        encoded += encodeVlq(seg[4] - prevName);
        prevName = seg[4];
      }
      return encoded;
    }).join(',');
  }).join(';');
}

// --- VLQ decoding ---
assert.deepEqual(decodeVlqSegment('AAAA'), [0, 0, 0, 0]);
assert.deepEqual(decodeVlqSegment('gBA'), [16, 0]);
assert.deepEqual(decodeVlqSegment(encodeVlq(-42) + encodeVlq(1024)), [-42, 1024]);
assert.equal(decodeVlqSegment('A!'), null); // invalid base64 char
assert.equal(decodeVlqSegment('g'), null); // truncated continuation bit

// --- Multi-source map parsing & lookup ---
const rawMap = {
  version: 3,
  sourceRoot: 'src/',
  sources: ['App.tsx', 'Counter.tsx'],
  names: ['App', 'Counter'],
  mappings: encodeMappings([
    [[0, 0, 9, 0, 0], [20, 0, 12, 4]], // line 1: App.tsx:10:0, App.tsx:13:4
    [],                                // line 2: empty
    [[0, 1, 4, 2, 1], [15]],           // line 3: Counter.tsx:5:2, col 15+ unmapped
  ]),
};
const parsed = parseSourceMap(JSON.stringify(rawMap), {preludeLines: 100});
assert.ok(parsed);
assert.equal(parsed.preludeLines, 100);

// Prelude offset applied by default: packed line 101 -> bundle line 1 -> App.tsx:10:0
assert.deepEqual(resolveOriginalPosition(parsed, 101, 0), {
  fileName: 'src/App.tsx',
  lineNumber: 10,
  columnNumber: 0,
  name: 'App',
});
assert.deepEqual(resolveOriginalPosition(parsed, 101, 25), {
  fileName: 'src/App.tsx',
  lineNumber: 13,
  columnNumber: 4,
});
// Line inside prelude returns null
assert.equal(resolveOriginalPosition(parsed, 50, 0), null);
// Empty line returns null
assert.equal(resolveOriginalPosition(parsed, 102, 0), null);
// Multi-source lookup with name
assert.deepEqual(resolveOriginalPosition(parsed, 103, 5), {
  fileName: 'src/Counter.tsx',
  lineNumber: 5,
  columnNumber: 2,
  name: 'Counter',
});
// 1-field unmapped segment returns null
assert.equal(resolveOriginalPosition(parsed, 103, 15), null);
// Override preludeLines to 0 (e.g. un-prepended bundle source lookup)
assert.deepEqual(resolveOriginalPosition(parsed, 3, 0, {preludeLines: 0}), {
  fileName: 'src/Counter.tsx',
  lineNumber: 5,
  columnNumber: 2,
  name: 'Counter',
});
// Out-of-bounds / invalid coordinates
assert.equal(resolveOriginalPosition(parsed, 0, 0), null);
assert.equal(resolveOriginalPosition(parsed, 999, 0), null);
assert.equal(resolveOriginalPosition(parsed, 101, -1), null);

// --- Invalid / malformed source maps fail closed ---
assert.equal(parseSourceMap('not json'), null);
assert.equal(parseSourceMap({version: 2, sources: [], mappings: ''}), null);
assert.equal(parseSourceMap({version: 3, sources: 'bad', mappings: ''}), null);
assert.equal(parseSourceMap({version: 3, sources: ['a.js'], mappings: 'AA'}), null); // 2-field segment is invalid
assert.equal(parseSourceMap({version: 3, sources: ['a.js'], mappings: '!!!!'}), null);

// --- Inline & external sourceMappingURL extraction ---
const inlineB64 = Buffer.from(JSON.stringify(rawMap)).toString('base64');
const inline = extractInlineSourceMap(`var x = 1;\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${inlineB64}\n`);
assert.equal(inline?.type, 'inline');
assert.deepEqual(JSON.parse(inline.data), rawMap);
assert.deepEqual(extractInlineSourceMap('var x = 1;\n//@ sourceMappingURL=app.js.map'), {type: 'file', url: 'app.js.map'});
assert.equal(extractInlineSourceMap('var x = 1;\n//# sourceMappingURL=https://example.com/app.js.map'), null);
assert.equal(extractInlineSourceMap('var x = 1;'), null);

// --- Unambiguous component definition lookup ---
const sampleBundle = [
  'function UniqueCard() { return null; }',
  'const ArrowWidget = () => null;',
  'class ClassPane extends Component {}',
  'function DupItem() {}',
  'function DupItem() {}',
].join('\n');
assert.deepEqual(findComponentDefinition(sampleBundle, 'UniqueCard'), {lineNumber: 1, columnNumber: 0});
assert.deepEqual(findComponentDefinition(sampleBundle, 'ArrowWidget'), {lineNumber: 2, columnNumber: 0});
assert.deepEqual(findComponentDefinition(sampleBundle, 'ClassPane'), {lineNumber: 3, columnNumber: 0});
assert.equal(findComponentDefinition(sampleBundle, 'DupItem'), null); // ambiguous -> fail closed
assert.equal(findComponentDefinition(sampleBundle, 'MissingComp'), null);
assert.equal(findComponentDefinition(sampleBundle, 'host'), null);
assert.equal(findComponentDefinition(sampleBundle, 'not-an-id'), null);

// --- Sidecar loading (external & inline & invalid) ---
const dir = mkdtempSync(join(tmpdir(), 'petasos-sourcemap-'));
try {
  const bundlePath = join(dir, 'bundle.js');
  const mapPath = join(dir, 'bundle.js.map');
  const hbcPath = join(dir, 'app.hbc');
  writeFileSync(bundlePath, sampleBundle);
  writeFileSync(mapPath, JSON.stringify(rawMap));
  writeFileSync(sidecarPathFor(hbcPath), JSON.stringify({preludeLines: 25, bundlePath, mapPath}));
  const loaded = loadSourceMapForBundle(hbcPath);
  assert.ok(loaded);
  assert.equal(loaded.preludeLines, 25);
  assert.deepEqual(resolveOriginalPosition(loaded.map, 26, 0), {
    fileName: 'src/App.tsx',
    lineNumber: 10,
    columnNumber: 0,
    name: 'App',
  });
  assert.equal(loaded.getBundleSource(), sampleBundle);

  // Inline sidecar
  const inlineHbc = join(dir, 'inline.hbc');
  writeFileSync(sidecarPathFor(inlineHbc), JSON.stringify({preludeLines: 5, inlineMap: JSON.stringify(rawMap)}));
  const loadedInline = loadSourceMapForBundle(inlineHbc);
  assert.ok(loadedInline);
  assert.equal(loadedInline.preludeLines, 5);
  assert.equal(loadedInline.getBundleSource(), null);

  // Missing & corrupt sidecar fail closed
  assert.equal(loadSourceMapForBundle(join(dir, 'missing.hbc')), null);
  const badHbc = join(dir, 'bad.hbc');
  writeFileSync(sidecarPathFor(badHbc), '{corrupt');
  assert.equal(loadSourceMapForBundle(badHbc), null);

  console.log('ok  source-map');
} finally {
  rmSync(dir, {recursive: true, force: true});
}
