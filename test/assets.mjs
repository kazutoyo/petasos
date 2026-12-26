// Draws an image and a font that come with the app, and an image that is missing. usage: node test/assets.mjs
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';

const rn = resolve(process.env.PETASOS_RN ?? '.rn'), fantom = join(rn, 'private/react-native-fantom');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const dir = mkdtempSync(join(fantom, 'assets-')), files = join(dir, 'files');
try {
  mkdirSync(join(files, 'fonts'), {recursive: true}); mkdirSync(join(files, 'images'));
  copyFileSync(join(rn, 'node_modules/dejavu-fonts-ttf/ttf/DejaVuSansMono.ttf'), join(files, 'fonts/app.ttf'));
  copyFileSync('src/bundle.js', join(dir, 'bundle.js'));
  copyFileSync('test/assets-app.js', join(dir, 'index.js'));
  for (const platform of ['ios', 'android']) {
    writeFileSync(join(files, 'images/dot.png'), png);
    const js = join(dir, `${platform}.js`);
    execFileSync('node', [join(dir, 'bundle.js'), join(basename(dir), 'index.js'), js, platform], {stdio: 'pipe'});
    const run = (...flags) => {
      const hbc = js.replace('.js', '.hbc');
      execFileSync('node', ['src/pack.mjs', platform, js, hbc, ...flags], {stdio: 'pipe'});
      const shot = join(dir, 'shot.png');
      const input = [['launch'], ['observe'], ['screenshot', shot]].map(([name, arg]) => `$$petasos("${name}", ${JSON.stringify(arg)})`).map(c => c.length + '\n' + c).join('');
      const {stdout, stderr} = spawnSync(join(fantom, 'build/tester-opt/fantom_tester'), ['--bundlePath', hbc, '--interactive', '--minLogLevel', 'error'], {encoding: 'utf8', input, maxBuffer: 1 << 26});
      const replies = stdout.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l)).filter(m => m.type === 'lc');
      assert.equal(replies.length, 3, stderr.slice(-800));
      for (const m of replies) assert.ok(m.ok, m.error);
      const width = Object.fromEntries(replies[1].value.root.children.map(n => [n.testId, n.rect.width]));
      // Intl formats as on a device in English, whatever the Mac's own language is.
      assert.equal(replies[1].value.root.children.find(n => n.testId === 'intl').text, 'Dec 11 1,234.5');
      return {width, picture: readFileSync(shot, 'base64')};
    };
    const without = run(), withFiles = run('--assets=' + files);
    assert.equal(without.width.app, without.width.system);
    assert.notEqual(withFiles.width.app, withFiles.width.system);
    assert.equal(withFiles.width.system, without.width.system);
    writeFileSync(join(files, 'images/dot.png'), 'not a picture');
    assert.notEqual(withFiles.picture, run('--assets=' + files).picture);
    console.log(`${platform}: ok`);
  }
} finally { rmSync(dir, {recursive: true, force: true}); }
