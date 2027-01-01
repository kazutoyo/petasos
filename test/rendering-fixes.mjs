// Unit tests for bottom-sheet presentation, GlassView/SymbolModule/ExpoLinearGradient drawing,
// CSS linear-gradient backgrounds, and SVG gradient fallbacks.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import vm from 'node:vm';

const root = resolve(import.meta.dirname, '..');
const load = rel => readFileSync(join(root, rel), 'utf8');

function makeSandbox({platform = 'ios', osVersion = '18.6', width = 402, height = 874} = {}) {
  const scheduled = [];
  const emitted = [];
  const nativePropsCalls = [];
  const box = (x, y, w, h, r = 0) => `BOX(${x},${y},${w},${h},${r})`;
  const p = {
    frame: 16,
    device: {width, height, osVersion, insets: {top: 62, bottom: 34, left: 0, right: 0}},
    plain: new Set(),
    views: Object.create(null),
    draws: Object.create(null),
    commands: Object.create(null),
    modules: Object.create(null),
    expoModules: Object.create(null),
    expoModule(name, impl) { p.expoModules[name] = impl; },
    image: {sourceOf: () => null, bind: () => false},
    box,
    after(ms, fn) { scheduled.push({ms, fn}); },
    view: {
      tag: f => f.stateNode.nativeTag,
      props: f => f.memoizedProps ?? {},
      style: props => (Array.isArray(props.style) ? Object.assign({}, ...props.style) : props.style ?? {}),
      rect: (f, includeTransform = true) => (includeTransform && f.transformedRect ? f.transformedRect : f.rect),
      children: f => f.children ?? [],
      find: tag => byTag.get(tag),
      emit: (f, type, payload) => emitted.push({tag: f.stateNode.nativeTag, type, payload}),
    },
  };
  const byTag = new Map();
  const sandbox = {
    __petasos: p,
    __petasosConfig: {platform},
    nativeFabricUIManager: {
      setNativeProps(node, props) { nativePropsCalls.push({node, props}); },
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const run = rel => vm.runInContext(load(rel), sandbox, {filename: rel});
  return {p, byTag, scheduled, emitted, nativePropsCalls, run};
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
        ],
      },
      {type: 'RNSVGPath', memoizedProps: {d: 'M0 0H100V100H0Z', fill: {type: 1, brushRef: 'lg'}, propList: ['fill']}, children: []},
      {type: 'RNSVGCircle', memoizedProps: {cx: 50, cy: 50, r: 40, fill: {type: 1, brushRef: 'rg'}, propList: ['fill']}, children: []},
    ],
  };
  const ops = p.draws.RNSVGSvgView(svg);
  assert.equal(ops[0].fill, 0xff008080, 'linear gradient path fill uses midpoint color');
  assert.equal(ops.length, 1 + 27, 'radial gradient circle expands into 27 non-zero concentric rings');
  console.log('ok  svg gradient defs and radial circle fallback');
}
