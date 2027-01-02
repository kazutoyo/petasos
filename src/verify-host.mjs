// Direct headless host transport for isolated `petasos verify` matrix cases.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {answer as answerNetwork, streams} from './network.mjs';
import {sanitizeDiagnosticText} from './session-diagnostics.mjs';
import {sockets} from './sockets.mjs';

const MAX_LOGS = 200;
const MAX_EVENTS = 1024;
const MAX_RESPOND_BATCHES = 32;
const MAX_STDERR_TAIL = 8;
const STDERR_LINE_LIMIT = 1024;
const KILL_GRACE_MS = 250;

/**
 * Create an error with a structured verify/host code.
 * @param {string} code
 * @param {string} message
 * @param {Iterable<string>} [secrets]
 * @returns {Error & {code: string}}
 */
export function hostError(code, message, secrets = []) {
  const err = /** @type {Error & {code: string}} */ (new Error(sanitizeDiagnosticText(message, secrets)));
  err.code = code;
  return err;
}

/**
 * Build an isolated environment for one matrix case.
 * Strips persistent storage overrides, open-action handoffs, and all PETASOS_SECRET_* variables.
 *
 * @param {import('./types.d.ts').VerifyCase} entry
 * @param {string | undefined} clock
 * @returns {NodeJS.ProcessEnv}
 */
export function buildCaseEnv(entry, clock) {
  /** @type {NodeJS.ProcessEnv} */
  const env = {...process.env};
  delete env.PETASOS_FILES_DIR;
  delete env.PETASOS_OPEN_ACTIONS_FILE;
  for (const key of Object.keys(env)) {
    if (key.startsWith('PETASOS_SECRET_')) delete env[key];
  }
  env.PETASOS_DEVICE = JSON.stringify(entry.env);
  if (clock !== undefined) env.PETASOS_CLOCK = clock;
  else delete env.PETASOS_CLOCK;
  return env;
}

/**
 * Spawn one `fantom_tester` process and expose a serialized, abort-aware RPC wrapper.
 *
 * @param {{
 *   tester: string,
 *   bundlePath: string,
 *   env: NodeJS.ProcessEnv,
 *   network: import('./network.d.mts').Network,
 *   websocket: import('./network.d.mts').SocketMode,
 *   diagnostics: ReturnType<typeof import('./session-diagnostics.mjs').createSessionDiagnostics>,
 *   secrets: Set<string>,
 *   signal: AbortSignal,
 * }} options
 */
export function spawnVerifyHost({tester, bundlePath, env, network, websocket, diagnostics, secrets, signal}) {
  const child = spawn(
    tester,
    ['--bundlePath', bundlePath, '--interactive', '--minLogLevel', 'error', '--featureFlags', '{}'],
    {stdio: ['pipe', 'pipe', 'pipe'], env},
  );

  let virtualMs = 0;
  let hostShutdown = false;
  let overflow = false;
  let closed = false;
  let aborted = false;
  /** @type {(Error & {code: string}) | null} */
  let abortErr = null;
  /** @type {(Error & {code: string}) | null} */
  let spawnErr = null;
  /** @type {{code: number | null, signal: NodeJS.Signals | null, beforeShutdown: boolean} | null} */
  let hostExit = null;
  /** @type {(Error & {code: string}) | null} */
  let lastFatalError = null;
  /** @type {any} */
  let lastReply = null;
  /** @type {{resolve: (value: any) => void, reject: (error: Error) => void} | null} */
  let activeCommand = null;
  /** @type {Set<string>} */
  const unanswered = new Set();
  /** @type {string[]} */
  const stderrTail = [];
  /** @type {Map<number, {controller: AbortController, text: boolean, result: Promise<any>}>} */
  const pending = new Map();
  /** @type {any[]} */
  const events = [];
  /** @type {Array<() => void>} */
  const acknowledgements = [];
  /** @type {Set<(error: Error) => void>} */
  const abortWaiters = new Set();

  const noteFailure = (message) => {
    if (unanswered.size >= MAX_LOGS) return;
    unanswered.add(sanitizeDiagnosticText(message, secrets));
  };

  const rememberFillValue = (name, arg) => {
    if (name === 'openFill' && typeof arg?.value === 'string' && arg.value.length > 0) {
      secrets.add(arg.value);
    } else if ((name === 'fill' || name === 'type') && typeof arg?.text === 'string' && arg.text.length > 0) {
      secrets.add(arg.text);
    } else if (name === 'inputText' && typeof arg === 'string' && arg.length > 0) {
      secrets.add(arg);
    }
  };

  const stderrSuffix = () => (stderrTail.length ? `\n${stderrTail.join('\n')}` : '');

  const hostStopped = () => closed || spawnErr !== null || child.exitCode != null || child.signalCode != null || child.stdin.destroyed;

  function toAbortError(reason) {
    if (reason && typeof reason === 'object' && reason.name === 'TimeoutError') {
      return hostError('TIMEOUT', reason.message || 'Case timed out', secrets);
    }
    const msg = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : 'Verification aborted';
    return hostError('HOST_EXITED', msg, secrets);
  }

  function settleCommandError(error) {
    const cmd = activeCommand;
    activeCommand = null;
    lastReply = null;
    cmd?.reject(error);
  }

  function rejectAbortWaiters(error) {
    for (const reject of abortWaiters) reject(error);
    abortWaiters.clear();
  }

  function releaseAcknowledgements() {
    while (acknowledgements.length) {
      const resolve = acknowledgements.shift();
      resolve?.();
    }
  }

  function abortPendingWork() {
    streaming.stop();
    for (const item of pending.values()) {
      item.controller.abort();
      void item.result.then(result => {
        if (result?.source) void result.source.cancel().catch(() => {});
      }, () => {});
    }
    pending.clear();
    releaseAcknowledgements();
  }

  function enqueue(event) {
    if (hostShutdown || aborted) return;
    if (events.length >= MAX_EVENTS) {
      overflow = true;
      const err = hostError('HOST_EXITED', 'Network event queue overflow', secrets);
      lastFatalError ??= err;
      settleCommandError(err);
      rejectAbortWaiters(err);
      try { child.kill('SIGKILL'); } catch {}
      return;
    }
    events.push(event);
  }

  const connections = sockets(websocket, enqueue);
  const streaming = streams(
    event => new Promise(resolve => {
      if (hostShutdown || aborted || closed) { resolve(undefined); return; }
      enqueue(event);
      acknowledgements.push(() => resolve(undefined));
    }),
    error => noteFailure(error.message),
  );

  function beginShutdown() {
    if (hostShutdown) return;
    hostShutdown = true;
    abortPendingWork();
    connections.stop();
    try {
      if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
    } catch {}
  }

  const onProcessExit = () => {
    try { child.kill('SIGKILL'); } catch {}
  };
  process.once('exit', onProcessExit);

  const onAbort = () => {
    if (aborted) return;
    aborted = true;
    abortErr = toAbortError(signal.reason);
    lastFatalError ??= abortErr;
    beginShutdown();
    settleCommandError(abortErr);
    rejectAbortWaiters(abortErr);
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, {once: true});

  child.stdin.on('error', error => {
    if (!('code' in error) || error.code !== 'EPIPE') {
      const err = hostError('HOST_EXITED', `Host stdin error: ${error.message}`, secrets);
      lastFatalError ??= err;
      settleCommandError(err);
    }
  });

  child.on('error', error => {
    spawnErr = hostError('HOST_EXITED', `Failed to start host: ${error.message}`, secrets);
    lastFatalError ??= spawnErr;
    settleCommandError(spawnErr);
    rejectAbortWaiters(spawnErr);
  });

  const stderrLines = child.stderr ? createInterface({input: child.stderr}) : null;
  stderrLines?.on('line', line => {
    const clean = sanitizeDiagnosticText(line, secrets).slice(0, STDERR_LINE_LIMIT);
    if (!clean) return;
    stderrTail.push(clean);
    if (stderrTail.length > MAX_STDERR_TAIL) stderrTail.shift();
  });

  const stdoutLines = child.stdout ? createInterface({input: child.stdout}) : null;
  stdoutLines?.on('line', line => {
    /** @type {any} */
    let message;
    try { message = JSON.parse(line); } catch { message = {line}; }
    if (!message || typeof message !== 'object') return;
    if (message.type === 'socket') {
      if (!hostShutdown && !aborted) connections.handle(message);
    } else if (message.type === 'native-call') {
      diagnostics.recordNativeCall(message);
    } else if (message.type === 'request') {
      if (hostShutdown || aborted) return;
      const controller = new AbortController();
      const result = Promise.resolve()
        .then(() => diagnostics.answer(network, message, controller.signal))
        .catch(error => ({
          id: message.id,
          error: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error), secrets),
        }));
      pending.set(message.id, {controller, text: message.streaming === 'text', result});
    } else if (message.type === 'streamReady') {
      if (!hostShutdown && !aborted) streaming.ready(message.id);
    } else if (message.type === 'abort') {
      streaming.cancel(message.id);
      const item = pending.get(message.id);
      if (item) {
        item.controller.abort();
        pending.delete(message.id);
      }
    } else if (message.type === 'lc') {
      lastReply = message;
      if (Number.isFinite(message.virtualMs)) virtualMs = message.virtualMs;
    } else if (message.type === 'console-log') {
      diagnostics.recordConsole(message);
    } else if (message.type === 'repl-eval-complete') {
      const cmd = activeCommand;
      const reply = lastReply;
      activeCommand = null;
      lastReply = null;
      if (!cmd) return;
      if (!reply) {
        const err = hostError('HOST_EXITED', `Petasos host returned no result${stderrSuffix()}`, secrets);
        lastFatalError ??= err;
        cmd.reject(err);
      } else if (reply.ok) {
        cmd.resolve(reply.value);
      } else {
        const code = typeof reply.code === 'string' ? reply.code : 'INTERNAL';
        const stack = reply.stack ? `\n${reply.stack}` : '';
        const err = hostError(code, `${code}: ${reply.error ?? 'Unknown error'}${stack}`, secrets);
        if (code === 'APP_CRASHED' || code === 'UNSUPPORTED_NATIVE') lastFatalError = err;
        cmd.reject(err);
      }
    }
  });

  /** @type {Promise<void>} */
  const hostClosed = new Promise(resolve => {
    child.once('close', (code, exitSignal) => {
      closed = true;
      hostExit = {code, signal: exitSignal, beforeShutdown: !hostShutdown};
      process.off('exit', onProcessExit);
      signal.removeEventListener('abort', onAbort);
      streaming.stop();
      connections.stop();
      abortPendingWork();
      stdoutLines?.close();
      stderrLines?.close();
      const reason = abortErr
        ?? spawnErr
        ?? (overflow
          ? hostError('HOST_EXITED', 'Network event queue overflow', secrets)
          : hostError(
            'HOST_EXITED',
            `Petasos host exited with ${exitSignal ? `signal ${exitSignal}` : `exit code ${code}`}${stderrSuffix()}`,
            secrets,
          ));
      if (!hostShutdown) lastFatalError ??= reason;
      settleCommandError(reason);
      rejectAbortWaiters(reason);
      resolve();
    });
  });

  function sendCommand(name, arg) {
    if (aborted && abortErr) return Promise.reject(abortErr);
    if (spawnErr) return Promise.reject(spawnErr);
    if (hostShutdown || hostStopped() || child.stdin.writableEnded) {
      return Promise.reject(hostError('HOST_EXITED', 'The host is shutting down', secrets));
    }
    return new Promise((resolve, reject) => {
      activeCommand = {resolve, reject};
      const source = `$$petasos(${JSON.stringify(name)}, ${JSON.stringify(arg)})`;
      try {
        child.stdin.write(Buffer.byteLength(source) + '\n' + source);
      } catch (error) {
        const err = hostError('HOST_EXITED', `Failed to write to host: ${error instanceof Error ? error.message : String(error)}`, secrets);
        lastFatalError ??= err;
        settleCommandError(err);
      }
    });
  }

  function waitNextPending() {
    if (aborted && abortErr) return Promise.reject(abortErr);
    if (hostStopped()) return Promise.reject(hostError('HOST_EXITED', 'The host exited while waiting for network mocks', secrets));
    const racers = [...pending.values()].map(item => item.result);
    return new Promise((resolve, reject) => {
      abortWaiters.add(reject);
      Promise.race(racers).then(
        value => { abortWaiters.delete(reject); resolve(value); },
        error => { abortWaiters.delete(reject); reject(error); },
      );
    });
  }

  async function deliverEvents() {
    const batch = events.splice(0);
    const ready = acknowledgements.splice(0);
    try {
      await sendCommand('respond', {events: batch});
    } finally {
      for (const resolve of ready) resolve();
    }
  }

  /**
   * Execute one driver command and flush any resulting network/stream/socket replies.
   * @param {string} name
   * @param {any} [arg]
   */
  async function call(name, arg) {
    rememberFillValue(name, arg);
    if (events.length) await deliverEvents();
    const value = await sendCommand(name, arg);
    let batches = 0;
    while (pending.size || (events.length && batches++ < MAX_RESPOND_BATCHES)) {
      if (!pending.size) {
        await deliverEvents();
        continue;
      }
      const result = await waitNextPending();
      const entry = pending.get(result?.id);
      if (!entry) {
        if (result?.source) void result.source.cancel().catch(() => {});
        continue;
      }
      if (result.error && !diagnostics.controlledError(result.id)) noteFailure(result.error);
      const {source, ...headers} = result;
      if (source) streaming.register(result.id, source, entry.text);
      try {
        await sendCommand('respond', headers);
      } catch (error) {
        streaming.cancel(result.id);
        throw error;
      } finally {
        pending.delete(result.id);
      }
    }
    return value;
  }

  async function close() {
    signal.removeEventListener('abort', onAbort);
    beginShutdown();
    const killTimer = closed
      ? null
      : setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
      }, KILL_GRACE_MS);
    await hostClosed;
    if (killTimer) clearTimeout(killTimer);
  }

  return {
    call,
    close,
    isStopped: hostStopped,
    networkBusy: () => pending.size > 0 || streaming.busy(),
    get virtualMs() { return virtualMs; },
    get unanswered() { return [...unanswered]; },
    get lastFatalError() { return lastFatalError; },
    get hostExit() { return hostExit; },
  };
}
