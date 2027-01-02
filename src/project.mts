// petasos init, build and open: the files that an app needs, its bundle, and what petasos lacks for it.
import {sourceDir} from './package-paths.mts';
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {availableParallelism} from 'node:os';
import {basename, dirname, join, relative, resolve, sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {appVersions, assertCompatible, fetchHost, pinned, resolveHost} from './host.mts';
import {parseContracts} from './contract.mts';
import {discoverAppFonts} from './app-fonts.mts';
import {mergeDeviceEnvs, parseDeviceEnv, resolveClockOption, resolveDeviceOption} from './device.mts';
import {createOpenActionsFile, parseOpenArgs, selectFinalScreenshot} from './open-actions.mts';
import {resolveModules} from './resolve-modules.mts';
import {acquireSessionOwnership, outputMode, RELOAD_EXIT_CODE, SESSION_ALREADY_RUNNING, sessionBuildPath, sessionName, sessionRunFlags, sessionSocketActive} from './session-lifecycle.mts';

const src = import.meta.dirname;
const scriptExtension = import.meta.filename.endsWith('.mts') ? '.mts' : '.mjs';
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
function options(args: string[], flags: string[] = [], values: string[] = []) {
  const found: {rest: string[], [key: string]: any} = {rest: []};
  for (let i = 0; i < args.length; i++) {
    const [name, inline] = args[i].split(/=(.*)/s);
    if (flags.includes(name)) found[name.slice(2)] = true;
    else if (values.includes(name)) { found[name.slice(2)] = inline ?? args[++i]; if (!found[name.slice(2)]) throw new Error(`${name} needs a value`); }
    else if (name.startsWith('-')) throw new Error(`There is no option ${name}`);
    else found.rest.push(args[i]);
  }
  return found;
}
/** The directory with the app's bundle.sh, network.mts and mocks.js (or mocks/): petasos/ or .petasos/ in the app, or `from` itself. */
export function findProject(from) {
  const hasMocks = d => existsSync(join(d, 'mocks.js')) || existsSync(join(d, 'mocks'));
  const found = [from, join(from, 'petasos'), join(from, '.petasos')].find(d => existsSync(join(d, 'bundle.sh')) && hasMocks(d));
  if (!found) throw new Error(`petasos is not set up in ${from}. Go to the directory of the app, or run there: npx petasos init`);
  return found;
}
/** Ordered list of app mock files: mocks.js followed by sorted *.js files inside mocks/. */
export function mockFilesOf(project) {
  const list: string[] = [];
  const main = join(project, 'mocks.js');
  if (existsSync(main)) list.push(main);
  const dir = join(project, 'mocks');
  if (existsSync(dir)) {
    const extra = readdirSync(dir, {recursive: true, withFileTypes: true})
      .filter(f => f.isFile() && f.name.endsWith('.js'))
      .map(f => join(f.parentPath, f.name))
      .sort();
    list.push(...extra);
  }
  return list;
}
export const defaultPlatform = process.platform === 'darwin' ? 'ios' : 'android';
/** Deterministic bundle path for a platform and optional explicit module selection (isolates multi-target e2e runs). */
export function bundlePathOf(project, platform, modulesSpec) {
  if (modulesSpec === undefined) return join(project, 'build', platform + '.hbc');
  const resolved = resolveModules({appDir: dirname(project), modulesSpec});
  const tag = createHash('sha256').update(resolved.ids.join(',') || 'core').digest('hex').slice(0, 8);
  return join(project, 'build', `${platform}-${tag}.hbc`);
}
/** How the app's requests are answered: by the function in network.mts, or not at all. */
export async function networkOf(project) {
  const file = join(project, 'network.mts');
  if (!existsSync(file)) return 'none';
  const {network, websocket} = await import(pathToFileURL(file).href);
  if (network === 'device' || network === 'none') return network;
  if (network === undefined && websocket !== undefined) return 'none';
  if (typeof network !== 'function') throw new Error(`${file} does not export a function with the name network`);
  return network;
}
export async function websocketOf(project) {
  const file = join(project, 'network.mts');
  if (!existsSync(file)) return 'none';
  const {websocket = 'none'} = await import(pathToFileURL(file).href);
  if (typeof websocket !== 'function' && websocket !== 'none' && websocket !== 'device') throw Error('Invalid websocket configuration');
  return websocket;
}
function platformOf({platform = defaultPlatform}: {platform?: string}) {
  if (!['ios', 'android'].includes(platform)) throw new Error('--platform is ios or android');
  return platform;
}
const child = (command: string, args: string[], {quiet, ...more}: {quiet?: boolean, cwd?: string, env?: NodeJS.ProcessEnv, stdio?: import('node:child_process').StdioOptions} = {}) => new Promise<{code: number, out: string, stdout: string}>((done, fail) => {
  const p = spawn(command, args, {stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit', ...more});
  let out = '', stdout = '';
  p.stdout?.on('data', data => { out += data; stdout += data; });
  p.stderr?.on('data', data => out += data);
  p.on('error', fail).on('close', (code, signal) => done({code: code ?? 1, out, stdout}));
});
const seconds = start => `${((performance.now() - start) / 1000).toFixed(1)} s`;
async function host(app: string, {allowMismatch, quiet}: {allowMismatch?: boolean, quiet?: boolean} = {}) {
  let info = resolveHost(app);
  if (info.problem && !process.env.PETASOS_RN) {
    await fetchHost(quiet ? console.error : console.log, app);
    info = resolveHost(app);
  }
  if (info.problem) throw new Error(info.problem);
  assertCompatible(info, {allowMismatch});
  return info;
}
export async function prepareProjectHost(app: string, opts: {allowMismatch?: boolean, quiet?: boolean} = {}) {
  return host(app, opts);
}

// Metro runs unless told not to, because only Metro knows whether the app has changed. It is quick when little has. The bundle is only
// packed again when it, a mock, embedded assets, host or petasos is another one.
async function bundle(project: string, platform: string, hostInfo: import('./types.d.ts').HostInfo, {optimize, bundled, allowMismatch, quiet, modules, outPath}: {optimize?: boolean, bundled?: boolean, allowMismatch?: boolean, quiet?: boolean, modules?: string, outPath?: string} = {}) {
  const app = dirname(project);
  const resolvedModules = resolveModules({appDir: app, modulesSpec: modules});
  const out = join(project, 'build');
  const hbc = outPath ? resolve(outPath) : join(out, platform + '.hbc');
  mkdirSync(out, {recursive: true});
  mkdirSync(dirname(hbc), {recursive: true});
  // One cache stamp per canonical output path (independent of platform, symlinks, case aliases, or explicit --out),
  // while keeping all intermediates strictly under petasos/build/.
  const canonicalOut = realpathSync.native(out);
  const canonicalHbc = existsSync(hbc) ? realpathSync.native(hbc) : join(realpathSync.native(dirname(hbc)), basename(hbc));
  const defaultIos = join(canonicalOut, 'ios.hbc'), defaultAndroid = join(canonicalOut, 'android.hbc');
  const slot = canonicalHbc === defaultIos ? 'ios' : canonicalHbc === defaultAndroid ? 'android' : `out-${createHash('sha256').update(canonicalHbc).digest('hex').slice(0, 12)}`;
  const js = join(out, `${slot}.js`), stamp = join(out, `${slot}.key`), assets = join(out, `assets-${slot}`);
  let start = performance.now();
  const times: string[] = [], mocks = mockFilesOf(project);
  if (!bundled) {
    rmSync(js, {force: true}); // so that a bundle.sh that writes somewhere else is noticed
    rmSync(`${js}.map`, {force: true}); // so that a stale map from an earlier bundle is never reused
    const metro = await child('bash', [join(project, 'bundle.sh'), platform, js, assets], {quiet: true, cwd: app});
    if (metro.code || !existsSync(js)) throw new Error(`The app could not be bundled for ${platform} with ${relative(app, join(project, 'bundle.sh'))}:\n${metro.out.trim().split('\n').filter(l => !/^ +at /.test(l)).slice(-40).join('\n')}`);
    times.push(`bundled in ${seconds(start)}`);
  }
  start = performance.now();
  const files = d => readdirSync(d, {recursive: true, withFileTypes: true}).filter(f => f.isFile()).map(f => join(f.parentPath, f.name)).sort();
  const assetFiles = existsSync(assets) ? files(assets) : [];
  const appFonts = discoverAppFonts(app,  (platform as 'ios' | 'android'));
  const compilerStat = statSync(hostInfo.compiler);
  const hash = createHash('sha256').update(JSON.stringify([
    platform, hostInfo.dir, pinned.tag, hostInfo.manifest, compilerStat.size, compilerStat.mtimeMs, !!optimize, appVersions(app), resolvedModules.ids, resolvedModules.expoPrelude, assetFiles, appFonts.entries,
  ]));
  const embeddedAssets = platform === 'android' ? assetFiles.filter(f => /\/drawable[^/]*\/.*\.xml$/.test(f.replaceAll('\\', '/'))) : [];
  const mapFile = `${js}.map`;
  for (const file of [js, ...(existsSync(mapFile) ? [mapFile] : []), ...mocks, ...embeddedAssets, ...files(src), ...(src === sourceDir ? [] : files(sourceDir))]) hash.update(file).update(readFileSync(file));
  const key = hash.digest('hex');
  const hashFile = file => createHash('sha256').update(readFileSync(file)).digest('hex');
  const cacheHit = existsSync(hbc) && existsSync(stamp) && readFileSync(stamp, 'utf8') === `${key}\n${hashFile(hbc)}`;
  if (!cacheHit) {
    rmSync(stamp, {force: true});
    const modulesArg = resolvedModules.ids.length ? resolvedModules.ids.join(',') : 'core';
    const args = [
      join(src, 'pack' + scriptExtension), platform, js, hbc, '--app=' + app, '--modules=' + modulesArg,
      ...(existsSync(assets) ? ['--assets=' + assets] : []),
      ...(optimize ? ['--optimize'] : []),
      ...(allowMismatch ? ['--allow-mismatch'] : []),
      ...mocks,
    ];
    const packed = await child(process.execPath, args, {quiet: true});
    if (packed.code) throw new Error(`petasos could not pack the bundle for ${platform}:\n${packed.out.trim().slice(-3000)}`);
    writeFileSync(stamp, `${key}\n${hashFile(hbc)}`);
    times.push(`packed in ${seconds(start)}`);
  }
  if (times.length) (quiet ? console.error : console.log)(`${platform}: ${times.join(', ')}`);
  return hbc;
}
export async function prepareProjectBundle(project: string, platform: string, hostInfo: import('./types.d.ts').HostInfo, opts: {optimize?: boolean, bundled?: boolean, allowMismatch?: boolean, quiet?: boolean, modules?: string, outPath?: string} = {}) {
  return bundle(project, platform, hostInfo, opts);
}
export async function build(...args) {
  const {rest, optimize, 'allow-mismatch': allowMismatch, modules, out: outPath, ...found} = options(args, ['--optimize', '--allow-mismatch'], ['--platform', '--modules', '--out']), project = findProject(process.cwd());
  if (rest.length) throw new Error(`petasos build does not take ${rest[0]}`);
  const platforms = found.platform ? [platformOf(found)] : process.platform === 'darwin' ? ['ios', 'android'] : ['android'];
  if (outPath && platforms.length > 1) throw new Error('--out requires --platform');
  const hostInfo = await host(dirname(project), {allowMismatch});
  if (availableParallelism() > 4) await Promise.all(platforms.map(p => bundle(project, p, hostInfo, {optimize, allowMismatch, modules, outPath})));
  else for (const p of platforms) await bundle(project, p, hostInfo, {optimize, allowMismatch, modules, outPath}); // two Metros need twice the memory
}

// Opens the app, and goes on where a test would fail.
async function explore(project: string, platform: string, tester: string, link: string = '', {deviceEnv, clock, initialProps, serve, session = 'default', output = 'full', contracts, semantic, interactive, json, bundlePath, actions = []}: {deviceEnv?: Record<string, any>, clock?: string, initialProps?: Record<string, unknown>, serve?: boolean, session?: string, output?: string, contracts?: string, semantic?: boolean, interactive?: boolean, json?: boolean, bundlePath?: string, actions?: import('./open-actions.mts').OpenAction[]} = {}) {
  const shots = join(project, 'build/shots'), picture = join(project, 'build', platform + '.png');
  if (!serve) for (const old of [shots, picture]) rmSync(old, {recursive: true, force: true});
  const actionHandoff = actions.length ? createOpenActionsFile(actions) : null;
  try {
    const env: NodeJS.ProcessEnv = {...process.env, PETASOS_PROJECT: project, PETASOS_LINK: link};
    delete env.PETASOS_OPEN_ACTIONS_FILE;
    delete env.PETASOS_CONTRACTS;
    if (deviceEnv && Object.keys(deviceEnv).length) env.PETASOS_DEVICE = JSON.stringify(deviceEnv);
    if (clock !== undefined) env.PETASOS_CLOCK = clock;
    if (initialProps !== undefined) env.PETASOS_INITIAL_PROPS = JSON.stringify(initialProps);
    if (contracts !== undefined) env.PETASOS_CONTRACTS = contracts;
    if (actionHandoff) env.PETASOS_OPEN_ACTIONS_FILE = actionHandoff.file;
    const runner = [join(src, 'run' + scriptExtension), tester, bundlePath ?? join(project, 'build', platform + '.hbc'), join(src, 'open' + scriptExtension), '--quiet'];
    if (interactive) runner.push('--interactive');
    if (serve) {
      runner.push(...sessionRunFlags(session, output));
      const {code} = await child(process.execPath, [...runner, '--serve', ...(json ? ['--json'] : [])], {env, stdio: ['ignore', 'inherit', 'inherit', 'ipc']});
      return {failed: !!code, code, out: '', picture};
    }
    if (semantic || interactive) runner.push('--semantic');
    const {out, code} = await child(process.execPath, [...runner, '--shots=' + shots], {quiet: true, env});
    const lines = out.split('\n');
    const parseReport = candidate => {
      if (!candidate) return undefined;
      try { return JSON.parse(candidate); } catch { return undefined; }
    };
    const parsed = parseReport(lines.findLast(l => l.startsWith('{"__petasosReport":true,')))
      ?? parseReport(lines.findLast(l => l.startsWith('{"unsupported"')));
    const last = existsSync(shots) ? selectFinalScreenshot(readdirSync(shots)) : undefined;
    if (last) renameSync(join(shots, last), picture);
    rmSync(shots, {recursive: true, force: true});
    if (parsed) delete parsed.__petasosReport;
    return {out, picture, ...parsed, failed: !!code || !parsed, code};
  } finally {
    actionHandoff?.cleanup();
  }
}
function summarizeLog(message) {
  const parts = String(message).split('\n').map(s => s.trim()).filter(Boolean);
  if (!parts.length) return '';
  const summary = parts[0].endsWith(':') && parts[1] ? `${parts[0]} ${parts[1]}` : parts[0];
  return summary.slice(0, 300);
}
function tell(project, platform, {out, picture, unsupported = [], empty = [], omissions = [], unanswered = [], logs = [], logsDropped = 0, unhandledRejections = [], semanticTree, failed}: {out: string, picture: string, unsupported?: string[], empty?: string[], omissions?: string[], unanswered?: string[], logs?: {level: string, message: string}[], logsDropped?: number, unhandledRejections?: unknown[], semanticTree?: unknown, failed: boolean}, {json = false, hasActions = false} = {}) {
  const app = dirname(project);
  const screenLines = out.split('\n').filter(l => l && !l.startsWith('{'));
  if (json) {
    console.log(JSON.stringify({
      ok: !failed && !unsupported.length,
      platform,
      failed,
      screenshot: existsSync(picture) ? relative(app, picture) : null,
      unsupported,
      empty,
      omissions,
      unanswered,
      logs,
      ...(logsDropped && {logsDropped}),
      unhandledRejections,
      screen: screenLines,
      semanticTree,
    }, null, 2));
    return !failed && !unsupported.length;
  }
  console.log(`\nWhat is on the ${platform} screen:\n`);
  console.log(screenLines.slice(0, semanticTree ? undefined : 60).map(l => '  ' + l).join('\n'));
  if (failed) console.log(hasActions ? '\nThe open actions did not finish. The reason is above.' : '\nThe app did not open. The reason is above.');
  if (existsSync(picture)) console.log(`\nScreenshot: ${relative(app, picture)}`);
  if (logs.length) {
    const total = logs.length + logsDropped;
    console.log(`\nConsole warnings/errors (${total}):\n${logs.slice(0, 20).map(l => `  [${l.level}] ${summarizeLog(l.message)}`).join('\n')}`);
    if (total > 20) console.log(`  ... and ${total - 20} more`);
  }
  if (unanswered.length) console.log(`\nThese requests failed, because ${relative(app, join(project, 'network.mts'))} has no answer for them:\n${unanswered.map(u => '  ' + u.replace('Network request failed: ', '').slice(0, 300)).join('\n')}`);
  if (empty.length) console.log(`\nAccepted as empty boxes: ${empty.join(', ')}`);
  if (omissions.length) console.log(`\nParts of supported libraries that petasos does not reproduce:\n${omissions.map(u => '  ' + u).join('\n')}`);
  if (unsupported.length) console.log(`\nThe app used this, and petasos has no mock for it. The screen may differ from a phone, and tests fail, until ${relative(app, join(project, 'mocks.js'))} has one:\n${unsupported.map(u => '  ' + u).join('\n')}`);
  return !failed && !unsupported.length;
}
export const open = (...args) => launch(false, args);
export const startSession = (...args) => launch(true, args);
async function launch(serve, args) {
  const {rest: [link, more], actions, output, session: requestedSession, contracts: contractsPath, semantic, interactive, 'allow-mismatch': allowMismatch, json, device, 'color-scheme': colorScheme, clock, 'initial-props': initialPropsRaw, modules, ...found} = parseOpenArgs(args);
  if (!serve && requestedSession !== undefined) throw new Error('--session is only valid with serve');
  if (!serve && output !== undefined) throw new Error('--output is only valid with serve');
  if (!serve && contractsPath !== undefined) throw new Error('--contracts is only valid with serve');
  const session = sessionName(requestedSession);
  const mode = serve ? outputMode(output) : undefined;
  let contractsFile;
  if (contractsPath !== undefined) {
    contractsFile = resolve(process.cwd(), contractsPath);
    if (!existsSync(contractsFile)) throw new Error(`Contract file does not exist: ${contractsFile}`);
    let parsed;
    try { parsed = JSON.parse(readFileSync(contractsFile, 'utf8')); } catch (e) {
      throw new Error(`Invalid contract JSON in ${contractsFile}: ${e instanceof Error ? e.message : String(e)}`);
    }
    parseContracts(parsed);
  }
  if (more || (link && !/^[a-z][a-z0-9+.-]*:/i.test(link))) {
    throw new Error('usage: petasos open [link, such as myapp://settings] [--fill <target> <value>] [--tap <target>] [--platform ios|android] [--device <preset|json>] [--color-scheme light|dark] [--clock <iso|ms>] [--initial-props <json>] [--modules <spec>] [--json] [--allow-mismatch]');
  }
  let initialProps;
  if (initialPropsRaw !== undefined) {
    try { initialProps = JSON.parse(initialPropsRaw); } catch (e) { throw new Error(`Invalid --initial-props JSON: ${e instanceof Error ? e.message : String(e)}`); }
    if (!initialProps || typeof initialProps !== 'object' || Array.isArray(initialProps)) {
      throw new Error('--initial-props must be a JSON object');
    }
  }
  const project = findProject(process.cwd());
  const inheritedDevice = parseDeviceEnv(process.env.PETASOS_DEVICE);
  const explicitDevice = (device !== undefined || colorScheme !== undefined)
    ? resolveDeviceOption(device, {platform: found.platform ?  (platformOf(found) as 'ios' | 'android') : undefined, colorScheme})
    : undefined;
  const platform = platformOf({platform: found.platform ?? explicitDevice?.platform ?? defaultPlatform});
  const deviceEnv = explicitDevice ? mergeDeviceEnvs(inheritedDevice, explicitDevice, {platform}) : undefined;
  const normalizedClock = resolveClockOption(clock);
  // Reserve the logical session before any bundling or child launch. In particular, a duplicate serve must never reach
  // the runner's initial --fill/--tap actions merely because the Unix socket is only bound after app startup.
  const ownership = serve ? acquireSessionOwnership(project, session) : null;
  try {
    // A parent killed before its runner finished closing can leave a live socket briefly after ownership recovery.
    // Never bundle or run initial actions for that replacement while the old server is still accepting connections.
    if (serve && await sessionSocketActive(project, session)) throw new Error(SESSION_ALREADY_RUNNING);
    const hostInfo = await host(dirname(project), {allowMismatch});
    const bundlePath = serve ? sessionBuildPath(project, platform, session) : undefined;
    let reloaded = false;
    let result: any;
    for (;;) {
      await bundle(project, platform, hostInfo, {allowMismatch, quiet: !!json, modules, outPath: bundlePath});
      const launchActions = reloaded ? [] : actions;
      result = await explore(project, platform, hostInfo.tester, link, {
        deviceEnv, clock: normalizedClock, initialProps, actions: launchActions, serve, session, output: mode, contracts: contractsFile, semantic, interactive, json, bundlePath,
      });
      if (!serve || result.code !== RELOAD_EXIT_CODE) break;
      reloaded = true;
    }
    if (serve ? result.failed : !tell(project, platform, result, {json: !!json, hasActions: actions.length > 0})) process.exitCode = 1;
  } finally {
    ownership?.release();
  }
}

const templates = {
  '.gitignore': () => '/build\n',
  'bundle.sh': ({expo}) => `#!/bin/bash
# Bundles the app for petasos, which runs this in the directory of the app. Set the app's test environment here if it has one.
# usage: bundle.sh <ios|android> <out.js> <assets directory>
set -euo pipefail
run_cli() {
  local bin=$1 dir=$PWD; shift
  while true; do
    if [ -x "$dir/node_modules/.bin/$bin" ]; then exec "$dir/node_modules/.bin/$bin" "$@"; fi
    [ "$dir" != "/" ] || break
    dir=$(dirname "$dir")
  done
  exec npx --no-install "$bin" "$@"
}
${expo ? `entry=$(node -e "require('expo/scripts/resolveAppEntry')" "$PWD" "$1" absolute | tail -1)` : 'entry=index.js; [ ! -f "index.$1.js" ] || entry=index.$1.js'}
run_cli ${expo ? 'expo export:embed' : 'react-native bundle'} --platform "$1" --dev false --minify false \\
  --entry-file "$entry" --bundle-output "$2" --assets-dest "$3" --sourcemap-output "$2.map"
`,
  'network.mts': () => `// Answers the app's requests. Nothing here reaches a server. A request without an answer fails.
export function network(request: Request) {
  const { pathname } = new URL(request.url)
  if (pathname === '/v1/example') return Response.json({ id: 1, name: 'Alex' })
}
`,
  'mocks.js': () => `// The JavaScript half of native modules that petasos does not have. It runs before the app.
// Every function that is only a comment makes a test fail that uses it. Read the native source at the line it names, and add
// what it answers on a phone where the app was just installed. Never guess: a wrong answer makes tests pass that should not.
// https://github.com/kazutoyo/petasos/blob/main/skills/petasos/SKILL.md#write-a-mock
`,
};
export async function init(...args) {
  if (args.length) throw new Error('petasos init takes no options. Run it in the directory of the app');
  // An install inside .petasos keeps everything there.
  const app = process.cwd(), project = join(app, src.startsWith(join(app, '.petasos') + sep) || existsSync(join(app, '.petasos/bundle.sh')) ? '.petasos' : 'petasos');
  const doctor = spawnSync(process.execPath, [join(src, 'cli' + scriptExtension), 'doctor'], {stdio: 'inherit'});
  if (doctor.status) { process.exitCode = 1; return; }
  const {dependencies, devDependencies} = readJson(join(app, 'package.json')), expo = 'expo' in {...dependencies, ...devDependencies};
  mkdirSync(project, {recursive: true});
  console.log();
  for (const [file, text] of Object.entries(templates)) {
    const path = join(project, file), exists = existsSync(path);
    console.log(`${exists ? 'kept ' : 'wrote'} ${relative(app, path)}`);
    if (!exists) writeFileSync(path, text({expo}));
  }
  console.log();
  const hostInfo = await host(app);
  const platform = defaultPlatform, mocks = join(project, 'mocks.js'), drafted = new Set;
  let found;
  // An app often stops at the first module that it lacks, so look again after drafting it.
  for (let round = 0; round < 10; round++) {
    await bundle(project, platform, hostInfo, {bundled: round > 0}); // only the mocks changed
    found = await explore(project, platform, hostInfo.tester);
    const names = (found.unsupported ?? []).filter(u => u.startsWith('native module ')).map(u => u.slice(14)).filter(n => !drafted.has(n));
    if (!names.length) break;
    names.forEach(n => drafted.add(n));
    const draft = await child(process.execPath, [join(src, 'draft' + scriptExtension), app, ...names], {quiet: true});
    if (!draft.stdout.trimEnd().endsWith('})();')) { console.log(`\nNo drafts for ${names.join(', ')}:\n${draft.out.trim().slice(-2000)}`); break; } // it stopped halfway
    appendFileSync(mocks, '\n' + draft.stdout);
    console.log(`drafted ${names.join(', ')} in ${relative(app, mocks)}`);
  }
  tell(project, platform, found);
  if (found.failed) process.exitCode = 1;
  console.log(`\nNext: npx petasos open   (after a change, or with a link such as myapp://settings)\nTo run tests: https://github.com/kazutoyo/petasos/blob/main/adapters/e2e/README.md`);
}
