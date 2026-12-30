// Verifies automatic discovery of app-bundled custom fonts (expo-font, react-native-nano-icons, petasos/fonts),
// Fantom registration, petasos.loadFont absolute paths, and build cache invalidation.
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {discoverAppFonts} from '../src/app-fonts.mjs';

const root = resolve(import.meta.dirname, '..');
const rn = resolve(process.env.PETASOS_RN ?? join(root, '.rn'));
const tester = join(rn, 'private/react-native-fantom/build/tester-opt/fantom_tester');
const cli = join(root, 'src/cli.mjs');
const sampleFont = join(rn, 'node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const dir = mkdtempSync(join(tmpdir(), 'app-fonts-'));

function placeFont(dest) {
  mkdirSync(join(dest, '..'), {recursive: true});
  copyFileSync(sampleFont, dest);
  return dest;
}

function writeJson(path, value) {
  mkdirSync(join(path, '..'), {recursive: true});
  writeFileSync(path, JSON.stringify(value, null, 2));
}

function runFantom(hbc, {launch = false} = {}) {
  const cmds = [
    ...(launch ? ['$$petasos("launch", {})'] : []),
    '$$petasos("advance", {"ms": 16})',
    'print("FONTS:" + JSON.stringify(globalThis.__petasosConfig.fonts))',
    'print("PROBE:" + JSON.stringify(globalThis.__probeResult ?? null))',
  ];
  const input = cmds.map(c => c.length + '\n' + c).join('');
  const run = spawnSync(tester, ['--bundlePath', hbc, '--interactive', '--minLogLevel', 'error'], {
    cwd: root,
    input,
    encoding: 'utf8',
    timeout: 30000,
  });
  assert.equal(run.status, 0, `fantom_tester failed (${run.status}):\n${run.stdout}\n${run.stderr}`);
  if (launch) {
    const replies = run.stdout.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l)).filter(m => m.type === 'lc');
    assert.ok(replies[0]?.ok, `launch failed:\n${run.stdout}\n${run.stderr}`);
  }
  const fontsLine = run.stdout.split('\n').find(l => l.startsWith('FONTS:'));
  const probeLine = run.stdout.split('\n').find(l => l.startsWith('PROBE:'));
  assert.ok(fontsLine, `missing FONTS output:\n${run.stdout}`);
  return {
    fonts: JSON.parse(fontsLine.slice('FONTS:'.length)),
    probe: probeLine ? JSON.parse(probeLine.slice('PROBE:'.length)) : null,
  };
}

try {
  // 1. Unit tests for discoverAppFonts
  const app1 = join(dir, 'app1');
  const sharedFont = placeFont(join(app1, 'assets/fonts/Inter-Regular.ttf'));
  const iosFont = placeFont(join(app1, 'assets/fonts/SFPro-Bold.otf'));
  const androidFont = placeFont(join(app1, 'assets/fonts/RobotoFlex.ttf'));
  const namedFont = placeFont(join(app1, 'assets/fonts/CustomBrand-Regular.ttf'));
  const dropinFont = placeFont(join(app1, 'petasos/fonts/nested/DropIn.ttf'));
  const dotDropinFont = placeFont(join(app1, '.petasos/fonts/DotDrop.otf'));
  const nanoPluginFont = placeFont(join(app1, 'custom-icons/nav.ttf'));
  const nanoAssetsFont = placeFont(join(app1, 'assets/nano/icons-ui.ttf'));

  // Unsupported / ignored files
  writeFileSync(join(app1, 'assets/fonts/ignored.woff2'), 'not-a-ttf');
  writeFileSync(join(app1, 'petasos/fonts/readme.txt'), 'ignore me');

  writeJson(join(app1, 'custom-icons/nav.glyphmap.json'), {m: {f: 'nav-icons-1234'}, g: {home: 57344}});
  writeJson(join(app1, 'assets/nano/icons-ui.glyphmap.json'), {m: {f: 'icons-ui-a98c7f19'}, g: {at: 57345}});
  writeFileSync(join(app1, 'assets/nano/broken.glyphmap.json'), '{not-json');
  writeJson(join(app1, 'assets/nano/bad-family.glyphmap.json'), {m: {f: 'bad\nfamily'}, g: {}});
  placeFont(join(app1, 'assets/nano/bad-family.ttf'));

  writeJson(join(app1, 'app.json'), {
    expo: {
      plugins: [
        ['expo-font', {
          fonts: [
            './assets/fonts/Inter-Regular.ttf',
            './assets/fonts/missing.ttf',
            './assets/fonts/ignored.woff2',
          ],
          ios: {
            fonts: ['./assets/fonts/SFPro-Bold.otf'],
          },
          android: {
            fonts: [
              './assets/fonts/RobotoFlex.ttf',
              {
                fontFamily: 'BrandFont',
                fontDefinitions: [
                  {path: './assets/fonts/CustomBrand-Regular.ttf', weight: 400},
                ],
              },
            ],
          },
        }],
        ['react-native-nano-icons', {
          iconSets: [{outputDir: './custom-icons'}],
        }],
      ],
    },
  });

  const iosDiscovered = discoverAppFonts(app1, 'ios');
  assert.ok(iosDiscovered.entries.includes(sharedFont));
  assert.ok(iosDiscovered.entries.includes(`Inter-Regular\n${sharedFont}`));
  assert.ok(iosDiscovered.entries.includes(iosFont));
  assert.ok(iosDiscovered.entries.includes(`SFPro-Bold\n${iosFont}`));
  assert.ok(!iosDiscovered.entries.includes(androidFont), 'iOS should not include Android-only fonts');
  assert.ok(!iosDiscovered.entries.some(e => e.startsWith('BrandFont\n')));
  assert.ok(iosDiscovered.entries.includes(`nav-icons-1234\n${nanoPluginFont}`));
  assert.ok(iosDiscovered.entries.includes(`icons-ui-a98c7f19\n${nanoAssetsFont}`));
  assert.ok(iosDiscovered.entries.includes(dropinFont));
  assert.ok(iosDiscovered.entries.includes(`DropIn\n${dropinFont}`));
  assert.ok(iosDiscovered.entries.includes(dotDropinFont));
  assert.ok(!iosDiscovered.entries.some(e => e.includes('ignored.woff2')));
  assert.ok(!iosDiscovered.entries.some(e => e.includes('readme.txt')));
  assert.ok(!iosDiscovered.entries.some(e => e.startsWith('bad\nfamily')));

  const androidDiscovered = discoverAppFonts(app1, 'android');
  assert.ok(androidDiscovered.entries.includes(sharedFont));
  assert.ok(androidDiscovered.entries.includes(androidFont));
  assert.ok(androidDiscovered.entries.includes(`BrandFont\n${namedFont}`));
  assert.ok(!androidDiscovered.entries.includes(iosFont), 'Android should not include iOS-only fonts');
  assert.ok(androidDiscovered.entries.includes(`icons-ui-a98c7f19\n${nanoAssetsFont}`));
  console.log('ok  discoverAppFonts unit cases');

  // 2. Malformed app.json still discovers petasos/fonts and assets glyphmaps
  const appMalformed = join(dir, 'app-malformed');
  const fallbackIcon = placeFont(join(appMalformed, 'assets/icons/ui.ttf'));
  writeJson(join(appMalformed, 'assets/icons/ui.glyphmap.json'), {m: {f: 'ui-family'}, g: {}});
  writeFileSync(join(appMalformed, 'app.json'), '{broken json');
  const malformedDiscovered = discoverAppFonts(appMalformed, 'ios');
  assert.deepEqual(malformedDiscovered.entries, [`ui-family\n${fallbackIcon}`]);
  console.log('ok  malformed app.json graceful fallback');

  // 3. Real Hermes/Fantom registration (via launch) + __petasos.loadFont(family, absPath)
  const manualFont = placeFont(join(dir, 'manual-load-font.ttf'));
  const probeJs = join(dir, 'probe.js');
  writeFileSync(probeJs, `
    globalThis.RN$AppRegistry = {
      getAppKeys: () => ['main'],
      runApplication: () => {},
    };
    globalThis.__probeResult = {loaded: false};
    globalThis.__petasos.loadFont('ManualCustomFont', ${JSON.stringify(manualFont)});
    globalThis.__probeResult = {loaded: true};
  `);
  for (const platform of ['ios', 'android']) {
    const hbc = join(dir, `pack-${platform}.hbc`);
    execFileSync(process.execPath, [
      join(root, 'src/pack.mjs'), platform, probeJs, hbc,
      '--app=' + app1, '--modules=core', '--allow-mismatch',
    ], {cwd: root, env: {...process.env, PETASOS_RN: rn, PETASOS_MODULES: ''}});
    const {fonts, probe} = runFantom(hbc, {launch: true});
    assert.deepEqual(probe, {loaded: true});
    const nanoIdx = fonts.indexOf(`icons-ui-a98c7f19\n${nanoAssetsFont}`);
    assert.ok(nanoIdx > 0, `${platform}: nano icon font should be appended after system fonts`);
    const sharedIdx = fonts.indexOf(sharedFont);
    assert.ok(sharedIdx > 0, `${platform}: expo-font should be appended after system fonts`);
    if (platform === 'android') {
      assert.ok(fonts.includes(`BrandFont\n${namedFont}`), 'Android BrandFont missing');
    } else {
      assert.ok(fonts.includes(iosFont), 'iOS SFPro-Bold missing');
    }
  }
  console.log('ok  Fantom registration + petasos.loadFont(family, absPath) (ios & android)');

  // 4. petasos build cache invalidation when discovered fonts change
  const buildApp = join(dir, 'build-app');
  mkdirSync(join(buildApp, 'petasos'), {recursive: true});
  writeJson(join(buildApp, 'package.json'), {name: 'font-cache-app', dependencies: {'react-native': '0.84.0'}});
  writeFileSync(join(buildApp, 'petasos/mocks.js'), '');
  writeFileSync(join(buildApp, 'petasos/bundle.sh'), '#!/bin/bash\nset -euo pipefail\ncat > "$2" <<\'EOF\'\nglobalThis.__probeResult = {ok: true};\nEOF\n');

  const env = {...process.env, PETASOS_RN: rn, PETASOS_MODULES: ''};
  const hbcPath = join(buildApp, 'petasos/build/android.hbc');

  execFileSync(process.execPath, [cli, 'build', '--platform', 'android', '--allow-mismatch'], {cwd: buildApp, env});
  const before = runFantom(hbcPath);
  assert.ok(!before.fonts.some(f => f.includes('AddedLater.ttf')));

  // Drop in a new font under petasos/fonts/ -> must invalidate cache and repack
  const addedFont = placeFont(join(buildApp, 'petasos/fonts/AddedLater.ttf'));
  execFileSync(process.execPath, [cli, 'build', '--platform', 'android', '--allow-mismatch'], {cwd: buildApp, env});
  const afterAdd = runFantom(hbcPath);
  assert.ok(afterAdd.fonts.includes(addedFont), 'new font in petasos/fonts/ should trigger repack');
  assert.ok(afterAdd.fonts.includes(`AddedLater\n${addedFont}`));

  // Update glyphmap family name -> must invalidate cache and repack
  const glyphFont = placeFont(join(buildApp, 'assets/glyphs/ui.ttf'));
  const glyphMap = join(buildApp, 'assets/glyphs/ui.glyphmap.json');
  writeJson(glyphMap, {m: {f: 'ui-v1'}, g: {}});
  execFileSync(process.execPath, [cli, 'build', '--platform', 'android', '--allow-mismatch'], {cwd: buildApp, env});
  const afterV1 = runFantom(hbcPath);
  assert.ok(afterV1.fonts.includes(`ui-v1\n${glyphFont}`));

  writeJson(glyphMap, {m: {f: 'ui-v2'}, g: {}});
  execFileSync(process.execPath, [cli, 'build', '--platform', 'android', '--allow-mismatch'], {cwd: buildApp, env});
  const afterV2 = runFantom(hbcPath);
  assert.ok(afterV2.fonts.includes(`ui-v2\n${glyphFont}`), 'glyphmap family change should trigger repack');
  assert.ok(!afterV2.fonts.includes(`ui-v1\n${glyphFont}`));
  console.log('ok  petasos build cache invalidation on font & glyphmap changes');
} finally {
  rmSync(dir, {recursive: true, force: true});
}
