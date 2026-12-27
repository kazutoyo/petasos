// node test/gestures.mjs <app directory>
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {execFileSync, spawn} from 'node:child_process';
import {copyFileSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';

const app = resolve(process.argv[2]);
const fantom = resolve(process.env.PETASOS_RN ?? '.rn', 'private/react-native-fantom');
const tester = process.env.PETASOS_TESTER ?? join(fantom, 'build/tester-opt/fantom_tester');
const dir = mkdtempSync(join(fantom, 'gestures-'));
const tap = y => ['tapAt', {x: 60, y}];
const observe = ['observe', {advance: 320}];
const swipe = (y, x, end = y) => ['swipe', {from: {x: 60, y}, to: {x, y: end}, ms: 96, momentum: false}];
const steps = [
  ['launch'], observe, tap(40), tap(120), observe, tap(120), tap(120), observe,
  ['perform', {kind: 'longPress', ms: 640}], swipe(280, 240), observe,
  swipe(360, 300), tap(440), tap(520), tap(600), tap(600), swipe(760, 240), observe, swipe(760, 60, 650), observe,
];
function command([name, arg], id) {
  if (name === 'perform') arg = {...arg, id};
  const js = `$$petasos("${name}", ${JSON.stringify(arg)})`;
  return Buffer.byteLength(js) + '\n' + js;
}

async function exercise(hbc) {
  const child = spawn(tester, ['--bundlePath', hbc, '--interactive', '--minLogLevel', 'error', '--featureFlags', '{}'], {timeout: 10000});
  const closed = once(child, 'close');
  let err = '', index = 0, longId;
  const roots = [];
  child.stderr.on('data', chunk => err += chunk);
  child.stdin.write(command(steps[index]));
  for await (const line of createInterface({input: child.stdout})) {
    const reply = JSON.parse(line);
    if (reply.type !== 'lc') continue;
    assert.ok(reply.ok, reply.error);
    if (reply.value.root) {
      const nodes = reply.value.root.children;
      roots.push(nodes);
      longId = nodes.find(n => n.testId === 'long')?.id;
    }
    if (++index === steps.length) child.stdin.end();
    else child.stdin.write(command(steps[index], longId));
  }
  const [code, signal] = await closed;
  assert.equal(code, 0, signal || err.slice(-800));
  assert.equal(index, steps.length);
  const node = (index, id) => roots[index].find(n => n.testId === id);
  assert.equal(node(1, 'log').text, 'T+S');
  assert.equal(node(2, 'log').text, 'T+SD');
  assert.match(node(4, 'log').text, /^T\+SDLF(MJ|JM)BVH$/);
  assert.ok(node(3, 'pan').rect.x > 120);
  assert.equal(node(5, 'log').text, node(4, 'log').text + 'scrolled');
}

try {
  copyFileSync('src/bundle.js', join(dir, 'bundle.js'));
  copyFileSync('test/gestures-app.js', join(dir, 'app.js'));
  writeFileSync(join(dir, 'transformer.js'), `
const base = require('../config/metro-babel-transformer');
const plugin = require.resolve('react-native-worklets/plugin', {paths: [process.env.WORKLETS_APP]});
module.exports = {...base, transform(args) {
  return base.transform({...args, plugins: [...args.plugins, plugin]});
}};`);
  for (const platform of ['ios', 'android']) {
    const bundle = join(dir, platform + '.js'), hbc = bundle + '.hbc';
    execFileSync(process.execPath, [join(dir, 'bundle.js'), basename(dir) + '/app.js', bundle, platform],
      {stdio: 'inherit', env: {...process.env, GESTURES_APP: app, WORKLETS_APP: app, BABEL_ENV: 'production', BABEL_DISABLE_CACHE: '1'}});
    execFileSync(process.execPath, ['src/pack.mjs', platform, bundle, hbc], {stdio: 'inherit'});
    await exercise(hbc);
    console.log(platform + ' gestures passed');
  }
} finally {
  rmSync(dir, {recursive: true, force: true});
}
