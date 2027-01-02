import {spawn} from 'node:child_process';
const [tester, bundle] = process.argv.slice(2);
type ProbeReply = {type: string, n?: number, keys?: string[], examples?: number, ok?: number, load?: string, errors?: string[]};

const run = (src: string) => new Promise<{
  code: number | null, sig: NodeJS.Signals | null, r?: ProbeReply, logs: string[], errs: string[], stderr: string
}>(res => { const p = spawn(tester, ['--bundlePath', bundle, '--interactive', '--minLogLevel', 'warning']); let o = '', e = ''; p.stdout.on('data', d => o += d); p.stderr.on('data', d => e += d);
  const k = setTimeout(() => p.kill('SIGKILL'), 15000);
  p.on('exit', (c, s) => { clearTimeout(k); const ls = o.split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    res({code: c, sig: s, r: ls.find(l => l.type === 'lc'), logs: ls.filter(l => l.type === 'console-log' && l.level === 'error').map(l => l.message.split('\n')[0]), errs: ls.filter(l => l.type === 'repl-error').map(l => l.message), stderr: e}); });
  p.stdin.end(Buffer.byteLength(src) + '\n' + src); });
const list = await run('$$list()'); if (!list.r) { console.log(JSON.stringify(list).slice(0, 3000)); process.exit(1); }
const reply = list.r;
const out: (Awaited<ReturnType<typeof run>> & {key: string})[] = [];
let i = 0;
await Promise.all(Array.from({length: 6}, async () => { while (i < reply.n!) { const j = i++; out[j] = {key: reply.keys![j], ...(await run(`$$probe(${j})`))}; } }));
let ex = 0, ok = 0; const mods: Record<string, Set<string>> = {}, bad: string[] = [], comps: Record<string, number> = {};
for (const o of out) { if (o.r) { ex += o.r.examples!; ok += o.r.ok!; }
  if (!o.r || o.r.load || o.r.errors!.length) bad.push(`${o.key}: ${o.r ? (o.r.load ? 'LOAD ' + o.r.load : `${o.r.ok}/${o.r.examples} ` + o.r.errors!.slice(0, 2).join(' | ')) : `CRASH code=${o.code} sig=${o.sig} ${o.errs[0] ?? ''} ${o.stderr.trim().split('\n').at(-1)?.slice(0, 160)}`}`);
  for (const m of o.stderr.matchAll(/Failed to load TurboModule: (\S+)/g)) (mods[m[1]] ??= new Set()).add(o.key);
  for (const m of (o.stderr + o.logs.join('\n')).matchAll(/[^\n]*(?:nimplemented|not registered|No component|Could not find component)[^\n]*/g)) comps[m[0].slice(0, 180)] = (comps[m[0].slice(0, 180)] ?? 0) + 1; }
console.log(`modules ${out.length}, clean ${out.length - bad.length}; examples ${ex}, rendered without error ${ok}`);
console.log(bad.join('\n')); console.log('missing TurboModules:', Object.entries(mods).map(([k, v]) => `${k}(${v.size})`).join(' ')); console.log('components:', comps);
