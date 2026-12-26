// Stand-ins for the platform modules of common UI libraries: react-native-screens, react-native-safe-area-context,
// react-native-svg, react-native-keyboard-controller and react-native-edge-to-edge.
(() => {
  const {modules, device} = globalThis.__petasos, emitter = {addListener() {}, removeListeners() {}};
  const nothing = names => Object.fromEntries(names.map(name => [name, () => {}]));
  const unsupported = (module, names) => Object.fromEntries(names.map(name => [name, () => { throw new Error(`petasos has no ${module}.${name}`); }]));

  modules.RNSModule = {};
  const insets = {top: device.insets.top, right: 0, bottom: device.insets.bottom, left: 0};
  modules.RNCSafeAreaContext = {getConstants: () => ({initialWindowMetrics: {insets, verticalCornerAdaptedInsets: insets, horizontalCornerAdaptedInsets: insets,
    get frame() { return {x: 0, y: 0, width: device.width, height: device.height}; }}})};
  modules.RNSVGSoundModule = nothing(['playTouchSound']);
  modules.RNSVGSvgViewModule = unsupported('RNSVGSvgViewModule', ['toDataURL']);
  modules.RNSVGRenderableModule = unsupported('RNSVGRenderableModule', ['isPointInFill', 'isPointInStroke', 'getTotalLength', 'getPointAtLength', 'getBBox', 'getCTM', 'getScreenCTM', 'getRawResource']);
  modules.KeyboardController = {...emitter, ...nothing(['setInputMode', 'setDefaultMode', 'preload', 'setTranslucent']), ...unsupported('KeyboardController', ['setFocusTo', 'viewPositionInWindow']),
    getConstants: () => ({keyboardBorderRadius: 0}), dismiss: () => globalThis.__petasos.dismissKeyboard()};
  modules.StatusBarManagerCompat = nothing(['setColor', 'setTranslucent', 'setHidden', 'setStyle']);
  if (globalThis.__petasosConfig.platform === 'android') modules.RNEdgeToEdge = nothing(['onColorSchemeChange', 'setStatusBarStyle', 'setNavigationBarStyle', 'setStatusBarHidden', 'setNavigationBarHidden', 'setNavigationBarContrastEnforced']);
})();
