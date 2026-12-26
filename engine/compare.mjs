#!/usr/bin/env node
// Compares what two traced runs of the same tests showed after each step, see trace.ts. Exits with 1 when they differ.
// usage: node compare.mjs <output of run A> <output of run B> [--ignore=<regular expression>]... [--move=<points>]
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

const KEYS = ['checked', 'disabled', 'expanded', 'focused', 'selected'];

// Views that only hold others. Their names and nesting differ between accessibility trees and say nothing about the app.
const HOLDERS = new Set(['generic', 'other', 'screen', 'application', 'window', 'scroll-view', 'collection-view', 'group', 'toolbar', 'cell', 'list', 'table']);
// The keyboard and other parts of iOS, and the views of Android's own components, that the trees list next to the app's views.
const SYSTEM = /^([\w.]+:id\/.*|inputView|SystemInputAssistantView|PopoverDismissRegion|CenterPageView|Toolbar|_UI.*|com\.apple\..*)$/;

// The things a test can find, in the order of the tree.
// Some trees leave out the status bar, and what lies behind it.
const topOf = ({root}) => (root.children?.length === 1 && root.children[0].rect?.y) || 0;

export function shown({root}, scale = 1, top = 0) {
  const out = [];
  let keyboard = Infinity;
  (function walk(node, parent) {
    if (node.role === 'keyboard') { keyboard = Math.min(keyboard, node.rect?.y ?? Infinity); return; }
    if (SYSTEM.test(node.testId) && !node.children?.length) return;
    const {testId, states = {}, rect} = node, holder = HOLDERS.has(node.role ?? 'generic'), name = (node.name ?? node.text ?? '').replace(/\s+/g, ' ').trim();
    const repeats = !testId && node.role === 'text' && parent && name === parent.name, icon = node.role === 'image' && parent?.role === 'tab';
    const own = {role: holder ? 'generic' : node.role, testId, name: holder ? '' : name, value: node.value ?? '', rect};
    if (!states.hidden && !repeats && !icon && !SYSTEM.test(testId) && (testId || (name && !holder))) {
      own.what = testId ? `#${testId}` : `${node.role} "${name}"`;
      for (const key of KEYS) own[key] = !!states[key];
      if (rect) {
        own.rect = {x: Math.max(0, rect.x) * scale, y: Math.max(top, rect.y * scale)};
      }
      out.push(own);
    }
    node.children?.forEach(child => walk(child, own));
  })(root);
  return out.filter(n => !(n.rect?.y >= keyboard));
}

// Some engines miss the keyboard in some places, so its keys count too.
const up = ({keyboard, root}) => keyboard || (function has(n) { return (n.role === 'keyboard' && n.rect?.height > 0) || (n.children ?? []).some(has); })(root);

export function compareStep(a, b, {ignore = [], move = 12} = {}) {
  // Android's trees are in pixels.
  const scale = a.viewport.width / b.viewport.width, top = Math.max(topOf(a), topOf(b) * scale), left = Map.groupBy(shown(b, scale, top), n => n.what), alone = [], found = [], moved = [];
  const say = (kind, text) => { if (!ignore.some(r => r.test(text))) found.push(`${kind}  ${text}`); };
  function pair(x, y) {
    for (const key of ['role', 'name', 'value', ...KEYS]) if (x[key] !== y[key]) say('differs', `${x.what}: ${key} is ${JSON.stringify(x[key])} in A and ${JSON.stringify(y[key])} in B`);
    // A tree may cut a view off where a parent clips it, so only the corner where it starts is compared.
    if (x.rect && y.rect) {
      const off = ['x', 'y'].filter(k => Math.abs(x.rect[k] - y.rect[k]) > move);
      if (off.length) moved.push({text: `${x.what}: ${off.map(k => `${k} is ${Math.round(x.rect[k])} in A and ${Math.round(y.rect[k])} in B`).join(', ')}`, by: ['x', 'y'].map(k => Math.round((y.rect[k] - x.rect[k]) / 4) * 4).join(', ')});
    }
  }
  for (const x of shown(a, 1, top)) { const y = left.get(x.what)?.shift(); if (y) pair(x, y); else alone.push(x); }
  const others = [...left.values()].flat();
  // The same name under another role is one difference, not two.
  for (const x of alone) {
    const i = others.findIndex(y => x.name && y.name === x.name && !x.testId === !y.testId);
    if (i >= 0) pair(x, others.splice(i, 1)[0]); else say('only A ', x.what);
  }
  for (const y of others) say('only B ', y.what);
  // A list that scrolled a little further moves everything in it. That is one difference.
  for (const group of Object.values(Object.groupBy(moved, m => m.by))) {
    if (group.length < 4) for (const {text} of group) say('moved  ', text);
    else say('moved  ', `${group.length} things by about ${group[0].by}, such as ${group[0].text}`);
  }
  if (up(a) !== up(b)) say('differs', `the keyboard is ${up(a) ? 'up' : 'down'} in A and ${up(b) ? 'up' : 'down'} in B`);
  return found;
}

// The directory of a test ends with a hash that depends on the target.
function read(dir) {
  const tests = new Map(), results = join(dir, 'results');
  for (const name of readdirSync(results)) {
    const last = readdirSync(join(results, name)).filter(d => d.startsWith('attempt-')).sort().at(-1), file = last && join(results, name, last, 'steps.jsonl');
    if (file && existsSync(file)) tests.set(name.replace(/-[0-9a-f]{16}$/, ''), readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)));
  }
  return tests;
}

if (import.meta.main) {
  const dirs = process.argv.slice(2).filter(a => !a.startsWith('--')), option = name => process.argv.filter(a => a.startsWith(`--${name}=`)).map(a => a.slice(name.length + 3));
  const options = {ignore: option('ignore').map(t => new RegExp(t)), move: Number(option('move')[0] ?? 12)};
  const [a, b] = dirs.map(read);
  let steps = 0, clean = 0, problems = 0;
  const report = text => { problems++; console.log(text); };
  for (const [name, x] of a) {
    const y = b.get(name);
    if (!y) { report(`${name}: only in A`); continue; }
    if (x.length !== y.length) report(`${name}: ${x.length} steps in A and ${y.length} in B`);
    let before = new Set();
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      steps++;
      if (x[i].error || y[i].error) { report(`${name}, step ${i + 1}: ${x[i].error ?? y[i].error}`); continue; }
      const found = compareStep(x[i], y[i], options), fresh = found.filter(f => !before.has(f));
      before = new Set(found);
      if (!found.length) clean++;
      // A difference that stays on screen is reported once.
      if (fresh.length) { problems += fresh.length; console.log(`\n${name}, step ${i + 1}: after ${x[i].action}${x[i].settled && y[i].settled ? '' : ' (still changing)'}`); for (const f of fresh) console.log('  ' + f); }
    }
  }
  for (const name of b.keys()) if (!a.has(name)) report(`${name}: only in B`);
  console.log(`\n${clean} of ${steps} steps are the same, ${problems} differences`);
  if (!steps) { console.log('Nothing was compared. Were both engines wrapped with traced()?'); process.exit(1); }
  process.exit(problems ? 1 : 0);
}
