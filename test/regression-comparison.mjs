import {mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {PNG} from 'pngjs';
import {compareImages} from '../adapters/e2e/regression/images.mjs';
import assert from 'node:assert/strict';
import {compare} from '../adapters/e2e/regression/results.mjs';

const result = (targetId, status = 'passed', name = 'inputs') => ({
  selected: true, kind: 'test', targetId, titlePath: [name], status,
});
for (const platform of ['ios', 'android']) {
  const device = 'device-' + platform;
  const check = (...results) => compare({results, errors: []}, platform);
  const pair = [result(platform), result(device)];
  assert.equal(check(...pair).passed, true);
  assert.equal(check().passed, false);
  assert.equal(check(result(platform)).passed, false);
  assert.equal(check(result(device)).passed, false);
  assert.equal(check(result(platform), result(device, 'passed', 'pages')).passed, false);
  assert.equal(check(result(platform), result(device, 'skipped')).passed, false);
  assert.equal(check(result(platform, 'failed'), result(device, 'failed')).passed, false);
  assert.equal(compare({results: pair, errors: ['setup failed']}, platform).passed, false);
  assert.throws(() => check(...pair, result(device)), /duplicate/);
  const mismatch = check(result(device, 'failed'), result(platform));
  assert.equal(mismatch.passed, false);
  assert.deepEqual(mismatch.rows, [{name: 'inputs', petasos: 'passed', device: 'failed'}]);
}
console.log('PASS device comparison results');

const dir = mkdtempSync(join(tmpdir(), 'petasos-visual-'));
try {
  const run = {errors: [], results: ['ios', 'device-ios'].map(target => ({
    ...result(target), attempts: [{artifacts: [{kind: 'screenshot', path: target + '/inputs.png'}]}],
  }))};
  const check = limit => compareImages(run, compare(run, 'ios'), dir, limit);
  const png = new PNG({width: 10, height: 10});
  png.data.fill(255);
  for (const target of ['ios', 'device-ios']) {
    mkdirSync(join(dir, 'results', target), {recursive: true});
    writeFileSync(join(dir, 'results', target, 'inputs.png'), PNG.sync.write(png));
  }
  assert.equal(check(0).passed, true);
  const path = join(dir, 'results/device-ios/inputs.png');
  png.data.fill(0, 0, 3);
  writeFileSync(path, PNG.sync.write(png));
  const mismatch = check(0);
  assert.equal(mismatch.passed, false);
  assert.equal(mismatch.images[0].pixels, 1);
  assert.equal(check(0.01).passed, true);
  assert.equal(PNG.sync.read(readFileSync(join(dir, mismatch.images[0].diff))).width, 10);
  assert.throws(() => check(NaN), /limit/);
  writeFileSync(path, PNG.sync.write(new PNG({width: 5, height: 10})));
  assert.match(check().images[0].error, /Size mismatch/);
  const retina = new PNG({width: 30, height: 30});
  retina.data.fill(255);
  const mobile = run.results[1].attempts[0].artifacts[0];
  mobile.path = 'device-ios/001-inputs.png';
  writeFileSync(join(dir, 'results', mobile.path), PNG.sync.write(retina));
  assert.equal(check(0).passed, true);
  retina.data.fill(0, 0, 30 * 4 * 3);
  writeFileSync(join(dir, 'results', mobile.path), PNG.sync.write(retina));
  assert.equal(check(0).images[0].pixels, 10);
  mobile.path = 'device-ios/inputs.png';
  writeFileSync(path, 'bad PNG');
  assert.equal(check().passed, false);
  run.results[1].attempts[0].artifacts = [];
  assert.match(check().images[0].error, /Missing/);
  run.results[0].attempts[0].artifacts = [];
  assert.equal(check().passed, false);
} finally {
  rmSync(dir, {recursive: true, force: true});
}
console.log('PASS screenshot comparison');
