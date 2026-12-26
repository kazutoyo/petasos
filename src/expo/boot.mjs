import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const [bundle, offset, mode] = process.argv.slice(2);
const rn = process.env.PETASOS_RN || fileURLToPath(new URL('../../.rn', import.meta.url));
const tester = resolve(rn, 'private/react-native-fantom/build/tester-opt/fantom_tester');
const query = 'nativeLoggingHook("PETASOS_REPORT "+JSON.stringify(globalThis.__petasos.expo),1)';
function render(fontDir) {
  const F = nativeModuleProxy.NativeFantomCxx;
  for (const suffix of ['', '-Bold', '-Oblique', '-BoldOblique']) {
    F.registerFont(fontDir + '/DejaVuSans' + suffix + '.ttf');
  }
  const keys = RN$AppRegistry.getAppKeys();
  const key = keys.includes('main') ? 'main' : keys.find(k => k !== 'LogBox');
  if (!key) throw Error('No application registered');
  const tag = F.startSurface(411.43, 923.43, 2.625, 1, 0, 0);
  // Run inside a scheduler task so Hermes drains React's microtasks.
  nativeRuntimeScheduler.unstable_scheduleCallback(nativeRuntimeScheduler.unstable_NormalPriority, () => {
    RN$AppRegistry.runApplication(key, {rootTag: tag, initialProps: {}, fabric: true});
  });
  F.flushMessageQueue();
  for (let i = 0; i < 120; i++) {
    F.produceFramesForDuration(16);
    F.advanceTimers(16);
    F.flushMessageQueue();
  }
  nativeLoggingHook('PETASOS_TREE ' + F.getRenderedOutput(tag, {
    includeRoot: false, includeLayoutMetrics: true
  }), 1);
}

const fonts = resolve(rn, 'node_modules/dejavu-fonts-ttf/ttf');
const frames = mode === '--render' ? [`(${render})(${JSON.stringify(fonts)})`, query] : [query];
const input = frames.map(frame => Buffer.byteLength(frame) + '\n' + frame).join('');
const {stdout, stderr, status, error, signal} = spawnSync(tester,
  ['--bundlePath', bundle, '--interactive', '--minLogLevel', 'warning'],
  {encoding: 'utf8', timeout: 55000, killSignal: 'SIGKILL', input, maxBuffer: 16 * 1024 * 1024});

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

if (mode === '--render') {
  const tree = stdout.split('\n').find(line => line.startsWith('{') && line.includes('PETASOS_TREE '));
  if (tree) console.log(JSON.parse(tree).message);
  else if (!fatal) {
    console.error(stdout.split('\n').find(line => line.includes('repl-error')) || 'No rendered output');
    process.exitCode = 1;
  }
}
