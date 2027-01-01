// Lifecycle unit tests plus an isolated project.mjs integration test with a fake runner; no simulator or real host is used.
import assert from 'node:assert/strict';
import {chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseOpenArgs} from '../src/open-actions.mjs';
import {
  endpoint,
  outputMode,
  OUTPUT_MODES,
  RELOAD_EXIT_CODE,
  sessionBuildPath,
  sessionName,
  sessionRunFlags,
  sessionScreenshotPath,
} from '../src/session-lifecycle.mjs';

// 1. Session names: the omitted name stays compatible, useful Unicode names work, unsafe names do not.
assert.equal(sessionName(), 'default');
assert.equal(sessionName(undefined), 'default');
assert.equal(sessionName('default'), 'default');
assert.equal(sessionName('画面-1_test.2'), '画面-1_test.2');
for (const bad of ['', 'two words', 'a/b', 'a\\b', '.hidden', '-leading', 'bad:name', 'x'.repeat(65), 'line\nbreak']) {
  assert.throws(() => sessionName(bad), /Expected --session/, JSON.stringify(bad));
}
assert.throws(() => sessionName(/** @type {any} */ (42)), /Expected --session/);

// 2. Output modes and run flags: defaults stay full/default, diff keeps the legacy --diff compatibility flag.
assert.deepEqual(OUTPUT_MODES, ['full', 'diff', 'interactive', 'none']);
assert.equal(outputMode(), 'full');
for (const mode of OUTPUT_MODES) assert.equal(outputMode(mode), mode);
assert.throws(() => outputMode('json'), /serve --output full\|diff\|interactive\|none/);
assert.deepEqual(sessionRunFlags(undefined, undefined), ['--session=default', '--output=full']);
assert.deepEqual(sessionRunFlags('alpha', 'diff'), ['--session=alpha', '--output=diff', '--diff']);
assert.deepEqual(sessionRunFlags('alpha', 'none'), ['--session=alpha', '--output=none']);
assert.throws(() => sessionRunFlags('bad/name', 'full'), /Expected --session/);

// 3. Endpoints are per project + session, canonicalize the project, stay short, and live in a private user directory.
{
  const root = mkdtempSync(join(tmpdir(), 'petasos-lifecycle-endpoint-'));
  try {
    const project = join(root, 'project');
    mkdirSync(project);
    const aliased = join(root, 'project-link');
    symlinkSync(project, aliased);
    const alpha = endpoint(project, 'alpha');
    assert.equal(endpoint(project, 'alpha'), alpha);
    assert.equal(endpoint(aliased, 'alpha'), alpha);
    assert.notEqual(endpoint(project, 'beta'), alpha);
    assert.notEqual(endpoint(project), alpha);
    assert.match(alpha, /^\/tmp\/petasos-[^/]+\/[0-9a-f]{24}\.sock$/);
    assert.ok(alpha.length < 100);
    const dir = join(alpha, '..');
    assert.equal(lstatSync(dir).isDirectory(), true);
    if (process.platform !== 'win32') assert.equal(statSync(dir).mode & 0o077, 0);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}

// 4. Build slots: the default is byte-for-byte compatible; named sessions have deterministic independent artifacts.
{
  const project = join(tmpdir(), 'petasos-example');
  assert.equal(sessionBuildPath(project, 'ios'), join(project, 'build', 'ios.hbc'));
  assert.equal(sessionBuildPath(project, 'android', 'default'), join(project, 'build', 'android.hbc'));
  const alpha = sessionBuildPath(project, 'ios', 'alpha');
  assert.equal(alpha, sessionBuildPath(project, 'ios', 'alpha'));
  assert.notEqual(alpha, sessionBuildPath(project, 'ios', 'beta'));
  assert.notEqual(alpha, sessionBuildPath(project, 'android', 'alpha'));
  assert.match(alpha, /\/build\/ios-session-[0-9a-f]{12}\.hbc$/);
  assert.ok(!alpha.includes('alpha'), 'session names are not needed plaintext in artifact paths');
  assert.equal(sessionScreenshotPath(project), join(project, 'build', 'session.png'));
  assert.match(sessionScreenshotPath(project, 'alpha'), /\/build\/session-[0-9a-f]{12}\.png$/);
  assert.notEqual(sessionScreenshotPath(project, 'alpha'), sessionScreenshotPath(project, 'beta'));
}

// 5. open/serve argument parsing carries both inline and separated session/output values.
{
  const parsed = parseOpenArgs(['--session', 'alpha', '--output=none', '--platform', 'android']);
  assert.equal(parsed.session, 'alpha');
  assert.equal(parsed.output, 'none');
  assert.equal(parsed.platform, 'android');
  assert.deepEqual(parseOpenArgs(['--session=beta']).session, 'beta');
}

// 6. project.mjs reload integration in a copied source tree: fake run.mjs exits 75 once and records every launch.
// This verifies the lifecycle loop, runner flags, per-session build slot and secret-action filtering without a simulator.
{
  const outer = mkdtempSync(join(tmpdir(), 'petasos-lifecycle-project-'));
  const previousCwd = process.cwd();
  const previousRn = process.env.PETASOS_RN;
  const previousLog = process.env.PETASOS_LIFECYCLE_LOG;
  const previousCount = process.env.PETASOS_BUNDLE_COUNT;
  try {
    const fixtureRoot = join(outer, 'fixture');
    const fixtureSrc = join(fixtureRoot, 'src');
    mkdirSync(fixtureRoot, {recursive: true});
    cpSync(resolve(import.meta.dirname, '../src'), fixtureSrc, {recursive: true});
    for (const file of ['host.json', 'compat.json']) cpSync(resolve(import.meta.dirname, '..', file), join(fixtureRoot, file));

    const logFile = join(outer, 'launches.jsonl');
    const countFile = join(outer, 'bundle-count');
    writeFileSync(join(fixtureSrc, 'run.mjs'), `import {appendFileSync, existsSync, readFileSync} from 'node:fs';
const file = process.env.PETASOS_OPEN_ACTIONS_FILE;
const actions = file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
appendFileSync(process.env.PETASOS_LIFECYCLE_LOG, JSON.stringify({argv: process.argv.slice(2), actions}) + '\\n');
const first = !existsSync(process.env.PETASOS_LIFECYCLE_LOG + '.reloaded');
if (first) appendFileSync(process.env.PETASOS_LIFECYCLE_LOG + '.reloaded', 'yes');
process.exitCode = first ? ${RELOAD_EXIT_CODE} : 0;
`);

    const app = join(outer, 'app');
    const project = join(app, 'petasos');
    const fakeHost = join(outer, 'fake-host');
    mkdirSync(project, {recursive: true});
    mkdirSync(join(fakeHost, 'private/react-native-fantom/build/tester-opt'), {recursive: true});
    mkdirSync(join(fakeHost, 'private/react-native-fantom/build/hermesc'), {recursive: true});
    writeFileSync(join(app, 'package.json'), JSON.stringify({name: 'fixture', dependencies: {}}));
    writeFileSync(join(project, 'mocks.js'), '');
    writeFileSync(join(project, 'bundle.sh'), `#!/bin/bash
echo bundle >> "$PETASOS_BUNDLE_COUNT"
echo '/* fixture bundle */' > "$2"
`);
    const tester = join(fakeHost, 'private/react-native-fantom/build/tester-opt/fantom_tester');
    const compiler = join(fakeHost, 'private/react-native-fantom/build/hermesc/hermesc');
    writeFileSync(tester, '#!/bin/sh\nexit 0\n');
    writeFileSync(compiler, `#!/bin/bash
prev=
for a in "$@"; do
  if [ "$prev" = "-out" ]; then printf 'fixture-hbc' > "$a"; fi
  prev="$a"
done
`);
    chmodSync(tester, 0o755);
    chmodSync(compiler, 0o755);

    process.env.PETASOS_RN = fakeHost;
    process.env.PETASOS_LIFECYCLE_LOG = logFile;
    process.env.PETASOS_BUNDLE_COUNT = countFile;
    process.chdir(app);
    const {open, startSession} = await import(pathToFileURL(join(fixtureSrc, 'project.mjs')).href);

    await assert.rejects(() => open('--platform', 'android', '--session', 'alpha'), /--session is only valid with serve/);
    await assert.rejects(() => open('--platform', 'android', '--output', 'diff'), /--output is only valid with serve/);
    await assert.rejects(() => startSession('--platform', 'android', '--session', 'bad/name'), /Expected --session/);
    await assert.rejects(() => startSession('--platform', 'android', '--output', 'json'), /serve --output full\|diff\|interactive\|none/);

    await startSession(
      '--platform', 'android',
      '--session', 'alpha',
      '--output', 'diff',
      '--fill', 'Password', 'ReloadSecret!42',
      '--tap', 'Sign in',
      '--json',
    );

    const launches = readFileSync(logFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(launches.length, 2, 'exit 75 must bundle and launch again');
    const expectedBundle = sessionBuildPath(realpathSync(project), 'android', 'alpha');
    for (const launch of launches) {
      assert.equal(launch.argv[0], tester);
      assert.equal(launch.argv[1], expectedBundle);
      assert.ok(launch.argv.includes('--serve'));
      assert.ok(launch.argv.includes('--session=alpha'));
      assert.ok(launch.argv.includes('--output=diff'));
      assert.ok(launch.argv.includes('--diff'), 'diff output keeps the legacy runner flag');
    }
    assert.deepEqual(launches[0].actions, [
      {kind: 'fill', target: 'Password', value: 'ReloadSecret!42'},
      {kind: 'tap', target: 'Sign in'},
    ]);
    assert.deepEqual(launches[1].actions, [], 'reload does not replay inputs or taps');
    assert.equal(readFileSync(countFile, 'utf8').trim().split('\n').length, 2, 'Metro/bundle.sh runs again for the reload');
    assert.equal(existsSync(expectedBundle), true);
    assert.equal(existsSync(join(project, 'build', 'android.hbc')), false, 'a named session must not overwrite the default artifact');
    assert.equal(process.exitCode ?? 0, 0, 'a reload followed by a clean close is successful');
  } finally {
    process.chdir(previousCwd);
    if (previousRn === undefined) delete process.env.PETASOS_RN;
    else process.env.PETASOS_RN = previousRn;
    if (previousLog === undefined) delete process.env.PETASOS_LIFECYCLE_LOG;
    else process.env.PETASOS_LIFECYCLE_LOG = previousLog;
    if (previousCount === undefined) delete process.env.PETASOS_BUNDLE_COUNT;
    else process.env.PETASOS_BUNDLE_COUNT = previousCount;
    rmSync(outer, {recursive: true, force: true});
  }
}

console.log('ok  session-lifecycle');
