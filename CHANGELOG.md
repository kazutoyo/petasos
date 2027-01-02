# Changelog

All notable changes to **petasos** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) while experimental (`0.x`).

## [Unreleased]

## [0.7.0] - 2027-01-02

### Added
- **e2e 0.27 beta support with automatic SPI detection**: `petasos/e2e` now detects `@e2e-dev/core` 0.25/0.26 vs 0.27+ automatically at runtime and in TypeScript declarations, implementing the new `provision` / `start` / `EngineRuntime.launch` / `EngineSessionHandle` lifecycle, `Blob`-based screenshots and videos, `ACTION_MAY_HAVE_COMMITTED` timeout translation, and `petasos({ app: { linkBase, permissions } })` configuration ([#73](https://github.com/kazutoyo/petasos/pull/73), [#64](https://github.com/kazutoyo/petasos/issues/64)).
- Added **Pressing**, a standalone React Native record shop example app for Petasos sessions ([#71](https://github.com/kazutoyo/petasos/pull/71)).

### Fixed
- Exposed Android `UIManager.getConstants().AccessibilityEventTypes` (`typeViewFocused`, `typeWindowStateChanged`, `typeViewClicked`) at driver startup even when no custom native views are registered ([#74](https://github.com/kazutoyo/petasos/pull/74), [#65](https://github.com/kazutoyo/petasos/issues/65)).
- Auto-batched unbatched iOS `NativeAnimatedTurboModule` operations so `Animated.timing` completion callbacks fire on older iOS bundles such as React Native 0.77.1 without nesting explicit batches on newer versions ([#74](https://github.com/kazutoyo/petasos/pull/74), [#67](https://github.com/kazutoyo/petasos/issues/67)).

### Performance
- Added a two-level screenshot cache (`captureVisibleState`) in the native host so staggered offscreen native animations that leave the visible viewport unchanged reuse the cached PNG instead of re-rasterizing and re-encoding every frame (`host-c2a26d6ef6b8`, [#75](https://github.com/kazutoyo/petasos/pull/75), [#66](https://github.com/kazutoyo/petasos/issues/66)).

## [0.6.0] - 2027-01-02

### Added
- Run `petasos verify` with an optional flow and explicit reachability checks across device and font scale combinations. Inspect failed cases with JSON reports and screenshots, or follow the new `petasos-verify` agent skill. ([#72](https://github.com/kazutoyo/petasos/pull/72))

## [0.5.0] - 2027-01-02

### Added
- Explore React Native apps in named sessions with semantic snapshots, diffs, selectors, gestures, waits and an MCP bridge. Record and replay flows, inspect React commits and diagnose network and native calls ([#68](https://github.com/kazutoyo/petasos/pull/68)).
- Check session behavior with TanStack Oracles and report mutation coverage for snapshot and clock logic.
- Read the English and Japanese guides for AI agents, testing, debugging and CLI usage ([#70](https://github.com/kazutoyo/petasos/pull/70)).

### Fixed
- Prevent duplicate session launches and handle reloads during pending actions. Preserve literal selectors and recorded input values, keep visible controls accessible above the keyboard, and redact sensitive diagnostics before truncation ([#70](https://github.com/kazutoyo/petasos/pull/70)).

## [0.4.0] - 2027-01-01

### Added
- **WebSocket and HTTP streaming support**: React Native `WebSocket` (`ws:`/`wss:`) connections work offline with the `websocket(connection)` mock handler or against real servers via `websocket: 'device'`. Server-Sent Events and generic HTTP streaming (NDJSON, chunked text and binary) reach the app incrementally through both `XMLHttpRequest` and Expo `fetch` / `ReadableStream`, with connection cleanup on cancel, restart and attempt end ([#63](https://github.com/kazutoyo/petasos/pull/63), [#59](https://github.com/kazutoyo/petasos/issues/59)).

### Fixed
- Cut scroll-boundary backoff by ~94% on screens confirmed stationary, keeping conservative delays whenever movement, the virtual clock or pending network work is uncertain ([#62](https://github.com/kazutoyo/petasos/pull/62), [#60](https://github.com/kazutoyo/petasos/issues/60)).
- Registered each injected React DevTools renderer under a unique, monotonically increasing ID so multiple renderers no longer collide ([#62](https://github.com/kazutoyo/petasos/pull/62), [#61](https://github.com/kazutoyo/petasos/issues/61)).
- Fixed Lottie registration breaking startup on iOS with RN 0.77.1 ([#49](https://github.com/kazutoyo/petasos/issues/49)), taps firing after the pressed button's own ScrollView scrolled ([#50](https://github.com/kazutoyo/petasos/issues/50)), repeated `NODE_STALE` retries freezing virtual time ([#51](https://github.com/kazutoyo/petasos/issues/51)), `console.warn`/`console.error` levels missing from report.json ([#52](https://github.com/kazutoyo/petasos/issues/52)), coordinate swipes always ending with momentum ([#53](https://github.com/kazutoyo/petasos/issues/53)), video capture interval not being configurable and breaking playback sync on older bundles ([#54](https://github.com/kazutoyo/petasos/issues/54)), the pinned app launching twice before MCP `open_session` ([#56](https://github.com/kazutoyo/petasos/issues/56)), `PETASOS_PROFILE` missing caller timeouts ([#57](https://github.com/kazutoyo/petasos/issues/57)), and pre-observation network waits / stalled-swipe backoff not appearing in profiles ([#58](https://github.com/kazutoyo/petasos/issues/58)).

### Security
- Resolved all 49 reported vulnerabilities in documentation-site and native-regression transitive dependencies (`tar`, `domutils`, `css-what`, `glob`, `postcss-selector-parser`, `minimatch`, `path-to-regexp`) with targeted `overrides`; `npm audit` is clean across every lockfile (`eda735d`).

## [0.3.0] - 2027-01-01

### Added
- **Device visual regression & benchmarking**: Added a dedicated React Native regression app comparing Petasos screenshots against iOS Simulator and Android Emulator (`pixelmatch`, < 1% diff across core, React Navigation, and Reanimated / Gesture Handler suites), plus a continuous benchmark runner (`npm run benchmark`) and CI timing artifact upload ([#47](https://github.com/kazutoyo/petasos/pull/47), [#55](https://github.com/kazutoyo/petasos/pull/55)).
- **iOS software keyboard rendering**: Draws an approximate iOS software keyboard when text inputs are focused and aligns secure-field masking with `e2e` captures ([#47](https://github.com/kazutoyo/petasos/pull/47), [#48](https://github.com/kazutoyo/petasos/pull/48)).
- **ExpoSQLite async support**: SQL execution via `sql.js` supporting table creation, schema migrations, parameterized queries, BLOBs, transactions/rollbacks, and virtual-device persistence ([#55](https://github.com/kazutoyo/petasos/pull/55)).
- **React Native Skia direct rendering**: Renders Skia circles, lines, opacity, and `BlurMask` directly onto Petasos' `SkCanvas`, supporting both Reanimated and static on-screen containers ([#55](https://github.com/kazutoyo/petasos/pull/55)).
- **Real-app compatibility modules & controls**: Added offline/mock support for HealthKit, Expo IAP, SwiftUI Segmented Picker, Community Slider, Nitro Modules `0.37.1`/`0.37.2` compatibility, and additive Worklets/Reanimated fallbacks ([#55](https://github.com/kazutoyo/petasos/pull/55)).
- **Visual parity improvements**: Added bottom-sheet presentation (dimmed backdrop, rounded sheet container, grabber, presentation-registry scoping), `GlassView` backdrop blur + `borderRadius` + device `colorScheme` resolution, CSS `linear-gradient()` scrims, untransformed draw bounds inside scaled `formSheet`s, and `<Defs>` linear/radial SVG gradient fills ([#55](https://github.com/kazutoyo/petasos/pull/55)).

### Fixed
- Prevented Japanese combining characters and emoji from being split across wrapped text lines ([#47](https://github.com/kazutoyo/petasos/pull/47)).
- Isolated concurrent Metro builds into independent temporary directories, respected Expo `SecureFieldView` effective props, and rendered secure-field masks in the input's own layer so opacity, transforms, and modal overlays are preserved ([#48](https://github.com/kazutoyo/petasos/pull/48)).
- Stabilized list visual regression captures by scrolling to a deterministic end boundary before screenshotting ([#47](https://github.com/kazutoyo/petasos/pull/47)).

## [0.2.1] - 2026-12-31

### Fixed
- Preserved native gesture-handler button presses by default while respecting explicit `cancelsJSResponder` and iOS `cancelsTouchesInView` settings; enabled `ViewPager` participation as a scroll container ([#44](https://github.com/kazutoyo/petasos/pull/44)).

### Added
- Opt-in timing profiler via `PETASOS_PROFILE=/path/to/timings.jsonl` (omits URLs and raw error messages, creates files with mode `0600`) and `PETASOS_NO_NETWORK_WAIT=1` for benchmarking ([#44](https://github.com/kazutoyo/petasos/pull/44)).

## [0.2.0] - 2026-12-31

### Added
- Quick interactive actions (`--fill <target> <value>` and `--tap <target>`) in `petasos open`, plus readable non-overwriting screenshot labels including Japanese ([#45](https://github.com/kazutoyo/petasos/pull/45)).
- Lottie playback synced to the virtual clock (`onAnimationFinish`, shapes, keyframes, transforms, embedded images) ([#46](https://github.com/kazutoyo/petasos/pull/46)).
- Automatic discovery of app-bundled custom fonts and icon fonts ([#36](https://github.com/kazutoyo/petasos/pull/36)) and `ExpoCamera` permission/capability mock ([#38](https://github.com/kazutoyo/petasos/pull/38)).

### Fixed
- E2E timing, list boundary detection (`NOT_ACTIONABLE` after 3s of stalled swipes), press handling, uncontrolled `TextInput` rendering & secure masking, and empty single-line input height measurement ([#39](https://github.com/kazutoyo/petasos/pull/39), [#46](https://github.com/kazutoyo/petasos/pull/46)).
- SVG CSS color parsing ([#37](https://github.com/kazutoyo/petasos/pull/37)), `ExpoImage` event registration, and `KeyboardController.viewPositionInWindow` ([#34](https://github.com/kazutoyo/petasos/pull/34)).

## [0.1.0] - 2026-12-30

### Changed
- Refactored runtime into modular Core, Native Bridges, and Ecosystem Modules architecture with conditional module manifest resolution and unified presentation registry (`registerPresentation`) ([#30](https://github.com/kazutoyo/petasos/pull/30), [#31](https://github.com/kazutoyo/petasos/pull/31), [#32](https://github.com/kazutoyo/petasos/pull/32)).

### Fixed
- Stopped bumping screenshot revision on unrendered direct-manipulation updates ([#33](https://github.com/kazutoyo/petasos/pull/33)).

## [0.0.9] - 2026-12-29

### Added
- React Native `ModalHostView` presentation and lifecycle ([#28](https://github.com/kazutoyo/petasos/pull/28)).
- Surfacing JS console warnings/errors & unhandled rejections in CLI and tested RN version checks in `petasos doctor` ([#22](https://github.com/kazutoyo/petasos/pull/22)).
- `ImageLoader` TurboModule mock and remote image reload handling ([#23](https://github.com/kazutoyo/petasos/pull/23)).
- `textDecorationLine` drawing and iOS Simplified Chinese fallback font ([#24](https://github.com/kazutoyo/petasos/pull/24)).

[0.6.0]: https://github.com/kazutoyo/petasos/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/kazutoyo/petasos/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/kazutoyo/petasos/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/kazutoyo/petasos/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/kazutoyo/petasos/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/kazutoyo/petasos/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/kazutoyo/petasos/compare/v0.0.9...v0.1.0
[0.0.9]: https://github.com/kazutoyo/petasos/releases/tag/v0.0.9
