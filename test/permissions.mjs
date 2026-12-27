// The permissions that a test sets, and the dialogs that it answers.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Asks for the permissions in the link, one after another, and puts the answers into the report.
function app() {
  const m = expo.modules, ios = __petasosConfig.platform === 'ios';
  const picker = m.ExponentImagePicker, location = m.ExpoLocation;
  const get = {camera: () => picker.getCameraPermissionsAsync(), location: () => location.getForegroundPermissionsAsync()};
  const ask = {camera: () => picker.requestCameraPermissionsAsync(), photos: () => picker.requestMediaLibraryPermissionsAsync(),
    location: () => location.requestForegroundPermissionsAsync(), always: () => location.requestBackgroundPermissionsAsync()};
  const say = text => expo.modules[text];
  const text = (name, s) => `${name} ${s.status}${s.canAskAgain ? '' : ' for good'}`;
  globalThis.RN$AppRegistry = {getAppKeys: () => ['main'], async runApplication() {
    for (const name in get) say('at start ' + text(name, await get[name]()));
    globalThis.__ask = names => nativeRuntimeScheduler.unstable_scheduleCallback(1, () => { names.forEach(name => ask[name]().then(s => say(text(name, s)))); });
  }};
}

const tester = join(process.env.PETASOS_RN ?? '.rn', 'private/react-native-fantom/build/tester-opt/fantom_tester');
const dir = mkdtempSync(join(tmpdir(), 'permissions-'));
try {
  for (const platform of ['ios', 'android']) {
    const js = join(dir, 'app.js'), packed = join(dir, 'app.hbc'), ios = platform === 'ios';
    writeFileSync(js, `(${app})()`);
    execFileSync(process.execPath, ['src/pack.mjs', platform, js, packed]);
    // Returns what the app saw and the replies to the commands. A list of names lets the app ask for them.
    function run(files, permissions, ...steps) {
      const commands = [['launch', {permissions}], ...steps, ['report']];
      const input = commands.map(c => {
        const code = Array.isArray(c[0]) ? `__ask(${JSON.stringify(c[0])});$$petasos("advance", {"ms": 100})` : `$$petasos(${JSON.stringify(c[0])}, ${JSON.stringify(c[1] ?? {})})`;
        return `${Buffer.byteLength(code)}\n${code}`;
      }).join('');
      const output = execFileSync(tester, ['--bundlePath', packed, '--interactive', '--minLogLevel', 'error'],
        {env: {...process.env, PETASOS_FILES_DIR: join(dir, platform, files)}, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'ignore']});
      const replies = output.split('\n').filter(l => l.includes('"type":"lc"')).map(l => JSON.parse(l));
      assert.equal(replies.length, commands.length, output);
      return {saw: replies.at(-1).value.expo.missingModules, replies: replies.slice(1, -1)};
    }
    const ok = r => assert.deepEqual(r.replies.filter(x => !x.ok), []);
    const accept = ['alert', {action: 'accept'}], dismiss = ['alert', {action: 'dismiss'}];
    const start = (camera, location) => [`at start camera ${camera}`, `at start location ${location}`];

    // Without a word from the test, a request is refused at once, and there is no dialog to answer.
    let r = run('none', undefined, [['camera']], accept);
    assert.deepEqual(r.saw, [...start('undetermined', 'undetermined'), 'camera denied' + (ios ? ' for good' : '')]);
    assert.match(r.replies[1].error, /no permission dialog is open/);

    ok(r = run('grant', {camera: 'grant'}, [['camera']]));
    assert.deepEqual(r.saw, [...start('granted', 'undetermined'), 'camera granted']);

    // iOS records a refusal. Android asks again after a tool has revoked a permission.
    ok(r = run('deny', {camera: 'deny'}, [['camera']], ...ios ? [] : [dismiss, [['camera']], dismiss, [['camera']]]));
    assert.deepEqual(r.saw, ios ? [...start('denied for good', 'undetermined'), 'camera denied for good']
      : [...start('undetermined', 'undetermined'), 'camera denied', 'camera denied for good', 'camera denied for good']);

    // The dialog keeps the app waiting and covers it. Two requests for the same permission share one dialog.
    r = run('ask', {camera: 'reset', location: 'reset'}, [['camera', 'camera', 'location']], ['tapAt', {x: 1, y: 1}], accept, dismiss, ['tapAt', {x: 1, y: 1}]);
    assert.deepEqual(r.saw, [...start('undetermined', 'undetermined'), 'camera granted', 'camera granted', 'location denied' + (ios ? ' for good' : '')]);
    assert.equal(r.replies[1].code, 'NOT_ACTIONABLE');
    assert.match(r.replies[1].error, /dialog for camera covers the app/);
    assert.deepEqual(r.replies.map(x => x.ok), [true, false, true, true, true]);
    // The answers survive a restart, and so does the wish to answer the next dialog.
    ok(r = run('ask', undefined, [['always']], ...ios ? [] : [dismiss]));
    assert.deepEqual(r.saw.slice(0, 2), start('granted', 'denied' + (ios ? ' for good' : '')));
    console.log('PASS permissions on ' + platform);
  }
} finally { rmSync(dir, {recursive: true}); }
