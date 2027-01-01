// Requires the host in .rn (or PETASOS_RN). Builds its own fixture; no simulator or emulator is involved.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {semanticTree} from '../src/semantic.mjs';
import {inspectSession} from '../src/session-inspect.mjs';

const root = resolve(import.meta.dirname, '..');
const rn = process.env.PETASOS_RN ?? join(root, '.rn');
const platform = process.argv[2] ?? 'ios';
const work = mkdtempSync(join(tmpdir(), 'petasos-inspect-'));
const appJs = join(work, 'app.js');
const appHbc = join(work, 'app.hbc');
// Build a small fixture module into the finished example bundle. The prebuilt host has no Metro sources,
// so the test reuses its Metro runtime and dependencies and replaces only the `main` registration.
const baseBundle = readFileSync(join(rn, `private/react-native-fantom/petasos-${platform}/app.js`), 'utf8');
const registration = "t.AppRegistry.registerComponent('main',(()=>n.default))";
if (!baseBundle.includes(registration)) throw new Error('The host example bundle does not have the expected main registration');
const moduleIds = text => {
  const match = new RegExp('\\),' + text + ',\\[([^\\]]+)\\]\\);').exec(baseBundle);
  return match?.[1].split(',').map(Number);
};
const rootDeps = moduleIds(0);
if (!rootDeps) throw new Error('Could not read the example bundle root dependencies');
const appDeps = moduleIds(rootDeps[3]);
if (!appDeps) throw new Error('Could not read the example app module dependencies');
// In the example app module, d[1] is React and d[2] is react-native. Metro ids differ by platform.
const reactId = appDeps[1], reactNativeId = appDeps[2];
const fixtureModule = `
__d((function(g,r,i,a,m,e,d){Object.defineProperty(e,"__esModule",{value:!0});
var React=r(d[0]),RN=r(d[1]),h=React.createElement;
function Counter(){
  var state=React.useState(0),count=state[0],setCount=state[1];
  return h(RN.View,null,
    h(RN.Pressable,{testID:'covered',style:{height:44,margin:8,alignItems:'center',justifyContent:'center',backgroundColor:'#ddd'},onPress:function(){}},h(RN.Text,null,'Covered action')),
    h(RN.Pressable,{testID:'increment',style:{height:44,margin:8,marginTop:180,alignItems:'center',justifyContent:'center',backgroundColor:'#2563eb'},onPress:function(){setCount(count+1)}},h(RN.Text,null,'Increment')),
    h(RN.Text,{testID:'count'},'Count: '+count),
    count>0&&h(RN.Text,{testID:'extra'},'Extra'));
}
function App(){
  var coverState=React.useState(true),cover=coverState[0],setCover=coverState[1];
  var secretState=React.useState(''),secret=secretState[0],setSecret=secretState[1];
  React.useEffect(function(){
    var timer=setTimeout(function(){setCover(false)},1200);
    return function(){clearTimeout(timer)};
  },[]);
  return h(RN.View,{style:{flex:1,paddingTop:40,backgroundColor:'white'}},
    h(Counter),
    h(RN.TextInput,{testID:'secret',style:{height:44,margin:8,borderWidth:1},value:secret,secureTextEntry:true,onChangeText:setSecret}),
    cover&&h(RN.View,{testID:'cover',style:{position:'absolute',left:0,right:0,top:42,height:78,backgroundColor:'#fde68a',padding:8}},h(RN.Text,null,'Overlay')));
}
e.default=App;
}),900,[${reactId},${reactNativeId}]);
`;
const patched = baseBundle
  .replace(registration, "t.AppRegistry.registerComponent('main',(()=>r(900).default))")
  .replace(/\n__r\(0\);\s*$/, '\n' + fixtureModule + '\n__r(0);\n');
if (patched === baseBundle || !patched.includes('),900,[' + reactId + ',' + reactNativeId + '])')) throw new Error('Could not install the inspection fixture module');
writeFileSync(appJs, patched);
execFileSync(process.execPath, [join(root, 'src/pack.mjs'), platform, appJs, appHbc], {cwd: root, stdio: 'inherit', env: {...process.env, PETASOS_RN: rn}});

const tester = join(rn, 'private/react-native-fantom/build/tester-opt/fantom_tester');
const child = spawn(tester, ['--bundlePath', appHbc, '--interactive', '--minLogLevel', 'error', '--featureFlags', '{}'], {stdio: ['pipe', 'pipe', 'inherit']});
const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
async function command(name, arg) {
  const source = `$$petasos(${JSON.stringify(name)}, ${JSON.stringify(arg)})`;
  child.stdin.write(Buffer.byteLength(source) + '\n' + source);
  let result;
  for (;;) {
    const {value: line, done} = await lines.next();
    if (done) throw new Error('the host exited');
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (message.type === 'lc') result = message;
    else if (message.type === 'repl-eval-complete') {
      if (result?.ok) return result.value;
      throw new Error(`${result?.code}: ${result?.error}`);
    }
  }
}
function select(screen, query) {
  const matches = [];
  function visit(node) {
    if (Object.entries(query).every(([key, value]) => node[key] === value)) matches.push(node);
    for (const child of node.children ?? []) visit(child);
  }
  screen.nodes.forEach(visit);
  if (matches.length !== 1) throw new Error(`expected one match for ${JSON.stringify(query)}, got ${matches.length}`);
  return matches[0];
}
const required = (screen, query) => select(screen, query);

const tree = semanticTree();
let screen;
async function snapshot(advance = 0) {
  const observed = await command('observe', {advance, semantic: true});
  screen = tree.snapshot(observed);
  return screen;
}
const session = () => ({call: command, tree, screen, required});

try {
  await command('launch', {});
  await snapshot();

  const inspection = await inspectSession({name: 'inspect', target: {testId: 'covered'}}, session());
  assert.equal(inspection.ok, true);
  assert.equal(inspection.target.testId, 'covered');
  assert.ok(inspection.bounds.rect.width > 0);
  assert.ok(inspection.bounds.visibleRect.width > 0);
  assert.ok(inspection.fiber.ancestry.length >= 3);
  assert.equal(inspection.fiber.ancestry[0].kind, 'host');
  assert.equal(typeof inspection.fiber.sourceAvailable, 'boolean');

  const covered = await inspectSession({name: 'explain', target: {testId: 'covered'}}, session());
  assert.equal(covered.actionable, false);
  assert.equal(covered.reason, 'covered by another view');
  assert.equal(covered.sideEffects.startsWith('none:'), true);
  assert.ok(covered.coveringView || covered.coveringAncestor);
  assert.ok(JSON.stringify(covered).includes('cover'));

  const missing = await inspectSession({name: 'inspect', target: {label: 'Count: 0'}}, session());
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'no-host-reference');
  assert.match(missing.guidance, /nearest control/);

  const started = await inspectSession({name: 'profile', action: 'start'}, session());
  assert.equal(started.profiling, true);
  await assert.rejects(() => inspectSession({name: 'profile', action: 'start'}, session()), /already running/);

  const increment = await inspectSession({name: 'inspect', target: {testId: 'increment'}}, session());
  const secret = await inspectSession({name: 'inspect', target: {testId: 'secret'}}, session());
  await command('perform', {id: increment.id, kind: 'tap'});
  await command('fill', {id: secret.id, text: 'hunter2'});
  await snapshot(32);

  const stopped = await inspectSession({name: 'profile', action: 'stop'}, session());
  assert.equal(stopped.profiling, false);
  assert.ok(stopped.totals.commits >= 1);
  assert.ok(stopped.totals.fibersWithCommitEvidence >= 1);
  assert.ok(stopped.totals.mounts >= 1);
  assert.ok(stopped.components.some(component => component.mounts >= 1));
  assert.ok(stopped.components.length >= 1);
  assert.ok(stopped.components.some(component => component.evidence.length));
  assert.ok(stopped.components.some(component => component.changedPropKeys.length));
  assert.equal(stopped.timings.reactReported.available, false);
  assert.ok(stopped.elapsed.deviceVirtualMs >= 0);
  assert.ok(stopped.elapsed.hostWallMs >= 0);
  assert.ok(!JSON.stringify(stopped).includes('hunter2'));
  assert.ok(!JSON.stringify(inspection).includes('hunter2'));

  const restarted = await inspectSession({name: 'profile', action: 'start'}, session());
  assert.equal(restarted.profiling, true);
  await snapshot(1300);
  const unmountProfile = await inspectSession({name: 'profile', action: 'stop'}, session());
  assert.ok(unmountProfile.totals.unmounts >= 1);
  assert.ok(unmountProfile.components.some(component => component.unmounts >= 1));

  const uncovered = await inspectSession({name: 'explain', target: {testId: 'covered'}}, session());
  assert.equal(uncovered.actionable, true);
  await assert.rejects(() => inspectSession({name: 'profile', action: 'stop'}, session()), /not running/);

  console.log('ok  session-inspect', platform);
} finally {
  if (child.exitCode == null) child.kill();
  rmSync(work, {recursive: true, force: true});
}
