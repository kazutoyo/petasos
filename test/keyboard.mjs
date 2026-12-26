// Focus and keyboard events must come in the order recorded in oracle/ios-keyboard.md. Needs a run of `scripts/test.sh ios` first.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const root = resolve(import.meta.dirname, '..'), fantom = join(process.env.PETASOS_RN ?? join(root, '.rn'), 'private/react-native-fantom');
const dir = mkdtempSync(join(tmpdir(), 'keyboard-'));
const flow = join(dir, 'flow.mjs');
const wait = ['advance', {ms: 500}];
writeFileSync(flow, `export default ${JSON.stringify([
  ['launch', {appKey: 'keyboard'}],
  ['tapOn', {id: 'a'}], ['advance', {ms: 200}], ['advance', {ms: 300}], // show
  ['press', {key: 'Enter'}], wait,                                      // the app moves the focus to the second field
  ['dismissKeyboard'], wait,
])};`);
const {stdout, stderr, status} = spawnSync(process.execPath, [join(root, 'src/run.mjs'), join(fantom, 'build/tester-opt/fantom_tester'), join(fantom, 'petasos-ios/app.hbc'), flow], {encoding: 'utf8', timeout: 20000});
rmSync(dir, {recursive: true});
assert.equal(status, 0, stdout.slice(-800) + stderr.slice(-800));
// "|" marks the end of a step, so the check also covers that the Did events come about 390 ms later.
const seen = stdout.split('\n').flatMap(l => {
  const m = /KEYBOARD (\[.*\])","level/.exec(l);
  if (m) { const [name, d] = JSON.parse(m[1].replaceAll('\\"', '"')); return [d ? `${name} ${d.height}@${d.screenY}` : name]; }
  return /^ok/.test(l) ? ['|'] : [];
});
assert.deepEqual(seen, ['|',
  'a focus', 'WillChangeFrame 328@546', 'WillShow 328@546', '|', '|', 'DidChangeFrame 328@546', 'DidShow 328@546', '|',
  'WillChangeFrame 328@546', 'WillShow 328@546', 'DidChangeFrame 328@546', 'DidShow 328@546', 'a endEditing', 'a blur', 'b focus', '|', '|',
  'WillChangeFrame 328@874', 'WillHide 328@874', 'b endEditing', 'b blur', '|', 'DidChangeFrame 328@874', 'DidHide 328@874', '|']);
console.log('PASS keyboard and focus events in the order of the iOS recording');
