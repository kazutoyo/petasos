import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import * as e2eEngine from '@e2e-dev/core/engine'
import {
  ConfigurationError, defineEngine, EngineError, resolveExpression, TestError,
  type EngineSnapshot, type SemanticNode, type ViewportPoint,
} from '@e2e-dev/core/engine'
import type { Network, SocketMode } from '../../src/network.mts'
import { spawnHost, type HostAttempt, type HostCallContext } from './host.ts'
import { reserveScreenshotFile } from './screenshot.ts'
import { requireHost, testerIn } from '../../src/host.mts'
import { mergeDeviceEnvs, parseDeviceEnv, resolveClockOption, resolveDeviceOption } from '../../src/device.mts'
import { bundlePathOf, defaultPlatform, findProject, networkOf, websocketOf } from '../../src/project.mts'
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
  app?: {
    linkBase?: string
    permissions?: Permissions
  }
}

type HostNode = Pick<SemanticNode, 'role' | 'name' | 'text' | 'value' | 'testId' | 'states' | 'rect'> & {
  id: string, placeholder?: string, children: HostNode[]
}
type CallContext = HostCallContext
type Permissions = Readonly<Record<string, string | undefined>> | 'all'
type Rect = NonNullable<SemanticNode['rect']>
type SwipeV1 = { kind: 'swipe', direction: 'up' | 'down' | 'left' | 'right', momentum?: 'fast' | 'slow' | 'none' }
type SwipeV2 = { kind: 'swipe', direction: 'up' | 'down' | 'left' | 'right', distance: number, durationMs: number, continuation?: true }
type AnySwipe = SwipeV1 | SwipeV2
type LocatorActionInput = { kind: string, key?: string, value?: string, durationMs?: number } & Omit<Partial<SwipeV1 & SwipeV2>, 'kind'>
type PointerActionInput = { kind: string, target?: ViewportPoint, durationMs?: number } & Omit<Partial<SwipeV1 & SwipeV2>, 'kind'>
type AppInfoLike = { readonly bundleId?: string, readonly allPermissions?: true, readonly permissions?: Readonly<Record<string, string>> }
type V1AttemptContext = HostAttempt & { readonly attemptId?: string, readonly artifactsDir: string }
type V1FixtureContext = {
  readonly app: { readonly bundleId?: string }
  fixture<T extends object>(name: string, surface: T, operations: Record<string, { kind: 'resource', label: (arg: any) => string }>): T
  operation(): CallContext
}
type StepFactory = <Args extends unknown[], Result>(
  options: { name: string, kind?: 'resource' | 'assertion', label?: (...args: Args) => string },
  run: (call: CallContext, ...args: Args) => Promise<Result>,
) => (...args: Args) => Promise<Result>

const LOCATOR_ACTION_KINDS = ['press', 'tap', 'doubleTap', 'longPress', 'focus', 'blur', 'clear', 'scrollIntoView', 'fill', 'swipe'] as const
const POINTER_ACTION_KINDS = ['tap', 'swipe', 'swipeTo'] as const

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

function budget(context: CallContext) {
  const deadline = performance.now() + context.timeoutMs
  return () => {
    if (performance.now() >= deadline)
      throw new EngineError('OPERATION_TIMEOUT', 'Petasos operation timed out', { retryable: false })
    return { signal: context.signal, timeoutMs: Math.ceil(deadline - performance.now()) }
  }
}

const intersects = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y

function cancellableDelay(ms: number, signal: AbortSignal) {
  if (signal.aborted || ms <= 0) return Promise.resolve()
  return new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

function swipeParams(action: AnySwipe, platform: 'ios' | 'android') {
  const defaultMs = platform === 'ios' ? 206 : 107
  if ('distance' in action) {
    const distance = Number.isFinite(action.distance) && action.distance > 0 ? action.distance : 0.5
    const nominalMs = Number.isFinite(action.durationMs) && action.durationMs > 0 ? action.durationMs : defaultMs
    return { direction: action.direction, share: distance / 2, nominalMs, keySuffix: `${distance}:${nominalMs}` }
  }
  const share = { fast: 0.4, slow: 0.125, none: 0.25 }[action.momentum ?? 'none']
  return { direction: action.direction, share, nominalMs: defaultMs, keySuffix: action.momentum ?? 'none' }
}

const failureKey = (error: EngineError) => `${error.code}\0${error.message}`

const { version } = JSON.parse(readFileSync(join(import.meta.dirname, import.meta.filename.endsWith('.ts') ? '../../package.json' : '../../../package.json'), 'utf8'))
const cli = join(import.meta.dirname, import.meta.filename.endsWith('.ts') ? '../../src/cli.mts' : '../../src/cli.mjs')

interface ValidatedOptions {
  platform: 'ios' | 'android'
  resolvedDeviceOption: Partial<DeviceProfile> | undefined
  resolvedClock: string | undefined
  coordinateSwipeMomentum: boolean
  videoFrameIntervalMs: number
  screenshotDelayMs: number | undefined
  maxPollAdvanceMs: number | undefined
  appKey: string | undefined
  initialProps: Record<string, unknown> | undefined
  allowMismatch: boolean | undefined
  linkBase: string | undefined
  defaultPermissions: Record<string, string | undefined> | undefined
}

const URL_SCHEME = /^[a-zA-Z][a-zA-Z\d+.-]*:/

function resolveNavigateUrl(url: string, linkBase: string | undefined): string {
  if (URL_SCHEME.test(url)) return url
  if (!linkBase) {
    throw new ConfigurationError('APP_URL_REQUIRED', `Navigating to relative path ${JSON.stringify(url)} requires petasos({ app: { linkBase } })`)
  }
  let start = 0
  while (start < url.length && url[start] === '/') start++
  const suffix = url.slice(start)
  if (linkBase.endsWith('://')) return linkBase + suffix
  let end = linkBase.length
  while (end > 0 && linkBase[end - 1] === '/') end--
  return `${linkBase.slice(0, end)}/${suffix}`
}

function validateOptions(options: PetasosOptions): ValidatedOptions {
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
  let linkBase: string | undefined
  let defaultPermissions: Record<string, string | undefined> | undefined
  if (options.app !== undefined) {
    if (options.app === null || typeof options.app !== 'object' || Array.isArray(options.app))
      throw badConfig('petasos app must be an object')
    const { linkBase: rawLinkBase, permissions: rawPermissions, ...other } = options.app as Record<string, unknown>
    const unknown = Object.entries(other).find(([, value]) => value !== undefined)
    if (unknown) throw badConfig(`petasos app has unknown option "${unknown[0]}"`)
    if (rawLinkBase !== undefined) {
      if (typeof rawLinkBase !== 'string' || !rawLinkBase.trim() || !URL_SCHEME.test(rawLinkBase))
        throw badConfig(`petasos app.linkBase must be a non-empty URL with a scheme, got ${JSON.stringify(rawLinkBase)}`)
      linkBase = rawLinkBase
    }
    if (rawPermissions !== undefined) {
      defaultPermissions = permissionStates(rawPermissions as Permissions, 'petasos app.permissions', badConfig)
    }
  }
  const { platform = defaultPlatform as 'ios' | 'android', device, colorScheme, clock, allowMismatch, appKey, initialProps, maxPollAdvanceMs } = options
  const resolvedDeviceOption = (device !== undefined || colorScheme !== undefined)
    ? resolveDeviceOption(device, { platform, colorScheme })
    : undefined
  const resolvedClock = resolveClockOption(clock)
  return {
    platform,
    resolvedDeviceOption,
    resolvedClock,
    coordinateSwipeMomentum,
    videoFrameIntervalMs,
    screenshotDelayMs: options.screenshotDelayMs,
    maxPollAdvanceMs,
    appKey,
    initialProps,
    allowMismatch,
    linkBase,
    defaultPermissions,
  }
}

async function buildBundle(projectRoot: string, options: PetasosOptions, platform: 'ios' | 'android', env: NodeJS.ProcessEnv | undefined, signal: AbortSignal) {
  if (options.bundle) return
  const outPath = options.modules !== undefined ? bundlePathOf(findProject(projectRoot), platform, options.modules) : undefined
  const args = [
    'build', '--platform', platform,
    ...(options.modules !== undefined ? ['--modules', options.modules] : []),
    ...(outPath ? ['--out', outPath] : []),
    ...(options.optimize ? ['--optimize'] : []),
    ...(options.allowMismatch ? ['--allow-mismatch'] : []),
  ]
  await promisify(execFile)(process.execPath, [cli, ...args], { cwd: projectRoot, env, signal, maxBuffer: 1 << 28 })
    .catch(error => { throw new EngineError('ENGINE_FAILURE', (error.stderr || error.message).trim(), { retryable: false }) })
}

async function resolveRuntimeConfig(
  projectRoot: string,
  options: PetasosOptions,
  platform: 'ios' | 'android',
  baseBundle: string | undefined,
  existing: { network?: Network, websocket?: SocketMode, tester?: string },
) {
  let bundle = baseBundle
  let network = existing.network
  let websocket = existing.websocket
  let tester = existing.tester
  if (!options.bundle) {
    const project = findProject(projectRoot)
    bundle = bundlePathOf(project, platform, options.modules)
    network ??= await networkOf(project)
    websocket ??= await websocketOf(project)
  }
  if (!tester) tester = testerIn(requireHost(projectRoot, { checkCompatibility: true, allowMismatch: options.allowMismatch }))
  return { appRoot: projectRoot, bundle: bundle!, network, websocket, tester }
}

function appIdentityFor(options: PetasosOptions, projectRoot: string, appKey: string | undefined): string {
  if (options.bundle) {
    const resolvedBundle = resolve(projectRoot, options.bundle)
    const portable = (e2eEngine as { portableAppPath?: (appPath: string, root: string) => string }).portableAppPath
    if (typeof portable === 'function') {
      const normalized = portable(resolvedBundle, projectRoot)
      if (normalized) return normalized
    }
    return relative(projectRoot, resolvedBundle) || basename(resolvedBundle) || 'petasos'
  }
  return appKey || basename(projectRoot) || 'petasos'
}

async function encodeVideoFrames(frames: string, intervalMs: number, outPath: string, signal: AbortSignal) {
  await promisify(execFile)('ffmpeg', ['-v', 'error', '-framerate', `1000/${intervalMs}`, '-i', join(frames, '%06d.png'),
    '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-pix_fmt', 'yuv420p', outPath], { signal })
    .catch(error => { throw new EngineError('ENGINE_FAILURE', error.code === 'ENOENT' ? 'Recording a video needs ffmpeg on the PATH' : error.message, { retryable: false }) })
}

interface RuntimeConfig {
  appRoot?: string
  bundle?: string
  network?: Network
  websocket?: SocketMode
  tester?: string
}

function createPetasosSession(options: PetasosOptions, cfg: ValidatedOptions, getRuntime: () => RuntimeConfig) {
  let defaultPermissions: Record<string, string | undefined> | undefined
  let files: string | undefined
  let host: ReturnType<typeof spawnHost> | undefined
  let lastRead: number | undefined
  let video: { frames: string, startedAt: string, intervalMs: number } | undefined
  let screenshotStageDir: string | undefined
  let snapshot: EngineSnapshot | undefined
  let observeSeq = 0
  let hostGen = 0
  let pendingMcpOpen = false
  let stalledSwipe: {
    key: string, fingerprint: string, observedSeq: number, count: number,
    virtualMs: number, swipeVirtualMs: number, pendingSwipes: number,
    moved: boolean | undefined, unmeasuredSwipes: number, clockAdvanced: boolean
  } | undefined
  let unsupported: EngineError | undefined
  let unsupportedNames: string[] = []
  const deliveredFailures = new Set<string>()
  const deliveredUnsupported = new Set<string>()
  const nodes = new Map<string, SemanticNode>()

  const requireOpenHost = () => {
    if (!host) throw new EngineError('INVALID_STATE', 'The app is closed. Call app.open() to launch it.', { retryable: false })
    return host
  }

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

  const takeFailure = (): EngineError | undefined => {
    const error = unsupported
    const names = unsupportedNames
    unsupported = undefined
    unsupportedNames = []
    if (error && !deliveredFailures.has(failureKey(error))) {
      deliveredFailures.add(failureKey(error))
      for (const name of names) deliveredUnsupported.add(name)
      return error
    }
    return undefined
  }

  const resetFailureState = () => {
    stalledSwipe = undefined
    unsupported = undefined
    unsupportedNames = []
    deliveredFailures.clear()
    deliveredUnsupported.clear()
  }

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

  async function observe(context: CallContext, poll = true) {
    const activeHost = requireOpenHost()
    pendingMcpOpen = false
    const now = performance.now()
    // Six 500ms steps reach 3s in ~400ms at e2e's 100ms cadence, with
    // six chances to see a 3s toast. Keep up with slower real-time polls.
    // Measure from the end of the previous read so slow frame rendering (e.g. with video on) does not snowball `advance`.
    const elapsed = !poll || lastRead === undefined ? 0 : Math.max(500, Math.round(now - lastRead))
    const advance = elapsed && cfg.maxPollAdvanceMs !== undefined ? Math.min(elapsed, cfg.maxPollAdvanceMs) : elapsed
    const remaining = budget(context)
    const noNetworkWait = (options.env?.PETASOS_NO_NETWORK_WAIT ?? process.env.PETASOS_NO_NETWORK_WAIT) === '1'
    if (advance && !noNetworkWait) await activeHost.waitForNetwork(Math.min(300, context.timeoutMs / 2), true)
    const { root, viewport, keyboardVisible } = await activeHost.request('observe', { advance }, remaining()) as {
      root: HostNode, viewport: EngineSnapshot['viewport'], keyboardVisible: boolean
    }
    if (poll) lastRead = performance.now()
    nodes.clear()
    snapshot = { root: convert(root), viewport, keyboardVisible }
    observeSeq++
    return snapshot
  }

  function act(command: string, arg: unknown, context: CallContext, collect?: false, mayHaveCommitted?: boolean): Promise<void>
  function act(command: string, arg: unknown, context: CallContext, collect: true, mayHaveCommitted?: boolean): Promise<unknown>
  async function act(command: string, arg: unknown, context: CallContext, collect = false, mayHaveCommitted = false) {
    const activeHost = requireOpenHost()
    pendingMcpOpen = false
    const previousRead = lastRead
    lastRead = undefined
    if (command !== 'swipe') stalledSwipe = undefined
    try {
      const result = await activeHost.request(command, arg, context, { mayHaveCommitted })
      if (collect) return result
    } catch (error) {
      // A stale target triggers another poll, even if no polling read preceded the action.
      if (error instanceof EngineError && error.code === 'NODE_STALE') lastRead = previousRead ?? performance.now()
      throw error
    }
  }

  // A relaunched app goes on in the same video.
  async function record(context: CallContext) {
    const activeHost = requireOpenHost()
    const capture = video!
    const reply = await activeHost.request('record', { dir: capture.frames, next: readdirSync(capture.frames).length, intervalMs: cfg.videoFrameIntervalMs }, context)
    // Older packed drivers return only the frame index and always capture every 32 ms.
    capture.intervalMs = typeof reply === 'object' && reply !== null && 'intervalMs' in reply &&
      reply.intervalMs === cfg.videoFrameIntervalMs ? cfg.videoFrameIntervalMs : 32
  }

  async function launch(context: CallContext, attempt: HostAttempt, states = defaultPermissions) {
    context.signal.throwIfAborted()
    files ??= mkdtempSync(join(tmpdir(), 'petasos-'))
    hostGen++
    stalledSwipe = undefined
    snapshot = undefined
    nodes.clear()
    const runtime = getRuntime()
    const inherited = parseDeviceEnv(process.env.PETASOS_DEVICE)
    const explicit = parseDeviceEnv(options.env?.PETASOS_DEVICE)
    const effectiveDevice = mergeDeviceEnvs({ platform: cfg.platform }, cfg.resolvedDeviceOption, inherited, explicit)
    const spawnEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...options.env,
      PETASOS_DEVICE: JSON.stringify(effectiveDevice),
      PETASOS_FILES_DIR: files,
      ...(cfg.resolvedClock !== undefined && !options.env?.PETASOS_CLOCK && { PETASOS_CLOCK: cfg.resolvedClock }),
    }
    runtime.tester ??= testerIn(requireHost(runtime.appRoot ?? '.', { checkCompatibility: true, allowMismatch: cfg.allowMismatch }))
    const spawned = spawnHost(runtime.tester, runtime.bundle!, spawnEnv, attempt, runtime.network, recordFailure, runtime.websocket)
    host = spawned
    try {
      if (video) await record(context)
      const launchDims = {
        ...(typeof effectiveDevice.keyboardHeight === 'number' && { keyboardHeight: effectiveDevice.keyboardHeight }),
        ...(typeof effectiveDevice.width === 'number' && { width: effectiveDevice.width }),
        ...(typeof effectiveDevice.height === 'number' && { height: effectiveDevice.height }),
        ...(typeof effectiveDevice.scale === 'number' && { scale: effectiveDevice.scale }),
      }
      await act('launch', { redactSecure: true, platform: effectiveDevice.platform, ...launchDims, appKey: cfg.appKey, ...(cfg.initialProps && { initialProps: cfg.initialProps }), permissions: states }, context)
    } catch (error) {
      // Preserve terminal launch/relaunch failures at attempt scope before stopping the failed host.
      const recorded = spawned.failure() ?? (error instanceof EngineError ? error : new EngineError('ENGINE_FAILURE', String(error), { retryable: false }))
      recordFailure(recorded)
      await spawned.stop()
      if (host === spawned) host = undefined
      throw error
    }
  }

  async function stopHost() {
    const activeHost = host
    host = undefined
    stalledSwipe = undefined
    snapshot = undefined
    lastRead = undefined
    pendingMcpOpen = false
    nodes.clear()
    await activeHost?.stop()
  }

  async function cleanup() {
    await stopHost()
    if (video) rmSync(video.frames, { recursive: true, force: true })
    video = undefined
    if (screenshotStageDir) rmSync(screenshotStageDir, { recursive: true, force: true })
    screenshotStageDir = undefined
    if (files) rmSync(files, { recursive: true, force: true })
    files = undefined
  }

  async function checkUnsupported(timeoutMs = 5000, signal?: AbortSignal) {
    if (unsupported || !host) return
    const activeHost = host
    const hostFailure = activeHost.failure()
    if (hostFailure) {
      recordFailure(hostFailure)
      return
    }
    if (activeHost.failed()) return
    const deadline = performance.now() + timeoutMs
    const remainingMs = () => Math.ceil(deadline - performance.now())
    try {
      // Drain in-flight network transfers and their queued `respond` commands within the cleanup budget before accepting the final report.
      while (true) {
        while (activeHost.hasTransfers()) {
          const waitMs = remainingMs()
          if (waitMs <= 0) {
            recordFailure(new EngineError('ENGINE_FAILURE', 'Petasos network transfers did not finish before attempt settlement', { retryable: false }))
            return
          }
          await activeHost.waitForNetwork(waitMs)
          if (unsupported) return
          const lateFailure = activeHost.failure()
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
        const report = await activeHost.request('report', undefined, { signal: reportSignal, timeoutMs: budgetMs }) as { unsupported?: string[] }
        if (report?.unsupported?.length) {
          recordFailure(new EngineError(
            'ENGINE_FAILURE',
            `the app used native code that petasos has no mock for. Add one, or test this on a device\nNot in petasos: ${report.unsupported.join(', ')}`,
            { retryable: false },
          ), report.unsupported)
          if (unsupported) return
        }
        if (!activeHost.hasTransfers()) break
      }
    } catch (error) {
      // Ignore minimal test stubs that do not implement `report`; surface real host failures/timeouts.
      if (!(error instanceof EngineError && error.code === 'UNSUPPORTED_CAPABILITY')) {
        const terminal = activeHost.failure() ?? (error instanceof EngineError ? error : new EngineError('ENGINE_FAILURE', String(error), { retryable: false }))
        recordFailure(terminal)
      }
    }
  }

  async function restart(context: CallContext, attempt: HostAttempt, reset = false, states?: Record<string, string | undefined>) {
    stalledSwipe = undefined
    pendingMcpOpen = false
    const remaining = budget(context)
    await checkUnsupported(Math.min(5000, remaining().timeoutMs), context.signal)
    try {
      await stopHost()
      if (reset) {
        if (files) {
          rmSync(files, { recursive: true, force: true })
          mkdirSync(files, { mode: 0o700 })
        } else {
          files = mkdtempSync(join(tmpdir(), 'petasos-'))
        }
      }
      await launch(remaining(), attempt, states)
    } catch (error) {
      const recorded = host?.failure() ?? (error instanceof EngineError ? error : new EngineError('ENGINE_FAILURE', String(error), { retryable: false }))
      recordFailure(recorded)
      throw error
    }
  }

  async function closeApp(context: CallContext) {
    if (!host) {
      context.signal.throwIfAborted()
      return
    }
    await checkUnsupported(Math.min(5000, context.timeoutMs), context.signal)
    await stopHost()
  }

  async function resetApp(context: CallContext) {
    if (host) {
      await checkUnsupported(Math.min(5000, context.timeoutMs), context.signal)
      await stopHost()
    } else {
      context.signal.throwIfAborted()
    }
    if (files) {
      rmSync(files, { recursive: true, force: true })
      files = undefined
    }
  }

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

  async function swipe(action: AnySwipe, context: CallContext, box: Rect, point?: ViewportPoint, nodeId?: string, mayHaveCommitted = false) {
    const activeHost = requireOpenHost()
    const { direction, share, nominalMs, keySuffix } = swipeParams(action, cfg.platform)
    // e2e names the scroll direction. The finger travels the other way.
    const dx = (direction === 'left' ? 1 : direction === 'right' ? -1 : 0) * box.width * share
    const dy = (direction === 'up' ? 1 : direction === 'down' ? -1 : 0) * box.height * share
    const from = point ?? { x: box.x + box.width / 2 - dx, y: box.y + box.height / 2 - dy }
    const to = { x: from.x + dx * 2, y: from.y + dy * 2 }
    const key = `${nodeId ?? 'viewport'}:${direction}:${keySuffix}:${Math.round(from.x)},${Math.round(from.y)}`
    const targetId = nodeId ?? (point ? snapshot?.root.ref.id : undefined)
    const fingerprint = scopedFingerprint(targetId, box)
    const deadline = performance.now() + context.timeoutMs
    const remaining = budget(context)
    let fastRetry = false
    let waitMs = 0
    const fresh = {
      key, fingerprint, observedSeq: observeSeq, count: 0, virtualMs: 0, swipeVirtualMs: 0, pendingSwipes: 0,
      moved: undefined, unmeasuredSwipes: 0, clockAdvanced: false,
    }
    if (stalledSwipe?.key === key && stalledSwipe.observedSeq !== observeSeq) {
      const stable = (stalledSwipe.unmeasuredSwipes
        ? stalledSwipe.moved !== true && stalledSwipe.fingerprint === fingerprint
        : stalledSwipe.moved === false) && !activeHost.hasPendingWork()
      const confirmed = stalledSwipe.pendingSwipes === 1
      if (stable) {
        fastRetry = confirmed && stalledSwipe.moved === false && stalledSwipe.clockAdvanced
          && activeHost.pending().inFlight === 0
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
    const beforeVirtualMs = activeHost.virtualMs()
    // Dispatch immediately so command ordering is preserved and swipes can never cross host generations.
    // The same length as e2e's mobile engine, and the speed that its finger has when it leaves the screen, so that a list
    // ends up in the same place. The times were calculated from how far lists went on a simulator and on an emulator.
    const result = await act('swipe', { from, to, ms: nominalMs, momentum: true, settle: true }, remaining(), true, mayHaveCommitted) as { moved?: unknown } | undefined
    if (gen === hostGen && stalledSwipe?.key === key) {
      const afterVirtualMs = activeHost.virtualMs()
      // Keep the conservative delay for bursts, legacy replies, slow clocks and pagination.
      // Check the just-dispatched swipe too: it can start a request or move again.
      stalledSwipe.clockAdvanced = afterVirtualMs - beforeVirtualMs >= nominalMs
      if (fastRetry && !stalledSwipe.pendingSwipes && stalledSwipe.clockAdvanced && result?.moved === false
        && !activeHost.hasPendingWork() && activeHost.pending().inFlight === 0) waitMs = Math.min(waitMs, 10)
      const elapsedVirtualMs = afterVirtualMs > beforeVirtualMs ? afterVirtualMs - beforeVirtualMs : nominalMs
      stalledSwipe.swipeVirtualMs = stalledSwipe.pendingSwipes ? stalledSwipe.swipeVirtualMs + elapsedVirtualMs : elapsedVirtualMs
      if (typeof result?.moved === 'boolean') stalledSwipe.moved = stalledSwipe.moved === true || result.moved
      else stalledSwipe.unmeasuredSwipes++
      stalledSwipe.pendingSwipes++
    }
    if (waitMs > 0 && gen === hostGen && !activeHost.failed() && !context.signal.aborted) {
      const left = deadline - performance.now()
      if (left > waitMs + 50) {
        const { profile } = activeHost
        const startedAt = performance.now()
        await cancellableDelay(waitMs, context.signal)
        profile({ kind: 'wait', reason: 'stalled-swipe', limitMs: waitMs, elapsedMs: performance.now() - startedAt, stallCount, virtualMs })
      }
    }
  }

  async function perform({ id }: { id: string }, action: LocatorActionInput, context: CallContext, mayHaveCommitted = false) {
    requireOpenHost()
    const { kind } = action
    if (kind !== 'swipe') stalledSwipe = undefined
    if (kind === 'press') {
      const remaining = budget(context)
      await act('perform', { id, kind: 'focus' }, context, false, mayHaveCommitted)
      return act('press', { key: action.key }, remaining(), false, mayHaveCommitted)
    }
    if (kind === 'fill') return act('fill', { id, text: action.value }, context, false, mayHaveCommitted)
    if (kind === 'swipe') {
      const node = nodes.get(id)
      if (!node) throw new EngineError('NODE_STALE', 'View is gone', { retryable: true })
      if (!node.rect || node.states?.hidden || node.states?.disabled)
        throw new EngineError('NOT_ACTIONABLE', 'Cannot swipe this view', { retryable: false })
      return swipe(action as AnySwipe, context, node.rect, undefined, id, mayHaveCommitted)
    }
    return act('perform', { id, kind, ms: kind === 'longPress' ? action.durationMs : undefined }, context, false, mayHaveCommitted)
  }

  async function performAt(from: ViewportPoint, action: PointerActionInput, context: CallContext, mayHaveCommitted = false) {
    requireOpenHost()
    if (action.kind !== 'swipe') stalledSwipe = undefined
    if (action.kind === 'tap') return act('tapAt', from, context, false, mayHaveCommitted)
    if (action.kind === 'swipeTo') return act('swipe', { from, to: action.target, ms: action.durationMs ?? 500, momentum: cfg.coordinateSwipeMomentum, settle: true }, context, false, mayHaveCommitted)
    if (action.kind === 'swipe') {
      const remaining = budget(context)
      const { viewport } = snapshot ?? await observe(context, false)
      return swipe(action as AnySwipe, remaining(), { x: 0, y: 0, ...viewport }, from, undefined, mayHaveCommitted)
    }
    throw new EngineError('UNSUPPORTED_CAPABILITY', action.kind, { retryable: false })
  }

  async function captureScreenshot(context: CallContext): Promise<Buffer> {
    const activeHost = requireOpenHost()
    // Capture to a unique private staging file and publish only after
    // the host finishes, so a timed-out host completing late can never overwrite another artifact.
    screenshotStageDir ??= mkdtempSync(join(tmpdir(), 'petasos-shots-'))
    const stagePath = join(screenshotStageDir, `${crypto.randomUUID()}.png`)
    try {
      const remaining = budget(context)
      if (cfg.screenshotDelayMs) await act('advance', { ms: cfg.screenshotDelayMs }, remaining())
      await activeHost.request('screenshot', stagePath, remaining())
    } catch (error) {
      if (!(error instanceof EngineError && error.code === 'OPERATION_TIMEOUT')) {
        rmSync(stagePath, { force: true })
      }
      throw error
    }
    try {
      return readFileSync(stagePath)
    } finally {
      rmSync(stagePath, { force: true })
    }
  }

  // The video plays in the app's time, as it would look on a phone, and not in the shorter time the test took.
  async function startVideo(context: CallContext) {
    requireOpenHost()
    video = { intervalMs: cfg.videoFrameIntervalMs, frames: mkdtempSync(join(tmpdir(), 'petasos-video-')), startedAt: new Date().toISOString() }
    await record(context)
  }

  async function stopVideo(
    context: CallContext,
    writeOutput: (frames: string, intervalMs: number, startedAt: string) => Promise<void>,
  ): Promise<boolean> {
    if (!video) throw new EngineError('INVALID_STATE', 'No video recording is active', { retryable: false })
    const { frames, startedAt, intervalMs } = video
    if (host) await host.request('record', undefined, context)
    video = undefined
    try {
      if (!readdirSync(frames).length) return false
      await writeOutput(frames, intervalMs, startedAt)
      return true
    } finally {
      rmSync(frames, { recursive: true, force: true })
    }
  }

  return {
    observe,
    act,
    launch,
    restart,
    closeApp,
    resetApp,
    stopHost,
    cleanup,
    checkUnsupported,
    recordFailure,
    takeFailure,
    resetFailureState,
    perform,
    performAt,
    captureScreenshot,
    startVideo,
    stopVideo,
    getNode: (id: string) => nodes.get(id),
    isOpen: () => !!host && !host.failed(),
    hasFailedHost: () => !!host?.failed(),
    setDefaultPermissions: (permissions?: Record<string, string | undefined>) => { defaultPermissions = permissions },
    setPendingMcpOpen: (value: boolean) => { pendingMcpOpen = value },
    consumePendingMcpOpen: () => {
      const value = pendingMcpOpen
      pendingMcpOpen = false
      return value
    },
    ensureFiles: () => { files ??= mkdtempSync(join(tmpdir(), 'petasos-')) },
    clearFiles: () => {
      if (files) rmSync(files, { recursive: true, force: true })
      files = undefined
    },
  }
}

export function petasos(options: PetasosOptions = {}) {
  const cfg = validateOptions(options)
  if ('ENGINE_SPI_VERSION' in e2eEngine) return createV1Engine(options, cfg)
  return createV2Engine(options, cfg)
}

function createV1Engine(options: PetasosOptions, cfg: ValidatedOptions) {
  const runtime: RuntimeConfig = {
    appRoot: undefined,
    bundle: options.bundle && resolve(options.bundle),
    network: options.network,
    websocket: options.websocket,
    tester: options.tester,
  }
  const session = createPetasosSession(options, cfg, () => runtime)
  let attempt: V1AttemptContext
  let currentPollScope: (() => unknown) | undefined

  // The part of @e2e-dev/mobile's `device` that works here, with the same names.
  function deviceFixture(context: V1FixtureContext) {
    return context.fixture('device', {
      async openApp(app: string, { relaunch, permissions, ...other }: { relaunch?: boolean, permissions?: Permissions } = {}) {
        if (context.app.bundleId && app !== context.app.bundleId)
          throw new EngineError('UNSUPPORTED_CAPABILITY', `petasos only runs the app under test, ${context.app.bundleId}, not ${app}`, { retryable: false })
        const unknown = Object.entries(other).find(([, value]) => value !== undefined)
        if (unknown) throw new EngineError('UNSUPPORTED_CAPABILITY', `device.openApp({ ${unknown[0]} })`, { retryable: false })
        const states = permissions && permissionStates(permissions, 'device.openApp({ permissions })', badArgument)
        // On a phone, a changed permission ends the app too.
        if (relaunch || states) await session.restart(context.operation(), attempt, false, states)
      },
      async alert(action: 'accept' | 'dismiss') {
        if (action !== 'accept' && action !== 'dismiss')
          throw badArgument(`device.alert takes 'accept' or 'dismiss', got ${JSON.stringify(action)}`)
        await session.act('alert', { action }, context.operation())
      },
    }, { openApp: { kind: 'resource', label: app => app }, alert: { kind: 'resource', label: action => action } })
  }

  return defineEngine({
    name: 'petasos', version, spiVersion: 1, platform: cfg.platform, isolation: 'attempt',
    grantsAllPermissions: true,
    validateApp({ permissions }: { permissions?: Permissions }, { targetName }: { targetName: string }) {
      if (permissions) permissionStates(permissions, `target "${targetName}" app.permissions`, badConfig)
    },
    fixtures: { device: deviceFixture },
    // Once per run, before the first test: Metro alone knows whether the app has changed.
    async prepare({ projectRoot, env, signal }: { projectRoot: string, env?: NodeJS.ProcessEnv, signal: AbortSignal }) {
      await buildBundle(projectRoot, options, cfg.platform, env, signal)
    },
    async init({ projectRoot, app }: { projectRoot: string, app?: AppInfoLike }) {
      runtime.appRoot = projectRoot
      session.setDefaultPermissions(app?.allPermissions ? permissionStates('all', '', badConfig) : (app?.permissions ?? cfg.defaultPermissions))
      const resolved = await resolveRuntimeConfig(projectRoot, options, cfg.platform, runtime.bundle, runtime)
      Object.assign(runtime, resolved)
    },
    async startAttempt(context: V1AttemptContext) {
      attempt = context
      session.resetFailureState()
      session.ensureFiles()
      try {
        // startAttempt has no operation budget.
        await session.launch({ signal: context.signal, timeoutMs: 10_000 }, context)
        // e2e 0.26 opens pinned apps via restart before MCP's first observation. Its SPI
        // exposes no session kind, so match only the standalone mcp/<target>-<attemptId> layout.
        const pendingMcp = !!context.attemptId && basename(dirname(context.artifactsDir)) === 'mcp'
          && basename(context.artifactsDir).endsWith(`-${context.attemptId}`)
        session.setPendingMcpOpen(pendingMcp)
        // e2e runs test bodies and hooks in a poll scope, but not the automatic
        // app.open(). If this runner lacks that helper, honor every restart.
        if (pendingMcp && !currentPollScope) {
          const scope = await import('@e2e-dev/core/lib/expect/poll-scope').catch(() => undefined)
          currentPollScope = scope?.currentPollScope
        }
      } catch (error) {
        await session.cleanup()
        throw error
      }
    },
    // The app used native code that petasos does not have, or the host failed. The test may have caught that error, but it must not pass.
    async settleAttempt(context?: CallContext) {
      await session.checkUnsupported(Math.min(5000, context?.timeoutMs ?? 5000), context?.signal)
      const error = session.takeFailure()
      if (error) throw error
    },
    endAttempt: () => session.cleanup(),
    dispose: () => session.cleanup(),
    observe: (context: CallContext) => session.observe(context),
    async locate(expression: Parameters<typeof resolveExpression>[0], context: CallContext) {
      return resolveExpression(expression, [(await session.observe(context)).root])
    },
    async viewportIntersection({ id }: { id: string }, context: CallContext) {
      await session.observe(context, false)
      const node = session.getNode(id)
      if (!node) throw new EngineError('NODE_STALE', 'View is gone', { retryable: true })
      // The host reports whether any area survives clipping, but no ratio.
      return { intersects: !node.states?.hidden }
    },
    actions: [...LOCATOR_ACTION_KINDS],
    perform: (ref: { id: string }, action: LocatorActionInput, context: CallContext) => session.perform(ref, action, context),
    pointerActions: [...POINTER_ACTION_KINDS],
    performAt: (from: ViewportPoint, action: PointerActionInput, context: CallContext) => session.performAt(from, action, context),
    keyboard: {
      type: (text: string, { replace }: { replace: boolean }, context: CallContext) => session.act('type', { text, replace }, context),
      press: (key: string, context: CallContext) => session.act('press', { key }, context),
      dismiss: (context: CallContext) => session.act('dismissKeyboard', undefined, context),
    },
    session: {
      // No `open`: like a device, app.open() relaunches the app and app.linkBase turns a path into a link.
      openLink: (url: string, context: CallContext) => session.act('openLink', { url }, context),
      back: (context: CallContext) => session.act('back', undefined, context),
      async restart(context: CallContext) {
        const automatic = session.consumePendingMcpOpen() && currentPollScope !== undefined && currentPollScope() === undefined
        if (!automatic || session.hasFailedHost()) return session.restart(context, attempt)
        context.signal.throwIfAborted()
      },
      reset: (context: CallContext) => session.restart(context, attempt, true),
    },
    artifacts: {
      async screenshot(label: string | undefined, context: CallContext) {
        const data = await session.captureScreenshot(context)
        return reserveScreenshotFile(attempt.artifactsDir, label, data).file
      },
      startVideo: (context: CallContext) => session.startVideo(context),
      async stopVideo(context: CallContext) {
        let segment: { path: string, startedAt: string } | undefined
        const wrote = await session.stopVideo(context, async (frames, intervalMs, startedAt) => {
          const path = `video/${crypto.randomUUID()}.mp4`
          mkdirSync(resolve(attempt.artifactsDir, 'video'), { recursive: true })
          await encodeVideoFrames(frames, intervalMs, resolve(attempt.artifactsDir, path), context.signal)
          segment = { path, startedAt }
        })
        return wrote && segment ? [segment] : []
      },
    },
  } as any)
}

function createV2Engine(options: PetasosOptions, cfg: ValidatedOptions) {
  return defineEngine({
    name: 'petasos',
    version,
    platform: cfg.platform,
    appIdentity({ projectRoot }: { projectRoot: string }) {
      return appIdentityFor(options, projectRoot, cfg.appKey)
    },
    async provision({ projectRoot, signal }: { projectRoot: string, signal: AbortSignal }) {
      await buildBundle(projectRoot, options, cfg.platform, process.env, signal)
      return {}
    },
    async start({ projectRoot }: { projectRoot: string }) {
      const runtimeConfig: RuntimeConfig = await resolveRuntimeConfig(
        projectRoot,
        options,
        cfg.platform,
        options.bundle ? resolve(projectRoot, options.bundle) : undefined,
        { network: options.network, websocket: options.websocket, tester: options.tester },
      )
      const activeHandles = new Set<{ dispose(options: { signal: AbortSignal }): Promise<void> }>()

      return {
        async launch({ signal, onEvent }: { signal: AbortSignal, onEvent?: (event: { type: string, [key: string]: unknown }) => void }) {
          const session = createPetasosSession(options, cfg, () => runtimeConfig)
          if (cfg.defaultPermissions) session.setDefaultPermissions(cfg.defaultPermissions)
          const handleAbort = new AbortController()
          const hostAttempt: HostAttempt = {
            signal: handleAbort.signal,
            appLog(entry) {
              onEvent?.({ type: 'console', level: entry.level, text: entry.text })
            },
          }
          try {
            await session.launch({ signal, timeoutMs: 10_000 }, hostAttempt)
          } catch (error) {
            handleAbort.abort()
            await session.cleanup()
            throw error
          }

          let disposed = false
          const handle = {
            logs: true,
            observe: (_options: unknown, call: CallContext) => session.observe(call),
            async locate(expression: Parameters<typeof resolveExpression>[0], call: CallContext) {
              return resolveExpression(expression, [(await session.observe(call)).root])
            },
            async measureViewportIntersection({ id }: { id: string }, call: CallContext) {
              await session.observe(call, false)
              const node = session.getNode(id)
              if (!node) throw new EngineError('NODE_STALE', 'View is gone', { retryable: true })
              return { intersects: !node.states?.hidden }
            },
            actions: { kinds: [...LOCATOR_ACTION_KINDS] },
            perform: (ref: { id: string }, action: LocatorActionInput, call: CallContext) => session.perform(ref, action, call, true),
            pointerActions: { kinds: [...POINTER_ACTION_KINDS] },
            performAt: (from: ViewportPoint, action: PointerActionInput, call: CallContext) => session.performAt(from, action, call, true),
            keyboard: {
              type: (opts: { text: string, replace?: boolean }, call: CallContext) =>
                session.act('type', { text: opts.text, replace: !!opts.replace }, call, false, true),
              press: (opts: { key: string, modifiers?: readonly string[] }, call: CallContext) => {
                const key = opts.modifiers?.length ? `${opts.modifiers.join('+')}+${opts.key}` : opts.key
                return session.act('press', { key }, call, false, true)
              },
              dismiss: (call: CallContext) => session.act('dismissKeyboard', undefined, call, false, true),
            },
            async navigate({ url }: { url: string }, call: CallContext) {
              return session.act('openLink', { url: resolveNavigateUrl(url, cfg.linkBase) }, call, false, true)
            },
            back: (call: CallContext) => session.act('back', undefined, call, false, true),
            async openApp(opts: unknown, call: CallContext) {
              let restart = false
              let states: Record<string, string | undefined> | undefined
              if (opts !== undefined) {
                if (opts === null || typeof opts !== 'object' || Array.isArray(opts))
                  throw badArgument('app.open() options must be an object')
                const { restart: rawRestart, permissions: rawPermissions, ...other } = opts as Record<string, unknown>
                const unknown = Object.entries(other).find(([, value]) => value !== undefined)
                if (unknown)
                  throw new EngineError('UNSUPPORTED_CAPABILITY', `app.open({ ${unknown[0]} })`, { retryable: false })
                if (rawRestart !== undefined && typeof rawRestart !== 'boolean')
                  throw badArgument('app.open() option restart must be a boolean')
                restart = rawRestart === true
                if (rawPermissions !== undefined)
                  states = permissionStates(rawPermissions as Permissions, 'app.open({ permissions })', badArgument)
              }
              if (restart || states || !session.isOpen()) {
                await session.restart(call, hostAttempt, false, states)
              } else {
                call.signal.throwIfAborted()
              }
            },
            closeApp: (call: CallContext) => session.closeApp(call),
            reset: (call: CallContext) => session.resetApp(call),
            async flush(call: CallContext) {
              try {
                await session.checkUnsupported(Math.min(5000, call.timeoutMs), call.signal)
              } catch (error) {
                session.recordFailure(error instanceof EngineError ? error : new EngineError('ENGINE_FAILURE', String(error), { retryable: false }))
              }
              const error = session.takeFailure()
              if (error) onEvent?.({ type: 'error', error })
            },
            artifacts: {
              async screenshot(opts: { fullPage?: boolean, clip?: unknown } | undefined, call: CallContext) {
                if (opts?.fullPage)
                  throw new EngineError('UNSUPPORTED_CAPABILITY', 'fullPage screenshots are not supported', { retryable: false })
                if (opts?.clip !== undefined)
                  throw new EngineError('UNSUPPORTED_CAPABILITY', 'clipped screenshots are not supported', { retryable: false })
                const data = await session.captureScreenshot(call)
                return new Blob([new Uint8Array(data)], { type: 'image/png' })
              },
              startVideo: (call: CallContext) => session.startVideo(call),
              async stopVideo(call: CallContext) {
                let segment: { data: Blob, startedAt: string } | undefined
                const wrote = await session.stopVideo(call, async (frames, intervalMs, startedAt) => {
                  const mp4Path = join(frames, 'out.mp4')
                  await encodeVideoFrames(frames, intervalMs, mp4Path, call.signal)
                  const data = readFileSync(mp4Path)
                  segment = { data: new Blob([new Uint8Array(data)], { type: 'video/mp4' }), startedAt }
                })
                return wrote && segment ? [segment] : []
              },
            },
            extend(step: StepFactory) {
              return {
                context: {
                  device: {
                    openApp: step(
                      { name: 'device.openApp', kind: 'resource', label: (app: string) => app },
                      async (call: CallContext, app: string, opts: { relaunch?: boolean, permissions?: Permissions } = {}) => {
                        void app
                        if (opts === null || typeof opts !== 'object' || Array.isArray(opts))
                          throw badArgument('device.openApp() options must be an object')
                        const { relaunch, permissions: rawPermissions, ...other } = opts
                        const unknown = Object.entries(other).find(([, value]) => value !== undefined)
                        if (unknown)
                          throw new EngineError('UNSUPPORTED_CAPABILITY', `device.openApp({ ${unknown[0]} })`, { retryable: false })
                        if (relaunch !== undefined && typeof relaunch !== 'boolean')
                          throw badArgument('device.openApp({ relaunch }) must be a boolean')
                        const states = rawPermissions !== undefined
                          ? permissionStates(rawPermissions, 'device.openApp({ permissions })', badArgument)
                          : undefined
                        if (relaunch || states || !session.isOpen())
                          await session.restart(call, hostAttempt, false, states)
                      },
                    ),
                    alert: step(
                      { name: 'device.alert', kind: 'resource', label: (action: 'accept' | 'dismiss') => action },
                      async (call: CallContext, action: 'accept' | 'dismiss') => {
                        if (action !== 'accept' && action !== 'dismiss')
                          throw badArgument(`device.alert takes 'accept' or 'dismiss', got ${JSON.stringify(action)}`)
                        await session.act('alert', { action }, call)
                      },
                    ),
                  },
                },
              }
            },
            async dispose(_options: { signal: AbortSignal }) {
              if (disposed) return
              disposed = true
              activeHandles.delete(handle)
              handleAbort.abort()
              await session.cleanup()
            },
          }
          activeHandles.add(handle)
          return handle
        },
        async dispose(disposeOptions: { signal: AbortSignal }) {
          await Promise.allSettled([...activeHandles].map(handle => handle.dispose(disposeOptions)))
        },
      }
    },
  } as any)
}
