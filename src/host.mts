// Finds the compiled host for this computer, and downloads it. host.json names the one that belongs to this version.
import {packageRoot as root} from './package-paths.mts';
import {execFile, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {accessSync, constants, copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

export const pinned: {tag: string, sets: Record<string, {packages: Record<string, string>, sha256: Record<string, string>}>} = JSON.parse(readFileSync(join(root, 'host.json'), 'utf8')); // {tag, sets: {name: {packages, sha256: {system-cpu: digest}}}}
export const compat = JSON.parse(readFileSync(join(root, 'compat.json'), 'utf8')); // {version, reactNative, packages, combinations}
export const testedReactNativeVersions = Array.isArray(compat.reactNative) ? compat.reactNative : [];
/** Whether a React Native semver string (including prereleases) belongs to a tested minor line in compat.json. */
export function isTestedReactNative(version) {
  const m = /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*))\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(String(version ?? ''));
  return !!m && testedReactNativeVersions.includes(m[1]);
}
export const TRACKED_PACKAGES = [
  'react-native', 'expo', 'expo-modules-core', 'expo-router', 'expo-constants', 'expo-device', 'expo-application',
  'expo-file-system', 'expo-sqlite', 'expo-secure-store', 'expo-location', 'expo-notifications', 'expo-clipboard', 'expo-crypto',
  'expo-font', 'expo-haptics', 'expo-image', 'expo-image-picker', 'expo-linking', 'expo-localization', 'expo-network',
  'expo-splash-screen', 'expo-status-bar', 'expo-audio', 'expo-video', 'expo-web-browser', '@expo/ui',
  'react-native-screens', 'react-native-safe-area-context', 'react-native-gesture-handler', 'react-native-reanimated',
  'react-native-worklets', 'react-native-svg', 'react-native-unistyles', 'react-native-mmkv', 'react-native-nitro-modules',
  'react-native-keyboard-controller', 'react-native-pager-view', 'react-native-device-info', 'react-native-edge-to-edge',
  '@react-native-async-storage/async-storage', '@react-native-community/datetimepicker', '@react-native-community/netinfo',
];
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
export function readManifest(dir) {
  for (const [name, kind] of [['prebuilt.json', 'prebuilt'], ['host-manifest.json', 'local']]) {
    const path = join(dir, name);
    if (existsSync(path)) return {path, kind, ...JSON.parse(readFileSync(path, 'utf8'))};
  }
  return null;
}
// The versions in a host that was built in a checkout without a manifest are not known here. scripts/build-native.sh writes host-manifest.json.
export function hostPackages(app) {
  const dir = hostDir(app), manifest = readManifest(dir);
  if (manifest?.packages) return manifest.packages;
  return usable(dir) ? {} : pinned.sets[setFor(app)].packages;
}
function readAppPackage(app) {
  const file = join(resolve(app), 'package.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
}
function staticFlagsOf(pkgId, libKey, app, own) {
  const pkg = installed(pkgId, app);
  if (!pkg) return null;
  const file = join(pkg.dir, 'src/featureFlags/staticFlags.json');
  const defaults = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const overrides = own[libKey]?.staticFeatureFlags ?? {};
  return {defaults, overrides, effective: {...defaults, ...overrides}};
}
export function featureFlagProblems(app, manifest = readManifest(hostDir(app))) {
  const own = readAppPackage(app);
  const declared = {...own.dependencies, ...own.devDependencies, ...own.peerDependencies};
  const found: import("./types.d.ts").FeatureFlagProblem[] = [];
  for (const [id, lib] of [['react-native-worklets', 'worklets'], ['react-native-reanimated', 'reanimated']] as const) {
    const flags = staticFlagsOf(id, lib, app, own);
    if (!flags) continue;
    const isDeclared = id in declared;
    const recorded = manifest?.staticFeatureFlags?.[lib];
    if (recorded) {
      for (const key of new Set([...Object.keys(recorded), ...Object.keys(flags.effective)])) {
        if (recorded[key] !== flags.effective[key]) found.push({id, lib, key, ours: recorded[key], theirs: flags.effective[key], declared: isDeclared});
      }
    } else if (manifest || !usable(hostDir(app))) {
      // Prebuilt hosts without recorded staticFeatureFlags use each library's defaults.
      for (const [key, theirs] of Object.entries(flags.overrides)) {
        if (flags.defaults[key] !== theirs) found.push({id, lib, key, ours: flags.defaults[key], theirs, declared: isDeclared});
      }
    }
  }
  return found;
}
export function resolveHost(app = '.'): import('./types.d.ts').HostInfo {
  const appRoot = resolve(app), set = setFor(appRoot), dir = hostDir(appRoot), isUsable = usable(dir);
  const problem = hostProblem(appRoot), manifest = readManifest(dir);
  const packages = manifest?.packages ?? (isUsable ? {} : pinned.sets[set].packages);
  const knownNative = Object.keys(pinned.sets[set].packages);
  const manifestPackages = manifest ? Object.fromEntries(knownNative.map(id => [id, packages[id] ?? null])) : packages;
  const problems = packageProblems(appRoot, manifestPackages);
  const flagProblems = featureFlagProblems(appRoot, manifest);
  const mismatchLines = [
    ...problems.filter(({declared, runs}) => declared && !runs).map(({id, ours, theirs}) =>
      ours ? `  ${id}: the app has ${theirs}, the host has ${ours}` : `  ${id}: the app has ${theirs}, the host was built without it`),
    ...flagProblems.filter(({declared}) => declared).map(({id, key, ours, theirs}) => `  ${id} staticFeatureFlags.${key}: the app has ${JSON.stringify(theirs)}, the host has ${JSON.stringify(ours)}`),
  ];
  return {
    appRoot, set, dir, tester: testerIn(dir), compiler: compilerIn(dir), usable: isUsable, problem, manifest,
    manifestKnown: !!manifest || !isUsable, packages, problems, flagProblems, mismatchLines, compatible: !mismatchLines.length,
  };
}
export function assertCompatible(info: import('./types.d.ts').HostInfo, {allowMismatch = !!process.env.PETASOS_ALLOW_MISMATCH}: {allowMismatch?: boolean} = {}) {
  if (info.compatible) return;
  const message = `The host has other versions or feature flags than the app, which can make the app crash. petasos doctor says more.\n${info.mismatchLines.join('\n')}\nSet PETASOS_ALLOW_MISMATCH=1 (or pass --allow-mismatch) to run anyway for investigation.`;
  if (allowMismatch) { console.error(message); return; }
  throw new Error(message);
}
export const mismatches = app => resolveHost(app).mismatchLines;
export function requireHost(app: string = '.', {checkCompatibility = false, allowMismatch}: import('./types.d.ts').RequireHostOptions = {}) {
  const info = resolveHost(app);
  if (info.problem) throw new Error(info.problem);
  if (checkCompatibility) assertCompatible(info, {allowMismatch});
  return info.dir;
}

export function systemProblem() {
  if (!Object.values(pinned.sets).some(({sha256}) => sha256[system])) return `There is no host for ${system}. petasos runs on macOS with Apple silicon, and on Linux with x64 or arm64.`;
  if (process.platform === 'linux') {
    const report = (process.report.getReport() as {header?: {glibcVersionRuntime?: string}});
    const glibc = report.header?.glibcVersionRuntime;
    if (!glibc) return 'The host needs glibc, and this Linux has another C library, as Alpine does. Use an image such as node:24-trixie or Ubuntu 24.04.';
    const [major, minor] = glibc.split('.').map(Number);
    if (major < 2 || (major === 2 && minor < 39)) return `The host needs glibc 2.39 or later, and this Linux has ${glibc}. Use Ubuntu 24.04, Debian 13 or later.`;
  } else if (Number(spawnSync('sw_vers', ['-productVersion'], {encoding: 'utf8'}).stdout?.split('.')[0]) < 14) return 'The host needs macOS 14 or later.';
}

// Not with require.resolve, because a package can hide its package.json via `exports`.
export function installed(id, app = '.') {
  for (let dir = resolve(app); ; dir = dirname(dir)) {
    const file = join(dir, 'node_modules', id, 'package.json');
    if (existsSync(file)) {
      const pkgDir = dirname(file);
      return {dir: realpathSync(pkgDir), linkDir: pkgDir, ...JSON.parse(readFileSync(file, 'utf8'))};
    }
    if (dir === dirname(dir)) return null;
  }
}
// Finds a local CLI binary in ancestor node_modules/.bin (works uniformly across npm, pnpm, yarn, bun and monorepos).
export function findBin(name, app = '.') {
  for (let dir = resolve(app); ; dir = dirname(dir)) {
    const bin = join(dir, 'node_modules', '.bin', name);
    try { accessSync(bin, constants.X_OK); return bin; } catch {}
    if (dir === dirname(dir)) return null;
  }
}
export function appVersions(app = '.') {
  const found = {};
  for (const id of TRACKED_PACKAGES) {
    const pkg = installed(id, app);
    if (pkg?.version) found[id] = pkg.version;
  }
  return found;
}
// Other versions whose JavaScript runs on the C++ in a host live in compat.json: only pairs or combinations that
// passed test/worklets.mjs and test/gestures.mjs on the published host, see CONTRIBUTING.md. A rule for patch releases
// would be wrong: Reanimated accepts every one when it starts, but 4.7.2 changed a function between its two halves and crashes on 4.7.1.
const tested = compat.packages ?? {};
const testedCombinations = compat.combinations ?? [];
function matchesCombination(hostPkgs, appPkgs) {
  return testedCombinations.some(entry =>
    Object.entries(entry.host ?? {}).every(([id, v]) => hostPkgs[id] === v) &&
    Object.entries(entry.app ?? {}).every(([id, v]) => appPkgs[id] === v));
}
// The C++ of these libraries is part of the host, so an app that has one needs the same version, or one that is tested. In a
// monorepo, one that the app does not declare may belong to another app.
export function packageProblems(app, packages: Record<string, string> = pinned.sets[setFor(app)].packages) {
  const file = join(resolve(app), 'package.json'), own = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const declared = {...own.dependencies, ...own.devDependencies, ...own.peerDependencies};
  const resolved = Object.fromEntries(Object.keys(packages).map(id => [id, installed(id, app)?.version]).filter(([, v]) => v));
  const comboRuns = matchesCombination(packages, resolved);
  return Object.entries(packages).map(([id, ours]) => ({id, ours, theirs: resolved[id], declared: id in declared})).filter(({ours, theirs}) => theirs && theirs !== ours)
    .map(found => ({...found, runs: comboRuns || (tested[found.id]?.[found.ours]?.includes(found.theirs) ?? false)}));
}
// Each set of versions has its own host. This is the one with the fewest differences, the first of them if several have as many.
function setFor(app) {
  const score = name => packageProblems(app, pinned.sets[name].packages).reduce((sum, {declared, runs}) => sum + (declared && !runs ? 100 : 1), 0);
  return Object.keys(pinned.sets).reduce((best, name) => (score(name) < score(best) ? name : best));
}

export async function fetchHost(log: (text: string) => void = () => {}, app: string = '.') {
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
    // curl follows the proxy settings of the environment across every Node version; fall back to Node fetch/fs when curl is absent.
    const download = async () => {
      try {
        await run('curl', ['-fsSL', '--retry', '2', '--connect-timeout', '20', '--speed-limit', '1000', '--speed-time', '30', '-o', archive, url]);
      } catch (error) {
        if ( (error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
        if (url.startsWith('file://')) {
          copyFileSync(fileURLToPath(url), archive);
          return;
        }
        const res = await fetch(url, {redirect: 'follow'});
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} ${res.statusText}`);
        await pipeline(Readable.fromWeb(res.body), createWriteStream(archive));
      }
    };
    await download().catch(error => {
      throw new Error(`The host could not be downloaded. ${error.stderr?.trim() || error.message}\n${url}\nWithout access to it, download the file on another computer, unpack it, and set PETASOS_RN to that directory.`);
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
