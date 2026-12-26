// Android AppearanceModule, I18nManagerModule and AccessibilityInfoModule.
(function ({register}) {
  register('Appearance', {
    getColorScheme: () => 'light',
    addListener() {},
    removeListeners() {}
  });
  register('I18nManager', {
    getConstants: () => ({
      isRTL: false, doLeftAndRightSwapInRTL: true, localeIdentifier: 'en_US'
    })
  });
  const disabled = callback => callback(false);
  register('AccessibilityInfo', {
    isReduceMotionEnabled: disabled,
    isInvertColorsEnabled: disabled,
    isGrayscaleEnabled: disabled,
    isHighTextContrastEnabled: disabled,
    isTouchExplorationEnabled: disabled,
    isAccessibilityServiceEnabled: disabled,
    getRecommendedTimeoutMillis: (ms, callback) => callback(ms)
  });
  // BlobModule.kt without a configured blob provider. Transport lives in RN.
  register('BlobModule', {
    getConstants: () => ({}),
    addNetworkingHandler() {}
  });
})(globalThis.__petasos);
