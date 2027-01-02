// Alert.alert() and DateTimePicker. What they should do was read from an iOS 27.2 simulator and an Android 16 emulator.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {requireHost, testerIn} from '../src/host.mts';

// `__run` calls native code as the libraries do. What native code answers ends up in the label of the view "log".
function fixture() {
  const m = nativeFabricUIManager;
  globalThis.RN$stopSurface = () => {};
  globalThis.RN$AppRegistry = {getAppKeys: () => ['main'], runApplication(_, {rootTag}) {
    let tag = 0;
    const node = (type, props) => {
      const f = {type, tag: 5, stateNode: {canonical: {currentProps: props, nativeTag: tag += 2}}};
      f.stateNode.node = m.createNode(tag, type, rootTag, {collapsable: false, ...props.style}, f);
      return f;
    };
    const log = node('RCTView', {testID: 'log', accessible: true, accessibilityLabel: '', style: {height: 20}}), views = [log];
    const zone = {timeZoneOffsetInMinutes: 540}, noon = Date.UTC(2026, 11, 27, 0, 30);
    if (__petasosConfig.platform === 'ios') {
      const picker = props => views.push(node('RNDateTimePicker', {date: noon, style: {}, ...zone, ...props}));
      picker({testID: 'compact'});
      views.push(node('RCTSinglelineTextInputView', {testID: 'input', accessible: true, style: {height: 30}}));
      picker({testID: 'inline', displayIOS: 'inline', minimumDate: noon - 7 * 864e5});
      picker({testID: 'wheels', mode: 'time', displayIOS: 'spinner', minuteInterval: 15});
    }
    views.forEach((f, i) => { f.sibling = views[i + 1]; });
    const commit = () => __REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot(1, {containerInfo: rootTag, current: {child: log}});
    const set = m.createChildSet(rootTag);
    for (const f of views) m.appendChildToSet(set, f.stateNode.node);
    m.completeRoot(rootTag, set);
    commit();
    const say = (...what) => { log.stateNode.canonical.currentProps.accessibilityLabel += JSON.stringify(what) + '\n'; commit(); };
    m.registerEventHandler((f, type, payload) => {
      if (type === 'topChange') say(new Date(payload.timestamp).toISOString());
      if (type === 'topPickerDismiss') say('dismissed');
    });
    globalThis.__run = (kind, options) => nativeRuntimeScheduler.unstable_scheduleCallback(1, () => {
      const module = name => __turboModuleProxy(name);
      if (kind === 'wrap') return say(...__petasos.lines(options.text, 16, 400, 1).lines);
      if (kind === 'ios') module('AlertManager').alertWithArgs(options, (...a) => say(...a));
      else if (kind === 'android') module('DialogManagerAndroid').showAlert(options, say, (...a) => say(...a));
      else if (kind === 'close') module('RNCDatePicker').dismiss().then(was => say('was open', was));
      else module(kind).open({value: noon, display: 'default', ...zone, ...options}).then(a => say(a.action, ...a.timestamp == null ? [] : [new Date(a.timestamp).toISOString(), a.utcOffset]));
    });
  }};
}

const dir = mkdtempSync(join(tmpdir(), 'dialogs-'));
async function start(platform) {
  const js = join(dir, 'app.js'), bundle = join(dir, 'app.hbc');
  writeFileSync(js, `(${fixture})();`);
  execFileSync(process.execPath, ['src/pack.mts', platform, js, bundle]);
  const child = spawn(testerIn(requireHost()), ['--bundlePath', bundle, '--interactive', '--minLogLevel', 'error'], {
    stdio: ['pipe', 'pipe', 'inherit'],
    timeout: 30000,
    env: {...process.env, PETASOS_CLOCK: '2026-12-27T00:30:00Z'},
  });
  const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
  async function raw(name, arg = {}, before = '') {
    const source = `${before}$$petasos(${JSON.stringify(name)}, ${JSON.stringify(arg)})`;
    child.stdin.write(`${Buffer.byteLength(source)}\n${source}`);
    for (;;) {
      const {value, done} = await lines.next();
      assert.ok(!done, 'host exited at ' + name);
      const reply = value.startsWith('{') && JSON.parse(value);
      if (reply?.type === 'lc') return reply;
    }
  }
  const call = async (...a) => { const reply = await raw(...a); assert.ok(reply.ok, reply.error); return reply.value; };
  const walk = n => [n, ...n.children.flatMap(walk)];
  let said = 0;
  const app = {
    raw, call, close: () => child.stdin.end(),
    nodes: async () => walk((await call('observe', {advance: 32})).root).slice(1),
    names: async () => (await app.nodes()).map(n => n.name ?? n.text ?? n.value).filter(Boolean),
    async find(what, n = 0) {
      const all = await app.nodes(), found = all.filter(n => [n.testId, n.name, n.text].includes(what)).at(n);
      return found ?? assert.fail(`no "${what}" in ${all.map(n => n.name ?? n.text ?? n.value)}`);
    },
    tap: async (what, n) => call('perform', {id: (await app.find(what, n)).id, kind: 'tap'}),
    run: (kind, options) => call('advance', {ms: 32}, `__run(${JSON.stringify(kind)}, ${JSON.stringify(options ?? {})});`),
    // What native code told the app since the last time.
    async said() {
      const all = (await app.find('log')).name?.trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) ?? [], fresh = all.slice(said);
      said = all.length;
      return fresh;
    },
  };
  await call('launch');
  return app;
}
const refused = (reply, code, error) => { assert.equal(reply.code, code); assert.match(reply.error, error); };

try {
  let app = await start('ios');
  await app.run('wrap', {text: 'か\u3099e\u0301👩🏽‍💻'});
  assert.deepEqual(await app.said(), [['か\u3099', 'e\u0301', '👩🏽‍💻']]);
  await app.run('ios', {title: 'Delete item?', message: 'This cannot be undone.', buttons: [{0: 'Delete'}, {1: 'Cancel'}], cancelButtonKey: '1', destructiveButtonKey: '0'});
  // The app cannot be seen or touched behind an alert. The button that cancels is on the left.
  assert.deepEqual(await app.names(), ['Delete item?', 'This cannot be undone.', 'Cancel', 'Delete']);
  refused(await app.raw('perform', {id: '2', kind: 'tap'}), 'NOT_ACTIONABLE', /covers the app/);
  refused(await app.raw('back'), 'NOT_ACTIONABLE', /no way back/);
  await app.call('tapAt', {x: 5, y: 5});
  await app.tap('Delete');
  assert.deepEqual(await app.said(), [['0']]);
  await app.run('ios', {title: 'Three', buttons: [{0: 'Later'}, {1: 'Cancel'}, {2: 'OK'}], cancelButtonKey: '1'});
  assert.deepEqual(await app.names(), ['Three', 'Later', 'OK', 'Cancel']);
  await app.tap('OK');
  assert.deepEqual(await app.said(), [['2']]);

  // The keyboard hides behind an alert and comes back after it. The field keeps the focus.
  const keyboard = async () => (await app.call('observe', {advance: 500})).keyboardVisible;
  await app.tap('input');
  assert.equal(await keyboard(), true);
  await app.run('ios', {title: 'Saved', buttons: [{0: 'OK'}]});
  assert.equal(await keyboard(), false);
  await app.tap('OK');
  assert.deepEqual(await app.said(), [['0']]);
  assert.equal(await keyboard(), true);
  await app.call('dismissKeyboard');
  assert.equal(await keyboard(), false);

  // The calendar tells the app each day that is tapped, and that it was closed.
  assert.equal((await app.find('Date Picker')).value, 'Dec 27, 2026');
  await app.tap('Date Picker');
  await app.tap('Next Month', -1);
  await app.tap('Thursday, January 7');
  assert.deepEqual(await app.said(), [['2027-01-07T00:30:00.000Z']]);
  await app.tap('Show year picker', -1);
  const month = (await app.nodes()).findLast(n => n.value === 'January');
  await app.call('tapAt', {x: month.rect.x + 40, y: month.rect.y + month.rect.height / 2 - 32});
  assert.deepEqual(await app.said(), [['2027-12-07T00:30:00.000Z']]); // the wheels go round on their own
  await app.tap('dismiss popup');
  assert.deepEqual(await app.said(), [['dismissed']]);

  assert.equal((await app.find('Previous Month')).states.disabled, true);
  assert.equal((await app.find('Saturday, December 19')).states.disabled, true);
  const dec28 = (await app.names()).find(n => n.endsWith('Monday, December 28')) ?? 'Monday, December 28';
  await app.tap(dec28);
  assert.deepEqual(await app.said(), [['2026-12-28T00:30:00.000Z']]);
  assert.equal((await app.find(dec28)).states.selected, true);

  const wheel = async value => (await app.nodes()).find(n => n.value === value).rect, below = r => ({x: r.x + r.width / 2, y: r.y + r.height / 2 + 32});
  await app.call('tapAt', below(await wheel('30 minutes')));
  await app.call('tapAt', below(await wheel('AM')));
  assert.deepEqual(await app.said(), [['2026-12-27T00:45:00.000Z'], ['2026-12-27T12:45:00.000Z']]);
  const from = below(await wheel('PM'));
  refused(await app.raw('swipe', {from, to: {...from, y: from.y - 60}}), 'UNSUPPORTED', /Tap the row above or below/);
  app.close();
  console.log('PASS dialogs on ios');

  app = await start('android');
  await app.run('android', {title: 'Delete item?', message: 'Sure?', buttonNegative: 'Cancel', buttonPositive: 'Delete', cancelable: false});
  assert.deepEqual(await app.names(), ['Delete item?', 'Sure?', 'CANCEL', 'DELETE']);
  await app.call('back');
  await app.call('tapAt', {x: 5, y: 5});
  assert.equal((await app.find('android:id/button1')).name, 'DELETE');
  await app.tap('DELETE');
  assert.deepEqual(await app.said(), [['buttonClicked', -1]]);
  await app.run('android', {title: 'Saved', buttonPositive: 'OK', cancelable: true});
  await app.call('back');
  assert.deepEqual(await app.said(), [['dismissed']]);

  await app.run('RNCDatePicker', {minimumDate: Date.UTC(2026, 11, 20)});
  assert.equal((await app.find('19 December 2026')).states.disabled, true);
  assert.ok(!(await app.names()).includes('Previous month'));
  await app.tap('Next month');
  assert.equal((await app.find('android:id/date_picker_header_date')).text, 'Sun, Dec 27'); // until a day is tapped
  await app.tap('07 January 2027');
  await app.tap('android:id/date_picker_header_year');
  await app.call('swipe', {from: {x: 200, y: 600}, to: {x: 200, y: 400}});
  await app.tap('2032');
  assert.equal((await app.find('android:id/date_picker_header_date')).text, 'Wed, Jan 7');
  await app.tap('OK');
  assert.deepEqual(await app.said(), [['dateSetAction', '2032-01-07T00:30:00.000Z', 540]]);
  await app.run('RNCDatePicker', {dialogButtons: {neutral: {label: 'Clear'}}});
  await app.tap('CLEAR');
  await app.run('RNCDatePicker');
  await app.run('close');
  assert.deepEqual((await app.said()).sort(), [['dismissedAction'], ['neutralButtonAction'], ['was open', true]]);

  await app.run('RNCTimePicker');
  await app.tap('PM');
  await app.tap('2');
  await app.tap('45');
  await app.tap('OK');
  await app.run('RNCTimePicker', {is24Hour: true});
  await app.tap('00');
  await app.tap('OK');
  await app.run('RNCDatePicker', {display: 'spinner'});
  for (const row of ['28', '29', '30', '31', '01', '2028']) await app.tap(row);
  await app.tap('OK');
  assert.deepEqual(await app.said(), [['timeSetAction', '2026-12-27T05:45:00.000Z', 540], ['timeSetAction', '2026-12-26T15:30:00.000Z', 540], ['dateSetAction', '2028-01-01T00:30:00.000Z', 540]]);
  app.close();
  console.log('PASS dialogs on android');
} finally { rmSync(dir, {recursive: true}); }
