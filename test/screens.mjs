// node test/screens.mjs <app directory>
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {execFileSync, spawn} from 'node:child_process';
import {copyFileSync, mkdtempSync, rmSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';

const app = resolve(process.argv[2]);
const fantom = resolve(process.env.PETASOS_RN ?? '.rn', 'private/react-native-fantom');
const tester = join(fantom, 'build/tester-opt/fantom_tester');
const dir = mkdtempSync(join(fantom, 'screens-'));
async function exercise(hbc, platform) {
  const ios = platform === 'ios';
  const observe = ['observe', {advance: 400}];
  const tap = ['tapAt', {x: 180, y: 400}];
  const back = ['tapAt', {x: 28, y: ios ? 85 : 50}];
  const steps = [['launch'], observe, tap, observe, tap, observe, tap, observe, back, observe,
    ios ? back : ['back'], observe];
  const input = steps.map(([name, arg]) => {
    const js = `$$petasos("${name}", ${JSON.stringify(arg)})`;
    return Buffer.byteLength(js) + '\n' + js;
  }).join('');
  const child = spawn(tester, ['--bundlePath', hbc, '--interactive', '--minLogLevel', 'error', '--featureFlags', '{}'], {timeout: 10000});
  let out = '', err = '';
  child.stdout.on('data', chunk => out += chunk);
  child.stderr.on('data', chunk => err += chunk);
  child.stdin.end(input);
  const [code, signal] = await once(child, 'close');
  assert.equal(code, 0, signal || err.slice(-800));
  const replies = out.trim().split('\n').map(line => JSON.parse(line)).filter(m => m.type === 'lc');
  assert.equal(replies.length, steps.length, out.slice(-800));
  for (const m of replies) assert.ok(m.ok, m.error);
  const [shown, hidden, translucent, titled, after, last] = replies.filter(m => m.value.root).map(m =>
    Object.fromEntries(m.value.root.children.map(n => [n.testId ?? n.role, n])));
  const height = ios ? 116 : 80;
  const full = hidden.body.rect;
  const near = (value, expected) => assert.ok(Math.abs(value - expected) < 0.5, `${value} vs ${expected}`);
  near(shown.body.rect.y, height);
  near(shown.body.rect.height, full.height - height);
  assert.equal(shown.body.children[0].text, String(height));
  near(shown.custom.rect.x, ios ? (full.width - 80) / 2 : 56);
  near(shown.custom.rect.y, ios ? 79 : 42);
  near(shown.right.rect.x, full.width - 48);
  assert.equal(full.y, 0);
  assert.equal(hidden.body.children[0].text, '0');
  assert.equal(hidden.button, undefined);
  assert.equal(hidden.right, undefined);
  assert.deepEqual(translucent.body.rect, full);
  assert.equal(translucent.body.children[0].text, String(height));
  near(translucent.custom.rect.x, (full.width - 80) / 2);
  assert.equal(titled.heading.name, 'Details');
  assert.equal(titled.button.name, ios ? 'Home' : 'Navigate up');
  if (ios) assert.equal(after.heading.name, 'Details');
  else assert.equal(after.home.text, 'clicked');
  assert.equal(last.home.text, ios ? 'dismissed 1' : 'hardware');
  assert.equal(last.heading.name, 'Home');
  assert.equal(last.button, undefined);
  console.log(`${platform}: header layout, height events and back passed`);
}

try {
  copyFileSync('src/bundle.js', join(dir, 'bundle.js'));
  copyFileSync('test/screens-app.js', join(dir, 'app.js'));
  for (const platform of ['ios', 'android']) {
    const bundle = join(dir, platform + '.js'), hbc = bundle + '.hbc';
    execFileSync(process.execPath, [join(dir, 'bundle.js'), basename(dir) + '/app.js', bundle, platform],
      {stdio: 'inherit', env: {...process.env, SCREENS_APP: app, BABEL_ENV: 'production', BABEL_DISABLE_CACHE: '1'}});
    execFileSync(process.execPath, ['src/pack.mjs', platform, bundle, hbc], {stdio: 'inherit'});
    await exercise(hbc, platform);
  }
} finally {
  rmSync(dir, {recursive: true, force: true});
}
