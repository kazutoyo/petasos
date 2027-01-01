// Exercise the MCP CLI with a temporary project and a fake pinned app.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { once } from 'node:events'

const root = join(import.meta.dirname, '..')
const dir = mkdtempSync(join(root, 'petasos-mcp-'))
try {
  await run()
} finally {
  rmSync(dir, { recursive: true, force: true })
}

async function run() {
  const profile = join(dir, 'profile.jsonl')
  writeFileSync(join(dir, 'e2e.config.mjs'), `
    import { petasos } from '../index.ts'
    export default { tests: '*.e2e.mjs', targets: [{name: 'fake', engine: petasos({
      platform: 'ios', bundle: 'fake.bundle', tester: '../test/host.mjs',
    })}] }
  `)
  writeFileSync(join(dir, 'restart.e2e.mjs'), `import { test } from 'e2e'
  test('restart-first', async ({ app }) => { await app.restart() })
  test('open-first', async ({ app }) => { await app.open() })
  `)
  writeFileSync(join(dir, 'hook.e2e.mjs'), `import { test } from 'e2e'
  test.beforeEach(async ({ app }) => { await app.open() })
  test('open in hook', async () => {})
  `)
  const server = spawn(process.execPath, ['--no-async-stack-traces', join(root, '../../node_modules/e2e/dist/cli/bin.js'), 'mcp'], {
    cwd: dir,
    env: { ...process.env, RECORD: join(dir, 'hosts'), PETASOS_PROFILE: profile },
    stdio: ['pipe', 'pipe', 'inherit'], timeout: 20000,
  })
  await once(server, 'spawn')
  const closed = once(server, 'close')
  try {
    const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]()
    let id = 0
    async function rpc(method, params) {
      server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
      while (true) {
        const { value, done } = await lines.next()
        assert.ok(!done, 'MCP server closed before replying')
        const message = JSON.parse(value)
        if (message.id !== id) continue
        assert.ifError(message.error)
        assert.ok(!message.result.isError, message.result.content?.[0]?.text)
        return message.result
      }
    }
    const tool = (name, args = {}) => rpc('tools/call', { name, arguments: args })
    const launches = () => readFileSync(profile, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      .filter(row => row.kind === 'command' && row.command === 'launch').length
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    server.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    for (const observeFirst of [false, true]) {
      const before = observeFirst ? 2 : 0
      await tool('open_session')
      assert.equal(launches(), before + 1)
      if (observeFirst) await tool('call', { tool: 'observe' })
      assert.equal(launches(), before + 1)
      await tool('call', { tool: 'run_code', args: { code: 'await app.open();' } })
      assert.equal(launches(), before + 2)
      await tool('close_session')
    }
    for (const test of ['restart.e2e.mjs:2', 'restart.e2e.mjs:3', 'hook.e2e.mjs:3']) {
      const before = launches()
      await tool('open_session', { test })
      assert.equal(launches(), before + 2)
      await tool('close_session')
    }
    for (const row of readFileSync(join(dir, 'hosts'), 'utf8').trim().split('\n')) {
      const [pid, path] = JSON.parse(row)
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
      assert.ok(!existsSync(path))
    }
    console.log('PASS MCP initial launch and explicit reopen')
  } finally {
    server.stdin.end()
    await closed
  }
}
