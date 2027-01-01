# Third-party notices

Some files in this repository contain or follow code from the projects below. All of them use the MIT License, whose text is at the end.

| Project | Copyright | Files |
|---|---|---|
| [React Native](https://github.com/react/react-native) | Copyright (c) Meta Platforms, Inc. and affiliates. | `native/fantom.patch`, `native/PlatformText.inc`, `native/Drawing.inc`, `src/probe.js` |
| [Hermes](https://github.com/facebook/hermes) | Copyright (c) Meta Platforms, Inc. and affiliates. | `native/NumberFormatICU.inc` |
| [Expo](https://github.com/expo/expo) | Copyright (c) 2015-present 650 Industries, Inc. (aka Expo) | `src/expo/prelude.js` |
| [sql.js](https://github.com/sql-js/sql.js) | Copyright (c) 2017 sql.js authors | ExpoSQLite engine embedded by `src/pack.mjs` |
| [Nitro Modules](https://github.com/mrousavy/nitro) | Copyright (c) 2024 Marc Rousavy | `native/Host.cpp` |
| [React Native Unistyles](https://github.com/jpudysz/react-native-unistyles) | Jacek Pudysz | `native/NativeProps.h`, `native/Unistyles.cpp` |
| [Reanimated and Worklets](https://github.com/software-mansion/react-native-reanimated) | Copyright (c) 2016 Software Mansion <swmansion.com> | `native/Worklets.cpp` |
| [Gesture Handler](https://github.com/software-mansion/react-native-gesture-handler) | Copyright (c) 2016 Software Mansion <swmansion.com> | `native/Gestures.cpp`, `src/bridges/gestures.js` |
| [Screens](https://github.com/software-mansion/react-native-screens) | Copyright (c) 2018 Software Mansion <swmansion.com> | `src/modules/screens.js`, `src/modules/tabs.js` |
| [Pager View](https://github.com/callstack/react-native-pager-view) | Copyright (c) 2021 Callstack | `src/modules/pager.js` |

The setup scripts download React Native, Hermes, Skia, MMKV, fonts and other software. None of it is in this repository, and each part keeps its own license.

## MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
