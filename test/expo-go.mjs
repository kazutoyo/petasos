import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {answer} from '../src/network.mts';

async function checkSQLite(restarted) {
  const sqlite = expo.modules.ExpoSQLite;
  const db = new sqlite.NativeDatabase('test.db', {});
  await db.initAsync();
  const equal = (a, b) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw Error(JSON.stringify({a, b}));
  };
  const statement = () => new sqlite.NativeStatement();
  if (!restarted) {
    await db.execAsync('CREATE TABLE t (name TEXT UNIQUE, data BLOB); PRAGMA user_version = 2;');
    const insert = await db.prepareAsync(statement(), 'INSERT INTO t VALUES (?, ?)');
    const result = await insert.runAsync(db, {0: '東京'}, {1: new Uint8Array([0, 255])}, true);
    equal([result.lastInsertRowId, result.changes], [1, 1]);
    equal(await insert.stepAsync(db), null);
    await insert.runAsync(db, {0: 'B', 1: null}, {}, true);
    await insert.finalizeAsync(db);
    await db.execAsync("BEGIN; INSERT INTO t VALUES ('C', NULL); ROLLBACK;");
  }
  const query = await db.prepareAsync(statement(), 'SELECT name, data FROM t WHERE rowid >= $id ORDER BY rowid');
  const run = id => query.runAsync(db, {$id: id}, {}, false);
  const first = (await run(1)).firstRowValues;
  equal(await query.getColumnNamesAsync(), ['name', 'data']);
  equal([first[0], Array.from(first[1])], ['東京', [0, 255]]);
  equal(await query.getAllAsync(db), [['B', null]]);
  equal((await run(3)).firstRowValues, null);
  equal((await run(2)).firstRowValues, ['B', null]);
  await query.resetAsync(db);
  equal(await query.stepAsync(db), ['B', null]);
  await query.finalizeAsync(db);
  await db.closeAsync();
  if (restarted) await sqlite.deleteDatabaseAsync('test.db');
}

async function check(restarted) {
  const m = expo.modules, ios = __petasosConfig.platform === 'ios';
  function equal(value, expected) {
    if (JSON.stringify(value) !== JSON.stringify(expected)) throw Error(JSON.stringify({value, expected}));
  }
  async function fails(call, code) {
    try { await call(); } catch (e) { if (!e.code) throw e; equal(e.code, code); return; }
    throw Error('Expected ' + code);
  }
  const store = __turboModuleProxy('RNCAsyncStorage');
  const call = (method, ...args) => new Promise((resolve, reject) => store[method](...args, (error, value) => error ? reject(error) : resolve(value)));
  function appStore() {
    nativeModuleProxy.NitroModules.install();
    const factory = NitroModulesProxy.createHybridObject('MMKVFactory');
    factory.initializeMMKV(NitroModulesProxy.createHybridObject('MMKVPlatformContext').getBaseDirectory());
    return factory.createMMKV({id: 'app'});
  }
  const app = restarted && appStore();
  const proxy = globalThis.NitroModulesProxy;
  const saved = new m.FileSystem.FileSystemFile(m.FileSystem.documentDirectory + 'copy');
  equal(saved.exists, restarted);
  equal(globalThis.NitroModulesProxy, proxy);
  if (restarted) {
    equal(proxy === NitroModulesProxy, true);
    equal(NitroModulesProxy.hasHybridObject('NitroFetch'), true);
  }
  equal(m.ExpoSecureStore.getValueWithKeySync('saved', {}), restarted ? 'secret' : null);
  equal(await call('multiGet', ['saved']), [['saved', restarted ? 'value' : null]]);
  equal(await m.ExpoOnsideModule.checkInstallationFromOnsideAsync(), null);
  equal(await m.ExpoIap.initConnection(), false);
  equal(await m.ExpoIap.endConnection(), true);
  if (ios) {
    const core = __petasos.hybrids.CoreModule();
    equal(core.isHealthDataAvailable(), false);
    equal(await core.isHealthDataAvailableAsync(), false);
    equal(typeof __petasos.hybrids.CategoryTypeModule().saveCategorySample.bind, 'function');
  }
  const picker = m.ExponentImagePicker;
  equal((await picker.getCameraPermissionsAsync()).status, restarted ? 'denied' : 'undetermined');
  if (restarted) {
    equal(app.getString('saved'), 'app value');
    equal([...saved.bytesSync()], [1, 255]);
    equal((await m.ExpoLocation.getForegroundPermissionsAsync()).status, 'denied');
    return;
  }
  equal(await call('multiGet', ['k']), [['k', null]]);
  await call('multiSet', [['k', '{"a":{"b":1}}']]);
  await call('multiMerge', [['k', '{"a":{"c":2}}']]);
  equal(await call('multiGet', ['k']), [['k', '{"a":{"b":1,"c":2}}']]);
  await call('multiRemove', ['k']);
  equal(await call('multiGet', ['k']), [['k', null]]);
  appStore().set('saved', 'app value');
  equal(NitroModulesProxy.hasHybridObject('NitroFetch'), true);
  await call('multiSet', [['k', 'value']]);
  await call('clear');
  equal(await call('getAllKeys'), []);

  const secure = m.ExpoSecureStore;
  equal(secure.getValueWithKeySync('k', {}), null);
  await secure.setValueWithKeyAsync('', 'k', {});
  equal(secure.getValueWithKeySync('k', {}), '');
  equal(await secure.getValueWithKeyAsync('k', {keychainService: 'other'}), null);
  await secure.deleteValueWithKeyAsync('k', {});
  equal(secure.getValueWithKeySync('k', {}), null);

  const fs = m.FileSystem, legacy = m.ExponentFileSystem;
  const dir = new fs.FileSystemDirectory(fs.cacheDirectory + 'a/b');
  dir.create({intermediates: true});
  const file = dir.createFile('sample.txt');
  file.writeSync(new Uint8Array([1, 255]));
  const copy = new fs.FileSystemFile(fs.documentDirectory + 'copy');
  await file.copy(copy);
  await file.write(new Uint8Array([3]), {append: true});
  equal([...(await file.bytes())], [1, 255, 3]);
  equal([...copy.bytesSync()], [1, 255]);
  equal(await legacy.readDirectoryAsync(dir.uri), ['sample.txt']);
  equal((await legacy.getInfoAsync(file.uri)).size, 3);
  const handle = file.open();
  handle.offset = 1;
  equal([...handle.readBytesSync(1)], [255]);
  handle.close();
  dir.delete();
  equal(file.exists, false);
  equal(await file.canPreview(), false);
  await fails(() => file.preview(), 'ERR_FILE_PREVIEW_FILE_NOT_FOUND');
  await fails(() => file.delete(), 'ERR_UNABLE_TO_DELETE');
  await fails(() => legacy.deleteAsync(file.uri), ios ? 'ERR_FILE_CANNOT_DELETE' : 'ERR_FILE_SYSTEM_FILE_NOT_FOUND');
  await legacy.deleteAsync(file.uri, {idempotent: true});
  equal((await legacy.getInfoAsync(file.uri)).exists, false);
  await fails(() => file.bytes(), 'ERR_UNEXPECTED');
  await fails(() => legacy.readAsStringAsync(file.uri), ios ? 'ERR_FILE_NOT_EXISTS' : 'ERR_UNEXPECTED');
  await fails(() => legacy.readDirectoryAsync(dir.uri), ios ? 'ERR_UNEXPECTED' : 'ERR_FILE_SYSTEM_CANNOT_READ_DIRECTORY');
  await legacy.makeDirectoryAsync(dir.uri, {intermediates: true});
  await legacy.copyAsync({from: copy.uri, to: file.uri});
  equal([...file.bytesSync()], [1, 255]);
  file.rename('other');
  equal(await legacy.readDirectoryAsync(dir.uri), ['other']);
  await m.ExpoSystemUI.setBackgroundColorAsync(0xff12ab34);
  equal(await m.ExpoSystemUI.getBackgroundColorAsync(), ios ? '#12AB34' : '#12ab34');
  equal(await m.ExpoBackgroundTask.getStatusAsync(), 2);

  await call('multiSet', [['saved', 'value']]);
  m.ExpoSecureStore.setValueWithKeySync('secret', 'saved', {});
  equal((await picker.requestCameraPermissionsAsync()).canAskAgain, !ios);
  equal((await picker.getCameraPermissionsAsync()).status, 'denied');
  equal((await picker.requestMediaLibraryPermissionsAsync()).status, 'denied');
  equal((await m.ExpoMediaLibrary.getPermissionsAsync()).status, 'denied');
  if (!ios) {
    const android = __turboModuleProxy('PermissionsAndroid'), camera = 'android.permission.CAMERA';
    equal(await android.shouldShowRequestPermissionRationale(camera), true);
    equal(await android.requestPermission(camera), 'never_ask_again');
    equal((await picker.getCameraPermissionsAsync()).canAskAgain, false);
  }
  const location = m.ExpoLocation;
  equal(await location.hasServicesEnabledAsync(), true);
  equal(await location.getProviderStatusAsync(), {locationServicesEnabled: true, backgroundModeEnabled: true,
    ...!ios && {gpsAvailable: true, networkAvailable: true, passiveAvailable: true}});
  equal(m.LocationModuleNext.hasLocationServicesEnabled(), true);
  await fails(() => m.LocationModuleNext.getPosition(), ios ? 'ERR_MISSING_PERMISSIONS' : 'ERR_FOREGROUND_LOCATION_PERMISSIONS_NOT_GRANTED');
  equal((await location.getForegroundPermissionsAsync()).status, 'undetermined');
  equal((await location.requestForegroundPermissionsAsync()).granted, false);
  equal((await location.getForegroundPermissionsAsync()).status, 'denied');
  if (ios) equal((await location.getBackgroundPermissionsAsync()).status, 'denied');
  else await fails(() => m.LocationModuleNext.requestBackgroundPermissions(), 'ERR_REQUESTING_BACKGROUND_PERMISSIONS_WITHOUT_FOREGROUND_GRANT');
  await fails(() => location.getCurrentPositionAsync(), ios ? 'ERR_DENIED_FOREGROUND_LOCATION_PERMISSION' : 'ERR_LOCATION_UNAUTHORIZED');
  equal((await m.ExpoBrightness.getPermissionsAsync()).granted, ios);
  equal((await m.ExpoContactsNext.getPermissionsAsync()).status, 'undetermined');
  equal((await m.CalendarNext.requestCalendarPermissions()).status, 'denied');
  equal((await m.ExpoMediaLibraryNext.getPermissionsAsync()).accessPrivileges, 'none');
  await fails(() => m.CalendarNext.getCalendars('event'), ios ? 'ERR_MISSING_PERMISSIONS' : 'ERR_PERMISSION');
  await fails(() => m.ExpoUpdates.getExtraParamsAsync(), 'ERR_UPDATES_DISABLED');
  equal((await m.LocationModuleNext.getForegroundPermissions()).scope, 'notGranted');
  let event;
  m.ExpoNetwork.addListener('onNetworkStateChanged', value => event = value);
  equal(await m.ExpoNetwork.getNetworkStateAsync(), {type: 'WIFI', isConnected: true, isInternetReachable: true});
  equal(event, await m.ExpoNetwork.getNetworkStateAsync());
  const net = __turboModuleProxy('RNCNetInfo');
  globalThis.__rctDeviceEventEmitter = {emit: (name, value) => event = value};
  net.addListener('netInfo.networkStatusDidChange');
  const state = await net.getCurrentState();
  equal(event, state);
  equal([state.type, state.isConnected, state.details.isConnectionExpensive], ['wifi', true, false]);
  equal(state.isInternetReachable, ios ? undefined : true);
  __petasos.permissionDialog = async () => 'granted';
  equal((await m.ExpoNotificationPermissionsModule.requestPermissionsAsync()).granted, true);
  equal(await __turboModuleProxy('NativeRNFBTurboMessaging').hasPermission(), 1);
  __petasos.permission('contacts', 'granted');
  equal((await m.ExpoContactsNext.getPermissionsAsync()).granted, true);
  __petasos.permission('location', 'granted');
  __petasos.permission('photos', 'granted');
  try { await location.getCurrentPositionAsync(); } catch {}
  try { await m.ExpoMediaLibrary.getAssetsAsync(); } catch {}
  __petasos.permission('location', 'denied');
  if (ios) await fails(() => m.ExpoSharing.getSharedPayloads(), 'ERR_FAILED_TO_RESOLVE_APP_GROUP_ID');
  else equal(m.ExpoSharing.getSharedPayloads(), []);
  equal(!!m.ExpoAppleAuthentication, ios);
  equal(!!m.ExpoIntentLauncher, !ios);
  equal(!!m.ExpoNavigationBar, !ios);
  equal(!!m.ExpoLightSensor, !ios);
  class Contact extends (ios ? m.ExpoContactsNext.ContactNext : m.ExpoContactsNext.Contact) {}
  try { Contact.getAll(); } catch {}
  try { m.ExpoSMS.isAvailableAsync(); } catch {}
}

const probe = {method: 'HEAD', url: 'https://clients3.google.com/generate_204'};
const signal = new AbortController().signal;
assert.equal((await answer('none', probe, signal)).status, 204);
assert.equal((await answer(() => new Response(null, {status: 503}), probe, signal)).status, 503);

const tester = join(process.env.PETASOS_RN ?? '.rn', 'private/react-native-fantom/build/tester-opt/fantom_tester');
const dir = mkdtempSync(join(tmpdir(), 'expo-go-'));
try {
  for (const platform of ['ios', 'android']) {
    const js = join(dir, 'test.js'), packed = join(dir, 'test.hbc');
    for (const [device, restarted] of [['sqlite', false], ['sqlite', true], ['one', false], ['one', true], ['two', false], ['one', false], [null, false], [null, false]]) {
      const test = device === 'sqlite' ? checkSQLite : check;
      writeFileSync(js, `(${test})(${restarted}).then(() => expo.modules.Passed, e => expo.modules[String(e) + e.stack]);`);
      execFileSync(process.execPath, ['src/pack.mts', platform, js, packed]);
      const query = '$$petasos("report")';
      const output = execFileSync(tester, ['--bundlePath', packed, '--interactive', '--minLogLevel', 'error'],
        {env: {...process.env, TMPDIR: dir, PETASOS_FILES_DIR: device ? join(dir, platform, device) : undefined}, encoding: 'utf8', input: `${query.length}\n${query}`});
      if (restarted) rmSync(join(dir, platform, device), {recursive: true});
      assert.equal(readdirSync(dir).some(name => name.startsWith('petasos.')), false);
      const report = JSON.parse(output.split('\n').find(l => l.includes('"type":"lc"'))).value;
      assert.equal(report.expo.missingModules.at(-1), 'Passed');
      assert.deepEqual(report.unsupported, test === checkSQLite || restarted ? [] : ['ExpoLocation.getCurrentPositionAsync', 'ExpoMediaLibrary.getAssetsAsync',
        platform === 'ios' ? 'ExpoContactsNext.ContactNext.getAll' : 'ExpoContactsNext.Contact.getAll', 'ExpoSMS.isAvailableAsync']);
    }
    console.log('PASS Expo Go storage, permissions and platform modules on ' + platform);
  }
} finally { rmSync(dir, {recursive: true}); }
