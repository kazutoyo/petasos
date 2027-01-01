// Names, endpoints, build slots and restart rules for independent interactive sessions.
import {createHash} from 'node:crypto';
import {lstatSync, mkdirSync, realpathSync} from 'node:fs';
import {join} from 'node:path';

export const DEFAULT_SESSION = 'default';
export const RELOAD_EXIT_CODE = 75;
export const OUTPUT_MODES = ['full', 'diff', 'interactive', 'none'];

const NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,63}$/u;

/**
 * Validate a CLI session name. Undefined selects the backwards-compatible default session.
 * Names are hashed before they are used in paths, but stay conservative so they are safe to print and pass as arguments.
 * @param {string | undefined} [value]
 * @returns {string}
 */
export function sessionName(value) {
  if (value === undefined) return DEFAULT_SESSION;
  if (typeof value !== 'string' || !NAME_PATTERN.test(value)) {
    throw new Error('Expected --session to be 1-64 letters, numbers, dots, underscores or hyphens');
  }
  return value;
}

/**
 * Validate the default output of session action commands.
 * @param {string | undefined} [value]
 * @returns {'full' | 'diff' | 'interactive' | 'none'}
 */
export function outputMode(value) {
  if (value === undefined) return 'full';
  if (OUTPUT_MODES.includes(/** @type {any} */ (value))) return /** @type {'full' | 'diff' | 'interactive' | 'none'} */ (value);
  throw new Error('Expected serve --output full|diff|interactive|none');
}

/**
 * The per-user Unix socket of one session of one project. The hash includes both the canonical project and the
 * validated session name, and stays short enough for the small sun_path of Unix sockets.
 * @param {string} project
 * @param {string | undefined} [name]
 */
export function endpoint(project, name) {
  const session = sessionName(name);
  const canonical = realpathSync(project);
  const hash = createHash('sha256').update(JSON.stringify(['petasos-session', canonical, session])).digest('hex').slice(0, 24);
  const dir = '/tmp/petasos-' + process.getuid?.();
  mkdirSync(dir, {recursive: true, mode: 0o700});
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077) throw new Error('Unsafe session directory: ' + dir);
  const path = join(dir, hash + '.sock');
  if (path.length >= 100) throw new Error('Session socket path is too long: ' + path);
  return path;
}

/**
 * The packed bundle used by a session. The default keeps the historical ios.hbc/android.hbc paths; named sessions
 * receive independent slots so concurrent builds do not overwrite one another.
 * @param {string} project
 * @param {'ios' | 'android' | string} platform
 * @param {string | undefined} [name]
 */
export function sessionBuildPath(project, platform, name) {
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
 * @param {string} project
 * @param {string | undefined} [name]
 */
export function sessionScreenshotPath(project, name) {
  return join(project, 'build', sessionStem(sessionName(name)) + '.png');
}

/**
 * Flags understood by run.mjs for one served session. `--diff` is retained beside `--output=diff` for runners
 * that only understand the original session flag.
 * @param {string | undefined} name
 * @param {string | undefined} mode
 */
export function sessionRunFlags(name, mode) {
  const output = outputMode(mode);
  return [`--session=${sessionName(name)}`, `--output=${output}`, ...(output === 'diff' ? ['--diff'] : [])];
}
