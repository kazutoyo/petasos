// Requires the prebuilt example bundles, ffmpeg and ffprobe.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {petasos} from '../adapters/e2e/index.ts';

const dir = mkdtempSync(join(tmpdir(), 'petasos-video-test-'));
const rn = process.env.PETASOS_RN ?? '.rn';
const tester = process.env.PETASOS_TESTER ?? join(rn, 'private/react-native-fantom/build/tester-opt/fantom_tester');
const context = () => ({signal: AbortSignal.timeout(30000), timeoutMs: 30000, artifactsDir: dir, appLog() {}});
try {
  for (const platform of ['ios', 'android']) {
    const bundle = join(dir, platform + '.hbc');
    const example = join(rn, 'bundles', 'index-' + platform + '.js');
    const pack = input => execFileSync(process.execPath, ['src/pack.mjs', platform, input, bundle, '--modules=core']);
    pack(example);
    for (const [videoFrameIntervalMs, interval] of [[undefined, 32], [96, 96], [96, 32]]) {
      if (videoFrameIntervalMs === 96 && interval === 32) {
        // Simulate a legacy driver: ignore intervalMs and return a numeric frame index.
        const legacy = join(dir, 'legacy.js');
        writeFileSync(legacy, readFileSync(example, 'utf8') + `
          ;(function(send) {
            globalThis.$$petasos = function(name, arg) {
              if (name === 'record' && arg) delete arg.intervalMs;
              return send(name, arg);
            };
          })(globalThis.$$petasos);
        `);
        pack(legacy);
      }
      const engine = petasos({platform, tester, bundle, videoFrameIntervalMs, screenshotDelayMs: 9600,
        device: {width: 240, height: 320, scale: 1}});
      const attempt = context();
      await engine.startAttempt(attempt);
      try {
        await engine.artifacts.startVideo(context());
        await engine.artifacts.screenshot('end', context());
        const [video] = await engine.artifacts.stopVideo(context());
        const probe = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
          'stream=nb_frames,duration', '-of', 'json', join(dir, video.path)], {encoding: 'utf8'});
        const [stream] = JSON.parse(probe).streams;
        assert.equal(Number(stream.nb_frames), 9600 / interval);
        assert.ok(Math.abs(Number(stream.duration) * 1000 - 9600) <= interval, stream.duration);
        console.log(`PASS ${platform} ${videoFrameIntervalMs ?? 32} ms requested, ${interval} ms captured: ${stream.nb_frames} frames, ${stream.duration} s`);
      } finally {
        await engine.endAttempt(attempt);
      }
    }
  }
} finally {
  rmSync(dir, {recursive: true, force: true});
}
