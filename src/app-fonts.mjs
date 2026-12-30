// Discovers app-bundled custom fonts (expo-font in app.json, react-native-nano-icons glyphmaps, petasos/fonts/)
// without executing arbitrary user config JS.
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {basename, extname, join, resolve} from 'node:path';

const FONT_EXTS = new Set(['.ttf', '.otf', '.ttc']);

/** @param {string} filePath */
function isSupportedFontFile(filePath) {
  if (!FONT_EXTS.has(extname(filePath).toLowerCase())) return false;
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Walks `dir` up to `maxDepth` levels looking for `*.glyphmap.json` files (used by react-native-nano-icons).
 * @param {string} dir
 * @param {number} maxDepth
 * @param {(filePath: string) => void} onGlyphmap
 */
function walkGlyphmaps(dir, maxDepth, onGlyphmap) {
  if (maxDepth < 0 || !existsSync(dir)) return;
  let entries;
  try {
    entries = readdirSync(dir, {withFileTypes: true});
  } catch {
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkGlyphmaps(full, maxDepth - 1, onGlyphmap);
    } else if (entry.isFile() && entry.name.endsWith('.glyphmap.json')) {
      onGlyphmap(full);
    }
  }
}

/**
 * Discovers custom fonts bundled by an app so Fantom/Skia can render them without manual mocks.
 *
 * Returns:
 * - `entries`: font registration strings (`<absPath>` or `<family>\n<absPath>`) for `__petasosConfig.fonts`
 * - `files`: unique absolute font/metadata file paths to include in build cache hashing
 *
 * @param {string | null | undefined} appDir
 * @param {'ios' | 'android'} platform
 */
export function discoverAppFonts(appDir, platform) {
  if (!appDir) return {entries: [], files: []};
  const root = resolve(appDir);
  /** @type {Set<string>} */
  const entrySet = new Set();
  /** @type {Set<string>} */
  const fileSet = new Set();

  /** @param {string} rawPath @param {string | null} [family] */
  const addFont = (rawPath, family = null) => {
    const abs = resolve(root, rawPath);
    if (/[\r\n]/.test(abs) || !isSupportedFontFile(abs)) return;
    fileSet.add(abs);
    const cleanFamily = typeof family === 'string' ? family.trim() : '';
    if (cleanFamily && !/[\r\n]/.test(cleanFamily)) {
      entrySet.add(`${cleanFamily}\n${abs}`);
    } else {
      entrySet.add(abs);
      const stem = basename(abs, extname(abs));
      if (stem && !/[\r\n]/.test(stem)) entrySet.add(`${stem}\n${abs}`);
    }
  };

  /** @param {string} glyphmapPath */
  const addGlyphmap = glyphmapPath => {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(glyphmapPath, 'utf8'));
    } catch {
      return;
    }
    const family = typeof parsed?.m?.f === 'string' ? parsed.m.f.trim() : '';
    if (!family) return;
    const stem = glyphmapPath.slice(0, -'.glyphmap.json'.length);
    for (const ext of ['.ttf', '.otf']) {
      const fontPath = stem + ext;
      if (isSupportedFontFile(fontPath)) {
        fileSet.add(glyphmapPath);
        addFont(fontPath, family);
        break;
      }
    }
  };

  // 1. app.json: expo-font & react-native-nano-icons plugins
  const appJsonPath = join(root, 'app.json');
  if (existsSync(appJsonPath)) {
    try {
      const parsed = JSON.parse(readFileSync(appJsonPath, 'utf8'));
      const plugins = Array.isArray(parsed?.expo?.plugins) ? parsed.expo.plugins : [];
      let touchedAppJson = false;
      for (const plugin of plugins) {
        if (!Array.isArray(plugin) || plugin.length < 2 || !plugin[1] || typeof plugin[1] !== 'object') continue;
        const [name, opts] = plugin;
        if (name === 'expo-font') {
          touchedAppJson = true;
          const collectList = list => {
            if (!Array.isArray(list)) return;
            for (const item of list) {
              if (typeof item === 'string') {
                addFont(item);
              } else if (item && typeof item === 'object') {
                const fam = typeof item.fontFamily === 'string' ? item.fontFamily.trim() : null;
                if (Array.isArray(item.fontDefinitions)) {
                  for (const def of item.fontDefinitions) {
                    if (typeof def?.path === 'string') addFont(def.path, fam);
                  }
                }
              }
            }
          };
          collectList(opts.fonts);
          collectList(opts[platform]?.fonts);
        } else if (name === 'react-native-nano-icons') {
          touchedAppJson = true;
          const sets = Array.isArray(opts.iconSets) ? opts.iconSets : [];
          for (const set of sets) {
            if (typeof set?.outputDir === 'string') {
              walkGlyphmaps(resolve(root, set.outputDir), 2, addGlyphmap);
            }
          }
        }
      }
      if (touchedAppJson) fileSet.add(appJsonPath);
    } catch {
      // Malformed app.json: skip font discovery rather than failing pack.
    }
  }

  // 2. petasos/fonts and .petasos/fonts drop-in directories
  for (const rel of ['petasos/fonts', '.petasos/fonts']) {
    const dir = join(root, rel);
    if (!existsSync(dir)) continue;
    try {
      const entries = readdirSync(dir, {recursive: true, withFileTypes: true})
        .filter(e => e.isFile() && !e.name.startsWith('.'))
        .map(e => join(e.parentPath, e.name))
        .sort();
      for (const filePath of entries) addFont(filePath);
    } catch {}
  }

  // 3. assets/**/*.glyphmap.json (react-native-nano-icons when configured in app.config.js)
  walkGlyphmaps(join(root, 'assets'), 4, addGlyphmap);

  return {
    entries: [...entrySet].sort(),
    files: [...fileSet].sort(),
  };
}
