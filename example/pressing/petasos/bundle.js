const Metro = require('metro');
const {getDefaultConfig} = require('@react-native/metro-config');

async function bundle() {
  const [platform, out] = process.argv.slice(2);
  const config = getDefaultConfig(process.cwd());
  config.watchFolders = [process.cwd()];
  await Metro.runBuild(config, {entry: 'index.js', platform, dev: false, minify: false, out});
}

bundle().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
