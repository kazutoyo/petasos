// Contract and lifecycle tests for the @e2e-dev/core 0.27+ engine path in adapters/e2e/index.ts.
// Pass E2E_027_CORE=/path/to/@e2e-dev/core (0.27.x) when running against a workspace that has 0.26 installed.
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const coreOverride = process.env.E2E_027_CORE
const corePkgPath = coreOverride
  ? join(resolve(coreOverride), 'package.json')
  : join(import.meta.dirname, '../node_modules/@e2e-dev/core/package.json')

if (!existsSync(corePkgPath)) {
  if (coreOverride) throw new Error(`E2E_027_CORE package.json not found at ${corePkgPath}`)
  console.log('SKIP e2e-027 tests: @e2e-dev/core 0.27 not found (set E2E_027_CORE)')
  process.exit(0)
}
const corePkg = JSON.parse(readFileSync(corePkgPath, 'utf8'))
const coreRoot = resolve(corePkgPath, '..')
if (!/^0\.(2[7-9]|[3-9]\d)/.test(corePkg.version)) {
  if (coreOverride) throw new Error(`E2E_027_CORE must point to @e2e-dev/core >=0.27.0, got ${corePkg.version}`)
  console.log(`SKIP e2e-027 tests: installed @e2e-dev/core is ${corePkg.version} (set E2E_027_CORE)`)
  process.exit(0)
}

if (coreOverride) {
  const engineEntryUrl = pathToFileURL(join(coreRoot, 'dist/engine/index.js')).href
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@e2e-dev/core/engine') return { url: engineEntryUrl, shortCircuit: true }
      return nextResolve(specifier, context)
    },
  })
}

const { petasos } = await import('../adapters/e2e/index.ts')
const { checkExtension, engineProblem, handleShapeProblem } = await import(pathToFileURL(join(coreRoot, 'dist/engine/results.js')).href)
const { EngineError } = await import(pathToFileURL(join(coreRoot, 'dist/engine/contract.js')).href)

const dir = mkdtempSync(join(tmpdir(), 'petasos-e2e-027-'))
const fakeHost = join(dir, 'fake-host.mjs')
const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex')

writeFileSync(fakeHost, `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const filesDir = process.env.PETASOS_FILES_DIR
const logFile = process.env.FAKE_COMMAND_LOG
const storageFile = join(filesDir, 'state.json')
const readState = () => existsSync(storageFile) ? JSON.parse(readFileSync(storageFile, 'utf8')) : { value: '', launches: 0 }
const writeState = state => writeFileSync(storageFile, JSON.stringify(state))
const reply = (value, extra = {}) => {
  console.log(JSON.stringify({ type: 'lc', ok: true, value, ...extra }))
  console.log(JSON.stringify({ type: 'repl-eval-complete' }))
}
const fail = (code, error, extra = {}) => {
  console.log(JSON.stringify({ type: 'lc', ok: false, code, error, ...extra }))
  console.log(JSON.stringify({ type: 'repl-eval-complete' }))
}
let unsupported = []
let alertText = ''
let lastPermissions = null
let lastUrl = ''
const tree = () => {
  const state = readState()
  return {
    viewport: { width: 320, height: 640 },
    keyboardVisible: true,
    root: {
      id: 'root', role: 'generic', states: {}, rect: { x: 0, y: 0, width: 320, height: 640 },
      children: [
        { id: 'email', role: 'textbox', name: 'Email', value: state.value, states: {}, rect: { x: 20, y: 60, width: 280, height: 40 }, placeholder: 'you@example.com', children: [] },
        { id: 'secret', role: 'textbox', name: 'Password hunter2', value: 'hunter2', text: 'hunter2', states: { secure: true }, rect: { x: 20, y: 120, width: 280, height: 40 }, children: [] },
        { id: 'btn', role: 'button', name: 'Submit', testId: 'submit-btn', states: {}, rect: { x: 20, y: 180, width: 120, height: 44 }, children: [] },
        { id: 'hidden', role: 'text', text: 'Offscreen', states: { hidden: true }, rect: { x: 20, y: 900, width: 100, height: 20 }, children: [] },
        { id: 'list', role: 'generic', testId: 'list', states: {}, rect: { x: 0, y: 240, width: 320, height: 400 }, children: [] },
        { id: 'meta', role: 'text', text: JSON.stringify({ launches: state.launches, permissions: lastPermissions, alertText, lastUrl, filesDir }), states: {}, rect: { x: 0, y: 0, width: 100, height: 20 }, children: [] },
      ],
    },
  }
}
function run(cmd, arg) {
  if (logFile) appendFileSync(logFile, JSON.stringify({ cmd, arg, filesDir }) + '\\n')
  if (cmd === 'launch') {
    const state = readState()
    state.launches++
    writeState(state)
    lastPermissions = arg?.permissions ?? null
    console.log(JSON.stringify({ type: 'console-log', level: 'info', message: 'booted' }))
    console.log(JSON.stringify({ type: 'console-log', level: 'warn', message: 'careful' }))
    return reply({})
  }
  if (cmd === 'observe') {
    if (process.env.FAKE_SLOW_OBSERVE === '1') {
      setTimeout(() => reply(tree()), 250)
      return
    }
    return reply(tree())
  }
  if (cmd === 'fill') {
    const state = readState()
    state.value = arg.text
    writeState(state)
    return reply({})
  }
  if (cmd === 'perform' && arg?.id === 'hang-once') {
    setTimeout(() => reply({}), 250)
    return
  }
  if (cmd === 'perform' && arg?.id === 'lacking') {
    unsupported = ['Pay.now']
    return fail('UNSUPPORTED_NATIVE', 'Not in petasos: Pay.now', { unsupported })
  }
  if (cmd === 'alert') {
    alertText = arg.action
    return reply({})
  }
  if (cmd === 'openLink') {
    lastUrl = arg.url
    return reply({})
  }
  if (cmd === 'screenshot') {
    writeFileSync(arg, Buffer.from(${JSON.stringify(pngBytes.toString('hex'))}, 'hex'))
    return reply({})
  }
  if (cmd === 'record') return reply({ intervalMs: arg?.intervalMs ?? 32 })
  if (cmd === 'report') return reply({ unsupported })
  if (cmd === 'swipe') return reply({ moved: true })
  return reply({})
}
let buffer = Buffer.alloc(0)
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk])
  for (;;) {
    const nl = buffer.indexOf(10)
    if (nl < 0) return
    const len = Number(buffer.subarray(0, nl).toString())
    if (buffer.length < nl + 1 + len) return
    const body = buffer.subarray(nl + 1, nl + 1 + len).toString()
    buffer = buffer.subarray(nl + 1 + len)
    const m = /^\\$\\$petasos\\("([^"]+)", (.*)\\)$/.exec(body)
    if (m) run(m[1], m[2] === 'undefined' ? undefined : JSON.parse(m[2]))
  }
})
`)
chmodSync(fakeHost, 0o755)

const call = (timeoutMs = 5000) => ({ signal: AbortSignal.timeout(timeoutMs + 5000), timeoutMs, origin: 'test' })
const readLog = file => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []

try {
  // 1. Engine shape & metadata
  const bundleInside = join(dir, 'dist/app.hbc')
  const engine = petasos({ platform: 'ios', tester: fakeHost, bundle: bundleInside })
  assert.equal(engineProblem(engine), undefined, `engineProblem failed: ${engineProblem(engine)}`)
  assert.equal(engine.name, 'petasos')
  assert.equal(engine.platform, 'ios')
  assert.equal(typeof engine.version, 'string')
  assert.ok(engine.version.length > 0)
  assert.equal('prepare' in engine, false)
  assert.equal('spiVersion' in engine, false)

  // 2. appIdentity
  assert.equal(engine.appIdentity({ projectRoot: dir }), 'dist/app.hbc')
  assert.equal(petasos({ bundle: '/outside/path/app.hbc' }).appIdentity({ projectRoot: dir }), '/outside/path/app.hbc')
  assert.equal(petasos({ appKey: 'MyApp' }).appIdentity({ projectRoot: dir }), 'MyApp')
  assert.equal(petasos().appIdentity({ projectRoot: dir }), basename(dir))

  // 3. provision (no-op when bundle is set)
  assert.deepEqual(await engine.provision({ projectRoot: dir, signal: AbortSignal.timeout(5000) }), {})

  // 4. Full lifecycle + contract verification
  const commandLog = join(dir, 'commands.jsonl')
  const engineWithLog = petasos({
    platform: 'ios',
    tester: fakeHost,
    bundle: bundleInside,
    env: { ...process.env, FAKE_COMMAND_LOG: commandLog },
  })
  const runtime = await engineWithLog.start({ projectRoot: dir })
  const events1 = []
  const handle1 = await runtime.launch({ signal: AbortSignal.timeout(20_000), onEvent: e => events1.push(e) })
  const events2 = []
  const handle2 = await runtime.launch({ signal: AbortSignal.timeout(20_000), onEvent: e => events2.push(e) })

  assert.equal(handleShapeProblem(handle1), undefined, `handleShapeProblem failed: ${handleShapeProblem(handle1)}`)
  assert.equal(handle1.logs, true)

  // Console logs forwarded
  assert.deepEqual(events1.filter(e => e.type === 'console').map(e => [e.level, e.text]), [
    ['info', 'booted'],
    ['warning', 'careful'],
  ])

  // Concurrent handles are isolated
  const snap1 = await handle1.observe({}, call())
  const snap2 = await handle2.observe({}, call())
  const meta1 = JSON.parse(snap1.root.children.find(n => n.ref.id === 'meta').text)
  const meta2 = JSON.parse(snap2.root.children.find(n => n.ref.id === 'meta').text)
  assert.notEqual(meta1.filesDir, meta2.filesDir)
  assert.equal(snap1.keyboardVisible, true)
  const secretNode = snap1.root.children.find(n => n.ref.id === 'secret')
  assert.equal(secretNode.value, undefined)
  assert.equal(secretNode.text, undefined)
  assert.equal(secretNode.name, undefined)

  // Disposing handle2 does not affect handle1
  await handle2.dispose({ signal: AbortSignal.timeout(5000) })
  await handle2.dispose({ signal: AbortSignal.timeout(5000) }) // idempotent
  assert.equal(existsSync(meta2.filesDir), false)
  assert.equal(existsSync(meta1.filesDir), true)

  // locate + measureViewportIntersection
  const found = await handle1.locate({ kind: 'query', query: { kind: 'testId', value: { kind: 'string', value: 'submit-btn', exact: true } } }, call())
  assert.equal(found.length, 1)
  assert.equal(found[0].ref.id, 'btn')
  assert.deepEqual(await handle1.measureViewportIntersection({ id: 'btn', revision: '' }, call()), { intersects: true })
  assert.deepEqual(await handle1.measureViewportIntersection({ id: 'hidden', revision: '' }, call()), { intersects: false })
  await assert.rejects(handle1.measureViewportIntersection({ id: 'missing', revision: '' }, call()), { code: 'NODE_STALE' })

  // actions + v2 swipe (distance / durationMs)
  await handle1.perform({ id: 'email', revision: '' }, { kind: 'fill', value: 'hello@example.com', sensitive: false }, call())
  await handle1.perform({ id: 'btn', revision: '' }, { kind: 'press', key: 'Enter' }, call())
  await handle1.perform({ id: 'list', revision: '' }, { kind: 'swipe', direction: 'down', distance: 0.65, durationMs: 800 }, call())
  const lastSwipe = readLog(commandLog).filter(r => r.cmd === 'swipe').at(-1).arg
  assert.equal(lastSwipe.ms, 800)
  assert.equal(Math.round(lastSwipe.from.y - lastSwipe.to.y), Math.round(400 * 0.65))

  // performAt + v2 swipe
  await handle1.performAt({ x: 10, y: 20 }, { kind: 'tap' }, call())
  await handle1.performAt({ x: 100, y: 300 }, { kind: 'swipe', direction: 'down', distance: 0.5, durationMs: 400 }, call())
  const lastPtrSwipe = readLog(commandLog).filter(r => r.cmd === 'swipe').at(-1).arg
  assert.equal(lastPtrSwipe.ms, 400)
  assert.equal(Math.round(lastPtrSwipe.from.y - lastPtrSwipe.to.y), 320)
  await handle1.performAt({ x: 10, y: 20 }, { kind: 'swipeTo', target: { x: 10, y: 200 }, durationMs: 250 }, call())
  await assert.rejects(handle1.performAt({ x: 10, y: 20 }, { kind: 'hover' }, call()), { code: 'UNSUPPORTED_CAPABILITY' })

  // keyboard + navigate + back
  await handle1.keyboard.type({ text: 'abc', replace: true }, call())
  await handle1.keyboard.press({ key: 'Tab', modifiers: ['Shift'] }, call())
  await handle1.keyboard.dismiss(call())
  assert.deepEqual(readLog(commandLog).slice(-3).map(r => [r.cmd, r.arg]), [
    ['type', { text: 'abc', replace: true }],
    ['press', { key: 'Shift+Tab' }],
    ['dismissKeyboard', undefined],
  ])
  await handle1.navigate({ url: 'myapp://home' }, call())
  await handle1.back(call())
  const afterNav = await handle1.observe({}, call())
  assert.equal(JSON.parse(afterNav.root.children.find(n => n.ref.id === 'meta').text).lastUrl, 'myapp://home')

  // openApp validation & no-op when open
  const launchesBeforeOpen = readLog(commandLog).filter(r => r.cmd === 'launch').length
  await handle1.openApp(undefined, call())
  await handle1.openApp({}, call())
  assert.equal(readLog(commandLog).filter(r => r.cmd === 'launch').length, launchesBeforeOpen)
  await assert.rejects(handle1.openApp('bad', call()), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(handle1.openApp({ restart: 'yes' }, call()), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(handle1.openApp({ bogus: true }, call()), { code: 'UNSUPPORTED_CAPABILITY' })
  await assert.rejects(handle1.openApp({ permissions: { camra: 'deny' } }, call()), { code: 'INVALID_ARGUMENT' })

  // openApp({ restart: true, permissions }) keeps storage
  await handle1.openApp({ restart: true, permissions: { camera: 'deny' } }, call())
  const afterRestart = await handle1.observe({}, call())
  assert.equal(afterRestart.root.children.find(n => n.ref.id === 'email').value, 'hello@example.com')
  assert.deepEqual(JSON.parse(afterRestart.root.children.find(n => n.ref.id === 'meta').text).permissions, { camera: 'deny' })

  // closeApp keeps storage and leaves app closed
  await handle1.closeApp(call())
  await assert.rejects(handle1.observe({}, call()), { code: 'INVALID_STATE' })
  await assert.rejects(handle1.perform({ id: 'list', revision: '' }, { kind: 'swipe', direction: 'up', distance: 0.5, durationMs: 200 }, call()), { code: 'INVALID_STATE' })
  await assert.rejects(handle1.artifacts.screenshot({}, call()), { code: 'INVALID_STATE' })
  await handle1.openApp(undefined, call())
  const afterReopen = await handle1.observe({}, call())
  assert.equal(afterReopen.root.children.find(n => n.ref.id === 'email').value, 'hello@example.com')
  // Missing swipe target while app is open still returns retryable NODE_STALE
  await assert.rejects(
    handle1.perform({ id: 'gone', revision: '' }, { kind: 'swipe', direction: 'up', distance: 0.5, durationMs: 200 }, call()),
    err => err instanceof EngineError && err.code === 'NODE_STALE' && err.retryable === true,
  )

  // reset clears storage and leaves app closed
  await handle1.reset(call())
  await assert.rejects(handle1.observe({}, call()), { code: 'INVALID_STATE' })
  await assert.rejects(handle1.perform({ id: 'list', revision: '' }, { kind: 'swipe', direction: 'up', distance: 0.5, durationMs: 200 }, call()), { code: 'INVALID_STATE' })
  await handle1.openApp(undefined, call())
  const afterReset = await handle1.observe({}, call())
  assert.equal(afterReset.root.children.find(n => n.ref.id === 'email').value, '')

  // Relative navigate without app.linkBase throws APP_URL_REQUIRED
  await assert.rejects(handle1.navigate({ url: '/settings' }, call()), { code: 'APP_URL_REQUIRED' })

  // Sent v2 mutation timing out returns ACTION_MAY_HAVE_COMMITTED with OPERATION_TIMEOUT cause; queued unsent mutation stays OPERATION_TIMEOUT
  const sentTimeout = handle1.perform({ id: 'hang-once', revision: '' }, { kind: 'tap' }, call(60))
  const queuedTimeout = handle1.perform({ id: 'btn', revision: '' }, { kind: 'tap' }, call(60))
  await assert.rejects(sentTimeout, err =>
    err instanceof EngineError && err.code === 'ACTION_MAY_HAVE_COMMITTED' && err.retryable === false
    && err.cause instanceof EngineError && err.cause.code === 'OPERATION_TIMEOUT')
  await assert.rejects(queuedTimeout, err =>
    err instanceof EngineError && err.code === 'OPERATION_TIMEOUT' && err.retryable === false)
  // Wait for hang-once reply to settle on host before continuing
  await handle1.observe({}, call(2000))

  // artifacts.screenshot returns Blob; fullPage and clip refused
  const shot = await handle1.artifacts.screenshot({}, call())
  assert.ok(shot instanceof Blob)
  assert.equal(shot.type, 'image/png')
  assert.deepEqual(Buffer.from(await shot.arrayBuffer()), pngBytes)
  await assert.rejects(handle1.artifacts.screenshot({ fullPage: true }, call()), { code: 'UNSUPPORTED_CAPABILITY' })
  await assert.rejects(handle1.artifacts.screenshot({ clip: { x: 0, y: 0, width: 10, height: 10 } }, call()), { code: 'UNSUPPORTED_CAPABILITY' })

  // artifacts.startVideo / stopVideo with no frames returns []
  await handle1.artifacts.startVideo(call())
  assert.deepEqual(await handle1.artifacts.stopVideo(call()), [])

  // extend() passes 0.27 checkExtension and wires device API
  const recordedSteps = []
  const stepFactory = (opts, run) => (...args) => {
    recordedSteps.push(opts.name)
    return run(call(), ...args)
  }
  const extension = checkExtension(handle1.extend(stepFactory, {}), 'petasos')
  await extension.context.device.openApp('com.example.app', { relaunch: true, permissions: { photos: 'grant' } })
  await extension.context.device.alert('accept')
  await assert.rejects(extension.context.device.alert('maybe'), { code: 'INVALID_ARGUMENT' })
  assert.deepEqual(recordedSteps, ['device.openApp', 'device.alert', 'device.alert'])
  const afterExt = await handle1.observe({}, call())
  const extMeta = JSON.parse(afterExt.root.children.find(n => n.ref.id === 'meta').text)
  assert.equal(extMeta.alertText, 'accept')
  assert.deepEqual(extMeta.permissions, { photos: 'grant' })

  // Swallowed unsupported native failure emitted once via onEvent from flush(), never throws
  await assert.rejects(handle1.perform({ id: 'lacking', revision: '' }, { kind: 'tap' }, call()), err => err instanceof EngineError && /Pay\.now/.test(err.message))
  await handle1.flush(call())
  const errorEvents = events1.filter(e => e.type === 'error')
  assert.equal(errorEvents.length, 1)
  assert.match(errorEvents[0].error.message, /Pay\.now/)
  await handle1.flush(call()) // deduped
  assert.equal(events1.filter(e => e.type === 'error').length, 1)

  // runtime.dispose cleans up remaining open handles and temp storage
  await runtime.dispose({ signal: AbortSignal.timeout(5000) })
  assert.equal(existsSync(meta1.filesDir), false)

  // app.linkBase & default app.permissions validation + v2 behavior
  assert.throws(() => petasos({ app: { linkBase: '/relative' } }), { code: 'INVALID_CONFIG' })
  assert.throws(() => petasos({ app: { permissions: { nope: 'grant' } } }), { code: 'INVALID_CONFIG' })
  assert.throws(() => petasos({ app: { unknown: true } }), { code: 'INVALID_CONFIG' })

  const appEngine = petasos({
    platform: 'ios',
    tester: fakeHost,
    bundle: bundleInside,
    app: { linkBase: 'myapp://', permissions: { camera: 'grant', location: 'reset' } },
  })
  const appRuntime = await appEngine.start({ projectRoot: dir, headed: false, signal: AbortSignal.timeout(5000), onEvent() {} })
  const appHandle = await appRuntime.launch({ signal: AbortSignal.timeout(5000) })
  const initSnap = await appHandle.observe({}, call())
  assert.deepEqual(JSON.parse(initSnap.root.children.find(n => n.ref.id === 'meta').text).permissions, { camera: 'grant', location: 'reset' })
  await appHandle.navigate({ url: '/settings?tab=1' }, call())
  const navSnap = await appHandle.observe({}, call())
  assert.equal(JSON.parse(navSnap.root.children.find(n => n.ref.id === 'meta').text).lastUrl, 'myapp://settings?tab=1')
  await appHandle.navigate({ url: 'https://example.com/abs' }, call())
  const absSnap = await appHandle.observe({}, call())
  assert.equal(JSON.parse(absSnap.root.children.find(n => n.ref.id === 'meta').text).lastUrl, 'https://example.com/abs')
  await appRuntime.dispose({ signal: AbortSignal.timeout(5000) })

  // Read timeout (observe) remains OPERATION_TIMEOUT, not ACTION_MAY_HAVE_COMMITTED
  const slowEngine = petasos({ platform: 'ios', tester: fakeHost, bundle: bundleInside, env: { FAKE_SLOW_OBSERVE: '1' } })
  const slowRuntime = await slowEngine.start({ projectRoot: dir, headed: false, signal: AbortSignal.timeout(5000), onEvent() {} })
  const slowHandle = await slowRuntime.launch({ signal: AbortSignal.timeout(5000) })
  await assert.rejects(slowHandle.observe({}, call(60)), err =>
    err instanceof EngineError && err.code === 'OPERATION_TIMEOUT' && err.retryable === false)
  await slowRuntime.dispose({ signal: AbortSignal.timeout(5000) })

  console.log(`PASS e2e-027 contract & lifecycle tests (core ${corePkg.version})`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
