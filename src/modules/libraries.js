// Mocks for the platform modules of common UI libraries: react-native-screens, react-native-safe-area-context,
// react-native-svg, react-native-keyboard-controller and react-native-edge-to-edge.
(() => {
  const {modules, device} = globalThis.__petasos, emitter = {addListener() {}, removeListeners() {}};
  const nothing = names => Object.fromEntries(names.map(name => [name, () => {}]));
  const unsupported = (module, names) => Object.fromEntries(names.map(name => [name, () => globalThis.__petasos.unsupported(`${module}.${name}`)]));

  globalThis.__petasos.plain.add('KeyboardControllerView').add('RNGestureHandlerRootView').add('RNGestureHandlerDetector').add('RNGestureHandlerButton');
  modules.RNSModule = {};
  const insets = {top: device.insets.top, right: device.insets.right ?? 0, bottom: device.insets.bottom, left: device.insets.left ?? 0};
  modules.RNCSafeAreaContext = {getConstants: () => ({initialWindowMetrics: {insets, verticalCornerAdaptedInsets: insets, horizontalCornerAdaptedInsets: insets,
    get frame() { return {x: 0, y: 0, width: device.width, height: device.height}; }}})};
  modules.RNSVGSoundModule = nothing(['playTouchSound']);
  modules.RNSVGSvgViewModule = unsupported('RNSVGSvgViewModule', ['toDataURL']);
  modules.RNSVGRenderableModule = unsupported('RNSVGRenderableModule', ['isPointInFill', 'isPointInStroke', 'getTotalLength', 'getPointAtLength', 'getBBox', 'getCTM', 'getScreenCTM', 'getRawResource']);
  modules.KeyboardController = {...emitter, ...nothing(['setInputMode', 'setDefaultMode', 'preload', 'setTranslucent']), ...unsupported('KeyboardController', ['setFocusTo', 'viewPositionInWindow']),
    getConstants: () => ({keyboardBorderRadius: 0}), dismiss: () => globalThis.__petasos.dismissKeyboard()};
  modules.StatusBarManagerCompat = nothing(['setColor', 'setTranslucent', 'setHidden', 'setStyle']);
  if (globalThis.__petasosConfig.platform === 'android') modules.RNEdgeToEdge = nothing(['onColorSchemeChange', 'setStatusBarStyle', 'setNavigationBarStyle', 'setStatusBarHidden', 'setNavigationBarHidden', 'setNavigationBarContrastEnforced']);

  // react-native-device-info reads most values as constants and the rest through a method and its ...Sync twin.
  const ios = globalThis.__petasosConfig.platform === 'ios', info = {getUniqueId: 'petasos', getInstanceId: 'petasos', getAndroidId: 'petasos', getSerialNumber: 'unknown', getDeviceName: device.deviceName, getManufacturer: device.manufacturer,
    getUserAgent: 'petasos', getFontScale: device.fontScale ?? 1, isEmulator: false, getCarrier: 'unknown', getIpAddress: '0.0.0.0', getMacAddress: '02:00:00:00:00:00', getTotalMemory: 8e9, getUsedMemory: 2e8, getTotalDiskCapacity: 128e9, getFreeDiskStorage: 64e9,
    getBatteryLevel: 1, isBatteryCharging: false, isPinOrFingerprintSet: true, isLandscape: device.width > device.height, isAirplaneMode: false, getInstallerPackageName: '', getInstallReferrer: '', getApiLevel: device.apiLevel ?? 35, getBuildId: 'petasos', getFirstInstallTime: Date.now(),
    getLastUpdateTime: Date.now(), getPowerState: {batteryLevel: 1, batteryState: 'full', lowPowerMode: false}, isHeadphonesConnected: false, isLocationEnabled: false, getSupportedAbis: ['arm64-v8a']};
  modules.RNDeviceInfo = {...emitter, getConstants: () => ({deviceId: ios ? device.modelId : device.designName, bundleId: 'test.petasos', appName: 'petasos', appVersion: '1.0.0', buildNumber: '1', brand: device.brand, model: device.model,
    systemName: device.osName, systemVersion: device.osVersion, isTablet: false, isLowRamDevice: false, isDisplayZoomed: false, deviceType: 'Handset'})};
  Object.assign(modules.RNDeviceInfo, modules.RNDeviceInfo.getConstants());
  // A callback, because Hermes gives closures in a for loop one shared variable.
  Object.entries(info).forEach(([name, value]) => Object.assign(modules.RNDeviceInfo, {[name]: async () => value, [name + 'Sync']: () => value}));
})();
