// Bundle once per platform. Each timed attempt includes restart, actions, assertions and PNG capture.
import {execFileSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const dir = import.meta.dirname;
const repeats = Number(process.argv[2] ?? 5);
if (!Number.isSafeInteger(repeats) || repeats < 1) throw Error('Expected a positive repeat count');
const output = join(dir, '.e2e-benchmark');
execFileSync(process.execPath, [join(dir, 'run.mjs'), '--workers', '1', '--retries', '0',
  '--repeat-each', String(repeats), '--output', output], {
  stdio: 'inherit', env: {...process.env, REGRESSION_LIBRARIES: '1'},
});
const {run} = JSON.parse(readFileSync(join(output, 'report.json'), 'utf8'));
const groups = new Map();
for (const result of run.results) {
  const key = result.targetId + ' / ' + result.titlePath.join(' / ');
  const ms = result.attempts[0]?.durationMs;
  if (result.status !== 'passed' || !Number.isFinite(ms)) throw Error('Invalid sample for ' + key);
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(ms);
}
if (!groups.size) throw Error('No benchmark results');
const rows = Array.from(groups, ([name, samples]) => {
  if (samples.length !== repeats) throw Error('Incomplete samples for ' + name);
  const sorted = [...samples].sort((a, b) => a - b);
  const medianMs = (sorted[Math.floor((repeats - 1) / 2)] + sorted[Math.floor(repeats / 2)]) / 2;
  return {name, medianMs, p95Ms: sorted[Math.ceil(repeats * .95) - 1], samples};
});
console.table(rows);
writeFileSync(join(output, 'timings.json'), JSON.stringify({
  commit: process.env.GITHUB_SHA || execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim(),
  dirty: Boolean(execFileSync('git', ['status', '--porcelain'], {encoding: 'utf8'}).trim()),
  os: process.platform, arch: process.arch, node: process.version, repeats, rows,
}, null, 2) + '\n');
