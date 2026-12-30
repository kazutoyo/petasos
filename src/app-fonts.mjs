// Discovers app-bundled custom fonts (expo-font in app.json, react-native-nano-icons glyphmaps, petasos/fonts/)
// without executing arbitrary user config JS.
import {existsSync, readdirSync, readFileSync, realpathSync, statSync} from 'node:fs';
import {createRequire} from 'node:module';
import {basename, extname, join, resolve} from 'node:path';

const FONT_EXTS = new Set(['.ttf', '.otf', '.ttc']);
const MAX_SCAN_DIRS = 500;

/** @param {string} filePath */
function isSupportedFontFile(filePath) {
  if (/[\r\n]/.test(filePath) || !FONT_EXTS.has(extname(filePath).toLowerCase())) return false;
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** @param {string} dir */
function canonicalDir(dir) {
  try {
    return realpathSync(dir);
  } catch {
    return resolve(dir);
  }
}

/**
 * Walks `dir` up to `maxDepth` levels, following symlinks safely via `visited` (tracking max remaining depth)
 * and capping directory visits.
 * @param {string} dir
 * @param {number} maxDepth
 * @param {Map<string, number>} visited
 * @param {{count: number}} budget
 * @param {(filePath: string) => void} onFile
 */
function walkFiles(dir, maxDepth, visited, budget, onFile) {
  if (maxDepth < 0 || budget.count >= MAX_SCAN_DIRS || !existsSync(dir)) return;
  const real = canonicalDir(dir);
  const prevDepth = visited.get(real);
  if (prevDepth !== undefined && prevDepth >= maxDepth) return;
  visited.set(real, maxDepth);
  budget.count++;

  let names;
  try {
    names = readdirSync(dir).sort();
  } catch {
    return;
  }
  for (const name of names) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      walkFiles(full, maxDepth - 1, visited, budget, onFile);
    } else if (st.isFile()) {
      onFile(full);
    }
  }
}

/**
 * Discovers custom fonts bundled by an app so Fantom/Skia can render them without manual mocks.
 *
 * Returns:
 * - `entries`: font registration strings (`<absPath>` or `<family>\n<absPath>`) for `__petasosConfig.appFonts`
 *
 * @param {string | null | undefined} appDir
 * @param {'ios' | 'android'} platform
 */
export function discoverAppFonts(appDir, platform) {
  if (!appDir) return {entries: []};
  const root = resolve(appDir);
  /** @type {Set<string>} */
  const entrySet = new Set();
  /** @type {NodeRequire | null} */
  let appRequire = null;
  const getRequire = () => {
    if (!appRequire) appRequire = createRequire(join(root, 'package.json'));
    return appRequire;
  };

  /** @param {string} rawPath */
  const resolveFontInput = rawPath => {
    const trimmed = typeof rawPath === 'string' ? rawPath.trim() : '';
    if (!trimmed) return null;
    const direct = resolve(root, trimmed);
    if (existsSync(direct)) return direct;
    if (!trimmed.startsWith('.') && !trimmed.startsWith('/')) {
      try {
        return getRequire().resolve(trimmed);
      } catch {
        return null;
      }
    }
    return null;
  };

  /** @param {string} filePath @param {string | null} [family] */
  const registerFontFile = (filePath, family = null) => {
    if (!isSupportedFontFile(filePath)) return;
    const cleanFamily = typeof family === 'string' ? family.trim() : '';
    if (cleanFamily && !/[\r\n]/.test(cleanFamily)) {
      entrySet.add(`${cleanFamily}\n${filePath}`);
    } else {
      entrySet.add(filePath);
      const stem = basename(filePath, extname(filePath));
      if (stem && !/[\r\n]/.test(stem)) entrySet.add(`${stem}\n${filePath}`);
    }
  };

  /** @param {string} rawPath @param {string | null} [family] */
  const addFontPath = (rawPath, family = null) => {
    const resolved = resolveFontInput(rawPath);
    if (!resolved) return;
    let st;
    try {
      st = statSync(resolved);
    } catch {
      return;
    }
    if (st.isDirectory()) {
      walkFiles(resolved, 6, new Map(), {count: 0}, filePath => registerFontFile(filePath, family));
    } else if (st.isFile()) {
      registerFontFile(resolved, family);
    }
  };

  /** @param {string} glyphmapPath */
  const addGlyphmap = glyphmapPath => {
    if (!glyphmapPath.endsWith('.glyphmap.json')) return;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(glyphmapPath, 'utf8'));
    } catch {
      return;
    }
    const family = typeof parsed?.m?.f === 'string' ? parsed.m.f.trim() : '';
    if (!family || /[\r\n]/.test(family)) return;
    const stem = glyphmapPath.slice(0, -'.glyphmap.json'.length);
    for (const ext of ['.ttf', '.otf', '.ttc']) {
      const fontPath = stem + ext;
      if (isSupportedFontFile(fontPath)) {
        registerFontFile(fontPath, family);
        break;
      }
    }
  };

  const glyphmapVisited = new Map();
  const glyphmapBudget = {count: 0};

  // 1. app.json: expo-font & react-native-nano-icons plugins (supports both expo.plugins and root-level plugins)
  const appJsonPath = join(root, 'app.json');
  if (existsSync(appJsonPath)) {
    try {
      const parsed = JSON.parse(readFileSync(appJsonPath, 'utf8'));
      const plugins = Array.isArray(parsed?.expo?.plugins)
        ? parsed.expo.plugins
        : Array.isArray(parsed?.plugins)
          ? parsed.plugins
          : [];
      for (const plugin of plugins) {
        if (!Array.isArray(plugin) || plugin.length < 2 || !plugin[1] || typeof plugin[1] !== 'object') continue;
        const [name, opts] = plugin;
        if (name === 'expo-font') {
          const collectList = list => {
            if (!Array.isArray(list)) return;
            for (const item of list) {
              if (typeof item === 'string') {
                addFontPath(item);
              } else if (item && typeof item === 'object') {
                const fam = typeof item.fontFamily === 'string' ? item.fontFamily.trim() : null;
                if (typeof item.path === 'string') addFontPath(item.path, fam);
                if (Array.isArray(item.fontDefinitions)) {
                  for (const def of item.fontDefinitions) {
                    if (typeof def?.path === 'string') addFontPath(def.path, fam);
                  }
                }
              }
            }
          };
          collectList(opts.fonts);
          collectList(opts[platform]?.fonts);
        } else if (name === 'react-native-nano-icons') {
          const sets = Array.isArray(opts.iconSets) ? opts.iconSets : [];
          for (const set of sets) {
            if (typeof set?.outputDir === 'string' && set.outputDir.trim()) {
              walkFiles(resolve(root, set.outputDir.trim()), 4, glyphmapVisited, glyphmapBudget, addGlyphmap);
            }
          }
        }
      }
    } catch {
      // Malformed app.json: skip font discovery rather than failing pack.
    }
  }

  // 2. petasos/fonts and .petasos/fonts drop-in directories (follows symlinked font files & subdirs safely)
  const dropinVisited = new Map();
  const dropinBudget = {count: 0};
  for (const rel of ['petasos/fonts', '.petasos/fonts']) {
    walkFiles(join(root, rel), 4, dropinVisited, dropinBudget, filePath => registerFontFile(filePath));
  }

  // 3. assets/**/*.glyphmap.json (react-native-nano-icons when configured in app.config.js)
  walkFiles(join(root, 'assets'), 6, glyphmapVisited, glyphmapBudget, addGlyphmap);

  return {
    entries: [...entrySet].sort(),
  };
}
