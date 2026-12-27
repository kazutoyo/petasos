# Headless text verification

Ran the production example bundles with Node 24.11.0 and one Release host on macOS.
The references are the iPhone 17 and Pixel 9 recordings in this directory.
Each cell counts passing rows out of 248 using the existing 1.01 point tolerance.
The four input rows have no line events.

| Platform | Width before → after | Height before → after | Breaks before → after |
| --- | ---: | ---: | ---: |
| iOS | 27 → 248 | 174 → 248 | 146 → 248 |
| Android | 26 → 248 | 27 → 248 | 146 → 248 |

All 645 iOS and 655 Android lines also passed width, height, ascender and descender comparisons.
The largest absolute line metric differences were 0.625 pt on iOS and 0.762 dp on Android.
The 14 `wide` sizes were excluded from fitting. All pass on both platforms after preserving
kerning across spaces on iOS. I checked their results during development.

The recordings now hold 246 texts. The two with `textTransform: 'uppercase'` were taken out: React Native 0.88.2, which made
them, leaves `textTransform` out of the key of its measure cache (`TextMeasureCache.h`), so they repeat the size of the same
text without it. `test/text.mjs` checks the case of a text against what Foundation and `java.text` answer instead.

## Residual size differences

These are all the nonzero differences in the recorded view sizes. Each is one physical pixel.

- iOS `punct28`, `punct32`, `punct40` differ in width due to approximate punctuation compression.
- iOS `pnl16x100`, `pnl16x160`, `pnl16x233`, `pnl16x340` and their four `lh` variants differ in width. The hard-break path shapes words and spaces separately.
- Android `wide40` differs in width after rounding individual advances. The `slat` serif case differs in width and height. It uses Noto Serif with the default Android padding model.

## Reproduction

Run `scripts/fonts.sh` to populate an existing checkout, then patch and rebuild the host.
For a new checkout `scripts/setup.sh` includes font setup.
The [SHA-256 manifest](../../scripts/fonts.sha256) pins Android Studio layoutlib build 14077717's
Roboto 3.005 (Apache 2.0), Noto Sans CJK JP 2.004 and Noto Serif 1.07 (both SIL OFL 1.1).
The installed copies passed verification. DNS blocked testing the remote download.
Apple fonts stay on the Mac. Without SFNS, Latin on iOS uses Roboto or DejaVu and will differ.

Run `scripts/test.sh ios --quiet`, `scripts/test.sh android --quiet` and
`node test/text.mjs --list`. The comparison exits 1 on any failed row.
The keyboard, network and Expo tests passed. I checked the sign-in and text screenshots for
descenders and Japanese glyphs. No simulator or device was used.

## Timing

Alternating runs of the Android example, including Metro and Hermes compilation.
The baseline used the original packer and saved pre-rebuild host. The other runs used
the same script with the new packer and rebuilt host. Both completed 25 steps.

| Pair | Before (s) | After (s) | Before host (ms) | After host (ms) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 5.92 | 11.07 | 2270.3 | 9053.4 |
| 2 | 7.23 | 7.38 | 3848.1 | 3495.3 |
| 3 | 5.16 | 4.65 | 2431 | 2475.9 |
| 4 | 5.53 | 5.91 | 2667.5 | 2444.4 |
| 5 | 4.58 | 7.45 | 2399.3 | 3974.1 |
| 6 | 7.81 | 5.41 | 3909.2 | 2948.8 |
| 7 | 6.75 | 5.28 | 3947 | 2509.7 |
| Median | 5.92 | 5.91 | 2667.5 | 2948.8 |

The shared machine had substantial run-to-run variation. The flow also scrolled one extra step with the new layout (18,560 vs 18,240 virtual ms).
