#!/usr/bin/env node
// The petasos command.
import {existsSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fetchHost, installed, pinned, resolveHost, system, systemProblem} from './host.mjs';

const usage = `usage: petasos <command>

  init                     in the directory of an app: write petasos/, open the app once, and draft mocks for the native
                           modules that petasos lacks. Keeps files that exist
  open [link] [--platform ios|android] [--allow-mismatch]
                           bundle the app, open it, print what is on screen, and save a screenshot
  build [--platform ios|android] [--optimize] [--allow-mismatch]
                           bundle and pack the app into petasos/build, for tests. e2e does this itself
  doctor [app directory]   check whether petasos can run the app on this computer. Downloads nothing
  fetch [app directory]    download the compiled host, about 60 MB, and print where it is
  pack <ios|android> <bundle.js> <out.hbc> [--app=<directory>] [--assets=<directory>] [--optimize] [--allow-mismatch] [mocks.js ...]
                           put petasos in front of an app bundle and compile it. --optimize takes about six times as
                           long and makes long test runs about a fifth faster
  draft <app directory> [module ...]
                           draft mocks for native modules from their source`;

const script = (name, args) => { process.argv.splice(2, Infinity, ...args); return import(`./${name}.mjs`); };
const commands = {
  doctor(app = '.') {
    const file = join(resolve(app), 'package.json');
    if (!existsSync(file)) throw new Error(`${file} does not exist. Give the directory of the app.`);
    const problems = [];
    const say = (good, text, fix) => { console.log(`${good ? 'ok  ' : 'FAIL'}  ${text}`); if (!good) problems.push(fix); };
    const [major, minor] = process.versions.node.split('.').map(Number), wrong = systemProblem();
    say(major > 24 || (major === 24 && minor >= 8) || (major === 22 && minor >= 23), `Node ${process.versions.node}`, 'Use Node 22.23 or later, or 24.8 or later.');
    say(!wrong, system, wrong);
    const reactNative = installed('react-native', app);
    say(reactNative, `React Native ${reactNative?.version ?? ''}`, `react-native is not installed for ${file}. Install the packages of the app first. In a monorepo, give the directory of the app.`);
    const info = resolveHost(app);
    if (process.env.PETASOS_RN && info.problem) say(false, 'the host in PETASOS_RN', info.problem);
    else if (!info.problem && !info.manifestKnown) console.log(`ok    a host that was built in ${info.dir}. Its libraries are not compared here. scripts/build-native.sh there does it`);
    else {
      say(info.compatible, 'versions of the libraries with C++', `The host has other versions or feature flags than the app:\n${info.mismatchLines.join('\n')}\n` +
        'Do not change the app for it. Build a host for this app instead: https://github.com/kazutoyo/petasos/blob/main/CONTRIBUTING.md#build-the-host-yourself');
      for (const {id, ours, theirs, declared, runs} of info.problems) if (runs) console.log(`note  ${id} ${theirs} runs on the C++ of ${ours} here. The tests of petasos pass with this pair, but a phone has the C++ of ${theirs}`);
      // In a monorepo it may belong to another app.
      else if (!declared) console.log(`note  ${id} ${theirs} is installed, but not in the package.json of the app. If the app uses it, it needs a host with that version instead of ${ours}`);
      for (const {id, key, ours, theirs, declared} of info.flagProblems) if (!declared) console.log(`note  ${id} staticFeatureFlags.${key} is ${JSON.stringify(theirs)}, not ${JSON.stringify(ours)}, and ${id} is not in the package.json of the app.`);
      if (!info.problem) console.log(`ok    the host is in ${info.dir}`); else console.log(`      the host is not downloaded yet. petasos fetch does it (${pinned.tag})`);
    }
    if (process.platform === 'linux') console.log('      On Linux only the android platform is accurate, because the fonts of iOS come with macOS.');
    if (problems.length) { console.log('\n' + problems.join('\n')); process.exitCode = 1; }
  },
  init: async (...args) => (await import('./project.mjs')).init(...args),
  build: async (...args) => (await import('./project.mjs')).build(...args),
  open: async (...args) => (await import('./project.mjs')).open(...args),
  async fetch(app = '.') { console.log(await fetchHost(text => console.error(text), app)); },
  pack: (...args) => script('pack', args),
  draft: (...args) => script('draft', args),
};

const [name, ...args] = process.argv.slice(2);
if (!name || ['help', '--help', '-h'].includes(name)) console.log(usage);
else if (!Object.hasOwn(commands, name)) { console.error(`petasos: there is no command ${name}\n\n${usage}`); process.exitCode = 2; }
else await Promise.resolve().then(() => commands[name](...args)).catch(error => { console.error('petasos: ' + error.message); process.exitCode = 1; });
