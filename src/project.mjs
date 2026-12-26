// petasos init, run and report: the files that an app needs, its bundles, and what petasos lacks for it.
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {availableParallelism} from 'node:os';
import {join, relative, resolve} from 'node:path';
import {fetchHost, hostDir, hostProblem, installed, pinned, testerIn} from './host.mjs';

const src = import.meta.dirname, app = process.cwd(), e2eVersion = '0.26.1';
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
function options(args, flags, values) {
  const found = {rest: []};
  for (let i = 0; i < args.length; i++) {
    const [name, inline] = args[i].split(/=(.*)/s);
    if (flags.includes(name)) found[name.slice(2)] = true;
    else if (values.includes(name)) { found[name.slice(2)] = inline ?? args[++i]; if (!found[name.slice(2)]) throw new Error(`${name} needs a value`); }
    else found.rest.push(args[i]);
  }
  return found;
}
const projectIn = given => {
  const dir = given ?? ['petasos', '.petasos'].find(d => existsSync(join(app, d, 'e2e.config.ts')));
  if (!dir) throw new Error(`There are no petasos tests in ${app}. Go to the directory of the app, or run: npx petasos init`);
  return resolve(dir);
};
const child = (command, args, {quiet, ...more} = {}) => new Promise((done, fail) => {
  const p = spawn(command, args, {stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit', ...more});
  let out = '';
  for (const stream of [p.stdout, p.stderr]) stream?.on('data', data => out += data);
  p.on('error', fail).on('close', (code, signal) => done({code: code ?? 1, signal, out}));
});
const seconds = start => `${((performance.now() - start) / 1000).toFixed(1)} s`;
async function host() {
  if (hostProblem() && !process.env.PETASOS_RN) await fetchHost(console.log);
  if (hostProblem()) throw new Error(hostProblem());
  return testerIn(hostDir());
}

// Metro always runs, because only Metro knows whether the app has changed. It is quick when little has. The bundle is only
// packed again when it, a stand-in or petasos is another one.
async function build(project, platform, optimize) {
  const out = join(project, 'build'), js = join(out, platform + '.js'), hbc = join(out, platform + '.hbc'), assets = join(out, 'assets-' + platform), stamp = join(out, platform + '.key');
  mkdirSync(out, {recursive: true});
  let start = performance.now();
  const bundled = await child('bash', [join(project, 'bundle.sh'), platform, js, assets], {quiet: true, cwd: app});
  if (bundled.code || !existsSync(js)) throw new Error(`The app could not be bundled for ${platform} with ${relative(app, join(project, 'bundle.sh'))}:\n${bundled.out.trim().split('\n').slice(-40).join('\n')}`);
  const times = [`bundled in ${seconds(start)}`], standIns = join(project, 'stand-ins.js');
  start = performance.now();
  const files = d => readdirSync(d, {recursive: true, withFileTypes: true}).filter(f => f.isFile()).map(f => join(f.parentPath, f.name)).sort();
  const hash = createHash('sha256').update(JSON.stringify([hostDir(), pinned.tag, !!optimize, existsSync(assets) ? files(assets) : []]));
  for (const file of [js, ...(existsSync(standIns) ? [standIns] : []), ...files(src)]) hash.update(file).update(readFileSync(file));
  const key = hash.digest('hex');
  if (!existsSync(hbc) || !existsSync(stamp) || readFileSync(stamp, 'utf8') !== key) {
    rmSync(stamp, {force: true});
    const args = [join(src, 'pack.mjs'), platform, js, hbc, ...(existsSync(assets) ? ['--assets=' + assets] : []), ...(optimize ? ['--optimize'] : []), ...(existsSync(standIns) ? [standIns] : [])];
    const packed = await child(process.execPath, args, {quiet: true});
    if (packed.code) throw new Error(`petasos could not pack the bundle for ${platform}:\n${packed.out.trim().slice(-3000)}`);
    writeFileSync(stamp, key);
    times.push(`packed in ${seconds(start)}`);
  }
  console.log(`${platform}: ${times.join(', ')}`);
  return hbc;
}
async function buildAll(project, platforms, optimize) {
  if (availableParallelism() > 4) return Promise.all(platforms.map(p => build(project, p, optimize)));
  for (const p of platforms) await build(project, p, optimize); // two Metros need twice the memory
}

function e2eBin(from) {
  const e2e = installed('e2e', from), core = installed('@e2e-dev/core', from), install = `npm install -D e2e@${e2eVersion} @e2e-dev/core@${e2eVersion}`;
  if (!e2e || !core) throw new Error(`${e2e ? '@e2e-dev/core' : 'e2e'} is not installed. Run: ${install}`);
  if (![25, 26].includes(Number(e2e.version.split('.')[1])) || e2e.version.split('.')[0] !== '0') throw new Error(`petasos needs e2e 0.25 or 0.26, and ${e2e.dir} has ${e2e.version}. Run: ${install}`);
  return join(e2e.dir, e2e.bin.e2e);
}

export async function run(...args) {
  const {rest, dir, target, optimize, 'no-build': skip} = options(args, ['--optimize', '--no-build'], ['--dir', '--target']), project = projectIn(dir), bin = e2eBin(project);
  // The names of the targets that init writes are the platforms.
  const platforms = target ? [target] : process.platform === 'darwin' ? ['ios', 'android'] : ['android'];
  if (!platforms.every(p => ['ios', 'android'].includes(p))) throw new Error('--target is ios or android');
  await host();
  if (!skip) await buildAll(project, platforms, optimize);
  const files = rest.map(a => (!a.startsWith('-') && existsSync(a) ? relative(project, resolve(a)) : a));
  const {code} = await child(process.execPath, [bin, 'run', ...platforms.flatMap(p => ['--target', p]), ...files], {cwd: project});
  process.exitCode = code;
}

// Opens the app offline, and goes on where a test would fail.
async function explore(project, platform) {
  const {out} = await child(process.execPath, [join(src, 'run.mjs'), testerIn(hostDir()), join(project, 'build', platform + '.hbc'), join(src, 'report.mjs'), '--quiet', '--shots=' + join(project, 'build/shots')], {quiet: true});
  const line = out.split('\n').find(l => l.startsWith('{"unsupported"'));
  return {out, ...(line && JSON.parse(line)), failed: /^FAIL/m.test(out)};
}
function tell(project, platform, {out, unsupported = [], empty = [], failed}) {
  console.log(`\nWhat is on the ${platform} screen without a network:\n`);
  console.log(out.split('\n').filter(l => l && !l.startsWith('{')).slice(0, 60).map(l => '  ' + l).join('\n'));
  console.log(`\nPicture: ${relative(app, join(project, 'build/shots/03-observe.png'))}`);
  if (empty.length) console.log(`\nAccepted as empty boxes: ${empty.join(', ')}`);
  if (unsupported.length) console.log(`\nThe app used this, and petasos has no stand-in for it. Tests fail until ${relative(app, join(project, 'stand-ins.js'))} has one:\n${unsupported.map(u => '  ' + u).join('\n')}`);
  if (failed) process.exitCode = 1;
}
export async function report(...args) {
  const {dir, target = process.platform === 'darwin' ? 'ios' : 'android'} = options(args, [], ['--dir', '--target']), project = projectIn(dir);
  await host();
  await build(project, target);
  tell(project, target, await explore(project, target));
}

const templates = {
  '.gitignore': () => '/build\n.e2e\n',
  'bundle.sh': ({expo}) => `#!/bin/bash
# Bundles the app for petasos, which runs this in the directory of the app. Set the app's test environment here if it has one.
# usage: bundle.sh <ios|android> <out.js> <assets directory>
set -euo pipefail
entry=$(node -p "require.resolve(require('./package.json').main ?? './index.js', {paths: [process.cwd()]})")
npx --no-install ${expo ? 'expo export:embed' : 'react-native bundle'} --platform "$1" --dev false --minify false \\
  --entry-file "$entry" --bundle-output "$2" --assets-dest "$3"
`,
  'e2e.config.ts': ({scheme}) => `import { petasos } from 'petasos'
import { network } from './network'

const target = (platform: 'ios' | 'android', device: { width: number, height: number, scale: number }) => ({
  name: platform,
  app: { linkBase: '${scheme ?? 'myapp'}://' },${scheme ? '' : ' // the URL scheme of the app'}
  engine: petasos({ platform, device, network, bundle: \`./build/\${platform}.hbc\` }),
})

export default {
  tests: 'tests/*.e2e.ts',
  targets: [
    // The fonts of iOS only come with macOS.
    ...(process.platform === 'darwin' ? [target('ios', { width: 402, height: 874, scale: 3 })] : []),
    target('android', { width: 411, height: 923, scale: 2.625 }),
  ],
}
`,
  'network.ts': () => `// Answers the app's requests. Nothing here reaches a server. A request without an answer fails, and the log of the run names it.
export function network(request: Request) {
  const { pathname } = new URL(request.url)
  if (pathname === '/v1/example') return Response.json({ id: 1, name: 'Alex' })
}
`,
  'stand-ins.js': () => `// The JavaScript half of native modules that petasos does not have. It runs before the app.
// Every function that is only a comment makes a test fail that uses it. Read the native source at the line it names, and add
// what it answers on a phone where the app was just installed. Never guess: a wrong answer makes tests pass that should not.
// https://github.com/kazutoyo/petasos/blob/main/skills/petasos/SKILL.md#write-a-stand-in
`,
};
const starter = found => `import { expect, test } from 'e2e'

test('the app opens', async ({ app, screen }) => {
  await app.open()
${found ? `  await expect(screen.${found}.first()).toBeVisible()\n` : '  // Check something here that is on the first screen: await expect(screen.getByText(\'...\')).toBeVisible()\n'}  await app.screenshot('first screen')
})
`;

export async function init(...args) {
  const {dir = existsSync(join(app, '.petasos')) ? '.petasos' : 'petasos'} = options(args, [], ['--dir']), project = resolve(dir);
  const doctor = spawnSync(process.execPath, [join(src, 'cli.mjs'), 'doctor'], {stdio: 'inherit'});
  if (doctor.status) { process.exitCode = 1; return; }
  const {dependencies} = readJson(join(app, 'package.json')), config = existsSync(join(app, 'app.json')) ? readJson(join(app, 'app.json')) : {}, {scheme} = config.expo ?? {};
  const facts = {expo: 'expo' in dependencies, scheme: [scheme].flat()[0]};
  mkdirSync(join(project, 'tests'), {recursive: true});
  const write = (file, text) => {
    const path = join(project, file), exists = existsSync(path);
    console.log(`${exists ? 'kept ' : 'wrote'} ${relative(app, path)}`);
    if (!exists) writeFileSync(path, text);
  };
  console.log();
  for (const [file, text] of Object.entries(templates)) write(file, text(facts));
  e2eBin(project);
  console.log();
  await host();
  const platform = process.platform === 'darwin' ? 'ios' : 'android', standIns = join(project, 'stand-ins.js'), drafted = new Set;
  let found;
  // An app often stops at the first module that it lacks, so look again after drafting it.
  for (let round = 0; round < 10; round++) {
    await build(project, platform);
    found = await explore(project, platform);
    const names = (found.unsupported ?? []).filter(u => u.startsWith('native module ')).map(u => u.slice(14)).filter(n => !drafted.has(n));
    if (!names.length) break;
    names.forEach(n => drafted.add(n));
    const draft = await child(process.execPath, [join(src, 'draft.mjs'), app, ...names], {quiet: true});
    appendFileSync(standIns, '\n' + draft.out);
    console.log(`drafted ${names.join(', ')} in ${relative(app, standIns)}`);
  }
  tell(project, platform, found);
  if (!readdirSync(join(project, 'tests')).length) {
    const id = /^ *\w+ [\d,-]+ #(\S+)/m.exec(found.out)?.[1], text = /^ *text [\d,-]+ ("(?:[^"\\]|\\.){2,40}")$/m.exec(found.out)?.[1];
    write('tests/opens.e2e.ts', starter(id ? `getByTestId(${JSON.stringify(id)})` : text && `getByText(${text})`));
  }
  console.log(`\nNext: npx petasos run${process.platform === 'darwin' ? '   (or --target ios, --target android)' : ''}`);
}
