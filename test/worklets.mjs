// node test/worklets.mjs <app directory> [runs per platform]
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {execFileSync, spawn} from 'node:child_process';
import {copyFileSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';

const app = resolve(process.argv[2]);
const fantom = resolve(process.env.PETASOS_RN ?? '.rn', 'private/react-native-fantom');
const tester = process.env.PETASOS_TESTER ?? join(fantom, 'build/tester-opt/fantom_tester');
const dir = mkdtempSync(join(fantom, 'worklets-'));
const steps = [
  ['launch'], ['observe', {advance: 144}], ['observe', {advance: 160}],
  ['tapAt', {x: 184, y: 24}], ['observe', {advance: 32}], ['observe', {advance: 96}], ['observe', {advance: 16}],
  ['swipe', {from: {x: 100, y: 500}, to: {x: 100, y: 300}, ms: 160, momentum: false}],
  ['observe', {advance: 32}],
];
const input = steps.map(([name, arg]) => {
  const js = `$$petasos("${name}", ${JSON.stringify(arg)})`;
  return Buffer.byteLength(js) + '\n' + js;
}).join('');

async function exercise(hbc) {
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
  const nodes = replies.filter(m => m.value.root).map(m => Object.fromEntries(m.value.root.children.map(n => [n.testId, n])));
  const [half, end, resizing, before, after, last] = nodes;
  assert.deepEqual([replies[1].virtualMs, half.move.rect.x, half.fade.states.hidden], [160, 80, false]);
  assert.deepEqual([replies[2].virtualMs, end.move.rect.x, end.fade], [320, 160, undefined]);
  assert.equal(half.result.text, 'half');
  assert.equal(end.result.text, 'half done');
  assert.ok(resizing.size.rect.width > 40 && resizing.size.rect.width < 80);
  assert.equal(before.size.rect.width, 80);
  assert.equal(before.result.text, 'half done tap');
  assert.equal(before.exit.states.hidden, false);
  assert.equal(after.exit, undefined);
  assert.equal(after.result.text, 'half done tap exit');
  assert.equal(last.result.text, 'half done tap exit scroll');
  assert.equal(last.more.text, '42 16 spring enter layout');
  return replies;
}

try {
  copyFileSync('src/bundle.js', join(dir, 'bundle.js'));
  copyFileSync('test/worklets-app.js', join(dir, 'app.js'));
  writeFileSync(join(dir, 'transformer.js'), `
const base = require('../config/metro-babel-transformer');
const plugin = require.resolve('react-native-worklets/plugin', {paths: [process.env.WORKLETS_APP]});
module.exports = {...base, transform(args) {
  return base.transform({...args, plugins: [...args.plugins, plugin]});
}};`);
  for (const platform of ['ios', 'android']) {
    const bundle = join(dir, platform + '.js'), hbc = bundle + '.hbc';
    execFileSync(process.execPath, [join(dir, 'bundle.js'), basename(dir) + '/app.js', bundle, platform],
      {stdio: 'inherit', env: {...process.env, WORKLETS_APP: app, BABEL_ENV: 'production', BABEL_DISABLE_CACHE: '1'}});
    execFileSync(process.execPath, ['src/pack.mjs', platform, bundle, hbc], {stdio: 'inherit'});
    const runs = Number(process.argv[3] ?? 1);
    const first = await exercise(hbc);
    for (let i = 1; i < runs; i += 6) {
      await Promise.all(Array.from({length: Math.min(6, runs - i)}, async () => assert.deepEqual(await exercise(hbc), first)));
    }
    console.log(`${platform}: ${runs} identical runs, timing, tap, opacity, callbacks, layout, exit and scroll passed`);
  }
} finally {
  rmSync(dir, {recursive: true, force: true});
}
