// Resolves which runtime modules are packed into a bundle, based on app dependencies or an explicit --modules / PETASOS_MODULES spec.
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {BRIDGE_FILES, CORE_FILES, EXPO_PRELUDE_FILE, MODULE_API_VERSION, MODULE_BY_ID, MODULES} from './module-manifest.mjs';

const ALL_IDS = MODULES.map(m => m.id);

/** @param {string} appDir */
function detectAppModules(appDir) {
  const root = resolve(appDir);
  const pkgPath = join(root, 'package.json');
  if (!existsSync(pkgPath)) {
    return {hasPackageJson: false, ids: [...ALL_IDS], reasons: Object.fromEntries(ALL_IDS.map(id => [id, 'no-package-json']))};
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const declared = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
    ...Object.keys(pkg.optionalDependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
  ]);
  const hasLocalNodeModule = name => existsSync(join(root, 'node_modules', name, 'package.json'));
  const localModulesDir = join(root, 'node_modules');
  /** @type {string[] | null} */
  let localEntries = null;
  const getLocalEntries = () => {
    if (localEntries) return localEntries;
    localEntries = existsSync(localModulesDir) ? readdirSync(localModulesDir).sort() : [];
    return localEntries;
  };
  /** @param {string[]} prefixes */
  const findLocalPrefixed = prefixes => {
    for (const prefix of prefixes) {
      if (prefix.startsWith('@') && prefix.includes('/')) {
        const slash = prefix.indexOf('/');
        const scope = prefix.slice(0, slash);
        const rest = prefix.slice(slash + 1);
        const scopeDir = join(localModulesDir, scope);
        if (!existsSync(scopeDir)) continue;
        for (const name of readdirSync(scopeDir).sort()) {
          if (name.startsWith(rest) && existsSync(join(scopeDir, name, 'package.json'))) {
            return `${scope}/${name}`;
          }
        }
      } else {
        for (const name of getLocalEntries()) {
          if (name.startsWith(prefix) && existsSync(join(localModulesDir, name, 'package.json'))) {
            return name;
          }
        }
      }
    }
    return undefined;
  };

  /** @type {string[]} */
  const ids = [];
  /** @type {Record<string, string>} */
  const reasons = {};
  for (const mod of MODULES) {
    let matched = mod.packages.find(p => declared.has(p));
    if (matched) {
      ids.push(mod.id);
      reasons[mod.id] = `declared:${matched}`;
      continue;
    }
    if (mod.packagePrefixes?.length) {
      for (const name of declared) {
        if (mod.packagePrefixes.some(prefix => name.startsWith(prefix))) {
          matched = name;
          break;
        }
      }
      if (matched) {
        ids.push(mod.id);
        reasons[mod.id] = `declared:${matched}`;
        continue;
      }
    }
    matched = mod.packages.find(hasLocalNodeModule);
    if (!matched && mod.packagePrefixes?.length) {
      matched = findLocalPrefixed(mod.packagePrefixes);
    }
    if (matched) {
      ids.push(mod.id);
      reasons[mod.id] = `installed:${matched}`;
    }
  }
  return {hasPackageJson: true, ids, reasons};
}

/** @param {string} id */
function assertKnownModule(id) {
  if (!MODULE_BY_ID.has(id)) {
    throw new Error(`Unknown petasos module "${id}". Available modules: ${ALL_IDS.join(', ')} (or "all", "auto", "core").`);
  }
}

/**
 * Resolves the ordered list of runtime files to pack for a bundle.
 *
 * Precedence:
 * 1. Explicit `modulesSpec` (CLI `--modules=...` or `PETASOS_MODULES` env)
 * 2. Auto-detection from `appDir/package.json` (when `appDir` is provided and has `package.json`)
 * 3. All built-in modules (default when neither `modulesSpec` nor `appDir` is provided)
 *
 * @param {{appDir?: string | null, modulesSpec?: string | null}} [options]
 */
export function resolveModules({appDir = null, modulesSpec} = {}) {
  const rawSpec = modulesSpec !== undefined ? modulesSpec : process.env.PETASOS_MODULES;
  const spec = typeof rawSpec === 'string' ? rawSpec.trim() : '';

  /** @type {'all' | 'auto' | 'core' | 'explicit'} */
  let mode = 'all';
  /** @type {Set<string>} */
  const selected = new Set();
  /** @type {Set<string>} */
  const excluded = new Set();
  /** @type {Record<string, string>} */
  const reasons = {};

  if (!spec) {
    if (appDir) {
      const detected = detectAppModules(appDir);
      mode = detected.hasPackageJson ? 'auto' : 'all';
      for (const id of detected.ids) {
        selected.add(id);
        reasons[id] = detected.reasons[id];
      }
    } else {
      mode = 'all';
      for (const id of ALL_IDS) {
        selected.add(id);
        reasons[id] = 'default:all';
      }
    }
  } else {
    const tokens = spec.split(',').map(t => t.trim());
    if (tokens.some(t => !t)) {
      throw new Error(`Invalid module specification "${spec}": empty entry.`);
    }
    if (tokens.includes('core') || tokens.includes('none')) {
      if (tokens.length > 1) {
        throw new Error(`Invalid module specification "${spec}": "core"/"none" cannot be combined with other module names.`);
      }
      mode = 'core';
    } else {
      const hasPositive = tokens.some(t => !t.startsWith('-'));
      if (!hasPositive) {
        // Exclusions-only spec starts from auto (if appDir) or all.
        if (appDir) {
          const detected = detectAppModules(appDir);
          mode = 'explicit';
          for (const id of detected.ids) {
            selected.add(id);
            reasons[id] = detected.reasons[id];
          }
        } else {
          mode = 'explicit';
          for (const id of ALL_IDS) {
            selected.add(id);
            reasons[id] = 'default:all';
          }
        }
      } else {
        mode = tokens.length === 1 && tokens[0] === 'all' ? 'all'
          : tokens.length === 1 && tokens[0] === 'auto' ? (appDir ? 'auto' : 'all')
            : 'explicit';
      }

      for (const token of tokens) {
        if (token === 'all') {
          for (const id of ALL_IDS) {
            selected.add(id);
            reasons[id] ??= 'explicit:all';
          }
        } else if (token === 'auto') {
          const detected = appDir
            ? detectAppModules(appDir)
            : {hasPackageJson: false, ids: [...ALL_IDS], reasons: Object.fromEntries(ALL_IDS.map(id => [id, 'default:all']))};
          for (const id of detected.ids) {
            selected.add(id);
            reasons[id] ??= detected.reasons[id];
          }
        } else if (token.startsWith('-')) {
          const id = token.slice(1);
          assertKnownModule(id);
          excluded.add(id);
        } else {
          assertKnownModule(token);
          selected.add(token);
          reasons[token] = 'explicit';
        }
      }

      for (const id of excluded) {
        selected.delete(id);
        delete reasons[id];
      }
    }
  }

  // Transitive `requires` closure, rejecting contradictions with explicit exclusions.
  const queue = [...selected];
  while (queue.length) {
    const id = /** @type {string} */ (queue.shift());
    const mod = MODULE_BY_ID.get(id);
    if (!mod) continue;
    for (const dep of mod.requires) {
      if (excluded.has(dep)) {
        throw new Error(`Cannot exclude module "${dep}" because it is required by "${id}". Exclude "${id}" as well if you do not want "${dep}".`);
      }
      if (!selected.has(dep)) {
        selected.add(dep);
        reasons[dep] = `required-by:${id}`;
        queue.push(dep);
      }
    }
  }

  // Preserve deterministic topological order from MODULES.
  const ids = ALL_IDS.filter(id => selected.has(id));
  const expoPrelude = ids.some(id => !!MODULE_BY_ID.get(id)?.needsExpoPrelude);
  const files = [
    ...CORE_FILES,
    ...BRIDGE_FILES,
    ...(expoPrelude ? [EXPO_PRELUDE_FILE] : []),
    ...ids.flatMap(id => MODULE_BY_ID.get(id)?.files ?? []),
  ];
  /** @type {Record<string, Record<string, string[]>>} */
  const tested = {};
  for (const id of ids) {
    const entry = MODULE_BY_ID.get(id);
    if (entry?.tested) tested[id] = entry.tested;
  }

  return {mode, ids, expoPrelude, files, tested, reasons};
}

/**
 * Validates manifest integrity against the `src/` directory on disk.
 * Throws if any file is missing, duplicated, unregistered, or has cyclic/out-of-order dependencies.
 *
 * @param {string} [srcDir]
 */
export function validateManifest(srcDir = import.meta.dirname) {
  const seenIds = new Set();
  const seenFiles = new Set();
  const indexById = new Map();

  for (const file of [...CORE_FILES, ...BRIDGE_FILES, EXPO_PRELUDE_FILE]) {
    const full = join(srcDir, file);
    if (!existsSync(full)) throw new Error(`Manifest file missing: ${file}`);
    if (seenFiles.has(file)) throw new Error(`Duplicate manifest file: ${file}`);
    seenFiles.add(file);
  }

  MODULES.forEach((mod, index) => {
    if (mod.apiVersion !== MODULE_API_VERSION) {
      throw new Error(`Module "${mod.id}" has unexpected apiVersion ${mod.apiVersion}`);
    }
    if (seenIds.has(mod.id)) throw new Error(`Duplicate module id: ${mod.id}`);
    seenIds.add(mod.id);
    indexById.set(mod.id, index);
    for (const file of mod.files) {
      const full = join(srcDir, file);
      if (!existsSync(full)) throw new Error(`Module "${mod.id}" file missing: ${file}`);
      if (seenFiles.has(file)) throw new Error(`Duplicate module file: ${file}`);
      seenFiles.add(file);
    }
  });

  // Check requires exist and are topologically ordered (which also guarantees acyclicity).
  for (const mod of MODULES) {
    const modIndex = indexById.get(mod.id);
    for (const dep of mod.requires) {
      if (!indexById.has(dep)) throw new Error(`Module "${mod.id}" requires unknown module "${dep}"`);
      if (indexById.get(dep) >= modIndex) {
        throw new Error(`Module "${mod.id}" requires "${dep}", which must appear earlier in MODULES`);
      }
    }
  }

  // Ensure every src/modules/*.js file is accounted for in MODULES.
  const modulesDir = join(srcDir, 'modules');
  const onDisk = readdirSync(modulesDir).filter(f => f.endsWith('.js')).sort().map(f => 'modules/' + f);
  for (const file of onDisk) {
    if (!seenFiles.has(file)) {
      throw new Error(`Unregistered module file on disk: ${file}. Add it to src/module-manifest.mjs.`);
    }
  }
  return {core: CORE_FILES.length, bridges: BRIDGE_FILES.length, modules: MODULES.length, moduleFiles: onDisk.length};
}
