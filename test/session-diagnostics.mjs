import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {createSessionDiagnostics, sanitizeDiagnosticText, sanitizeDiagnosticUrl} from '../src/session-diagnostics.mts';

const noop = async () => ({});
const signal = () => new AbortController().signal;

// URL and console sanitization: credentials, queries, fragments and submitted fill values are not retained.
{
  assert.equal(sanitizeDiagnosticUrl('https://user:pass@example.test/path?q=secret#fragment'), 'https://example.test/path');
  assert.equal(sanitizeDiagnosticUrl('data:text/plain;base64,c2VjcmV0'), 'data:');
  assert.equal(sanitizeDiagnosticText('image data:text/plain;base64,c2VjcmV0 done'), 'image data: done');
  const text = sanitizeDiagnosticText('token hunter2 at https://user:pass@example.test/cb?code=secret#x', ['hunter2']);
  assert.equal(text, 'token [redacted] at https://example.test/cb');
  for (const secret of ['a', 'd', 't']) {
    const shortSecret = sanitizeDiagnosticText('data:text/plain;base64,c2VjcmV0 https://user:pass@example.test/path?code=secret#fragment', [secret]);
    for (const forbidden of ['c2VjcmV0', 'user:pass', 'code=secret', 'fragment']) {
      assert.ok(!shortSecret.includes(forbidden), `${secret} leaked ${forbidden}: ${shortSecret}`);
    }
  }
}

// A failed request can echo the submitted value in both its path and error text.
{
  const diagnostics = createSessionDiagnostics({secrets: ['hunter2']});
  await diagnostics.answer('none', {id: 1, method: 'GET', url: 'https://example.test/hunter2?token=private'}, signal());
  const result = await diagnostics.handle({name: 'network', args: ['list']}, noop);
  assert.equal(result.entries[0].url, 'https://example.test/[redacted]');
  assert.doesNotMatch(JSON.stringify(result), /hunter2|private/);
}

{
  const diagnostics = createSessionDiagnostics();
  const failing = async () => { throw new Error('read failed data:text/plain;base64,c2VjcmV0'); };
  await diagnostics.answer(failing, {id: 9, method: 'GET', url: 'data:text/plain;base64,c2VjcmV0'}, signal());
  const result = await diagnostics.handle({name: 'network', args: ['list']}, noop);
  assert.equal(result.entries[0].url, 'data:');
  assert.match(result.entries[0].error, /data:/);
  assert.ok(!JSON.stringify(result).includes('c2VjcmV0'));
}

// Console diagnostics are bounded, sanitized at read time, and contain only warnings/errors.
{
  const diagnostics = createSessionDiagnostics({secrets: ['hunter2']});
  diagnostics.recordConsole({level: 'info', message: 'ignored'});
  diagnostics.recordConsole({level: 'warning', message: 'password hunter2 https://u:p@example.test/login?token=secret data:text/plain;base64,c2VjcmV0'});
  for (let i = 0; i < 205; i++) diagnostics.recordConsole({level: 'error', message: 'error ' + i});
  const result = await diagnostics.handle({name: 'logs', args: []}, noop);
  assert.equal(result.logs.length, 200);
  assert.equal(result.dropped, 6);
  assert.equal(result.limit, 200);
  assert.equal(result.logs[0].level, 'warn');
  assert.ok(!JSON.stringify(result).includes('hunter2'));
  assert.ok(!JSON.stringify(result).includes('token=secret'));
  assert.ok(!JSON.stringify(result).includes('u:p@'));
  assert.ok(!JSON.stringify(result).includes('c2VjcmV0'));
  assert.ok(result.logs[0].message.includes('data:'));
}

// Submitted values are redacted from complete messages and URLs before either text form is bounded.
{
  const secret = 'crossing-secret-value';
  const prefix = 'x'.repeat(3990);
  const consoleDiagnostics = createSessionDiagnostics({secrets: [secret]});
  consoleDiagnostics.recordConsole({level: 'error', message: prefix + secret + ' suffix'});
  const logs = await consoleDiagnostics.handle({name: 'logs', args: []}, noop);
  assert.ok(logs.logs[0].message.length <= 4000);
  assert.ok(!logs.logs[0].message.includes(secret.slice(0, 10)), 'console output keeps a secret prefix that straddles the cutoff');

  const networkDiagnostics = createSessionDiagnostics({secrets: [secret]});
  const origin = 'https://example.test/';
  const url = origin + 'p'.repeat(3990 - origin.length) + secret + '/end?token=private';
  await networkDiagnostics.answer('none', {id: 1, method: 'GET', url}, signal());
  const network = await networkDiagnostics.handle({name: 'network', args: ['list']}, noop);
  assert.ok(network.entries[0].url.length <= 4000);
  assert.ok(!network.entries[0].url.includes(secret.slice(0, 10)), 'network output keeps a secret prefix that straddles the cutoff');
  assert.ok(!JSON.stringify(network).includes('token=private'));
}

// Network history keeps method, sanitized URL, status and error only. Overrides are deterministic and isolated.
{
  const diagnostics = createSessionDiagnostics();
  const seen = [];
  const network = async request => {
    seen.push(request);
    return new Response('ok', {status: 201, headers: {'x-petasos-delay': '7'}});
  };
  const secretRequest = {
    id: 1,
    method: 'POST',
    url: 'https://example.test/items?token=secret#fragment',
    headers: [['authorization', 'Bearer secret']],
    body: Buffer.from('secret body').toString('base64'),
  };
  const first = await diagnostics.answer(network, secretRequest, signal());
  assert.equal(first.status, 201);
  assert.equal(first.delay, 7);
  assert.equal(seen.length, 1);

  let list = await diagnostics.handle({name: 'network', args: ['list']}, noop);
  assert.equal(list.entries.length, 1);
  assert.deepEqual(list.entries[0], {id: 1, method: 'POST', url: 'https://example.test/items', status: 201});
  const serialized = JSON.stringify(list);
  for (const secret of ['user:pass', 'token=secret', 'Bearer secret', 'secret body', 'headers', 'body']) assert.ok(!serialized.includes(secret), secret);

  assert.deepEqual(await diagnostics.handle({name: 'network', args: ['delay', '5']}, noop), {
    overrides: {offline: false, delayMs: 5, failStatus: null},
  });
  const delayed = await diagnostics.answer(network, {...secretRequest, id: 2}, signal());
  assert.equal(delayed.delay, 12);

  // Override changes are deterministic per request start: a delay added while a request is pending
  // does not retime that request.
  await diagnostics.handle({name: 'network', args: ['delay', '0']}, noop);
  let finishPending;
  const pendingNetwork = () => new Promise(resolve => { finishPending = resolve; });
  const pendingAnswer = diagnostics.answer(pendingNetwork, {...secretRequest, id: 20}, signal());
  await diagnostics.handle({name: 'network', args: ['delay', '100']}, noop);
  finishPending(new Response('late', {status: 202}));
  assert.equal((await pendingAnswer).delay, 0);
  await diagnostics.handle({name: 'network', args: ['delay', '5']}, noop);

  await diagnostics.handle({name: 'network', args: ['offline']}, noop);
  const offline = await diagnostics.answer(network, {...secretRequest, id: 3, url: 'https://user:pass@example.test/offline?token=secret'}, signal());
  assert.match(offline.error, /^Network request failed: POST /);
  assert.equal(seen.length, 2, 'offline must not call the session network handler');
  assert.equal(diagnostics.controlledError(3), true);
  assert.equal(diagnostics.controlledError(3), false);
  list = await diagnostics.handle({name: 'network', args: ['list']}, noop);
  assert.equal(list.entries.find(entry => entry.id === 3).error, 'Network request failed: POST https://example.test/offline');
  assert.ok(!JSON.stringify(list).includes('user:pass'));
  assert.deepEqual(list.overrides, {offline: true, delayMs: 5, failStatus: null});

  await diagnostics.handle({name: 'network', args: ['reset']}, noop);
  await diagnostics.handle({name: 'network', args: ['fail', '503']}, noop);
  const failed = await diagnostics.answer(network, {...secretRequest, id: 4}, signal());
  assert.equal(failed.status, 503);
  assert.equal(failed.body, null);
  assert.deepEqual(failed.headers, []);
  assert.equal(seen.length, 2, 'HTTP failure overrides must not call the session network handler');

  await diagnostics.handle({name: 'network', args: ['reset']}, noop);
  const restored = await diagnostics.answer(network, {...secretRequest, id: 5}, signal());
  assert.equal(restored.status, 201);
  assert.equal(seen.length, 3);

  const isolated = createSessionDiagnostics();
  const other = await isolated.handle({name: 'network', args: ['list']}, noop);
  assert.equal(other.total, 0);
  assert.deepEqual(other.overrides, {offline: false, delayMs: 0, failStatus: null});
}

// History remains bounded even when a session makes many requests.
{
  const diagnostics = createSessionDiagnostics();
  const message = {id: 0, method: 'GET', url: 'https://example.test/item', headers: [], body: null};
  for (let id = 1; id <= 205; id++) await diagnostics.answer('none', {...message, id}, signal());
  const list = await diagnostics.handle({name: 'network', args: ['list']}, noop);
  assert.equal(list.entries.length, 200);
  assert.equal(list.total, 205);
  assert.equal(list.dropped, 5);
  assert.equal(list.entries[0].id, 6);
}

// Command validation rejects malformed input rather than guessing.
{
  const diagnostics = createSessionDiagnostics();
  for (const [name, args, pattern] of [
    ['logs', ['extra'], /Expected logs without arguments/],
    ['network', [], /Expected network list/],
    ['network', ['delay'], /Expected network list/],
    ['network', ['delay', '-1'], /integer/],
    ['network', ['fail', '302'], /HTTP status/],
    ['network', ['list', '--json'], /Expected network list/],
    ['native', [], /Expected native calls/],
    ['native', ['unknown'], /Expected native calls/],
    ['other', [], /logs, network or native/],
  ]) await assert.rejects(() => diagnostics.handle({name, args}, noop), pattern);
  await assert.rejects(() => diagnostics.handle({name: 'logs', args: [1]}, noop), /args to be strings/);
  await assert.rejects(() => diagnostics.handle({name: 'native', args: ['missing']}, async () => undefined), /no native report/);
}

// Native diagnostics aggregate counts, expose missing-mock report data, and never claim verification without evidence.
{
  const diagnostics = createSessionDiagnostics();
  diagnostics.recordNativeCall({module: 'RNCAsyncStorage', method: 'multiGet', count: 2});
  diagnostics.recordNativeCall({module: 'RNCAsyncStorage', method: 'multiGet'});
  diagnostics.recordNativeCall({module: 'Networking', method: 'sendRequest', count: 3});
  const calls = await diagnostics.handle({name: 'native', args: ['calls']}, noop);
  assert.deepEqual(calls.calls, [
    {name: 'Networking.sendRequest', count: 3},
    {name: 'RNCAsyncStorage.multiGet', count: 3},
  ]);
  assert.equal(calls.total, 6);
  assert.ok(!('arguments' in calls) && !('results' in calls));

  const report = {
    turboModules: ['OptionalMissing', 'RequiredMissing'],
    unsupported: ['native module RequiredMissing'],
    ignored: ['Analytics.track'],
    empty: ['EmptyView'],
    omissions: ['Module.part'],
    minified: true,
  };
  const call = async name => {
    assert.equal(name, 'report');
    return report;
  };
  assert.deepEqual(await diagnostics.handle({name: 'native', args: ['missing']}, call), {
    missingModules: ['OptionalMissing', 'RequiredMissing'],
    unsupported: ['native module RequiredMissing'],
    ignored: ['Analytics.track'],
    empty: ['EmptyView'],
    omissions: ['Module.part'],
    minified: true,
  });
  const coverage = await diagnostics.handle({name: 'native', args: ['coverage']}, call);
  assert.equal(coverage.verification.status, 'unknown');
  assert.equal(coverage.verification.evidence, 'none');
  assert.deepEqual(coverage.coverage, {
    modules: 2,
    methods: 2,
    calls: 6,
    uncountedCalls: 0,
    missingModules: 2,
    unsupported: 1,
  });
}

// Runtime instrumentation emits names/counts only after the serve launch marker, strips that marker,
// and emits nothing in an ordinary e2e launch. Uses the local fantom host.
{
  const root = resolve(import.meta.dirname, '..');
  const tester = join(process.env.PETASOS_RN ?? join(root, '.rn'), 'private/react-native-fantom/build/tester-opt/fantom_tester');
  const dir = mkdtempSync(join(root, '.session-diagnostics-'));
  try {
    const script = join(dir, 'app.js'), packed = join(dir, 'app.hbc');
    writeFileSync(script, `const events = __petasos.expo = [];
const early = __turboModuleProxy('RNCAsyncStorage');
early.multiGet(['early'], () => {});
globalThis.RN$AppRegistry = {
  getAppKeys: () => ['main'],
  runApplication(key, options) {
    events.push(['props', key, JSON.stringify(options.initialProps)]);
    const storage = __turboModuleProxy('RNCAsyncStorage');
    storage.multiGet(['a'], () => {});
    storage.multiGet(['b'], () => {});
    storage.getAllKeys(() => {});
  },
};
`);
    execFileSync(process.execPath, [join(root, 'src/pack.mts'), 'ios', script, packed, '--modules=async-storage'], {stdio: 'ignore'});
    const frame = (name, arg) => {
      const source = `$$petasos(${JSON.stringify(name)}, ${JSON.stringify(arg)})`;
      return Buffer.byteLength(source) + '\n' + source + '\n';
    };
    const launch = enabled => frame('launch', {initialProps: enabled ? {__petasosDiagnostics: true, app: 1} : {app: 1}}) + frame('report', null);
    const run = enabled => execFileSync(tester, ['--bundlePath', packed, '--interactive', '--minLogLevel', 'error'], {
      input: launch(enabled), encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'],
    }).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));

    const enabled = run(true);
    const nativeCalls = enabled.filter(message => message.type === 'native-call');
    const counts = new Map();
    for (const event of nativeCalls) {
      const {module, method, count = 1} = event;
      assert.deepEqual(Object.keys(event).sort(), ['count', 'method', 'module', 'type']);
      counts.set(`${module}.${method}`, (counts.get(`${module}.${method}`) ?? 0) + count);
    }
    assert.equal(counts.get('RNCAsyncStorage.multiGet'), 3);
    assert.equal(counts.get('RNCAsyncStorage.getAllKeys'), 1);
    assert.ok(!JSON.stringify(nativeCalls).includes('early'));
    const report = enabled.filter(message => message.type === 'lc').at(-1).value;
    assert.deepEqual(report.expo, [['props', 'main', '{"app":1}']], 'the internal marker must be stripped before the app');

    const disabled = run(false);
    assert.equal(disabled.some(message => message.type === 'native-call'), false);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

// Attached contract evidence updates native coverage verification and exposes `native contracts`.
{
  const report = {turboModules: [], unsupported: [], ignored: [], empty: [], omissions: [], minified: false};
  const call = async () => report;

  // verified
  const verifiedDiag = createSessionDiagnostics({
    contracts: {
      file: '/tmp/device.json',
      allowValues: ['ExpoDevice.osName'],
      entries: [
        {module: 'ExpoDevice', method: 'osName', source: 'device', shape: {kind: 'string', value: 'iOS'}},
        {module: 'ExpoSecureStore', method: 'getItem', source: 'device', shape: {kind: 'string'}},
      ],
    },
  });
  verifiedDiag.recordNativeCall({module: 'ExpoDevice', method: 'osName'});
  verifiedDiag.recordNativeContract({module: 'ExpoDevice', method: 'osName', shape: {kind: 'string', value: 'iOS'}});
  verifiedDiag.recordNativeCall({module: 'ExpoSecureStore', method: 'getItem'});
  verifiedDiag.recordNativeContract({module: 'ExpoSecureStore', method: 'getItem', shape: {kind: 'string'}});
  const contractsResp = await verifiedDiag.handle({name: 'native', args: ['contracts']}, noop);
  assert.deepEqual(contractsResp.attached, {file: '/tmp/device.json', count: 2});
  assert.equal(contractsResp.entries.length, 2);
  assert.equal(contractsResp.entries[0].source, 'simplified');
  const verifiedCov = await verifiedDiag.handle({name: 'native', args: ['coverage']}, call);
  assert.equal(verifiedCov.verification.status, 'verified');
  assert.equal(verifiedCov.verification.evidence, 'device-contract');
  assert.equal(verifiedCov.verification.deviceMatched, 2);
  assert.deepEqual(verifiedCov.verification.sources, {device: 2, 'native-source': 0, simplified: 0});

  // partial (extra unverified call)
  verifiedDiag.recordNativeCall({module: 'UnknownMod', method: 'ping'});
  const partialCov = await verifiedDiag.handle({name: 'native', args: ['coverage']}, call);
  assert.equal(partialCov.verification.status, 'partial');
  assert.deepEqual(partialCov.verification.unverifiedCalls, ['UnknownMod.ping']);

  // mismatch
  const mismatchDiag = createSessionDiagnostics({
    contracts: {
      file: '/tmp/device.json',
      entries: [{module: 'ExpoDevice', method: 'osName', source: 'device', shape: {kind: 'string', value: 'iOS'}}],
    },
  });
  mismatchDiag.recordNativeCall({module: 'ExpoDevice', method: 'osName'});
  mismatchDiag.recordNativeContract({module: 'ExpoDevice', method: 'osName', shape: {kind: 'string', value: 'Android'}});
  const mismatchCov = await mismatchDiag.handle({name: 'native', args: ['coverage']}, call);
  assert.equal(mismatchCov.verification.status, 'mismatch');
  assert.equal(mismatchCov.verification.mismatches.length, 1);

  // unknown (no matching calls)
  const unknownDiag = createSessionDiagnostics({
    contracts: {
      file: '/tmp/device.json',
      entries: [{module: 'OtherMod', method: 'foo', source: 'device', shape: {kind: 'boolean'}}],
    },
  });
  const unknownCov = await unknownDiag.handle({name: 'native', args: ['coverage']}, call);
  assert.equal(unknownCov.verification.status, 'unknown');
  assert.equal(unknownCov.verification.evidence, 'device-contract');

  // malformed native-contract messages are ignored
  unknownDiag.recordNativeContract({module: 123, method: 'x', shape: {kind: 'string'}});
  unknownDiag.recordNativeContract({module: 'M', method: 'x', shape: []});
  assert.equal((await unknownDiag.handle({name: 'native', args: ['contracts']}, noop)).entries.length, 0);
}

// Runtime contract instrumentation emits privacy-safe `native-contract` events ONLY when `__petasosContracts` is passed,
// strips `__petasosContracts` before reaching the app, and keeps raw values only for allowValues.
{
  const root = resolve(import.meta.dirname, '..');
  const tester = join(process.env.PETASOS_RN ?? join(root, '.rn'), 'private/react-native-fantom/build/tester-opt/fantom_tester');
  const dir = mkdtempSync(join(root, '.session-contracts-'));
  try {
    const script = join(dir, 'app.js'), packed = join(dir, 'app.hbc');
    writeFileSync(script, `const events = __petasos.expo = [];
globalThis.RN$AppRegistry = {
  getAppKeys: () => ['main'],
  runApplication(key, options) {
    events.push(['props', key, JSON.stringify(options.initialProps)]);
    const storage = __turboModuleProxy('RNCAsyncStorage');
    storage.multiGet(['secret-key'], () => {});
    storage.getAllKeys(() => {});
    const dev = __turboModuleProxy('PlatformConstants');
    dev.getConstants();
  },
};
`);
    execFileSync(process.execPath, [join(root, 'src/pack.mts'), 'ios', script, packed, '--modules=async-storage'], {stdio: 'ignore'});
    const frame = (name, arg) => {
      const source = `$$petasos(${JSON.stringify(name)}, ${JSON.stringify(arg)})`;
      return Buffer.byteLength(source) + '\n' + source + '\n';
    };
    const run = initialProps => execFileSync(tester, ['--bundlePath', packed, '--interactive', '--minLogLevel', 'error'], {
      input: frame('launch', {initialProps}) + frame('report', null),
      encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'],
    }).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));

    // Without __petasosContracts: no native-contract messages emitted, native-call still works
    const noContracts = run({__petasosDiagnostics: true, app: 1});
    assert.equal(noContracts.some(m => m.type === 'native-contract'), false);
    assert.equal(noContracts.some(m => m.type === 'native-call'), true);

    // With __petasosContracts: marker is stripped, native-contract events emitted, raw values stripped unless allowed
    const withContracts = run({
      __petasosDiagnostics: true,
      __petasosContracts: {allowValues: ['PlatformConstants.getConstants']},
      app: 2,
    });
    const report = withContracts.filter(m => m.type === 'lc').at(-1).value;
    assert.deepEqual(report.expo, [['props', 'main', '{"app":2}']], '__petasosContracts must be stripped before the app');
    const contracts = withContracts.filter(m => m.type === 'native-contract');
    assert.ok(contracts.length > 0, 'expected native-contract events');
    const devEvent = contracts.find(m => m.module === 'PlatformConstants' && m.method === 'getConstants');
    assert.ok(devEvent, 'expected PlatformConstants.getConstants contract');
    assert.equal(devEvent.shape.kind, 'object');
    assert.ok(JSON.stringify(devEvent.shape).includes('"value"'), 'allowValues entry should retain literal values');
    const storageEvent = contracts.find(m => m.module === 'RNCAsyncStorage' && m.method === 'multiGet');
    assert.ok(storageEvent, 'expected RNCAsyncStorage.multiGet contract');
    assert.equal(JSON.stringify(storageEvent.shape).includes('"value"'), false, 'non-allowValues entry must strip literal values');
    assert.equal(JSON.stringify(contracts).includes('secret-key'), false);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

// Mismatch history is preserved across successive shapes for the same module.method (#6),
// and discarded calls / contract overflow prevent verified status (#7).
{
  const report = {turboModules: [], unsupported: [], ignored: [], empty: [], omissions: [], minified: false};
  const call = async () => report;

  const diag = createSessionDiagnostics({
    contracts: {
      file: '/tmp/device.json',
      entries: [{module: 'Mod', method: 'num', source: 'device', shape: {kind: 'number'}}],
    },
  });
  diag.recordNativeCall({module: 'Mod', method: 'num', count: 2});
  diag.recordNativeContract({module: 'Mod', method: 'num', shape: {kind: 'string'}}); // earlier mismatch
  diag.recordNativeContract({module: 'Mod', method: 'num', shape: {kind: 'number'}}); // later matching shape
  const latestContracts = await diag.handle({name: 'native', args: ['contracts']}, noop);
  assert.equal(latestContracts.entries[0].shape.kind, 'number', 'native contracts keeps latest shape');
  const cov = await diag.handle({name: 'native', args: ['coverage']}, call);
  assert.equal(cov.verification.status, 'mismatch', 'earlier mismatch must not be overwritten');
  assert.equal(cov.verification.mismatches.length, 1);

  const overflowDiag = createSessionDiagnostics({
    contracts: {
      file: '/tmp/device.json',
      entries: [{module: 'Mod', method: 'ok', source: 'device', shape: {kind: 'boolean'}}],
    },
  });
  overflowDiag.recordNativeCall({module: 'Mod', method: 'ok'});
  overflowDiag.recordNativeContract({module: 'Mod', method: 'ok', shape: {kind: 'boolean'}});
  overflowDiag.recordNativeCall({overflow: 5});
  const overflowCov = await overflowDiag.handle({name: 'native', args: ['coverage']}, call);
  assert.equal(overflowCov.verification.status, 'partial');
  assert.equal(overflowCov.coverage.uncountedCalls, 5);
}

// Runtime regressions (#1, #2, #3): truncated collections are marked truncated,
// pre-launch value-stripped shapes are skipped for allowValues methods,
// and unhandled native promise rejections are preserved in both ordinary and contract-enabled runs.
{
  const root = resolve(import.meta.dirname, '..');
  const tester = join(process.env.PETASOS_RN ?? join(root, '.rn'), 'private/react-native-fantom/build/tester-opt/fantom_tester');
  const dir = mkdtempSync(join(root, '.session-contracts-reg-'));
  try {
    const script = join(dir, 'app.js'), packed = join(dir, 'app.hbc');
    writeFileSync(script, `const mod = __petasos.wrapModule('RegMod', {
  earlyLiteral: () => 'iOS',
  bigArray: () => Array.from({length: 40}, (_, i) => i),
  bigObject: () => Object.fromEntries(Array.from({length: 70}, (_, i) => ['k' + String(i).padStart(2, '0'), i])),
  unhandledFail: () => Promise.reject(new Error('native-unhandled-boom')),
  handledFail: () => Promise.reject(new Error('native-handled-ok')),
  chainedUnhandled: () => Promise.reject(new Error('native-chained-boom')),
  chainedHandled: () => Promise.reject(new Error('native-chained-ok')),
  frozenHandled: () => Object.freeze(Promise.reject(new Error('native-frozen-handled-ok'))),
  frozenUnhandled: () => Object.freeze(Promise.reject(new Error('native-frozen-unhandled-boom'))),
});
mod.earlyLiteral();
globalThis.RN$AppRegistry = {
  getAppKeys: () => ['main'],
  runApplication() {
    mod.bigArray();
    mod.bigObject();
    mod.unhandledFail();
    mod.handledFail().catch(() => {});
    mod.chainedUnhandled().then(v => v);
    mod.chainedHandled().then(v => v).catch(() => {});
    mod.frozenHandled().catch(() => {});
    mod.frozenUnhandled();
  },
};
`);
    execFileSync(process.execPath, [join(root, 'src/pack.mts'), 'ios', script, packed], {stdio: 'ignore'});
    const frame = (name, arg) => {
      const source = `$$petasos(${JSON.stringify(name)}, ${JSON.stringify(arg)})`;
      return Buffer.byteLength(source) + '\n' + source + '\n';
    };
    const run = initialProps => execFileSync(tester, ['--bundlePath', packed, '--interactive', '--minLogLevel', 'error'], {
      input: frame('launch', {initialProps}) + frame('advance', {ms: 2500}) + frame('report', null),
      encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'],
    }).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));

    // Ordinary E2E run (no diagnostics, no contracts)
    const ordinary = run({app: 1});
    assert.equal(ordinary.some(m => m.type === 'native-contract'), false);
    const ordinaryReport = ordinary.filter(m => m.type === 'lc').at(-1).value;
    const ordRej = ordinaryReport.unhandledRejections ?? [];
    assert.ok(ordRej.some(r => /native-unhandled-boom/.test(r)), `ordinary run lost unhandled native rejection: ${JSON.stringify(ordRej)}`);
    assert.ok(ordRej.some(r => /native-chained-boom/.test(r)), `ordinary run lost chained unhandled rejection: ${JSON.stringify(ordRej)}`);
    assert.ok(!ordRej.some(r => /native-handled-ok/.test(r)), `ordinary run reported handled rejection: ${JSON.stringify(ordRej)}`);
    assert.ok(!ordRej.some(r => /native-chained-ok/.test(r)), `ordinary run reported chained handled rejection: ${JSON.stringify(ordRej)}`);

    // Contract-enabled session
    const contractRun = run({
      __petasosDiagnostics: true,
      __petasosContracts: {allowValues: ['RegMod.earlyLiteral']},
      app: 2,
    });
    const events = contractRun.filter(m => m.type === 'native-contract');
    assert.equal(events.some(m => m.module === 'RegMod' && m.method === 'earlyLiteral'), false, 'pre-launch stripped shape for allowValues entry must not be flushed');
    const bigArr = events.find(m => m.module === 'RegMod' && m.method === 'bigArray');
    assert.equal(bigArr?.shape.truncated, true, 'arrays > 32 items must be marked truncated');
    const bigObj = events.find(m => m.module === 'RegMod' && m.method === 'bigObject');
    assert.equal(bigObj?.shape.truncated, true, 'objects > 64 keys must be marked truncated');

    const contractReport = contractRun.filter(m => m.type === 'lc').at(-1).value;
    const conRej = contractReport.unhandledRejections ?? [];
    assert.ok(conRej.some(r => /native-unhandled-boom/.test(r)), `contract run lost unhandled native rejection: ${JSON.stringify(conRej)}`);
    assert.ok(conRej.some(r => /native-chained-boom/.test(r)), `contract run lost chained unhandled rejection: ${JSON.stringify(conRej)}`);
    assert.ok(!conRej.some(r => /native-handled-ok/.test(r)), `contract run falsely reported handled rejection: ${JSON.stringify(conRej)}`);
    assert.ok(!conRej.some(r => /native-chained-ok/.test(r)), `contract run falsely reported chained handled rejection: ${JSON.stringify(conRej)}`);
    assert.ok(!conRej.some(r => /native-frozen-handled-ok/.test(r)), `contract run falsely reported caught non-extensible promise rejection: ${JSON.stringify(conRej)}`);
    assert.ok(conRej.some(r => /native-frozen-unhandled-boom/.test(r)), `contract run lost uncaught non-extensible promise rejection: ${JSON.stringify(conRej)}`);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

console.log('ok  session diagnostics');
