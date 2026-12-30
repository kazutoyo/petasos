// Verifies react-native-svg color parsing (hex, rgb/rgba, named, currentColor inheritance, invalid colors)
// and ensures draw ops always emit numeric ARGB colors so Fantom screenshots never fail.
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const root = resolve(import.meta.dirname, '..');
const rn = resolve(process.env.PETASOS_RN ?? join(root, '.rn'));
const tester = join(rn, 'private/react-native-fantom/build/tester-opt/fantom_tester');
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'svg-color-')));

try {
  const probeJs = join(dir, 'probe.js');
  writeFileSync(probeJs, `
    globalThis.RN$AppRegistry = {getAppKeys: () => ['main'], runApplication: () => {}};
    globalThis.__runSvgProbe = () => {
      const p = globalThis.__petasos;
      const ios = globalThis.__petasosConfig.platform === 'ios';
      const svgType = ios ? 'RNSVGSvgView' : 'RNSVGSvgViewAndroid';
      const draw = p.draws[svgType];
      const makeNode = (type, props, children = []) => {
        const node = {
          tag: 5,
          type,
          stateNode: {canonical: {nativeTag: Math.floor(Math.random() * 1e6), currentProps: props}},
          child: null,
          sibling: null,
        };
        for (let i = 0; i < children.length; i++) {
          if (i === 0) node.child = children[0];
          else children[i - 1].sibling = children[i];
        }
        return node;
      };
      const origRect = p.view.rect;
      p.view.rect = () => ({x: 0, y: 0, width: 24, height: 24});
      try {
        const svg = makeNode(svgType, {color: '#405168', vbWidth: 24, vbHeight: 24}, [
          // Inherits #405168 via currentColor (type: 2)
          makeNode('RNSVGPath', {d: 'M0 0L10 10', fill: {type: 2}, propList: ['fill']}),
          // Nested group overrides color with rgba(...)
          makeNode('RNSVGGroup', {color: 'rgba(255, 0, 128, 0.5)'}, [
            makeNode('RNSVGPath', {d: 'M1 1L9 9', fill: {type: 2}, stroke: '#0f0', strokeOpacity: '0.5', propList: ['fill', 'stroke', 'strokeOpacity']}),
          ]),
          // Brush type 0 with string payload + named color
          makeNode('RNSVGPath', {d: 'M2 2L8 8', fill: {type: 0, payload: 'red'}, propList: ['fill']}),
          // Invalid color string should be omitted rather than emitted as string
          makeNode('RNSVGPath', {d: 'M3 3L7 7', fill: {type: 2}, color: 'not-a-color', propList: ['fill']}),
        ]);
        const ops = draw(svg);
        return ops;
      } finally {
        p.view.rect = origRect;
      }
    };
  `);

  for (const platform of ['ios', 'android']) {
    const hbc = join(dir, `${platform}.hbc`);
    execFileSync(process.execPath, [
      join(root, 'src/pack.mjs'), platform, probeJs, hbc, '--modules=svg', '--allow-mismatch',
    ], {cwd: root, env: {...process.env, PETASOS_RN: rn, PETASOS_MODULES: ''}});
    const shot = join(dir, `${platform}.png`);
    const cmds = [
      '$$petasos("launch", {})',
      'print("OPS:" + JSON.stringify(globalThis.__runSvgProbe()))',
      `$$petasos("screenshot", ${JSON.stringify(shot)})`,
    ];
    const run = spawnSync(tester, ['--bundlePath', hbc, '--interactive', '--minLogLevel', 'error'], {
      cwd: root,
      input: cmds.map(c => c.length + '\n' + c).join(''),
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.equal(run.status, 0, `${platform} fantom_tester failed:\n${run.stdout}\n${run.stderr}`);
    const opsLine = run.stdout.split('\n').find(l => l.startsWith('OPS:'));
    assert.ok(opsLine, `${platform}: missing OPS line`);
    const ops = JSON.parse(opsLine.slice('OPS:'.length));
    assert.equal(ops.length, 3, `${platform}: invalid-color path should be omitted, leaving 3 valid ops`);
    assert.equal(ops[0].fill, 0xff405168);
    assert.equal(ops[1].fill, 0x80ff0080);
    assert.equal(ops[1].stroke, 0xff00ff00);
    assert.equal(ops[1].strokeOpacity, 0.5);
    assert.equal(ops[2].fill, 0xffff0000);
    for (const op of ops) {
      if (op.fill !== undefined) assert.equal(typeof op.fill, 'number');
      if (op.stroke !== undefined) assert.equal(typeof op.stroke, 'number');
    }
    console.log(`ok  svg currentColor & CSS color parsing (${platform})`);
  }
} finally {
  rmSync(dir, {recursive: true, force: true});
}
