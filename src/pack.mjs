// Puts the driver and the native stand-ins in front of an app bundle, and compiles the result to bytecode.
// usage: node src/pack.mjs <ios|android> <bundle.js> <out.hbc> [stand-ins.js ...]
import {execFileSync} from 'node:child_process';
import {existsSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';

const [platform, bundle, out, ...standIns] = process.argv.slice(2);
if (!['ios', 'android'].includes(platform) || !bundle || !out) { console.error('usage: node src/pack.mjs <ios|android> <bundle.js> <out.hbc> [stand-ins.js ...]'); process.exit(2); }
const src = import.meta.dirname, rn = resolve(process.env.PETASOS_RN ?? join(src, '../.rn'));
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
const prelude = [...['driver.js', 'expo/prelude.js', ...modules].map(f => join(src, f)), ...standIns].map(f => readFileSync(f, 'utf8'));
const js = out + '.js';
writeFileSync(js, ['if (globalThis.__RUNTIME_KIND == null || globalThis.__RUNTIME_KIND === 1) {', `globalThis.__petasosConfig = ${JSON.stringify({platform, fonts: fonts.filter(existsSync)})};`, ...prelude, '}', readFileSync(bundle, 'utf8')].join('\n'));
execFileSync(join(rn, 'private/react-native-fantom/build/hermesc/hermesc'), ['-w', '-emit-binary', '-O', '-out', out, js], {stdio: 'inherit'});
rmSync(js);
