import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { EngineError } from '@e2e-dev/core/engine'
import { sockets } from '../../src/sockets.mjs'
import { answer, streams, type Network, type SocketMode } from '../../src/network.mjs'

export interface HostAttempt {
  readonly signal: AbortSignal
  appLog(entry: { source: 'console', level: 'info' | 'warning' | 'error', text: string }): void
}

export interface HostCallContext {
  readonly signal: AbortSignal
  readonly timeoutMs: number
}

type Reply =
  | { ok: true, value: unknown, unsupported?: string[], virtualMs?: number, inFlight?: number, pending?: number }
  | { ok: false, code: string, error: string, unsupported?: string[], virtualMs?: number, inFlight?: number, pending?: number }

// Phones keep downloaded images on disk. These stay for as long as the worker runs, also when an app starts again.
// The host reads the files itself: passing a megabyte of images through its JavaScript takes half a second.
let imageDir: string | undefined
type NetworkResponse = { source?: ReadableStream<Uint8Array>, id?: number, error?: string, status?: number, body?: string | null, file?: string, [key: string]: unknown }
const images = new Map<string, NetworkResponse>()
function saveImage(response: NetworkResponse): NetworkResponse {
  if (!imageDir) {
    const dir = imageDir = mkdtempSync(join(tmpdir(), 'petasos-images-'))
    process.once('exit', () => rmSync(dir, { recursive: true, force: true }))
  }
  const file = join(imageDir, randomUUID())
  writeFileSync(file, Buffer.from(response.body ?? '', 'base64'))
  return { ...response, body: null, file }
}

export function spawnHost(tester: string, bundle: string, env: NodeJS.ProcessEnv, attempt: HostAttempt, network: Network = 'none', onUnsupported?: (error: EngineError, unsupported?: string[]) => void, websocket: SocketMode = 'none') {
  const child = spawn(tester, ['--bundlePath', bundle, '--interactive', '--minLogLevel', 'error', '--featureFlags', '{}'], { env })
  const tail: string[] = []
  let failure: EngineError | undefined
  let stopping = false
  let launched = false
  let pending: PromiseWithResolvers<unknown> | undefined
  let reply: Reply | undefined
  let lastVirtualMs = 0
  let lastInFlight = 0
  let lastPending = 0
  const parsedHang = Number(env.PETASOS_HOST_TIMEOUT_MS)
  const hangMs = Number.isFinite(parsedHang) && parsedHang > 0 ? parsedHang : 20_000
  const profileFile = env.PETASOS_PROFILE
  const profile = (entry: Record<string, unknown>) => {
    if (!profileFile) return
    try { appendFileSync(profileFile, JSON.stringify({ at: performance.now(), ...entry }) + '\n', { mode: 0o600 }) } catch { /* Profiling is best-effort. */ }
  }

  const receive = (event: object) => request('respond', event, {signal: attempt.signal, timeoutMs: hangMs},
    {external: false, startTimerOnSend: true})
  const streaming = streams(receive, error => { if (!stopping) fail(error.message) })
  const events: unknown[] = []
  let sending = false
  async function drain() {
    if (sending) return
    sending = true
    try {
      while (events.length && !stopping && !failure) {
        await receive({events: events.splice(0, 32)})
      }
    } catch (error) {
      if (!stopping) fail(error instanceof EngineError ? error : String(error))
    } finally { sending = false }
  }
  const connections = sockets(websocket, event => {
    if (stopping || failure) return
    if (events.length >= 1024) return fail('WebSocket event queue overflow')
    events.push(event)
    void drain()
  })
  const transfers = new Map<number, AbortController>()
  let idle = Promise.withResolvers<void>()
  function finish(id: number) {
    transfers.delete(id)
    if (!transfers.size) idle.resolve()
  }

  async function waitForNetwork(ms: number, beforeObserve = false) {
    if (!transfers.size) return
    const startedAt = performance.now()
    const expired = Promise.withResolvers<void>()
    const timer = setTimeout(expired.resolve, ms)
    await Promise.race([expired.promise, idle.promise])
    clearTimeout(timer)
    if (beforeObserve) profile({ kind: 'wait', reason: 'pre-observe-network', limitMs: ms, elapsedMs: performance.now() - startedAt })
  }

  function log(text: string, level: 'info' | 'warning' | 'error' = 'info') {
    tail.push(text.slice(-1024))
    if (tail.length > 8) tail.shift()
    attempt.appLog({ source: 'console', level, text })
  }

  function fail(message: string | EngineError, code: 'ENGINE_FAILURE' | 'CANCELLED' = 'ENGINE_FAILURE') {
    failure ??= message instanceof EngineError ? message : new EngineError(code, [message, ...tail].join('\n'), { retryable: false })
    pending?.reject(failure)
  }

  createInterface({ input: child.stderr }).on('line', log)
  createInterface({ input: child.stdout }).on('line', line => {
    let message
    try { message = JSON.parse(line) } catch { return log(line) }
    if (message?.type === 'socket') {
      if (!stopping && !failure) connections.handle(message)
    } else if (message?.type === 'request') {
      const { id } = message
      const controller = new AbortController()
      if (!transfers.size) idle = Promise.withResolvers<void>()
      transfers.set(id, controller)
      const image = network === 'device' && message.image ? JSON.stringify([message.url, message.headers]) : undefined
      const known = image && images.get(image)
      const networkStarted = performance.now()
      const response: Promise<NetworkResponse> = known ? Promise.resolve({ ...known, id }) : answer(network, message, controller.signal)
      response.then(async response => {
        profile({ kind: 'network', id, method: message.method, ms: performance.now() - networkStarted, status: response.status, cached: !!known, failed: !!response.error })
        if (controller.signal.aborted || failure || stopping) {
          await response.source?.cancel()
          return
        }
        if (message.image && 'status' in response && !('file' in response)) response = saveImage(response)
        if (image && 'status' in response && response.status === 200) images.set(image, response)
        if (response.error && typeof network === 'function') log(response.error)
        const {source, ...headers} = response
        if (source) streaming.register(id, source, message.streaming === 'text')
        try { await receive(headers) }
        catch (error) { streaming.cancel(id); throw error }
      }).catch(error => fail(error instanceof EngineError ? error : error.message)).finally(() => finish(id))
    } else if (message?.type === 'streamReady') {
      streaming.ready(message.id)
    } else if (message?.type === 'abort') {
      streaming.cancel(message.id)
      transfers.get(message.id)?.abort()
      finish(message.id)
    } else if (message?.type === 'lc') {
      reply = message
      if (Number.isFinite(message.virtualMs)) lastVirtualMs = message.virtualMs
      if (Number.isFinite(message.inFlight)) lastInFlight = message.inFlight
      if (Number.isFinite(message.pending)) lastPending = message.pending
    }
    else if (message?.type === 'repl-eval-complete') {
      if (!reply) fail('Petasos host returned no result')
      else {
        if (reply.unsupported?.length) {
          const text = !reply.ok && reply.code === 'UNSUPPORTED_NATIVE'
            ? reply.error
            : `the app used native code that petasos has no mock for. Add one, or test this on a device\nNot in petasos: ${reply.unsupported.join(', ')}`
          onUnsupported?.(new EngineError('ENGINE_FAILURE', text, { retryable: false }), reply.unsupported)
        }
        if (reply.ok) pending?.resolve(reply.value)
        else {
          const code = reply.code === 'UNSUPPORTED' ? 'UNSUPPORTED_CAPABILITY'
            : reply.code === 'NODE_STALE' || reply.code === 'NOT_ACTIONABLE' ? reply.code : 'ENGINE_FAILURE'
          const error = new EngineError(code, reply.error, { retryable: code === 'NODE_STALE' })
          if ((reply.code === 'UNSUPPORTED_NATIVE' && !reply.unsupported?.length) || reply.code === 'APP_CRASHED') onUnsupported?.(error)
          pending?.reject(error)
        }
      }
      pending = reply = undefined
    } else if (message?.type === 'console-log' && typeof message.message === 'string') {
      const level = String(message.level).toLowerCase()
      log(message.message, level === 'warn' || level === 'warning' ? 'warning'
        : level === 'error' || level === 'fatal' ? 'error' : 'info')
    } else log(line)
  })

  const kill = () => { child.kill('SIGKILL') }
  const abort = () => { fail('Petasos host aborted', 'CANCELLED'); kill() }
  process.once('exit', kill)
  attempt.signal.addEventListener('abort', abort, { once: true })
  // On EPIPE let close report the actual exit status after draining stdout.
  child.stdin.on('error', (error: NodeJS.ErrnoException) => { if (error.code !== 'EPIPE') fail(error.message) })
  child.on('error', error => fail('Petasos host failed: ' + error.message))
  const closed = new Promise<void>(resolve => child.once('close', (code, signal) => {
    streaming.stop()
    connections.stop()
    process.off('exit', kill)
    attempt.signal.removeEventListener('abort', abort)
    fail('Petasos host crashed with ' + (signal ?? 'exit code ' + code))
    resolve()
  }))

  let queue = Promise.resolve()
  function request(
    command: string,
    arg: unknown,
    context: HostCallContext,
    { external = true, startTimerOnSend = false, mayHaveCommitted = false }: { external?: boolean, startTimerOnSend?: boolean, mayHaveCommitted?: boolean } = {},
  ) {
    const requestId = profileFile ? randomUUID() : undefined
    const queuedAt = performance.now()
    let sent = false
    const result = Promise.withResolvers<unknown>()
    let callerSettled = false
    const cancel = () => {
      if (callerSettled) return
      const reason = context.signal.aborted ? context.signal.reason : undefined
      if (postLaunchExternal && !attempt.signal.aborted && reason instanceof EngineError && reason.code === 'OPERATION_TIMEOUT') {
        expireCaller()
        return
      }
      callerSettled = true
      abort()
      result.reject(failure)
    }
    // Two independent timers:
    // 1. Caller deadline (`callerTimer`): starts when queued (or on send for internal `respond`). Before `launch` completes,
    //    expiry is terminal and includes the log tail. After `launch`, expiry only rejects the caller with OPERATION_TIMEOUT
    //    without killing the host; unsent expired commands are skipped so no late tap/swipe runs.
    // 2. Host watchdog (`watchdog`): armed on actual transmission for every post-launch command (`hangMs`, default 20s).
    //    Stays armed until the reply completes even if the caller already timed out, killing genuinely hung hosts with log tail.
    const postLaunchExternal = launched && external
    const timeoutDelay = Math.max(1, context.timeoutMs - Math.min(10, context.timeoutMs / 10))
    let callerDeadline = startTimerOnSend ? Number.POSITIVE_INFINITY : performance.now() + timeoutDelay
    let callerTimer: ReturnType<typeof setTimeout> | undefined
    const expireCaller = () => {
      if (callerSettled) return
      callerSettled = true
      if (callerTimer !== undefined) clearTimeout(callerTimer)
      profile({ kind: 'caller-timeout', requestId, command, external, phase: sent ? 'sent' : 'queued',
        timeoutMs: context.timeoutMs, elapsedMs: performance.now() - queuedAt })
      if (postLaunchExternal) {
        const timeoutError = new EngineError(
          'OPERATION_TIMEOUT',
          `Petasos did not finish ${command} in the ${Math.round(context.timeoutMs)}ms that were left`,
          { retryable: false },
        )
        if (mayHaveCommitted && sent) {
          return result.reject(new EngineError(
            'ACTION_MAY_HAVE_COMMITTED',
            `Petasos timed out after sending ${command} in the ${Math.round(context.timeoutMs)}ms that were left`,
            { retryable: false, cause: timeoutError },
          ))
        }
        return result.reject(timeoutError)
      }
      fail(`Petasos host timed out during ${command} after ${context.timeoutMs}ms`)
      kill()
      result.reject(failure)
    }
    const armCallerTimer = () => {
      if (callerTimer !== undefined) return
      callerDeadline = performance.now() + timeoutDelay
      callerTimer = setTimeout(expireCaller, timeoutDelay)
    }
    if (!startTimerOnSend) armCallerTimer()
    context.signal.addEventListener('abort', cancel, { once: true })
    if (context.signal.aborted || attempt.signal.aborted) cancel()
    queue = queue.then(async () => {
      if (failure) return result.reject(failure)
      // Check monotonic deadline before dispatch in case synchronous work delayed the timer callback.
      if (!callerSettled && performance.now() >= callerDeadline) expireCaller()
      // Do not send a command whose caller already timed out while waiting in the queue.
      if (callerSettled) return
      if (startTimerOnSend) armCallerTimer()
      const startedAt = performance.now()
      const queueMs = startedAt - queuedAt
      sent = true
      profile({ kind: 'command-start', requestId, command, queueMs, external })
      const answered = pending = Promise.withResolvers<unknown>()
      answered.promise.then(result.resolve, result.reject)
      const source = `$$petasos("${command}", ${JSON.stringify(arg)})`
      child.stdin.write(Buffer.byteLength(source) + '\n' + source)
      const watchdog = launched ? setTimeout(() => {
        fail(`Petasos host timed out during ${command} after ${hangMs}ms`)
        kill()
      }, hangMs) : undefined
      let ok = false
      try {
        await answered.promise
        ok = true
        if (command === 'launch') launched = true
      } catch {
        // Already forwarded to `result` (or `failure` if detached); keep the queue chain alive.
      } finally {
        profile({ kind: 'command', requestId, command, queueMs, runMs: performance.now() - startedAt, totalMs: performance.now() - queuedAt, external, ok })
        if (watchdog !== undefined) clearTimeout(watchdog)
      }
    }).catch(result.reject)
    return result.promise.finally(() => {
      callerSettled = true
      if (callerTimer !== undefined) clearTimeout(callerTimer)
      context.signal.removeEventListener('abort', cancel)
    })
  }

  async function stop() {
    stopping = true
    streaming.stop()
    connections.stop()
    for (const controller of transfers.values()) controller.abort()
    transfers.clear()
    idle.resolve()
    child.stdin.end()
    const timer = setTimeout(kill, 150)
    await closed
    clearTimeout(timer)
  }
  const networkPending = () => ({
    transfers: transfers.size,
    inFlight: lastInFlight,
    delayed: Math.max(0, lastPending - lastInFlight),
  })
  return {
    request, waitForNetwork, stop, profile,
    virtualMs: () => lastVirtualMs,
    pending: networkPending,
    hasPendingWork: () => transfers.size > 0 || networkPending().delayed > 0,
    hasTransfers: () => transfers.size > 0,
    failed: () => !!failure,
    failure: () => (!stopping ? failure : undefined),
    unobservedFailure: () => (!stopping ? failure : undefined),
  }
}
