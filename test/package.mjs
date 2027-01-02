// What users get: the packed package in an empty project, without a link to this checkout.
import assert from 'node:assert/strict';
import {execFile, execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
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
  for (const id of ['e2e', '@e2e-dev', 'ws']) symlinkSync(join(root, 'node_modules', id), join(dir, 'node_modules', id));
  const bin = join(install, JSON.parse(readFileSync(join(install, 'package.json'), 'utf8')).bin.petasos);
  const env = {...process.env, PETASOS_CACHE: join(dir, 'cache'), E2E_TELEMETRY_DISABLED: '1'};
  delete env.PETASOS_RN;
  const petasos = (args, more) => spawnSync(process.execPath, [bin, ...args], {cwd: dir, encoding: 'utf8', env: {...env, ...more}}), output = r => r.stdout + r.stderr;

  // Verify --version and the petasos/contracts export from the installed package.
  const expectedVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const versionRun = petasos(['--version']);
  assert.equal(versionRun.status, 0, output(versionRun));
  assert.equal(versionRun.stdout.trim(), expectedVersion);
  assert.ok(existsSync(join(install, 'src/contract.d.mts')), 'src/contract.d.mts missing from packed tarball');
  const contractsCheck = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', "import assert from 'node:assert/strict'; import {createRecorder, instrumentModule, compareContracts, parseContracts} from 'petasos/contracts'; const rec = createRecorder(); const mod = instrumentModule('Demo', {ping: () => 'pong'}, rec); assert.equal(mod.ping(), 'pong'); const parsed = parseContracts(rec.entries()); const cmp = compareContracts(parsed.entries, parsed.entries); assert.equal(cmp.ok, true);"],
    {cwd: dir, encoding: 'utf8', env},
  );
  assert.equal(contractsCheck.status, 0, output(contractsCheck));

  // A small archive in the place of the real one.
  const system = `${process.platform}-${process.arch}`, manifest = join(install, 'host.json'), pinned = JSON.parse(readFileSync(manifest, 'utf8'));
  const [usual, second] = Object.keys(pinned.sets), named = set => `${pinned.tag}-${set}-${system}`, release = join(dir, 'release', pinned.tag), archive = join(release, `${named(usual)}.tar.gz`), tester = 'private/react-native-fantom/build/tester-opt/fantom_tester';
  for (const file of [tester, 'private/react-native-fantom/build/hermesc/hermesc']) chmodSync(write('fake/' + file, 'host'), 0o755); write('fake/prebuilt.json', JSON.stringify(pinned.sets[usual])); mkdirSync(release, {recursive: true});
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
  const digest = createHash('sha256').update(readFileSync(archive)).digest('hex'), withDigests = sha256 => JSON.stringify({...pinned, sets: Object.fromEntries(Object.entries(pinned.sets).map(([set, {packages}]) => [set, {packages, sha256}]))});
  writeFileSync(manifest, withDigests({[system]: digest}));
  write('node_modules/react-native/package.json', '{"version": "0.99.0"}');
  assert.match(petasos(['doctor']).stdout, /not downloaded yet/);
  const same = await Promise.all([1, 2, 3].map(() => promisify(execFile)(process.execPath, [bin, 'fetch'], {cwd: dir, env: {...env, ...from}}))); // at once
  const host = join(env.PETASOS_CACHE, named(usual));
  for (const {stdout} of same) assert.equal(stdout, host + '\n');
  assert.deepEqual(left(), [named(usual)]);
  assert.equal(petasos(['fetch'], {PETASOS_DOWNLOAD: 'file:///nowhere'}).stdout, host + '\n'); // now offline

  rmSync(join(host, 'private/react-native-fantom/build/hermesc'), {recursive: true}); // an incomplete one is replaced
  assert.equal(petasos(['fetch'], from).stdout, host + '\n');
  assert.ok(existsSync(join(host, 'private/react-native-fantom/build/hermesc/hermesc')));
  assert.deepEqual(left(), [named(usual)]);
  const nowhere = petasos(['doctor'], {PETASOS_RN: '/nowhere'});
  assert.equal(nowhere.status, 1);
  assert.match(nowhere.stdout, /PETASOS_RN is \/nowhere/);

  // The app decides whether the host fits.
  assert.equal(petasos(['doctor']).status, 0);
  // Earthcolor uses Nitro 0.37.2 with the SDK 58 host. Keep the exception directional.
  const nitro = 'react-native-nitro-modules';
  const nitroFile = 'node_modules/' + nitro + '/package.json';
  write('package.json', JSON.stringify({private: true, type: 'module', dependencies: {[nitro]: '*'}}));
  write(nitroFile, JSON.stringify({version: '0.37.2'}));
  const supported = petasos(['doctor'], {PETASOS_RN: host});
  assert.equal(supported.status, 0, output(supported));
  assert.match(supported.stdout, /react-native-nitro-modules 0\.37\.2 runs on the C\+\+ of 0\.37\.1/);
  write(nitroFile, JSON.stringify({version: '0.37.3'}));
  assert.equal(petasos(['doctor'], {PETASOS_RN: host}).status, 1);
  rmSync(join(dir, nitroFile));
  write('package.json', '{"private": true, "type": "module", "dependencies": {"react-native": "*"}}');
  write('node_modules/react-native-worklets/package.json', '{"version": "0.0.1", "exports": {}}');
  assert.match(petasos(['doctor']).stdout, /note  react-native-worklets/); // hoisted from another app
  write('package.json', '{"private": true, "type": "module", "dependencies": {"react-native": "*", "react-native-worklets": "*"}}');
  const other = petasos(['doctor']);
  assert.equal(other.status, 1);
  assert.match(other.stdout, /react-native-worklets: the app has 0\.0\.1, the host has/);
  // Another patch release only passes when it was tested with the host.
  const version = text => write('node_modules/react-native-worklets/package.json', JSON.stringify({version: text}));
  assert.equal(pinned.sets[usual].packages['react-native-worklets'], '0.13.3', 'choose tested versions for the new host, here and in src/host.mts');
  for (const text of ['0.13.2', '0.13.4']) {
    version(text);
    const near = petasos(['doctor']);
    assert.equal(near.status, 0, text);
    assert.match(near.stdout, /ok {4}versions of the libraries with C\+\+\nnote  react-native-worklets .* a phone has the C\+\+ of/);
  }
  version('0.13.99');
  assert.equal(petasos(['doctor']).status, 1);
  // Each set of versions has its own host, and an app gets the one with its versions.
  const id = 'react-native-worklets', wanted = pinned.sets[second].packages[id];
  assert.notEqual(wanted, pinned.sets[usual].packages[id]);
  write(`node_modules/${id}/package.json`, JSON.stringify({version: wanted}));
  assert.match(petasos(['doctor']).stdout, /ok {4}versions of the libraries with C\+\+\n.*not downloaded yet/);
  copyFileSync(archive, join(release, `${named(second)}.tar.gz`));
  assert.equal(petasos(['fetch'], from).stdout, join(env.PETASOS_CACHE, named(second)) + '\n');
  writeFileSync(manifest, withDigests({}));
  assert.match(petasos(['doctor']).stdout, /There is no host for/);

  // A test with the real host.
  rmSync(join(dir, 'node_modules/react-native-worklets'), {recursive: true});
  write('package.json', '{"private": true, "type": "module", "dependencies": {"react-native": "*"}}');
  execFileSync(join(root, 'scripts/bundle.sh'), ['example/index.js', 'android', join(dir, 'app.js')], {cwd: root});
  const packed = petasos(['pack', 'android', 'app.js', 'app.hbc'], {PETASOS_RN: rn});
  assert.equal(packed.status, 0, packed.stderr);
  write('e2e.config.ts', "import {petasos} from 'petasos/e2e';\nexport default {tests: '*.e2e.ts', targets: [{name: 'android', app: {linkBase: 'x://'}, engine: petasos({platform: 'android', network: 'none', bundle: './app.hbc'})}]};");
  write('opens.e2e.ts', "import {expect, test} from 'e2e';\ntest('opens', async ({app, screen}) => { await app.open(); await expect(screen.getByTestId('email')).toBeVisible(); });");
  const e2e = (extra, args = []) => spawnSync(process.execPath, [join(root, 'node_modules/e2e/dist/cli/bin.js'), 'run', '--retries', '0', ...args], {cwd: dir, encoding: 'utf8', env: {...env, ...extra}});
  const run = e2e({PETASOS_RN: rn});
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const without = e2e({PETASOS_CACHE: join(dir, 'empty')});
  assert.notEqual(without.status, 0);
  assert.match(without.stdout + without.stderr, /npx petasos fetch/);

  // init, open and a test, with a copy in the place of Metro. init and open need no e2e.
  writeFileSync(manifest, JSON.stringify(pinned));
  write('petasos/bundle.sh', 'cp app.js "$2"\n');
  write('.petasos/unrelated', '');
  for (const id of ['e2e', '@e2e-dev']) rmSync(join(dir, 'node_modules', id));
  const real = {PETASOS_RN: rn}, target = ['--platform', 'android'], init = petasos(['init'], real), mocks = join(dir, 'petasos/mocks.js');
  assert.equal(init.status, 0, output(init));
  assert.match(init.stdout, /kept {2}petasos\/bundle\.sh/);
  writeFileSync(mocks, readFileSync(mocks, 'utf8') + '// edited\n');
  assert.equal(petasos(['init'], real).status, 0);
  assert.match(readFileSync(mocks, 'utf8'), /\/\/ edited/); // a second init keeps what is there
  const opened = petasos(['open', ...target], real), picture = join(dir, 'petasos/build/android.png');
  assert.equal(opened.status, 0, output(opened));
  assert.match(opened.stdout, /#email[^]*Screenshot: petasos\/build\/android\.png/);
  assert.equal(readFileSync(picture).toString('hex', 0, 4), '89504e47');
  assert.doesNotMatch(petasos(['open', ...target], real).stdout, /packed in/); // nothing changed
  assert.match(petasos(['run'], real).stderr, /no command run/);
  const source = readFileSync(join(dir, 'app.js'), 'utf8'), change = code => writeFileSync(join(dir, 'app.js'), `${source}\n${code}`);
  // A link and an answer from network.mts reach the app.
  change("setTimeout(() => fetch('https://example.test/' + globalThis.__petasos.linkingUrl).then(r => r.text()).then(t => { if (t !== 'x://settings') throw new Error('wrong answer ' + t); globalThis.__petasos.unsupported('answered'); }), 500);");
  const network = write('petasos/network.mts', "export function network(request: Request) { return new Response(request.url.slice('https://example.test/'.length)) }\n");
  const linked = petasos(['open', 'x://settings', ...target], real);
  assert.equal(linked.status, 1, output(linked));
  assert.match(linked.stdout, /no mock for it[^]*answered/);
  writeFileSync(network, 'export function network() {}\n');
  assert.match(petasos(['open', ...target], real).stdout, /has no answer for them:\n {2}GET https:\/\/example\.test\//);
  assert.match(petasos(['open', '/settings'], real).stderr, /usage/);
  change('');

  // e2e bundles the app itself, and only for the target that runs.
  for (const id of ['e2e', '@e2e-dev']) symlinkSync(join(root, 'node_modules', id), join(dir, 'node_modules', id));
  write('e2e.config.ts', "import {petasos} from 'petasos/e2e';\nexport default {tests: '*.e2e.ts', targets: [{name: 'other', engine: petasos({platform: 'ios', bundle: './missing.hbc'})}, {name: 'petasos', app: {linkBase: 'x://'}, engine: petasos({platform: 'android'})}]};");
  const opens = join(dir, 'opens.e2e.ts'), test = more => e2e({...real, ...more}, ['--target', 'petasos']);
  const first = test();
  assert.equal(first.status, 0, output(first));
  writeFileSync(opens, "import {expect, test} from 'e2e';\ntest('opens', async ({app, screen}) => { await app.open(); await expect(screen.getByText('not there')).toBeVisible({timeout: 300}); });");
  const absent = test({CI: '1'}); // what is not on the screen fails as such, also on a loaded machine
  assert.notEqual(absent.status, 0);
  assert.match(output(absent), /toBeVisible failed/);
  change("RN$registerExceptionListener(e => e.preventDefault()); RN$handleException(new Error('kept quiet'), true, false);");
  writeFileSync(opens, "import {test} from 'e2e';\ntest('opens', async ({app}) => { await app.open(); });");
  const quiet = test();
  assert.equal(quiet.status, 0, output(quiet));
  change("ErrorUtils.reportFatalError(new Error('the app has changed'));"); // as Metro does when a module throws
  const changed = test();
  assert.notEqual(changed.status, 0);
  assert.match(output(changed), /the app has changed/);
  const crashed = petasos(['open', ...target], real);
  assert.equal(crashed.status, 1);
  assert.match(crashed.stdout, /the app has changed[^]*did not open/);
  writeFileSync(join(dir, 'petasos/bundle.sh'), 'cp app.js elsewhere.js\n'); // the bundle from before must not run
  assert.match(petasos(['open', ...target], real).stderr, /could not be bundled/);
  writeFileSync(join(dir, 'petasos/bundle.sh'), 'echo no entry; exit 3\n');
  const broken = test();
  assert.notEqual(broken.status, 0);
  assert.match(output(broken), /could not be bundled[^]*no entry/);
  console.log('PASS');
} finally { rmSync(dir, {recursive: true, force: true}); }
