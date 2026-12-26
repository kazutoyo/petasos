// Bundles example/ with React Native's own Metro setup. usage: node bundle.js <entry> <out> <ios|android>. Run from the copy that scripts/test.sh makes.
require('../../../scripts/shared/babelRegister').registerForMonorepo?.();
const path = require('path');
process.chdir(path.join(__dirname, '..'));
const Metro = require('metro');
(async () => {
  const [entry, out, platform] = process.argv.slice(2);
  const config = await Metro.loadConfig({config: path.resolve('config/metro.config.js')});
  if (process.env.SCREENS_APP) {
    const screens = path.dirname(require.resolve('react-native-screens/package.json', {paths: [process.env.SCREENS_APP]}));
    const packages = {'react-native-screens': screens};
    for (const name of ['warn-once', 'react-freeze']) {
      packages[name] = path.dirname(require.resolve(name + '/package.json', {paths: [screens]}));
    }
    config.watchFolders.push(...Object.values(packages));
    config.resolver.extraNodeModules = packages;
    config.resolver.nodeModulesPaths = [path.join(config.projectRoot, 'node_modules')];
    config.maxWorkers = 2;
  }
  if (process.env.WORKLETS_APP) {
    const from = require('module').createRequire(path.join(process.env.WORKLETS_APP, 'package.json'));
    const reanimated = from.resolve('react-native-reanimated/package.json');
    const edge = require('module').createRequire(reanimated).resolve('react-native-is-edge-to-edge');
    const packages = {
      'react-native-reanimated': path.dirname(reanimated),
      'react-native-worklets': path.dirname(from.resolve('react-native-worklets/package.json')),
      'react-native-is-edge-to-edge': path.dirname(path.dirname(edge)),
    };
    if (process.env.GESTURES_APP) {
      packages['react-native-gesture-handler'] = path.dirname(from.resolve('react-native-gesture-handler/package.json'));
    }
    config.watchFolders.push(...Object.values(packages));
    config.resolver.extraNodeModules = packages;
    config.resolver.nodeModulesPaths = [path.join(config.projectRoot, 'node_modules')];
    config.transformer.babelTransformerPath = path.join(__dirname, 'transformer.js');
    config.maxWorkers = 2;
  }
  await Metro.runBuild(config, {entry: path.resolve(entry), platform, dev: false, minify: true, out});
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
