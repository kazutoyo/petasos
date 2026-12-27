// Compares text sizes and line breaks with the recordings in oracle/text. Needs a run of `scripts/test.sh <platform>` first.
// usage: node test/text.mjs [ios|android] [--list]
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';

const root = resolve(import.meta.dirname, '..'), fantom = join(process.env.PETASOS_RN ?? join(root, '.rn'), 'private/react-native-fantom');
const flags = process.argv.slice(2), platforms = flags.filter(f => !f.startsWith('--'));
for (const platform of platforms.length ? platforms : ['ios', 'android']) {
  const recorded = JSON.parse(readFileSync(join(root, `oracle/text/${platform}.json`), 'utf8'));
  const commands = [`$$petasos("launch",{"appKey":"text"})`, `$$petasos("advance",{"ms":64})`, `$$petasos("observe",{})`];
  const {stdout, stderr} = spawnSync(join(fantom, 'build/tester-opt/fantom_tester'), ['--bundlePath', join(fantom, `petasos-${platform}/app.hbc`), '--interactive', '--minLogLevel', 'error'],
    {encoding: 'utf8', maxBuffer: 1 << 26, input: commands.map(c => Buffer.byteLength(c) + '\n' + c).join('')});
  const messages = stdout.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l));
  const seen = Object.fromEntries(messages.filter(m => m.message?.startsWith('TEXT ')).flatMap(m => JSON.parse(m.message.slice(5))));
  if (!Object.keys(seen).length) { console.error(stderr.slice(-800)); process.exit(1); }
  const near = (a, b) => Math.abs(a - b) <= 1.01, count = {width: 0, height: 0, breaks: 0, metrics: 0}, wrong = [];
  for (const [id, want] of Object.entries(recorded)) {
    const got = seen[id], text = v => v.lines?.map(l => l[0].replace(/[…\uFEFF].*/s, '')).join('|');
    if (!got) { wrong.push(id + ': missing'); continue; }
    const metrics = !want.lines || (got.lines?.length === want.lines.length &&
      want.lines.every((line, i) => line.slice(1).every((value, j) => near(got.lines[i][j + 1], value))));
    const ok = {width: near(got.size[0], want.size[0]), height: near(got.size[1], want.size[1]), breaks: text(got) === text(want), metrics};
    for (const k in ok) count[k] += ok[k];
    if (Object.values(ok).includes(false)) wrong.push(`${id}: ${Object.keys(ok).filter(k => !ok[k])} got ${got.size} want ${want.size}`);
  }
  // Taken from Foundation and java.text on a Mac, with the word breaks of Android's ICU.
  const cases = {uppercase: "WELL-KNOWN DON'T STOP EXAMPLE.COM 3RD ÉA STRASSE X2Y (IT)", lowercase: "well-known don't stop example.com 3rd éa straße x2y (it)",
    capitalize: platform === 'ios' ? "Well-Known Don't Stop Example.Com 3rd Éa Straße X2Y (It)" : "Well-Known Don't STOP Example.com 3rd Éa Straße X2y (It)"};
  const walk = n => [n, ...n.children.flatMap(walk)], nodes = walk(messages.findLast(m => m.value?.root).value.root);
  for (const [id, want] of Object.entries(cases)) for (const [where, got] of [['drawn', seen[id]?.lines?.map(l => l[0]).join('')], ['observed', nodes.find(n => n.testId === id)?.text]])
    if (got !== want) { console.error(`${platform} ${id} ${where}: got ${got}`); wrong.push(`${id} ${where}`); }
  console.log(`${platform}: of ${Object.keys(recorded).length} texts, right width ${count.width}, height ${count.height}, line breaks ${count.breaks}, line metrics ${count.metrics}`);
  if (wrong.length) process.exitCode = 1;
  if (flags.includes('--list')) console.log(wrong.join('\n'));
}
