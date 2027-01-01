# Changelog

All notable changes to **petasos** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) while experimental (`0.x`).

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

[0.3.0]: https://github.com/kazutoyo/petasos/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/kazutoyo/petasos/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/kazutoyo/petasos/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/kazutoyo/petasos/compare/v0.0.9...v0.1.0
[0.0.9]: https://github.com/kazutoyo/petasos/releases/tag/v0.0.9
