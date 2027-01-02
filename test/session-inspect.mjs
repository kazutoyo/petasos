// Requires the host in .rn (or PETASOS_RN). Builds its own fixture; no simulator or emulator is involved.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {semanticTree} from '../src/semantic.mjs';
import {inspectSession} from '../src/session-inspect.mjs';
import {loadSourceMapForBundle, parseSourceMap, sidecarPathFor} from '../src/source-map.mjs';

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
    h(RN.Pressable,{testID:'alert',style:{height:44,margin:8,alignItems:'center',justifyContent:'center',backgroundColor:'#999'},onPress:function(){RN.Alert.alert('Delete item?','This cannot be undone.',[{text:'Cancel',style:'cancel'},{text:'Delete',style:'destructive'}])}},h(RN.Text,null,'Show alert')),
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
    h(RN.ScrollView,{testID:'keyboard-scroll',pointerEvents:'box-none',style:{position:'absolute',left:230,width:150,top:450,height:350}},
      h(RN.TextInput,{testID:'keyboard-input',placeholder:'Keyboard field',style:{height:40,marginTop:10,borderWidth:1}}),
      h(RN.Pressable,{testID:'keyboard-covered',style:{height:80,marginTop:100},onPress:function(){}},h(RN.Text,null,'Covered keyboard action'))),
    cover&&h(RN.View,{testID:'cover',style:{position:'absolute',left:0,right:0,top:42,height:78,backgroundColor:'#fde68a',padding:8}},h(RN.Text,null,'Overlay')));
}
e.default=App;
}),900,[${reactId},${reactNativeId}]);
`;
const patched = baseBundle
  .replace(registration, "t.AppRegistry.registerComponent('main',(()=>r(900).default))")
  .replace(/\n__r\(0\);\s*$/, '\n' + fixtureModule + '\n__r(0);\n');
if (patched === baseBundle || !patched.includes('),900,[' + reactId + ',' + reactNativeId + '])')) throw new Error('Could not install the inspection fixture module');
// Build a minimal v3 source map mapping the fixture Counter and App lines back to original files.
function encodeVlq(value) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let vlq = value < 0 ? ((-value) << 1) | 1 : value << 1;
  let out = '';
  do {
    let digit = vlq & 31;
    vlq >>>= 5;
    if (vlq > 0) digit |= 32;
    out += chars[digit];
  } while (vlq > 0);
  return out;
}
const patchedLines = patched.split('\n');
const counterLine = patchedLines.findIndex(line => line.startsWith('function Counter()')) + 1;
const appLine = patchedLines.findIndex(line => line.startsWith('function App()')) + 1;
assert.ok(counterLine > 0 && appLine > 0, 'fixture component lines found in patched bundle');
const mapLines = new Array(Math.max(counterLine, appLine)).fill('');
// Line counterLine -> source 0 (src/Counter.tsx), origLine 10 (0-based 9), origCol 0
mapLines[counterLine - 1] = encodeVlq(0) + encodeVlq(0) + encodeVlq(9) + encodeVlq(0);
// Line appLine -> source 1 (src/App.tsx), origLine 20 (0-based 19, delta +10), origCol 0
mapLines[appLine - 1] = encodeVlq(0) + encodeVlq(1) + encodeVlq(10) + encodeVlq(0);
writeFileSync(appJs, patched);
writeFileSync(`${appJs}.map`, JSON.stringify({
  version: 3,
  sources: ['src/Counter.tsx', 'src/App.tsx'],
  names: [],
  mappings: mapLines.join(';'),
}));
execFileSync(process.execPath, [join(root, 'src/pack.mjs'), platform, appJs, appHbc], {cwd: root, stdio: 'inherit', env: {...process.env, PETASOS_RN: rn}});
assert.ok(existsSync(sidecarPathFor(appHbc)), 'pack.mjs writes a source map sidecar when adjacent .map exists');
const packedSourceMap = loadSourceMapForBundle(appHbc);
assert.ok(packedSourceMap && packedSourceMap.preludeLines > 0, 'packed source map sidecar loads with preludeLines');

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

  // Resolve original component source locations via the real packed .hbc + .map sidecar.
  const mappedInspection = await inspectSession(
    {name: 'inspect', target: {testId: 'covered'}},
    {...session(), sourceMap: packedSourceMap.map, getBundleSource: packedSourceMap.getBundleSource},
  );
  const counterEntry = mappedInspection.fiber.ancestry.find(e => e.name === 'Counter');
  const appEntry = mappedInspection.fiber.ancestry.find(e => e.name === 'App');
  assert.ok(counterEntry, 'Counter fiber appears in ancestry');
  assert.ok(appEntry, 'App fiber appears in ancestry');
  assert.equal(mappedInspection.fiber.sourceAvailable, true);
  assert.deepEqual(counterEntry.source, {
    fileName: 'src/Counter.tsx',
    lineNumber: 10,
    columnNumber: 0,
    resolvedVia: 'source-map',
  });
  assert.deepEqual(appEntry.source, {
    fileName: 'src/App.tsx',
    lineNumber: 20,
    columnNumber: 0,
    resolvedVia: 'source-map',
  });

  // Synthetic _debugStack (generatedSource) resolution with preludeLines offset, and precedence of _debugSource.
  const syntheticMap = parseSourceMap({
    version: 3,
    sources: ['app/Widget.tsx'],
    names: [],
    mappings: 'AAAA',
  }, {preludeLines: 50});
  const syntheticRef = new Map([['@e1', {id: '10'}]]);
  const syntheticScreen = {nodes: [{ref: '@e1', role: 'button', label: 'Go', states: {}}]};
  const syntheticInspect = await inspectSession(
    {name: 'inspect', target: {label: 'Go'}},
    {
      call: async () => ({
        fiber: {
          sourceAvailable: false,
          ancestry: [
            {depth: 0, kind: 'host', name: 'RCTView', source: {fileName: 'existing.tsx', lineNumber: 3, columnNumber: 1}},
            {depth: 1, kind: 'function', name: 'Widget', generatedSource: {lineNumber: 51, columnNumber: 0}},
            {depth: 2, kind: 'function', name: 'Unmapped', generatedSource: {lineNumber: 999, columnNumber: 0}},
          ],
        },
      }),
      tree: {targets: syntheticRef},
      screen: syntheticScreen,
      required: s => s.nodes[0],
      sourceMap: syntheticMap,
    },
  );
  assert.equal(syntheticInspect.fiber.sourceAvailable, true);
  assert.deepEqual(syntheticInspect.fiber.ancestry[0].source, {fileName: 'existing.tsx', lineNumber: 3, columnNumber: 1});
  assert.deepEqual(syntheticInspect.fiber.ancestry[1].source, {fileName: 'app/Widget.tsx', lineNumber: 1, columnNumber: 0, resolvedVia: 'source-map'});
  assert.equal(syntheticInspect.fiber.ancestry[2].source, undefined);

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

  // The host models keyboard occlusion only on iOS.
  if (platform === 'ios') {
    assert.equal(screen.keyboardVisible, true);
    assert.ok(select(screen, {testId: 'keyboard-input'}).ref, 'a visible input inside a keyboard-covered scroll container remains selectable');
    assert.equal(JSON.stringify(screen).includes('keyboard-scroll'), false, 'the keyboard-covered scroll container itself is not selectable');
    assert.equal(JSON.stringify(screen).includes('keyboard-covered'), false, 'a descendant covered by the keyboard stays hidden');
    assert.equal(JSON.stringify(screen).includes('Covered keyboard action'), false, 'text inside a keyboard-covered descendant stays hidden');
  }

  const populatedSecret = await inspectSession({name: 'inspect', target: {testId: 'secret'}}, session());
  assert.equal(populatedSecret.states.secure, true);
  assert.ok(!JSON.stringify(populatedSecret).includes('hunter2'));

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

  const restarted = await inspectSession({name: 'profile', action: 'start'}, session());
  assert.equal(restarted.profiling, true);
  await snapshot(1300);
  const unmountProfile = await inspectSession({name: 'profile', action: 'stop'}, session());
  assert.ok(unmountProfile.totals.unmounts >= 1);
  assert.ok(unmountProfile.components.some(component => component.unmounts >= 1));

  const uncovered = await inspectSession({name: 'explain', target: {testId: 'covered'}}, session());
  assert.equal(uncovered.actionable, true);
  await assert.rejects(() => inspectSession({name: 'profile', action: 'stop'}, session()), /not running/);

  // --- Synthetic controls: a modal Alert is a window of the operating system. ---
  const alertButton = await inspectSession({name: 'inspect', target: {testId: 'alert'}}, session());
  await command('perform', {id: alertButton.id, kind: 'tap'});
  // The ref of an underlying control still resolves while the alert covers it. The modal window takes every touch.
  const underneathModal = await inspectSession({name: 'explain', target: {testId: 'increment'}}, session());
  assert.equal(underneathModal.actionable, false);
  assert.equal(underneathModal.reason, 'covered by a window of the operating system');
  assert.equal(underneathModal.coveringWindow.modal, true);
  assert.ok(underneathModal.coveringWindow.frame.width > 0);

  await snapshot(32);
  const beforeInspection = JSON.stringify(screen);
  const deleteLabel = platform === 'android' ? 'DELETE' : 'Delete';
  const deleteButton = select(screen, {role: 'button', label: deleteLabel});
  assert.ok(deleteButton.ref, 'the Delete dialog button has a session ref');

  const deleteInspection = await inspectSession({name: 'inspect', target: {label: deleteLabel}}, session());
  assert.equal(deleteInspection.ok, true);
  assert.match(deleteInspection.id, /^window-\d+-/);
  assert.equal(deleteInspection.synthetic, 'window-item');
  assert.equal(deleteInspection.role, 'button');
  assert.ok(deleteInspection.bounds.rect.width > 0 && deleteInspection.bounds.rect.height > 0);
  assert.ok(deleteInspection.bounds.visibleRect.width > 0);
  assert.equal(deleteInspection.hitTest.actionable, true);
  assert.equal(deleteInspection.fiber.supported, false);
  assert.equal(deleteInspection.fiber.reason, 'synthetic-control');

  const deleteExplanation = await inspectSession({name: 'explain', target: {label: deleteLabel}}, session());
  assert.equal(deleteExplanation.actionable, true);
  assert.equal(deleteExplanation.synthetic, 'window-item');

  // The title of the dialog is visible but has no press action, so interception cannot be answered for it.
  const prefix = deleteInspection.id.match(/^window-\d+-/)[0];
  const titleExplanation = await command('explain', {id: prefix + 'title'});
  assert.equal(titleExplanation.actionable, null);
  assert.equal(titleExplanation.unsupported.code, 'no-press-action');
  const titleInspection = await command('inspect', {id: prefix + 'title'});
  assert.equal(titleInspection.bounds.rect.width > 0, true);
  assert.equal(titleInspection.hitTest.unsupported.code, 'no-press-action');

  // Inspection does not mutate the session: the same snapshot answers afterwards, refs included.
  await snapshot();
  assert.equal(JSON.stringify(screen), beforeInspection);

  await command('perform', {id: deleteInspection.id, kind: 'tap'});
  await snapshot(32);
  const afterDismissal = await inspectSession({name: 'explain', target: {testId: 'increment'}}, session());
  assert.equal(afterDismissal.actionable, true);

  console.log('ok  session-inspect', platform);
} finally {
  if (child.exitCode == null) child.kill();
  rmSync(work, {recursive: true, force: true});
}

// --- Actual host synthetic controls, without React: the compact date picker exposes its pills as header items and
// opens a nonmodal popover window. The popover takes every touch while it is open, even though it is not modal. iOS only. ---
if (platform === 'ios') {
  const {requireHost, testerIn} = await import('../src/host.mjs');
  function pickerFixture() {
    const m = nativeFabricUIManager;
    globalThis.RN$stopSurface = () => {};
    globalThis.RN$AppRegistry = {getAppKeys: () => ['main'], runApplication(_, {rootTag}) {
      let tag = 0;
      const node = (type, props) => {
        const f = {type, tag: 5, stateNode: {canonical: {currentProps: props, nativeTag: tag += 2}}};
        f.stateNode.node = m.createNode(tag, type, rootTag, {collapsable: false, ...props.style}, f);
        return f;
      };
      const noon = Date.UTC(2026, 11, 27, 0, 30);
      const log = node('RCTView', {testID: 'log', accessible: true, accessibilityLabel: 'log', style: {height: 20, marginTop: 400}});
      const picker = node('RNDateTimePicker', {date: noon, style: {}, timeZoneOffsetInMinutes: 540, testID: 'compact'});
      log.sibling = picker;
      const set = m.createChildSet(rootTag);
      for (const f of [log, picker]) m.appendChildToSet(set, f.stateNode.node);
      m.completeRoot(rootTag, set);
      __REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot(1, {containerInfo: rootTag, current: {child: log}});
    }};
  }
  const dir = mkdtempSync(join(tmpdir(), 'petasos-inspect-synthetic-'));
  const pickerChild = await (async () => {
    const js = join(dir, 'app.js'), bundle = join(dir, 'app.hbc');
    writeFileSync(js, `(${pickerFixture})();`);
    execFileSync(process.execPath, [join(root, 'src/pack.mjs'), 'ios', js, bundle], {cwd: root, stdio: 'inherit', env: {...process.env, PETASOS_RN: rn}});
    const host = requireHost();
    return spawn(testerIn(host), ['--bundlePath', bundle, '--interactive', '--minLogLevel', 'error'], {stdio: ['pipe', 'pipe', 'inherit']});
  })();
  const pickerLines = createInterface({input: pickerChild.stdout})[Symbol.asyncIterator]();
  async function pickerCommand(name, arg) {
    const source = `$$petasos(${JSON.stringify(name)}, ${JSON.stringify(arg)})`;
    pickerChild.stdin.write(Buffer.byteLength(source) + '\n' + source);
    let result;
    for (;;) {
      const {value: line, done} = await pickerLines.next();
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
  const walk = n => [n, ...n.children.flatMap(walk)];
  try {
    await pickerCommand('launch', {});
    const nodes = async () => walk((await pickerCommand('observe', {advance: 32})).root).slice(1);
    const pill = (await nodes()).find(n => String(n.id).startsWith('picker-') && n.role === 'button');
    assert.ok(pill, 'the compact picker exposes a synthetic pill');

    // The pill is a header item: accurate geometry, actionable, owner identity, and structured unsupported fiber.
    const pillInspection = await pickerCommand('inspect', {id: pill.id});
    assert.equal(pillInspection.synthetic, 'header-item');
    assert.equal(pillInspection.role, 'button');
    assert.ok(pillInspection.bounds.rect.width > 0 && pillInspection.bounds.rect.height > 0);
    assert.ok(pillInspection.bounds.visibleRect.width > 0);
    assert.equal(pillInspection.hitTest.actionable, true);
    assert.equal(pillInspection.fiber.supported, false);
    assert.equal(pillInspection.fiber.reason, 'synthetic-control');
    assert.equal(pillInspection.fiber.owner.testId, 'compact');
    assert.deepEqual(await pickerCommand('explain', {id: pill.id}).then(r => [r.actionable, r.synthetic]), [true, 'header-item']);

    // The popover of the picker is a nonmodal window of the operating system. It still takes every touch.
    await pickerCommand('perform', {id: pill.id, kind: 'tap'});
    const withPopup = await nodes();
    const log = withPopup.find(n => n.testId === 'log');
    assert.ok(log, 'the app stays visible behind the nonmodal popover');
    const underneath = await pickerCommand('explain', {id: log.id});
    assert.equal(underneath.actionable, false);
    assert.equal(underneath.reason, 'covered by a window of the operating system');
    assert.equal(underneath.coveringWindow.modal, false);
    const pillCovered = await pickerCommand('explain', {id: pill.id});
    assert.equal(pillCovered.actionable, false);
    assert.equal(pillCovered.reason, 'covered by a window of the operating system');

    // A day in the popover calendar is a window item with accurate geometry and actionability.
    const day = withPopup.find(n => /window-\d+-day-15$/.test(String(n.id)));
    assert.ok(day, 'the popover calendar exposes days');
    const dayInspection = await pickerCommand('inspect', {id: day.id});
    assert.equal(dayInspection.synthetic, 'window-item');
    assert.ok(dayInspection.bounds.rect.width > 0 && dayInspection.bounds.rect.height > 0);
    assert.equal(dayInspection.hitTest.actionable, true);
    assert.equal(dayInspection.hitTest.hitTarget.key, 'day-15');
    assert.equal(dayInspection.fiber.supported, false);
    assert.equal((await pickerCommand('explain', {id: day.id})).actionable, true);

    // The dismiss region covers the whole screen outside the popover frame without being clipped by it.
    const dismiss = withPopup.find(n => n.testId === 'PopoverDismissRegion');
    assert.ok(dismiss, 'the popover exposes its dismiss region');
    const dismissInspection = await pickerCommand('inspect', {id: dismiss.id});
    assert.ok(dismissInspection.bounds.rect.width > dayInspection.bounds.rect.width, 'the dismiss region is not clipped to the popover frame');

    await pickerCommand('perform', {id: dismiss.id, kind: 'tap'});
    await nodes();
    assert.equal((await pickerCommand('explain', {id: log.id})).actionable, true);
    assert.equal((await pickerCommand('explain', {id: pill.id})).actionable, true);
    console.log('ok  session-inspect synthetic host controls');
  } finally {
    if (pickerChild.exitCode == null) pickerChild.kill();
    rmSync(dir, {recursive: true, force: true});
  }
}
