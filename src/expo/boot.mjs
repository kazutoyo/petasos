import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const [bundle, offset] = process.argv.slice(2);
const rn = process.env.PETASOS_RN || fileURLToPath(new URL('../../.rn', import.meta.url));
const tester = resolve(rn, 'private/react-native-fantom/build/tester-opt/fantom_tester');
const query = 'nativeLoggingHook("PETASOS_REPORT "+JSON.stringify(globalThis.__petasos.expo),1)';
const {stdout, stderr, status, error, signal} = spawnSync(tester,
  ['--bundlePath', bundle, '--interactive', '--minLogLevel', 'warning'],
  {encoding: 'utf8', timeout: 55000, killSignal: 'SIGKILL', input: query.length + '\n' + query});

const errors = stderr.split('[onJsError called]:').slice(1);
const fatal = errors.find(e => e.includes('.isFatal 1'));
if (fatal) {
  console.log(fatal.match(/\.message = "(.*)/)?.[1].replace(/"$/, '') || fatal.slice(0, 300));
  let count = 0;
  for (const [, name, line, column] of fatal.matchAll(/\.methodName = "(.*?)", .lineNumber = (\d+), .column = (\d+)/g)) {
    if (['metroRequire', 'loadModuleImplementation', 'guardedLoadModule'].includes(name)) continue;
    console.log('  at', name, line > +offset ? 'bundle:' + (line - offset) + ':' + column : 'prelude:' + line);
    if (++count === 6) break;
  }
}
const missing = [...stderr.matchAll(/Failed to load TurboModule: (\S+)/g)].map(m => m[1]);
console.log('Missing TurboModules', [...new Set(missing)].join(', ') || 'none');
const row = stdout.split('\n').find(l => l.startsWith('{') && l.includes('PETASOS_REPORT '));
if (row) console.log(JSON.parse(row).message);
if (error || status !== 0 || !row) console.error(error || signal || 'Host failed', stderr.slice(-600));
if (fatal || status !== 0 || !row) process.exitCode = 1;
