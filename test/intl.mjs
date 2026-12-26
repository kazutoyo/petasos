// Formats numbers and dates. Linux does it as Hermes does on Android, macOS as Hermes does on iOS whatever the settings are.
// usage: node test/intl.mjs
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFileSync, mkdtempSync, rmSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';

const fantom = join(resolve(process.env.PETASOS_RN ?? '.rn'), 'private/react-native-fantom'), dir = mkdtempSync(join(fantom, 'intl-'));
try {
  copyFileSync('src/bundle.js', join(dir, 'bundle.js'));
  copyFileSync('test/intl-app.js', join(dir, 'index.js'));
  execFileSync('node', [join(dir, 'bundle.js'), join(basename(dir), 'index.js'), join(dir, 'app.js'), 'android'], {stdio: 'pipe'});
  execFileSync('node', ['src/pack.mjs', 'android', join(dir, 'app.js'), join(dir, 'app.hbc')], {stdio: 'pipe'});
  const input = ['$$petasos("launch")', '$$petasos("observe")'].map(c => c.length + '\n' + c).join('');
  const {stdout, stderr} = spawnSync(join(fantom, 'build/tester-opt/fantom_tester'), ['--bundlePath', join(dir, 'app.hbc'), '--interactive', '--minLogLevel', 'error'], {encoding: 'utf8', input});
  const [, tree] = stdout.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l)).filter(m => m.type === 'lc');
  assert.ok(tree?.ok, tree?.error ?? stderr.slice(-800));
  assert.deepEqual(JSON.parse(tree.value.root.children.find(n => n.testId === 'intl').text), {
    plain: '1,234.5', whole: '1,234,567', rounded: '0.123', negative: '-1,234.5',
    half: '3', fixed: '3.00', padded: '07', significant: '123,000', ungrouped: '1234', signed: '+5',
    percent: '26%', dollars: '$1,234.50', yen: '￥1,235', euros: '1.234,50 €', compact: '1.2K', compactJa: '1.2万', unit: '16 L',
    notNumber: 'NaN', infinite: '-∞',
    numberParts: 'minusSign=-|currency=$|integer=1|group=,|integer=234|group=,|integer=567|decimal=.|fraction=50',
    dateParts: 'month=12|literal=/|day=01|literal=/|year=2025|literal=, |hour=15|literal=:|minute=05',
    wrongStyle: 'RangeError', wrongCurrency: 'RangeError', noCurrency: 'TypeError', wrongDigits: 'RangeError',
    locale: 'en-US', digits: 0, weekday: '12月1日月曜日',
    ...(process.platform === 'darwin' && {
      half: '2', signed: '5', yen: '¥1,234', compact: '1,234', compactJa: '12,345', unit: '4.227gal', numberParts: 'TypeError', weekday: '12月1日 月曜日',
      dateParts: 'month=12|literal=/|day=01|literal=/|year=2025|literal=,|literal= |hour=15|literal=:|minute=05',
    }),
  });
  console.log('ok');
} finally { rmSync(dir, {recursive: true, force: true}); }
