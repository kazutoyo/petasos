// Names, endpoints, build slots, ownership and restart rules for independent interactive sessions.
import {spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createHash, randomBytes} from 'node:crypto';
import {closeSync, futimesSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {createConnection} from 'node:net';
import {join} from 'node:path';

export const DEFAULT_SESSION = 'default';
export const RELOAD_EXIT_CODE = 75;
export const OUTPUT_MODES = ['full', 'diff', 'interactive', 'none'];

const NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,63}$/u;
export const SESSION_ALREADY_RUNNING = 'A session is already running. Use petasos snapshot or petasos close.';
const DEFAULT_HEARTBEAT_MS = 500;
const DEFAULT_STALE_AFTER_MS = 5000;

/**
 * Validate a CLI session name. Undefined selects the backwards-compatible default session.
 * Names are hashed before they are used in paths, but stay conservative so they are safe to print and pass as arguments.
 */
export function sessionName(value?: string | undefined): string {
  if (value === undefined) return DEFAULT_SESSION;
  if (typeof value !== 'string' || !NAME_PATTERN.test(value)) {
    throw new Error('Expected --session to be 1-64 letters, numbers, dots, underscores or hyphens');
  }
  return value;
}

/** Validate the default output of session action commands. */
export function outputMode(value?: string | undefined): 'full' | 'diff' | 'interactive' | 'none' {
  if (value === undefined) return 'full';
  if (OUTPUT_MODES.includes( (value as any))) return (value as 'full' | 'diff' | 'interactive' | 'none');
  throw new Error('Expected serve --output full|diff|interactive|none');
}

function sessionDirectory() {
  const dir = '/tmp/petasos-' + process.getuid?.();
  mkdirSync(dir, {recursive: true, mode: 0o700});
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077) throw new Error('Unsafe session directory: ' + dir);
  return dir;
}

/**
 * The per-user Unix socket of one session of one project. The hash includes both the canonical project and the
 * validated session name, and stays short enough for the small sun_path of Unix sockets.
 */
export function endpoint(project: string, name?: string | undefined) {
  const session = sessionName(name);
  const canonical = realpathSync(project);
  const hash = createHash('sha256').update(JSON.stringify(['petasos-session', canonical, session])).digest('hex').slice(0, 24);
  const path = join(sessionDirectory(), hash + '.sock');
  if (path.length >= 100) throw new Error('Session socket path is too long: ' + path);
  return path;
}

/**
 * The directory containing the ownership generations of one canonical project + session pair. This path is separate
 * from the Unix socket, but follows the same per-user, private-directory rules.
 */
export function sessionOwnershipPath(project: string, name?: string | undefined) {
  const session = sessionName(name);
  const canonical = realpathSync(project);
  const hash = createHash('sha256').update(JSON.stringify(['petasos-session-ownership', canonical, session])).digest('hex').slice(0, 24);
  return join(sessionDirectory(), hash + '.lock');
}

/**
 * Whether a live listener accepts the Unix socket of this session. Stale socket files answer ECONNREFUSED and are not
 * treated as live. Ownership is the primary mutual-exclusion mechanism; this probe is a pre-launch guard against an
 * orphaned runner whose parent ownership has already died but whose server has not finished closing yet.
 */
export async function sessionSocketActive(project: string, name?: string | undefined) {
  const socket = createConnection(endpoint(project, name));
  try {
    await once(socket, 'connect');
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ECONNREFUSED') return false;
    throw error;
  } finally {
    socket.destroy();
  }
}

function processAlive(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const close = stat.lastIndexOf(')');
      if (stat.slice(close + 2).trim().split(/\s+/)[0]?.startsWith('Z')) return false;
    } catch {}
  } else if (process.platform === 'darwin') {
    const state = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], {encoding: 'utf8'});
    if (!state.error && state.status === 0 && state.stdout.trim().startsWith('Z')) return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * A best-effort process-start identity, used to notice PID reuse. Linux exposes a monotonic start tick in procfs;
 * macOS exposes the process start time through ps. When neither is available, heartbeat freshness remains authoritative.
 */
function processStartStamp(pid: number): string | undefined {
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const close = stat.lastIndexOf(')');
      const fields = stat.slice(close + 2).trim().split(/\s+/);
      if (fields[19]) return 'linux:' + fields[19];
    } catch {}
    return undefined;
  }
  if (process.platform === 'darwin') {
    const result = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8', env: {...process.env, LC_ALL: 'C', TZ: 'UTC'},
    });
    const stamp = !result.error && result.status === 0 ? result.stdout.trim() : '';
    if (stamp) return 'darwin:' + stamp;
  }
  return undefined;
}

function generationPath(lockDir: string, generation: number) {
  return join(lockDir, 'owner-' + generation);
}

function inspectGeneration(lockDir: string, generation: number, now: number, staleAfterMs: number): {generation: number, path: string, state: 'active' | 'pending' | 'inactive'} {
  const path = generationPath(lockDir, generation);
  const inactive = {generation, path, state: ('inactive' as 'inactive')};
  const directory = lstatSync(path, {throwIfNoEntry: false});
  if (!directory?.isDirectory()) return inactive;
  const ownerFile = join(path, 'owner');
  const ownerStat = lstatSync(ownerFile, {throwIfNoEntry: false});
  if (!ownerStat?.isFile()) {
    // Creation is synchronous and normally takes microseconds. Treat a young incomplete generation as a contender,
    // but do not let a process killed in that small window block recovery forever.
    return {generation, path, state: now - directory.mtimeMs <= staleAfterMs ? 'pending' : 'inactive'};
  }
  let metadata: any;
  try { metadata = JSON.parse(readFileSync(ownerFile, 'utf8')); }
  catch { return {generation, path, state: now - ownerStat.mtimeMs <= staleAfterMs ? 'pending' : 'inactive'}; }
  if (!metadata || metadata.version !== 1 || typeof metadata.pid !== 'number') return inactive;
  if (metadata.released) return inactive;
  if (!processAlive(metadata.pid)) return inactive;
  const currentStamp = processStartStamp(metadata.pid);
  if (metadata.processStamp && currentStamp && metadata.processStamp !== currentStamp) return inactive;
  if (now - ownerStat.mtimeMs <= staleAfterMs) return {generation, path, state: 'active'};
  // A live, identifiably same owner may merely have a delayed event loop (or be stopped); do not steal its session.
  // If its identity cannot be confirmed, heartbeat expiry is the recovery path for a reused PID.
  if (metadata.processStamp && currentStamp && metadata.processStamp === currentStamp) return {generation, path, state: 'active'};
  return inactive;
}

function scanGenerations(lockDir: string, staleAfterMs: number): {generation: number, path: string, state: 'active' | 'pending' | 'inactive'}[] {
  mkdirSync(lockDir, {recursive: true, mode: 0o700});
  const stat = lstatSync(lockDir);
  if (!stat.isDirectory()) throw new Error('Unsafe session ownership path: ' + lockDir);
  const now = Date.now();
  return readdirSync(lockDir, {withFileTypes: true})
    .map(entry => /^owner-(\d+)$/.exec(entry.name))
    .filter(match => match !== null)
    .map(match => inspectGeneration(lockDir, Number(match[1]), now, staleAfterMs))
    .sort((a, b) => a.generation - b.generation);
}

function duplicateSession() {
  return new Error(SESSION_ALREADY_RUNNING);
}

function positiveMilliseconds(value: number | undefined, fallback: number, name: string) {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(name + ' must be a positive number of milliseconds');
  return value;
}

type SessionOwnership = {
  path: string;
  generation: number;
  release(): void;
};

/**
 * Acquire exclusive ownership of one canonical project + session pair.
 *
 * Generations are the race-safe part of the protocol: contenders atomically mkdir the same next generation, and only
 * the creator can continue. Released or dead generations are never reused, so no contender ever has to unlink or rename
 * a fixed lock path that a newer owner may have created. Owners keep their metadata file descriptor open and heartbeat
 * it with futimes, which cannot accidentally update a newer lock after the owner's path has become inactive.
 */
export function acquireSessionOwnership(project: string, name?: string | undefined, options: {heartbeatMs?: number, staleAfterMs?: number} = {}): SessionOwnership {
  const heartbeatMs = positiveMilliseconds(options.heartbeatMs, DEFAULT_HEARTBEAT_MS, 'heartbeatMs');
  const staleAfterMs = positiveMilliseconds(options.staleAfterMs, DEFAULT_STALE_AFTER_MS, 'staleAfterMs');
  const lockDir = sessionOwnershipPath(project, name);
  for (;;) {
    const states = scanGenerations(lockDir, staleAfterMs);
    if (states.some(state => state.state !== 'inactive')) throw duplicateSession();
    const generation = Math.max(0, ...states.map(state => state.generation)) + 1;
    const path = generationPath(lockDir, generation);
    try { mkdirSync(path, {mode: 0o700}); }
    catch (error) {
      if ( (error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }

    const ownerFile = join(path, 'owner');
    const metadata = {
      version: 1,
      token: randomBytes(16).toString('hex'),
      pid: process.pid,
      processStamp: processStartStamp(process.pid),
      project: realpathSync(project),
      session: sessionName(name),
      createdAt: new Date().toISOString(),
    };
    let fd: number | undefined;
    try {
      fd = openSync(ownerFile, 'wx', 0o600);
      writeFileSync(fd, JSON.stringify(metadata));
      futimesSync(fd, new Date(), new Date());
    } catch (error) {
      if (fd !== undefined) try { closeSync(fd); } catch {}
      rmSync(path, {recursive: true, force: true});
      throw error;
    }

    // Creation and scanning cannot be one filesystem transaction. Re-scan after publishing metadata; if an incompatible
    // or unexpected concurrent generation is visible, withdraw this uniquely owned generation rather than touching it.
    const competitors = scanGenerations(lockDir, staleAfterMs).filter(state => state.generation !== generation && state.state !== 'inactive');
    if (competitors.length) {
      try { closeSync(fd); } catch {}
      rmSync(path, {recursive: true, force: true});
      throw duplicateSession();
    }

    const heartbeat = setInterval(() => {
      try { futimesSync( (fd as number), new Date(), new Date()); } catch {}
    }, heartbeatMs);
    heartbeat.unref();
    for (const old of scanGenerations(lockDir, staleAfterMs)) {
      if (old.generation < generation && old.state === 'inactive') rmSync(old.path, {recursive: true, force: true});
    }

    let released = false;
    return {
      path,
      generation,
      release() {
        if (released) return;
        released = true;
        clearInterval(heartbeat);
        try {
          writeFileSync(ownerFile, JSON.stringify({...metadata, released: true, releasedAt: new Date().toISOString()}));
        } catch {}
        try { closeSync( (fd as number)); } catch {}
      },
    };
  }
}

/**
 * The packed bundle used by a session. The default keeps the historical ios.hbc/android.hbc paths; named sessions
 * receive independent slots so concurrent builds do not overwrite one another.
 */
export function sessionBuildPath(project: string, platform: 'ios' | 'android' | string, name?: string | undefined) {
  const session = sessionName(name);
  if (session === DEFAULT_SESSION) return join(project, 'build', platform + '.hbc');
  return join(project, 'build', platform + '-' + sessionStem(session) + '.hbc');
}

function sessionStem(name) {
  if (name === DEFAULT_SESSION) return 'session';
  return 'session-' + createHash('sha256').update('petasos-session-build:' + name).digest('hex').slice(0, 12);
}

/**
 * The default screenshot artifact of a session. It shares the build-slot stem, so concurrent named sessions do not
 * overwrite one another while the default remains petasos/build/session.png.
 */
export function sessionScreenshotPath(project: string, name?: string | undefined) {
  return join(project, 'build', sessionStem(sessionName(name)) + '.png');
}

/**
 * Flags understood by run.mts for one served session. `--diff` is retained beside `--output=diff` for runners
 * that only understand the original session flag.
 */
export function sessionRunFlags(name: string | undefined, mode: string | undefined) {
  const output = outputMode(mode);
  return [`--session=${sessionName(name)}`, `--output=${output}`, ...(output === 'diff' ? ['--diff'] : [])];
}
