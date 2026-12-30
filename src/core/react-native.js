// Mocks for React Native's own platform modules: AppearanceModule, I18nManagerModule, StatusBarModule,
// AccessibilityInfoModule and AccessibilityManager.
(() => {
  const {modules, device, permission} = globalThis.__petasos, emitter = {addListener() {}, removeListeners() {}};
  const systemScheme = device.colorScheme ?? 'light';
  let overrideScheme = null;
  modules.Appearance = {...emitter, getColorScheme: () => overrideScheme ?? systemScheme, setColorScheme(scheme) {
    overrideScheme = scheme === 'dark' || scheme === 'light' ? scheme : null;
    const next = overrideScheme ?? systemScheme;
    if (device.colorScheme === next) return;
    device.colorScheme = next;
    globalThis.__rctDeviceEventEmitter?.emit('appearanceChanged', {colorScheme: next});
  }};
  modules.I18nManager = {getConstants: () => ({isRTL: false, doLeftAndRightSwapInRTL: true, localeIdentifier: 'en_US'}), allowRTL() {}, forceRTL() {}, swapLeftAndRightInRTL() {}};
  // Screenshots have no status bar, so its look is ignored.
  modules.StatusBarManager = {...emitter, getConstants: () => ({HEIGHT: device.insets.top, DEFAULT_BACKGROUND_COLOR: '#000000'}), getHeight: done => done({height: device.insets.top}),
    setStyle() {}, setHidden() {}, setColor() {}, setTranslucent() {}, setNetworkActivityIndicatorVisible() {}};
  const off = done => done(false);
  if (globalThis.__petasosConfig.platform === 'ios') {
    modules.AccessibilityManager = {...emitter, setAccessibilityContentSizeMultipliers() {}, setAccessibilityFocus() {}, announceForAccessibility() {}};
    for (const name of ['BoldText', 'Grayscale', 'InvertColors', 'ReduceMotion', 'ReduceTransparency', 'VoiceOver']) modules.AccessibilityManager[`getCurrent${name}State`] = off;
  } else {
    const names = {
      CAMERA: 'camera', RECORD_AUDIO: 'microphone', READ_MEDIA_IMAGES: 'photos', READ_MEDIA_VIDEO: 'photos',
      READ_EXTERNAL_STORAGE: 'photos', READ_CONTACTS: 'contacts', WRITE_CONTACTS: 'contacts',
      READ_CALENDAR: 'calendar', WRITE_CALENDAR: 'calendar', ACCESS_FINE_LOCATION: 'location',
      ACCESS_COARSE_LOCATION: 'location', ACCESS_BACKGROUND_LOCATION: 'location-always',
      POST_NOTIFICATIONS: 'notifications', ACTIVITY_RECOGNITION: 'motion', READ_PHONE_STATE: 'phone', WRITE_SETTINGS: 'settings'
    };
    const key = name => names[name.replace(/^android\.permission\./, '')] ?? name;
    async function request(name) {
      const state = await permission(key(name), 'request');
      return state.canAskAgain ? state.status : 'never_ask_again';
    }
    modules.PermissionsAndroid = {
      checkPermission: async name => permission(key(name)).granted,
      requestPermission: request,
      async shouldShowRequestPermissionRationale(name) {
        const state = permission(key(name));
        return state.status === 'denied' && state.canAskAgain;
      },
      async requestMultiplePermissions(names) {
        const results = new Map();
        for (const name of names) if (!results.has(key(name))) results.set(key(name), await request(name));
        return Object.fromEntries(names.map(name => [name, results.get(key(name))]));
      }
    };
    modules.AccessibilityInfo = {isReduceMotionEnabled: off, isInvertColorsEnabled: off, isGrayscaleEnabled: off, isHighTextContrastEnabled: off,
      isTouchExplorationEnabled: off, isAccessibilityServiceEnabled: off, getRecommendedTimeoutMillis: (ms, done) => done(ms), setAccessibilityFocus() {}, announceForAccessibility() {}};
  }
})();
