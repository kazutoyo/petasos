import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { EngineError, type EngineAttemptContext, type EngineCleanupContext } from '@e2e-dev/core/engine'
import { answer, type Network } from '../../src/network.mjs'

type Reply =
  | { ok: true, value: unknown, unsupported?: string[] }
  | { ok: false, code: string, error: string, unsupported?: string[] }

// Phones keep downloaded images on disk. These stay for as long as the worker runs, also when an app starts again.
// The host reads the files itself: passing a megabyte of images through its JavaScript takes half a second.
let imageDir: string | undefined
type NetworkResponse = { id?: number, error?: string, status?: number, body?: string | null, file?: string, [key: string]: unknown }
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

export function spawnHost(tester: string, bundle: string, env: NodeJS.ProcessEnv, attempt: EngineAttemptContext, network: Network = 'none', onUnsupported?: (error: EngineError) => void) {
  const child = spawn(tester, ['--bundlePath', bundle, '--interactive', '--minLogLevel', 'error', '--featureFlags', '{}'], { env })
  const tail: string[] = []
  let failure: EngineError | undefined
  let failureObserved = false
  let stopping = false
  let pending: (PromiseWithResolvers<unknown> & { external: boolean, settled: boolean }) | undefined
  let reply: Reply | undefined

  const transfers = new Map<number, AbortController>()
  let idle = Promise.withResolvers<void>()
  function finish(id: number) {
    transfers.delete(id)
    if (!transfers.size) idle.resolve()
  }

  async function waitForNetwork(ms: number) {
    if (!transfers.size) return
    const expired = Promise.withResolvers<void>()
    const timer = setTimeout(expired.resolve, ms)
    await Promise.race([expired.promise, idle.promise])
    clearTimeout(timer)
  }

  function log(text: string) {
    tail.push(text.slice(-1024))
    if (tail.length > 8) tail.shift()
    attempt.appLog({ source: 'console', level: 'info', text })
  }

  function fail(message: string, code: 'ENGINE_FAILURE' | 'CANCELLED' = 'ENGINE_FAILURE') {
    failure ??= new EngineError(code, [message, ...tail].join('\n'), { retryable: false })
    if (pending) {
      if (pending.external && !pending.settled) failureObserved = true
      pending.reject(failure)
    }
  }

  createInterface({ input: child.stderr }).on('line', log)
  createInterface({ input: child.stdout }).on('line', line => {
    let message
    try { message = JSON.parse(line) } catch { return log(line) }
    if (message?.type === 'request') {
      const { id } = message
      const controller = new AbortController()
      if (!transfers.size) idle = Promise.withResolvers<void>()
      transfers.set(id, controller)
      const image = network === 'device' && message.image ? JSON.stringify([message.url, message.headers]) : undefined
      const known = image && images.get(image)
      const response: Promise<NetworkResponse> = known ? Promise.resolve({ ...known, id }) : answer(network, message, controller.signal)
      response.then(async response => {
        if (controller.signal.aborted || failure) return
        if (message.image && 'status' in response && !('file' in response)) response = saveImage(response)
        if (image && 'status' in response && response.status === 200) images.set(image, response)
        if (response.error && typeof network === 'function') log(response.error)
        await request('respond', response, { signal: attempt.signal, timeoutMs: 5000 }, { external: false, startTimerOnSend: true })
      }).catch(error => fail(error.message)).finally(() => finish(id))
    } else if (message?.type === 'abort') {
      transfers.get(message.id)?.abort()
      finish(message.id)
    } else if (message?.type === 'lc') reply = message
    else if (message?.type === 'repl-eval-complete') {
      if (!reply) fail('Petasos host returned no result')
      else {
        if (reply.unsupported?.length) {
          const text = !reply.ok && reply.code === 'UNSUPPORTED_NATIVE'
            ? reply.error
            : `the app used native code that petasos has no mock for. Add one, or test this on a device\nNot in petasos: ${reply.unsupported.join(', ')}`
          onUnsupported?.(new EngineError('ENGINE_FAILURE', text, { retryable: false }))
        }
        if (reply.ok) pending?.resolve(reply.value)
        else {
          const code = reply.code === 'UNSUPPORTED' ? 'UNSUPPORTED_CAPABILITY'
            : reply.code === 'NODE_STALE' || reply.code === 'NOT_ACTIONABLE' ? reply.code : 'ENGINE_FAILURE'
          const error = new EngineError(code, reply.error, { retryable: code === 'NODE_STALE' })
          if (reply.code === 'UNSUPPORTED_NATIVE' && !reply.unsupported?.length) onUnsupported?.(error)
          pending?.reject(error)
        }
      }
      pending = reply = undefined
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
    process.off('exit', kill)
    attempt.signal.removeEventListener('abort', abort)
    fail('Petasos host crashed with ' + (signal ?? 'exit code ' + code))
    resolve()
  }))

  let queue = Promise.resolve()
  function request(
    command: string,
    arg: unknown,
    context: EngineCleanupContext,
    { external = true, startTimerOnSend = false }: { external?: boolean, startTimerOnSend?: boolean } = {},
  ) {
    const result = Promise.withResolvers<unknown>()
    let callerSettled = false
    let current: (PromiseWithResolvers<unknown> & { external: boolean, settled: boolean }) | undefined
    const cancel = () => {
      callerSettled = true
      if (current) current.settled = true
      abort()
      result.reject(failure)
    }
    // Reserve time to deliver the failure before the runner expires the step.
    // OPERATION_TIMEOUT loses the log tail and implies a still-usable host.
    // A last look shortly before the deadline of an assertion is the exception: with this code e2e reports what the
    // assertion was about. The host goes on, and the queue waits for its answer.
    const short = command === 'observe' && context.timeoutMs < 1000
    let timer: ReturnType<typeof setTimeout> | undefined
    const armTimer = () => {
      if (timer !== undefined) return
      timer = setTimeout(() => {
        callerSettled = true
        if (current) current.settled = true
        if (short) return result.reject(new EngineError('OPERATION_TIMEOUT', 'Petasos had no time left to look at the screen', { retryable: false }))
        if (external) failureObserved = true
        fail(`Petasos host timed out during ${command} after ${context.timeoutMs}ms`)
        kill()
        result.reject(failure)
      }, Math.max(1, context.timeoutMs - Math.min(10, context.timeoutMs / 10)))
    }
    if (!startTimerOnSend) armTimer()
    context.signal.addEventListener('abort', cancel, { once: true })
    if (context.signal.aborted || attempt.signal.aborted) cancel()
    queue = queue.then(async () => {
      if (failure) {
        if (external && !callerSettled) failureObserved = true
        return result.reject(failure)
      }
      if (startTimerOnSend) armTimer()
      const answered = current = pending = Object.assign(Promise.withResolvers<unknown>(), { external, settled: callerSettled })
      answered.promise.then(result.resolve, result.reject)
      const source = `$$petasos("${command}", ${JSON.stringify(arg)})`
      child.stdin.write(Buffer.byteLength(source) + '\n' + source)
      await answered.promise
    }).catch(result.reject)
    return result.promise.finally(() => {
      callerSettled = true
      if (current) current.settled = true
      if (timer !== undefined) clearTimeout(timer)
      context.signal.removeEventListener('abort', cancel)
    })
  }

  async function stop() {
    stopping = true
    for (const controller of transfers.values()) controller.abort()
    transfers.clear()
    idle.resolve()
    child.stdin.end()
    const timer = setTimeout(kill, 150)
    await closed
    clearTimeout(timer)
  }
  return {
    request, waitForNetwork, stop,
    failed: () => !!failure,
    unobservedFailure: () => (!stopping && failure && !failureObserved ? failure : undefined),
  }
}
