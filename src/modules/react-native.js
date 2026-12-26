// Stand-ins for React Native's own platform modules: AppearanceModule, I18nManagerModule, AccessibilityInfoModule
// and AccessibilityManager.
(() => {
  const {modules} = globalThis.__petasos, emitter = {addListener() {}, removeListeners() {}};
  modules.Appearance = {...emitter, getColorScheme: () => 'light', setColorScheme() {}};
  modules.I18nManager = {getConstants: () => ({isRTL: false, doLeftAndRightSwapInRTL: true, localeIdentifier: 'en_US'}), allowRTL() {}, forceRTL() {}, swapLeftAndRightInRTL() {}};
  const off = done => done(false);
  if (globalThis.__petasosConfig.platform === 'ios') {
    modules.AccessibilityManager = {...emitter, setAccessibilityContentSizeMultipliers() {}, setAccessibilityFocus() {}, announceForAccessibility() {}};
    for (const name of ['BoldText', 'Grayscale', 'InvertColors', 'ReduceMotion', 'ReduceTransparency', 'VoiceOver']) modules.AccessibilityManager[`getCurrent${name}State`] = off;
  } else {
    // Nobody is there to accept a permission dialog.
    modules.PermissionsAndroid = {checkPermission: async () => false, requestPermission: async () => 'denied', shouldShowRequestPermissionRationale: async () => false,
      requestMultiplePermissions: async names => Object.fromEntries(names.map(name => [name, 'denied']))};
    modules.AccessibilityInfo = {isReduceMotionEnabled: off, isInvertColorsEnabled: off, isGrayscaleEnabled: off, isHighTextContrastEnabled: off,
      isTouchExplorationEnabled: off, isAccessibilityServiceEnabled: off, getRecommendedTimeoutMillis: (ms, done) => done(ms), setAccessibilityFocus() {}, announceForAccessibility() {}};
  }
})();
