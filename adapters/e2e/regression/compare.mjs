import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compareImages} from './images.mjs';
import {compare} from './results.mjs';

const platform = process.argv[2];
const app = import.meta.dirname;
if (!['ios', 'android'].includes(platform) || !process.env.E2E_DEVICE?.trim()) {
  throw Error('Usage: E2E_DEVICE="phone name" npm run test:device -- ios|android');
}
if (!existsSync(join(app, 'native/node_modules/@e2e-dev/mobile'))) {
  throw Error('Run npm ci --prefix adapters/e2e/regression/native first');
}
const output = mkdtempSync(join(app, '.e2e-compare-'));
// Keep AgentDevice's private state outside shared or group-writable checkouts.
const stateDir = process.env.AGENT_DEVICE_STATE_DIR || mkdtempSync(join(tmpdir(), 'petasos-device-'));
const result = spawnSync(process.execPath, [join(app, 'run.mjs'), '--config', 'compare.config.ts',
  '--output', output, '--workers', '1', '--retries', '0'], {
  stdio: 'inherit', env: {...process.env, AGENT_DEVICE_STATE_DIR: stateDir, REGRESSION_PLATFORM: platform},
});
if (result.error) throw result.error;
const report = join(output, 'report.json');
if (!existsSync(report)) throw Error('No comparison report produced: ' + output);
const run = JSON.parse(readFileSync(report, 'utf8')).run;
const summary = compare(run, platform);
summary.visual = compareImages(run, summary, output, Number(process.env.PETASOS_MAX_DIFF ?? 0.01));
summary.passed &&= summary.visual.passed;
console.table(summary.visual.images.map(({label, ratio, passed, error, diff}) => ({
  label, difference: ratio == null ? error : (100 * ratio).toFixed(3) + '%', passed, diff,
})));
console.table(summary.rows);
const path = join(output, 'comparison.json');
writeFileSync(path, JSON.stringify(summary, null, 2) + '\n');
console.log(path);
if (result.status !== 0 || !summary.passed) process.exitCode = 1;
