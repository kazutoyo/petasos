// Draws an image and a font that come with the app, and an image that is missing. usage: node test/assets.mjs
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';
import {inflateSync} from 'node:zlib';

// The color at a point of the screen, in a PNG of 8-bit RGBA.
function pixel(file, x, y) {
  const wide = file.readUInt32BE(16), stride = wide * 4, data = [];
  assert.deepEqual([...file.subarray(24, 26)], [8, 6]);
  for (let at = 8; at < file.length; at += file.readUInt32BE(at) + 12) if (file.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(file.subarray(at + 8, at + 8 + file.readUInt32BE(at)));
  const raw = inflateSync(Buffer.concat(data)), scale = wide / 411;
  let above = Buffer.alloc(stride);
  for (let row = 0; ; row++) {
    const filter = raw[row * (stride + 1)], line = raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i < 4 ? 0 : line[i - 4], b = above[i], c = i < 4 ? 0 : above[i - 4], p = a + b - c;
      const nearest = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      line[i] += [0, a, b, (a + b) >> 1, nearest][filter];
    }
    if (row === Math.round(y * scale)) { const [r, g, b] = line.subarray(Math.round(x * scale) * 4); return r > 200 && g < 60 && b < 60 ? 'red' : b > 200 && r < 60 && g < 60 ? 'blue' : `${r},${g},${b}`; }
    above = line;
  }
}

const rn = resolve(process.env.PETASOS_RN ?? '.rn'), fantom = join(rn, 'private/react-native-fantom');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
// 16 by 8 pixels, red on the left and blue on the right. The JPEG asks to be turned to the right, so its red half is at the top.
const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAIABADAREAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAABwj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAACQf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdEMKmAjjB0f/Z';
const webp = 'UklGRiYAAABXRUJQVlA4TBkAAAAvD8ABAA8Q87//8x8OxILJ/KU7U4jof+QAAA==';
const dir = mkdtempSync(join(fantom, 'assets-')), files = join(dir, 'files');
try {
  mkdirSync(join(files, 'fonts'), {recursive: true}); mkdirSync(join(files, 'images'));
  copyFileSync(join(rn, 'node_modules/dejavu-fonts-ttf/ttf/DejaVuSansMono.ttf'), join(files, 'fonts/app.ttf'));
  copyFileSync('src/bundle.js', join(dir, 'bundle.js'));
  copyFileSync('test/assets-app.js', join(dir, 'index.js'));
  for (const platform of ['ios', 'android']) {
    writeFileSync(join(files, 'images/dot.png'), png);
    writeFileSync(join(files, 'images/turned.jpg'), Buffer.from(jpeg, 'base64'));
    writeFileSync(join(files, 'images/flat.webp'), Buffer.from(webp, 'base64'));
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
      const sizes = replies[1].value.root.children.find(n => n.testId === 'sizes').text;
      const boxes = Object.fromEntries(replies[1].value.root.children.map(n => [n.testId, n.rect]));
      return {width, sizes, boxes, picture: readFileSync(shot, 'base64')};
    };
    const without = run(), withFiles = run('--assets=' + files);
    assert.equal(without.width.app, without.width.system);
    assert.notEqual(withFiles.width.app, withFiles.width.system);
    assert.equal(withFiles.width.system, without.width.system);
    assert.equal(withFiles.sizes, '8x16 16x8');
    const {turned: jpegBox, flat: webpBox} = withFiles.boxes, color = (box, x, y) => pixel(Buffer.from(withFiles.picture, 'base64'), box.x + box.width * x, box.y + box.height * y);
    for (const [seen, want] of [[color(jpegBox, 0.5, 0.2), 'red'], [color(jpegBox, 0.5, 0.8), 'blue'], [color(webpBox, 0.2, 0.5), 'red'], [color(webpBox, 0.8, 0.5), 'blue']]) assert.equal(seen, want);
    writeFileSync(join(files, 'images/dot.png'), 'not a picture');
    assert.notEqual(withFiles.picture, run('--assets=' + files).picture);
    console.log(`${platform}: ok`);
  }
} finally { rmSync(dir, {recursive: true, force: true}); }
