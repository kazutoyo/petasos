import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { EngineError, type EngineAttemptContext, type EngineCleanupContext } from '@e2e-dev/core/engine'

type Reply = { ok: true, value: unknown } | { ok: false, code: string, error: string }

export function spawnHost(tester: string, bundle: string, env: NodeJS.ProcessEnv, attempt: EngineAttemptContext) {
  const child = spawn(tester, ['--bundlePath', bundle, '--interactive', '--minLogLevel', 'error', '--featureFlags', '{}'], { env })
  const tail: string[] = []
  let failure: EngineError | undefined
  let pending: PromiseWithResolvers<unknown> | undefined
  let reply: Reply | undefined

  function log(text: string) {
    tail.push(text.slice(-1024))
    if (tail.length > 8) tail.shift()
    attempt.appLog({ source: 'console', level: 'info', text })
  }

  function fail(message: string, code: 'ENGINE_FAILURE' | 'CANCELLED' = 'ENGINE_FAILURE') {
    failure ??= new EngineError(code, [message, ...tail].join('\n'), { retryable: false })
    pending?.reject(failure)
  }

  createInterface({ input: child.stderr }).on('line', log)
  createInterface({ input: child.stdout }).on('line', line => {
    let message
    try { message = JSON.parse(line) } catch { return log(line) }
    if (message?.type === 'lc') reply = message
    else if (message?.type === 'repl-eval-complete') {
      if (!reply) fail('Petasos host returned no result')
      else if (reply.ok) pending?.resolve(reply.value)
      else {
        const code = reply.code === 'UNSUPPORTED' ? 'UNSUPPORTED_CAPABILITY'
          : reply.code === 'NODE_STALE' || reply.code === 'NOT_ACTIONABLE' ? reply.code : 'ENGINE_FAILURE'
        pending?.reject(new EngineError(code, reply.error, { retryable: code === 'NODE_STALE' }))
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
  function request(command: string, arg: unknown, context: EngineCleanupContext) {
    const result = Promise.withResolvers<unknown>()
    const cancel = () => {
      abort()
      result.reject(failure)
    }
    // Reserve time to deliver the failure before the runner expires the step.
    // OPERATION_TIMEOUT loses the log tail and implies a still-usable host.
    const timer = setTimeout(() => {
      fail(`Petasos host timed out during ${command} after ${context.timeoutMs}ms`)
      kill()
      result.reject(failure)
    }, Math.max(1, context.timeoutMs - Math.min(10, context.timeoutMs / 10)))
    context.signal.addEventListener('abort', cancel, { once: true })
    if (context.signal.aborted || attempt.signal.aborted) cancel()
    queue = queue.then(async () => {
      if (failure) return result.reject(failure)
      pending = result
      const source = `$$petasos("${command}", ${JSON.stringify(arg)})`
      child.stdin.write(Buffer.byteLength(source) + '\n' + source)
      await result.promise
    }).catch(result.reject)
    return result.promise.finally(() => {
      clearTimeout(timer)
      context.signal.removeEventListener('abort', cancel)
    })
  }

  async function stop() {
    child.stdin.end()
    const timer = setTimeout(kill, 150)
    await closed
    clearTimeout(timer)
  }
  return { request, stop }
}
