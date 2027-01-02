// Smoke test for test/verify-fixture.mjs against `petasos serve` and the session CLI.
// Requires a host that honors `--device '{"fontScale":...}'` directly.
// usage: node test/verify-fixture-smoke.mjs [ios|android ...]
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {availableFixturePlatforms, createVerifyFixture, defaultRnDir} from './verify-fixture.mjs';

const root = resolve(import.meta.dirname, '..');
const cli = join(root, 'src/cli.mts');
const rn = defaultRnDir();

const requested = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const platforms = requested.length ? requested : availableFixturePlatforms(rn);
if (!platforms.length) throw new Error(`No base bundles found under ${rn}`);

function findNode(screen, predicate) {
  for (const node of screen?.nodes ?? []) {
    if (predicate(node)) return node;
    const nested = findNode({nodes: node.children ?? []}, predicate);
    if (nested) return nested;
  }
  return undefined;
}

function withTimeout(promise, label, ms = 30000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function parseMeta(text) {
  const match = /^fontScale=([\d.]+) window=([\d.]+) bodyH=([\d.]+)$/.exec(text ?? '');
  assert.ok(match, `Unexpected meta label: ${JSON.stringify(text)}`);
  return {fontScale: Number(match[1]), windowFontScale: Number(match[2]), bodyHeight: Number(match[3])};
}

async function openSession(fixture, platform) {
  const server = spawn(process.execPath, [cli, 'serve', '--json', '--platform', platform, ...fixture.deviceArgs], {
    cwd: fixture.dir,
    env: fixture.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  server.stderr.on('data', chunk => { stderr += String(chunk); });
  const exited = once(server, 'exit');
  const lines = createInterface({input: server.stdout});

  const run = (...cmdArgs) => spawnSync(process.execPath, [cli, ...cmdArgs], {
    cwd: fixture.dir,
    env: fixture.env,
    timeout: 15000,
    encoding: 'utf8',
  });
  const json = (...cmdArgs) => {
    const result = run(...cmdArgs, '--json');
    assert.equal(result.status, 0, `${cmdArgs.join(' ')} failed:\n${result.stderr}\nserve stderr:\n${stderr}`);
    return JSON.parse(result.stdout);
  };
  async function close() {
    if (server.exitCode != null) return;
    try {
      if (run('close', '--json').status === 0) {
        const [code, signal] = await withTimeout(exited, 'serve exit', 10000);
        assert.equal(code, 0, `serve exited with ${code} (${signal}):\n${stderr}`);
      }
    } finally {
      if (server.exitCode == null) {
        server.kill();
        await withTimeout(exited, 'serve kill', 5000).catch(() => {});
      }
    }
  }

  try {
    const [line] = await withTimeout(
      Promise.race([
        once(lines, 'line'),
        exited.then(([code]) => { throw new Error(`serve exited (${code}) before snapshot:\n${stderr}`); }),
      ]),
      `${platform} ${fixture.variant} @ ${fixture.fontScale}x initial snapshot`,
    );
    return {initial: JSON.parse(line), run, json, close};
  } catch (error) {
    await close();
    throw error;
  }
}

async function withFixtureSession(platform, variant, fontScale, fn) {
  const fixture = createVerifyFixture({platform, variant, fontScale});
  let session;
  try {
    session = await openSession(fixture, platform);
    const settled = session.json('advance', '64');
    const meta = parseMeta(findNode(settled, n => n.testId === fixture.targets.meta)?.label);
    if (meta.fontScale !== fontScale || meta.windowFontScale !== fontScale) {
      throw new Error(
        `Host ignored --device '${JSON.stringify(fixture.device)}' on ${platform}: ` +
        `PixelRatio.getFontScale()=${meta.fontScale}, Dimensions.fontScale=${meta.windowFontScale}`,
      );
    }
    return await fn({fixture, session, settled, meta});
  } finally {
    await session?.close();
    fixture.cleanup();
    assert.equal(existsSync(fixture.dir), false, `${platform} ${variant} @ ${fontScale}x fixture directory cleaned up`);
  }
}

for (const platform of platforms) {
  // 1. Clipped @ 1x: button is visible, unclipped, actionable, and pressable.
  const baselineBodyHeight = await withFixtureSession(platform, 'clipped', 1, ({fixture, session, meta}) => {
    assert.ok(meta.bodyHeight > 0, `${platform} 1x bodyHeight measured via onLayout`);

    const addNode = session.json('find', '--id', fixture.targets.add).nodes[0];
    assert.equal(addNode.testId, fixture.targets.add);
    assert.equal(addNode.role, 'button');
    assert.equal(addNode.label, fixture.targets.addLabel);
    assert.equal(session.json('explain', '--id', fixture.targets.add).actionable, true);

    const {rect, visibleRect} = session.json('inspect', '--id', fixture.targets.add).bounds;
    assert.ok(visibleRect.height >= rect.height - 0.5, `${platform} 1x add should be unclipped`);

    const pressed = session.json('press', '--id', fixture.targets.add);
    assert.equal(findNode(pressed, n => n.testId === fixture.targets.status)?.label, 'Bag count: 1');

    console.log(`ok    ${platform} clipped @ 1x: bodyH=${meta.bodyHeight}, add.y=${rect.y.toFixed(1)}, add.h=${rect.height.toFixed(1)}`);
    return meta.bodyHeight;
  });

  // 2. Clipped @ 2x: real text scaling grows body past container and clips button.
  await withFixtureSession(platform, 'clipped', 2, ({fixture, session, settled, meta}) => {
    assert.ok(meta.bodyHeight > baselineBodyHeight * 1.5, `${platform} 2x clipped bodyH (${meta.bodyHeight}) should grow over 1x (${baselineBodyHeight})`);
    assert.equal(findNode(settled, n => n.testId === fixture.targets.add), undefined, `${platform} 2x clipped add must not be visible`);

    const findAdd = session.run('find', '--id', fixture.targets.add);
    assert.notEqual(findAdd.status, 0);
    assert.match(findAdd.stderr, /No visible match/);

    const scrollContent = session.run('scroll', '--id', fixture.targets.content, 'until', '--id', fixture.targets.add);
    assert.notEqual(scrollContent.status, 0);
    assert.match(scrollContent.stderr, /No visible match|Expected a scrollable container|Scroll stopped before the target became visible/);

    const scrollViewport = session.run('scroll', 'until', '--id', fixture.targets.add);
    assert.notEqual(scrollViewport.status, 0);
    assert.match(scrollViewport.stderr, /Scroll stopped before the target became visible/);

    console.log(`ok    ${platform} clipped @ 2x: bodyH=${meta.bodyHeight} (${(meta.bodyHeight / baselineBodyHeight).toFixed(2)}x), add clipped & unreachable`);
  });

  // 3. Fixed scrollable @ 2x: button starts off-viewport and becomes actionable after scroll.
  await withFixtureSession(platform, 'fixed', 2, ({fixture, session, settled, meta}) => {
    assert.ok(meta.bodyHeight > baselineBodyHeight * 1.5, `${platform} 2x fixed bodyH (${meta.bodyHeight}) should grow over 1x (${baselineBodyHeight})`);

    const contentNode = session.json('find', '--id', fixture.targets.content).nodes[0];
    assert.equal(contentNode.role, 'scrollview');
    const contentHeight = session.json('inspect', '--id', fixture.targets.content).bounds.rect.height;
    assert.ok(Math.abs(contentHeight - fixture.containerHeight) <= 1, `${platform} fixed ScrollView height (${contentHeight}) matches ${fixture.containerHeight}`);

    assert.equal(findNode(settled, n => n.testId === fixture.targets.add), undefined, `${platform} 2x fixed add starts off-viewport`);

    const scrolled = session.json('scroll', '--id', fixture.targets.content, 'until', '--id', fixture.targets.add);
    const addAfterScroll = findNode(scrolled, n => n.testId === fixture.targets.add);
    assert.ok(addAfterScroll, `${platform} 2x fixed scroll reveals add button`);
    assert.equal(addAfterScroll.role, 'button');
    assert.equal(addAfterScroll.label, fixture.targets.addLabel);
    assert.equal(session.json('explain', '--id', fixture.targets.add).actionable, true);

    const pressed = session.json('press', '--id', fixture.targets.add);
    assert.equal(findNode(pressed, n => n.testId === fixture.targets.status)?.label, 'Bag count: 1');

    console.log(`ok    ${platform} fixed @ 2x: bodyH=${meta.bodyHeight}, add revealed by scroll & pressable`);
  });
}
