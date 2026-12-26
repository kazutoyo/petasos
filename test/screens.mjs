// node test/screens.mjs <app directory>
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {execFileSync, spawn} from 'node:child_process';
import {copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';

const app = resolve(process.argv[2]);
const fantom = resolve(process.env.PETASOS_RN ?? '.rn', 'private/react-native-fantom');
const tester = join(fantom, 'build/tester-opt/fantom_tester');
const dir = mkdtempSync(join(fantom, 'screens-'));
async function run(hbc, steps) {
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
  return replies.filter(m => m.value.root).map(m => Object.fromEntries(m.value.root.children.map(n => [n.testId ?? n.name ?? n.role, n])));
}
const near = (value, expected) => assert.ok(Math.abs(value - expected) < 0.5, `${value} vs ${expected}`);
async function exercise(hbc, platform) {
  const ios = platform === 'ios';
  const observe = ['observe', {advance: 400}];
  const tap = ['tapAt', {x: 180, y: 400}];
  const back = ['tapAt', {x: 28, y: ios ? 85 : 50}];
  const steps = [['launch'], observe, tap, observe, tap, observe, tap, observe, back, observe,
    ['back'], observe];
  const [shown, hidden, translucent, titled, after, last] = (await run(hbc, steps)).map(shot =>
    Object.fromEntries(Object.values(shot).map(n => [n.testId ?? n.role, n])));
  const height = ios ? 116 : 80, title = shot => shot[ios ? 'text' : 'heading']; // iOS tells no test tool that it is a heading
  const full = hidden.body.rect;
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
  assert.equal(title(titled).name, 'Details');
  assert.equal(titled.button.name, ios ? 'Home' : 'Navigate up');
  if (ios) assert.equal(title(after).name, 'Details');
  else assert.equal(after.home.text, 'clicked');
  assert.equal(last.home.text, ios ? 'dismissed 1' : 'hardware');
  assert.equal(title(last).name, 'Home');
  assert.equal(last.button, undefined);
  console.log(`${platform}: header layout, height events and back passed`);
}
// A sheet of half the height, and a view next to the stack that lies above it in the app's own tree.
async function sheet(hbc, platform) {
  const ios = platform === 'ios', observe = ['observe', {advance: 400}];
  const [open, inside, typing, closed] = await run(hbc, [['launch', {width: 402, height: 874, appKey: 'sheet'}], observe,
    ['tapAt', {x: 200, y: 600}], observe, ['tapAt', {x: 200, y: 806}], observe, ['dismissKeyboard'], ['advance', {ms: 500}], ['tapAt', {x: 200, y: 200}], observe]);
  const {rect} = open.sheet;
  if (ios) {
    // Only the sheet can be found, as on an iPhone 17. Its size follows from the detents measured there.
    assert.deepEqual(Object.keys(open).sort(), ['Sheet Grabber', 'field', 'pressed', 'sheet']);
    near(rect.x, 8); near(rect.width, 386); near(rect.y + rect.height, 866);
    near(rect.height, (0.5 * (874 - 62 - 34) + 34) * 386 / 402);
  } else {
    assert.ok(open.beside && open.home);
    near(rect.y, 449); near(rect.height, 425);
  }
  assert.equal(inside.pressed.text, '1');
  // On iOS the keyboard lifts the sheet, so the field at its end stays in sight.
  assert.equal(typing.field.states.focused, true);
  assert.equal(typing.field.states.hidden, false);
  near(typing.sheet.rect.y, rect.y - (ios ? 328 - 13 : 0));
  assert.equal(closed.sheet, undefined);
  assert.equal(closed.home.text, 'dismissed');
  assert.ok(closed.beside);
  console.log(`${platform}: a sheet's size, what is behind it, and a tap next to it passed`);
}
// The padding of the views follows RNCSafeAreaViewShadowNode.cpp and, on iOS, RCTSafeAreaViewComponentView.mm.
async function safeArea(hbc, platform) {
  const ios = platform === 'ios', [top, bottom] = ios ? [62, 34] : [24, 24], [shot] = await run(hbc, [['launch', {width: 400, height: 800, appKey: 'safe'}], ['observe', {advance: 400}]]);
  const sides = Object.fromEntries(Object.entries(shot).map(([id, {rect}]) => [id, [rect.x, rect.y, 800 - rect.y - rect.height]]));
  const expected = {added: [10, top + 10, bottom + 10], maximum: [10, 10, 100], margin: [0, top, 0], own: ios ? [0, top, bottom] : [0, 0, 0]};
  assert.deepEqual(Object.keys(sides).sort(), Object.keys(expected).sort());
  for (const [id, values] of Object.entries(expected)) values.forEach((value, i) => near(sides[id][i], value)); // Android rounds to its pixels
  console.log(`${platform}: safe area views passed`);
}

try {
  // src/bundle.js is part of the compiled host's name, so a change there would rebuild the host. Add the second library here.
  const line = "const packages = {'react-native-screens': screens", bundler = readFileSync('src/bundle.js', 'utf8');
  assert.ok(bundler.includes(line));
  writeFileSync(join(dir, 'bundle.js'), bundler.replace(line, `${line}, 'react-native-safe-area-context': path.dirname(require.resolve('react-native-safe-area-context/package.json', {paths: [process.env.SCREENS_APP]}))`));
  copyFileSync('test/screens-app.js', join(dir, 'app.js'));
  for (const platform of ['ios', 'android']) {
    const bundle = join(dir, platform + '.js'), hbc = bundle + '.hbc';
    execFileSync(process.execPath, [join(dir, 'bundle.js'), basename(dir) + '/app.js', bundle, platform],
      {stdio: 'inherit', env: {...process.env, SCREENS_APP: app, BABEL_ENV: 'production', BABEL_DISABLE_CACHE: '1'}});
    execFileSync(process.execPath, ['src/pack.mjs', platform, bundle, hbc], {stdio: 'inherit'});
    await exercise(hbc, platform);
    await sheet(hbc, platform);
    await safeArea(hbc, platform);
  }
} finally {
  rmSync(dir, {recursive: true, force: true});
}
