import '@react-native/fantom/src/setUpDefaultReactNativeEnvironment';
import * as Fantom from '@react-native/fantom';
import {setConstants} from '@react-native/fantom/src/Constants';
import NativeFantom from '../../../packages/react-native/src/private/testing/fantom/specs/NativeFantom';
import * as React from 'react';
import {View} from 'react-native';
setConstants({isOSS: true, isRunningFromCI: false, runBenchmarks: false, fantomConfigSummary: '',
  jsTraceOutputPath: null, jsHeapSnapshotOutputPathTemplate: '', jsHeapSnapshotOutputPathTemplateToken: '', hostPlatform: 'darwin'});
const say = o => NativeFantom.reportTestSuiteResultsJSON(JSON.stringify({type: 'lc', ...o}));
const all = [
  {key: 'DrawerLayoutAndroid', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/DrawerLayoutAndroid/DrawerLayoutAndroidExample'); return m.default ?? m; }},
  {key: 'PopupMenuAndroidExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/PopupMenuAndroid/PopupMenuAndroidExample'); return m.default ?? m; }},
  {key: 'ActivityIndicatorExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/ActivityIndicator/ActivityIndicatorExample'); return m.default ?? m; }},
  {key: 'ButtonExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Button/ButtonExample'); return m.default ?? m; }},
  {key: 'FlatListExampleIndex', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/FlatList/FlatListExampleIndex'); return m.default ?? m; }},
  {key: 'ImageExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Image/ImageExample'); return m.default ?? m; }},
  {key: 'LayoutConformanceExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/LayoutConformance/LayoutConformanceExample'); return m.default ?? m; }},
  {key: 'JSResponderHandlerExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/JSResponderHandlerExample/JSResponderHandlerExample'); return m.default ?? m; }},
  {key: 'KeyboardAvoidingViewExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/KeyboardAvoidingView/KeyboardAvoidingViewExample'); return m.default ?? m; }},
  {key: 'KeyEvents', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/KeyboardEventsExample/KeyboardEventsExample'); return m.default ?? m; }},
  {key: 'ModalExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Modal/ModalExample'); return m.default ?? m; }},
  {key: 'NewAppScreenExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/NewAppScreen/NewAppScreenExample'); return m.default ?? m; }},
  {key: 'PressableExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Pressable/PressableExample'); return m.default ?? m; }},
  {key: 'RefreshControlExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/RefreshControl/RefreshControlExample'); return m.default ?? m; }},
  {key: 'SafeAreaInsetsExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/SafeAreaInsets/SafeAreaInsetsExample'); return m.default ?? m; }},
  {key: 'ScrollViewExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/ScrollView/ScrollViewExample'); return m.default ?? m; }},
  {key: 'ScrollViewMaintainVisibleContentPositionExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/ScrollView/ScrollViewMaintainVisibleContentPositionExample'); return m.default ?? m; }},
  {key: 'ScrollViewSimpleExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/ScrollView/ScrollViewSimpleExample'); return m.default ?? m; }},
  {key: 'ScrollViewAnimatedExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/ScrollView/ScrollViewAnimatedExample'); return m.default ?? m; }},
  {key: 'SectionListExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/SectionList/SectionListIndex'); return m.default ?? m; }},
  {key: 'StatusBarExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/StatusBar/StatusBarExample'); return m.default ?? m; }},
  {key: 'SwipeableCardExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/SwipeableCardExample/SwipeableCardExample'); return m.default ?? m; }},
  {key: 'SwitchExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Switch/SwitchExample'); return m.default ?? m; }},
  {key: 'TextExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Text/TextExample'); return m.default ?? m; }},
  {key: 'TextInputExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/TextInput/TextInputExample'); return m.default ?? m; }},
  {key: 'TextInputs with key prop', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/TextInput/TextInputKeyProp'); return m.default ?? m; }},
  {key: 'TouchableExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Touchable/TouchableExample'); return m.default ?? m; }},
  {key: 'ViewExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/View/ViewExample'); return m.default ?? m; }},
  {key: 'NewArchitectureExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/NewArchitecture/NewArchitectureExample'); return m.default ?? m; }},
  {key: 'PerformanceComparisonExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Performance/PerformanceComparisonExample'); return m.default ?? m; }},
  {key: 'AccessibilityExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Accessibility/AccessibilityExample'); return m.default ?? m; }},
  {key: 'AccessibilityAndroidExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Accessibility/AccessibilityAndroidExample'); return m.default ?? m; }},
  {key: 'AlertExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Alert/AlertExample'); return m.default ?? m; }},
  {key: 'AnimatedIndex', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Animated/AnimatedIndex'); return m.default ?? m; }},
  {key: 'AnimationBackendIndex', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/AnimationBackend/AnimationBackendIndex'); return m.default ?? m; }},
  {key: 'Animation - GratuitousAnimation', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/AnimatedGratuitousApp/AnExApp'); return m.default ?? m; }},
  {key: 'AppearanceExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Appearance/AppearanceExample'); return m.default ?? m; }},
  {key: 'AppStateExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/AppState/AppStateExample'); return m.default ?? m; }},
  {key: 'ContentURLAndroid', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/ContentURLAndroid/ContentURLAndroid'); return m.default ?? m; }},
  {key: 'PhotoPickerAndroid', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/PhotoPickerAndroid/PhotoPickerAndroid'); return m.default ?? m; }},
  {key: 'URLExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Urls/UrlExample'); return m.default ?? m; }},
  {key: 'BorderExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Border/BorderExample'); return m.default ?? m; }},
  {key: 'CrashExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Crash/CrashExample'); return m.default ?? m; }},
  {key: 'DevSettings', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/DevSettings/DevSettingsExample'); return m.default ?? m; }},
  {key: 'Dimensions', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Dimensions/DimensionsExample'); return m.default ?? m; }},
  {key: 'DisplayContentsExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/DisplayContents/DisplayContentsExample'); return m.default ?? m; }},
  {key: 'FocusEventsExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/FocusEventsExample/FocusEventsExample'); return m.default ?? m; }},
  {key: 'InvalidPropsExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/InvalidProps/InvalidPropsExample'); return m.default ?? m; }},
  {key: 'Keyboard', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Keyboard/KeyboardExample'); return m.default ?? m; }},
  {key: 'LayoutEventsExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Layout/LayoutEventsExample'); return m.default ?? m; }},
  {key: 'LinkingExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Linking/LinkingExample'); return m.default ?? m; }},
  {key: 'LayoutAnimationExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Layout/LayoutAnimationExample'); return m.default ?? m; }},
  {key: 'LayoutExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Layout/LayoutExample'); return m.default ?? m; }},
  {key: 'NativeAnimationsExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/NativeAnimation/NativeAnimationsExample'); return m.default ?? m; }},
  {key: 'OrientationChangeExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/OrientationChange/OrientationChangeExample'); return m.default ?? m; }},
  {key: 'PanResponderExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/PanResponder/PanResponderExample'); return m.default ?? m; }},
  {key: 'PixelRatio', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/PixelRatio/PixelRatioExample'); return m.default ?? m; }},
  {key: 'PermissionsExampleAndroid', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/PermissionsAndroid/PermissionsExample'); return m.default ?? m; }},
  {key: 'PlatformColorExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/PlatformColor/PlatformColorExample'); return m.default ?? m; }},
  {key: 'PointerEventsExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/PointerEvents/PointerEventsExample'); return m.default ?? m; }},
  {key: 'RTLExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/RTL/RTLExample'); return m.default ?? m; }},
  {key: 'ShareExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Share/ShareExample'); return m.default ?? m; }},
  {key: 'TimerExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Timer/TimerExample'); return m.default ?? m; }},
  {key: 'ToastAndroidExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/ToastAndroid/ToastAndroidExample'); return m.default ?? m; }},
  {key: 'TransformExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Transform/TransformExample'); return m.default ?? m; }},
  {key: 'FilterExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Filter/FilterExample'); return m.default ?? m; }},
  {key: 'LinearGradientExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/LinearGradient/LinearGradientExample'); return m.default ?? m; }},
  {key: 'RadialGradientExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/RadialGradient/RadialGradientExample'); return m.default ?? m; }},
  {key: 'BackgroundImageExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/BackgroundImage/BackgroundImageExample'); return m.default ?? m; }},
  {key: 'MixBlendModeExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/MixBlendMode/MixBlendModeExample'); return m.default ?? m; }},
  {key: 'VibrationExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Vibration/VibrationExample'); return m.default ?? m; }},
  {key: 'WebSocketExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/WebSocket/WebSocketExample'); return m.default ?? m; }},
  {key: 'XHRExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/XHR/XHRExample'); return m.default ?? m; }},
  {key: 'TurboModuleExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/TurboModule/TurboModuleExample'); return m.default ?? m; }},
  {key: 'LegacyModuleExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/TurboModule/LegacyModuleExample'); return m.default ?? m; }},
  {key: 'TurboCxxModuleExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/TurboModule/TurboCxxModuleExample'); return m.default ?? m; }},
  {key: 'IntersectionObserver', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/IntersectionObserver/IntersectionObserverIndex'); return m.default ?? m; }},
  {key: 'MutationObserver', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/MutationObserver/MutationObserverIndex'); return m.default ?? m; }},
  {key: 'ResizeObserver', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/ResizeObserver/ResizeObserverIndex'); return m.default ?? m; }},
  {key: 'PerformanceApiExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Performance/PerformanceApiExample'); return m.default ?? m; }},
  {key: 'PlaygroundExample', get module() { const m = require('../../../packages/rn-tester/js/utils/../examples/Playground/PlaygroundExample'); return m.default ?? m; }},
];
let gErr = null; global.ErrorUtils?.setGlobalHandler(e => { gErr = e; });
global.$$list = () => say({n: all.length, keys: all.map(x => x.key)});
global.$$probe = i => {
  const out = {key: all[i].key, examples: 0, ok: 0, errors: []};
  let mod; try { gErr = null; mod = all[i].module; if (gErr) throw gErr; } catch (e) { say({...out, load: String(e?.message ?? e).split('\n')[0]}); return; }
  for (const ex of mod.examples ?? []) {
    out.examples++;
    class B extends React.Component { state = {}; static getDerivedStateFromError(e) { return {e}; } componentDidCatch(e) { this.props.sink.push(e); } render() { return this.state.e ? null : this.props.children; } }
    const sink = [];
    try {
      const root = Fantom.createRoot({viewportWidth: 390, viewportHeight: 844, devicePixelRatio: 3});
      Fantom.runTask(() => root.render(<B sink={sink}><View>{React.createElement(() => ex.render())}</View></B>));
      root.destroy();
    } catch (e) { sink.push(e); }
    if (sink.length) out.errors.push(`${ex.name ?? ex.title}: ${String(sink[0]?.message ?? sink[0]).split('\n')[0].slice(0, 160)}`); else out.ok++;
  }
  say(out);
};
