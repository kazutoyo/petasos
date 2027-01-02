// Drafts mocks from the native source that the app links on each platform. It lists what a module has and where,
// and never makes up an answer: a function left as a comment fails the test and names itself.
// usage: node src/draft.mts <app directory> [module ...]   Without a module it lists every module that it finds.
import {execFile} from 'node:child_process';
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {basename, dirname, extname, join, relative, resolve} from 'node:path';
import {promisify} from 'node:util';
import {findBin} from './host.mts';

const [appArg, ...wanted] = process.argv.slice(2);
if (!appArg || !existsSync(join(appArg, 'package.json'))) { console.error('usage: node src/draft.mts <app directory> [module ...]'); process.exit(2); }
const app = resolve(appArg), label = {ios: 'iOS', android: 'Android'}, kinds = {ios: ['.swift', '.m', '.mm'], android: ['.kt', '.java']};
const json = async (cmd, ...args) => { // some print warnings first
  const local = findBin(cmd, app);
  const {stdout} = local
    ? await promisify(execFile)(local, args, {cwd: app, maxBuffer: 1 << 28})
    : await promisify(execFile)('npx', ['--no-install', cmd, ...args], {cwd: app, maxBuffer: 1 << 28});
  return JSON.parse(stdout.slice(stdout.search(/^\{/m)));
};

// Autolinking knows the platforms of a package and what the app excludes.
async function linked(platform) {
  const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
  const expo = 'expo' in {...pkg.dependencies, ...pkg.devDependencies};
  const [modules, config] = await Promise.all([
    expo ? json('expo-modules-autolinking', 'resolve', '-p', platform, '--json') : {modules: []},
    expo ? json('expo-modules-autolinking', 'react-native-config', '-p', platform, '--json') : json('react-native', 'config'),
  ]);
  const classes = new Set, dirs = new Set([join(app, platform)]);
  for (const m of modules.modules) for (const part of m.pods ?? m.projects ?? []) {
    dirs.add(part.podspecDir ?? part.sourceDir);
    for (const c of part.modules ?? m.modules ?? []) classes.add((c.class ?? c.classifier ?? c).split('.').pop());
    for (const c of m.modules ?? []) classes.add((c.class ?? c).split('.').pop());
  }
  for (const {platforms} of Object.values<{platforms: Record<string, {sourceDir?: string, podspecPath: string}>}>(config.dependencies)) {
    const p = platforms[platform];
    if (p) dirs.add(p.sourceDir ?? dirname(p.podspecPath));
  }
  return {classes, dirs: [...dirs].filter(existsSync)};
}

function* sources(dir, exts) {
  for (const e of readdirSync(dir, {withFileTypes: true})) {
    if (/^(node_modules|Pods|build|\..*|examples?|(android)?Tests?|old_?arch|paper|\w*-stubs|__\w+__)$/i.test(e.name)) continue;
    const path = join(dir, e.name);
    if (e.isDirectory()) yield* sources(path, exts);
    else if (exts.includes(extname(path)) && statSync(path).size < 1e6) yield path;
  }
}

const expoMember = /^(\s*)(?:(Async)?Function|(Constant|Property|Class|View))\w*\s*(?:<[^>]*>)?\s*\(\s*(?:"(\w+)"|(\w+)(?:\.self|::class))/;
// React Native exports a method with a macro on iOS and with an annotation or an override of the generated class on Android.
const exportMacro = /^\s*RCT_(?:EXPORT|EXTERN|REMAP)_\w*METHOD\w*\(\s*(?:[\w\s*<>]+,\s*)?(\w+)/gm;
const plainMethod = /^- ?\([^)]*\)\s*(\w+)/gm;
const javaMethod = /@(?:ReactMethod|Override)\b[^;{}=]*?\b(\w+)\s*\((?!\s*\w+\s*=)|^\s*override fun (\w+)/gm;
const notMethods = /^(getName|getConstants|constantsToExport|getTypedExportedConstants|initialize|invalidate|onCatalystInstanceDestroy|(add|remove)Listeners?|onHost\w+|onActivityResult|onNewIntent|supportedEvents|(start|stop)Observing|methodQueue|getTurboModule|init\w*With\w+|init|dealloc|bridge|hasConstants|canOverrideExistingModule|ReactMethod|isBlockingSynchronousMethod)$/;

function membersOf(text, expo, android) {
  const found: {name: string, line: number, kind: string}[] = [];
  const open: {indent: number, name: string, view: boolean}[] = [];
  if (!expo) {
    const all = pattern => [...text.matchAll(pattern)].map(m => ({name: m[1] ?? m[2], line: text.slice(0, m.index + m[0].length).split('\n').length}));
    const list = android ? all(javaMethod) : all(exportMacro);
    return (list.length || android ? list : all(plainMethod)).filter(x => !notMethods.test(x.name));
  }
  text.split('\n').forEach((line, i) => {
    const m = expoMember.exec(line);
    if (!m) return;
    const [, {length: indent}, , kind, quoted, type] = m, name = quoted ?? type;
    while (open.length && open[open.length - 1].indent >= indent) open.pop();
    const owner = open.at(-1);
    if (kind !== 'View' && !owner?.view) found.push({name: owner ? `${owner.name}#${name}` : name, line: i + 1, kind});
    if (kind === 'Class' || kind === 'View') open.push({indent, name, view: kind === 'View'});
  });
  return found;
}

// The name is in the class, in a constant of another class of the package, or in generated code, where the class tells it.
function javaName(text, siblings) {
  const literal = t => /\b(?:NAME|MODULE_NAME|REACT_CLASS)\b[^=\n;]*=\s*"([^"]+)"/.exec(t)?.[1];
  const [, body = ''] = /(?:String|fun) getName\(\)([\s\S]{0,120})/.exec(text) ?? [], other = /(\w+)\.\w*NAME\b/.exec(body)?.[1];
  const classFile = other && siblings.find(f => basename(f, extname(f)) === other);
  return /"([^"]+)"/.exec(body)?.[1] ?? literal(classFile ? readFileSync(classFile, 'utf8') : text) ?? /\bclass (\w+?)(?:Module)?\b/.exec(text)?.[1];
}

const modules = new Map; // name -> {expo, ios: {files, members}, android: ...}
await Promise.all(Object.keys(label).map(async platform => {
  const {classes, dirs} = await linked(platform);
  const files = [...new Set(dirs.flatMap(d => [...sources(d, kinds[platform])]))];
  for (const file of files) {
    const text = readFileSync(file, 'utf8'), names = new Map;
    for (const [, c] of text.matchAll(/\bclass (\w+)[^{]*\bModule\b/g)) if (classes.has(c)) names.set(/^\s*Name\(\s*"([^"]+)"/m.exec(text)?.[1] ?? c, true);
    if (!names.size) {
      for (const m of text.matchAll(/\bRCT_EXPORT_MODULE(?:_NO_LOAD)?\(\s*(\w*)/g)) {
        const name = m[1] || [...text.slice(0, m.index).matchAll(/@implementation (\w+)/g)].at(-1)?.[1].replace(/^RCT/, '');
        if (name) names.set(name, false);
      }
      for (const [, n] of text.matchAll(/\bmoduleName\s*\{\s*return @"(\w+)"/g)) names.set(n, false);
      for (const [, a] of text.matchAll(/\bRCT_EXTERN_(?:REMAP_)?MODULE\(\s*(\w+)/g)) names.set(a, false);
      if (platform === 'android' && !/\bclass \w*ViewManager/.test(text) && /@ReactMethod|\bclass \w+[^{]*(extends|:)\s*\w+Spec\b/.test(text) && !/\babstract class/.test(text) && /(String|fun) getName\(\)|\bclass \w+Module\b/.test(text)) names.set(javaName(text, files), false);
    }
    for (const [name, expo] of names) {
      const m = modules.get(name) ?? modules.set(name, {expo}).get(name);
      const side = (m[platform] ??= {files: [], members: []});
      side.files.push(file);
      side.members.push(...membersOf(text, expo, platform === 'android').map(x => ({...x, file: basename(file)})));
    }
  }
}));

if (!wanted.length) {
  for (const [name, m] of [...modules].sort(([a], [b]) => a.localeCompare(b))) console.log(`${name}  ${Object.keys(label).filter(p => m[p]).map(p => label[p]).join(', ')}`);
  process.exit();
}
console.log(`(() => {\n  const {absent, expoModule, ignore} = __petasos, ios = __petasosConfig.platform === 'ios';`);
for (const name of wanted) {
  const m = modules.get(name);
  if (!m) { console.log(`\n  // ${name}: no native source among the packages that the app links. It is written in C++, or excluded from autolinking.`); process.exitCode = 1; continue; }
  const on = Object.keys(label).filter(p => m[p]);
  console.log(`\n  // ${name}`);
  for (const p of on) for (const f of m[p].files) console.log(`  // ${label[p]}: ${relative(app, f).startsWith('../..') ? f : relative(app, f)}`);
  const only = on.length === 1 && on[0], pad = only && m.expo ? '    ' : '  ';
  // Autolinking is sure about the modules of Expo. For the others the search may have missed the source.
  if (only && !m.expo) console.log(`  // No source found for ${label[only === 'ios' ? 'android' : 'ios']}. If the package does not have it there, call absent.add('${name}') on that platform instead.`);
  if (only && m.expo) console.log(`  if (${only === 'ios' ? '!ios' : 'ios'}) absent.add('${name}'); // only linked on ${label[only]}\n  else {`);
  console.log(`${pad}${m.expo ? `expoModule('${name}', {` : `ignore('${name}', [], {`}`);
  const members = Map.groupBy(on.flatMap(p => m[p].members.map(x => ({...x, p}))), x => x.name);
  for (const [member, at] of members) {
    const missing = on.length === 2 && on.find(p => !at.some(x => x.p === p));
    console.log(`${pad}  // ${member}: ${at[0].kind ? at[0].kind.toLowerCase() + ', ' : ''}${at.map(x => `${x.file}:${x.line}`).join(', ')}${missing ? ` (not on ${label[missing]})` : ''}`);
  }
  console.log(`${pad}});${only && m.expo ? '\n  }' : ''}`);
}
console.log('})();');
