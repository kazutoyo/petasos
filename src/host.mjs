// Finds the compiled host for this computer, and downloads it. host.json names the one that belongs to this version.
import {execFile, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {accessSync, constants, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';

const root = resolve(import.meta.dirname, '..');
export const pinned = JSON.parse(readFileSync(join(root, 'host.json'), 'utf8')); // {tag, sets: {name: {packages, sha256: {system-cpu: digest}}}}
// Node for Intel also runs on Apple silicon, and the host does not care.
const translated = process.platform === 'darwin' && process.arch === 'x64' && spawnSync('sysctl', ['-n', 'sysctl.proc_translated'], {encoding: 'utf8'}).stdout?.trim() === '1';
export const system = `${process.platform}-${translated ? 'arm64' : process.arch}`;
const cache = resolve(process.env.PETASOS_CACHE ?? join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'petasos'));

export const testerIn = dir => join(dir, 'private/react-native-fantom/build/tester-opt/fantom_tester');
export const compilerIn = dir => join(dir, 'private/react-native-fantom/build/hermesc/hermesc');
export const usable = dir => [testerIn(dir), compilerIn(dir)].every(file => { try { accessSync(file, constants.X_OK); return true; } catch { return false; } });
// A host that was built in a checkout of petasos comes before the downloaded one.
export const hostDir = (app = '.') => resolve(process.env.PETASOS_RN ?? (usable(join(root, '.rn')) ? join(root, '.rn') : join(cache, `${pinned.tag}-${setFor(app)}-${system}`)));
export function hostProblem(app) {
  const dir = hostDir(app);
  if (usable(dir)) return;
  return process.env.PETASOS_RN ? `PETASOS_RN is ${process.env.PETASOS_RN}, and there is no complete host in that directory. Correct it, or unset it to use the downloaded host.` : `The host is not in ${dir}. Run: npx petasos fetch`;
}
// The versions in a host that was built in a checkout are not known here. scripts/build-native.sh compares them.
export function hostPackages(app) {
  const dir = hostDir(app), local = join(dir, 'prebuilt.json');
  if (existsSync(local)) return JSON.parse(readFileSync(local, 'utf8')).packages;
  return usable(dir) ? {} : pinned.sets[setFor(app)].packages;
}
export const mismatches = app => packageProblems(app, hostPackages(app)).filter(({declared, runs}) => declared && !runs)
  .map(({id, ours, theirs}) => `  ${id}: the app has ${theirs}, the host has ${ours}`);
export function requireHost() {
  const problem = hostProblem();
  if (problem) throw new Error(problem);
  return hostDir();
}

export function systemProblem() {
  if (!Object.values(pinned.sets).some(({sha256}) => sha256[system])) return `There is no host for ${system}. petasos runs on macOS with Apple silicon, and on Linux with x64 or arm64.`;
  if (process.platform === 'linux') {
    const glibc = process.report.getReport().header.glibcVersionRuntime;
    if (!glibc) return 'The host needs glibc, and this Linux has another C library, as Alpine does. Use an image such as node:24-trixie or Ubuntu 24.04.';
    const [major, minor] = glibc.split('.').map(Number);
    if (major === 2 && minor < 39) return `The host needs glibc 2.39 or later, and this Linux has ${glibc}. Use Ubuntu 24.04, Debian 13 or later.`;
  } else if (Number(spawnSync('sw_vers', ['-productVersion'], {encoding: 'utf8'}).stdout?.split('.')[0]) < 14) return 'The host needs macOS 14 or later.';
}

// Not with require.resolve, because a package can hide its package.json.
export function installed(id, app) {
  for (let dir = resolve(app); ; dir = dirname(dir)) {
    const file = join(dir, 'node_modules', id, 'package.json');
    if (existsSync(file)) return {dir: dirname(file), ...JSON.parse(readFileSync(file, 'utf8'))};
    if (dir === dirname(dir)) return null;
  }
}
// Other versions whose JavaScript runs on the C++ in a host: {library: {version in the host: versions in the app}}. Only pairs that
// passed test/worklets.mjs and test/gestures.mjs on the published host, see CONTRIBUTING.md. A rule for patch releases would be
// wrong: Reanimated accepts every one when it starts, but 4.7.2 changed a function between its two halves and crashes on 4.7.1.
const tested = {
  'react-native-gesture-handler': {'3.5.2': ['3.5.0', '3.5.1']},
  'react-native-reanimated': {'4.7.1': ['4.7.0'], '4.8.1': ['4.8.0']},
  'react-native-worklets': {'0.13.3': ['0.13.0', '0.13.1', '0.13.2', '0.13.4'], '0.14.1': ['0.14.0', '0.14.2', '0.14.3']},
};
// The C++ of these libraries is part of the host, so an app that has one needs the same version, or one that is tested. In a
// monorepo, one that the app does not declare may belong to another app.
export function packageProblems(app, packages = pinned.sets[setFor(app)].packages) {
  const file = join(resolve(app), 'package.json'), own = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const declared = {...own.dependencies, ...own.devDependencies, ...own.peerDependencies};
  return Object.entries(packages).map(([id, ours]) => ({id, ours, theirs: installed(id, app)?.version, declared: id in declared})).filter(({ours, theirs}) => theirs && theirs !== ours)
    .map(found => ({...found, runs: tested[found.id]?.[found.ours]?.includes(found.theirs) ?? false}));
}
// Each set of versions has its own host. This is the one with the fewest differences, the first of them if several have as many.
function setFor(app) {
  const score = name => packageProblems(app, pinned.sets[name].packages).reduce((sum, {declared, runs}) => sum + (declared && !runs ? 100 : 1), 0);
  return Object.keys(pinned.sets).reduce((best, name) => (score(name) < score(best) ? name : best));
}

export async function fetchHost(log = () => {}, app = '.') {
  const set = setFor(app), name = `${pinned.tag}-${set}-${system}`, cached = join(cache, name);
  if (usable(cached)) return cached;
  const problem = systemProblem();
  if (problem) throw new Error(problem);
  const base = process.env.PETASOS_DOWNLOAD ?? 'https://github.com/kazutoyo/petasos/releases/download';
  const url = `${base}/${pinned.tag}/${name}.tar.gz`;
  mkdirSync(cache, {recursive: true});
  const tmp = mkdtempSync(join(cache, '.download-')), archive = join(tmp, 'host.tar.gz'), files = join(tmp, 'host'), run = promisify(execFile);
  try {
    log(`Downloading ${url}`);
    // curl follows the proxy settings of the environment, which Node does not do in every version.
    await run('curl', ['-fsSL', '--retry', '2', '--connect-timeout', '20', '--speed-limit', '1000', '--speed-time', '30', '-o', archive, url]).catch(error => {
      throw new Error(error.code === 'ENOENT' ? 'petasos needs curl to download the host.' :
        `The host could not be downloaded. ${error.stderr?.trim() || error.message}\n${url}\nWithout access to it, download the file on another computer, unpack it, and set PETASOS_RN to that directory.`);
    });
    const hash = createHash('sha256');
    await pipeline(createReadStream(archive), hash);
    if (hash.digest('hex') !== pinned.sets[set].sha256[system]) throw new Error(`${url} is not the file that this version of petasos expects. It was not unpacked.`);
    mkdirSync(files);
    await run('tar', ['-xzf', archive, '-C', files]);
    if (!usable(files)) throw new Error(`${url} does not contain a complete host.`);
    // Another process may have been faster. What is there and incomplete goes away.
    if (!usable(cached) && existsSync(cached)) renameSync(cached, join(tmp, 'broken'));
    try { renameSync(files, cached); } catch (error) { if (!usable(cached)) throw error; }
    return cached;
  } finally { rmSync(tmp, {recursive: true, force: true}); }
}
