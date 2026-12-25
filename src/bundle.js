// usage: node bundle.js <entry.js relative to repo root> <out> <dev:true|false>
require('../../../scripts/shared/babelRegister').registerForMonorepo?.();
const path = require('path'), fs = require('fs');
process.chdir(path.join(__dirname, '..'));
const Metro = require('metro');
(async () => {
  const [entry, out, dev] = process.argv.slice(2);
  const config = await Metro.loadConfig({config: path.resolve('config/metro.config.js')});
  const t = Date.now();
  const r = await Metro.runBuild(config, {entry: path.resolve('../..', entry), platform: 'android', dev: dev === 'true', minify: dev !== 'true', out});
  console.log('bundled', Date.now() - t, 'ms', fs.readdirSync(path.dirname(out)));
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
