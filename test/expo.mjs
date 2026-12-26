import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'expo-'));
try {
  const bundle = join(dir, 'test.js');
  writeFileSync(bundle, `
    function check(value, message) {
      if (!value) throw new Error(message);
    }
    const events = [];
    class Source extends expo.EventEmitter {
      startObserving(name) { events.push('start ' + name); }
      stopObserving(name) { events.push('stop ' + name); }
    }
    const source = new Source();
    const a = source.addListener('x', n => events.push(n));
    const b = source.addListener('x', n => events.push(n * 2));
    source.emit('x', 1);
    a.remove();
    source.emit('x', 3);
    b.remove();
    b.remove();
    source.emit('x', 4);
    check(events.join() === 'start x,1,2,6,stop x', events.join());

    // SDK 58 lookup with neither legacy bridge nor TurboModule fallback installed.
    function requireOptionalNativeModule(name) {
      return expo.modules[name] ?? null;
    }
    check(requireOptionalNativeModule('Absent') === null, 'optional module');
    check(requireOptionalNativeModule('Absent') === null, 'repeat lookup');
    check(Array.isArray(expo.modules.ExpoFontLoader.getLoadedFonts()), 'sync fonts');
    let message = '';
    try { expo.modules.ExpoAsset.downloadAsync(); } catch (e) { message = e.message; }
    check(message.includes('ExpoAsset') && message.includes('downloadAsync'), 'missing method');
    const agent = expo.modules.ExponentConstants.getWebViewUserAgentAsync();
    check(agent instanceof Promise, 'async user agent');
    agent.then(value => {
      if (value.includes('Android')) expo.modules.AsyncCheckPassed;
    });
  `);
  const script = fileURLToPath(new URL('../scripts/boot.sh', import.meta.url));
  const output = execFileSync(script, [bundle], {encoding: 'utf8'});
  const report = JSON.parse(output.match(/^PETASOS_REPORT (.*)$/m)[1]);
  assert.deepEqual(report, {
    missingModules: ['Absent', 'Absent', 'AsyncCheckPassed'],
    unimplemented: ['ExpoAsset.downloadAsync'],
    simulated: ['ExpoFontLoader.getLoadedFonts', 'ExponentConstants.getWebViewUserAgentAsync']
  });
  console.log('PASS Expo events, optional lookup, sync/async calls, missing method and report');
} finally {
  rmSync(dir, {recursive: true});
}
