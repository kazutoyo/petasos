// Unit tests for bottom-sheet presentation, GlassView/SymbolModule/ExpoLinearGradient drawing,
// CSS linear-gradient backgrounds, and SVG gradient fallbacks.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import vm from 'node:vm';

const root = resolve(import.meta.dirname, '..');
const load = rel => readFileSync(join(root, rel), 'utf8');

function makeSandbox({platform = 'ios', osVersion = '18.6', width = 402, height = 874, colorScheme = 'light'} = {}) {
  const scheduled = [];
  const emitted = [];
  const nativePropsCalls = [];
  const presentations = [];
  const box = (x, y, w, h, r = 0) => `BOX(${x},${y},${w},${h},${r})`;
  const p = {
    frame: 16,
    device: {width, height, osVersion, colorScheme, insets: {top: 62, bottom: 34, left: 0, right: 0}},
    plain: new Set(),
    views: Object.create(null),
    draws: Object.create(null),
    commands: Object.create(null),
    modules: Object.create(null),
    expoModules: Object.create(null),
    expoModule(name, impl) { p.expoModules[name] = impl; },
    registerPresentation(entry) { presentations.push(entry); return () => {}; },
    image: {sourceOf: () => null, bind: () => false},
    omit() {},
    unsupported(name) { throw new Error('unsupported: ' + name); },
    box,
    after(ms, fn) { scheduled.push({ms, fn}); },
    view: {
      tag: f => f.stateNode.nativeTag,
      props: f => f.memoizedProps ?? {},
      style: props => Object.assign({}, ...[props.style].flat(Infinity).filter(v => v && typeof v === 'object')),
      rect: (f, includeTransform = true) => (includeTransform && f.transformedRect ? f.transformedRect : f.rect),
      children: f => f.children ?? [],
      find: tag => byTag.get(tag),
      within: (a, b) => a === b || !!b.children?.includes(a),
      emit: (f, type, payload) => emitted.push({tag: f.stateNode.nativeTag, type, payload}),
    },
  };
  const byTag = new Map();
  const sandbox = {
    __petasos: p,
    __petasosConfig: {platform},
    __petasosSkiaCircles: true,
    nativeFabricUIManager: {
      setNativeProps(node, props) { nativePropsCalls.push({node, props}); },
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const run = rel => vm.runInContext(load(rel), sandbox, {filename: rel});
  return {p, byTag, scheduled, emitted, nativePropsCalls, presentations, sandbox, run};
}

// 1. bottom-sheet.js: bottom-anchored frame, scrim, rounded path, untransformed rect, open/close lifecycle.
{
  const {p, byTag, scheduled, emitted, nativePropsCalls, run} = makeSandbox({osVersion: '18.6'});
  run('src/modules/bottom-sheet.js');
  const TYPE = 'ViewManagerAdapter_BottomSheet';
  assert.equal(typeof p.viewConfigs.BottomSheet, 'function');
  assert.ok(p.viewConfigs.BottomSheet().directEventTypes.topPresentationSizeChange);

  const canonical = {};
  const node = {id: 'bs'};
  const f = {
    type: TYPE,
    stateNode: {canonical, node, nativeTag: 11},
    memoizedProps: {cornerRadius: 20, maxHeight: 350, colorScheme: 'light'},
    rect: {x: 0, y: 0, width: 402, height: 320},
    transformedRect: {x: 8, y: 10, width: 386, height: 300},
  };
  byTag.set(11, f);

  assert.equal(p.views[TYPE](f), false);
  assert.equal(p.draws[TYPE](f), null, 'not drawn before presentation');
  for (const job of scheduled.splice(0)) job.fn();

  assert.equal(nativePropsCalls.length, 1);
  // iOS < 26 adds bottom safe-area inset (34) to the custom detent height.
  assert.deepEqual({...nativePropsCalls[0].props}, {
    position: 'absolute', left: 0, top: 874 - 334, width: 402, height: 334, right: 'auto', bottom: 'auto',
  });
  assert.deepEqual(emitted.map(e => e.type), ['presentationSizeChange', 'snapPointChange', 'stateChange']);
  assert.equal(emitted[2].payload.state, 'open');

  const ops = p.draws[TYPE](f);
  assert.equal(ops.length, 2);
  assert.deepEqual({...ops[0]}, {scrim: 0x33000000, raise: 1});
  assert.equal(ops[1].fill, 0xffffffff);
  // Uses untransformed layout rect (402x320), not transformedRect (386x300).
  assert.equal(ops[1].path, 'BOX(0,0,402,340,20)');

  p.commands[TYPE](f, 'dismiss');
  assert.equal(emitted.at(-1).type, 'stateChange');
  assert.equal(emitted.at(-1).payload.state, 'closed');
  console.log('ok  bottom-sheet presentation and untransformed draw rect');
}

// 2. expo-drawing.js: GlassView borderRadius + untransformed size, SymbolModule & ExpoGlassEffect viewConfigs.
{
  const {p, run} = makeSandbox();
  run('src/modules/expo-drawing.js');
  assert.equal(typeof p.viewConfigs.ExpoGlassEffect, 'function');
  assert.equal(typeof p.viewConfigs.SymbolModule, 'function');

  const glass = {
    memoizedProps: {glassEffectStyle: 'regular', colorScheme: 'dark', style: {borderRadius: 24}},
    rect: {x: 20, y: 500, width: 362, height: 220},
    transformedRect: {x: 28, y: 510, width: 346, height: 210},
  };
  const ops = p.draws.ViewManagerAdapter_ExpoGlassEffect_GlassView(glass);
  assert.equal(ops.length, 3);
  assert.equal(ops[0].backdrop, 10);
  assert.equal(ops[0].path, 'BOX(0,0,362,220,24)');
  assert.equal(ops[1].fill, 0xd8101828);
  assert.equal(ops[2].stroke, 0x38ffffff);

  const grad = {
    memoizedProps: {colors: [0xff000000, 0x00000000], startPoint: [0.5, 0], endPoint: [0.5, 1]},
    rect: {x: 0, y: 0, width: 402, height: 100},
    transformedRect: {x: 0, y: 0, width: 386, height: 96},
  };
  const gradOps = p.draws.ViewManagerAdapter_ExpoLinearGradient(grad);
  assert.deepEqual([...gradOps[0].rect], [0, 0, 402, 100]);
  assert.deepEqual([...gradOps[0].line], [201, 0, 201, 100]);
  console.log('ok  expo-drawing GlassView borderRadius, untransformed size, and viewConfigs');
}

// 3. core/drawing.js: cssBackground linear-gradient uses untransformed layout size.
{
  const {p, run} = makeSandbox();
  run('src/core/drawing.js');
  const scrim = {
    memoizedProps: {style: {experimental_backgroundImage: 'linear-gradient(180deg, rgba(8, 12, 24, 0.8) 0%, rgba(8, 12, 24, 0) 100%)'}},
    rect: {x: 0, y: 0, width: 402, height: 120},
    transformedRect: {x: 0, y: 0, width: 380, height: 110},
  };
  const bg = p.cssBackground(scrim);
  assert.ok(bg);
  assert.deepEqual([...bg.rect], [0, 0, 402, 120]);
  assert.deepEqual([...bg.stops], [0, 1]);
  assert.equal(bg.gradient[0], 0xcc080c18);
  assert.equal(bg.gradient[1], 0x00080c18);
  console.log('ok  core/drawing cssBackground linear-gradient');
}

  // 4. svg.js: linear gradient midpoint fill and radial gradient circle rings.
{
  const {p, run} = makeSandbox();
  run('src/modules/svg.js');
  const svg = {
    type: 'RNSVGSvgView',
    memoizedProps: {vbWidth: 100, vbHeight: 100},
    rect: {x: 0, y: 0, width: 100, height: 100},
    children: [
      {
        type: 'RNSVGDefs',
        memoizedProps: {},
        children: [
          {type: 'RNSVGLinearGradient', memoizedProps: {name: 'lg', gradient: [0, 0xff0000ff, 1, 0xff00ff00]}, children: []},
          {type: 'RNSVGRadialGradient', memoizedProps: {name: 'rg', cx: '50%', cy: '50%', rx: '50%', ry: '50%', gradient: [0, 0x800088ff, 1, 0x00ffffff]}, children: []},
          {type: 'RNSVGRadialGradient', memoizedProps: {name: 'rgClear', cx: '50%', cy: '50%', rx: '50%', ry: '50%', gradient: [0, 0x00000000, 1, 0x00000000]}, children: []},
          {type: 'RNSVGRadialGradient', memoizedProps: {name: 'rgOffset', cx: '75%', cy: '50%', rx: '50%', ry: '50%', gradient: [0, 0xffff0000, 1, 0xff0000ff]}, children: []},
        ],
      },
      {type: 'RNSVGPath', memoizedProps: {d: 'M0 0H100V100H0Z', fill: {type: 1, brushRef: 'lg'}, propList: ['fill']}, children: []},
      {type: 'RNSVGCircle', memoizedProps: {cx: 50, cy: 50, r: 40, fill: {type: 1, brushRef: 'rg'}, fillOpacity: 0.5, stroke: 0xff000000, strokeWidth: 2, propList: ['fill', 'fillOpacity', 'stroke', 'strokeWidth']}, children: []},
      {type: 'RNSVGCircle', memoizedProps: {cx: 50, cy: 50, r: 40, fill: {type: 1, brushRef: 'rgClear'}, propList: ['fill']}, children: []},
      {type: 'RNSVGCircle', memoizedProps: {cx: 50, cy: 50, r: 20, fill: {type: 1, brushRef: 'rgOffset'}, propList: ['fill']}, children: []},
    ],
  };
  const ops = p.draws.RNSVGSvgView(svg);
  assert.equal(ops[0].fill, 0xff008080, 'linear gradient path fill uses midpoint color');
  // 26 non-transparent annuli (outer transparent stop skipped) + stroke op + 0 ops for all-clear + 1 midpoint op for offset gradient.
  assert.equal(ops.length, 1 + 26 + 1 + 1);
  assert.equal(ops[1].evenOdd, true, 'radial rings are non-overlapping annuli');
  assert.equal(ops[1].fillOpacity, 0.5, 'fillOpacity applied once per ring');
  assert.equal(ops[27].stroke, 0xff000000, 'stroke preserved after radial fill');
  assert.equal(ops[27].width, 2);
  assert.equal(ops[28].fill, 0xff800080, 'offset radial gradient falls back to midpoint inside circle');
  console.log('ok  svg gradient defs, radial annuli, transparency, bounds, and stroke');
}

// 5. bottom-sheet.js: sizing prop updates & presentation registry blocking.
{
  const {p, byTag, scheduled, emitted, nativePropsCalls, presentations, run} = makeSandbox({osVersion: '27.2'});
  run('src/modules/bottom-sheet.js');
  const TYPE = 'ViewManagerAdapter_BottomSheet';
  assert.equal(presentations.length, 1);
  const f = {
    type: TYPE,
    stateNode: {canonical: {}, node: {id: 'bs2'}, nativeTag: 22},
    memoizedProps: {fullHeight: false},
    rect: {x: 0, y: 0, width: 402, height: 320},
  };
  byTag.set(22, f);
  assert.equal(presentations[0].current(), null);
  p.views[TYPE](f);
  for (const job of scheduled.splice(0)) job.fn();
  assert.equal(presentations[0].current(), f);
  assert.equal(nativePropsCalls.at(-1).props.height, 320);

  f.memoizedProps = {fullHeight: true};
  p.views[TYPE](f);
  for (const job of scheduled.splice(0)) job.fn();
  assert.equal(nativePropsCalls.at(-1).props.height, 874 - 62);
  assert.equal(emitted.filter(e => e.type === 'presentationSizeChange').length, 2);

  assert.equal(presentations[0].outside({target: {}}), true);
  assert.equal(presentations[0].current(), null);
  console.log('ok  bottom-sheet sizing prop updates and presentation registry');
}

// 6. expo-drawing.js: GlassView auto/omitted colorScheme resolves from device.colorScheme.
{
  const {p, run} = makeSandbox({colorScheme: 'light'});
  run('src/modules/expo-drawing.js');
  const autoGlass = {memoizedProps: {glassEffectStyle: 'regular'}, rect: {x: 0, y: 0, width: 100, height: 50}};
  assert.equal(p.draws.ViewManagerAdapter_ExpoGlassEffect_GlassView(autoGlass)[1].fill, 0x7affffff);
  autoGlass.memoizedProps.colorScheme = 'auto';
  assert.equal(p.draws.ViewManagerAdapter_ExpoGlassEffect_GlassView(autoGlass)[1].fill, 0x7affffff);
  autoGlass.memoizedProps.colorScheme = 'dark';
  assert.equal(p.draws.ViewManagerAdapter_ExpoGlassEffect_GlassView(autoGlass)[1].fill, 0xd8101828);
  console.log('ok  GlassView resolves auto/omitted colorScheme from device');
}

// 7. core/drawing.js: alpha-hex RGBA->ARGB, RGB clamping, stop parsing, compound directions, stop interpolation, nested style arrays.
{
  const {p, run} = makeSandbox();
  run('src/core/drawing.js');
  const view = (style, w = 100, h = 100) => ({memoizedProps: {style}, rect: {x: 0, y: 0, width: w, height: h}});
  const bg1 = p.cssBackground(view([{opacity: 1}, [{experimental_backgroundImage: 'linear-gradient(#ff000080, #00f8)'}]]));
  assert.equal(bg1.gradient[0], 0x80ff0000);
  assert.equal(bg1.gradient[1], 0x880000ff);
  const bg2 = p.cssBackground(view({experimental_backgroundImage: 'linear-gradient(rgb(300, -10, 0), rgb(0%, 0%, 100%))'}));
  assert.equal(bg2.gradient[0], 0xffff0000);
  assert.equal(bg2.gradient[1], 0xff0000ff);
  assert.deepEqual([...bg2.stops], [0, 1]);
  const bg3 = p.cssBackground(view({experimental_backgroundImage: 'linear-gradient(to top right, red 20%, green, blue 60%)'}));
  assert.deepEqual([...bg3.stops], [0.2, 0.4, 0.6]);
  assert.ok(Math.abs(bg3.line[0] - 0) < 1e-6 && Math.abs(bg3.line[1] - 100) < 1e-6);
  assert.ok(Math.abs(bg3.line[2] - 100) < 1e-6 && Math.abs(bg3.line[3] - 0) < 1e-6);
  console.log('ok  core/drawing CSS colors, directions, stop resolution, and nested styles');
}

// 8. skia.js: shared-value selectors, shared blur style, and StaticContainer PictureRecorder path.
{
  const {p, sandbox, run} = makeSandbox();
  run('src/modules/svg.js');
  run('src/modules/skia.js');
  p.modules.RNSkiaModule.install();
  const sv = {value: {radius: 10}};
  const styleSv = {value: 'normal'};
  const rec = sandbox.SkiaApi.Recorder();
  rec.savePaint({color: '#ff0000'});
  rec.pushBlurMaskFilter({blur: 4, style: styleSv});
  rec.drawCircle({cx: 20, cy: 20, r: {__sv: sv, __key: 'radius'}});
  sandbox.SkiaViewApi.setJsiProperty(1, 'recorder', rec);
  const f1 = {memoizedProps: {nativeID: '1'}};
  assert.equal(p.draws.SkiaPictureView(f1)[0].r, 10);
  assert.equal(p.draws.SkiaPictureView(f1)[0].blur, 4);
  styleSv.value = 'solid';
  assert.equal(p.draws.SkiaPictureView(f1)[0].blur, 0);

  const pr = sandbox.SkiaApi.PictureRecorder();
  const canvas = pr.beginRecording();
  const paint = sandbox.SkiaApi.Paint();
  paint.setColor(sandbox.SkiaApi.Color('#00ff00'));
  paint.setMaskFilter(sandbox.SkiaApi.MaskFilter.MakeBlur(0, 3));
  canvas.drawCircle(15, 25, 12, paint);
  const pic = pr.finishRecordingAsPicture();
  sandbox.SkiaViewApi.setJsiProperty(2, 'picture', pic);
  const f2 = {memoizedProps: {nativeID: '2'}};
  assert.equal(p.draws.SkiaPictureView(f2)[0].r, 12);
  assert.equal(p.draws.SkiaPictureView(f2)[0].fill, 0xff00ff00);
  assert.equal(p.draws.SkiaPictureView(f2)[0].blur, 3);
  console.log('ok  skia selectors, shared blur style, and PictureRecorder');
}

// 9. worklets.js: preserve host getSettledUpdates when app is not Reanimated 4.8+.
{
  const {p, sandbox, run} = makeSandbox();
  p.versionGte = () => false;
  sandbox.__reanimatedModuleProxy = {getSettledUpdates: () => [{id: 1}]};
  run('src/bridges/worklets.js');
  assert.deepEqual([...sandbox.__reanimatedModuleProxy.getSettledUpdates()], [{id: 1}]);
  p.versionGte = (pkg, min) => pkg === 'react-native-reanimated' && min === '4.8.0';
  sandbox.__reanimatedModuleProxy = {getSettledUpdates: () => [{id: 1}]};
  assert.deepEqual([...sandbox.__reanimatedModuleProxy.getSettledUpdates()], []);
  console.log('ok  worklets shim preserves getSettledUpdates on matching 4.7.x host');
}
