import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  ConfigurationError, defineEngine, EngineError, resolveExpression, TestError, type EngineAttemptContext, type EngineCleanupContext,
  type EngineAppInfo, type EngineFixtureContext, type EngineSnapshot, type LocatorAction, type SemanticNode, type ViewportPoint,
} from '@e2e-dev/core/engine'
import type { Network, SocketMode } from '../../src/network.mjs'
import { spawnHost } from './host.ts'
import { reserveScreenshotFile } from './screenshot.ts'
import { requireHost, testerIn } from '../../src/host.mjs'
import { mergeDeviceEnvs, parseDeviceEnv, resolveClockOption, resolveDeviceOption } from '../../src/device.mjs'
import { bundlePathOf, defaultPlatform, findProject, networkOf, websocketOf } from '../../src/project.mjs'
import type { DeviceProfile } from '../../src/types.d.ts'

export interface PetasosOptions {
  bundle?: string
  optimize?: boolean
  platform?: 'ios' | 'android'
  tester?: string
  network?: Network
  websocket?: SocketMode
  device?: string | Partial<DeviceProfile>
  colorScheme?: 'light' | 'dark'
  clock?: string | number
  allowMismatch?: boolean
  modules?: string
  appKey?: string
  initialProps?: Record<string, unknown>
  env?: Record<string, string>
  maxPollAdvanceMs?: number
  /** Continue scrolling after coordinate swipes. Defaults to true. */
  coordinateSwipeMomentum?: boolean
  /** Virtual milliseconds between video captures. A positive multiple of 16, default 32. */
  videoFrameIntervalMs?: number
  /** Advance virtual time before capturing an artifact, e.g. to finish press feedback. Defaults to zero. */
  screenshotDelayMs?: number
}

type HostNode = Pick<SemanticNode, 'role' | 'name' | 'text' | 'value' | 'testId' | 'states' | 'rect'> & {
  id: string, placeholder?: string, children: HostNode[]
}
type Context = EngineCleanupContext
type Permissions = Readonly<Record<string, string | undefined>> | 'all'

// The names of @e2e-dev/mobile, and tracking.
const PERMISSIONS = ['camera', 'microphone', 'photos', 'contacts', 'notifications', 'calendar', 'location', 'reminders', 'motion', 'siri', 'media-library', 'tracking']
const STATES = ['grant', 'deny', 'reset']
const badConfig = (message: string) => new ConfigurationError('INVALID_CONFIG', message)
const badArgument = (message: string) => new TestError('INVALID_ARGUMENT', message)
function permissionStates(permissions: Permissions, where: string, refuse: (message: string) => Error) {
  if (permissions === 'all') return Object.fromEntries([...PERMISSIONS, 'location-always'].map(name => [name, 'grant']))
  if (permissions === null || typeof permissions !== 'object') throw refuse(`${where} must be 'all' or an object`)
  const entries = Object.entries(permissions).filter(([, state]) => state !== undefined)
  for (const [name, state] of entries) {
    if (!PERMISSIONS.includes(name)) throw refuse(`${where}: petasos knows no permission "${name}". Use ${PERMISSIONS.join(', ')}`)
    if (!STATES.includes(state!)) throw refuse(`${where}.${name} must be one of ${STATES.join(', ')}, got ${JSON.stringify(state)}`)
  }
  return Object.fromEntries(entries)
}
type Swipe = Extract<LocatorAction, { kind: 'swipe' }>

function budget(context: Context) {
  const deadline = performance.now() + context.timeoutMs
  return () => {
    if (performance.now() >= deadline)
      throw new EngineError('OPERATION_TIMEOUT', 'Petasos operation timed out', { retryable: false })
    return { signal: context.signal, timeoutMs: Math.ceil(deadline - performance.now()) }
  }
}

const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8'))
const cli = join(import.meta.dirname, '../../src/cli.mjs')

export function petasos(options: PetasosOptions = {}) {
  const { coordinateSwipeMomentum = true, videoFrameIntervalMs = 32 } = options
  if (options.websocket !== undefined && typeof options.websocket !== 'function' && options.websocket !== 'none' && options.websocket !== 'device')
    throw badConfig("petasos websocket must be 'none', 'device' or a connection handler")
  if (typeof coordinateSwipeMomentum !== 'boolean')
    throw badConfig('petasos coordinateSwipeMomentum must be a boolean')
  if (!Number.isSafeInteger(videoFrameIntervalMs) || videoFrameIntervalMs <= 0 || videoFrameIntervalMs % 16 !== 0)
    throw badConfig('petasos videoFrameIntervalMs must be a positive multiple of 16')
  if (options.screenshotDelayMs !== undefined && (!Number.isFinite(options.screenshotDelayMs) || options.screenshotDelayMs < 0))
    throw badConfig('petasos screenshotDelayMs must be a finite non-negative number')
  if (options.maxPollAdvanceMs !== undefined && (!Number.isFinite(options.maxPollAdvanceMs) || options.maxPollAdvanceMs < 500))
    throw badConfig(`petasos maxPollAdvanceMs must be a finite number of at least 500, got ${JSON.stringify(options.maxPollAdvanceMs)}`)
  const { platform = defaultPlatform as 'ios' | 'android', device, colorScheme, clock, allowMismatch, appKey, initialProps, maxPollAdvanceMs } = options
  const resolvedDeviceOption = (device !== undefined || colorScheme !== undefined)
    ? resolveDeviceOption(device, { platform, colorScheme })
    : undefined
  const resolvedClock = resolveClockOption(clock)
  let tester = options.tester
  let appRoot: string | undefined
  let bundle = options.bundle && resolve(options.bundle)
  let network = options.network
  let websocket = options.websocket
  let attempt: EngineAttemptContext
  let permissions: Record<string, string | undefined> | undefined
  let files: string | undefined
  let host: ReturnType<typeof spawnHost>
  let lastRead: number | undefined
  let video: { frames: string, startedAt: string, intervalMs: number } | undefined
  let screenshotStageDir: string | undefined
  let snapshot: EngineSnapshot | undefined
  let observeSeq = 0
  let hostGen = 0
  let pendingMcpOpen = false
  let currentPollScope: (() => unknown) | undefined
  let stalledSwipe: {
    key: string, fingerprint: string, observedSeq: number, count: number,
    virtualMs: number, swipeVirtualMs: number, pendingSwipes: number,
    moved: boolean | undefined, unmeasuredSwipes: number, clockAdvanced: boolean
  } | undefined
  let unsupported: EngineError | undefined
  let unsupportedNames: string[] = []
  const deliveredFailures = new Set<string>()
  const deliveredUnsupported = new Set<string>()
  const failureKey = (error: EngineError) => `${error.code}\0${error.message}`
  const recordFailure = (error: EngineError, names?: string[]) => {
    if (names?.length) {
      const fresh = names.filter(name => !deliveredUnsupported.has(name))
      if (!fresh.length) return
      if (unsupported) {
        for (const name of fresh) if (!unsupportedNames.includes(name)) unsupportedNames.push(name)
        return
      }
      unsupported = error
      unsupportedNames = [...fresh]
      return
    }
    if (!deliveredFailures.has(failureKey(error))) unsupported ??= error
  }
  const nodes = new Map<string, SemanticNode>()

  function convert({ id, placeholder, children, value, text, name, ...node }: HostNode): SemanticNode {
    const secure = node.states?.secure
    const secret = secure && (value || text)
    const result = {
      ...node, ref: { id, revision: '' },
      name: secret && name?.includes(secret) ? undefined : name,
      ...(!secure && { value, text }),
      attributes: placeholder === undefined ? undefined : { placeholder },
      children: secure ? [] : children.map(convert),
    }
    nodes.set(id, result)
    return result
  }

  async function observe(context: Context, poll = true) {
    pendingMcpOpen = false
    const now = performance.now()
    // Six 500ms steps reach 3s in ~400ms at e2e's 100ms cadence, with
    // six chances to see a 3s toast. Keep up with slower real-time polls.
    // Measure from the end of the previous read so slow frame rendering (e.g. with video on) does not snowball `advance`.
    const elapsed = !poll || lastRead === undefined ? 0 : Math.max(500, Math.round(now - lastRead))
    const advance = elapsed && maxPollAdvanceMs !== undefined ? Math.min(elapsed, maxPollAdvanceMs) : elapsed
    const remaining = budget(context)
    const noNetworkWait = (options.env?.PETASOS_NO_NETWORK_WAIT ?? process.env.PETASOS_NO_NETWORK_WAIT) === '1'
    if (advance && !noNetworkWait) await host.waitForNetwork(Math.min(300, context.timeoutMs / 2), true)
    const { root, viewport, keyboardVisible } = await host.request('observe', { advance }, remaining()) as {
      root: HostNode, viewport: EngineSnapshot['viewport'], keyboardVisible: boolean
    }
    if (poll) lastRead = performance.now()
    nodes.clear()
    snapshot = { root: convert(root), viewport, keyboardVisible }
    observeSeq++
    return snapshot
  }

  function act(command: string, arg: unknown, context: Context): Promise<void>
  function act(command: string, arg: unknown, context: Context, collect: true): Promise<unknown>
  async function act(command: string, arg: unknown, context: Context, collect = false) {
    pendingMcpOpen = false
    const previousRead = lastRead
    lastRead = undefined
    if (command !== 'swipe') stalledSwipe = undefined
    try {
      const result = await host.request(command, arg, context)
      if (collect) return result
    } catch (error) {
      // A stale target triggers another poll, even if no polling read preceded the action.
      if (error instanceof EngineError && error.code === 'NODE_STALE') lastRead = previousRead ?? performance.now()
      throw error
    }
  }

  async function launch(context: Context, states = permissions) {
    context.signal.throwIfAborted()
    hostGen++
    stalledSwipe = undefined
    snapshot = undefined
    nodes.clear()
    const inherited = parseDeviceEnv(process.env.PETASOS_DEVICE)
    const explicit = parseDeviceEnv(options.env?.PETASOS_DEVICE)
    const effectiveDevice = mergeDeviceEnvs({ platform }, resolvedDeviceOption, inherited, explicit)
    const spawnEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...options.env,
      PETASOS_DEVICE: JSON.stringify(effectiveDevice),
      PETASOS_FILES_DIR: files,
      ...(resolvedClock !== undefined && !options.env?.PETASOS_CLOCK && { PETASOS_CLOCK: resolvedClock }),
    }
    host = spawnHost(tester ??= testerIn(requireHost(appRoot ?? '.', { checkCompatibility: true, allowMismatch })), bundle!, spawnEnv, attempt, network, recordFailure, websocket)
    try {
      if (video) await record(context)
      const launchDims = {
        ...(typeof effectiveDevice.keyboardHeight === 'number' && { keyboardHeight: effectiveDevice.keyboardHeight }),
        ...(typeof effectiveDevice.width === 'number' && { width: effectiveDevice.width }),
        ...(typeof effectiveDevice.height === 'number' && { height: effectiveDevice.height }),
        ...(typeof effectiveDevice.scale === 'number' && { scale: effectiveDevice.scale }),
      }
      await act('launch', { redactSecure: true, platform: effectiveDevice.platform, ...launchDims, appKey, ...(initialProps && { initialProps }), permissions: states }, context)
    } catch (error) {
      // Preserve terminal launch/relaunch failures at attempt scope before stopping the failed host.
      const recorded = host.failure() ?? (error instanceof EngineError ? error : new EngineError('ENGINE_FAILURE', String(error), { retryable: false }))
      recordFailure(recorded)
      await host.stop()
      throw error
    }
  }

  // A relaunched app goes on in the same video.
  async function record(context: Context) {
    const capture = video!
    const reply = await host.request('record', { dir: capture.frames, next: readdirSync(capture.frames).length, intervalMs: videoFrameIntervalMs }, context)
    // Older packed drivers return only the frame index and always capture every 32 ms.
    capture.intervalMs = typeof reply === 'object' && reply !== null && 'intervalMs' in reply &&
      reply.intervalMs === videoFrameIntervalMs ? videoFrameIntervalMs : 32
  }

  async function cleanup() {
    await host?.stop()
    if (video) rmSync(video.frames, { recursive: true, force: true })
    video = undefined
    if (screenshotStageDir) rmSync(screenshotStageDir, { recursive: true, force: true })
    screenshotStageDir = undefined
    if (files) rmSync(files, { recursive: true, force: true })
    files = undefined
  }

  async function checkUnsupported(timeoutMs = 5000, signal?: AbortSignal) {
    if (unsupported || !host) return
    const hostFailure = host.failure()
    if (hostFailure) {
      recordFailure(hostFailure)
      return
    }
    if (host.failed()) return
    const deadline = performance.now() + timeoutMs
    const remainingMs = () => Math.ceil(deadline - performance.now())
    try {
      // Drain in-flight network transfers and their queued `respond` commands within the cleanup budget before accepting the final report.
      while (true) {
        while (host.hasTransfers()) {
          const waitMs = remainingMs()
          if (waitMs <= 0) {
            recordFailure(new EngineError('ENGINE_FAILURE', 'Petasos network transfers did not finish before attempt settlement', { retryable: false }))
            return
          }
          await host.waitForNetwork(waitMs)
          if (unsupported) return
          const lateFailure = host.failure()
          if (lateFailure) {
            recordFailure(lateFailure)
            return
          }
        }
        const budgetMs = remainingMs()
        if (budgetMs <= 0) {
          recordFailure(new EngineError('ENGINE_FAILURE', 'Petasos attempt settlement timed out before final report', { retryable: false }))
          return
        }
        const reportSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(budgetMs)]) : AbortSignal.timeout(budgetMs)
        const report = await host.request('report', undefined, { signal: reportSignal, timeoutMs: budgetMs }) as { unsupported?: string[] }
        if (report?.unsupported?.length) {
          recordFailure(new EngineError(
            'ENGINE_FAILURE',
            `the app used native code that petasos has no mock for. Add one, or test this on a device\nNot in petasos: ${report.unsupported.join(', ')}`,
            { retryable: false },
          ), report.unsupported)
          if (unsupported) return
        }
        if (!host.hasTransfers()) break
      }
    } catch (error) {
      // Ignore minimal test stubs that do not implement `report`; surface real host failures/timeouts.
      if (!(error instanceof EngineError && error.code === 'UNSUPPORTED_CAPABILITY')) {
        const terminal = host.failure() ?? (error instanceof EngineError ? error : new EngineError('ENGINE_FAILURE', String(error), { retryable: false }))
        recordFailure(terminal)
      }
    }
  }

  async function restart(context: Context, reset = false, states?: typeof permissions) {
    stalledSwipe = undefined
    pendingMcpOpen = false
    const remaining = budget(context)
    await checkUnsupported(Math.min(5000, remaining().timeoutMs), context.signal)
    try {
      await host.stop()
      if (reset) {
        rmSync(files!, { recursive: true, force: true })
        mkdirSync(files!, { mode: 0o700 })
      }
      await launch(remaining(), states)
    } catch (error) {
      const recorded = host?.failure() ?? (error instanceof EngineError ? error : new EngineError('ENGINE_FAILURE', String(error), { retryable: false }))
      recordFailure(recorded)
      throw error
    }
  }

  type Rect = NonNullable<SemanticNode['rect']>
  const intersects = (a: Rect, b: Rect) =>
    a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y

  // Compare the ids and positions that the swipe can actually move. A live counter or clock elsewhere on
  // the screen must not look like list movement; a row entering or leaving the swipe path must.
  function scopedFingerprint(targetId: string | undefined, region?: Rect) {
    const target = targetId ? nodes.get(targetId) : undefined
    const entries: string[] = []
    const add = (node: SemanticNode) => {
      const r = node.rect
      if (r && !node.states?.hidden && (!region || intersects(r, region)))
        entries.push(`${node.ref.id}:${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)};`)
      for (const child of node.children ?? []) add(child)
    }
    if (target) add(target)
    else for (const [id, node] of nodes) {
      const r = node.rect
      entries.push(r ? `${id}:${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)};` : `${id};`)
    }
    return entries.join('')
  }

  function cancellableDelay(ms: number, signal: AbortSignal) {
    if (signal.aborted || ms <= 0) return Promise.resolve()
    return new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
      const timer = setTimeout(done, ms)
      signal.addEventListener('abort', done, { once: true })
    })
  }

  async function swipe(action: Swipe, context: Context, box: NonNullable<SemanticNode['rect']>, point?: ViewportPoint, nodeId?: string) {
    const { direction, momentum } = action, share = { fast: 0.4, slow: 0.125, none: 0.25 }[momentum ?? 'none']
    // e2e names the scroll direction. The finger travels the other way.
    const dx = (direction === 'left' ? 1 : direction === 'right' ? -1 : 0) * box.width * share
    const dy = (direction === 'up' ? 1 : direction === 'down' ? -1 : 0) * box.height * share
    const from = point ?? { x: box.x + box.width / 2 - dx, y: box.y + box.height / 2 - dy }
    const to = { x: from.x + dx * 2, y: from.y + dy * 2 }
    const key = `${nodeId ?? "viewport"}:${direction}:${momentum ?? "none"}:${Math.round(from.x)},${Math.round(from.y)}`
    const targetId = nodeId ?? (point ? snapshot?.root.ref.id : undefined)
    const fingerprint = scopedFingerprint(targetId, box)
    const deadline = performance.now() + context.timeoutMs
    const remaining = budget(context)
    const nominalMs = platform === 'ios' ? 206 : 107
    let fastRetry = false
    let waitMs = 0
    const fresh = {
      key, fingerprint, observedSeq: observeSeq, count: 0, virtualMs: 0, swipeVirtualMs: 0, pendingSwipes: 0,
      moved: undefined, unmeasuredSwipes: 0, clockAdvanced: false,
    }
    if (stalledSwipe?.key === key && stalledSwipe.observedSeq !== observeSeq) {
      const stable = (stalledSwipe.unmeasuredSwipes
        ? stalledSwipe.moved !== true && stalledSwipe.fingerprint === fingerprint
        : stalledSwipe.moved === false) && !host.hasPendingWork()
      const confirmed = stalledSwipe.pendingSwipes === 1
      if (stable) {
        fastRetry = confirmed && stalledSwipe.moved === false && stalledSwipe.clockAdvanced
          && host.pending().inFlight === 0
        stalledSwipe.count++
        // Only a swipe read once by itself proves that this one swipe moved nothing. A manual burst is
        // stable enough for backoff, but its time cannot be attributed to any one swipe for end detection.
        if (confirmed) stalledSwipe.virtualMs += stalledSwipe.swipeVirtualMs
        if (stalledSwipe.virtualMs >= 3000)
          throw new EngineError(
            'NOT_ACTIONABLE',
            `Swiping ${direction} moves nothing any more after ${Math.round(stalledSwipe.virtualMs)}ms of virtual time: this is the end, or nothing here scrolls`,
            { retryable: false },
          )
        stalledSwipe.observedSeq = observeSeq
        stalledSwipe.fingerprint = fingerprint
        stalledSwipe.pendingSwipes = 0
        stalledSwipe.swipeVirtualMs = 0
        stalledSwipe.moved = undefined
        stalledSwipe.unmeasuredSwipes = 0
        // Bounded conservative backoff at scroll boundaries (#19): prevents thousands of no-op swipes/sec
        // without prematurely failing legitimate timer-based lazy loads.
        if (stalledSwipe.count >= 2) waitMs = Math.min(200, 25 * (1 << Math.min(3, stalledSwipe.count - 2)))
      } else {
        // Movement or a request that may still add rows resets end detection.
        stalledSwipe = fresh
      }
    } else if (stalledSwipe?.key !== key) {
      stalledSwipe = fresh
    }
    stalledSwipe ??= fresh
    const { count: stallCount, virtualMs } = stalledSwipe
    const gen = hostGen
    const beforeVirtualMs = host.virtualMs()
    // Dispatch immediately so command ordering is preserved and swipes can never cross host generations.
    // The same length as e2e's mobile engine, and the speed that its finger has when it leaves the screen, so that a list
    // ends up in the same place. The times were calculated from how far lists went on a simulator and on an emulator.
    const result = await act('swipe', { from, to, ms: nominalMs, momentum: true, settle: true }, remaining(), true) as { moved?: unknown } | undefined
    if (gen === hostGen && stalledSwipe?.key === key) {
      const afterVirtualMs = host.virtualMs()
      // Keep the conservative delay for bursts, legacy replies, slow clocks and pagination.
      // Check the just-dispatched swipe too: it can start a request or move again.
      stalledSwipe.clockAdvanced = afterVirtualMs - beforeVirtualMs >= nominalMs
      if (fastRetry && !stalledSwipe.pendingSwipes && stalledSwipe.clockAdvanced && result?.moved === false
        && !host.hasPendingWork() && host.pending().inFlight === 0) waitMs = Math.min(waitMs, 10)
      const elapsedVirtualMs = afterVirtualMs > beforeVirtualMs ? afterVirtualMs - beforeVirtualMs : nominalMs
      stalledSwipe.swipeVirtualMs = stalledSwipe.pendingSwipes ? stalledSwipe.swipeVirtualMs + elapsedVirtualMs : elapsedVirtualMs
      if (typeof result?.moved === 'boolean') stalledSwipe.moved = stalledSwipe.moved === true || result.moved
      else stalledSwipe.unmeasuredSwipes++
      stalledSwipe.pendingSwipes++
    }
    if (waitMs > 0 && gen === hostGen && !host.failed() && !context.signal.aborted) {
      const left = deadline - performance.now()
      if (left > waitMs + 50) {
        const { profile } = host
        const startedAt = performance.now()
        await cancellableDelay(waitMs, context.signal)
        profile({ kind: 'wait', reason: 'stalled-swipe', limitMs: waitMs, elapsedMs: performance.now() - startedAt, stallCount, virtualMs })
      }
    }
  }

  // The part of @e2e-dev/mobile's `device` that works here, with the same names.
  function deviceFixture(context: EngineFixtureContext) {
    return context.fixture('device', {
      async openApp(app: string, { relaunch, permissions, ...other }: { relaunch?: boolean, permissions?: Permissions } = {}) {
        if (context.app.bundleId && app !== context.app.bundleId)
          throw new EngineError('UNSUPPORTED_CAPABILITY', `petasos only runs the app under test, ${context.app.bundleId}, not ${app}`, { retryable: false })
        const unknown = Object.entries(other).find(([, value]) => value !== undefined)
        if (unknown) throw new EngineError('UNSUPPORTED_CAPABILITY', `device.openApp({ ${unknown[0]} })`, { retryable: false })
        const states = permissions && permissionStates(permissions, 'device.openApp({ permissions })', badArgument)
        // On a phone, a changed permission ends the app too.
        if (relaunch || states) await restart(context.operation(), false, states)
      },
      async alert(action: 'accept' | 'dismiss') {
        if (action !== 'accept' && action !== 'dismiss')
          throw badArgument(`device.alert takes 'accept' or 'dismiss', got ${JSON.stringify(action)}`)
        await act('alert', { action }, context.operation())
      },
    }, { openApp: { kind: 'resource', label: app => app }, alert: { kind: 'resource', label: action => action } })
  }

  return defineEngine({
    name: 'petasos', version, spiVersion: 1, platform, isolation: 'attempt',
    grantsAllPermissions: true,
    validateApp({ permissions }, { targetName }) {
      if (permissions) permissionStates(permissions, `target "${targetName}" app.permissions`, badConfig)
    },
    fixtures: { device: deviceFixture },
    // Once per run, before the first test: Metro alone knows whether the app has changed.
    async prepare({ projectRoot, env, signal }) {
      if (options.bundle) return
      const outPath = options.modules !== undefined ? bundlePathOf(findProject(projectRoot), platform, options.modules) : undefined
      const args = [
        'build', '--platform', platform,
        ...(options.modules !== undefined ? ['--modules', options.modules] : []),
        ...(outPath ? ['--out', outPath] : []),
        ...(options.optimize ? ['--optimize'] : []),
        ...(allowMismatch ? ['--allow-mismatch'] : []),
      ]
      await promisify(execFile)(process.execPath, [cli, ...args], { cwd: projectRoot, env, signal, maxBuffer: 1 << 28 })
        .catch(error => { throw new EngineError('ENGINE_FAILURE', (error.stderr || error.message).trim(), { retryable: false }) })
    },
    async init({ projectRoot, app }: { projectRoot: string, app?: EngineAppInfo }) {
      appRoot = projectRoot
      permissions = app?.allPermissions ? permissionStates('all', '', badConfig) : app?.permissions
      if (!options.bundle) {
        const project = findProject(projectRoot)
        bundle = bundlePathOf(project, platform, options.modules)
        network ??= await networkOf(project)
        websocket ??= await websocketOf(project)
      }
      if (!tester) tester = testerIn(requireHost(appRoot, { checkCompatibility: true, allowMismatch }))
    },
    async startAttempt(context) {
      attempt = context
      stalledSwipe = undefined
      unsupported = undefined
      unsupportedNames = []
      deliveredFailures.clear()
      deliveredUnsupported.clear()
      files = mkdtempSync(join(tmpdir(), 'petasos-'))
      try {
        // startAttempt has no operation budget.
        await launch({ signal: context.signal, timeoutMs: 10_000 })
        // e2e 0.26 opens pinned apps via restart before MCP's first observation. Its SPI
        // exposes no session kind, so match only the standalone mcp/<target>-<attemptId> layout.
        pendingMcpOpen = !!context.attemptId && basename(dirname(context.artifactsDir)) === 'mcp'
          && basename(context.artifactsDir).endsWith(`-${context.attemptId}`)
        // e2e runs test bodies and hooks in a poll scope, but not the automatic
        // app.open(). If this runner lacks that helper, honor every restart.
        if (pendingMcpOpen && !currentPollScope) {
          const scope = await import('@e2e-dev/core/lib/expect/poll-scope').catch(() => undefined)
          currentPollScope = scope?.currentPollScope
        }
      } catch (error) {
        await cleanup()
        throw error
      }
    },
    // The app used native code that petasos does not have, or the host failed. The test may have caught that error, but it must not pass.
    async settleAttempt(context) {
      await checkUnsupported(Math.min(5000, context?.timeoutMs ?? 5000), context?.signal)
      const error = unsupported
      const names = unsupportedNames
      unsupported = undefined
      unsupportedNames = []
      if (error && !deliveredFailures.has(failureKey(error))) {
        deliveredFailures.add(failureKey(error))
        for (const name of names) deliveredUnsupported.add(name)
        throw error
      }
    },
    endAttempt: cleanup,
    dispose: cleanup,
    observe: context => observe(context),
    async locate(expression, context) {
      return resolveExpression(expression, [(await observe(context)).root])
    },
    async viewportIntersection({ id }, context) {
      await observe(context, false)
      const node = nodes.get(id)
      if (!node) throw new EngineError('NODE_STALE', 'View is gone', { retryable: true })
      // The host reports whether any area survives clipping, but no ratio.
      return { intersects: !node.states?.hidden }
    },
    actions: ['press', 'tap', 'doubleTap', 'longPress', 'focus', 'blur', 'clear', 'scrollIntoView', 'fill', 'swipe'],
    async perform({ id }, action, context) {
      const { kind } = action
      if (kind !== 'swipe') stalledSwipe = undefined
      if (kind === 'press') {
        const remaining = budget(context)
        await act('perform', { id, kind: 'focus' }, context)
        return act('press', { key: action.key }, remaining())
      }
      if (kind === 'fill') return act('fill', { id, text: action.value }, context)
      if (kind === 'swipe') {
        const node = nodes.get(id)
        if (!node) throw new EngineError('NODE_STALE', 'View is gone', { retryable: true })
        if (!node.rect || node.states?.hidden || node.states?.disabled)
          throw new EngineError('NOT_ACTIONABLE', 'Cannot swipe this view', { retryable: false })
        return swipe(action, context, node.rect, undefined, id)
      }
      return act('perform', { id, kind, ms: action.kind === 'longPress' ? action.durationMs : undefined }, context)
    },
    pointerActions: ['tap', 'swipe', 'swipeTo'],
    async performAt(from, action, context) {
      if (action.kind !== 'swipe') stalledSwipe = undefined
      if (action.kind === 'tap') return act('tapAt', from, context)
      if (action.kind === 'swipeTo') return act('swipe', { from, to: action.target, ms: action.durationMs ?? 500, momentum: coordinateSwipeMomentum, settle: true }, context)
      if (action.kind === 'swipe') {
        const remaining = budget(context)
        const { viewport } = snapshot ?? await observe(context, false)
        return swipe(action, remaining(), { x: 0, y: 0, ...viewport }, from)
      }
      throw new EngineError('UNSUPPORTED_CAPABILITY', action.kind, { retryable: false })
    },
    keyboard: {
      type: (text, { replace }, context) => act('type', { text, replace }, context),
      press: (key, context) => act('press', { key }, context),
      dismiss: context => act('dismissKeyboard', undefined, context),
    },
    session: {
      // No `open`: like a device, app.open() relaunches the app and app.linkBase turns a path into a link.
      openLink: (url, context) => act('openLink', { url }, context), back: context => act('back', undefined, context),
      async restart(context) {
        const automatic = pendingMcpOpen && currentPollScope !== undefined && currentPollScope() === undefined
        pendingMcpOpen = false
        if (!automatic || host.failed()) return restart(context)
        context.signal.throwIfAborted()
      },
      reset: context => restart(context, true),
    },
    artifacts: {
      async screenshot(label, context) {
        // Capture to a unique private staging file and publish into artifactsDir only after
        // the host finishes, so a timed-out host completing late can never overwrite another artifact.
        screenshotStageDir ??= mkdtempSync(join(tmpdir(), 'petasos-shots-'))
        const stagePath = join(screenshotStageDir, `${crypto.randomUUID()}.png`)
        try {
          const remaining = budget(context)
          if (options.screenshotDelayMs) await act('advance', { ms: options.screenshotDelayMs }, remaining())
          await host.request('screenshot', stagePath, remaining())
        } catch (error) {
          if (!(error instanceof EngineError && error.code === 'OPERATION_TIMEOUT')) {
            rmSync(stagePath, { force: true })
          }
          throw error
        }
        let data: Buffer
        try {
          data = readFileSync(stagePath)
        } finally {
          rmSync(stagePath, { force: true })
        }
        return reserveScreenshotFile(attempt.artifactsDir, label, data).file
      },
      // The video plays in the app's time, as it would look on a phone, and not in the shorter time the test took.
      async startVideo(context) {
        video = { intervalMs: videoFrameIntervalMs, frames: mkdtempSync(join(tmpdir(), 'petasos-video-')), startedAt: new Date().toISOString() }
        await record(context)
      },
      async stopVideo(context) {
        const { frames, startedAt, intervalMs } = video!
        await host.request('record', undefined, context)
        video = undefined
        try {
          if (!readdirSync(frames).length) return []
          const path = `video/${crypto.randomUUID()}.mp4`
          mkdirSync(resolve(attempt.artifactsDir, 'video'), { recursive: true })
          await promisify(execFile)('ffmpeg', ['-v', 'error', '-framerate', `1000/${intervalMs}`, '-i', join(frames, '%06d.png'),
            '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-pix_fmt', 'yuv420p', resolve(attempt.artifactsDir, path)], { signal: context.signal })
            .catch(error => { throw new EngineError('ENGINE_FAILURE', error.code === 'ENOENT' ? 'Recording a video needs ffmpeg on the PATH' : error.message, { retryable: false }) })
          return [{ path, startedAt }]
        } finally { rmSync(frames, { recursive: true, force: true }) }
      },
    },
  })
}
