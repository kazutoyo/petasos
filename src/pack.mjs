// Puts the driver and the native mocks in front of an app bundle, and compiles the result to bytecode.
// usage: node src/pack.mjs <ios|android> <bundle.js> <out.hbc> [--assets=<the bundler's assets directory>] [--optimize] [mocks.js ...]
// Hermes takes 6 s to optimize a bundle of 10 MB and 1 s without that, and the app then does the same, a little slower.
import {execFileSync} from 'node:child_process';
import {existsSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {requireHost} from './host.mjs';

const args = process.argv.slice(2), assetsFlag = args.find(a => a.startsWith('--assets='));
const [platform, bundle, out, ...mocks] = args.filter(a => a !== assetsFlag && a !== '--optimize');
if (!['ios', 'android'].includes(platform) || !bundle || !out) { console.error('usage: node src/pack.mjs <ios|android> <bundle.js> <out.hbc> [--assets=<dir>] [--optimize] [mocks.js ...]'); process.exit(2); }
const src = import.meta.dirname, rn = requireHost();
const fonts = ['', '-Bold', '-Oblique', '-BoldOblique'].map(s => join(rn, `node_modules/dejavu-fonts-ttf/ttf/DejaVuSans${s}.ttf`));
fonts.push(join(rn, 'node_modules/@expo-google-fonts/noto-color-emoji/400Regular/NotoColorEmoji_400Regular.ttf'));
const system = '/System/Library/Fonts';
const android = join(rn, 'fonts');
const japanese = join(system, 'ヒラギノ角ゴシック W4.ttc');
const fallback = join(android, 'NotoSansCJK-Regular.ttc');
// Without the Apple faces use the open Android fonts, then the bundled DejaVu.
if (platform === 'ios' && existsSync(join(system, 'SFNS.ttf'))) {
  fonts.unshift(join(system, 'SFNS.ttf'), join(system, 'SFNSItalic.ttf'));
  fonts.push(existsSync(japanese) ? japanese : fallback);
} else if (existsSync(android)) {
  fonts.unshift(join(android, 'Roboto-Regular.ttf'));
  fonts.push(join(android, 'NotoSerif-Regular.ttf'), fallback);
}
const modules = existsSync(join(src, 'modules')) ? readdirSync(join(src, 'modules')).filter(f => f.endsWith('.js')).sort().map(f => 'modules/' + f) : [];
const prelude = [...['driver.js', 'expo/prelude.js', ...modules].map(f => join(src, f)), ...mocks].map(f => readFileSync(f, 'utf8'));
// React Native names a bundled file by its path in the assets directory.
const assetsDir = assetsFlag && resolve(assetsFlag.slice('--assets='.length));
const assets = Object.fromEntries((assetsDir ? readdirSync(assetsDir, {recursive: true}) : []).filter(f => /\.\w+$/.test(f)).map(f => ['file://' + f, join(assetsDir, f)]));
// Skia decodes bitmaps. Keep vector drawable XML available to the JS icon renderer on demand.
if (platform === 'android') {
  const vectors = Object.entries(assets).filter(([uri]) => /\/drawable[^/]*\/.*\.xml$/.test(uri));
  if (vectors.length) prelude.push('function petasosVector(uri) { switch (uri) {',
    ...vectors.map(([uri, path]) => 'case ' + JSON.stringify(uri) + ': return ' + JSON.stringify(readFileSync(path, 'utf8')) + ';'), '} }');
}
const js = out + '.js';
writeFileSync(js, ['if (globalThis.__RUNTIME_KIND == null || globalThis.__RUNTIME_KIND === 1) {', `globalThis.__petasosConfig = ${JSON.stringify({platform, fonts: fonts.filter(existsSync), assets})};`, ...prelude, '}', readFileSync(bundle, 'utf8')].join('\n'));
execFileSync(join(rn, 'private/react-native-fantom/build/hermesc/hermesc'), ['-w', '-emit-binary', args.includes('--optimize') ? '-O' : '-O0', '-out', out, js], {stdio: 'inherit'});
rmSync(js);
