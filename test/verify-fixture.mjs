// Reusable temporary Petasos project factory for verify/fontScale integration tests.
// Patches the prebuilt host bundle's `main` registration with a real React Native layout whose
// height grows via host text scaling (default allowFontScaling: true).
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const repoRoot = resolve(import.meta.dirname, '..');

export const VERIFY_FIXTURE_DEFAULTS = Object.freeze({
  testId: 'add',
  label: 'Add to bag',
  contentTestId: 'content',
  bodyTestId: 'body',
  statusTestId: 'status',
  metaTestId: 'font-scale-meta',
  containerHeight: 420,
});

export const VERIFY_FIXTURE_VARIANTS = Object.freeze(['clipped', 'fixed']);

/** @returns {string} */
export function defaultRnDir() {
  return process.env.PETASOS_RN ?? join(repoRoot, '.rn');
}

/** @param {string} rn @param {'ios' | 'android'} platform @returns {string | undefined} */
function resolveBaseBundle(rn, platform) {
  const candidates = [
    join(rn, `private/react-native-fantom/petasos-${platform}/app.js`),
    join(rn, `bundles/index-${platform}.js`),
  ];
  return candidates.find(existsSync);
}

/** @param {string} [rn] @returns {Array<'ios' | 'android'>} */
export function availableFixturePlatforms(rn = defaultRnDir()) {
  return /** @type {Array<'ios' | 'android'>} */ (['ios', 'android'].filter(p => Boolean(resolveBaseBundle(rn, p))));
}

function buildFixtureModule({variant, containerHeight}, reactId, reactNativeId) {
  const D = VERIFY_FIXTURE_DEFAULTS;
  const containerExpr = variant === 'fixed'
    ? `h(RN.ScrollView,{testID:${JSON.stringify(D.contentTestId)},style:{height:${containerHeight},flexGrow:0,flexShrink:0,backgroundColor:'#f8fafc'},contentContainerStyle:{padding:16}},content,button)`
    : `h(RN.View,{testID:${JSON.stringify(D.contentTestId)},collapsable:!1,style:{height:${containerHeight},overflow:'hidden',backgroundColor:'#f8fafc',padding:16}},content,button)`;
  return `
__d((function(g,r,i,a,m,e,d){Object.defineProperty(e,"__esModule",{value:!0});
var React=r(d[0]),RN=r(d[1]),h=React.createElement;
function App(){
  var countState=React.useState(0),count=countState[0],setCount=countState[1];
  var bodyHeightState=React.useState(0),bodyHeight=bodyHeightState[0],setBodyHeight=bodyHeightState[1];
  var header=h(RN.View,{style:{marginBottom:12}},
    h(RN.Text,{testID:${JSON.stringify(D.metaTestId)},style:{fontSize:12,color:'#6b7280',marginBottom:4}},'fontScale='+RN.PixelRatio.getFontScale()+' window='+RN.Dimensions.get('window').fontScale+' bodyH='+Math.round(bodyHeight)),
    h(RN.Text,{testID:${JSON.stringify(D.statusTestId)},style:{fontSize:14,fontWeight:'600',color:'#111827'}},'Bag count: '+count)
  );
  var content=h(RN.View,{
    testID:${JSON.stringify(D.bodyTestId)},
    collapsable:!1,
    onLayout:function(event){
      var next=event.nativeEvent.layout.height;
      setBodyHeight(function(prev){return Math.abs(prev-next)>0.5?next:prev});
    }
  },
    h(RN.Text,{testID:'title',style:{fontSize:22,fontWeight:'700',color:'#111827',marginBottom:8}},'Canvas Tote Bag'),
    h(RN.Text,{style:{fontSize:16,color:'#374151',marginBottom:10}},'Heavyweight cotton tote built for daily commuting, laptops, and weekend errands.'),
    h(RN.Text,{style:{fontSize:16,color:'#374151',marginBottom:10}},'Reinforced shoulder straps, interior zip pocket, and water-resistant base lining.'),
    h(RN.Text,{style:{fontSize:16,color:'#374151',marginBottom:10}},'Machine washable in cold water. Dimensions: 38 cm wide by 42 cm tall by 12 cm deep.'),
    h(RN.Text,{style:{fontSize:16,color:'#374151',marginBottom:12}},'Ships flat in recycled packaging with a two-year hardware repair guarantee.')
  );
  var button=h(RN.Pressable,{
    testID:${JSON.stringify(D.testId)},
    accessibilityRole:'button',
    accessibilityLabel:${JSON.stringify(D.label)},
    onPress:function(){setCount(function(c){return c+1})},
    style:{paddingVertical:12,paddingHorizontal:16,backgroundColor:'#111827',alignItems:'center',justifyContent:'center',borderRadius:8}
  },h(RN.Text,{style:{color:'#ffffff',fontSize:16,fontWeight:'600'}},${JSON.stringify(D.label)}));
  return h(RN.View,{style:{flex:1,backgroundColor:'#ffffff',paddingTop:48,paddingHorizontal:16}},header,${containerExpr});
}
e.default=App;
}),900,[${reactId},${reactNativeId}]);
`;
}

function patchBaseBundle(baseBundle, options) {
  const registration = "t.AppRegistry.registerComponent('main',(()=>n.default))";
  if (!baseBundle.includes(registration)) {
    throw new Error('The host bundle does not have the expected main registration');
  }
  const moduleIds = id => {
    const match = new RegExp(`\\),${id},\\[([^\\]]+)\\]\\);`).exec(baseBundle);
    return match?.[1].split(',').map(Number);
  };
  const rootDeps = moduleIds(0);
  const appDeps = rootDeps && moduleIds(rootDeps[3]);
  if (!appDeps) throw new Error('Could not read the host bundle React/RN module dependencies');
  const [reactId, reactNativeId] = [appDeps[1], appDeps[2]];
  const patched = baseBundle
    .replace(registration, "t.AppRegistry.registerComponent('main',(()=>r(900).default))")
    .replace(/\n__r\(0\);\s*$/, '\n' + buildFixtureModule(options, reactId, reactNativeId) + '\n__r(0);\n');
  if (patched === baseBundle || !patched.includes(`),900,[${reactId},${reactNativeId}])`)) {
    throw new Error('Could not install the verify fixture module into the host bundle');
  }
  return patched;
}

/**
 * Create a temporary Petasos project with a real React Native `fontScale`-sensitive layout.
 * Font scaling is controlled solely by the host via `deviceArgs` (`--device`).
 *
 * @param {{
 *   platform?: 'ios' | 'android',
 *   platforms?: Array<'ios' | 'android'>,
 *   variant?: 'clipped' | 'fixed',
 *   fontScale?: number,
 *   containerHeight?: number,
 *   rn?: string,
 *   tempPrefix?: string,
 * }} [options]
 */
export function createVerifyFixture(options = {}) {
  const {
    platform,
    platforms: requestedPlatforms,
    variant = 'clipped',
    fontScale,
    containerHeight = VERIFY_FIXTURE_DEFAULTS.containerHeight,
    rn = defaultRnDir(),
    tempPrefix = 'petasos-verify-fixture-',
  } = options;

  if (!VERIFY_FIXTURE_VARIANTS.includes(variant)) {
    throw new Error(`Unknown verify fixture variant ${JSON.stringify(variant)}. Expected one of: ${VERIFY_FIXTURE_VARIANTS.join(', ')}`);
  }
  if (fontScale !== undefined && (typeof fontScale !== 'number' || !Number.isFinite(fontScale) || fontScale <= 0)) {
    throw new Error(`fontScale must be a positive finite number, got ${JSON.stringify(fontScale)}`);
  }
  if (typeof containerHeight !== 'number' || !Number.isFinite(containerHeight) || containerHeight <= 0) {
    throw new Error(`containerHeight must be a positive finite number, got ${JSON.stringify(containerHeight)}`);
  }

  const platforms = requestedPlatforms ?? (platform ? [platform] : availableFixturePlatforms(rn));
  if (!platforms.length) {
    throw new Error(`No base bundles found under ${rn} (checked private/react-native-fantom/petasos-{ios,android}/app.js and bundles/index-{ios,android}.js)`);
  }
  for (const p of platforms) {
    if (p !== 'ios' && p !== 'android') {
      throw new Error(`Unsupported platform ${JSON.stringify(p)}. Expected 'ios' or 'android'.`);
    }
  }

  const dir = mkdtempSync(join(tmpdir(), tempPrefix));
  const projectDir = join(dir, 'petasos');
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    rmSync(dir, {recursive: true, force: true});
  };

  try {
    mkdirSync(projectDir, {recursive: true});

    /** @type {Partial<Record<'ios' | 'android', string>>} */
    const bundles = {};
    for (const p of platforms) {
      const basePath = resolveBaseBundle(rn, p);
      if (!basePath) {
        throw new Error(`Missing base bundle for ${p} under ${rn} (checked private/react-native-fantom/petasos-${p}/app.js and bundles/index-${p}.js)`);
      }
      const outPath = join(dir, `app-${p}.js`);
      writeFileSync(outPath, patchBaseBundle(readFileSync(basePath, 'utf8'), {variant, containerHeight}));
      bundles[p] = outPath;
    }

    const bundleSh = join(projectDir, 'bundle.sh');
    writeFileSync(bundleSh, '#!/bin/bash\nset -euo pipefail\ncp "$(dirname "$0")/../app-$1.js" "$2"\n');
    chmodSync(bundleSh, 0o755);
    writeFileSync(join(projectDir, 'mocks.js'), '');

    const device = fontScale !== undefined ? {fontScale} : undefined;
    const deviceArgs = device ? ['--device', JSON.stringify(device)] : [];

    return {
      dir,
      projectDir,
      platforms: [...platforms],
      bundles,
      variant,
      fontScale,
      containerHeight,
      rn,
      targets: {
        add: VERIFY_FIXTURE_DEFAULTS.testId,
        addLabel: VERIFY_FIXTURE_DEFAULTS.label,
        content: VERIFY_FIXTURE_DEFAULTS.contentTestId,
        body: VERIFY_FIXTURE_DEFAULTS.bodyTestId,
        status: VERIFY_FIXTURE_DEFAULTS.statusTestId,
        meta: VERIFY_FIXTURE_DEFAULTS.metaTestId,
      },
      device,
      deviceArgs,
      env: {...process.env, PETASOS_RN: rn},
      cleanup,
      [Symbol.dispose]: cleanup,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
