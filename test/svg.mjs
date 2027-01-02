// Verifies react-native-svg color parsing (hex, rgb/rgba, named, currentColor inheritance, prototype/invalid guards,
// non-finite opacity) on a real mounted Fabric + Skia screenshot across both iOS and Android.
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {inflateSync} from 'node:zlib';

const root = resolve(import.meta.dirname, '..');
const rn = resolve(process.env.PETASOS_RN ?? join(root, '.rn'));
const tester = join(rn, 'private/react-native-fantom/build/tester-opt/fantom_tester');
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'svg-color-')));

function pngPixel(file, x, y) {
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
  const recon = Buffer.alloc(height * width * 4);
  for (let row = 0; row < height; row++) {
    const filter = raw[row * stride];
    for (let col = 0; col < width * 4; col++) {
      const a = col >= 4 ? recon[row * width * 4 + col - 4] : 0;
      const b = row > 0 ? recon[(row - 1) * width * 4 + col] : 0;
      const c = row > 0 && col >= 4 ? recon[(row - 1) * width * 4 + col - 4] : 0;
      const cur = raw[row * stride + 1 + col];
      let v = cur;
      if (filter === 1) v = (cur + a) & 0xff;
      else if (filter === 2) v = (cur + b) & 0xff;
      else if (filter === 3) v = (cur + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = (cur + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
      recon[row * width * 4 + col] = v;
    }
  }
  const off = (y * width + x) * 4;
  return [recon[off], recon[off + 1], recon[off + 2], recon[off + 3]];
}

try {
  const probeJs = join(dir, 'probe.js');
  writeFileSync(probeJs, `
    const m = nativeFabricUIManager;
    const ios = __petasosConfig.platform === 'ios';
    const VIEW = ios ? 'RCTView' : 'View';
    const SVG = ios ? 'RNSVGSvgView' : 'RNSVGSvgViewAndroid';
    globalThis.RN$stopSurface = () => {};
    globalThis.RN$AppRegistry = {
      getAppKeys: () => ['main'],
      runApplication(_, {rootTag}) {
        let nextTag = 0;
        const makeNode = (type, props, children = []) => {
          const tag = (nextTag += 2);
          const f = {type, tag: 5, stateNode: {canonical: {currentProps: props, nativeTag: tag}}};
          const style = props.style ?? {};
          f.stateNode.node = m.createNode(tag, VIEW, rootTag, {collapsable: false, ...style}, f);
          if (children.length) {
            const set = m.createChildSet(rootTag);
            for (let i = 0; i < children.length; i++) {
              children[i].return = f;
              if (i + 1 < children.length) children[i].sibling = children[i + 1];
              m.appendChildToSet(set, children[i].stateNode.node);
            }
            f.child = children[0];
            f.stateNode.node = m.cloneNodeWithNewChildren(f.stateNode.node, set);
          }
          return f;
        };
        const svg = makeNode(SVG, {
          color: '#405168',
          vbWidth: 200,
          vbHeight: 100,
          style: {position: 'absolute', left: 0, top: 0, width: 200, height: 100},
        }, [
          // 0..50: inherits #405168 via currentColor + invalid fillOpacity falls back to 1
          makeNode('RNSVGPath', {d: 'M0 0H50V100H0Z', fill: {type: 2}, fillOpacity: 'bad', propList: ['fill', 'fillOpacity']}),
          // 50..100: nested group overrides color with rgb(50%, 50%, 50%) -> #808080
          makeNode('RNSVGGroup', {color: 'rgb(50%, 50%, 50%)'}, [
            makeNode('RNSVGPath', {d: 'M50 0H100V100H50Z', fill: {type: 2}, propList: ['fill']}),
          ]),
          // 100..150: negative rgb clamped -> rgb(0, 65, 128) = #004180
          makeNode('RNSVGPath', {d: 'M100 0H150V100H100Z', fill: 'rgb(-1, 65, 128)', propList: ['fill']}),
          // 150..200: prototype keys + malformed rgb + negative alpha must not crash native screenshot
          makeNode('RNSVGPath', {d: 'M150 0H200V100H150Z', fill: {type: 2}, color: 'constructor', propList: ['fill']}),
          makeNode('RNSVGPath', {d: 'M150 0H200V100H150Z', fill: '__proto__', propList: ['fill']}),
          makeNode('RNSVGPath', {d: 'M150 0H200V100H150Z', fill: 'rgb(., 15, 25)', propList: ['fill']}),
          makeNode('RNSVGPath', {d: 'M150 0H200V100H150Z', fill: 'rgba(15, 25, 255, -1)', propList: ['fill']}),
        ]);
        nativeModuleProxy.RNSkiaModule.install();
        const recorder = SkiaApi.Recorder();
        recorder.savePaint({opacity: 0.5});
        recorder.savePaint({color: '#ff0000'});
        recorder.pushBlurMaskFilter({blur: 2, style: 'normal'});
        recorder.drawCircle({cx: {value: 25}, cy: 15, r: 10});
        recorder.restorePaint();
        recorder.restorePaint();
        recorder.savePaint({style: 'stroke', color: 'blue', strokeWidth: 4});
        recorder.drawCircle({cx: 75, cy: 15, r: 10});
        recorder.restorePaint();
        SkiaViewApi.setJsiProperty(42, 'recorder', recorder);
        recorder.dispose();
        const canvas = makeNode('SkiaPictureView', {
          nativeID: '42', style: {position: 'absolute', left: 0, top: 0, width: 200, height: 100},
        });
        const root = makeNode(VIEW, {
          style: {position: 'absolute', left: 0, top: 0, width: 200, height: 100, backgroundColor: 0xffffffff},
        }, [svg, canvas]);
        const rootSet = m.createChildSet(rootTag);
        m.appendChildToSet(rootSet, root.stateNode.node);
        m.completeRoot(rootTag, rootSet);
        __REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot(1, {containerInfo: rootTag, current: {child: root}});
        globalThis.__svgOps = globalThis.__petasos.draws[SVG](svg);
      },
    };
  `);

  for (const platform of ['ios', 'android']) {
    const hbc = join(dir, `${platform}.hbc`);
    execFileSync(process.execPath, [
      join(root, 'src/pack.mts'), platform, probeJs, hbc, '--modules=skia', '--allow-mismatch',
    ], {cwd: root, env: {...process.env, PETASOS_RN: rn, PETASOS_MODULES: ''}});
    const shot = join(dir, `${platform}.png`);
    const cmds = [
      '$$petasos("launch", {"width": 200, "height": 100, "scale": 1})',
      '$$petasos("observe", {})',
      `$$petasos("screenshot", ${JSON.stringify(shot)})`,
      'print("CIRCLES:" + !!globalThis.__petasosSkiaCircles)',
      'print("OPS:" + JSON.stringify(globalThis.__svgOps))',
    ];
    const run = spawnSync(tester, ['--bundlePath', hbc, '--interactive', '--minLogLevel', 'error'], {
      cwd: root,
      input: cmds.map(c => c.length + '\n' + c).join(''),
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.equal(run.status, 0, `${platform} fantom_tester failed:\n${run.stdout}\n${run.stderr}`);
    const replies = run.stdout.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l)).filter(m => m.type === 'lc');
    assert.equal(replies.length, 3, `${platform}: expected 3 lc replies, got ${replies.length}`);
    for (const [i, r] of replies.entries()) {
      assert.equal(r.ok, true, `${platform}: command #${i} failed: ${r.error ?? JSON.stringify(r)}`);
    }
    assert.ok(existsSync(shot), `${platform}: screenshot PNG was not written`);

    const center = pngPixel(shot, 25, 15);
    assert.ok(Math.abs(center[0] - 160) <= 2 && Math.abs(center[1] - 40) <= 2, center);
    assert.deepEqual(pngPixel(shot, 75, 15), [128, 128, 128, 255]);
    assert.deepEqual(pngPixel(shot, 85, 15), [0, 0, 255, 255]);
    const nativeCircles = run.stdout.includes('CIRCLES:true');
    if (nativeCircles) {
      const edge = pngPixel(shot, 36, 15);
      assert.ok(edge[0] > 64 && edge[0] < center[0], 'expected a blurred outer edge');
    }

    // Verify parsed draw ops
    const opsLine = run.stdout.split('\n').find(l => l.startsWith('OPS:'));
    assert.ok(opsLine, `${platform}: missing OPS line`);
    const ops = JSON.parse(opsLine.slice('OPS:'.length));
    assert.equal(ops.length, 4, `${platform}: expected 4 valid ops (3 solid + 1 transparent rgba(-1))`);
    assert.equal(ops[0].fill, 0xff405168);
    assert.equal(ops[0].fillOpacity, 1);
    assert.equal(ops[1].fill, 0xff808080);
    assert.equal(ops[2].fill, 0xff004180);
    assert.equal(ops[3].fill, 0x000f19ff);

    // Verify real rendered pixels from Fantom/Skia screenshot
    assert.deepEqual(pngPixel(shot, 25, 50), [64, 81, 104, 255], `${platform}: #405168 currentColor pixel mismatch`);
    assert.deepEqual(pngPixel(shot, 75, 50), [128, 128, 128, 255], `${platform}: rgb(50%,50%,50%) pixel mismatch`);
    assert.deepEqual(pngPixel(shot, 125, 50), [0, 65, 128, 255], `${platform}: rgb(-1,65,128) pixel mismatch`);
    assert.deepEqual(pngPixel(shot, 175, 50), [255, 255, 255, 255], `${platform}: transparent/invalid region should remain white`);
    console.log(`ok  SVG and Skia screenshot (${platform}, ${nativeCircles ? 'native circles + blur' : 'path fallback'})`);
  }
} finally {
  rmSync(dir, {recursive: true, force: true});
}
