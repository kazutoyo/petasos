// Lays out many texts and logs their sizes and lines. oracle/text holds what an iPhone and a Pixel answered.
import * as React from 'react';
import {Text, TextInput, View} from 'react-native';

const T = {ja: '日本語の文章', kana: 'ひらがなカタカナ', punct: '「あ」、いう。（え）', mix: '第1話 Hello 世界 2026', lat: 'Hamburg 0123', wide: 'WAVE Type To. fi', emoji: '楽しい😀です'};
const P = {
  ja: '吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。「何でも」薄暗いじめじめした所で、ニャーニャー泣いていた事だけは記憶している。',
  lat: 'The quick brown fox jumps over the lazy dog, and keeps running-through the state-of-the-art forest until night.',
  mix: 'React Nativeで作られたアプリを、headlessで動かすprojectです。https://example.com/a/very/long/path/to/something',
  nl: 'one\ntwo two\n\nfour',
};
const cases = [];
for (const [k, t] of Object.entries(T)) for (const fontSize of [10, 11, 12, 13, 14, 15, 16, 17, 18, 20, 24, 28, 32, 40]) cases.push({id: k + fontSize, t, style: {fontSize}});
for (const w of ['100', '300', '500', '600', '700', '800', '900']) for (const k of ['ja', 'lat']) for (const fontSize of [14, 20]) cases.push({id: k + fontSize + 'w' + w, t: T[k], style: {fontSize, fontWeight: w}});
for (const [k, t] of Object.entries(P)) for (const fontSize of [12, 14, 16]) for (const width of [100, 160, 233, 340]) for (const extra of [{}, {lineHeight: 24}]) cases.push({id: 'p' + k + fontSize + 'x' + width + (extra.lineHeight ? 'lh' : ''), t, width, style: {fontSize, ...extra}});
for (const n of [1, 2]) for (const k of ['ja', 'lat', 'mix']) cases.push({id: 'n' + n + k, t: P[k], width: 160, n, style: {fontSize: 14}});
for (const s of [{letterSpacing: 1}, {letterSpacing: -0.5}, {fontStyle: 'italic'}, {lineHeight: 30}, {lineHeight: 12}, {fontFamily: 'serif'}, {fontVariant: ['tabular-nums']}]) for (const k of ['ja', 'lat']) cases.push({id: 's' + k + JSON.stringify(s), t: T[k], style: {fontSize: 16, ...s}});
for (const fontSize of [12, 14, 16, 20]) cases.push({id: 'input' + fontSize, input: true, style: {fontSize}});
// Not recorded, and first so that they are on screen: React Native 0.88 answers with the size of the same text without the transform when it has measured that before.
for (const textTransform of ['uppercase', 'lowercase', 'capitalize']) cases.unshift({id: textTransform, t: "well-known don't STOP example.com 3rd éa stra\u00dfe x2y (it)", style: {fontSize: 16, textTransform}});

const r = x => Math.round(x * 1000) / 1000;
const out = {};
let left = cases.reduce((n, c) => n + (c.input ? 1 : 2), 0);
function put(id, key, value) {
  (out[id] ??= {})[key] = value;
  if (--left) return;
  const all = Object.entries(out);
  // Metro cuts long log lines.
  for (let i = 0; i < all.length; i += 20) console.log('TEXT ' + JSON.stringify(all.slice(i, i + 20)));
}

export default function TextSizes() {
  return (
    <View style={{alignItems: 'flex-start', width: 2000}}>
      {cases.map(c => {
        const onLayout = e => put(c.id, 'size', [r(e.nativeEvent.layout.width), r(e.nativeEvent.layout.height)]);
        if (c.input) return <TextInput key={c.id} defaultValue="Ab 日本" style={c.style} onLayout={onLayout} />;
        return (
          <View key={c.id} collapsable={false} style={c.width ? {width: c.width, alignItems: 'flex-start'} : null}>
            <Text testID={c.id} style={c.style} numberOfLines={c.n} onLayout={onLayout}
              onTextLayout={e => put(c.id, 'lines', e.nativeEvent.lines.map(l => [l.text, r(l.width), r(l.height), r(l.ascender), r(l.descender)]))}>{c.t}</Text>
          </View>
        );
      })}
    </View>
  );
}
