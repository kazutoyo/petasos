// Focused unit and CLI regression tests for `petasos open --fill / --tap` actions, disambiguation, secret protection, and failure reporting.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  consumeOpenActionsFile,
  createOpenActionsFile,
  formatOpenTargetError,
  parseOpenArgs,
  redactFillValues,
  redactStepArg,
  resolveOpenTarget,
  sanitizeFillError,
  selectFinalScreenshot,
} from '../src/open-actions.mts';

const root = join(import.meta.dirname, '..');
const cli = join(root, 'src/cli.mts');

// 1. CLI argument parsing: repeatable in order, empty/dash values, errors without leaking values
{
  const parsed = parseOpenArgs([
    'myapp://tasks',
    '--fill', 'タスク入力', '牛乳を買う',
    '--tap', '追加',
    '--fill', 'メモ', '',
    '--fill', '数量', '-5',
    '--tap=-1',
    '--fill=備考', 'memo',
    '--platform', 'android',
    '--json',
  ]);
  assert.deepEqual(parsed.rest, ['myapp://tasks']);
  assert.equal(parsed.platform, 'android');
  assert.equal(parsed.json, true);
  assert.deepEqual(parsed.actions, [
    {kind: 'fill', target: 'タスク入力', value: '牛乳を買う'},
    {kind: 'tap', target: '追加'},
    {kind: 'fill', target: 'メモ', value: ''},
    {kind: 'fill', target: '数量', value: '-5'},
    {kind: 'tap', target: '-1'},
    {kind: 'fill', target: '備考', value: 'memo'},
  ]);

  assert.throws(() => parseOpenArgs(['--tap']), /--tap needs a target/);
  assert.throws(() => parseOpenArgs(['--tap', '']), /--tap needs a target/);
  assert.throws(() => parseOpenArgs(['--fill']), /--fill needs a target and a value/);
  assert.throws(() => parseOpenArgs(['--fill', 'Email']), /--fill needs a target and a value/);
  assert.throws(() => parseOpenArgs(['--fill', '', 'TopSecret123']), err => {
    assert.match(err.message, /--fill needs a target and a value/);
    assert.ok(!err.message.includes('TopSecret123'));
    return true;
  });
  assert.throws(() => parseOpenArgs(['--unknown']), /There is no option --unknown/);
}

// 2. Secure 0600 temporary action handoff & cleanup
{
  const actions = [{kind: 'fill', target: 'Password', value: 's3cr3t!'}, {kind: 'tap', target: '追加'}];
  const handoff = createOpenActionsFile(actions);
  try {
    assert.equal(existsSync(handoff.file), true);
    if (process.platform !== 'win32') {
      assert.equal(statSync(handoff.dir).mode & 0o777, 0o700);
      assert.equal(statSync(handoff.file).mode & 0o777, 0o600);
    }
    const readBack = consumeOpenActionsFile(handoff.file);
    assert.deepEqual(readBack, actions);
    // File is unlinked immediately upon consumption
    assert.equal(existsSync(handoff.file), false);
  } finally {
    handoff.cleanup();
  }
  assert.equal(existsSync(handoff.dir), false);
}

// 3. Target resolution: exact visible text/label/testID, nested Pressable/Text vs separate targets, editable input filtering
{
  const rect = (y = 0) => ({x: 20, y, width: 200, height: 48});
  const tree = {
    id: 'root',
    role: 'generic',
    rect: {x: 0, y: 0, width: 400, height: 800},
    states: {hidden: false},
    children: [
      // Sibling label + editable textbox sharing the same name "メール"
      {id: '10', role: 'text', text: 'メール', rect: rect(20), states: {hidden: false}, children: []},
      {id: '11', role: 'textbox', name: 'メール', testId: 'email-input', placeholder: 'user@example.com', value: 'secret-typed-val', rect: rect(50), states: {hidden: false}, children: []},
      // Non-editable (disabled) input
      {id: '12', role: 'textbox', name: '固定値', testId: 'readonly-input', rect: rect(110), states: {hidden: false, disabled: true}, children: []},
      // Input inside a disabled ancestor container
      {id: '13', role: 'generic', rect: rect(170), states: {hidden: false, disabled: true}, children: [
        {id: '14', role: 'textbox', name: '親無効', rect: rect(170), states: {hidden: false}, children: []},
      ]},
      // Searchbox input
      {id: '15', role: 'searchbox', placeholder: '検索', rect: rect(230), states: {hidden: false}, children: []},
      // Hidden input (must be ignored)
      {id: '16', role: 'textbox', name: '隠し入力', rect: rect(290), states: {hidden: true}, children: []},
      // Android-style nested Pressable(generic, name="追加") -> Text(text="追加")
      {id: '20', role: 'generic', name: '追加', testId: 'add-btn', rect: rect(350), states: {hidden: false}, children: [
        {id: '21', role: 'text', text: '追加', rect: rect(360), states: {hidden: false}, children: []},
      ]},
      // Wrapper View(testId="送信") -> Pressable(button, name="送信") -> Text(text="送信")
      {id: '22', role: 'generic', testId: '送信', rect: rect(410), states: {hidden: false}, children: [
        {id: '23', role: 'button', name: '送信', rect: rect(410), states: {hidden: false}, children: [
          {id: '24', role: 'text', text: '送信', rect: rect(420), states: {hidden: false}, children: []},
        ]},
      ]},
      // Two SEPARATE sibling Pressable -> Text buttons ("削除")
      {id: '30', role: 'generic', name: '削除', rect: rect(470), states: {hidden: false}, children: [
        {id: '31', role: 'text', text: '削除', rect: rect(480), states: {hidden: false}, children: []},
      ]},
      {id: '32', role: 'generic', name: '削除', rect: rect(530), states: {hidden: false}, children: [
        {id: '33', role: 'text', text: '削除', rect: rect(540), states: {hidden: false}, children: []},
      ]},
      // Container with matching testId wrapping TWO separate matching buttons ("複製")
      {id: '40', role: 'generic', testId: '複製', rect: rect(590), states: {hidden: false}, children: [
        {id: '41', role: 'button', name: '複製', rect: rect(590), states: {hidden: false}, children: [
          {id: '42', role: 'text', text: '複製', rect: rect(600), states: {hidden: false}, children: []},
        ]},
        {id: '43', role: 'button', name: '複製', rect: rect(650), states: {hidden: false}, children: [
          {id: '44', role: 'text', text: '複製', rect: rect(660), states: {hidden: false}, children: []},
        ]},
      ]},
      // Android-style single button labeled "Save" containing TWO plain text children displaying "Save"
      {id: '50', role: 'button', name: 'Save', rect: rect(710), states: {hidden: false}, children: [
        {id: '51', role: 'text', text: 'Save', rect: rect(715), states: {hidden: false}, children: []},
        {id: '52', role: 'text', text: 'Save', rect: rect(725), states: {hidden: false}, children: []},
      ]},
      // Single button without explicit label (Android spoken name joins repeated text children)
      {id: '53', role: 'button', name: 'Apply, Apply', rect: rect(770), states: {hidden: false}, children: [
        {id: '54', role: 'text', text: 'Apply', rect: rect(775), states: {hidden: false}, children: []},
        {id: '55', role: 'text', text: 'Apply', rect: rect(785), states: {hidden: false}, children: []},
      ]},
      // Non-interactive container with TWO plain text children must remain ambiguous
      {id: '56', role: 'generic', name: '二連', rect: rect(830), states: {hidden: false}, children: [
        {id: '57', role: 'text', text: '二連', rect: rect(835), states: {hidden: false}, children: []},
        {id: '58', role: 'text', text: '二連', rect: rect(845), states: {hidden: false}, children: []},
      ]},
      // Two separate buttons that each contain repeated text children must stay ambiguous (2 buttons, not 4 texts)
      {id: '60', role: 'button', name: '保存', rect: rect(890), states: {hidden: false}, children: [
        {id: '61', role: 'text', text: '保存', rect: rect(895), states: {hidden: false}, children: []},
        {id: '62', role: 'text', text: '保存', rect: rect(905), states: {hidden: false}, children: []},
      ]},
      {id: '63', role: 'button', name: '保存', rect: rect(950), states: {hidden: false}, children: [
        {id: '64', role: 'text', text: '保存', rect: rect(955), states: {hidden: false}, children: []},
        {id: '65', role: 'text', text: '保存', rect: rect(965), states: {hidden: false}, children: []},
      ]},
    ],
  };

  // Nested Pressable -> Text disambiguates to Pressable (id 20)
  const tapAdd = resolveOpenTarget(tree, '追加', {kind: 'tap'});
  assert.equal(tapAdd.status, 'ok');
  assert.equal(tapAdd.entry.node.id, '20');

  // Wrapper -> Button -> Text disambiguates to Button (id 23)
  const tapSend = resolveOpenTarget(tree, '送信', {kind: 'tap'});
  assert.equal(tapSend.status, 'ok');
  assert.equal(tapSend.entry.node.id, '23');

  // Exact match by testID
  const tapByTestId = resolveOpenTarget(tree, 'add-btn', {kind: 'tap'});
  assert.equal(tapByTestId.status, 'ok');
  assert.equal(tapByTestId.entry.node.id, '20');

  // Partial/substring does NOT match
  assert.equal(resolveOpenTarget(tree, '追', {kind: 'tap'}).status, 'missing');

  // Two separate Pressable -> Text buttons fail as ambiguous with 2 logical candidates (not 4!)
  const tapDup = resolveOpenTarget(tree, '削除', {kind: 'tap'});
  assert.equal(tapDup.status, 'ambiguous');
  assert.deepEqual(tapDup.candidates.map(c => c.node.id), ['30', '32']);

  // Matching container wrapping two separate buttons still fails as ambiguous (does NOT collapse into container!)
  const tapContainerDup = resolveOpenTarget(tree, '複製', {kind: 'tap'});
  assert.equal(tapContainerDup.status, 'ambiguous');
  assert.deepEqual(tapContainerDup.candidates.map(c => c.node.id), ['41', '43']);

  // Repeated plain text children inside ONE interactive button collapse to that single button
  const tapSave = resolveOpenTarget(tree, 'Save', {kind: 'tap'});
  assert.equal(tapSave.status, 'ok');
  assert.equal(tapSave.entry.node.id, '50');

  const tapApply = resolveOpenTarget(tree, 'Apply', {kind: 'tap'});
  assert.equal(tapApply.status, 'ok');
  assert.equal(tapApply.entry.node.id, '53');

  // Repeated plain text children under a non-interactive container stay ambiguous
  const tapNonInteractiveDup = resolveOpenTarget(tree, '二連', {kind: 'tap'});
  assert.equal(tapNonInteractiveDup.status, 'ambiguous');
  assert.deepEqual(tapNonInteractiveDup.candidates.map(c => c.node.id), ['57', '58']);

  // Two separate buttons each containing repeated text children stay ambiguous with 2 button candidates
  const tapTwoRichBtns = resolveOpenTarget(tree, '保存', {kind: 'tap'});
  assert.equal(tapTwoRichBtns.status, 'ambiguous');
  assert.deepEqual(tapTwoRichBtns.candidates.map(c => c.node.id), ['60', '63']);

  // `--fill` filters editable inputs: ignores sibling Text("メール") and picks TextInput(11)
  const fillEmail = resolveOpenTarget(tree, 'メール', {kind: 'fill'});
  assert.equal(fillEmail.status, 'ok');
  assert.equal(fillEmail.entry.node.id, '11');

  // `--fill` matches by placeholder and searchbox role; `--tap` does NOT match placeholders
  const fillSearch = resolveOpenTarget(tree, '検索', {kind: 'fill'});
  assert.equal(fillSearch.status, 'ok');
  assert.equal(fillSearch.entry.node.id, '15');
  assert.equal(resolveOpenTarget(tree, '検索', {kind: 'tap'}).status, 'missing');

  const searchForm = {children: [fillSearch.entry.node, {id: 'submit', role: 'button', name: '検索'}]};
  assert.equal(resolveOpenTarget(searchForm, '検索', {kind: 'tap'}).entry.node.id, 'submit');

  // `--fill` does NOT match node.value
  const fillByVal = resolveOpenTarget(tree, 'secret-typed-val', {kind: 'fill'});
  assert.equal(fillByVal.status, 'missing');
  const missingMsg = formatOpenTargetError(fillByVal, 'secret-typed-val', 'fill');
  assert.equal(missingMsg.split('secret-typed-val').length, 2, 'only the supplied target may appear');

  // `--fill` rejects disabled / non-editable inputs (direct and inherited)
  const fillReadonly = resolveOpenTarget(tree, '固定値', {kind: 'fill'});
  assert.equal(fillReadonly.status, 'not-editable');
  assert.match(formatOpenTargetError(fillReadonly, '固定値', 'fill'), /non-editable or disabled/);

  const fillParentDisabled = resolveOpenTarget(tree, '親無効', {kind: 'fill'});
  assert.equal(fillParentDisabled.status, 'not-editable');

  // `--fill` rejects hidden input
  assert.equal(resolveOpenTarget(tree, '隠し入力', {kind: 'fill'}).status, 'missing');

  // `--fill` rejects non-input element with helpful error listing editable inputs (and never leaking node.value!)
  const fillBtn = resolveOpenTarget(tree, '追加', {kind: 'fill'});
  assert.equal(fillBtn.status, 'not-input');
  const notInputMsg = formatOpenTargetError(fillBtn, '追加', 'fill');
  assert.match(notInputMsg, /matched no editable text input/);
  assert.match(notInputMsg, /#email-input/);
  assert.ok(!notInputMsg.includes('secret-typed-val'));

  // Step arg redaction, fill error sanitization, and final screenshot selection (findLast + numeric order)
  assert.equal(redactStepArg('openFill', {target: 'Password', value: 'MySecret!'}), '{"target":"Password","value":"[redacted]"}');
  assert.equal(redactStepArg('fill', {id: '11', text: 'MySecret!'}), '{"id":"11","text":"[redacted]"}');
  for (const value of ['12', 'app', '字', '']) {
    assert.equal(sanitizeFillError(new Error(`echo: ${value}`), value).message, value ? 'echo: [redacted]' : 'echo: ');
  }
  assert.equal(sanitizeFillError(new Error('rejected MySecret! here'), 'MySecret!').message, 'rejected [redacted] here');
  assert.equal(
    redactFillValues('bad password123 and pass with e', ['pass', 'password123', 'e']),
    'bad [redacted] and [redacted] with [redacted]',
  );
  assert.equal(
    sanitizeFillError(new Error('crash: pass + password123'), new Set(['pass', 'password123'])).message,
    'crash: [redacted] + [redacted]',
  );
  assert.equal(selectFinalScreenshot(['01-launch.png', '08-observe.png', '09-openTap.png', '10-observe.png', '11-report.png']), '10-observe.png');
  assert.equal(selectFinalScreenshot(['01-launch.png', '99-observe.png', '100-observe.png', '101-report.png']), '100-observe.png');
  assert.equal(selectFinalScreenshot(['01-launch.png', '02-openTap.png']), '02-openTap.png');
  assert.equal(selectFinalScreenshot([]), undefined);
}

// 4. End-to-end `petasos open` CLI integration tests (with fake host):
//    - ordered repeatable --fill/--tap, Japanese targets, nested Pressable/Text disambiguation
//    - final screenshot selection (findLast)
//    - secret fill value protection on both success and failure (including host error echoing value)
//    - secure 0600 handoff not exposed to host env and cleaned up
//    - failure preserves JSON, final tree, final screenshot, and report
{
  const appDir = mkdtempSync(join(tmpdir(), 'petasos-open-actions-cli-'));
  const fakeHost = join(appDir, 'fake-host');
  const tester = join(fakeHost, 'private/react-native-fantom/build/tester-opt/fantom_tester');
  const compiler = join(fakeHost, 'private/react-native-fantom/build/hermesc/hermesc');
  const logFile = join(appDir, 'host-log.json');
  mkdirSync(join(appDir, 'petasos'), {recursive: true});
  mkdirSync(join(fakeHost, 'private/react-native-fantom/build/tester-opt'), {recursive: true});
  mkdirSync(join(fakeHost, 'private/react-native-fantom/build/hermesc'), {recursive: true});
  writeFileSync(join(appDir, 'package.json'), JSON.stringify({name: 'sample', dependencies: {}}));
  writeFileSync(join(appDir, 'petasos/mocks.js'), '');
  writeFileSync(join(appDir, 'petasos/bundle.sh'), '#!/bin/bash\necho "/* bundle */" > "$2"\n');
  chmodSync(join(appDir, 'petasos/bundle.sh'), 0o755);
  writeFileSync(compiler, '#!/bin/bash\nfor a in "$@"; do if [ "$prev" = "-out" ]; then cp /dev/null "$a"; fi; prev="$a"; done\n');
  chmodSync(compiler, 0o755);

  writeFileSync(tester, `#!/usr/bin/env node
import {writeFileSync} from 'node:fs';
const events = [];
const state = {title: '', secret: '', items: [], shotCount: 0, link: null, crashedError: null, sawActionsEnv: 'PETASOS_OPEN_ACTIONS_FILE' in process.env};
const saveLog = () => writeFileSync(${JSON.stringify(logFile)}, JSON.stringify({sawActionsEnv: state.sawActionsEnv, events}));
const rect = (y = 0) => ({x: 20, y, width: 200, height: 48});
function makeTree() {
  return {
    id: 'root',
    role: 'generic',
    rect: {x: 0, y: 0, width: 390, height: 844},
    states: {hidden: false},
    children: [
      {id: '1', role: 'text', text: 'タスク入力', rect: rect(20), states: {hidden: false}, children: []},
      {id: '2', role: 'textbox', name: 'タスク入力', testId: 'task-input', value: state.title, rect: rect(60), states: {hidden: false}, children: []},
      {id: '3', role: 'textbox', name: 'パスワード', testId: 'pw-input', rect: rect(120), states: {hidden: false, secure: true}, children: []},
      {id: '4', role: 'textbox', name: '編集不可', rect: rect(180), states: {hidden: false, disabled: true}, children: []},
      {id: '5', role: 'generic', name: '追加', testId: 'add-btn', rect: rect(240), states: {hidden: false}, children: [
        {id: '6', role: 'text', text: '追加', rect: rect(250), states: {hidden: false}, children: []},
      ]},
      {id: '7', role: 'button', name: '重複', rect: rect(300), states: {hidden: false}, children: [
        {id: '8', role: 'text', text: '重複', rect: rect(310), states: {hidden: false}, children: []},
      ]},
      {id: '9', role: 'button', name: '重複', rect: rect(360), states: {hidden: false}, children: [
        {id: '10', role: 'text', text: '重複', rect: rect(370), states: {hidden: false}, children: []},
      ]},
      ...state.items.map((item, idx) => ({id: String(100 + idx), role: 'text', text: 'DONE:' + item, rect: rect(420 + idx * 40), states: {hidden: false}, children: []})),
    ],
  };
}
let buf = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const nl = buf.indexOf(10);
    if (nl < 0) break;
    const len = Number(buf.subarray(0, nl).toString());
    if (buf.length < nl + 1 + len) break;
    const body = buf.subarray(nl + 1, nl + 1 + len).toString();
    buf = buf.subarray(nl + 1 + len);
    const m = /^\\$\\$petasos\\("([^"]+)", (.*)\\)$/.exec(body);
    if (!m) continue;
    const [, cmd, raw] = m;
    const arg = raw === 'undefined' ? undefined : JSON.parse(raw);
    events.push({cmd, arg});
    saveLog();
    const reply = (ok, payload) => {
      console.log(JSON.stringify(ok ? {type: 'lc', ok: true, value: payload, virtualMs: 16, inFlight: 0} : {type: 'lc', ok: false, ...payload, virtualMs: 16, inFlight: 0}));
      console.log(JSON.stringify({type: 'repl-eval-complete'}));
    };
    if (state.crashedError && cmd !== 'report' && cmd !== 'screenshot') {
      reply(false, {code: 'APP_CRASHED', error: state.crashedError, stack: 'at crash'});
      continue;
    }
    if (cmd === 'launch') {
      state.link = arg.url;
      console.log(JSON.stringify({type: 'console-log', level: 'warning', message: 'Sample launch warning'}));
      reply(true, {});
    } else if (cmd === 'observe') {
      reply(true, {root: makeTree(), viewport: {width: 390, height: 844}, keyboardVisible: false});
    } else if (cmd === 'fill') {
      if (arg.text === 'TRIGGER_HOST_ECHO_SECRET_999') {
        reply(false, {code: 'INTERNAL', error: 'host failed for ' + arg.text, stack: 'at fill'});
        continue;
      }
      if (arg.text === 'TRIGGER_PERSISTENT_CRASH_SECRET_888') {
        state.crashedError = 'fatal app crash on ' + arg.text;
        reply(false, {code: 'APP_CRASHED', error: state.crashedError, stack: 'at fill'});
        continue;
      }
      if (arg.id === '2') state.title = arg.text;
      if (arg.id === '3') state.secret = arg.text;
      reply(true, {});
    } else if (cmd === 'perform') {
      if (arg.kind === 'tap' && arg.id === '5') state.items.push(state.title);
      reply(true, {});
    } else if (cmd === 'screenshot') {
      state.shotCount++;
      writeFileSync(arg, 'SHOT:' + state.shotCount + ':items=' + state.items.length);
      reply(true, {});
    } else if (cmd === 'report') {
      reply(true, {unsupported: [], empty: [], unhandledRejections: []});
    } else {
      reply(true, {});
    }
  }
});
`);
  chmodSync(tester, 0o755);

  const privateTmp = join(appDir, 'tmp');
  mkdirSync(privateTmp, {recursive: true});
  const env = {...process.env, PETASOS_RN: fakeHost, TMPDIR: privateTmp, TMP: privateTmp, TEMP: privateTmp};
  const beforeTmp = new Set(readdirSync(privateTmp).filter(n => n.startsWith('petasos-open-')));
  try {
    // 4a. Happy path: link + repeatable fill/tap in order, Japanese nested Pressable/Text, JSON output, final screenshot
    const okRes = spawnSync(process.execPath, [
      cli, 'open', 'myapp://todo',
      '--platform', 'android',
      '--fill', 'タスク入力', '牛乳',
      '--fill', 'パスワード', 'UltraSecretPass!42',
      '--tap', '追加',
      '--fill', 'タスク入力', 'パン',
      '--tap', '追加',
      '--json',
    ], {cwd: appDir, env, encoding: 'utf8'});
    assert.equal(okRes.status, 0, okRes.stderr || okRes.stdout);
    assert.ok(!okRes.stdout.includes('UltraSecretPass!42'), 'fill secret leaked to stdout');
    assert.ok(!okRes.stderr.includes('UltraSecretPass!42'), 'fill secret leaked to stderr');
    const okJson = JSON.parse(okRes.stdout);
    assert.equal(okJson.ok, true);
    assert.equal(okJson.failed, false);
    assert.equal(okJson.platform, 'android');
    assert.equal(okJson.screenshot, 'petasos/build/android.png');
    assert.equal(okJson.logs.length, 1);
    assert.ok(okJson.screen.some(l => l.includes('"DONE:牛乳"')), `expected DONE:牛乳 in screen: ${JSON.stringify(okJson.screen)}`);
    assert.ok(okJson.screen.some(l => l.includes('"DONE:パン"')), `expected DONE:パン in screen: ${JSON.stringify(okJson.screen)}`);
    // Verify final screenshot (findLast) captured AFTER both taps (items=2)!
    assert.match(readFileSync(join(appDir, 'petasos/build/android.png'), 'utf8'), /:items=2$/);
    const hostLog = JSON.parse(readFileSync(logFile, 'utf8'));
    assert.equal(hostLog.sawActionsEnv, false, 'PETASOS_OPEN_ACTIONS_FILE must not leak to host process');
    const actionCmds = hostLog.events.filter(e => e.cmd === 'fill' || e.cmd === 'perform');
    assert.deepEqual(actionCmds, [
      {cmd: 'fill', arg: {id: '2', text: '牛乳'}},
      {cmd: 'fill', arg: {id: '3', text: 'UltraSecretPass!42'}},
      {cmd: 'perform', arg: {id: '5', kind: 'tap'}},
      {cmd: 'fill', arg: {id: '2', text: 'パン'}},
      {cmd: 'perform', arg: {id: '5', kind: 'tap'}},
    ]);

    // 4b. Failure on missing tap target: preserves JSON, final tree, final screenshot, report, and hides fill secret
    const missRes = spawnSync(process.execPath, [
      cli, 'open',
      '--platform', 'android',
      '--fill', 'パスワード', 'SecretBeforeMissing!99',
      '--tap', '存在しないボタン',
      '--json',
    ], {cwd: appDir, env, encoding: 'utf8'});
    assert.equal(missRes.status, 1);
    assert.ok(!missRes.stdout.includes('SecretBeforeMissing!99'), 'secret leaked on tap failure');
    assert.ok(!missRes.stderr.includes('SecretBeforeMissing!99'), 'secret leaked to stderr on tap failure');
    const missJson = JSON.parse(missRes.stdout);
    assert.equal(missJson.ok, false);
    assert.equal(missJson.failed, true);
    assert.equal(missJson.screenshot, 'petasos/build/android.png');
    assert.equal(existsSync(join(appDir, 'petasos/build/android.png')), true);
    assert.equal(missJson.logs.length, 1, 'report logs must be preserved on failure');
    assert.ok(missJson.screen.some(l => l.includes('--tap target "存在しないボタン" was not found')), `missing helpful error: ${JSON.stringify(missJson.screen)}`);
    assert.ok(missJson.screen.some(l => l.includes('#add-btn')), `missing final tree on failure: ${JSON.stringify(missJson.screen)}`);

    // 4c. Failure on ambiguous target
    const ambigRes = spawnSync(process.execPath, [
      cli, 'open', '--platform', 'android', '--tap', '重複', '--json',
    ], {cwd: appDir, env, encoding: 'utf8'});
    assert.equal(ambigRes.status, 1);
    const ambigJson = JSON.parse(ambigRes.stdout);
    assert.equal(ambigJson.ok, false);
    assert.equal(ambigJson.failed, true);
    assert.equal(ambigJson.screenshot, 'petasos/build/android.png');
    assert.ok(ambigJson.screen.some(l => l.includes('is ambiguous (matched 2 visible targets)')));

    // 4d. Failure on non-editable input + fill value redaction on fill failure
    const readonlyRes = spawnSync(process.execPath, [
      cli, 'open', '--platform', 'android', '--fill', '編集不可', 'SecretReadonlyValue!77', '--json',
    ], {cwd: appDir, env, encoding: 'utf8'});
    assert.equal(readonlyRes.status, 1);
    assert.ok(!readonlyRes.stdout.includes('SecretReadonlyValue!77'), 'fill value leaked on readonly error');
    assert.ok(!readonlyRes.stderr.includes('SecretReadonlyValue!77'), 'fill value leaked to stderr on readonly error');
    const readonlyJson = JSON.parse(readonlyRes.stdout);
    assert.equal(readonlyJson.failed, true);
    assert.ok(readonlyJson.screen.some(l => l.includes('matched only non-editable or disabled input')));
    assert.ok(readonlyJson.screen.some(l => l.includes('[redacted]')));

    // 4e. Failure when host error itself tries to echo fill value: redacted!
    const hostErrRes = spawnSync(process.execPath, [
      cli, 'open', '--platform', 'android', '--fill', 'タスク入力', 'TRIGGER_HOST_ECHO_SECRET_999', '--json',
    ], {cwd: appDir, env, encoding: 'utf8'});
    assert.equal(hostErrRes.status, 1);
    assert.ok(!hostErrRes.stdout.includes('TRIGGER_HOST_ECHO_SECRET_999'), 'fill value leaked from host error');
    assert.ok(!hostErrRes.stderr.includes('TRIGGER_HOST_ECHO_SECRET_999'), 'fill value leaked to stderr from host error');
    const hostErrJson = JSON.parse(hostErrRes.stdout);
    assert.equal(hostErrJson.failed, true);
    assert.equal(hostErrJson.logs.length, 1);
    assert.equal(hostErrJson.screenshot, 'petasos/build/android.png');

    // 4f. Persistent crash repeating filled secret in recovery `observe`: redacted across both steps!
    const crashRes = spawnSync(process.execPath, [
      cli, 'open', '--platform', 'android', '--fill', 'タスク入力', 'TRIGGER_PERSISTENT_CRASH_SECRET_888', '--json',
    ], {cwd: appDir, env, encoding: 'utf8'});
    assert.equal(crashRes.status, 1);
    assert.ok(!crashRes.stdout.includes('TRIGGER_PERSISTENT_CRASH_SECRET_888'), 'fill value leaked from recovery observe error');
    assert.ok(!crashRes.stderr.includes('TRIGGER_PERSISTENT_CRASH_SECRET_888'), 'fill value leaked to stderr from recovery observe error');
    const crashJson = JSON.parse(crashRes.stdout);
    assert.equal(crashJson.failed, true);
    assert.equal(crashJson.logs.length, 1);
    assert.equal(crashJson.screenshot, 'petasos/build/android.png');
    assert.ok(crashJson.screen.some(l => l.includes('FAIL') && l.includes('observe')), `expected recovery observe failure: ${JSON.stringify(crashJson.screen)}`);
    assert.ok(crashJson.screen.filter(l => l.includes('fatal app crash on [redacted]')).length >= 2, `expected redacted crash in fill and recovery observe: ${JSON.stringify(crashJson.screen)}`);

    // Verify no leftover temp handoff dirs inside this test's isolated tmpdir
    const afterTmp = readdirSync(privateTmp).filter(n => n.startsWith('petasos-open-') && !beforeTmp.has(n));
    assert.deepEqual(afterTmp, [], `leftover petasos-open temp dirs: ${JSON.stringify(afterTmp)}`);
  } finally {
    rmSync(appDir, {recursive: true, force: true});
  }
}

console.log('ok  open-actions');
