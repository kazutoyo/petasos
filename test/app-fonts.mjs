// Verifies automatic discovery of app-bundled custom fonts (expo-font, react-native-nano-icons, petasos/fonts),
// Fantom registration ordering & fault tolerance, ExpoFontLoader.getLoadedFonts(), petasos.loadFont(), and cache invalidation.
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {discoverAppFonts} from '../src/app-fonts.mts';

const root = resolve(import.meta.dirname, '..');
const rn = resolve(process.env.PETASOS_RN ?? join(root, '.rn'));
const tester = join(rn, 'private/react-native-fantom/build/tester-opt/fantom_tester');
const cli = join(root, 'src/cli.mts');
const sampleFont = join(rn, 'node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'app-fonts-')));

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
    'print("CONFIG:" + JSON.stringify({fonts: globalThis.__petasosConfig.fonts, appFonts: globalThis.__petasosConfig.appFonts}))',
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
  const configLine = run.stdout.split('\n').find(l => l.startsWith('CONFIG:'));
  const probeLine = run.stdout.split('\n').find(l => l.startsWith('PROBE:'));
  assert.ok(configLine, `missing CONFIG output:\n${run.stdout}`);
  return {
    config: JSON.parse(configLine.slice('CONFIG:'.length)),
    probe: probeLine ? JSON.parse(probeLine.slice('PROBE:'.length)) : null,
  };
}

try {
  // 1. Unit tests for discoverAppFonts (all supported Expo & nano-icon formats)
  const app1 = join(dir, 'app1');
  const sharedFont = placeFont(join(app1, 'assets/fonts/Inter-Regular.ttf'));
  const dirFont = placeFont(join(app1, 'assets/font-dir/DirFont.otf'));
  const pkgFont = placeFont(join(app1, 'node_modules/@fake-fonts/pkg/PkgFont.ttf'));
  writeJson(join(app1, 'node_modules/@fake-fonts/pkg/package.json'), {name: '@fake-fonts/pkg', version: '1.0.0'});
  const iosFont = placeFont(join(app1, 'assets/fonts/SFPro-Bold.otf'));
  const androidFont = placeFont(join(app1, 'assets/fonts/RobotoFlex.ttf'));
  const namedFont = placeFont(join(app1, 'assets/fonts/CustomBrand-Regular.ttf'));
  const variableFont = placeFont(join(app1, 'assets/fonts/VarFont.ttf'));
  const dropinFont = placeFont(join(app1, 'petasos/fonts/nested/DropIn.ttf'));
  const dotDropinFont = placeFont(join(app1, '.petasos/fonts/DotDrop.otf'));
  const symlinkSource = placeFont(join(dir, 'external/LinkedFont.ttf'));
  const dropinSymlink = join(app1, 'petasos/fonts/LinkedFont.ttf');
  symlinkSync(symlinkSource, dropinSymlink);
  const nanoPluginFont = placeFont(join(app1, 'custom-icons/nav.ttf'));
  const nanoAssetsFont = placeFont(join(app1, 'assets/nano/icons-ui.ttf'));

  // Unsupported / ignored / corrupt files
  writeFileSync(join(app1, 'assets/fonts/ignored.woff2'), 'not-a-ttf');
  writeFileSync(join(app1, 'petasos/fonts/readme.txt'), 'ignore me');
  // Git LFS pointer file pretending to be a .ttf (should be discovered, then gracefully skipped at runtime)
  const lfsFont = join(app1, 'assets/nano/lfs-broken.ttf');
  writeFileSync(lfsFont, 'version https://git-lfs.github.com/spec/v1\noid sha256:0000\nsize 1234\n');
  writeJson(join(app1, 'assets/nano/lfs-broken.glyphmap.json'), {m: {f: 'lfs-broken-family'}, g: {}});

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
            './assets/font-dir',
            '@fake-fonts/pkg/PkgFont.ttf',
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
              {
                fontFamily: 'VariableBrand',
                path: './assets/fonts/VarFont.ttf',
                fontDefinitions: [{weight: 400}, {weight: 700}],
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
  assert.ok(iosDiscovered.entries.includes(dirFont), 'directory entry should discover nested fonts');
  assert.ok(iosDiscovered.entries.includes(pkgFont), 'package-relative font path should resolve via node_modules');
  assert.ok(iosDiscovered.entries.includes(iosFont));
  assert.ok(iosDiscovered.entries.includes(`SFPro-Bold\n${iosFont}`));
  assert.ok(!iosDiscovered.entries.includes(androidFont), 'iOS should not include Android-only fonts');
  assert.ok(!iosDiscovered.entries.some(e => e.startsWith('BrandFont\n')));
  assert.ok(iosDiscovered.entries.includes(`nav-icons-1234\n${nanoPluginFont}`));
  assert.ok(iosDiscovered.entries.includes(`icons-ui-a98c7f19\n${nanoAssetsFont}`));
  assert.ok(iosDiscovered.entries.includes(dropinFont));
  assert.ok(iosDiscovered.entries.includes(`DropIn\n${dropinFont}`));
  assert.ok(iosDiscovered.entries.includes(dotDropinFont));
  assert.ok(iosDiscovered.entries.includes(dropinSymlink), 'symlinked font in petasos/fonts/ should be discovered');
  assert.ok(!iosDiscovered.entries.some(e => e.includes('ignored.woff2')));
  assert.ok(!iosDiscovered.entries.some(e => e.includes('readme.txt')));
  assert.ok(!iosDiscovered.entries.some(e => e.startsWith('bad\nfamily')));

  const androidDiscovered = discoverAppFonts(app1, 'android');
  assert.ok(androidDiscovered.entries.includes(sharedFont));
  assert.ok(androidDiscovered.entries.includes(androidFont));
  assert.ok(androidDiscovered.entries.includes(`BrandFont\n${namedFont}`));
  assert.ok(androidDiscovered.entries.includes(`VariableBrand\n${variableFont}`), 'Android variable font object.path should be discovered');
  assert.ok(!androidDiscovered.entries.includes(iosFont), 'Android should not include iOS-only fonts');
  assert.ok(androidDiscovered.entries.includes(`icons-ui-a98c7f19\n${nanoAssetsFont}`));

  // Root-level plugins without expo wrapper + blank font path guard + depth-aware visited map
  const appRootPlugins = join(dir, 'app-root-plugins');
  const rootFont = placeFont(join(appRootPlugins, 'fonts/RootFont.ttf'));
  const androidOnlyFont = placeFont(join(appRootPlugins, 'android-only/OnlyAndroid.ttf'));
  const deepGlyphFont = placeFont(join(appRootPlugins, 'assets/a/b/c/d/e/deep.ttf'));
  writeJson(join(appRootPlugins, 'assets/a/b/c/d/e/deep.glyphmap.json'), {m: {f: 'deep-glyph-family'}, g: {}});
  writeJson(join(appRootPlugins, 'app.json'), {
    plugins: [
      ['expo-font', {
        fonts: ['', '   ', './fonts/RootFont.ttf'],
        android: {fonts: ['./android-only/OnlyAndroid.ttf']},
      }],
      ['react-native-nano-icons', {
        iconSets: [{outputDir: 'assets'}],
      }],
    ],
  });
  const rootDiscovered = discoverAppFonts(appRootPlugins, 'ios');
  assert.ok(rootDiscovered.entries.includes(rootFont), 'root-level plugins without expo wrapper should be supported');
  assert.ok(!rootDiscovered.entries.includes(androidOnlyFont), 'blank font path must not resolve to app root and leak android-only fonts');
  assert.ok(rootDiscovered.entries.includes(`deep-glyph-family\n${deepGlyphFont}`), 'depth-4 plugin scan of assets must not block depth-6 fallback scan');
  console.log('ok  discoverAppFonts unit cases (expo-font, dirs, node_modules, variable fonts, root plugins, blank paths, depth tracking, symlinks)');

  // 2. Malformed app.json still discovers petasos/fonts and assets glyphmaps
  const appMalformed = join(dir, 'app-malformed');
  const fallbackIcon = placeFont(join(appMalformed, 'assets/icons/ui.ttf'));
  writeJson(join(appMalformed, 'assets/icons/ui.glyphmap.json'), {m: {f: 'ui-family'}, g: {}});
  writeFileSync(join(appMalformed, 'app.json'), '{broken json');
  const malformedDiscovered = discoverAppFonts(appMalformed, 'ios');
  assert.deepEqual(malformedDiscovered.entries, [`ui-family\n${fallbackIcon}`]);
  console.log('ok  malformed app.json graceful fallback');

  // 3. Real Hermes/Fantom registration:
  //    - System fonts register FIRST (even if loadFont is called before launch)
  //    - Corrupt/LFS app font is skipped with warning without crashing launch
  //    - ExpoFontLoader.getLoadedFonts() reports registered app & manual fonts (and excludes corrupt ones)
  //    - ExpoFontLoader.loadAsync() propagates rejection for corrupt fonts both before and after launch
  //    - Malformed loadFont inputs return false without crashing
  const manualFont = placeFont(join(dir, 'manual-load-font.ttf'));
  const probeJs = join(dir, 'probe.js');
  writeFileSync(probeJs, `
    const calls = [];
    const origRegister = globalThis.__petasos.fantom.registerFont.bind(globalThis.__petasos.fantom);
    globalThis.__petasos.fantom.registerFont = font => {
      calls.push(font);
      return origRegister(font);
    };
    // Call loadFont BEFORE launch -> must queue until after system fonts are registered!
    const preLaunchQueued = globalThis.__petasos.loadFont('ManualCustomFont', ${JSON.stringify(manualFont)});
    const badNewline = globalThis.__petasos.loadFont('Bad\\nFamily', ${JSON.stringify(manualFont)});
    const badMissingPre = globalThis.__petasos.loadFont('MissingPre', '/nonexistent/font.ttf');
    // Call ExpoFontLoader.loadAsync BEFORE launch with both a corrupt font and a valid font
    const loader = globalThis.expo?.modules?.ExpoFontLoader;
    let preAsyncBadRejected = false;
    let preAsyncGoodResolved = false;
    const preBadPromise = loader.loadAsync('PreCorruptAsync', ${JSON.stringify(lfsFont)}).then(
      () => { preAsyncBadRejected = false; },
      () => { preAsyncBadRejected = true; },
    );
    const preGoodPromise = loader.loadAsync('PreGoodAsync', ${JSON.stringify(manualFont)}).then(
      () => { preAsyncGoodResolved = true; },
    );
    globalThis.RN$AppRegistry = {
      getAppKeys: () => ['main'],
      runApplication: () => {
        const badMissingPost = globalThis.__petasos.loadFont('MissingPost', '/nonexistent/font.ttf');
        let postAsyncBadRejected = false;
        let postAsyncGoodResolved = false;
        Promise.all([
          preBadPromise,
          preGoodPromise,
          loader.loadAsync('PostCorruptAsync', ${JSON.stringify(lfsFont)}).then(
            () => { postAsyncBadRejected = false; },
            () => { postAsyncBadRejected = true; },
          ),
          loader.loadAsync('PostGoodAsync', ${JSON.stringify(manualFont)}).then(
            () => { postAsyncGoodResolved = true; },
          ),
        ]).then(() => {
          globalThis.__probeResult = {
            preLaunchQueued,
            badNewline,
            badMissingPre,
            badMissingPost,
            preAsyncBadRejected,
            preAsyncGoodResolved,
            postAsyncBadRejected,
            postAsyncGoodResolved,
            calls,
            loaded: loader.getLoadedFonts(),
          };
        });
      },
    };
  `);
  for (const platform of ['ios', 'android']) {
    const hbc = join(dir, `pack-${platform}.hbc`);
    execFileSync(process.execPath, [
      join(root, 'src/pack.mts'), platform, probeJs, hbc,
      '--app=' + app1, '--modules=expo', '--allow-mismatch',
    ], {cwd: root, env: {...process.env, PETASOS_RN: rn, PETASOS_MODULES: ''}});
    const {config, probe} = runFantom(hbc, {launch: true});
    assert.ok(probe, `${platform}: probe result missing`);
    assert.equal(probe.preLaunchQueued, true);
    assert.equal(probe.badNewline, false, 'newline in family should be rejected');
    assert.equal(probe.badMissingPost, false, 'missing absolute path after launch should return false without crashing');
    assert.equal(probe.preAsyncBadRejected, true, `${platform}: pre-launch ExpoFontLoader.loadAsync must reject corrupt font`);
    assert.equal(probe.preAsyncGoodResolved, true, `${platform}: pre-launch ExpoFontLoader.loadAsync must resolve valid font`);
    assert.equal(probe.postAsyncBadRejected, true, `${platform}: post-launch ExpoFontLoader.loadAsync must reject corrupt font`);
    assert.equal(probe.postAsyncGoodResolved, true, `${platform}: post-launch ExpoFontLoader.loadAsync must resolve valid font`);

    // System fonts MUST be registered before ANY app font or pre-launch loadFont!
    const sysCount = config.fonts.length;
    assert.ok(sysCount > 0, `${platform}: expected system fonts`);
    assert.deepEqual(probe.calls.slice(0, sysCount), config.fonts, `${platform}: all system fonts must register first`);
    const manualIdx = probe.calls.indexOf(`ManualCustomFont\n${manualFont}`);
    assert.ok(manualIdx >= sysCount, `${platform}: queued pre-launch loadFont must register after all system fonts`);
    const nanoIdx = probe.calls.indexOf(`icons-ui-a98c7f19\n${nanoAssetsFont}`);
    assert.ok(nanoIdx >= sysCount, `${platform}: nano icon font must register after all system fonts`);

    // ExpoFontLoader.getLoadedFonts() must report valid app/manual/async fonts and exclude corrupt fonts
    assert.ok(probe.loaded.includes('icons-ui-a98c7f19'), `${platform}: getLoadedFonts should include icons-ui-a98c7f19`);
    assert.ok(probe.loaded.includes('ManualCustomFont'), `${platform}: getLoadedFonts should include ManualCustomFont`);
    assert.ok(probe.loaded.includes('PreGoodAsync'), `${platform}: getLoadedFonts should include PreGoodAsync`);
    assert.ok(probe.loaded.includes('PostGoodAsync'), `${platform}: getLoadedFonts should include PostGoodAsync`);
    assert.ok(!probe.loaded.includes('lfs-broken-family'), `${platform}: corrupt LFS font must NOT appear in getLoadedFonts`);
    assert.ok(!probe.loaded.includes('MissingPre'), `${platform}: missing pre-launch font must NOT appear in getLoadedFonts`);
    assert.ok(!probe.loaded.includes('PreCorruptAsync'), `${platform}: pre-launch corrupt loadAsync font must NOT appear in getLoadedFonts`);
    assert.ok(!probe.loaded.includes('PostCorruptAsync'), `${platform}: post-launch corrupt loadAsync font must NOT appear in getLoadedFonts`);
    if (platform === 'android') {
      assert.ok(probe.loaded.includes('BrandFont'), 'Android getLoadedFonts should include BrandFont');
      assert.ok(probe.loaded.includes('VariableBrand'), 'Android getLoadedFonts should include VariableBrand');
    } else {
      assert.ok(probe.loaded.includes('SFPro-Bold'), 'iOS getLoadedFonts should include SFPro-Bold');
    }
  }
  console.log('ok  Fantom registration ordering, LFS fault-tolerance, ExpoFontLoader.getLoadedFonts, loadFont guards (ios & android)');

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
  assert.ok(!before.config.appFonts.some(f => f.includes('AddedLater.ttf')));

  // Drop in a new font under petasos/fonts/ -> must invalidate cache and repack
  const addedFont = placeFont(join(buildApp, 'petasos/fonts/AddedLater.ttf'));
  execFileSync(process.execPath, [cli, 'build', '--platform', 'android', '--allow-mismatch'], {cwd: buildApp, env});
  const afterAdd = runFantom(hbcPath);
  assert.ok(afterAdd.config.appFonts.includes(addedFont), 'new font in petasos/fonts/ should trigger repack');
  assert.ok(afterAdd.config.appFonts.includes(`AddedLater\n${addedFont}`));

  // Update glyphmap family name -> must invalidate cache and repack
  const glyphFont = placeFont(join(buildApp, 'assets/glyphs/ui.ttf'));
  const glyphMap = join(buildApp, 'assets/glyphs/ui.glyphmap.json');
  writeJson(glyphMap, {m: {f: 'ui-v1'}, g: {}});
  execFileSync(process.execPath, [cli, 'build', '--platform', 'android', '--allow-mismatch'], {cwd: buildApp, env});
  const afterV1 = runFantom(hbcPath);
  assert.ok(afterV1.config.appFonts.includes(`ui-v1\n${glyphFont}`));

  writeJson(glyphMap, {m: {f: 'ui-v2'}, g: {}});
  execFileSync(process.execPath, [cli, 'build', '--platform', 'android', '--allow-mismatch'], {cwd: buildApp, env});
  const afterV2 = runFantom(hbcPath);
  assert.ok(afterV2.config.appFonts.includes(`ui-v2\n${glyphFont}`), 'glyphmap family change should trigger repack');
  assert.ok(!afterV2.config.appFonts.includes(`ui-v1\n${glyphFont}`));
  console.log('ok  petasos build cache invalidation on font & glyphmap changes');
} finally {
  rmSync(dir, {recursive: true, force: true});
}
