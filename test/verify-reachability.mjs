// Unit and headless-host integration tests for `src/verify-reachability.mts`,
// `diagnoseTarget`, and `verifyDevice` in `src/driver.js`.
// Run: PETASOS_RN=$(node src/cli.mts fetch) node test/verify-reachability.mjs
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {checkReachability} from '../src/verify-reachability.mts';
import {availableFixturePlatforms, createVerifyFixture, defaultRnDir} from './verify-fixture.mjs';

const repoRoot = resolve(import.meta.dirname, '..');
const MUTATING_COMMANDS = new Set(['perform', 'fill', 'tapAt', 'type', 'press', 'dismissKeyboard', 'back', 'openLink', 'alert']);

// ---------------------------------------------------------------------------
// 1. Unit tests with mock `call`
// ---------------------------------------------------------------------------

/**
 * @param {{
 *   viewport?: {width: number, height: number},
 *   screens: any[],
 *   inspectMap: Record<string, any>,
 *   swipeResults?: Array<{moved: boolean}>,
 *   diagnosisMap?: Record<string, any>,
 * }} cfg
 */
function createMockCall(cfg) {
  const viewport = cfg.viewport ?? {width: 375, height: 667};
  let screenIdx = 0;
  let swipeIdx = 0;
  /** @type {Array<{name: string, arg: any}>} */
  const calls = [];
  /** @type {(name: string, arg?: any) => Promise<any>} */
  const call = async (name, arg) => {
    assert.ok(!MUTATING_COMMANDS.has(name), `checkReachability must never invoke mutating command "${name}"`);
    calls.push({name, arg});
    if (name === 'observe') {
      const root = cfg.screens[Math.min(screenIdx, cfg.screens.length - 1)];
      return {viewport, keyboardVisible: false, root};
    }
    if (name === 'inspect') {
      const info = cfg.inspectMap[arg.id];
      if (!info) throw new Error(`unexpected inspect for id ${arg.id}`);
      return info;
    }
    if (name === 'swipe') {
      const res = cfg.swipeResults?.[swipeIdx] ?? {moved: false};
      swipeIdx++;
      if (res.moved && screenIdx < cfg.screens.length - 1) screenIdx++;
      return res;
    }
    if (name === 'diagnoseTarget') {
      const key = JSON.stringify(Object.fromEntries(Object.entries(arg).filter(([k]) => k !== 'limit')));
      return cfg.diagnosisMap?.[key] ?? {mounted: false, matchCount: 0, matches: []};
    }
    throw new Error(`unexpected mock call: ${name}`);
  };
  return {call, calls};
}

function makeInspect(rect, visibleRect, hitTest = {actionable: true}, viewport = {width: 375, height: 667}) {
  return {
    bounds: {rect, visibleRect, viewport},
    hitTest,
  };
}

async function runUnitTests() {
  // Empty checks returns [] without calling host
  {
    const {call, calls} = createMockCall({screens: [{id: 'root', role: 'generic', children: []}], inspectMap: {}});
    const res = await checkReachability([], call);
    assert.deepEqual(res, []);
    assert.equal(calls.length, 0);
  }

  // Initial pass with subpixel rounding tolerance (0.5pt allowed)
  {
    const rect = {x: 16, y: 500, width: 343.4, height: 48.3};
    const vis = {x: 16, y: 500, width: 343, height: 47.8};
    const {call, calls} = createMockCall({
      screens: [{
        id: 'root', role: 'generic', children: [
          {id: '10', role: 'button', testId: 'add', name: 'Add to bag', rect, states: {hidden: false}, children: []},
        ],
      }],
      inspectMap: {'10': makeInspect(rect, vis)},
    });
    const [res] = await checkReachability([{selector: 'id:add', maxScrolls: 5, allowDisabled: false}], call);
    assert.equal(res.ok, true);
    assert.equal(res.via, 'initial');
    assert.equal(res.scrollSteps, 0);
    assert.equal(res.target?.testId, 'add');
    assert.equal(calls.filter(c => c.name === 'swipe').length, 0);
  }

  // Partial sliver clipping fails honestly (2pt clipped, even though hitTest says actionable)
  {
    const rect = {x: 16, y: 620, width: 343, height: 48};
    const vis = {x: 16, y: 620, width: 343, height: 46};
    const {call} = createMockCall({
      screens: [{
        id: 'root', role: 'generic', children: [
          {id: '10', role: 'button', testId: 'add', name: 'Add to bag', rect: vis, states: {hidden: false}, children: []},
        ],
      }],
      inspectMap: {'10': makeInspect(rect, vis, {actionable: true})},
      swipeResults: [{moved: false}, {moved: false}],
      diagnosisMap: {
        [JSON.stringify({testId: 'add'})]: {
          mounted: true,
          matchCount: 1,
          matches: [{
            identity: {id: '10', role: 'button', testId: 'add', name: 'Add to bag'},
            interactive: true,
            bounds: {rect, visibleRect: vis, viewport: {width: 375, height: 667}},
            hitTest: {actionable: true},
            clipping: {clipped: true, edges: ['bottom'], visibleRatio: 46 / 48},
            scrollAncestors: [],
          }],
        },
      },
    });
    const [res] = await checkReachability([{selector: 'id:add', maxScrolls: 5, allowDisabled: false}], call);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'clipped');
    assert.equal(res.scrollMoved, false);
    assert.equal(res.scrollSteps, 0);
  }

  // Ambiguous selector fails immediately without scrolling duplicates off-screen
  {
    const rect1 = {x: 16, y: 100, width: 100, height: 44};
    const rect2 = {x: 16, y: 200, width: 100, height: 44};
    const {call, calls} = createMockCall({
      screens: [
        {
          id: 'root', role: 'generic', children: [
            {id: '10', role: 'button', name: 'Buy', rect: rect1, states: {hidden: false}, children: []},
            {id: '11', role: 'button', name: 'Buy', rect: rect2, states: {hidden: false}, children: []},
          ],
        },
        {
          id: 'root', role: 'generic', children: [
            {id: '11', role: 'button', name: 'Buy', rect: rect1, states: {hidden: false}, children: []},
          ],
        },
      ],
      inspectMap: {
        '10': makeInspect(rect1, rect1),
        '11': makeInspect(rect2, rect2),
      },
      swipeResults: [{moved: true}],
      diagnosisMap: {
        [JSON.stringify({any: 'Buy'})]: {
          mounted: true,
          matchCount: 2,
          matches: [
            {identity: {id: '10', role: 'button', name: 'Buy'}, interactive: true, bounds: {rect: rect1, visibleRect: rect1, viewport: {width: 375, height: 667}}, hitTest: {actionable: true}, clipping: {clipped: false, edges: [], visibleRatio: 1}, scrollAncestors: []},
            {identity: {id: '11', role: 'button', name: 'Buy'}, interactive: true, bounds: {rect: rect2, visibleRect: rect2, viewport: {width: 375, height: 667}}, hitTest: {actionable: true}, clipping: {clipped: false, edges: [], visibleRatio: 1}, scrollAncestors: []},
          ],
        },
      },
    });
    const [res] = await checkReachability([{selector: 'Buy', maxScrolls: 5, allowDisabled: false}], call);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'ambiguous');
    assert.equal(res.diagnosis?.matchCount, 2);
    assert.equal(calls.filter(c => c.name === 'swipe').length, 0);
  }

  // Disabled control respects allowDisabled
  {
    const rect = {x: 16, y: 100, width: 200, height: 48};
    const {call} = createMockCall({
      screens: [{
        id: 'root', role: 'generic', children: [
          {id: '10', role: 'button', testId: 'submit', name: 'Submit', rect, states: {hidden: false, disabled: true}, children: []},
        ],
      }],
      inspectMap: {'10': makeInspect(rect, rect, {actionable: false, reason: 'disabled'})},
      diagnosisMap: {
        [JSON.stringify({testId: 'submit'})]: {
          mounted: true,
          matchCount: 1,
          matches: [{
            identity: {id: '10', role: 'button', testId: 'submit', name: 'Submit'},
            interactive: true,
            bounds: {rect, visibleRect: rect, viewport: {width: 375, height: 667}},
            hitTest: {actionable: false, reason: 'disabled'},
            clipping: {clipped: false, edges: [], visibleRatio: 1},
            scrollAncestors: [],
          }],
        },
      },
    });
    const [denied] = await checkReachability([{selector: 'id:submit', maxScrolls: 3, allowDisabled: false}], call);
    assert.equal(denied.ok, false);
    assert.equal(denied.reason, 'disabled');

    const [allowed] = await checkReachability([{selector: 'id:submit', maxScrolls: 3, allowDisabled: true}], call);
    assert.equal(allowed.ok, true);
    assert.equal(allowed.via, 'initial');
  }

  // Disabled + clipped still fails even with allowDisabled: true
  {
    const rect = {x: 16, y: 640, width: 200, height: 48};
    const vis = {x: 16, y: 640, width: 200, height: 27};
    const {call} = createMockCall({
      screens: [{
        id: 'root', role: 'generic', children: [
          {id: '10', role: 'button', testId: 'submit', name: 'Submit', rect: vis, states: {hidden: false, disabled: true}, children: []},
        ],
      }],
      inspectMap: {'10': makeInspect(rect, vis, {actionable: false, reason: 'disabled'})},
      swipeResults: [{moved: false}, {moved: false}],
      diagnosisMap: {
        [JSON.stringify({testId: 'submit'})]: {
          mounted: true,
          matchCount: 1,
          matches: [{
            identity: {id: '10', role: 'button', testId: 'submit', name: 'Submit'},
            interactive: true,
            bounds: {rect, visibleRect: vis, viewport: {width: 375, height: 667}},
            hitTest: {actionable: false, reason: 'disabled'},
            clipping: {clipped: true, edges: ['bottom'], visibleRatio: 27 / 48},
            scrollAncestors: [],
          }],
        },
      },
    });
    const [res] = await checkReachability([{selector: 'id:submit', maxScrolls: 2, allowDisabled: true}], call);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'clipped');
  }

  // Non-control fails as not-a-control; explicit role selector allows non-interactive heading
  {
    const rect = {x: 16, y: 100, width: 200, height: 32};
    const {call} = createMockCall({
      screens: [{
        id: 'root', role: 'generic', children: [
          {id: '10', role: 'heading', testId: 'title', text: 'Welcome', rect, states: {hidden: false}, children: []},
        ],
      }],
      inspectMap: {'10': makeInspect(rect, rect, {actionable: true})},
      diagnosisMap: {
        [JSON.stringify({testId: 'title'})]: {
          mounted: true,
          matchCount: 1,
          matches: [{
            identity: {id: '10', role: 'heading', testId: 'title', text: 'Welcome'},
            interactive: false,
            bounds: {rect, visibleRect: rect, viewport: {width: 375, height: 667}},
            hitTest: {actionable: true},
            clipping: {clipped: false, edges: [], visibleRatio: 1},
            scrollAncestors: [],
          }],
        },
      },
    });
    const [fail] = await checkReachability([{selector: 'id:title', maxScrolls: 2, allowDisabled: false}], call);
    assert.equal(fail.ok, false);
    assert.equal(fail.reason, 'not-a-control');

    const [ok] = await checkReachability([{selector: 'role:heading/Welcome', maxScrolls: 0, allowDisabled: false}], call);
    assert.equal(ok.ok, true);
    assert.equal(ok.via, 'initial');
  }

  // Bounded scroll failure reports scrollSteps and scrollMoved honestly
  {
    const {call, calls} = createMockCall({
      screens: [{id: 'root', role: 'generic', children: []}],
      inspectMap: {},
      swipeResults: [{moved: true}, {moved: true}, {moved: true}, {moved: true}],
      diagnosisMap: {
        [JSON.stringify({testId: 'far'})]: {
          mounted: true,
          matchCount: 1,
          matches: [{
            identity: {id: '99', role: 'button', testId: 'far', name: 'Far'},
            interactive: true,
            bounds: {rect: {x: 16, y: 2000, width: 200, height: 48}, visibleRect: {x: 0, y: 0, width: 0, height: 0}, viewport: {width: 375, height: 667}},
            hitTest: {actionable: false, reason: 'off screen'},
            clipping: {clipped: true, edges: ['bottom'], visibleRatio: 0},
            scrollAncestors: [{id: '5', horizontal: false, scrollEnabled: true, canScrollY: true, canScrollX: false, frameHeight: 667, contentHeight: 2500}],
          }],
        },
      },
    });
    const [res] = await checkReachability([{selector: 'id:far', maxScrolls: 2, allowDisabled: false}], call);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'off-screen-unreachable');
    assert.equal(res.scrollMoved, true);
    assert.equal(res.scrollSteps, 4); // 2 down + 2 up bounded per direction
    assert.equal(calls.filter(c => c.name === 'swipe').length, 4);
  }

  // maxScrolls: 0 executes zero swipes
  {
    const {call, calls} = createMockCall({
      screens: [{id: 'root', role: 'generic', children: []}],
      inspectMap: {},
      diagnosisMap: {},
    });
    const [res] = await checkReachability([{selector: 'id:missing', maxScrolls: 0, allowDisabled: false}], call);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'unmounted');
    assert.equal(res.scrollSteps, 0);
    assert.equal(res.scrollMoved, false);
    assert.equal(calls.filter(c => c.name === 'swipe').length, 0);
  }

  // Explicit scrollContainer error classification
  {
    const rect = {x: 0, y: 0, width: 375, height: 667};
    const {call} = createMockCall({
      screens: [{
        id: 'root', role: 'generic', children: [
          {id: '5', role: 'generic', testId: 'plain-box', rect, states: {hidden: false}, children: []},
        ],
      }],
      inspectMap: {'5': makeInspect(rect, rect)},
      diagnosisMap: {},
    });
    const [missingContainer] = await checkReachability([
      {selector: 'id:target', scrollContainer: 'id:no-such-list', maxScrolls: 3, allowDisabled: false},
    ], call);
    assert.equal(missingContainer.ok, false);
    assert.equal(missingContainer.reason, 'scroll-container-not-found');

    const [notScrollable] = await checkReachability([
      {selector: 'id:target', scrollContainer: 'id:plain-box', maxScrolls: 3, allowDisabled: false},
    ], call);
    assert.equal(notScrollable.ok, false);
    assert.equal(notScrollable.reason, 'scroll-container-not-scrollable');
  }

  // Upward sweep succeeds when downward swipe cannot move (started at bottom)
  {
    const topRect = {x: 16, y: 120, width: 200, height: 48};
    const {call, calls} = createMockCall({
      screens: [
        {id: 'root', role: 'generic', children: []},
        {
          id: 'root', role: 'generic', children: [
            {id: '20', role: 'button', testId: 'top-cta', name: 'Top', rect: topRect, states: {hidden: false}, children: []},
          ],
        },
      ],
      inspectMap: {'20': makeInspect(topRect, topRect)},
      swipeResults: [{moved: false}, {moved: true}],
    });
    const [res] = await checkReachability([{selector: 'id:top-cta', maxScrolls: 3, allowDisabled: false}], call);
    assert.equal(res.ok, true);
    assert.equal(res.via, 'scroll');
    assert.equal(res.scrollSteps, 1);
    assert.equal(res.scrollMoved, true);
    assert.equal(calls.filter(c => c.name === 'swipe').length, 2);
  }

  console.log('ok  unit tests (mock call)');
}

// ---------------------------------------------------------------------------
// 2. Host integration helpers
// ---------------------------------------------------------------------------

/**
 * @param {string} rn
 * @param {'ios' | 'android'} platform
 * @param {string} bundlePath
 * @param {Record<string, unknown>} [deviceEnv]
 */
function openHost(rn, platform, bundlePath, deviceEnv) {
  const tester = join(rn, 'private/react-native-fantom/build/tester-opt/fantom_tester');
  const env = {...process.env, PETASOS_RN: rn};
  delete env.PETASOS_FILES_DIR;
  delete env.PETASOS_OPEN_ACTIONS_FILE;
  if (deviceEnv) env.PETASOS_DEVICE = JSON.stringify(deviceEnv);
  else delete env.PETASOS_DEVICE;
  const child = spawn(tester, ['--bundlePath', bundlePath, '--interactive', '--minLogLevel', 'error', '--featureFlags', '{}'], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env,
  });
  const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
  const closed = new Promise(r => child.once('close', r));

  /** @param {string} name @param {any} [arg] */
  async function call(name, arg) {
    assert.ok(!MUTATING_COMMANDS.has(name), `unexpected mutating command "${name}"`);
    const source = `$$petasos(${JSON.stringify(name)}, ${JSON.stringify(arg)})`;
    child.stdin.write(Buffer.byteLength(source) + '\n' + source);
    let result;
    for (;;) {
      const {value: line, done} = await lines.next();
      if (done) throw new Error('host exited unexpectedly');
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message.type === 'lc') result = message;
      else if (message.type === 'repl-eval-complete') {
        if (result?.ok) return result.value;
        throw new Error(`${result?.code}: ${result?.error}`);
      }
    }
  }

  async function close() {
    try { child.stdin.end(); } catch {}
    const timer = setTimeout(() => child.kill('SIGKILL'), 250);
    await closed;
    clearTimeout(timer);
  }

  return {call, close};
}

function packBundle(rn, platform, appJs, outHbc) {
  execFileSync(process.execPath, [join(repoRoot, 'src/pack.mts'), platform, appJs, outHbc], {
    cwd: repoRoot,
    stdio: 'pipe',
    env: {...process.env, PETASOS_RN: rn},
  });
}

function buildEdgeCaseBundle(rn, platform, moduleSource) {
  const basePath = join(rn, `private/react-native-fantom/petasos-${platform}/app.js`);
  const baseBundle = readFileSync(basePath, 'utf8');
  const registration = "t.AppRegistry.registerComponent('main',(()=>n.default))";
  const moduleIds = id => {
    const match = new RegExp(`\\),${id},\\[([^\\]]+)\\]\\);`).exec(baseBundle);
    return match?.[1].split(',').map(Number);
  };
  const rootDeps = moduleIds(0);
  const appDeps = rootDeps && moduleIds(rootDeps[3]);
  if (!appDeps) throw new Error('Could not read base bundle React/RN deps');
  const [reactId, reactNativeId] = [appDeps[1], appDeps[2]];
  const mod = `\n__d((function(g,r,i,a,m,e,d){Object.defineProperty(e,"__esModule",{value:!0});\nvar React=r(d[0]),RN=r(d[1]),h=React.createElement;\n${moduleSource}\ne.default=App;\n}),900,[${reactId},${reactNativeId}]);\n`;
  return baseBundle
    .replace(registration, "t.AppRegistry.registerComponent('main',(()=>r(900).default))")
    .replace(/\n__r\(0\);\s*$/, mod + '\n__r(0);\n');
}

async function runHostTests() {
  const rn = defaultRnDir();
  const available = availableFixturePlatforms(rn);
  const requested = process.argv[2];
  const platforms = requested ? [/** @type {'ios' | 'android'} */ (requested)] : available;
  if (!platforms.length) {
    console.log('skip  host integration tests (no PETASOS_RN or .rn bundles found)');
    return;
  }
  for (const platform of platforms) {
    await runHostTestsForPlatform(rn, platform);
  }
}

/** @param {string} rn @param {'ios' | 'android'} platform */
async function runHostTestsForPlatform(rn, platform) {
  const work = mkdtempSync(join(tmpdir(), `petasos-reach-test-${platform}-`));

  try {
    // A. Fixture `clipped` at 1x (pass) and 2x (fail) + verifyDevice check
    {
      const fixture = createVerifyFixture({platform, variant: 'clipped', rn});
      const hbc = join(work, 'clipped.hbc');
      try {
        packBundle(rn, platform, fixture.bundles[platform], hbc);

        // 1x
        const h1 = openHost(rn, platform, hbc, {width: 375, height: 667, scale: 2, fontScale: 1});
        try {
          await h1.call('launch', {redactSecure: true});
          await h1.call('advance', {ms: 300});
          const dev1 = await h1.call('verifyDevice');
          assert.deepEqual(dev1, {platform, width: 375, height: 667, fontScale: 1});
          const [res1] = await checkReachability([{selector: 'id:add', maxScrolls: 6, allowDisabled: false}], h1.call);
          assert.equal(res1.ok, true, `expected clipped@1x to pass, got ${JSON.stringify(res1)}`);
          assert.equal(res1.via, 'initial');
          assert.equal(res1.scrollSteps, 0);
        } finally {
          await h1.close();
        }

        // 2x
        const h2 = openHost(rn, platform, hbc, {width: 375, height: 667, scale: 2, fontScale: 2});
        try {
          await h2.call('launch', {redactSecure: true});
          await h2.call('advance', {ms: 300});
          const dev2 = await h2.call('verifyDevice');
          assert.deepEqual(dev2, {platform, width: 375, height: 667, fontScale: 2});
          const [res2] = await checkReachability([{selector: 'Add to bag', maxScrolls: 6, allowDisabled: false}], h2.call);
          assert.equal(res2.ok, false, `expected clipped@2x to fail, got ${JSON.stringify(res2)}`);
          assert.ok(res2.reason === 'clipped' || res2.reason === 'off-screen-unreachable', `unexpected reason: ${res2.reason}`);
          assert.equal(res2.diagnosis?.mounted, true);
          assert.equal(res2.diagnosis?.matchCount, 1);
          assert.equal(res2.diagnosis?.matches?.[0].scrollAncestors.length, 0);
          assert.equal(res2.diagnosis?.matches?.[0].clipping.clipped, true);
          assert.equal(res2.diagnosis?.matches?.[0].clipping.clippingAncestor?.testId, 'content');
          assert.equal(res2.scrollMoved, false);
          assert.equal(res2.scrollSteps, 0);
        } finally {
          await h2.close();
        }
      } finally {
        fixture.cleanup();
      }
    }

    // B. Fixture `fixed` (ScrollView) at 1x (initial) and 2x (scroll pass + maxScrolls: 0 fail)
    {
      const fixture = createVerifyFixture({platform, variant: 'fixed', rn});
      const hbc = join(work, 'fixed.hbc');
      try {
        packBundle(rn, platform, fixture.bundles[platform], hbc);

        const h1 = openHost(rn, platform, hbc, {width: 375, height: 667, scale: 2, fontScale: 1});
        try {
          await h1.call('launch', {redactSecure: true});
          await h1.call('advance', {ms: 300});
          const [res1] = await checkReachability([{selector: 'id:add', maxScrolls: 6, allowDisabled: false}], h1.call);
          assert.equal(res1.ok, true);
          assert.equal(res1.via, 'initial');
        } finally {
          await h1.close();
        }

        const h2 = openHost(rn, platform, hbc, {width: 375, height: 667, scale: 2, fontScale: 2});
        try {
          await h2.call('launch', {redactSecure: true});
          await h2.call('advance', {ms: 300});

          // maxScrolls: 0 fails honestly
          const [noScroll] = await checkReachability([{selector: 'id:add', maxScrolls: 0, allowDisabled: false}], h2.call);
          assert.equal(noScroll.ok, false);
          assert.equal(noScroll.scrollSteps, 0);
          assert.equal(noScroll.scrollMoved, false);
          assert.equal(noScroll.diagnosis?.mounted, true);
          assert.equal(noScroll.diagnosis?.matches?.[0].scrollAncestors[0]?.canScrollY, true);

          // Bounded scroll finds and brings button cleanly into view
          const [scrolled] = await checkReachability([
            {selector: 'id:add', scrollContainer: 'id:content', maxScrolls: 12, allowDisabled: false},
          ], h2.call);
          assert.equal(scrolled.ok, true, `expected fixed@2x to pass via scroll, got ${JSON.stringify(scrolled)}`);
          assert.equal(scrolled.via, 'scroll');
          assert.ok(scrolled.scrollSteps >= 1);
          assert.equal(scrolled.scrollMoved, true);
          assert.ok(scrolled.target);
          assert.ok(scrolled.target.bounds.visibleRect.height >= scrolled.target.bounds.rect.height - 1);
        } finally {
          await h2.close();
        }
      } finally {
        fixture.cleanup();
      }
    }

    // C. Edge-case bundle: sliver clipping, covered control, ambiguous, disabled, non-control, unmounted, secure secret hygiene
    {
      const secretValue = 'TOP_SECRET_PASSCODE_987654';
      const edgeSrc = `
function App(){
  return h(RN.View,{style:{flex:1,backgroundColor:'#fff'}},
    h(RN.View,{testID:'sliver-box',collapsable:!1,style:{position:'absolute',left:16,top:20,width:160,height:54,overflow:'hidden',backgroundColor:'#eee'}},
      h(RN.Pressable,{testID:'sliver-btn',accessibilityRole:'button',accessibilityLabel:'Sliver CTA',onPress:function(){},style:{position:'absolute',left:0,top:48,width:160,height:48,backgroundColor:'#111'}},
        h(RN.Text,{style:{color:'#fff'}},'Sliver CTA'))),
    h(RN.Pressable,{testID:'covered-btn',accessibilityRole:'button',accessibilityLabel:'Covered CTA',onPress:function(){},style:{position:'absolute',left:16,top:100,width:180,height:48,backgroundColor:'#2563eb'}},
      h(RN.Text,{style:{color:'#fff'}},'Covered CTA')),
    h(RN.View,{testID:'sticky-footer',collapsable:!1,style:{position:'absolute',left:10,top:95,width:200,height:60,backgroundColor:'#fde68a'}},
      h(RN.Text,null,'Footer')),
    h(RN.Pressable,{testID:'dup-1',accessibilityRole:'button',accessibilityLabel:'Duplicate',onPress:function(){},style:{position:'absolute',left:16,top:180,width:140,height:44,backgroundColor:'#ddd'}},
      h(RN.Text,null,'Duplicate')),
    h(RN.Pressable,{testID:'dup-2',accessibilityRole:'button',accessibilityLabel:'Duplicate',onPress:function(){},style:{position:'absolute',left:170,top:180,width:140,height:44,backgroundColor:'#ddd'}},
      h(RN.Text,null,'Duplicate')),
    h(RN.Pressable,{testID:'disabled-btn',accessibilityRole:'button',accessibilityLabel:'Disabled CTA',accessibilityState:{disabled:!0},disabled:!0,onPress:function(){},style:{position:'absolute',left:16,top:250,width:180,height:44,backgroundColor:'#ccc'}},
      h(RN.Text,null,'Disabled CTA')),
    h(RN.Text,{testID:'plain-text',style:{position:'absolute',left:16,top:320,fontSize:16}},'Just text'),
    h(RN.TextInput,{testID:'secret-input',accessibilityLabel:'Passcode',secureTextEntry:!0,value:${JSON.stringify(secretValue)},style:{position:'absolute',left:16,top:370,width:200,height:44,borderWidth:1}})
  );
}`;
      const appJs = join(work, 'edge.js');
      const appHbc = join(work, 'edge.hbc');
      writeFileSync(appJs, buildEdgeCaseBundle(rn, platform, edgeSrc));
      packBundle(rn, platform, appJs, appHbc);

      const h = openHost(rn, platform, appHbc, {width: 375, height: 667, scale: 2, fontScale: 1});
      try {
        await h.call('launch', {redactSecure: true});
        await h.call('advance', {ms: 200});

        const results = await checkReachability([
          {selector: 'id:sliver-btn', maxScrolls: 2, allowDisabled: false},
          {selector: 'id:covered-btn', maxScrolls: 2, allowDisabled: false},
          {selector: 'Duplicate', maxScrolls: 2, allowDisabled: false},
          {selector: 'id:disabled-btn', maxScrolls: 2, allowDisabled: false},
          {selector: 'id:disabled-btn', maxScrolls: 0, allowDisabled: true},
          {selector: 'id:plain-text', maxScrolls: 0, allowDisabled: false},
          {selector: 'id:does-not-exist', maxScrolls: 0, allowDisabled: false},
        ], h.call);

        const [sliver, covered, dup, disabledFail, disabledOk, nonControl, unmounted] = results;

        assert.equal(sliver.ok, false);
        assert.equal(sliver.reason, 'clipped', `sliver got ${JSON.stringify(sliver)}`);
        assert.equal(sliver.diagnosis?.matches?.[0].clipping.clippingAncestor?.testId, 'sliver-box');

        assert.equal(covered.ok, false);
        assert.equal(covered.reason, 'covered', `covered got ${JSON.stringify(covered)}`);
        const coveringIds = JSON.stringify({
          v: covered.diagnosis?.matches?.[0].hitTest.coveringView,
          a: covered.diagnosis?.matches?.[0].hitTest.coveringAncestor,
        });
        assert.ok(coveringIds.includes('sticky-footer'), `expected sticky-footer in ${coveringIds}`);

        assert.equal(dup.ok, false);
        assert.equal(dup.reason, 'ambiguous');
        assert.equal(dup.diagnosis?.matchCount, 2);

        assert.equal(disabledFail.ok, false);
        assert.equal(disabledFail.reason, 'disabled');

        assert.equal(disabledOk.ok, true);
        assert.equal(disabledOk.via, 'initial');

        assert.equal(nonControl.ok, false);
        assert.equal(nonControl.reason, 'not-a-control');

        assert.equal(unmounted.ok, false);
        assert.equal(unmounted.reason, 'unmounted');
        assert.equal(unmounted.diagnosis?.mounted, false);

        // Verify diagnoseTarget never leaks secureTextEntry value
        const secretDiag = await h.call('diagnoseTarget', {testId: 'secret-input'});
        assert.equal(secretDiag.mounted, true);
        assert.equal(secretDiag.matchCount, 1);
        assert.equal(secretDiag.matches[0].identity.secure, true);
        assert.equal(secretDiag.matches[0].identity.text, undefined);
        assert.ok(!JSON.stringify(secretDiag).includes(secretValue), 'secret value leaked in diagnoseTarget!');
      } finally {
        await h.close();
      }
    }

    console.log(`ok  host integration tests (${platform})`);
  } finally {
    rmSync(work, {recursive: true, force: true});
  }
}

await runUnitTests();
await runHostTests();
