import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';

const rn = process.env.PETASOS_RN || fileURLToPath(new URL('../.rn', import.meta.url));
const tester = resolve(rn, 'private/react-native-fantom/build/tester-opt/fantom_tester');
const tmp = mkdtempSync(join(tmpdir(), 'nitro-test-'));
const bundle = join(tmp, 'test.js');

// Run inside Hermes using the same HybridObject calls as getMMKVFactory.ts.
function setup() {
  const module = nativeModuleProxy.NitroModules;
  const error = module.install();
  if (error != null) throw Error(error);
  const proxy = globalThis.NitroModulesProxy;
  const factory = proxy.createHybridObject('MMKVFactory');
  const context = proxy.createHybridObject('MMKVPlatformContext');
  const base = context.getBaseDirectory();
  factory.initializeMMKV(base);
  const db = factory.createMMKV({id: 'test'});
  const encrypted = factory.createMMKV({id: 'secret', encryptionKey: 'test-key'});
  const send = value => nativeLoggingHook('RESULT ' + JSON.stringify(value), 1);
  Object.assign(globalThis, {db, encrypted, send, proxy, context});
  send([base, db.getString('owner'), encrypted.getString('key')]);
}

function exercise(owner) {
  let missing, group;
  try { proxy.createHybridObject('MissingForTest'); } catch (e) { missing = e.message; }
  try { context.getAppGroupDirectory(); } catch (e) { group = e.message; }
  db.set('owner', owner);
  db.set('number', -2.75);
  db.set('flag', true);
  db.set('bytes', new Uint8Array([0, 128, 255]).buffer);
  db.set('gone', 'remove');
  db.remove('gone');
  encrypted.set('key', 'private value');
  const listener = db.addOnValueChangedListener(key => {
    listener.remove();
    send([key, db.getString('owner'), db.getNumber('number'), db.getBoolean('flag'),
      Array.from(new Uint8Array(db.getBuffer('bytes'))), db.getAllKeys().sort(),
      db.contains('gone'), encrypted.isEncrypted, encrypted.getString('key'), missing, group]);
  });
  db.set('changed', 'yes');
}

writeFileSync(bundle, '(' + setup + ')()');
const active = new Set();
function host(dir = '') {
  const child = spawn(tester, ['--bundlePath', bundle, '--interactive', '--minLogLevel', 'warning'],
    {env: {...process.env, PETASOS_FILES_DIR: dir, PETASOS_TEST_NITRO: '1'}, timeout: 15000});
  active.add(child);
  const closed = once(child, 'close');
  let log = '';
  child.stderr.on('data', chunk => { log += chunk; });
  const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
  return {
    async result(code) {
      if (code) child.stdin.write(Buffer.byteLength(code) + '\n' + code);
      for (;;) {
        const {value, done} = await lines.next();
        assert(!done, log);
        log += value + '\n';
        if (!value.startsWith('{')) continue;
        const {message} = JSON.parse(value);
        if (message?.startsWith('RESULT ')) return JSON.parse(message.slice(7));
      }
    },
    async close() {
      child.stdin.end();
      assert.deepEqual(await closed, [0, null], log);
      active.delete(child);
    },
  };
}

try {
  const a = host(), b = host();
  const [[first, ...initial], [second, ...other]] = await Promise.all([a.result(), b.result()]);
  assert.notEqual(first, second);
  assert.deepEqual([...initial, ...other], [null, null, null, null]);
  const [key, str, num, flag, bytes, keys, gone, secure, secret, missing, group] =
    await a.result('(' + exercise + ')("a")');
  assert.deepEqual([key, str, num, flag, bytes, keys, gone, secure, secret],
    ['changed', 'a', -2.75, true, [0, 128, 255], ['bytes', 'changed', 'flag', 'number', 'owner'],
      false, true, 'private value']);
  assert.match(missing, /MissingForTest.*not yet been registered.*HybridObjectRegistry/);
  assert.match(group, /getAppGroupDirectory\(\) is not supported on Android! It's iOS only\./);
  console.log('ok MMKV types, delete, keys, listener, encryption and Nitro errors');
  assert.deepEqual(await b.result('send(db.getAllKeys()); db.set("owner","b")'), []);
  assert.equal(await a.result('send(db.getString("owner"))'), 'a');
  // No polling frames. The worker must wake the interactive host.
  assert.equal(await a.result('nativeModuleProxy.NitroModules.testPromise().then(send)'), true);
  console.log('ok Nitro worker promise');
  await Promise.all([a.close(), b.close()]);
  for (const path of [first, second]) assert(!existsSync(dirname(path)));
  console.log('ok concurrent isolation and cleanup');

  const writer = host(tmp);
  assert.deepEqual(await writer.result(), [join(tmp, 'mmkv'), null, null]);
  await writer.result('(' + exercise + ')("saved")');
  await writer.close();
  assert(!readFileSync(join(tmp, 'mmkv', 'secret')).includes('private value'));
  const reader = host(tmp);
  assert.deepEqual(await reader.result(), [join(tmp, 'mmkv'), 'saved', 'private value']);
  await reader.close();
  console.log('ok explicit directory restart with plain and encrypted data');
} finally {
  for (const child of active) child.kill();
  rmSync(tmp, {recursive: true, force: true});
}
