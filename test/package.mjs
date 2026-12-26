// What users get: the packed package in an empty project, without a link to this checkout.
import assert from 'node:assert/strict';
import {execFile, execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {promisify} from 'node:util';

const root = resolve(import.meta.dirname, '..'), rn = resolve(process.env.PETASOS_RN ?? join(root, '.rn')), dir = realpathSync(mkdtempSync(join(tmpdir(), 'package-')));
const write = (file, text) => { const path = join(dir, file); mkdirSync(join(path, '..'), {recursive: true}); writeFileSync(path, text); return path; };
try {
  const [{filename}] = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', dir], {cwd: root, encoding: 'utf8'}));
  write('package.json', '{"private": true, "type": "module", "dependencies": {"react-native": "*"}}');
  // The usual command without the network: scripts are off, and e2e comes from this checkout.
  const install = join(dir, 'node_modules/petasos');
  mkdirSync(install, {recursive: true});
  execFileSync('tar', ['-xzf', join(dir, filename), '-C', install, '--strip-components=1']);
  for (const id of ['e2e', '@e2e-dev']) symlinkSync(join(root, 'node_modules', id), join(dir, 'node_modules', id));
  const bin = join(install, JSON.parse(readFileSync(join(install, 'package.json'), 'utf8')).bin.petasos);
  const env = {...process.env, PETASOS_CACHE: join(dir, 'cache'), E2E_TELEMETRY_DISABLED: '1'};
  delete env.PETASOS_RN;
  const petasos = (args, more) => spawnSync(process.execPath, [bin, ...args], {cwd: dir, encoding: 'utf8', env: {...env, ...more}}), output = r => r.stdout + r.stderr;

  // A small archive in the place of the real one.
  const system = `${process.platform}-${process.arch}`, manifest = join(install, 'host.json'), pinned = JSON.parse(readFileSync(manifest, 'utf8'));
  const release = join(dir, 'release', pinned.tag), archive = join(release, `${pinned.tag}-${system}.tar.gz`), tester = 'private/react-native-fantom/build/tester-opt/fantom_tester';
  for (const file of [tester, 'private/react-native-fantom/build/hermesc/hermesc']) chmodSync(write('fake/' + file, 'host'), 0o755); write('fake/prebuilt.json', JSON.stringify(pinned)); mkdirSync(release, {recursive: true});
  execFileSync('tar', ['-czf', archive, '-C', join(dir, 'fake'), '.']);
  const from = {PETASOS_DOWNLOAD: 'file://' + join(dir, 'release')}, left = () => (existsSync(env.PETASOS_CACHE) ? readdirSync(env.PETASOS_CACHE) : []);
  const wrong = petasos(['fetch'], from);
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /is not the file that this version of petasos expects/);
  assert.deepEqual(left(), []);
  const missing = petasos(['fetch'], {PETASOS_DOWNLOAD: 'file:///nowhere'});
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /could not be downloaded[^]*PETASOS_RN/);
  assert.deepEqual(left(), []);
  writeFileSync(manifest, JSON.stringify({...pinned, sha256: {[system]: createHash('sha256').update(readFileSync(archive)).digest('hex')}}));
  write('node_modules/react-native/package.json', '{"version": "0.99.0"}');
  assert.match(petasos(['doctor']).stdout, /not downloaded yet/);
  const same = await Promise.all([1, 2, 3].map(() => promisify(execFile)(process.execPath, [bin, 'fetch'], {cwd: dir, env: {...env, ...from}}))); // at once
  const host = join(env.PETASOS_CACHE, `${pinned.tag}-${system}`);
  for (const {stdout} of same) assert.equal(stdout, host + '\n');
  assert.deepEqual(left(), [`${pinned.tag}-${system}`]);
  assert.equal(petasos(['fetch'], {PETASOS_DOWNLOAD: 'file:///nowhere'}).stdout, host + '\n'); // now offline

  rmSync(join(host, 'private/react-native-fantom/build/hermesc'), {recursive: true}); // an incomplete one is replaced
  assert.equal(petasos(['fetch'], from).stdout, host + '\n');
  assert.ok(existsSync(join(host, 'private/react-native-fantom/build/hermesc/hermesc')));
  assert.deepEqual(left(), [`${pinned.tag}-${system}`]);
  const nowhere = petasos(['doctor'], {PETASOS_RN: '/nowhere'});
  assert.equal(nowhere.status, 1);
  assert.match(nowhere.stdout, /PETASOS_RN is \/nowhere/);

  // The app decides whether the host fits.
  assert.equal(petasos(['doctor']).status, 0);
  write('node_modules/react-native-worklets/package.json', '{"version": "0.0.1", "exports": {}}');
  assert.match(petasos(['doctor']).stdout, /note  react-native-worklets/); // hoisted from another app
  write('package.json', '{"private": true, "type": "module", "dependencies": {"react-native": "*", "react-native-worklets": "*"}}');
  const other = petasos(['doctor']);
  assert.equal(other.status, 1);
  assert.match(other.stdout, /react-native-worklets: the app has 0\.0\.1, the host has/);
  writeFileSync(manifest, JSON.stringify({...pinned, sha256: {}}));
  assert.match(petasos(['doctor']).stdout, /There is no host for/);

  // A test with the real host.
  execFileSync(join(root, 'scripts/bundle.sh'), ['example/index.js', 'android', join(dir, 'app.js')], {cwd: root});
  const packed = petasos(['pack', 'android', 'app.js', 'app.hbc'], {PETASOS_RN: rn});
  assert.equal(packed.status, 0, packed.stderr);
  write('e2e.config.ts', "import {petasos} from 'petasos';\nexport default {tests: '*.e2e.ts', targets: [{name: 'android', app: {linkBase: 'x://'}, engine: petasos({platform: 'android', network: 'none', bundle: './app.hbc'})}]};");
  write('opens.e2e.ts', "import {expect, test} from 'e2e';\ntest('opens', async ({app, screen}) => { await app.open(); await expect(screen.getByTestId('email')).toBeVisible(); });");
  const e2e = extra => spawnSync(process.execPath, [join(root, 'node_modules/e2e/dist/cli/bin.js'), 'run', '--retries', '0'], {cwd: dir, encoding: 'utf8', env: {...env, ...extra}});
  const run = e2e({PETASOS_RN: rn});
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const without = e2e({PETASOS_CACHE: join(dir, 'empty')});
  assert.notEqual(without.status, 0);
  assert.match(without.stdout + without.stderr, /npx petasos fetch/);

  // init and run, with a copy in the place of Metro.
  rmSync(join(dir, 'node_modules/react-native-worklets'), {recursive: true});
  write('package.json', '{"private": true, "type": "module", "dependencies": {"react-native": "*"}}');
  writeFileSync(manifest, JSON.stringify(pinned));
  write('petasos/bundle.sh', 'cp app.js "$2"\n');
  write('.petasos/unrelated', '');
  const real = {PETASOS_RN: rn}, target = ['--target', 'android'], init = petasos(['init'], real), test = join(dir, 'petasos/tests/opens.e2e.ts');
  assert.equal(init.status, 0, init.stdout + init.stderr);
  assert.match(init.stdout, /kept {2}petasos\/bundle\.sh/);
  assert.match(readFileSync(test, 'utf8'), /toBeVisible/);
  const first = petasos(['run', ...target], real);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  writeFileSync(test, readFileSync(test, 'utf8') + '// edited\n');
  assert.equal(petasos(['init'], real).status, 0);
  assert.match(readFileSync(test, 'utf8'), /\/\/ edited/); // a second init keeps what is there
  assert.doesNotMatch(petasos(['run', ...target], real).stdout, /packed in/); // nothing changed
  const source = readFileSync(join(dir, 'app.js'), 'utf8'), change = code => writeFileSync(join(dir, 'app.js'), `${source}\n${code}`);
  // What is not on the screen fails as such, also on a loaded machine and with the retries of CI.
  writeFileSync(test, readFileSync(test, 'utf8').replace(/screen\.[^]*?\.first\(\)/, "screen.getByText('not there')").replace('toBeVisible()', 'toBeVisible({timeout: 300})'));
  const absent = petasos(['run', '--no-build', ...target], {...real, CI: '1'});
  assert.notEqual(absent.status, 0);
  assert.match(output(absent), /toBeVisible failed/);
  assert.doesNotMatch(output(absent), /retr/i);
  change("RN$registerExceptionListener(e => e.preventDefault()); RN$handleException(new Error('kept quiet'), true, false);");
  writeFileSync(test, "import {test} from 'e2e';\ntest('opens', async ({app}) => { await app.open(); });");
  const quiet = petasos(['run', ...target], real);
  assert.equal(quiet.status, 0, output(quiet));
  change("ErrorUtils.reportFatalError(new Error('the app has changed'));"); // as Metro does when a module throws
  const changed = petasos(['run', ...target], real);
  assert.notEqual(changed.status, 0);
  assert.match(changed.stdout + changed.stderr, /the app has changed/);
  const report = petasos(['report', ...target], real);
  assert.equal(report.status, 1);
  assert.match(report.stdout, /the app has changed[^]*did not open/);
  writeFileSync(join(dir, 'petasos/bundle.sh'), 'cp app.js elsewhere.js\n'); // the bundle from before must not run
  assert.match(petasos(['run', ...target], real).stderr, /could not be bundled/);
  assert.match(petasos(['run', '--no-build', ...target], real).stderr, /no bundle for android yet/);
  writeFileSync(join(dir, 'petasos/bundle.sh'), 'cp app.js "$2"\n');
  const config = join(dir, 'petasos/e2e.config.ts');
  writeFileSync(config, readFileSync(config, 'utf8').replace('./build/', './old/'));
  assert.match(output(petasos(['run', ...target], real)), /but petasos run built/);
  writeFileSync(join(dir, 'petasos/bundle.sh'), 'echo no entry; exit 3\n');
  const broken = petasos(['run', ...target], real);
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /could not be bundled[^]*no entry/);
  console.log('PASS');
} finally { rmSync(dir, {recursive: true, force: true}); }
