// Stand-ins for common Expo SDK 58 modules, on a phone where the user has allowed and stored nothing yet.
// A function without an entry throws an error that names it.
(() => {
  const p = globalThis.__petasos, ios = globalThis.__petasosConfig.platform === 'ios', module = p.expoModule;
  const later = value => async () => value;
  const permission = {status: 'undetermined', granted: false, canAskAgain: true, expires: 'never'};
  const refused = {status: 'denied', granted: false, canAskAgain: false, expires: 'never'}; // nobody is there to accept an OS dialog

  module('ExpoSplashScreen', {preventAutoHideAsync: later(true), setOptions() {}, hide() {}, hideAsync: later(true), internalPreventAutoHideAsync: later(true), internalMaybeHideAsync: later(true)});
  const fonts = new Set();
  // ponytail: loaded fonts are accepted and not used to measure text.
  module('ExpoFontLoader', {getLoadedFonts: () => [...fonts], loadAsync: async name => void fonts.add(name)});
  module('ExpoAsset', {downloadAsync: async url => url});
  module('ExpoHaptics', {impactAsync: later(), notificationAsync: later(), selectionAsync: later(), performHapticsAsync: later()});
  module('ExpoStatusBar', {getVerticalBarEdge: () => null, setVerticalBarBehavior() {}});
  module('ExpoLinking', {getLinkingURL: () => null, clearInitialURL() {}});
  module('ExpoDevice', {isDevice: true, brand: ios ? 'Apple' : 'google', manufacturer: ios ? 'Apple' : 'Google', modelId: ios ? 'iPhone18,3' : null, modelName: ios ? 'iPhone 17' : 'Pixel 9', designName: ios ? null : 'tokay', productName: ios ? null : 'tokay',
    deviceName: ios ? 'iPhone' : 'Pixel 9', deviceType: 1, deviceYearClass: 2025, totalMemory: 8e9, supportedCpuArchitectures: ['arm64'], osName: ios ? 'iOS' : 'Android', osVersion: ios ? '27.2' : '15', osBuildId: 'petasos', osInternalBuildId: 'petasos',
    osBuildFingerprint: ios ? null : 'petasos', platformApiLevel: ios ? null : 35, getDeviceTypeAsync: later(1), isRootedExperimentalAsync: later(false)});
  module('ExpoApplication', {applicationId: 'test.petasos', applicationName: 'petasos', nativeApplicationVersion: '1.0.0', nativeBuildVersion: '1', androidId: ios ? null : 'petasos',
    getInstallationTimeAsync: later(Date.now()), getLastUpdateTimeAsync: later(Date.now()), getIosIdForVendorAsync: later('00000000-0000-4000-8000-000000000000'), getInstallReferrerAsync: later(''),
    getApplicationReleaseTypeAsync: later(1), getPushNotificationServiceEnvironmentAsync: later(null)});
  let clipboard = '';
  module('ExpoClipboard', {getStringAsync: async () => clipboard, setStringAsync: async text => { clipboard = text; return true; }, hasStringAsync: async () => clipboard !== '', hasUrlAsync: later(false), hasImageAsync: later(false), isPasteButtonAvailable: ios});
  module('ExpoStoreReview', {isAvailableAsync: later(false), requestReview: later()});
  module('ExpoTrackingTransparency', {getAdvertisingId: () => null, getPermissionsAsync: later(permission), requestPermissionsAsync: later(refused)});
  module('ExponentImagePicker', {getCameraPermissionsAsync: later(permission), getMediaLibraryPermissionsAsync: later(permission), requestCameraPermissionsAsync: later(refused), requestMediaLibraryPermissionsAsync: later(refused), getPendingResultAsync: later([])});
  module('ExpoImage', {prefetch: later(true), clearDiskCache: later(true), clearMemoryCache: later(true), configureCache() {}, getCachePathAsync: later(null)});

  // expo-notifications
  let badge = 0, response = null;
  module('NotificationsServerRegistrationModule', {getInstallationIdAsync: later('00000000-0000-4000-8000-000000000000'), getRegistrationInfoAsync: later(null), setRegistrationInfoAsync: later()});
  module('ExpoNotificationPermissionsModule', {getPermissionsAsync: later(permission), requestPermissionsAsync: later(refused)});
  module('ExpoNotificationsEmitter', {getLastNotificationResponse: () => response, clearLastNotificationResponse() { response = null; }});
  module('ExpoNotificationsHandlerModule', {handleNotificationAsync: later()});
  module('ExpoNotificationPresenter', {getPresentedNotificationsAsync: later([]), dismissNotificationAsync: later(), dismissAllNotificationsAsync: later()});
  const scheduled = new Map();
  module('ExpoNotificationScheduler', {getAllScheduledNotificationsAsync: async () => [...scheduled.values()], cancelScheduledNotificationAsync: async id => void scheduled.delete(id), cancelAllScheduledNotificationsAsync: async () => scheduled.clear(),
    scheduleNotificationAsync: async (identifier, content, trigger) => { scheduled.set(identifier, {identifier, content, trigger}); return identifier; }});
  module('ExpoBadgeModule', {getBadgeCountAsync: async () => badge, setBadgeCountAsync: async count => { badge = count; return true; }});
  module('ExpoPushTokenManager', {getDevicePushTokenAsync: later('petasos'), unregisterForNotificationsAsync: later()});
  module('ExpoNotificationCategoriesModule', {getNotificationCategoriesAsync: later([]), setNotificationCategoryAsync: async (identifier, actions, options) => ({identifier, actions, options}), deleteNotificationCategoryAsync: later(true)});
  module('ExpoBackgroundNotificationTasksModule', {registerTaskAsync: later(null), unregisterTaskAsync: later(null)});
  if (!ios) {
    const channels = new Map();
    module('ExpoNotificationChannelManager', {getNotificationChannelsAsync: async () => [...channels.values()], getNotificationChannelAsync: async id => channels.get(id) ?? null, deleteNotificationChannelAsync: async id => void channels.delete(id),
      setNotificationChannelAsync: async (id, channel) => { channels.set(id, {id, ...channel}); return channels.get(id); }});
    module('ExpoNotificationChannelGroupManager', {getNotificationChannelGroupsAsync: later([]), getNotificationChannelGroupAsync: later(null)});
    module('ExpoTopicSubscriptionModule', {subscribeToTopicAsync: later(null), unsubscribeFromTopicAsync: later(null)});
  }
})();
