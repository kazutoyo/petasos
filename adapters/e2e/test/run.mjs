import { petasos } from '../index.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const dir = mkdtempSync(join(process.cwd(), 'petasos-test-'))
const record = join(dir, 'hosts')
const output = join(dir, 'out')
const profileLog = join(dir, 'profile.jsonl')
try {
  const cli = spawnSync(process.execPath, [
    '../../node_modules/e2e/dist/cli/bin.js', 'run', '--fully-parallel', '--workers', '2', '--retries', '0', '--output', output,
  ], { env: { ...process.env, RECORD: record, PETASOS_HOST_TIMEOUT_MS: '250', PETASOS_PROFILE: profileLog }, encoding: 'utf8', timeout: 30_000 })
  if (cli.error) throw cli.error
  if (!existsSync(join(output, 'report.json'))) throw Error(cli.stdout + cli.stderr)
  const { run } = JSON.parse(readFileSync(join(output, 'report.json')))
  console.log('e2e', run.runner.version, run.durationMs + 'ms')
  assert.deepEqual(run.errors, [])
  const cases = Object.fromEntries(run.results.map(r => [r.titlePath[0], r.attempts[0]]))
  for (const [name, attempt] of Object.entries(cases)) {
    console.log(name, attempt.durationMs + 'ms', attempt.error?.code ?? attempt.status, attempt.error?.message ?? '')
    assert.equal(attempt.cleanup, 'complete')
  }
  assert.equal(cases.timer.status, 'passed')
  assert.equal(cases.storage.status, 'passed')
  assert.equal(cases.permissions.status, 'passed')
  const pngs = cases.storage.artifacts.filter(a => a.kind === 'screenshot')
  assert.equal(pngs.length, 4)
  for (const png of pngs) {
    assert.equal(readFileSync(join(output, 'results', png.path)).toString('hex', 0, 8), '89504e470d0a1a0a')
  }
  const names = pngs.map(a => a.path.split('/').at(-1))
  assert.equal(names[0], 'cleared.png')
  assert.equal(names[1], 'cleared-2.png')
  assert.equal(names[2], '01-初期状態.png')
  assert.match(names[3], /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/i)
  assert.equal(cases.disabled.error.code, 'ACTION_FAILED')
  assert.match(cases.disabled.error.message, /disabled/)
  assert.equal(cases.unsupported.error.code, 'UNSUPPORTED_CAPABILITY')
  assert.match(cases.crash.error.message, /host crashed with exit code 37/)
  assert.match(cases.hang.error.message, /host timed out during perform.*host ready.*started.*stuck in tap/s)
  // The test caught the error and went on with a new app, and still fails with the reason.
  assert.equal(cases.swallowed.status, 'failed')
  assert.match(cases.swallowed.error.message, /Not in petasos: Pay\.now/)
  assert.ok(cases.crash.durationMs < 2000 && cases.hang.durationMs < 2000)
  assert.equal(cli.status, 3)
  assert.throws(() => petasos().validateApp({ permissions: { camra: 'deny' } }, { targetName: 'a' }), /target "a" app.permissions: petasos knows no permission "camra"/)
  assert.throws(() => petasos().validateApp({ permissions: { camera: 'no' } }, { targetName: 'a' }), /must be one of grant, deny, reset/)
  // Exercise lifecycle paths that interrupt a normal CLI run.
  const options = { tester: './test/host.mjs', bundle: 'fake.bundle', platform: 'ios', env: { RECORD: record } }
  const controller = new AbortController()
  const context = { signal: controller.signal, appLog() {}, artifactsDir: dir, timeoutMs: 1000 }
  const brokenProfile = join(dir, 'broken-profile.jsonl')
  const broken = petasos({ ...options, appKey: 'broken', env: { RECORD: record, PETASOS_PROFILE: brokenProfile } })
  await assert.rejects(broken.startAttempt(context), /launch failed/)
  await broken.endAttempt(context)
  await broken.dispose(context)
  const brokenEntries = readFileSync(brokenProfile, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.ok(brokenEntries.some(e => e.kind === 'command-start' && e.command === 'launch'))
  assert.ok(brokenEntries.some(e => e.kind === 'command' && e.command === 'launch' && e.ok === false))

  const cliEntries = readFileSync(profileLog, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.ok(cliEntries.some(e => e.kind === 'command-start' && e.command === 'launch'))
  assert.ok(cliEntries.some(e => e.kind === 'command' && e.command === 'launch' && e.ok === true))

  const engine = petasos({ ...options, env: { RECORD: record, PETASOS_PROFILE: join(dir, 'missing-dir', 'profile.jsonl'), PETASOS_NO_NETWORK_WAIT: '0' } })
  await engine.startAttempt(context)
  const tap = engine.perform({ id: 'Hang' }, { kind: 'tap' }, context)
  controller.abort()
  await assert.rejects(tap, { code: 'CANCELLED' })
  await engine.dispose(context)

  const hosts = readFileSync(record, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(hosts.length, 15)
  assert.equal(new Set(hosts.map(([, path]) => path)).size, 10)
  for (const [pid, path] of hosts) {
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
    assert.ok(!existsSync(path))
  }
  console.log('Verified 5 expected CLI failures, failed launch, abort, 0 hosts and 0 app directories left')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
