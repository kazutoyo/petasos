// Mocks for common Expo SDK 58 modules, on a phone where the user has allowed and stored nothing yet.
// A function without an entry throws an error that names it.
(() => {
  const p = globalThis.__petasos, ios = globalThis.__petasosConfig.platform === 'ios', module = p.expoModule;
  const later = value => async () => value;
  const {permission} = p;
  function permissions(key, name = '') {
    return {['get' + name + 'PermissionsAsync']: async () => permission(key),
      ['request' + name + 'PermissionsAsync']: async () => permission(key, 'request')};
  }

  module('ExpoSplashScreen', {preventAutoHideAsync: later(true), setOptions() {}, hide() {}, hideAsync: later(true), internalPreventAutoHideAsync: later(true), internalMaybeHideAsync: later(true)});
  const fonts = new Set();
  module('ExpoFontLoader', {getLoadedFonts: () => [...fonts], loadAsync: async (name, uri) => { p.loadFont(name, uri); fonts.add(name); }});
  // An address that tabs draw as text.
  module('ExpoFontUtils', {renderToImageAsync: async (glyphs, {fontFamily = '', size = 24}) => ({uri: `glyph:${fontFamily}:${size}:${glyphs}`, width: size, height: size, scale: 1})});
  // Not secure randomness. Nothing here protects real data.
  const fill = array => { const view = new Uint8Array(array.buffer, array.byteOffset, array.byteLength); for (let i = 0; i < view.length; i++) view[i] = Math.random() * 256; return array; };
  const uuid = () => { const h = [...fill(new Uint8Array(16))].map((b, i) => (i === 6 ? (b & 15) | 64 : i === 8 ? (b & 63) | 128 : b).toString(16).padStart(2, '0')).join(''); return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-'); };
  module('ExpoCrypto', {randomUUID: uuid, getRandomValues: fill, getRandomBytes: n => fill(new Uint8Array(n)), getRandomBytesAsync: async n => fill(new Uint8Array(n))});
  module('ExpoAsset', {downloadAsync: async url => url});
  module('ExpoHaptics', {impactAsync: later(), notificationAsync: later(), selectionAsync: later(), performHapticsAsync: later()});
  module('ExpoStatusBar', {getVerticalBarEdge: () => null, setVerticalBarBehavior() {}});
  module('ExpoLinking', {getLinkingURL: () => p.linkingUrl ?? null, clearInitialURL() { p.linkingUrl = null; }});
  module('ExpoDevice', {isDevice: true, brand: ios ? 'Apple' : 'google', manufacturer: ios ? 'Apple' : 'Google', modelId: ios ? 'iPhone18,3' : null, modelName: ios ? 'iPhone 17' : 'Pixel 9', designName: ios ? null : 'tokay', productName: ios ? null : 'tokay',
    deviceName: ios ? 'iPhone' : 'Pixel 9', deviceType: 1, deviceYearClass: 2025, totalMemory: 8e9, supportedCpuArchitectures: ['arm64'], osName: ios ? 'iOS' : 'Android', osVersion: ios ? '27.2' : '15', osBuildId: 'petasos', osInternalBuildId: 'petasos',
    osBuildFingerprint: ios ? null : 'petasos', platformApiLevel: ios ? null : 35, getDeviceTypeAsync: later(1), isRootedExperimentalAsync: later(false)});
  module('ExpoApplication', {applicationId: 'test.petasos', applicationName: 'petasos', nativeApplicationVersion: '1.0.0', nativeBuildVersion: '1', androidId: ios ? null : 'petasos',
    getInstallationTimeAsync: later(Date.now()), getLastUpdateTimeAsync: later(Date.now()), getIosIdForVendorAsync: later('00000000-0000-4000-8000-000000000000'), getInstallReferrerAsync: later(''),
    getApplicationReleaseTypeAsync: later(1), getPushNotificationServiceEnvironmentAsync: later(null)});
  let clipboard = '';
  module('ExpoClipboard', {getStringAsync: async () => clipboard, setStringAsync: async text => { clipboard = text; return true; }, hasStringAsync: async () => clipboard !== '', hasUrlAsync: later(false), hasImageAsync: later(false), isPasteButtonAvailable: ios});
  module('ExpoStoreReview', {isAvailableAsync: later(false), requestReview: later()});
  module('ExpoTrackingTransparency', {getAdvertisingId: () => null, ...permissions('tracking')});
  module('ExponentImagePicker', {...permissions('camera', 'Camera'), ...permissions('photos', 'MediaLibrary'), getPendingResultAsync: later([])});
  module('ExpoImage', {prefetch: later(true), clearDiskCache: later(true), clearMemoryCache: later(true), configureCache() {}, getCachePathAsync: later(null)});

  // Media never loads, as without a network, so nothing plays.
  const {SharedObject} = globalThis.expo;
  class Player extends SharedObject {
    constructor(source) { super(); Object.assign(this, {source, playing: false, muted: false, loop: false, volume: 1, playbackRate: 1, currentTime: 0, duration: 0}); }
    play() {} pause() {} remove() {} seekBy() {} replay() {} setPlaybackRate(rate) { this.playbackRate = rate; }
    replace(source) { this.source = source; }
    async replaceAsync(source) { this.replace(source); }
    async seekTo() {}
  }
  let players = 0;
  class AudioPlayer extends Player {
    constructor(source) { super(source); Object.assign(this, {id: String(++players), paused: true, isLoaded: false, isBuffering: false, isAudioSamplingSupported: false, shouldCorrectPitch: false}); }
    get currentStatus() {
      const {id, currentTime, duration, playing, muted, loop, isBuffering, isLoaded, playbackRate, shouldCorrectPitch} = this;
      return {id, currentTime, duration, playing, mute: muted, loop, isBuffering, isLoaded, playbackRate, shouldCorrectPitch, playbackState: 'idle', timeControlStatus: 'paused', reasonForWaitingToPlay: '', didJustFinish: false};
    }
    setAudioSamplingEnabled() {} setActiveForLockScreen() {} updateLockScreenMetadata() {} clearLockScreenControls() {}
  }
  const unusable = name => { const c = class extends SharedObject { constructor() { super(); globalThis.__petasos.unsupported(name); } }; return c; };
  module('ExpoAudio', {AudioPlayer, AudioRecorder: unusable('AudioRecorder'), AudioPlaylist: unusable('AudioPlaylist'), AudioStream: unusable('AudioStream'), setAudioModeAsync: later(), setIsAudioActiveAsync: later(),
    ...permissions('microphone', 'Recording'), preload() {}, preloadAsync: later()});
  class VideoPlayer extends Player {
    constructor(source) { super(source); Object.assign(this, {status: 'loading', isLive: false, bufferedPosition: -1, currentLiveTimestamp: null, currentOffsetFromLive: null, timeUpdateEventInterval: 0, preservesPitch: true, keepScreenOnWhilePlaying: true,
      subtitleTrack: null, audioTrack: null, videoTrack: null, availableAudioTracks: [], availableSubtitleTracks: [], availableVideoTracks: [], maxResolution: null, isExternalPlaybackActive: false}); }
  }
  module('ExpoVideo', {VideoPlayer, VideoThumbnail: unusable('VideoThumbnail'), isPictureInPictureSupported: () => false});
  module('ExpoWebBrowser', {coolDownAsync: later({}), warmUpAsync: later({}), mayInitWithUrlAsync: later({}), getCustomTabsSupportingBrowsersAsync: later({browserPackages: [], servicePackages: []})});
  module('ExponentFileSystem', {documentDirectory: 'file:///petasos/documents/', cacheDirectory: 'file:///petasos/cache/', bundleDirectory: null});
  let material;
  function palette() {
    // Material 3's light baseline. A device takes the colors from the wallpaper.
    if (material) return material;
    material = {};
    for (const [hex, names] of Object.entries({
      '6750A4': 'primary surfaceTint', 'FFFFFF': 'onPrimary onSecondary onTertiary onError surfaceContainerLowest', 'EADDFF': 'primaryContainer primaryFixed', '4F378B': 'onPrimaryContainer onPrimaryFixedVariant', 'D0BCFF': 'inversePrimary primaryFixedDim', '21005D': 'onPrimaryFixed',
      '625B71': 'secondary', 'E8DEF8': 'secondaryContainer secondaryFixed', '4A4458': 'onSecondaryContainer onSecondaryFixedVariant', 'CCC2DC': 'secondaryFixedDim', '1D192B': 'onSecondaryFixed',
      '7D5260': 'tertiary', 'FFD8E4': 'tertiaryContainer tertiaryFixed', '633B48': 'onTertiaryContainer onTertiaryFixedVariant', 'EFB8C8': 'tertiaryFixedDim', '31111D': 'onTertiaryFixed',
      'FEF7FF': 'background surface surfaceBright', '1D1B20': 'onBackground onSurface', 'E7E0EC': 'surfaceVariant', '49454F': 'onSurfaceVariant', '322F35': 'inverseSurface', 'F5EFF7': 'inverseOnSurface', 'DED8E1': 'surfaceDim',
      'F7F2FA': 'surfaceContainerLow', 'F3EDF7': 'surfaceContainer', 'ECE6F0': 'surfaceContainerHigh', 'E6E0E9': 'surfaceContainerHighest',
      'B3261E': 'error', 'F9DEDC': 'errorContainer', '8C1D18': 'onErrorContainer', '79747E': 'outline', 'CAC4D0': 'outlineVariant', '000000': 'scrim',
    })) for (const name of names.split(' ')) material[name] = `#${hex}FF`;
    return material;
  }
  p.lazyExpoModule('ExpoUI', () => {
    // useNativeState passes a shared object ID to the native field, not a copy of the value.
    let nextState = 0;
    class ObservableState extends SharedObject {
      constructor({value}) {
        super();
        this.current = value;
        this.__expo_shared_object_id__ = ++nextState;
        (p.uiStates ??= new Map()).set(nextState, this);
      }
      getValue() { return this.current; }
      setValue({value}) {
        if (value === this.current) return;
        this.current = value;
        p.invalidate();
      }
      setOnChange(fn) { if (fn) p.unsupported('ExpoUI.ObservableState.onChange'); }
      release() { p.uiStates.delete(this.__expo_shared_object_id__); }
    }
    class WorkletCallback extends SharedObject {}
    const input = {
      async focus() { p.focusField(this.nativeTag); },
      async blur() { p.blurField(this.nativeTag); },
      async clear() { p.controls.get(p.view.find(this.nativeTag))?.input?.clear(); },
      async setSelection() { p.unsupported('ExpoUI.TextInput.setSelection'); },
    };
    return {ViewPrototypes: {
      ExpoUI_SecureFieldView: input,
      ExpoUI_BasicTextFieldView: input,
      ExpoUI_ModalBottomSheetView: {async hide() {
        const f = p.view.find(this.nativeTag);
        if (f) p.controls.get(f)?.hide?.();
      }},
      ExpoUI_TextFieldView: ios ? input : {async setText(text) {
        const f = p.view.find(this.nativeTag);
        if (!f) return p.unsupported('ExpoUI.TextFieldView.setText');
        (p.fieldLabels ??= new WeakMap()).set(f.stateNode.canonical, text);
        p.invalidate();
      }},
    }, ObservableState, WorkletCallback, getMaterialColors: () => ({...palette()})};
  });
  // expo-router's `Color.android`. Material Components for Android uses other names, and darker text on containers than Compose.
  // The color scheme is always light here (see `Appearance`), and a dynamic color is the baseline without a wallpaper.
  if (!ios) p.lazyExpoModule('ExpoRouter', () => {
    const colors = {onprimarycontainer: '#21005d', onsecondarycontainer: '#1d192b', ontertiarycontainer: '#31111d', onerrorcontainer: '#410e0b'};
    const renamed = {inversePrimary: 'primaryinverse', inverseSurface: 'surfaceinverse', inverseOnSurface: 'onsurfaceinverse', surfaceTint: null, scrim: null};
    for (const [name, hex] of Object.entries(palette())) { const key = name in renamed ? renamed[name] : name.toLowerCase(); if (key) colors[key] ??= hex.slice(0, 7).toLowerCase(); }
    const color = name => colors[name.toLowerCase()] ?? null;
    return {Material3Color: color, Material3DynamicColor: color};
  });

  // expo-notifications
  let badge = 0, response = null;
  module('NotificationsServerRegistrationModule', {getInstallationIdAsync: later('00000000-0000-4000-8000-000000000000'), getRegistrationInfoAsync: later(null), setRegistrationInfoAsync: later()});
  module('ExpoNotificationPermissionsModule', {...permissions('notifications')});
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
