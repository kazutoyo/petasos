// Bundles example/ with React Native's own Metro setup. usage: node bundle.js <entry> <out> <ios|android>. Run from the copy that scripts/test.sh makes.
require('../../../scripts/shared/babelRegister').registerForMonorepo?.();
const path = require('path');
process.chdir(path.join(__dirname, '..'));
const Metro = require('metro');
(async () => {
  const [entry, out, platform] = process.argv.slice(2);
  const config = await Metro.loadConfig({config: path.resolve('config/metro.config.js')});
  await Metro.runBuild(config, {entry: path.resolve(entry), platform, dev: false, minify: true, out});
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
