// Puts the driver and the native mocks in front of an app bundle, and compiles the result to bytecode.
// usage: node src/pack.mjs <ios|android> <bundle.js> <out.hbc> [--app=<dir>] [--assets=<the bundler's assets directory>] [--modules=<spec>] [--optimize] [--allow-mismatch] [mocks.js ...]
// Hermes takes 6 s to optimize a bundle of 10 MB and 1 s without that, and the app then does the same, a little slower.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname, resolve} from 'node:path';
import {appVersions, requireHost} from './host.mjs';
import {discoverAppFonts} from './app-fonts.mjs';
import {resolveModules} from './resolve-modules.mjs';
import {extractInlineSourceMap, sidecarPathFor} from './source-map.mjs';

const usage = 'usage: node src/pack.mjs <ios|android> <bundle.js> <out.hbc> [--app=<dir>] [--assets=<dir>] [--modules=<spec>] [--optimize] [--allow-mismatch] [mocks.js ...]';
/** @type {string | null} */
let assetsDirRaw = null;
/** @type {string | null} */
let appDir = null;
/** @type {string | undefined} */
let modulesSpec;
let optimize = false;
let allowMismatch;
/** @type {string[]} */
const positional = [];
const fail = msg => { console.error(msg); process.exit(2); };
for (let i = 0; i < process.argv.length - 2; i++) {
  const arg = process.argv[i + 2];
  if (arg === '--optimize') {
    if (optimize) fail('petasos: --optimize may only be passed once');
    optimize = true;
  } else if (arg === '--allow-mismatch') {
    if (allowMismatch) fail('petasos: --allow-mismatch may only be passed once');
    allowMismatch = true;
  } else if (arg.startsWith('--assets=')) {
    if (assetsDirRaw !== null) fail('petasos: --assets may only be passed once');
    assetsDirRaw = arg.slice('--assets='.length);
    if (!assetsDirRaw.trim()) fail('petasos: --assets needs a value');
  } else if (arg.startsWith('--app=')) {
    if (appDir !== null) fail('petasos: --app may only be passed once');
    appDir = arg.slice('--app='.length);
    if (!appDir.trim()) fail('petasos: --app needs a value');
  } else if (arg.startsWith('--modules=')) {
    if (modulesSpec !== undefined) fail('petasos: --modules may only be passed once');
    modulesSpec = arg.slice('--modules='.length);
    if (!modulesSpec.trim()) fail('petasos: --modules needs a value');
  } else if (arg === '--modules' || arg === '--app' || arg === '--assets') {
    fail(`petasos: use ${arg}=<value>`);
  } else if (arg.startsWith('-')) {
    fail(`petasos: unknown option ${arg}`);
  } else {
    positional.push(arg);
  }
}
const [platform, bundle, out, ...mocks] = positional;
if (!['ios', 'android'].includes(platform) || !bundle || !out) fail(usage);
const resolvedModules = resolveModules({appDir, modulesSpec});
const src = import.meta.dirname, rn = requireHost(appDir ?? '.', {checkCompatibility: !!appDir, allowMismatch});
const versions = appDir ? appVersions(appDir) : {};
const fonts = ['', '-Bold', '-Oblique', '-BoldOblique'].map(s => join(rn, `node_modules/dejavu-fonts-ttf/ttf/DejaVuSans${s}.ttf`));
fonts.push(join(rn, 'node_modules/@expo-google-fonts/noto-color-emoji/400Regular/NotoColorEmoji_400Regular.ttf'));
const system = '/System/Library/Fonts';
const android = join(rn, 'fonts');
const japanese = join(system, 'ヒラギノ角ゴシック W4.ttc');
const simplifiedChinese = join(system, 'Hiragino Sans GB.ttc');
const fallback = join(android, 'NotoSansCJK-Regular.ttc');
// Without the Apple faces use the open Android fonts, then the bundled DejaVu.
if (platform === 'ios' && existsSync(join(system, 'SFNS.ttf'))) {
  fonts.unshift(join(system, 'SFNS.ttf'), join(system, 'SFNSItalic.ttf'));
  fonts.push(existsSync(japanese) ? japanese : fallback);
  // Register Simplified Chinese as a named fallback so it does not overwrite `japaneseFamily` (.93545 scale).
  if (existsSync(simplifiedChinese)) fonts.push(`Hiragino Sans GB\n${simplifiedChinese}`);
  else if (existsSync(japanese) && existsSync(fallback)) fonts.push(`Noto Sans CJK\n${fallback}`);
} else if (existsSync(android)) {
  fonts.unshift(join(android, 'Roboto-Regular.ttf'));
  fonts.push(join(android, 'NotoSerif-Regular.ttf'), fallback);
}
const appFonts = appDir ? discoverAppFonts(appDir, /** @type {'ios' | 'android'} */ (platform)).entries : [];
const prelude = resolvedModules.files.map(f => join(src, f)).map(f => readFileSync(f, 'utf8'));
// React Native names a bundled file by its path in the assets directory.
const assetsDir = assetsDirRaw ? resolve(assetsDirRaw) : null;
const assets = Object.fromEntries((assetsDir ? readdirSync(assetsDir, {recursive: true, encoding: 'utf8'}) : []).filter(f => /\.\w+$/.test(f)).map(f => ['file://' + f, join(assetsDir ?? '', f)]));
// Skia decodes bitmaps. Keep vector drawable XML available to the JS icon renderer on demand.
if (platform === 'android') {
  const vectors = Object.entries(assets).filter(([uri]) => /\/drawable[^/]*\/.*\.xml$/.test(uri));
  if (vectors.length) prelude.push('function petasosVector(uri) { switch (uri) {',
    ...vectors.map(([uri, path]) => 'case ' + JSON.stringify(uri) + ': return ' + JSON.stringify(readFileSync(path, 'utf8')) + ';'), '} }');
}
const bundleBytes = readFileSync(bundle);
const bundleSource = bundleBytes.toString('utf8');
const bundleSha256 = createHash('sha256').update(bundleBytes).digest('hex');
function looksMinified(source) {
  if (source.length < 4096) return false;
  const lines = source.split('\n');
  const avg = source.length / lines.length;
  const longChars = lines.reduce((sum, l) => sum + (l.length > 1000 ? l.length : 0), 0);
  return avg > 400 || longChars / source.length > 0.7;
}
// Hermes has no WebAssembly. Only include the asm.js engine in apps using ExpoSQLite.
if (resolvedModules.ids.includes('expo') && bundleSource.includes('ExpoSQLite')) {
  const engine = readFileSync(new URL(import.meta.resolve('sql.js/dist/sql-asm.js')), 'utf8');
  const adapter = readFileSync(join(src, 'expo/sqlite.js'), 'utf8');
  // The React Native console is installed after the prelude.
  prelude.push('(function(module, exports, define, process, console) {', engine, adapter,
    '})(undefined, undefined, undefined, undefined, {log() {}, warn() {}, error() {}});');
}
prelude.push(...mocks.map(f => readFileSync(f, 'utf8')));
const minified = looksMinified(bundleSource);
if (minified) {
  console.error(`petasos: warning: ${bundle} looks minified. Caught lookups of missing native modules (getEnforcing / requireNativeModule) cannot be detected reliably in minified bundles; bundle with --minify false.`);
}
const scratch = mkdtempSync(join(tmpdir(), 'petasos-pack-'));
const js = join(scratch, 'bundle.js');
try {
  const header = ['if (globalThis.__RUNTIME_KIND == null || globalThis.__RUNTIME_KIND === 1) {', `globalThis.__petasosConfig = ${JSON.stringify({platform, fonts: fonts.filter(f => existsSync(f.slice(f.indexOf('\n') + 1))), appFonts: appFonts.filter(f => existsSync(f.slice(f.indexOf('\n') + 1))), assets, versions, minified, modules: resolvedModules.ids})};`, ...prelude, '}'].join('\n');
  const preludeLines = header.split('\n').length;
  writeFileSync(js, header + '\n' + bundleSource);
  execFileSync(join(rn, 'private/react-native-fantom/build/hermesc/hermesc'), ['-w', '-emit-binary', optimize ? '-O' : '-O0', '-out', out, js], {stdio: 'inherit'});
  const sidecar = sidecarPathFor(out);
  const absBundle = resolve(bundle);
  const adjacentMap = `${absBundle}.map`;
  const extracted = !existsSync(adjacentMap) ? extractInlineSourceMap(bundleSource) : null;
  const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
  if (existsSync(adjacentMap)) {
    const mapSha256 = sha256(readFileSync(adjacentMap));
    writeFileSync(sidecar, JSON.stringify({preludeLines, bundlePath: absBundle, mapPath: adjacentMap, bundleSha256, mapSha256}));
  } else if (extracted?.type === 'inline') {
    writeFileSync(sidecar, JSON.stringify({preludeLines, bundlePath: absBundle, inlineMap: extracted.data, bundleSha256}));
  } else if (extracted?.type === 'file' && existsSync(resolve(dirname(absBundle), extracted.url))) {
    const refMap = resolve(dirname(absBundle), extracted.url);
    const mapSha256 = sha256(readFileSync(refMap));
    writeFileSync(sidecar, JSON.stringify({preludeLines, bundlePath: absBundle, mapPath: refMap, bundleSha256, mapSha256}));
  } else {
    rmSync(sidecar, {force: true});
  }
} finally {
  rmSync(scratch, {recursive: true, force: true});
}
