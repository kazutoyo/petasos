import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const app = import.meta.dirname;
const root = resolve(app, '../../..');
const rn = resolve(root, process.env.PETASOS_RN || '.rn');
const dir = mkdtempSync(join(tmpdir(), 'petasos-regression-'));
const run = (file, args) => execFileSync(join(root, file), args, {cwd: root, stdio: 'inherit'});

// Downloaded hosts ship Metro's output without Metro. Reuse the example's React and
// React Native modules while compiling the current checkout's JSX on every run.
function attach(source, code) {
  const entry = source.match(/AppRegistry\.registerComponent\('main'[\s\S]*?\),0,\[([^\]]+)\]\);/);
  const component = entry?.[1].split(',')[3];
  const deps = source.match(new RegExp('\\),' + component + ',\\[([^\\]]+)\\]\\);'))?.[1].split(',');
  if (!deps?.[2]) throw Error('Cannot locate React and React Native in the example bundle');
  return source + `
(function() {
  const exports = {};
  const modules = {'react': __r(${deps[1]}), 'react-native': __r(${deps[2]})};
  function require(name) { return modules[name]; }
  ${code}
  modules['react-native'].AppRegistry.registerComponent('regression', () => exports.default);
})();
`;
}

try {
  const prebuilt = existsSync(join(rn, 'prebuilt.json'));
  if (prebuilt) run('node_modules/.bin/tsc', ['--ignoreConfig', '--allowJs', '--noCheck', '--jsx', 'react',
    '--module', 'commonjs', '--target', 'es2020', '--outDir', dir, join(app, 'App.js')]);
  for (const platform of ['ios', 'android']) {
    const js = join(dir, platform + '.js');
    if (prebuilt) {
      const example = readFileSync(join(rn, 'bundles', 'index-' + platform + '.js'), 'utf8');
      writeFileSync(js, attach(example, readFileSync(join(dir, 'App.js'), 'utf8')));
    } else {
      run('scripts/bundle.sh', ['adapters/e2e/regression/index.js', platform, js]);
    }
    execFileSync(process.execPath, ['src/pack.mjs', platform, js, join(dir, platform + '.hbc'), '--modules=core'],
      {cwd: root, stdio: 'inherit'});
  }
  execFileSync(join(root, 'node_modules/.bin/e2e'), ['run', ...process.argv.slice(2)], {
    cwd: app, stdio: 'inherit',
    env: {...process.env, REGRESSION_DIR: dir, PETASOS_RN: rn, E2E_TELEMETRY_DISABLED: '1',
      PETASOS_TESTER: resolve(root, process.env.PETASOS_TESTER || join(rn, 'private/react-native-fantom/build/tester-opt/fantom_tester'))},
  });
} finally {
  rmSync(dir, {recursive: true, force: true});
}
