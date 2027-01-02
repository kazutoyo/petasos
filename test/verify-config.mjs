// Unit tests for src/verify-config.mts (no compiled host required).
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {loadVerifyConfig, parseSelector, parseVerifyArgs, resolveVerifyPlan, VerifyUsageError} from '../src/verify-config.mts';

/** @param {unknown} err @param {string} [code] */
function assertUsageError(err, code) {
  assert.ok(err instanceof VerifyUsageError, `Expected VerifyUsageError, got ${err}`);
  assert.equal(err.exitCode, 2);
  if (code) assert.equal(err.code, code);
}

// 1. parseSelector
assert.deepEqual(parseSelector('id:add-to-bag'), {testId: 'add-to-bag'});
assert.deepEqual(parseSelector('#add-to-bag'), {testId: 'add-to-bag'});
assert.deepEqual(parseSelector('label:Add to bag'), {label: 'Add to bag'});
assert.deepEqual(parseSelector('label:--literal'), {label: '--literal'});
assert.deepEqual(parseSelector('label:@e1'), {label: '@e1'});
assert.deepEqual(parseSelector('role:button/Add to bag'), {role: 'button', label: 'Add to bag'});
assert.deepEqual(parseSelector('role:button/Price / Tax'), {role: 'button', label: 'Price / Tax'});
assert.deepEqual(parseSelector('role:button'), {role: 'button'});
assert.deepEqual(parseSelector('Add to bag'), {any: 'Add to bag'});
assert.deepEqual(parseSelector('  Add to bag  '), {any: 'Add to bag'});

for (const bad of ['@e1', '@e42', '@E3', '', '   ', 'id:', '#', 'label:', 'role:', 'role:/Save', 'role:button/']) {
  assert.throws(() => parseSelector(bad), err => {
    assertUsageError(err, 'INVALID_SELECTOR');
    return true;
  }, `Expected parseSelector(${JSON.stringify(bad)}) to throw`);
}
assert.throws(() => parseSelector(/** @type {any} */ (123)), err => {
  assertUsageError(err, 'INVALID_SELECTOR');
  return true;
});

// 2. parseVerifyArgs
{
  const parsed = parseVerifyArgs([
    'myapp://product/42',
    '--device', 'iphone-se,pixel-9',
    '--device', '{"platform":"ios","width":390,"height":844,"model":"Custom Phone"}',
    '--font-scale', '1,2',
    '--font-scale=1.5',
    '--reachable', 'id:add-to-bag',
    '--reachable=label:--weird',
    '--scroll-container', 'id:product-scroll',
    '--max-scrolls', '0',
    '--settle-ms', '500',
    '--timeout', '5000',
    '--concurrency', '2',
    '--color-scheme', 'dark',
    '--clock', '2026-06-01T12:00:00Z',
    '--initial-props', '{"tab":"sale"}',
    '--modules', 'core',
    '--allow-mismatch',
    '--artifacts-dir', 'out/verify',
    '--json',
  ]);
  assert.equal(parsed.link, 'myapp://product/42');
  assert.deepEqual(parsed.devices, [
    'iphone-se',
    'pixel-9',
    '{"platform":"ios","width":390,"height":844,"model":"Custom Phone"}',
  ]);
  assert.deepEqual(parsed.fontScales, ['1', '2', '1.5']);
  assert.deepEqual(parsed.reachable, ['id:add-to-bag', 'label:--weird']);
  assert.equal(parsed.scrollContainer, 'id:product-scroll');
  assert.equal(parsed.maxScrolls, '0');
  assert.equal(parsed.settleMs, '500');
  assert.equal(parsed.timeout, '5000');
  assert.equal(parsed.concurrency, '2');
  assert.equal(parsed.colorScheme, 'dark');
  assert.equal(parsed.clock, '2026-06-01T12:00:00Z');
  assert.equal(parsed.initialProps, '{"tab":"sale"}');
  assert.equal(parsed.modules, 'core');
  assert.equal(parsed.allowMismatch, true);
  assert.equal(parsed.artifactsDir, 'out/verify');
  assert.equal(parsed.json, true);
}

for (const [args, code] of [
  [['--unknown-flag'], 'UNKNOWN_OPTION'],
  [['--json=true'], 'INVALID_USAGE'],
  [['--timeout'], 'MISSING_VALUE'],
  [['--device'], 'MISSING_VALUE'],
  [['--font-scale', ' , '], 'MISSING_VALUE'],
  [['--timeout', '1000', '--timeout', '2000'], 'DUPLICATE_OPTION'],
  [['myapp://a', 'myapp://b'], 'INVALID_USAGE'],
]) {
  assert.throws(() => parseVerifyArgs(args), err => {
    assertUsageError(err, code);
    return true;
  }, `Expected parseVerifyArgs(${JSON.stringify(args)}) to fail with ${code}`);
}

// Create temp app fixture with petasos/
const root = mkdtempSync(join(tmpdir(), 'petasos-verify-config-'));
const appDir = join(root, 'app');
const petasosDir = join(appDir, 'petasos');
const flowsDir = join(petasosDir, 'flows');
mkdirSync(flowsDir, {recursive: true});
writeFileSync(join(petasosDir, 'bundle.sh'), '#!/bin/sh\n');
writeFileSync(join(petasosDir, 'mocks.js'), '// mocks\n');

const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
const setPlatform = value => Object.defineProperty(process, 'platform', {value, configurable: true});

try {
  // 3. Basic resolveVerifyPlan defaults and VerifyPlan shape
  {
    const plan = await resolveVerifyPlan(['--reachable', 'id:add-to-bag', '--json'], appDir);
    assert.equal(plan.project, resolve(petasosDir));
    assert.equal(plan.json, true);
    assert.equal(plan.allowMismatch, false);
    assert.equal(plan.concurrency, 1);
    assert.equal(plan.timeoutMs, 30000);
    assert.equal(plan.settleMs, 3000);
    assert.equal(plan.maxScrolls, 12);
    assert.equal(plan.artifactsDefault, true);
    assert.ok(plan.artifactsDir.startsWith(resolve(petasosDir, 'build', 'verify')));
    assert.equal(existsSync(plan.artifactsDir), false, 'resolveVerifyPlan must have no filesystem side effects');
    assert.deepEqual(plan.matrix.fontScales, [1, 2]);
    assert.deepEqual(plan.checks, [{selector: 'id:add-to-bag', maxScrolls: 12, allowDisabled: false}]);
    assert.deepEqual(plan.secrets, {});
    assert.deepEqual(plan.diagnostics, []);
    assert.deepEqual(plan.failOn, []);
    assert.ok(plan.cases.length > 0);
    for (const c of plan.cases) {
      assert.equal(c.platform, c.env.platform);
      assert.equal(c.device.fontScale, c.env.fontScale);
      assert.equal(c.device.colorScheme, c.env.colorScheme);
      assert.equal(typeof c.env.width, 'number');
      assert.equal(typeof c.env.height, 'number');
      assert.equal(typeof c.env.scale, 'number');
      assert.ok(c.env.insets && typeof c.env.insets.top === 'number');
      assert.equal(typeof c.env.osName, 'string');
      assert.equal(typeof c.env.brand, 'string');
    }
  }

  // 4. Relative cwd resolves project & artifactsDir to absolute paths
  {
    const origCwd = process.cwd();
    const realRoot = realpathSync(root);
    process.chdir(root);
    try {
      const plan = await resolveVerifyPlan(['--artifacts-dir', 'custom-out'], 'app');
      assert.equal(plan.project, realpathSync(petasosDir));
      assert.equal(plan.artifactsDir, resolve(realRoot, 'app', 'custom-out'));
      assert.equal(plan.artifactsDefault, false);
    } finally {
      process.chdir(origCwd);
    }
  }

  // 5. Custom JSON device override merges full DeviceProfile & disambiguates duplicate IDs
  {
    const plan = await resolveVerifyPlan([
      '--device', '{"platform":"ios","width":390,"height":844,"model":"Phone X","colorScheme":"dark"}',
      '--device', '{"platform":"ios","width":320,"height":568,"model":"Phone X"}',
      '--font-scale', '1,2,1',
    ], appDir);
    assert.deepEqual(plan.matrix.fontScales, [1, 2]);
    assert.equal(plan.cases.length, 4);
    assert.deepEqual(plan.cases.map(c => c.id), ['phone-x@1x', 'phone-x@2x', 'phone-x@1x-2', 'phone-x@2x-2']);
    assert.equal(plan.cases[0].device.colorScheme, 'dark');
    assert.equal(plan.cases[0].env.osName, 'iOS');
    assert.equal(plan.cases[0].env.width, 390);
    assert.equal(plan.cases[0].env.insets.top, 62);
  }

  // 6. Config loading + CLI precedence + relative flow resolution
  {
    const flowFile = join(flowsDir, 'open-product.flow.json');
    writeFileSync(flowFile, JSON.stringify({
      version: 1,
      steps: [
        ['fill', '--id', 'passcode', '--value', '${PETASOS_SECRET_VERIFY_TEST}'],
        ['press', '--id', 'submit'],
        ['screenshot', 'after-submit.png'],
      ],
    }));
    const configPath = join(petasosDir, 'verify.json');
    writeFileSync(configPath, JSON.stringify({
      version: 1,
      link: 'myapp://product/42',
      devices: ['iphone-se', 'pixel-9'],
      fontScales: [1, 2],
      colorScheme: 'light',
      clock: '2026-06-01T12:00:00Z',
      initialProps: {sku: '42'},
      flow: 'flows/open-product.flow.json',
      settleMs: 1500,
      timeoutMs: 15000,
      maxScrolls: 10,
      checks: {
        reachable: [
          'id:add-to-bag',
          {
            selector: 'Add to bag',
            scrollContainer: 'id:product-scroll',
            maxScrolls: 15,
            allowDisabled: true,
          },
        ],
      },
      diagnostics: [],
      failOn: [],
    }));

    const loaded = loadVerifyConfig(configPath, root);
    assert.equal(loaded.flow, resolve(flowFile));

    process.env.PETASOS_SECRET_VERIFY_TEST = 'super-secret-value-999';
    try {
      const plan = await resolveVerifyPlan(['--config', 'petasos/verify.json'], appDir);
      assert.equal(plan.configPath, resolve(configPath));
      assert.equal(plan.link, 'myapp://product/42');
      assert.equal(plan.flowPath, resolve(flowFile));
      assert.deepEqual(plan.secrets, {PETASOS_SECRET_VERIFY_TEST: 'super-secret-value-999'});
      assert.equal(plan.settleMs, 1500);
      assert.equal(plan.timeoutMs, 15000);
      assert.equal(plan.maxScrolls, 10);
      assert.equal(plan.colorScheme, 'light');
      assert.equal(plan.clock, '2026-06-01T12:00:00Z');
      assert.deepEqual(plan.initialProps, {sku: '42'});
      assert.deepEqual(plan.checks, [
        {selector: 'id:add-to-bag', maxScrolls: 10, allowDisabled: false},
        {selector: 'Add to bag', scrollContainer: 'id:product-scroll', maxScrolls: 15, allowDisabled: true},
      ]);

      // CLI overrides config
      const overridden = await resolveVerifyPlan([
        '--config', 'petasos/verify.json',
        'myapp://product/99',
        '--device', 'pixel-9',
        '--font-scale', '1.5',
        '--color-scheme', 'dark',
        '--reachable', 'id:checkout',
        '--max-scrolls', '4',
        '--settle-ms', '0',
        '--timeout', '2000',
        '--concurrency', '3',
      ], appDir);
      assert.equal(overridden.link, 'myapp://product/99');
      assert.deepEqual(overridden.matrix, {devices: ['pixel-9'], fontScales: [1.5]});
      assert.equal(overridden.colorScheme, 'dark');
      assert.equal(overridden.cases[0].device.colorScheme, 'dark');
      assert.deepEqual(overridden.checks, [{selector: 'id:checkout', maxScrolls: 4, allowDisabled: false}]);
      assert.equal(overridden.settleMs, 0);
      assert.equal(overridden.timeoutMs, 2000);
      assert.equal(overridden.concurrency, 3);
      assert.equal(overridden.flowPath, resolve(flowFile));
    } finally {
      delete process.env.PETASOS_SECRET_VERIFY_TEST;
    }

    // Missing referenced secret fails with exit code 2
    await assert.rejects(
      () => resolveVerifyPlan(['--config', 'petasos/verify.json'], appDir),
      err => {
        assertUsageError(err, 'INVALID_FLOW');
        assert.match(err.message, /PETASOS_SECRET_VERIFY_TEST/);
        return true;
      },
    );
  }

  // 7. Rejections: bad config, selectors, bounds, matrix caps, diagnostics, links, missing project
  {
    const badConfigs = [
      [{version: 2}, 'version'],
      [{version: 1, extraKey: true}, 'Unknown key'],
      [{version: 1, checks: {unknown: []}}, 'Unknown key'],
      [{version: 1, checks: {reachable: [{selector: 'id:a', bogus: 1}]}}, 'Unknown key'],
      [{version: 1, checks: {reachable: ['@e1']}}, 'Ephemeral ref'],
      [{version: 1, checks: {reachable: [{selector: 'id:a', allowDisabled: 'yes'}]}}, 'boolean'],
      [{version: 1, devices: []}, 'non-empty'],
      [{version: 1, fontScales: [0.2]}, 'fontScale'],
      [{version: 1, fontScales: ['2']}, 'numbers'],
      [{version: 1, initialProps: [1, 2]}, 'JSON object'],
      [{version: 1, colorScheme: 'sepia'}, 'light'],
      [{version: 1, clock: 'not-a-date'}, 'Invalid clock'],
      [{version: 1, diagnostics: ['clipping']}, 'UNSUPPORTED'],
    ];
    for (const [idx, [cfg]] of badConfigs.entries()) {
      const p = join(root, `bad-${idx}.json`);
      writeFileSync(p, JSON.stringify(cfg));
      await assert.rejects(
        () => resolveVerifyPlan(['--config', p], appDir),
        err => {
          assertUsageError(err);
          return true;
        },
        `Expected bad config #${idx} (${JSON.stringify(cfg)}) to fail`,
      );
    }

    const cliRejects = [
      [['--reachable', '@e1'], 'INVALID_SELECTOR'],
      [['--scroll-container', '@e2'], 'INVALID_SELECTOR'],
      [['--font-scale', '0.4'], 'INVALID_FONT_SCALE'],
      [['--font-scale', '4.1'], 'INVALID_FONT_SCALE'],
      [['--font-scale', '200'], 'INVALID_FONT_SCALE'],
      [['--font-scale', 'abc'], 'INVALID_FONT_SCALE'],
      [['--device', 'nokia-3310'], 'INVALID_DEVICE'],
      [['--device', '{"width":390,"height":844}'], 'INVALID_DEVICE'],
      [['--device', '{"platform":"ios","fontScale":9}'], 'INVALID_FONT_SCALE'],
      [['--max-scrolls', '-1'], 'INVALID_VALUE'],
      [['--max-scrolls', '51'], 'INVALID_VALUE'],
      [['--settle-ms', '-1'], 'INVALID_VALUE'],
      [['--settle-ms', '30001'], 'INVALID_VALUE'],
      [['--timeout', '999'], 'INVALID_VALUE'],
      [['--timeout', '120001'], 'INVALID_VALUE'],
      [['--concurrency', '0'], 'INVALID_VALUE'],
      [['--concurrency', '5'], 'INVALID_VALUE'],
      [['--color-scheme', 'blue'], 'INVALID_VALUE'],
      [['--initial-props', '[]'], 'INVALID_VALUE'],
      [['--initial-props', '{bad'], 'INVALID_VALUE'],
      [['--clock', 'tomorrow'], 'INVALID_VALUE'],
      [['not-a-uri'], 'INVALID_LINK'],
      [['https://user:secret@example.com/path'], 'INVALID_LINK'],
      [['--diagnostics', 'clipping'], 'UNSUPPORTED_DIAGNOSTIC'],
      [['--fail-on', 'overlap'], 'UNSUPPORTED_DIAGNOSTIC'],
      [['--diagnostics', 'bogus'], 'INVALID_DIAGNOSTIC'],
      [['--diagnostics', ''], undefined], // handled below as valid
    ];
    for (const [args, code] of cliRejects) {
      if (code === undefined) {
        const plan = await resolveVerifyPlan(args, appDir);
        assert.deepEqual(plan.diagnostics, []);
        continue;
      }
      await assert.rejects(
        () => resolveVerifyPlan(args, appDir),
        err => {
          assertUsageError(err, code);
          return true;
        },
        `Expected args ${JSON.stringify(args)} to fail with ${code}`,
      );
    }

    // Matrix size cap: 5 devices x 7 font scales = 35 > 32
    await assert.rejects(
      () => resolveVerifyPlan([
        '--device', 'iphone-17,iphone-se,ipad-pro,pixel-9,pixel-tablet',
        '--font-scale', '0.5,0.75,1,1.25,1.5,2,3',
      ], appDir),
      err => {
        assertUsageError(err, 'MATRIX_TOO_LARGE');
        return true;
      },
    );

    // Too many checks
    const manyChecks = Array.from({length: 51}, (_, i) => ['--reachable', `id:item-${i}`]).flat();
    await assert.rejects(
      () => resolveVerifyPlan(manyChecks, appDir),
      err => {
        assertUsageError(err, 'TOO_MANY_CHECKS');
        return true;
      },
    );

    // Missing petasos project
    const emptyDir = join(root, 'empty-app');
    mkdirSync(emptyDir, {recursive: true});
    await assert.rejects(
      () => resolveVerifyPlan([], emptyDir),
      err => {
        assertUsageError(err, 'MISSING_PROJECT');
        return true;
      },
    );
  }

  // 8. Malformed flows & screenshot path escape / secret leak prevention
  {
    const missingFlow = join(flowsDir, 'missing.flow.json');
    await assert.rejects(
      () => resolveVerifyPlan(['--flow', missingFlow], appDir),
      err => {
        assertUsageError(err, 'INVALID_FLOW');
        return true;
      },
    );

    const escapeRel = join(flowsDir, 'escape-rel.flow.json');
    writeFileSync(escapeRel, JSON.stringify({version: 1, steps: [['screenshot', '../outside.png']]}));
    await assert.rejects(
      () => resolveVerifyPlan(['--flow', escapeRel], appDir),
      err => {
        assertUsageError(err, 'INVALID_FLOW');
        assert.match(err.message, /escapes/);
        return true;
      },
    );

    const escapeAbs = join(flowsDir, 'escape-abs.flow.json');
    writeFileSync(escapeAbs, JSON.stringify({version: 1, steps: [['screenshot', '/tmp/outside.png']]}));
    await assert.rejects(
      () => resolveVerifyPlan(['--flow', escapeAbs], appDir),
      err => {
        assertUsageError(err, 'INVALID_FLOW');
        assert.match(err.message, /absolute path/);
        return true;
      },
    );

    const secretShot = join(flowsDir, 'secret-shot.flow.json');
    writeFileSync(secretShot, JSON.stringify({version: 1, steps: [['screenshot', '${PETASOS_SECRET_PATH}.png']]}));
    process.env.PETASOS_SECRET_PATH = 'top-secret-filename';
    try {
      await assert.rejects(
        () => resolveVerifyPlan(['--flow', secretShot], appDir),
        err => {
          assertUsageError(err, 'INVALID_FLOW');
          assert.ok(!err.message.includes('top-secret-filename'), 'secret must not leak in error');
          return true;
        },
      );
    } finally {
      delete process.env.PETASOS_SECRET_PATH;
    }

    const badStep = join(flowsDir, 'bad-step.flow.json');
    writeFileSync(badStep, JSON.stringify({version: 1, steps: [['press']]}));
    await assert.rejects(
      () => resolveVerifyPlan(['--flow', badStep], appDir),
      err => {
        assertUsageError(err, 'INVALID_FLOW');
        return true;
      },
    );

    const recursiveFlow = join(flowsDir, 'recursive.flow.json');
    writeFileSync(recursiveFlow, JSON.stringify({version: 1, steps: [['replay', 'other.json']]}));
    await assert.rejects(
      () => resolveVerifyPlan(['--flow', recursiveFlow], appDir),
      err => {
        assertUsageError(err, 'INVALID_FLOW');
        return true;
      },
    );
  }

  // 9. Linux platform defaults and iOS font warning
  {
    setPlatform('linux');
    const defaultLinux = await resolveVerifyPlan([], appDir);
    assert.deepEqual(defaultLinux.matrix.devices, ['pixel-9']);
    assert.deepEqual(defaultLinux.warnings, []);

    const iosOnLinux = await resolveVerifyPlan(['--device', 'iphone-se,iphone-17,pixel-9'], appDir);
    assert.equal(iosOnLinux.warnings.length, 1);
    assert.equal(iosOnLinux.warnings[0].code, 'ios-fonts-unavailable-on-linux');
  }

  console.log('verify-config unit tests passed');
} finally {
  if (origPlatform) Object.defineProperty(process, 'platform', origPlatform);
  rmSync(root, {recursive: true, force: true});
}
