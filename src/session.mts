import {mkdirSync, lstatSync, mkdtempSync, renameSync, rmSync, unlinkSync} from 'node:fs';
import {createServer, createConnection} from 'node:net';
import {once} from 'node:events';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {act, parseSession, required} from './session-actions.mts';
import {diffSnapshot, formatSnapshot, semanticTree, sessionView} from './semantic.mts';
import {endpoint, outputMode, RELOAD_EXIT_CODE, sessionName, sessionScreenshotPath} from './session-lifecycle.mts';

const DIAGNOSTIC_COMMANDS = new Set(['logs', 'network', 'native']);
const INSPECT_COMMANDS = new Set(['inspect', 'explain', 'profile']);
const FLOW_COMMANDS = new Set(['record', 'replay', 'export', 'forms', 'fill-form', 'batch']);
const RECORDED_COMMANDS = new Set(['press', 'tap', 'fill', 'wait', 'scroll', 'swipe', 'back', 'keyboard', 'key', 'advance']);
const SHUTDOWN_GRACE_MS = 100;

// A killed runner can leave its Unix socket behind. Never unlink a listening session.
async function listen(server, path) {
  const existing = lstatSync(path, {throwIfNoEntry: false});
  if (existing?.isSocket()) {
    const probe = createConnection(path);
    try {
      await once(probe, 'connect');
      throw new Error('A session is already running. Use petasos snapshot or petasos close.');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ECONNREFUSED') {
        if (lstatSync(path, {throwIfNoEntry: false})?.ino === existing.ino) unlinkSync(path);
      } else if (code !== 'ENOENT') throw error;
    } finally { probe.destroy(); }
  }
  server.listen(path);
  await once(server, 'listening');
}

function pretty(value) {
  return JSON.stringify(value, null, 2);
}

function display(result, json) {
  if (json) {
    console.log(JSON.stringify(result));
    return;
  }
  if (result.path && Object.keys(result).length === 1) {
    console.log(result.path);
    return;
  }
  if (result.format === 'e2e' && typeof result.source === 'string') {
    console.log(result.source);
    return;
  }
  if (typeof result.recording === 'boolean') {
    console.log(result.recording ? `recording started: ${result.path}` : `recording stopped: ${result.steps} step(s) in ${result.path}`);
    return;
  }
  if (typeof result.replayed === 'number') {
    console.log(`replayed ${result.replayed} step(s) from ${result.path}`);
    return;
  }
  if (typeof result.filled === 'number') {
    console.log(`filled ${result.filled} field(s)${result.submitted ? ' and submitted' : ''} from ${result.path}`);
    return;
  }
  if (typeof result.steps === 'number' && Array.isArray(result.results) && result.path) {
    console.log(`ran ${result.steps} step(s) from ${result.path}`);
    return;
  }
  if (result.nodes || result.changes) {
    if (result.changes) {
      console.log(result.changes.map(({type, line}) => (type === 'added' ? '+ ' : '- ') + line).join('\n') || '(no changes)');
    } else console.log(formatSnapshot(result));
    for (const item of result.unsupported ?? []) console.error('Missing native support: ' + item);
    for (const item of result.omissions ?? []) console.error('Omitted: ' + item);
    for (const item of result.unanswered ?? []) console.error(item);
    return;
  }
  if (result.closed) {
    console.log(result.reloading ? 'reloading' : 'closed');
    return;
  }
  if (Array.isArray(result.logs)) {
    if (!result.logs.length) console.log('(no warnings or errors)');
    else console.log(result.logs.map(({level, message}) => `[${level}] ${message}`).join('\n'));
    if (result.dropped) console.error(`Dropped ${result.dropped} log entr${result.dropped === 1 ? 'y' : 'ies'} over the limit of ${result.limit}`);
    return;
  }
  if (Array.isArray(result.entries) && result.overrides) {
    const lines = result.entries.map(entry => {
      const outcome = entry.error ? 'error: ' + entry.error : entry.status !== undefined ? String(entry.status) : 'pending';
      return `${entry.method} ${entry.url} -> ${outcome}`;
    });
    console.log(lines.join('\n') || '(no network requests)');
    const {offline, delayMs, failStatus} = result.overrides;
    console.log(`overrides: offline=${offline} delayMs=${delayMs} failStatus=${failStatus ?? 'none'}${result.dropped ? `, dropped=${result.dropped}` : ''}`);
    return;
  }
  if (result.overrides) {
    const {offline, delayMs, failStatus} = result.overrides;
    console.log(`offline=${offline} delayMs=${delayMs} failStatus=${failStatus ?? 'none'}`);
    return;
  }
  if (Array.isArray(result.calls)) {
    if (!result.calls.length) console.log('(no native calls)');
    else console.log(result.calls.map(({name, count}) => `${count}\t${name}`).join('\n'));
    if (result.dropped) console.error(`Dropped ${result.dropped} native call${result.dropped === 1 ? '' : 's'} over the limit of ${result.limit}`);
    return;
  }
  if (typeof result.wallMs === 'number') {
    console.log(`${result.iso ?? new Date(result.wallMs).toISOString()}  wallMs=${result.wallMs}  monotonicMs=${result.monotonicMs}  frozen=${result.frozen}`);
    return;
  }
  const contentKeys = Object.keys(result).filter(key => !['unsupported', 'omissions', 'unanswered'].includes(key));
  if (!contentKeys.length) {
    // --output=none suppresses the screen, not fail-significant session diagnostics.
    for (const item of result.unsupported ?? []) console.error('Missing native support: ' + item);
    for (const item of result.omissions ?? []) console.error('Omitted: ' + item);
    for (const item of result.unanswered ?? []) console.error(item);
    return;
  }
  console.log(pretty(result));
}

async function requestSession(project, request) {
  const socket = createConnection(endpoint(project, request.session));
  try {
    await once(socket, 'connect');
    socket.end(JSON.stringify(request));
    let data = '';
    for await (const chunk of socket.setEncoding('utf8')) data += chunk;
    if (!data) throw new Error('The session closed without a response');
    const result = JSON.parse(data);
    if (result.error) throw new Error(result.error);
    return result;
  } catch (error) {
    if (['ENOENT', 'ECONNREFUSED'].includes( (error as NodeJS.ErrnoException).code ?? '')) throw new Error('No session. Run petasos serve in the app directory first.');
    throw error;
  } finally { socket.destroy(); }
}

/** Send one typed session command without printing. This is the transport used by the MCP bridge. */
export async function send(project: string, name: string, args: string[], session?: string | undefined) {
  const request = parseSession(name, args);
  if (session !== undefined) request.session = sessionName(session);
  return requestSession(project, request);
}

export async function client(project, name, args) {
  const request = parseSession(name, args);
  if (name === 'screenshot' && request.value) request.value = resolve(process.cwd(), request.value);
  if (request.args && FLOW_COMMANDS.has(name)) {
    const index = name === 'record' && request.args[0] === 'start' ? 1
      : ['replay', 'export', 'batch', 'fill-form'].includes(name) ? 0 : -1;
    if (index >= 0 && request.args[index]) request.args[index] = resolve(request.args[index]);
  }
  if (name === 'batch' || name === 'replay') {
    request.cwd = process.cwd();
    if (name === 'replay') {
      const flowPath = (request.args?.[0] as string);
      request.secrets = await (await import('./session-flows.mts')).replaySecrets(flowPath);
    }
  }
  display(await requestSession(project, request), request.json);
}

async function captureScreenshot(call, target) {
  if (!isAbsolute(target)) throw new Error('Expected an absolute screenshot path');
  mkdirSync(dirname(target), {recursive: true});
  const temporary = mkdtempSync(join(dirname(target), '.petasos-screenshot-'));
  const file = join(temporary, 'screenshot.png');
  try {
    await call('screenshot', file);
    renameSync(file, target);
    return {path: target};
  } finally {
    rmSync(temporary, {recursive: true, force: true});
  }
}

function runnerOption(flags, name) {
  for (let i = 0; i < flags.length; i++) {
    if (flags[i] === name) {
      if (i + 1 >= flags.length) throw new Error(name + ' needs a value');
      return flags[i + 1];
    }
    if (flags[i].startsWith(name + '=')) return flags[i].slice(name.length + 1);
  }
  return undefined;
}

async function optionalModule<T>(name: string, load: () => Promise<T>) {
  try { return await load(); }
  catch (error) {
    if ( (error as NodeJS.ErrnoException).code === 'ERR_MODULE_NOT_FOUND' && String( (error as Error).message).includes('/' + name + '.')) return null;
    throw error;
  }
}

export async function serve(project, call, child, flags, unanswered, diagnostics, networkBusy = () => false, shutdown = () => {}, options: {bundlePath?: string} = {}) {
  const tree = semanticTree();
  let baseline;
  const read = async (advance = 0) => tree.snapshot(await call('observe', {advance, semantic: true}));
  const session = sessionName(runnerOption(flags, '--session'));
  const mode = outputMode(runnerOption(flags, '--output') ?? (flags.includes('--diff') ? 'diff' : undefined));
  const defaultInteractive = mode === 'interactive' || flags.includes('--interactive');
  let flowDepth = 0;
  let sourceMapLoaded = false;
  let loadedSourceMap: import('./source-map.mts').LoadedSourceMap | null = null;
  async function getSourceMap() {
    if (sourceMapLoaded) return loadedSourceMap;
    sourceMapLoaded = true;
    const bundlePath = typeof options?.bundlePath === 'string' ? options.bundlePath : undefined;
    if (!bundlePath) return null;
    const module = await optionalModule('source-map', () => import('./source-map.mts'));
    loadedSourceMap = module?.loadSourceMapForBundle?.(bundlePath) ?? null;
    return loadedSourceMap;
  }

  async function execute(request) {
    const {name} = request;
    if (name === 'screenshot') return captureScreenshot(call, request.value ?? sessionScreenshotPath(project, session));

    if (DIAGNOSTIC_COMMANDS.has(name)) {
      if (typeof diagnostics !== 'function') throw new Error('Session diagnostics are not available in this runner');
      return diagnostics({...request, args: request.args ?? []}, call);
    }
    if (name === 'clock') {
      const module = await optionalModule('session-clock', () => import('./session-clock.mts'));
      if (!module?.clockSession) throw new Error('Session clock support is not available in this checkout');
      return module.clockSession({...request, args: request.args ?? []}, call);
    }
    if (FLOW_COMMANDS.has(name)) {
      if (!flows?.handle) throw new Error('Session flows are not available in this checkout');
      if (flowDepth) throw new Error('Nested flow commands are not supported');
      flowDepth++;
      try { return await flows.handle({...request, args: request.args ?? []}); }
      finally { flowDepth--; }
    }

    const before = await read();
    if (INSPECT_COMMANDS.has(name)) {
      const module = await optionalModule('session-inspect', () => import('./session-inspect.mts'));
      if (!module?.inspectSession) throw new Error('Session inspection support is not available in this checkout');
      const sm = name === 'inspect' ? await getSourceMap() : null;
      return module.inspectSession(request, {
        call, tree, screen: before, required,
        ...(sm && {sourceMap: sm.map, getBundleSource: sm.getBundleSource}),
      });
    }

    const interactive = request.interactive || defaultInteractive;
    const explicit = name === 'snapshot' || name === 'diff';
    const screen = explicit ? before : await act(request, before, tree, read, call, networkBusy);
    if (!flowDepth && !explicit && flows?.record && RECORDED_COMMANDS.has(name)) await flows.record(request, before, screen);
    const {unsupported, omissions} = await call('report');
    const view = sessionView(screen, interactive);
    const diff = name === 'diff' || request.diff || (!explicit && name !== 'find' && mode === 'diff');
    const silent = !explicit && name !== 'find' && !request.diff && mode === 'none';
    const comparison = sessionView((explicit ? baseline : before) ?? before, interactive);
    const output = diff ? {changes: diffSnapshot(comparison, view)} : silent ? {} : view;
    if (explicit) baseline = screen;
    return {...output, unsupported, omissions, unanswered: [...unanswered]};
  }

  const flowsModule = await optionalModule('session-flows', () => import('./session-flows.mts'));
  const flows = flowsModule?.createFlows?.({project, tree, read, execute, parseSession, required});

  // The native REPL has a single response stream. Serialize entire actions, including observation.
  let queue = Promise.resolve();
  let closing = false;
  let unexpectedExit;
  let closeGuard;
  const sockets = new Set<import("node:net").Socket>();
  const server = createServer({allowHalfOpen: true}, socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setTimeout(30000, () => socket.destroy());
    let body = '';
    socket.setEncoding('utf8').on('data', chunk => {
      body += chunk;
      if (body.length > 1048576) socket.destroy();
    });
    socket.on('end', () => {
      socket.setTimeout(0);
      if (!body) { socket.end(); return; }
      let request;
      try { request = JSON.parse(body); }
      catch (error) {
        writeResult(socket, {error: error instanceof Error ? error.message : String(error)});
        return;
      }
      if (typeof request?.name !== 'string') {
        writeResult(socket, {error: 'Expected a session command name'});
        return;
      }
      if (request.name === 'close' || request.name === 'reload') {
        if (request.name === 'reload') process.exitCode = RELOAD_EXIT_CODE;
        writeResult(socket, {closed: true, ...(request.name === 'reload' && {reloading: true})}, true);
        closeServer(socket);
        return;
      }
      if (closing) {
        writeResult(socket, {error: 'The session is closing'}, true);
        return;
      }
      queue = queue.then(async () => {
        if (closing) { socket.destroy(); return; }
        try { writeResult(socket, await execute(request)); }
        catch (error) { writeResult(socket, {error: error instanceof Error ? error.message : String(error)}); }
      });
    });
  });

  function writeResult(socket, result, destroyAfterWrite = false) {
    if (socket.destroyed) return;
    const body = JSON.stringify(result);
    if (destroyAfterWrite) socket.end(body, () => socket.destroy());
    else socket.end(body);
  }

  function closeServer(except?: import("node:net").Socket) {
    if (!closing) {
      closing = true;
      server.close();
      closeGuard = setTimeout(() => {
        for (const socket of sockets) socket.destroy();
      }, SHUTDOWN_GRACE_MS);
      try { shutdown(); } catch {}
    }
    for (const socket of sockets) if (socket !== except) socket.destroy();
  }

  const first = await execute({name: 'snapshot', interactive: defaultInteractive});
  await listen(server, endpoint(project, session));
  const closed = once(server, 'close');
  const stop = () => closeServer();
  const hostExit = (code, signal) => {
    if (!closing) unexpectedExit = {code, signal};
    closeServer();
  };
  if (process.send) process.once('disconnect', stop);
  child.once('exit', hostExit);
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  if (child.exitCode != null || child.signalCode) {
    unexpectedExit ??= {code: child.exitCode, signal: child.signalCode};
    stop();
  } else if (process.send && !process.connected) stop();
  else display(first, flags.includes('--json'));
  await closed;
  if (closeGuard) clearTimeout(closeGuard);
  process.removeListener('disconnect', stop);
  child.removeListener('exit', hostExit);
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
  let queueTimer;
  await Promise.race([
    queue,
    new Promise(resolve => { queueTimer = setTimeout(resolve, SHUTDOWN_GRACE_MS); }),
  ]);
  if (queueTimer) clearTimeout(queueTimer);
  if (unexpectedExit) {
    const termination = unexpectedExit.signal ? 'signal ' + unexpectedExit.signal : 'exit code ' + unexpectedExit.code;
    throw new Error('Petasos host exited unexpectedly with ' + termination);
  }
}
