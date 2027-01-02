// Regression tests for Stage 3 (P2):
// 1. pnpm-style symlinked package resolution with restrictive exports + monorepo findBin
// 2. draft.mjs with expo in devDependencies and monorepo local bin (no npx required)
// 3. Multiple mock files (petasos/mocks.js + petasos/mocks/*.js) ordering & cache invalidation
// 4. Minified bundle warning in pack.mjs and `report().minified` diagnostic
// 5. curl-less download fallback in fetchHost
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {findBin, installed, pinned} from '../src/host.mts';
import {findProject, mockFilesOf} from '../src/project.mts';

const root = resolve(import.meta.dirname, '..');
const rn = resolve(process.env.PETASOS_RN ?? join(root, '.rn'));
const tester = join(rn, 'private/react-native-fantom/build/tester-opt/fantom_tester');
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'petasos-stage3-')));
const write = (rel, content) => {
  const file = join(dir, rel);
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, content);
  return file;
};

try {
  // --- 1. pnpm-style symlinked package resolution + monorepo findBin ---
  const storePkg = join(dir, 'mono/node_modules/.pnpm/react-native-worklets@0.13.3/node_modules/react-native-worklets');
  write('mono/node_modules/.pnpm/react-native-worklets@0.13.3/node_modules/react-native-worklets/package.json',
    JSON.stringify({name: 'react-native-worklets', version: '0.13.3', exports: {}}));
  const appDir = join(dir, 'mono/apps/mobile');
  mkdirSync(join(appDir, 'node_modules'), {recursive: true});
  symlinkSync(storePkg, join(appDir, 'node_modules/react-native-worklets'));
  const resolved = installed('react-native-worklets', appDir);
  assert.equal(resolved.version, '0.13.3');
  assert.equal(resolved.dir, realpathSync(storePkg));

  const hoistedBin = write('mono/node_modules/.bin/expo-modules-autolinking', `#!/usr/bin/env node
const [command, , platform] = process.argv.slice(2);
const out = command === 'resolve'
  ? {modules: [platform === 'ios'
      ? {pods: [{podspecDir: ${JSON.stringify(join(appDir, 'mod/ios'))}}], modules: [{class: 'SampleModule'}]}
      : {projects: [{sourceDir: ${JSON.stringify(join(appDir, 'mod/android'))}, modules: [{class: 'SampleModule'}]}]}]}
  : {dependencies: {}};
console.log(JSON.stringify(out));
`);
  chmodSync(hoistedBin, 0o755);
  assert.equal(findBin('expo-modules-autolinking', appDir), hoistedBin);
  console.log('ok    pnpm symlink resolution + monorepo findBin');

  // --- 2. draft.mjs works with expo in devDependencies and hoisted local bin (no npx on PATH) ---
  write('mono/apps/mobile/package.json', JSON.stringify({private: true, devDependencies: {expo: '*'}}));
  write('mono/apps/mobile/mod/ios/SampleModule.swift', 'public class SampleModule: Module {\n  public func definition() -> ModuleDefinition {\n    Name("Sample")\n    Function("ping") { "pong" }\n  }\n}\n');
  write('mono/apps/mobile/mod/android/SampleModule.kt', 'class SampleModule : Module() {\n  override fun definition() = ModuleDefinition {\n    Name("Sample")\n    Function("ping") { "pong" }\n  }\n}\n');
  const nodeOnlyPath = join(dir, 'node-only-bin');
  mkdirSync(nodeOnlyPath);
  symlinkSync(process.execPath, join(nodeOnlyPath, 'node'));
  const drafted = spawnSync(process.execPath, [join(root, 'src/draft.mts'), appDir, 'Sample'], {
    encoding: 'utf8', env: {PATH: nodeOnlyPath},
  });
  assert.equal(drafted.status, 0, drafted.stderr);
  assert.match(drafted.stdout, /expoModule\('Sample'/);
  assert.match(drafted.stdout, /ping: SampleModule\.swift:4, SampleModule\.kt:4/);
  console.log('ok    draft.mjs with expo in devDependencies + local bin without npx');

  // --- 3. Multiple mock files (mocks.js + mocks/*.js) ordering & cache invalidation ---
  const multiApp = join(dir, 'multi-app');
  write('multi-app/package.json', JSON.stringify({private: true, dependencies: {'react-native': '*'}}));
  write('multi-app/app.js', 'nativeLoggingHook("ORDER " + JSON.stringify(globalThis.__order), 1);\n');
  write('multi-app/petasos/bundle.sh', '#!/bin/bash\nset -euo pipefail\ncp app.js "$2"\n');
  write('multi-app/petasos/mocks.js', 'globalThis.__order = ["main"];\n');
  write('multi-app/petasos/mocks/02-second.js', 'globalThis.__order.push("second");\n');
  write('multi-app/petasos/mocks/01-first.js', 'globalThis.__order.push("first");\n');
  const proj = findProject(multiApp);
  assert.equal(mockFilesOf(proj).length, 3);
  const cli = join(root, 'src/cli.mts');
  const runBuild = () => spawnSync(process.execPath, [cli, 'build', '--platform', 'android'], {
    cwd: multiApp, encoding: 'utf8', env: {...process.env, PETASOS_RN: rn},
  });
  const b1 = runBuild();
  assert.equal(b1.status, 0, b1.stdout + b1.stderr);
  assert.match(b1.stdout, /packed in/);
  const hbc = join(multiApp, 'petasos/build/android.hbc');
  const runOrder = () => {
    const out = spawnSync(tester, ['--bundlePath', hbc, '--interactive', '--minLogLevel', 'error'], {encoding: 'utf8', input: ''}).stdout;
    return JSON.parse(out.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l)).find(m => m.message?.startsWith('ORDER ')).message.slice(6));
  };
  assert.deepEqual(runOrder(), ['main', 'first', 'second']);
  // Cache hit when nothing changes
  assert.doesNotMatch(runBuild().stdout, /packed in/);
  // Editing mocks/02-second.js invalidates cache and updates output
  write('multi-app/petasos/mocks/02-second.js', 'globalThis.__order.push("second-v2");\n');
  const b2 = runBuild();
  assert.equal(b2.status, 0, b2.stdout + b2.stderr);
  assert.match(b2.stdout, /packed in/);
  assert.deepEqual(runOrder(), ['main', 'first', 'second-v2']);
  console.log('ok    multiple mock files (mocks.js + mocks/*.js) ordering & cache invalidation');

  // --- 4. Minified bundle warning in pack.mjs and report().minified ---
  const normalJs = write('normal.js', 'var x = 1;\n'.repeat(600));
  const normalHbc = join(dir, 'normal.hbc');
  const normalPack = spawnSync(process.execPath, [join(root, 'src/pack.mts'), 'android', normalJs, normalHbc], {
    encoding: 'utf8', env: {...process.env, PETASOS_RN: rn},
  });
  assert.equal(normalPack.status, 0, normalPack.stderr);
  assert.doesNotMatch(normalPack.stderr, /looks minified/);

  const minJs = write('minified.js', 'var a=1;'.repeat(800));
  const minHbc = join(dir, 'minified.hbc');
  const minPack = spawnSync(process.execPath, [join(root, 'src/pack.mts'), 'android', minJs, minHbc], {
    encoding: 'utf8', env: {...process.env, PETASOS_RN: rn},
  });
  assert.equal(minPack.status, 0, minPack.stderr);
  assert.match(minPack.stderr, /looks minified/);
  const reportCmd = '$$petasos("report")';
  const minOut = spawnSync(tester, ['--bundlePath', minHbc, '--interactive', '--minLogLevel', 'error'], {
    encoding: 'utf8', input: reportCmd.length + '\n' + reportCmd,
  }).stdout;
  const rep = minOut.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l)).find(m => m.type === 'lc');
  assert.equal(rep?.value?.minified, true);
  console.log('ok    minified bundle warning + report().minified diagnostic');

  // --- 5. curl-less download fallback in fetchHost ---
  const noCurlBin = join(dir, 'no-curl-bin');
  mkdirSync(noCurlBin);
  symlinkSync(process.execPath, join(noCurlBin, 'node'));
  for (const tool of ['tar', 'gzip']) {
    const toolPath = execFileSync('which', [tool], {encoding: 'utf8'}).trim();
    symlinkSync(toolPath, join(noCurlBin, tool));
  }
  // Create a fake petasos install copy with a custom host.json pointing to a local file:// archive.
  const copyRoot = join(dir, 'petasos-copy');
  mkdirSync(join(copyRoot, 'src'), {recursive: true});
  writeFileSync(join(copyRoot, 'compat.json'), readFileSync(join(root, 'compat.json')));
  for (const file of ['src/host.mts', 'src/package-paths.mts']) {
    writeFileSync(join(copyRoot, file), readFileSync(join(root, file)));
  }
  const system = `${process.platform}-${process.arch}`;
  const [firstSet] = Object.keys(pinned.sets);
  const fakeHost = join(dir, 'fake-host');
  for (const f of ['private/react-native-fantom/build/tester-opt/fantom_tester', 'private/react-native-fantom/build/hermesc/hermesc']) {
    chmodSync(write('fake-host/' + f, '#!/bin/sh\n'), 0o755);
  }
  const relDir = join(dir, 'rel', pinned.tag);
  mkdirSync(relDir, {recursive: true});
  const archive = join(relDir, `${pinned.tag}-${firstSet}-${system}.tar.gz`);
  execFileSync('tar', ['-czf', archive, '-C', fakeHost, '.']);
  const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
  writeFileSync(join(copyRoot, 'host.json'), JSON.stringify({
    tag: pinned.tag,
    sets: {[firstSet]: {packages: pinned.sets[firstSet].packages, sha256: {[system]: digest}}},
  }));
  const fetchRes = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import {fetchHost} from ${JSON.stringify(join(copyRoot, 'src/host.mts'))};
    console.log(await fetchHost());
  `], {
    encoding: 'utf8',
    env: {
      PATH: noCurlBin,
      PETASOS_CACHE: join(dir, 'no-curl-cache'),
      PETASOS_DOWNLOAD: 'file://' + join(dir, 'rel'),
    },
  });
  assert.equal(fetchRes.status, 0, fetchRes.stderr);
  assert.ok(existsSync(join(fetchRes.stdout.trim(), 'private/react-native-fantom/build/tester-opt/fantom_tester')));
  console.log('ok    curl-less download fallback in fetchHost');

  console.log('PASS stage3');
} finally {
  rmSync(dir, {recursive: true, force: true});
}
