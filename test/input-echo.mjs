// Regression test for https://github.com/kazutoyo/petasos/issues/41.
// Verifies that the native visual text of inputs follows uncontrolled edits, clear, controlled rejection,
// controlled transformation, and secure masking on real iOS/Android screenshots.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {execFileSync, spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {inflateSync} from 'node:zlib';

const root = mkdtempSync(join(tmpdir(), 'petasos-input-echo-'));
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

function appModule({react, reactNative}) {
  return `
__d((function(g,r,i,a,m,e,d){
var React=r(d[0]), RN=r(d[1]), h=React.createElement;
var inputStyle={width:150,height:42,fontSize:16,margin:4,padding:4,borderWidth:1,borderColor:'#999',color:'black',backgroundColor:'white'};
function input(id,extra){return h(RN.TextInput,Object.assign({testID:id,style:inputStyle},extra))}
function App(){
  var [masked,setMasked]=React.useState(true);
  var upperState=React.useState(''), upper=upperState[0], setUpper=upperState[1];
  var renderState=React.useState(0), renders=renderState[0], setRenders=renderState[1];
  var rerender=function(){setRenders(function(n){return n+1})};
  return h(RN.View,{style:{flex:1,flexDirection:'row',backgroundColor:'white',paddingTop:30}},
    h(RN.View,null,
      input('uncontrolled',{defaultValue:'start',onChangeText:rerender}),
      input('silent',{showSoftInputOnFocus:false}),
      input('reject',{value:'fixed',onChangeText:function(){}}),
      input('transform',{value:upper,onChangeText:function(text){setUpper(text.toUpperCase())}}),
      input('secure',{secureTextEntry:masked,defaultValue:'',onChangeText:rerender}),
      input('secure-controlled',{secureTextEntry:masked,value:'secret',onChangeText:function(){}}),
      h(RN.Pressable,{testID:'toggle',onPress:function(){setMasked(!masked)}},h(RN.Text,null,'Toggle')),
      h(RN.Text,{testID:'renders'},String(renders))),
    h(RN.View,null,
      input('ref-start',{value:'start',editable:false}),
      input('ref-tea',{value:'tea',editable:false}),
      input('ref-blank',{value:'',editable:false}),
      input('ref-fixed',{value:'fixed',editable:false}),
      input('ref-ABC',{value:'ABC',editable:false}),
      input('ref-bullets',{value:'••••••',editable:false}),
      input('ref-secret',{value:'secret',editable:false})));
}
RN.AppRegistry.registerComponent('redaction',function(){return function(){
  return h(RN.View,{style:{flex:1,backgroundColor:'white'}},
    input('visible',{secureTextEntry:true}),
    input('transparent',{secureTextEntry:true,style:Object.assign({},inputStyle,{opacity:0})}),
    input('covered',{secureTextEntry:true}),
    input('scaled',{secureTextEntry:true,defaultValue:'private',style:Object.assign({},inputStyle,{transform:[{scale:0.5}]})}),
    h(RN.View,{style:{position:'absolute',top:100,width:160,height:50,backgroundColor:'red'}}));
}});
RN.AppRegistry.registerComponent('inputecho',function(){return App});
}),10010,[${react},${reactNative}]);
__r(10010);
`;
}

function bundle(platform) {
  const prebuilt = join(process.env.PETASOS_RN ?? '.rn', 'bundles', `index-${platform}.js`);
  const input = existsSync(prebuilt) ? prebuilt : join(fantom, `petasos-${platform}`, 'app.js');
  const example = readFileSync(input, 'utf8');
  const source = example + appModule(dependencies(example));
  const js = join(root, `input-echo-${platform}.js`);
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

function decodePng(file) {
  const buf = readFileSync(file);
  let width = 0, height = 0;
  const idat = [];
  for (let i = 8; i < buf.length;) {
    const len = buf.readUInt32BE(i);
    const type = buf.subarray(i + 4, i + 8).toString('ascii');
    const data = buf.subarray(i + 8, i + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); }
    if (type === 'IDAT') idat.push(data);
    i += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = 1 + width * 4;
  const pixels = Buffer.alloc(height * width * 4);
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
  return {width, height, pixels};
}

function crop(png, rect) {
  const x = Math.round(rect.x), y = Math.round(rect.y), w = Math.round(rect.width), h = Math.round(rect.height);
  const out = Buffer.alloc(w * h * 4);
  for (let row = 0; row < h; row++) {
    const from = ((y + row) * png.width + x) * 4;
    png.pixels.copy(out, row * w * 4, from, from + w * 4);
  }
  return out;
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

async function run(platform) {
  const app = await launch(platform);
  const send = async (name, args) => {
    const reply = await app.send(name, args);
    assert.equal(reply.ok, true, (reply.error ?? reply.stack) + '\n' + app.log().slice(-1000));
    return reply.value ?? {};
  };
  const observe = async () => (await send('observe', {})).root;
  const shot = async name => {
    const file = join(root, `${platform}-${name}.png`);
    await send('screenshot', file);
    return decodePng(file);
  };
  try {
    await send('launch', {width: 402, height: 874, scale: 1, appKey: 'inputecho'});
    let tree = await observe();
    const node = id => byTestId(tree, id);
    const equalCrops = (png, a, b, label) => {
      const left = crop(png, node(a).rect), right = crop(png, node(b).rect);
      assert.ok(left.equals(right), `${platform}: ${label} crop differs`);
    };

    // The default value renders before editing, and an uncontrolled edit survives the rerender caused by onChangeText.
    let png = await shot('initial');
    const keyboardArea = image => crop(image, {x: 0, y: 546, width: 402, height: 328});
    const emptyArea = keyboardArea(png);
    equalCrops(png, 'uncontrolled', 'ref-start', 'initial default value');
    if (platform === 'ios') {
      await send('fill', {id: node('silent').id, text: 'typed'});
      tree = await observe();
      assert.equal(node('silent').states.focused, true);
      assert.ok(keyboardArea(await shot('silent')).equals(emptyArea));
    }
    await send('fill', {id: node('uncontrolled').id, text: 'tea'});
    tree = await observe();
    assert.equal(node('uncontrolled').value, 'tea');
    png = await shot('uncontrolled-tea');
    equalCrops(png, 'uncontrolled', 'ref-tea', 'uncontrolled echo after rerender');
    assert.ok(Number(node('renders').text) > 0, 'the uncontrolled change did not rerender the app');

    // clear() uses the same visual echo path and returns the field to its empty rendering.
    await send('perform', {id: node('uncontrolled').id, kind: 'clear'});
    tree = await observe();
    assert.equal(node('uncontrolled').value, '');
    png = await shot('uncontrolled-clear');
    equalCrops(png, 'uncontrolled', 'ref-blank', 'cleared uncontrolled input');

    // A controlled input that does not accept the edit reverts to its unchanged value.
    await send('fill', {id: node('reject').id, text: 'rejected'});
    tree = await observe();
    assert.equal(node('reject').value, 'fixed');
    png = await shot('controlled-reject');
    equalCrops(png, 'reject', 'ref-fixed', 'controlled rejection');

    // A controlled transformation renders the transformed value, not the raw typed text.
    await send('fill', {id: node('transform').id, text: 'abc'});
    tree = await observe();
    assert.equal(node('transform').value, 'ABC');
    png = await shot('controlled-transform');
    equalCrops(png, 'transform', 'ref-ABC', 'controlled transformation');

    // A secure uncontrolled input shows bullets, never the plaintext secret.
    await send('fill', {id: node('secure').id, text: 'secret'});
    tree = await observe();
    assert.equal(node('secure').states.secure, true);
    assert.equal(node('secure').value, undefined);
    png = await shot('secure');
    assert.equal(keyboardArea(png).equals(emptyArea), platform !== 'ios', platform + ': software keyboard visibility');
    equalCrops(png, 'secure', 'ref-bullets', 'secure masking');
    equalCrops(png, 'secure-controlled', 'ref-bullets', 'controlled secure masking');
    const secureCrop = crop(png, node('secure').rect), plaintextCrop = crop(png, node('ref-secret').rect);
    assert.ok(!secureCrop.equals(plaintextCrop), `${platform}: secure input exposes plaintext`);
    await send('dismissKeyboard');
    assert.ok(keyboardArea(await shot('dismissed')).equals(emptyArea), platform + ': keyboard persisted after dismissal');
    await send('perform', {id: node('toggle').id, kind: 'tap'});
    tree = await observe();
    png = await shot('revealed');
    equalCrops(png, 'secure', 'ref-secret', 'uncontrolled reveal');
    equalCrops(png, 'secure-controlled', 'ref-secret', 'controlled reveal');
  } finally {
    app.close();
  }
  const capture = await launch(platform);
  try {
    assert.ok((await capture.send('launch', {appKey: 'redaction', scale: 1, redactSecure: true})).ok);
    const file = join(root, platform + '-redaction.png');
    assert.ok((await capture.send('screenshot', file)).ok);
    const png = decodePng(file);
    const color = y => png.pixels.readUInt32BE((y * png.width + 60) * 4);
    assert.equal(color(25), 0x000000ff, 'visible secure field must be masked');
    assert.equal(color(75), 0xffffffff, 'transparent field must not leave a mask');
    // The 150x42 field scales about (79,175). Check the entire interior, including its far edges.
    for (let y = 166; y < 184; y++) for (let x = 43; x < 115; x++)
      assert.equal(png.pixels.readUInt32BE((y * png.width + x) * 4), 0x000000ff, platform + ': incomplete scaled mask at ' + x + ',' + y);
    assert.equal(color(125), 0xff0000ff, 'mask must stay behind overlapping content');
  } finally {
    capture.close();
  }
  console.log(`PASS ${platform} input visual echo`);
}

try {
  await run('ios');
  await run('android');
} finally {
  rmSync(root, {recursive: true, force: true});
}
