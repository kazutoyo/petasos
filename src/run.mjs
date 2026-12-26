// usage: node run.mjs <tester> <bundle> <flow.mjs> [--quiet] [--shots=<dir>]   Runs one full flow in one process and times it.
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {mkdirSync} from 'node:fs';
const [tester, bundle, flowPath, ...flags] = process.argv.slice(2);
const q = flags.includes('--quiet');
const shots = flags.find(f => f.startsWith('--shots='))?.slice(8); // saves a PNG after every step
const {default: flow} = await import(pathToFileURL(resolve(flowPath)));
const t0 = performance.now();
const p = spawn(tester, ['--bundlePath', bundle, '--interactive', '--minLogLevel', 'error', '--featureFlags', '{}'], {stdio: ['pipe', 'pipe', q ? 'ignore' : 'inherit']});
let buf = '', wake; const msgs = [];
p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { msgs.push(JSON.parse(l)); } catch { msgs.push({type: 'raw', l}); } } wake?.(); });
p.on('exit', c => { msgs.push({type: 'exit', c}); wake?.(); });
async function call(name, arg) {
  const src = `$$petasos(${JSON.stringify(name)}, ${JSON.stringify(arg) ?? 'undefined'})`;
  p.stdin.write(Buffer.byteLength(src) + '\n' + src);
  let res;
  for (;;) {
    while (msgs.length) { const m = msgs.shift(); if (m.type === 'lc') res = m; else if (m.type === 'repl-eval-complete') return res; else if (m.type === 'exit') throw new Error('tester exited ' + m.c); else if (!q) console.log('  ', JSON.stringify(m).slice(0, 400)); }
    await new Promise(r => { wake = r; });
  }
}
let failed = 0, first, shot = 0;
if (shots) mkdirSync(shots, {recursive: true}); const extra = q ? [] : [['clock']];
for (const [n, a] of [...flow, ...extra]) {
  const t = performance.now(), r = await call(n, a);
  first ??= performance.now() - t0;
  if (!r?.ok) failed++;
  if (!q) console.log(`${r?.ok ? 'ok  ' : 'FAIL'} ${(performance.now() - t).toFixed(1).padStart(7)}ms  ${n} ${JSON.stringify(a) ?? ''} ${r?.ok ? JSON.stringify(r.value) : (r?.error + '\n' + r?.stack)}`);
  if (shots) await call('screenshot', resolve(shots, `${String(++shot).padStart(2, '0')}-${n}.png`));
  if (!r?.ok) break;
  globalThis.v = r.virtualMs;
}
const total = performance.now() - t0; p.stdin.end();
console.log(JSON.stringify({failed, steps: flow.length, firstScreenMs: +first.toFixed(1), totalMs: +total.toFixed(1), virtualMs: globalThis.v}));
process.exit(failed ? 1 : 0);
