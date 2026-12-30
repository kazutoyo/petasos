// Puts the driver and the native mocks in front of an app bundle, and compiles the result to bytecode.
// usage: node src/pack.mjs <ios|android> <bundle.js> <out.hbc> [--app=<dir>] [--assets=<the bundler's assets directory>] [--modules=<spec>] [--optimize] [--allow-mismatch] [mocks.js ...]
// Hermes takes 6 s to optimize a bundle of 10 MB and 1 s without that, and the app then does the same, a little slower.
import {execFileSync} from 'node:child_process';
import {existsSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {appVersions, requireHost} from './host.mjs';
import {resolveModules} from './resolve-modules.mjs';

const args = process.argv.slice(2);
const assetsFlag = args.find(a => a.startsWith('--assets='));
const appFlag = args.find(a => a.startsWith('--app='));
const modulesFlag = args.find(a => a.startsWith('--modules='));
const allowMismatch = args.includes('--allow-mismatch') || undefined;
const [platform, bundle, out, ...mocks] = args.filter(a => a !== assetsFlag && a !== appFlag && a !== modulesFlag && a !== '--optimize' && a !== '--allow-mismatch');
if (!['ios', 'android'].includes(platform) || !bundle || !out) { console.error('usage: node src/pack.mjs <ios|android> <bundle.js> <out.hbc> [--app=<dir>] [--assets=<dir>] [--modules=<spec>] [--optimize] [--allow-mismatch] [mocks.js ...]'); process.exit(2); }
if (modulesFlag === '--modules=') { console.error('petasos: --modules needs a value'); process.exit(2); }
const appDir = appFlag ? appFlag.slice('--app='.length) : null;
const modulesSpec = modulesFlag ? modulesFlag.slice('--modules='.length) : undefined;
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
const prelude = [...resolvedModules.files.map(f => join(src, f)), ...mocks].map(f => readFileSync(f, 'utf8'));
// React Native names a bundled file by its path in the assets directory.
const assetsDir = assetsFlag ? resolve(assetsFlag.slice('--assets='.length)) : null;
const assets = Object.fromEntries((assetsDir ? readdirSync(assetsDir, {recursive: true, encoding: 'utf8'}) : []).filter(f => /\.\w+$/.test(f)).map(f => ['file://' + f, join(assetsDir ?? '', f)]));
// Skia decodes bitmaps. Keep vector drawable XML available to the JS icon renderer on demand.
if (platform === 'android') {
  const vectors = Object.entries(assets).filter(([uri]) => /\/drawable[^/]*\/.*\.xml$/.test(uri));
  if (vectors.length) prelude.push('function petasosVector(uri) { switch (uri) {',
    ...vectors.map(([uri, path]) => 'case ' + JSON.stringify(uri) + ': return ' + JSON.stringify(readFileSync(path, 'utf8')) + ';'), '} }');
}
const bundleSource = readFileSync(bundle, 'utf8');
function looksMinified(source) {
  if (source.length < 4096) return false;
  const lines = source.split('\n');
  const avg = source.length / lines.length;
  const longChars = lines.reduce((sum, l) => sum + (l.length > 1000 ? l.length : 0), 0);
  return avg > 400 || longChars / source.length > 0.7;
}
const minified = looksMinified(bundleSource);
if (minified) {
  console.error(`petasos: warning: ${bundle} looks minified. Caught lookups of missing native modules (getEnforcing / requireNativeModule) cannot be detected reliably in minified bundles; bundle with --minify false.`);
}
const js = out + '.js';
writeFileSync(js, ['if (globalThis.__RUNTIME_KIND == null || globalThis.__RUNTIME_KIND === 1) {', `globalThis.__petasosConfig = ${JSON.stringify({platform, fonts: fonts.filter(f => existsSync(f.slice(f.indexOf('\n') + 1))), assets, versions, minified, modules: resolvedModules.ids})};`, ...prelude, '}', bundleSource].join('\n'));
execFileSync(join(rn, 'private/react-native-fantom/build/hermesc/hermesc'), ['-w', '-emit-binary', args.includes('--optimize') ? '-O' : '-O0', '-out', out, js], {stdio: 'inherit'});
rmSync(js);
