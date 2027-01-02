// Regression test for https://github.com/kazutoyo/petasos/issues/40: a programmatic sibling scroll must not
// steal the responder from a press that caused it, while ancestor scrolls (#50) and real drags still cancel presses.
// The prebuilt host has no Metro, so this appends one unminified Metro module to the checked example bundle.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {execFileSync, spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const root = mkdtempSync(join(tmpdir(), 'petasos-scroll-responder-'));
const fantom = join(process.env.PETASOS_RN ?? '.rn', 'private/react-native-fantom');
const tester = process.env.PETASOS_TESTER ?? join(fantom, 'build/tester-opt/fantom_tester');
let currentLog = () => '';

function dependencies(source) {
  // The entry module names the example's main component. That component depends on the interop helper,
  // React, React Native, and the JSX runtime.
  const entry = source.match(/AppRegistry\.registerComponent\('main'[\s\S]*?\),0,\[([^\]]+)\]\);/);
  assert.ok(entry, 'could not find example entry dependencies');
  const component = entry[1].split(',').map(Number)[3];
  const main = source.match(new RegExp('\\),' + component + ',\\[([^\\]]+)\\]\\);'));
  assert.ok(main, 'could not find example main component dependencies');
  const deps = main[1].split(',').map(Number);
  return {react: deps[1], reactNative: deps[2]};
}

function appModule({react, reactNative}) {
  return `
__d((function(g,r,i,a,m,e,d){
var React=r(d[0]), RN=r(d[1]), h=React.createElement;
function App() {
  var strip=React.useRef(null), page=React.useRef(null);
  var state=React.useState({immediate:0,animated:0,ancestor:0,drag:0}), presses=state[0], setPresses=state[1];
  var scrollState=React.useState(0), scrolls=scrollState[0], setScrolls=scrollState[1];
  var flagState=React.useState('none'), scrollFlag=flagState[0], setScrollFlag=flagState[1];
  function press(key){setPresses(function(p){var next=Object.assign({},p);next[key]++;return next})}
  function trigger(animated){return function(){if(strip.current)strip.current.scrollTo({x:animated?240:120,y:0,animated:animated})}}
  function button(key,animated,label){return h(RN.Pressable,{testID:key,onTouchStart:trigger(animated),onPress:function(){press(key)}},h(RN.Text,{style:{padding:18,fontSize:18}},label))}
  return h(RN.ScrollView,{ref:page,style:{flex:1,backgroundColor:'white'},contentContainerStyle:{paddingTop:30,paddingBottom:800}},
    button('immediate',false,'immediate'),
    button('animated',true,'animated'),
    h(RN.ScrollView,{ref:strip,horizontal:true,testID:'strip',style:{height:70},scrollEventThrottle:16,onScroll:function(e){setScrolls(function(n){return n+1});setScrollFlag(String(e.nativeEvent.responderIgnoreScroll))}},
      h(RN.View,{style:{width:600,height:60}},h(RN.View,{testID:'strip-child',style:{marginLeft:200,width:100,height:60,backgroundColor:'#eee'}}))),
    h(RN.Pressable,{testID:'ancestor',onPress:function(){press('ancestor')},
      onTouchStart:function(){requestAnimationFrame(function(){page.current.scrollTo({y:120,animated:true})})}},
      h(RN.Text,{style:{padding:18,fontSize:18}},'ancestor')),
    h(RN.Pressable,{testID:'drag',onPress:function(){press('drag')}},h(RN.Text,{style:{padding:18,fontSize:18}},'drag')),
    h(RN.Text,{testID:'counts',style:{margin:12}},JSON.stringify({presses:presses,scrolls:scrolls,flag:scrollFlag})),
    h(RN.View,{style:{height:700}}));
}
RN.AppRegistry.registerComponent('scrollresponder',function(){return App});
}),10000,[${react},${reactNative}]);
__r(10000);
`;
}

function bundle(platform) {
  const prebuilt = join(process.env.PETASOS_RN ?? '.rn', 'bundles', `index-${platform}.js`);
  const input = existsSync(prebuilt) ? prebuilt : join(fantom, `petasos-${platform}`, 'app.js');
  const example = readFileSync(input, 'utf8');
  const source = example + appModule(dependencies(example));
  const js = join(root, `scroll-responder-${platform}.js`);
  const hbc = js + '.hbc';
  writeFileSync(js, source);
  execFileSync(process.execPath, ['src/pack.mts', platform, js, hbc, '--modules=core'], {stdio: 'pipe'});
  return hbc;
}

function command(name, arg) {
  const js = `$$petasos(${JSON.stringify(name)}, ${JSON.stringify(arg)})`;
  return Buffer.byteLength(js) + '\n' + js;
}

async function launch(platform) {
  const child = spawn(tester, ['--bundlePath', bundle(platform), '--interactive', '--minLogLevel', 'error', '--featureFlags', '{}'], {timeout: 15000});
  const err = [];
  child.stderr.on('data', chunk => err.push(String(chunk)));
  const lines = createInterface({input: child.stdout});
  const iterator = lines[Symbol.asyncIterator]();
  return {
    async send(name, arg) {
      child.stdin.write(command(name, arg));
      while (true) {
        const {value: line, done} = await iterator.next();
        assert.ok(!done, `host stopped: ${err.join('').slice(-800)}`);
        const reply = JSON.parse(line);
        if (reply.type === 'lc') return reply;
      }
    },
    close() { child.stdin.end(); child.kill(); },
    log() { return err.join(''); },
  };
}

function walk(node, visit) {
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}
function findByText(root, text) {
  let found = null;
  walk(root, node => { if ((node.text === text || node.name === text) && !found) found = node; });
  assert.ok(found, `missing ${text} in ` + JSON.stringify(root).slice(0, 1800) + '\nlog: ' + currentLog().slice(-1200));
  return found;
}
function counts(root) {
  let found = null;
  walk(root, node => { if (node.testId === 'counts') found = node; });
  assert.ok(found, 'missing counts');
  return JSON.parse(found.text);
}
function byTestId(root, testId) {
  let found = null;
  walk(root, node => { if (node.testId === testId) found = node; });
  assert.ok(found, `missing ${testId}`);
  return found;
}
function stripChildX(root) {
  return byTestId(root, 'strip-child').rect.x;
}

async function run(platform) {
  const app = await launch(platform);
  currentLog = app.log;
  const send = async (name, args) => {
    const reply = await app.send(name, args);
    assert.equal(reply.ok, true, (reply.error ?? reply.stack) + '\nhost log:\n' + app.log().slice(-1500));
    return reply.value ?? {};
  };
  try {
    await send('launch', {width: 390, height: 844, scale: 3, appKey: 'scrollresponder'});
    const press = async label => {
      const beforeTree = (await send('observe', {})).root;
      const before = {counts: counts(beforeTree), x: stripChildX(beforeTree)};
      const node = findByText(beforeTree, label);
      await send('perform', {id: node.id, kind: 'tap'});
      await send('advance', {ms: 350});
      const afterTree = (await send('observe', {})).root;
      return {before, after: {counts: counts(afterTree), x: stripChildX(afterTree)}};
    };
    let result = await press('immediate');
    assert.equal(result.after.counts.presses.immediate, 1, `immediate programmatic scroll stole the press: ${JSON.stringify(result)}`);
    assert.ok(result.after.counts.scrolls > result.before.counts.scrolls, 'immediate tap did not emit a new onScroll');
    assert.equal(result.after.counts.flag, 'true', 'programmatic scroll events must carry responderIgnoreScroll');
    assert.ok(result.after.x < result.before.x, `immediate tap did not commit movement: ${result.before.x} -> ${result.after.x}`);
    result = await press('animated');
    assert.equal(result.after.counts.presses.animated, 1, `animated programmatic scroll stole the press: ${JSON.stringify(result)}`);
    assert.ok(result.after.counts.scrolls > result.before.counts.scrolls, 'animated tap did not emit a new onScroll');
    assert.ok(result.after.x < result.before.x, `animated tap did not commit movement: ${result.before.x} -> ${result.after.x}`);

    const stripTree = (await send('observe', {})).root;
    const strip = byTestId(stripTree, 'strip').rect;
    const stationary = await send('swipe', {from: {x: strip.x + 300, y: strip.y + 20}, to: {x: strip.x + 250, y: strip.y + 20}, ms: 100, momentum: false, settle: true});
    assert.equal(stationary.moved, false, 'host reported movement at the horizontal end');
    const backwards = await send('swipe', {from: {x: strip.x + 250, y: strip.y + 20}, to: {x: strip.x + 300, y: strip.y + 20}, ms: 100, momentum: false, settle: true});
    assert.equal(backwards.moved, true, 'host did not report actual horizontal movement');

    const initialY = byTestId((await send('observe', {})).root, 'ancestor').rect.y;
    const tapped = await press('ancestor');
    const before = (await send('observe', {})).root;
    const delta = initialY - byTestId(before, 'ancestor').rect.y;
    assert.ok(Math.abs(delta - 120) < 1, `expected ancestor to scroll 120 points, got ${delta}`);
    assert.equal(tapped.after.counts.presses.ancestor, 0, 'ancestor scroll did not cancel the press');

    const drag = findByText(before, 'drag');
    await send('swipe', {from: {x: drag.rect.x + 40, y: drag.rect.y + 10}, to: {x: drag.rect.x + 40, y: drag.rect.y - 50}, ms: 300, settle: true});
    result = counts((await send('observe', {})).root);
    assert.equal(result.presses.drag, 0, 'a real vertical drag did not cancel the press');
  } finally {
    app.close();
  }
  console.log(`PASS ${platform} sibling and ancestor scroll responder behavior`);
}

try {
  await run('ios');
  await run('android');
} finally {
  rmSync(root, {recursive: true, force: true});
}
