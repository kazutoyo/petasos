#!/usr/bin/env node
// The petasos command.
import {existsSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fetchHost, hostDir, hostProblem, installed, packageProblems, pinned, system, systemProblem} from './host.mjs';

const usage = `usage: petasos <command>

  init                     in the directory of an app: write the files for tests, open the app once, and draft stand-ins
                           for the native modules that petasos lacks. Keeps files that exist
  run [--target ios|android] [--no-build] [--optimize] [test files and options of e2e]
                           bundle the app and run its tests
  report [--target ios|android]
                           bundle the app, open it once, and print its screen and what petasos lacks
  doctor [app directory]   check whether petasos can test the app on this computer. Downloads nothing
  fetch                    download the compiled host, about 60 MB, and print where it is
  pack <ios|android> <bundle.js> <out.hbc> [--assets=<directory>] [--optimize] [stand-ins.js ...]
                           put petasos in front of an app bundle and compile it. --optimize takes about six times as
                           long and makes long test runs about a fifth faster
  draft <app directory> [module ...]
                           draft stand-ins for native modules from their source`;

const script = (name, args) => { process.argv.splice(2, Infinity, ...args); return import(`./${name}.mjs`); };
const commands = {
  doctor(app = '.') {
    const file = join(resolve(app), 'package.json');
    if (!existsSync(file)) throw new Error(`${file} does not exist. Give the directory of the app.`);
    const own = JSON.parse(readFileSync(file, 'utf8')), problems = [], declared = {...own.dependencies, ...own.devDependencies, ...own.peerDependencies};
    const say = (good, text, fix) => { console.log(`${good ? 'ok  ' : 'FAIL'}  ${text}`); if (!good) problems.push(fix); };
    const [major, minor] = process.versions.node.split('.').map(Number), wrong = systemProblem();
    say(major > 24 || (major === 24 && minor >= 8) || (major === 22 && minor >= 23), `Node ${process.versions.node}`, 'Use Node 22.23 or later, or 24.8 or later.');
    say(!wrong, system, wrong);
    const reactNative = installed('react-native', app);
    say(reactNative, `React Native ${reactNative?.version ?? ''}`, `react-native is not installed for ${file}. Install the packages of the app first. In a monorepo, give the directory of the app.`);
    const missing = hostProblem(), local = join(hostDir(), 'prebuilt.json');
    if (process.env.PETASOS_RN && missing) say(false, 'the host in PETASOS_RN', missing);
    else if (!missing && !existsSync(local)) console.log(`ok    a host that was built in ${hostDir()}. Its libraries are not compared here. scripts/build-native.sh there does it`);
    else {
      const all = packageProblems(app, existsSync(local) ? JSON.parse(readFileSync(local, 'utf8')).packages : undefined), different = all.filter(({id}) => id in declared);
      say(!different.length, 'versions of the libraries with C++', `The host has other versions than the app:\n${different.map(({id, ours, theirs}) => `  ${id}: the app has ${theirs}, the host has ${ours}`).join('\n')}\n` +
        'Do not change the app for it. Build a host for this app instead: https://github.com/kazutoyo/petasos/blob/main/engine/README.md#other-library-versions');
      // In a monorepo it may belong to another app.
      for (const {id, ours, theirs} of all.filter(({id}) => !(id in declared))) console.log(`note  ${id} ${theirs} is installed, but not in the package.json of the app. If the app uses it, it needs a host with that version instead of ${ours}`);
      if (!missing) console.log(`ok    the host is in ${hostDir()}`); else console.log(`      the host is not downloaded yet. petasos fetch does it (${pinned.tag})`);
    }
    if (process.platform === 'linux') console.log('      On Linux only the android platform is accurate, because the fonts of iOS come with macOS.');
    if (problems.length) { console.log('\n' + problems.join('\n')); process.exitCode = 1; }
  },
  init: async (...args) => (await import('./project.mjs')).init(...args),
  run: async (...args) => (await import('./project.mjs')).run(...args),
  report: async (...args) => (await import('./project.mjs')).report(...args),
  async fetch() { console.log(await fetchHost(text => console.error(text))); },
  pack: (...args) => script('pack', args),
  draft: (...args) => script('draft', args),
};

const [name, ...args] = process.argv.slice(2);
if (!name || ['help', '--help', '-h'].includes(name)) console.log(usage);
else if (!Object.hasOwn(commands, name)) { console.error(`petasos: there is no command ${name}\n\n${usage}`); process.exitCode = 2; }
else await Promise.resolve().then(() => commands[name](...args)).catch(error => { console.error('petasos: ' + error.message); process.exitCode = 1; });
