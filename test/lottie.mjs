// Regression test for https://github.com/kazutoyo/petasos/issues/35.
// Exercises LottieAnimationView timing, events, commands, drawing and unmount guards on real iOS/Android screenshots.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {execFileSync, spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {inflateSync} from 'node:zlib';

const root = mkdtempSync(join(tmpdir(), 'petasos-lottie-'));
const fantom = join(process.env.PETASOS_RN ?? '.rn', 'private/react-native-fantom');
const tester = process.env.PETASOS_TESTER ?? join(fantom, 'build/tester-opt/fantom_tester');

function dependencies(source) {
  const entry = source.match(/AppRegistry\.registerComponent\('main'[\s\S]*?\),0,\[([^\]]+)\]\);/);
  assert.ok(entry, 'could not find example entry dependencies');
  const component = entry[1].split(',').map(Number)[3];
  const main = source.match(new RegExp('\\),' + component + ',\\[([^\\]]+)\\]\\);'));
  assert.ok(main, 'could not find example main component dependencies');
  const deps = main[1].split(',').map(Number);
  return {react: deps[1], reactNative: deps[2]};
}

const animationSource = `
function still(k){return {a:0,k:k}}
var dot={
  v:'5.7.0',fr:25,ip:0,op:10,w:100,h:100,assets:[],
  layers:[{
    ty:4,ip:0,op:10,st:0,
    ks:{o:still(100),r:still(0),a:still([0,0]),s:still([100,100]),
      p:{a:1,k:[{t:0,s:[20,50],i:{x:1,y:1},o:{x:0,y:0}},{t:10,s:[80,50]}]}},
    shapes:[{ty:'gr',it:[
      {ty:'el',p:still([0,0]),s:still([30,30])},
      {ty:'st',w:still(1),c:still([0,0,0]),o:still(100)},
      {ty:'fl',c:still([0,0.4,1]),o:still(100)},
      {ty:'tr',p:still([0,0]),a:still([0,0]),s:still([100,100]),r:still(0),o:still(100)}
    ]}]
  },{
    ty:4,ip:0,op:10,st:0,
    ks:{o:still(100),r:still(0),a:still([0,0]),s:still([100,100]),p:still([0,0])},
    shapes:[{ty:'gr',it:[{ty:'tm',s:still(0),e:still(50),o:still(0)},{ty:'tr',p:still([0,0]),a:still([0,0]),s:still([100,100]),r:still(0),o:still(100)}]}]
  }]
};
var tr={ty:'tr',p:still([0,0]),a:still([0,0]),s:still([100,100]),r:still(0),o:still(100)};
var shifted={ty:'tr',p:still([10,5]),a:still([0,0]),s:still([100,100]),r:still(0),o:still(100)};
var fill=function(rgb){return {ty:'fl',c:still(rgb),o:still(100)}};
var rect=function(x,y,w,h){return {ty:'rc',p:still([x,y]),s:still([w,h]),r:still(0)}};
var zeros=[[0,0],[0,0],[0,0],[0,0]];
var pathAt=function(x){return {v:[[x,10],[x+20,10],[x+20,30],[x,30]],i:zeros,o:zeros,c:true}};
var morph={
  v:'5.7.0',fr:25,ip:0,op:10,w:100,h:100,assets:[],
  layers:[{ty:4,ip:0,op:10,st:0,
    ks:{o:still(100),r:still(0),a:still([0,0]),s:still([100,100]),p:still([0,0])},
    shapes:[{ty:'gr',it:[
      {ty:'sh',ks:{a:1,k:[{t:0,s:[pathAt(0)],e:[pathAt(40)]},{t:10,s:[pathAt(40)]}]}},
      fill([1,0,0.8]),tr
    ]}]
  }]
};
var paints={
  v:'5.7.0',fr:25,ip:0,op:10,w:100,h:100,assets:[],
  layers:[{
    ty:4,ip:0,op:10,st:0,
    ks:{o:still(100),r:still(0),a:still([0,0]),s:still([100,100]),p:still([0,0])},
    shapes:[
      {ty:'gr',it:[rect(40,50,30,30),fill([1,0,0]),tr]},
      {ty:'gr',it:[rect(50,50,30,30),fill([0,0,1]),tr]}
    ]
  },{
    ty:4,ip:0,op:10,st:0,
    ks:{o:still(100),r:still(0),a:still([0,0]),s:still([100,100]),p:still([0,0])},
    shapes:[{ty:'gr',it:[rect(80,20,20,20),shifted]},fill([0,0.7,0])]
  }]
};
`;

function appModule({react, reactNative}) {
  return `
__d((function(g,r,i,a,m,e,d){
var React=r(d[0]), RN=r(d[1]), h=React.createElement;
${animationSource}
var NativeLottie=RN.codegenNativeComponent('LottieAnimationView');
var Commands=RN.codegenNativeCommands({supportedCommands:['play','pause','resume','reset']});
function Button(id,label,onPress){
  return h(RN.Pressable,{testID:id,onPress:onPress,style:{margin:2,padding:5,backgroundColor:'#ddd'}},h(RN.Text,null,label));
}
function App(){
  var eventState=React.useState(''), events=eventState[0], setEvents=eventState[1];
  var shownState=React.useState(true), shown=shownState[0], setShown=shownState[1];
  var activeProgressState=React.useState(0), activeProgress=activeProgressState[0], setActiveProgress=activeProgressState[1];
  var ref=React.useRef(null);
  var add=function(x){setEvents(function(old){return old?old+','+x:x})};
  var source=JSON.stringify(dot);
  return h(RN.View,{style:{flex:1,backgroundColor:'white',paddingTop:30}},
    shown?h(NativeLottie,{
      testID:'lottie',ref:ref,style:{width:200,height:200,marginLeft:20},sourceJson:source,
      autoPlay:true,loop:false,speed:1,progress:0,
      onAnimationLoaded:function(){add('loaded')},
      onAnimationFinish:function(e){add('finish:'+e.nativeEvent.isCancelled)},
      onAnimationFailure:function(){add('mainfailure')}
    }):null,
    h(NativeLottie,{testID:'progress',style:{width:100,height:100},sourceJson:source,progress:0.75,speed:0.5,autoPlay:false,loop:false}),
    h(NativeLottie,{testID:'active-progress',style:{width:1,height:1},sourceJson:source,progress:activeProgress,speed:0.05,autoPlay:true,loop:false,onAnimationFinish:function(e){add('progressfinish:'+e.nativeEvent.isCancelled)}}),
    h(NativeLottie,{testID:'morph',style:{width:100,height:100},sourceJson:JSON.stringify(morph),progress:0.5,speed:0,autoPlay:false,loop:false}),
    h(NativeLottie,{testID:'paints',style:{width:100,height:100},sourceJson:JSON.stringify(paints),progress:0,speed:0,autoPlay:false,loop:false}),
    h(NativeLottie,{testID:'malformed',style:{width:1,height:1},sourceJson:'{"fr":25,"ip":0,"op":10,"layers":[null]}',onAnimationFailure:function(){add('nestedfailure')}}),
    h(NativeLottie,{testID:'speed',style:{width:1,height:1},sourceJson:source,autoPlay:true,loop:false,speed:2,onAnimationFinish:function(){add('speedfinish')}}),
    h(NativeLottie,{testID:'loop',style:{width:1,height:1},sourceJson:source,autoPlay:true,loop:true,speed:1,onAnimationFinish:function(){add('loopfinish')}}),
    h(NativeLottie,{testID:'invalid',style:{width:1,height:1},sourceJson:'{bad',onAnimationFailure:function(){add('failure')}}),
    h(RN.Text,{testID:'events'},events),
    h(RN.View,{style:{flexDirection:'row',flexWrap:'wrap'}},
      Button('set-progress','set progress',function(){setActiveProgress(0.5)}),
      Button('sentinel-play','play',function(){Commands.play(ref.current,-1,-1)}),
      Button('reverse-play','reverse',function(){Commands.play(ref.current,10,0)}),
      Button('pause','pause',function(){Commands.pause(ref.current)}),
      Button('resume','resume',function(){Commands.resume(ref.current)}),
      Button('reset','reset',function(){Commands.reset(ref.current)}),
      Button('toggle','toggle',function(){setShown(function(v){return !v})})));
}
RN.AppRegistry.registerComponent('lottietest',function(){return App});
}),10020,[${react},${reactNative}]);
__r(10020);
`;
}

function bundle(platform) {
  const prebuilt = join(process.env.PETASOS_RN ?? '.rn', 'bundles', `index-${platform}.js`);
  const input = existsSync(prebuilt) ? prebuilt : join(fantom, `petasos-${platform}`, 'app.js');
  const example = readFileSync(input, 'utf8');
  // RN 0.77 iOS replaces eager configs with broken lazy getters if ViewManagerNames is present.
  const check = `
    (function() {
      var constants = globalThis.RN$LegacyInterop_UIManager_getConstants();
      if (!constants.LottieAnimationView) throw Error('Missing eager Lottie config');
      if (${platform === 'ios'} ? 'ViewManagerNames' in constants : !constants.ViewManagerNames.includes('LottieAnimationView'))
        throw Error('Unexpected ViewManagerNames on ${platform}');
    })();
  `;
  const source = check + example + appModule(dependencies(example));
  const js = join(root, `lottie-${platform}.js`);
  const hbc = js + '.hbc';
  writeFileSync(js, source);
  execFileSync(process.execPath, ['src/pack.mjs', platform, js, hbc, '--modules=lottie'], {stdio: 'pipe'});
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

function pngPixel(file, x, y) {
  const buf = readFileSync(file);
  let width = 0, height = 0;
  const idat = [];
  for (let i = 8; i < buf.length;) {
    const len = buf.readUInt32BE(i), type = buf.subarray(i + 4, i + 8).toString('ascii'), data = buf.subarray(i + 8, i + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); }
    if (type === 'IDAT') idat.push(data);
    i += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat)), stride = 1 + width * 4, pixels = Buffer.alloc(height * width * 4);
  for (let row = 0; row < height; row++) {
    const filter = raw[row * stride];
    for (let col = 0; col < width * 4; col++) {
      const a = col >= 4 ? pixels[row * width * 4 + col - 4] : 0;
      const b = row > 0 ? pixels[(row - 1) * width * 4 + col] : 0;
      const c = row > 0 && col >= 4 ? pixels[(row - 1) * width * 4 + col - 4] : 0;
      const cur = raw[row * stride + 1 + col];
      let v = cur;
      if (filter === 1) v = (cur + a) & 0xff;
      else if (filter === 2) v = (cur + b) & 0xff;
      else if (filter === 3) v = (cur + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = (cur + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
      pixels[row * width * 4 + col] = v;
    }
  }
  const off = (y * width + x) * 4;
  return [pixels[off], pixels[off + 1], pixels[off + 2], pixels[off + 3]];
}

function walk(node, visit) {
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}
function byTestId(root, testId) {
  let found = null;
  walk(root, node => { if (node.testId === testId) found = node; });
  assert.ok(found, `missing ${testId}`);
  return found;
}
const eventsOf = tree => byTestId(tree, 'events').text ?? '';
const count = (events, part) => events.split(',').filter(x => x === part).length;
const nearBlue = pixel => pixel[2] > 180 && pixel[1] > 60 && pixel[0] < 60;
const nearRed = pixel => pixel[0] > 180 && pixel[1] < 80 && pixel[2] < 80;
const nearGreen = pixel => pixel[1] > 100 && pixel[0] < 80 && pixel[2] < 80;
const nearMagenta = pixel => pixel[0] > 180 && pixel[2] > 150 && pixel[1] < 80;

async function run(platform) {
  const app = await launch(platform);
  const send = async (name, args) => {
    const reply = await app.send(name, args);
    assert.equal(reply.ok, true, `${reply.error ?? ''}\n${reply.stack ?? ''}\n${app.log().slice(-1000)}`);
    return reply.value ?? {};
  };
  const observe = async () => (await send('observe', {})).root;
  const tap = async id => {
    const tree = await observe();
    await send('perform', {id: byTestId(tree, id).id, kind: 'tap'});
  };
  const shot = async name => {
    const file = join(root, `${platform}-${name}.png`);
    await send('screenshot', file);
    return file;
  };
  try {
    await send('launch', {width: 402, height: 874, scale: 1, appKey: 'lottietest'});
    await send('advance', {ms: 32});
    let tree = await observe();
    let events = eventsOf(tree);
    assert.ok(events.includes('loaded'), `${platform}: no loaded event: ${events}\n${app.log().slice(-1000)}`);
    assert.ok(events.includes('failure'), `${platform}: no failure event: ${events}`);
    assert.ok(events.includes('nestedfailure'), `${platform}: malformed nested records did not fail through the event: ${events}`);
    let report = await send('report');
    assert.deepEqual(report.unsupported ?? [], [], `${platform}: LottieAnimationView should be supported`);
    assert.ok((report.omissions ?? []).includes('LottieAnimationView trim paths'), `${platform}: trim path omission missing: ${JSON.stringify(report)}`);

    const rect = byTestId(tree, 'lottie').rect;
    const cx = x => Math.round(rect.x + x), cy = Math.round(rect.y + 100);
    let file = await shot('initial');
    assert.ok(nearBlue(pngPixel(file, cx(40), cy)), `${platform}: moving dot is not near the left initially`);
    assert.ok(!nearBlue(pngPixel(file, cx(160), cy)), `${platform}: moving dot reached the right too early`);
    const progressRect = byTestId(tree, 'progress').rect;
    const progressPixel = pngPixel(file, Math.round(progressRect.x + 65), Math.round(progressRect.y + 50));
    assert.ok(nearBlue(progressPixel), `${platform}: static progress is not at three quarters: ${progressPixel}`);

    const morphRect = byTestId(tree, 'morph').rect;
    const morphPixel = pngPixel(file, Math.round(morphRect.x + 30), Math.round(morphRect.y + 20));
    assert.ok(nearMagenta(morphPixel), `${platform}: animated path did not interpolate to its midpoint: ${morphPixel}`);
    const paintRect = byTestId(tree, 'paints').rect;
    const overlapPixel = pngPixel(file, Math.round(paintRect.x + 50), Math.round(paintRect.y + 50));
    const inheritedPixel = pngPixel(file, Math.round(paintRect.x + 90), Math.round(paintRect.y + 25));
    assert.ok(nearRed(overlapPixel), `${platform}: earlier shape group is not above the later one: ${overlapPixel}`);
    assert.ok(nearGreen(inheritedPixel), `${platform}: group path did not inherit the parent fill: ${inheritedPixel}`);

    // At 250 virtual milliseconds the double-speed animation (0.2s) has finished, while the normal one (0.4s)
    // has not and the looping one never does.
    await send('advance', {ms: 218});
    tree = await observe();
    events = eventsOf(tree);
    assert.equal(count(events, 'speedfinish'), 1, `${platform}: speed 2 did not finish early: ${events}`);
    assert.equal(count(events, 'loopfinish'), 0, `${platform}: looping animation emitted finish: ${events}`);
    assert.equal(count(events, 'finish:false'), 0, `${platform}: normal-speed animation finished too early: ${events}`);

    await send('advance', {ms: 282});
    tree = await observe();
    events = eventsOf(tree);
    assert.equal(count(events, 'finish:false'), 1, `${platform}: autoplay did not finish once: ${events}`);
    file = await shot('finished');
    assert.ok(nearBlue(pngPixel(file, Math.round(progressRect.x + 60), Math.round(progressRect.y + 50))), 'static progress moved');
    assert.ok(nearBlue(pngPixel(file, cx(160), cy)), `${platform}: moving dot is not near the right at finish`);

    // play(-1,-1) is the sentinel form. Pause does not finish, and resume completes from the frozen frame.
    await tap('sentinel-play');
    await send('advance', {ms: 100});
    await tap('pause');
    await send('advance', {ms: 300});
    tree = await observe();
    assert.equal(count(eventsOf(tree), 'finish:false'), 1, `${platform}: pause emitted a finish event`);
    assert.equal(count(eventsOf(tree), 'finish:true'), platform === 'ios' ? 1 : 0, `${platform}: pause cancellation does not match the platform: ${eventsOf(tree)}`);
    await tap('resume');
    await send('advance', {ms: 500});
    tree = await observe();
    assert.equal(count(eventsOf(tree), 'finish:false'), 2, `${platform}: resume did not finish: ${eventsOf(tree)}`);

    // Reset while playing reports cancellation, and does not run after that.
    await tap('sentinel-play');
    await send('advance', {ms: 100});
    await tap('reset');
    await send('advance', {ms: 100});
    tree = await observe();
    events = eventsOf(tree);
    assert.equal(count(events, 'finish:true'), platform === 'ios' ? 2 : 1, `${platform}: reset did not report cancellation: ${events}`);

    // Explicit frames in reverse order run backwards and finish back at the left.
    await tap('reverse-play');
    await send('advance', {ms: 500});
    tree = await observe();
    events = eventsOf(tree);
    assert.equal(count(events, 'finish:false'), 3, `${platform}: reverse play did not finish: ${events}`);
    file = await shot('reverse-finished');
    assert.ok(nearBlue(pngPixel(file, cx(40), cy)), `${platform}: reverse playback did not finish near the left`);
    await tap('sentinel-play');
    await send('advance', {ms: 500});
    file = await shot('forward-again');
    if (platform === 'ios') assert.ok(nearBlue(pngPixel(file, cx(160), cy)), 'iOS sentinel playback did not restore forward playback');
    else assert.ok(nearBlue(pngPixel(file, cx(40), cy)), 'Android sentinel playback did not preserve reverse playback');

    await tap('set-progress');
    tree = await observe();
    events = eventsOf(tree);
    assert.equal(count(events, 'progressfinish:true'), platform === 'ios' ? 1 : 0, `${platform}: progress cancellation does not match the platform: ${events}`);
    assert.equal(count(events, 'progressfinish:false'), 0, `${platform}: progress change finished early: ${events}`);
    await send('advance', {ms: 5000});
    tree = await observe();
    events = eventsOf(tree);
    assert.equal(count(events, 'progressfinish:true'), platform === 'ios' ? 1 : 0, `${platform}: progress cancellation changed later: ${events}`);
    assert.equal(count(events, 'progressfinish:false'), platform === 'ios' ? 0 : 1, `${platform}: Android progress change did not continue to completion: ${events}`);


    // Unmounting cancels the virtual-time pump without emitting events or touching a stale fiber.
    await tap('sentinel-play');
    await send('advance', {ms: 100});
    tree = await observe();
    const beforeUnmount = eventsOf(tree);
    await tap('toggle');
    await send('advance', {ms: 500});
    tree = await observe();
    assert.equal(eventsOf(tree), beforeUnmount, `${platform}: events arrived after unmount`);
    await tap('toggle');
    await send('advance', {ms: 100});
    tree = await observe();
    assert.equal(count(eventsOf(tree), 'loaded'), 2, `${platform}: remount did not load again: ${eventsOf(tree)}`);
  } finally {
    app.close();
  }
  console.log(`PASS ${platform} LottieAnimationView`);
}

try {
  await run('ios');
  await run('android');
} finally {
  rmSync(root, {recursive: true, force: true});
}
