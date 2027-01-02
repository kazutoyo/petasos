#!/usr/bin/env node
// The petasos command.
import {existsSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fetchHost, installed, isTestedReactNative, pinned, resolveHost, system, systemProblem, testedReactNativeVersions} from './host.mts';
import {packageRoot} from './package-paths.mts';
import {resolveModules} from './resolve-modules.mts';

const usage = `usage: petasos <command>

  serve [open options] [--session name] [--output full|diff|interactive|none] [--contracts <file.json>]
                           keep the app open in this terminal and print a semantic snapshot
  diff snapshot [-i] [--json] [--session name]
                           show changes since serve, snapshot or the last diff
  snapshot [-i] [--json]   inspect the running app (-i for controls only)
  find <selector>          match @eN, label, --label <label>, --id <testID> or --role <role> [--name <label>]
  wait <selector> [--hidden|--enabled] [--timeout ms] | wait --idle
  scroll [container] up|down|left|right|until <selector>
  swipe <x1> <y1> <x2> <y2> [--duration ms]
                           swipe between logical points in the viewport (default duration 300 ms)
  back                     go back and print the new snapshot
  keyboard dismiss         dismiss the software keyboard
  key Enter|Backspace      send a key to the focused input
  screenshot [path.png] [--json]
                           save a screenshot (default petasos/build/session.png)
  press <selector>         use --diff on actions or serve --output diff for changes only
  tap <selector>           tap a control and print the new snapshot
  fill <selector> <value> | fill <selector> --value <value> [--session name]
                           replace input text and print the new snapshot; --value keeps flag-like text literal
  advance <ms>             advance virtual time and print the new snapshot
  reload                   restart this session with freshly bundled code
  close                    stop the session for this app
  inspect <selector>       show bounds, visibility and React ancestry for a control
  explain <selector>       explain why a control can or cannot receive a tap
  profile start|stop       measure render commit evidence in the running session
  logs [--json]            print warnings and errors from the running session
  network list|offline|reset|delay <ms>|fail <status> [--json]
                           inspect or control session network traffic
  native calls|missing|coverage|contracts [--json]
                           inspect native module use, mock coverage and contract verification
  clock [status]|freeze|resume|set <iso|ms>|skip <duration> [--json]
                           inspect or control the wall clock
  record|replay|export|forms|fill-form|batch ...
                           record and reuse interaction flows when the flows module is present
  mcp [--session name]     attach an MCP client to an already running session
                           Session commands also accept a trailing --session <name>.
  init                     in the directory of an app: write petasos/, open the app once, and draft mocks for the native
                           modules that petasos lacks. Keeps files that exist
  open [link] [--semantic | -i] [--fill <target> <value>] [--tap <target>] [--platform ios|android] [--device <preset|json>] [--color-scheme light|dark] [--clock <iso|ms>] [--initial-props <json>] [--modules <spec>] [--json] [--allow-mismatch]
                           bundle the app, open it, optionally run repeatable --fill/--tap actions in order, print what is on screen, and save a screenshot
  verify [link] [--config <path>] [--device <preset|json>] [--font-scale <n>] [--color-scheme light|dark] [--flow <path>] [--reachable <selector>] [--scroll-container <selector>] [--max-scrolls <n>] [--settle-ms <ms>] [--timeout <ms>] [--concurrency <n>] [--clock <iso|ms>] [--initial-props <json>] [--modules <spec>] [--allow-mismatch] [--artifacts-dir <dir>] [--json]
                           verify a screen and optional flow across isolated devices and fontScale values
  build [--platform ios|android] [--modules <spec>] [--optimize] [--allow-mismatch]
                           bundle and pack the app into petasos/build, for tests. e2e does this itself
  doctor [app directory] [--json]
                           check whether petasos can run the app on this computer. Downloads nothing
  fetch [app directory]    download the compiled host, about 60 MB, and print where it is
  pack <ios|android> <bundle.js> <out.hbc> [--app=<directory>] [--assets=<directory>] [--modules=<spec>] [--optimize] [--allow-mismatch] [mocks.js ...]
                           put petasos in front of an app bundle and compile it. --optimize takes about six times as
                           long and makes long test runs about a fifth faster
  draft <app directory> [module ...]
                           draft mocks for native modules from their source
  verify-contracts <expected.json> <actual.json>
                           compare device-recorded native module contracts against petasos mock answers
  --version, -v, version   print the installed petasos version`;

const script = (load: () => Promise<unknown>, args: string[]) => { process.argv.splice(2, Infinity, ...args); return load(); };
const usageError = (message: string) => Object.assign(new Error(message), {exitCode: 2});
const commands = {
  doctor(...args) {
    const json = args.includes('--json');
    const positional = args.filter(a => a !== '--json');
    const unknown = positional.find(a => a.startsWith('-'));
    if (unknown) throw usageError(`There is no option ${unknown}`);
    const app = positional[0] ?? '.';
    const file = join(resolve(app), 'package.json');
    if (!existsSync(file)) throw new Error(`${file} does not exist. Give the directory of the app.`);
    const problems: string[] = [];
    const say = (good, text, fix) => { if (!json) console.log(`${good ? 'ok  ' : 'FAIL'}  ${text}`); if (!good) problems.push(fix); };
    const [major, minor] = process.versions.node.split('.').map(Number), wrong = systemProblem();
    const nodeOk = major > 24 || (major === 24 && minor >= 8) || (major === 22 && minor >= 23);
    say(nodeOk, `Node ${process.versions.node}`, 'Use Node 22.23 or later, or 24.8 or later.');
    say(!wrong, system, wrong);
    const reactNative = installed('react-native', app);
    const reactNativeTested = reactNative ? isTestedReactNative(reactNative.version) : false;
    say(reactNative, `React Native ${reactNative?.version ?? ''}`, `react-native is not installed for ${file}. Install the packages of the app first. In a monorepo, give the directory of the app.`);
    if (reactNative && !reactNativeTested && !json && testedReactNativeVersions.length) {
      console.log(`note  React Native ${reactNative.version} is outside the tested versions (${testedReactNativeVersions.join(', ')}). It may still work, or you may hit version differences.`);
    }
    const info = resolveHost(app);
    if (process.env.PETASOS_RN && info.problem) say(false, 'the host in PETASOS_RN', info.problem);
    else if (!info.problem && !info.manifestKnown) {
      if (!json) console.log(`ok    a host that was built in ${info.dir}. Its libraries are not compared here. scripts/build-native.sh there does it`);
    } else {
      say(info.compatible, 'versions of the libraries with C++', `The host has other versions or feature flags than the app:\n${info.mismatchLines.join('\n')}\n` +
        'Do not change the app for it. Build a host for this app instead: https://github.com/kazutoyo/petasos/blob/main/CONTRIBUTING.md#build-the-host-yourself\n' +
        'For quick exploration only, pass --allow-mismatch or set PETASOS_ALLOW_MISMATCH=1.');
      if (!json) {
        for (const {id, ours, theirs, declared, runs} of info.problems) if (runs) console.log(`note  ${id} ${theirs} runs on the C++ of ${ours} here. The tests of petasos pass with this pair, but a phone has the C++ of ${theirs}`);
        // In a monorepo it may belong to another app.
        else if (!declared) console.log(`note  ${id} ${theirs} is installed, but not in the package.json of the app. If the app uses it, it needs a host with that version instead of ${ours}`);
        for (const {id, key, ours, theirs, declared} of info.flagProblems) if (!declared) console.log(`note  ${id} staticFeatureFlags.${key} is ${JSON.stringify(theirs)}, not ${JSON.stringify(ours)}, and ${id} is not in the package.json of the app.`);
        if (!info.problem) console.log(`ok    the host is in ${info.dir}`); else console.log(`      the host is not downloaded yet. petasos fetch does it (${pinned.tag})`);
      }
    }
    let modulesInfo: {mode: string, ids: string[], expoPrelude: boolean, error?: string};
    try {
      const resolvedModules = resolveModules({appDir: app});
      modulesInfo = {mode: resolvedModules.mode, ids: resolvedModules.ids, expoPrelude: resolvedModules.expoPrelude};
      if (!json) {
        console.log(`ok    modules (${resolvedModules.mode}): ${resolvedModules.ids.length ? resolvedModules.ids.join(', ') : 'core only'}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      modulesInfo = {mode: 'invalid', ids: [], expoPrelude: false, error: message};
      say(false, 'modules', message);
    }
    if (!json && process.platform === 'linux') console.log('      On Linux only the android platform is accurate, because the fonts of iOS come with macOS.');
    if (json) {
      console.log(JSON.stringify({
        ok: problems.length === 0,
        node: {version: process.versions.node, ok: nodeOk},
        system: {name: system, ok: !wrong, problem: wrong ?? null},
        reactNative: reactNative ? {version: reactNative.version, dir: reactNative.dir, tested: reactNativeTested, testedVersions: testedReactNativeVersions} : null,
        modules: modulesInfo,
        host: {
          set: info.set,
          dir: info.dir,
          usable: info.usable,
          compatible: info.compatible,
          manifestKnown: info.manifestKnown,
          problem: info.problem ?? null,
          mismatchLines: info.mismatchLines,
          tag: pinned.tag,
        },
        problems,
      }, null, 2));
    } else if (problems.length) {
      console.log('\n' + problems.join('\n'));
    }
    if (problems.length) process.exitCode = 1;
  },
  init: async (...args) => (await import('./project.mts')).init(...args),
  build: async (...args) => (await import('./project.mts')).build(...args),
  serve: async (...args) => (await import('./project.mts')).startSession(...args),
  open: async (...args) => (await import('./project.mts')).open(...args),
  verify: async (...args) => (await import('./verify.mts')).verify(...args),
  async fetch(app = '.') { console.log(await fetchHost(text => console.error(text), app)); },
  pack: (...args) => script(() => import('./pack.mts'), args),
  draft: (...args) => script(() => import('./draft.mts'), args),
  async 'verify-contracts'(...args) {
    const json = args.includes('--json');
    const [expectedPath, actualPath, extra] = args.filter(a => a !== '--json');
    if (!expectedPath || !actualPath || extra) throw usageError('usage: petasos verify-contracts <expected.json> <actual.json> [--json]');
    const {compareContracts, parseContracts} = await import('./contract.mts');
    const expected = parseContracts(JSON.parse(readFileSync(resolve(expectedPath), 'utf8'))).entries;
    const actual = parseContracts(JSON.parse(readFileSync(resolve(actualPath), 'utf8'))).entries;
    const result = compareContracts(expected, actual);
    if (json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.ok) {
      console.log(`ok  ${result.checked} contract(s) matched`);
    } else {
      console.error(`FAIL  ${result.mismatches.length} contract mismatch(es) across ${result.checked} checked:`);
      for (const m of result.mismatches) {
        console.error(`  - ${m.module}.${m.method} (${m.path}): ${m.kind} — expected ${m.expected}, got ${m.actual}`);
      }
    }
    if (!result.ok) process.exitCode = 1;
  },
};

const sessionCommands = new Set([
  'wait', 'find', 'scroll', 'swipe', 'back', 'keyboard', 'key', 'screenshot', 'diff', 'snapshot', 'tap', 'press', 'fill', 'advance', 'reload', 'close',
  'inspect', 'explain', 'profile', 'logs', 'network', 'native', 'clock',
  'record', 'replay', 'export', 'forms', 'fill-form', 'batch',
]);

const [name, ...args] = process.argv.slice(2);
if (!name || ['help', '--help', '-h'].includes(name)) console.log(usage);
else if (['--version', '-v', 'version'].includes(name)) {
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  console.log(pkg.version);
}
else if (name === 'mcp') {
  try {
    const [{findProject}, {mcp}, {send}, {parseSessionOption}] = await Promise.all([
      import('./project.mts'), import('./session-mcp.mts'), import('./session.mts'), import('./session-actions.mts'),
    ]);
    const {session, rest} = parseSessionOption(args);
    if (rest.length) throw usageError('usage: petasos mcp [--session name]');
    const project = findProject(process.cwd());
    await mcp((command, commandArgs) => send(project, command, commandArgs, session));
  } catch (error) {
    console.error('petasos: ' + (error instanceof Error ? error.message : String(error)));
    process.exitCode = typeof (error as {exitCode?: unknown})?.exitCode === 'number' ? (error as {exitCode: number}).exitCode : 1;
  }
}
else if (sessionCommands.has(name)) {
  try {
    const {findProject} = await import('./project.mts');
    await (await import('./session.mts')).client(findProject(process.cwd()), name, args);
  } catch (error) { console.error('petasos: ' + (error instanceof Error ? error.message : String(error))); process.exitCode = 1; }
}
else if (!Object.hasOwn(commands, name)) { console.error(`petasos: there is no command ${name}\n\n${usage}`); process.exitCode = 2; }
else await Promise.resolve().then(() => commands[name](...args)).catch(error => {
  console.error('petasos: ' + error.message);
  process.exitCode = typeof error?.exitCode === 'number' ? error.exitCode : 1;
});
