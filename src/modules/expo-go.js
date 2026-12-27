// SDK 58, using the same phone profile as react-native.js and libraries.js.
(() => {
  const p = globalThis.__petasos, module = p.expoModule, ios = __petasosConfig.platform === 'ios';
  const later = value => async () => value;
  const {permission} = p;
  const granted = {status: 'granted', granted: true, canAskAgain: true, expires: 'never'};
  const reject = (code, message) => async () => { throw Object.assign(new Error(message), {code}); };
  function permissions(key, name = '', extra) {
    const result = action => async () => {
      const state = await permission(key, action);
      return {...state, ...extra?.(state)};
    };
    return {['get' + name + 'PermissionsAsync']: result('get'), ['request' + name + 'PermissionsAsync']: result('request')};
  }
  const guarded = (key, name, denied) => async () => permission(key).granted ? p.unsupported(name) : denied();
  const allowed = {getPermissionsAsync: later(granted), requestPermissionsAsync: later(granted)};
  const absent = {getPermissionsAsync: undefined, requestPermissionsAsync: undefined};

  // ponytail: one fixed Wi-Fi link, no access to network identifiers.
  const ipAddress = '192.168.1.2', subnet = '255.255.255.0';
  let fetchSSID = false;
  function network(type) {
    type ??= 'wifi';
    const wifi = type === 'wifi', isConnected = !ios || wifi;
    const details = wifi || type === 'ethernet' ? {ipAddress, subnet} : {};
    if (ios && type === 'cellular') Object.assign(details, {cellularGeneration: null, carrier: null});
    if (wifi && ios && fetchSSID) Object.assign(details, {ssid: null, bssid: null});
    if (wifi && !ios) Object.assign(details, {bssid: '02:00:00:00:00:00', strength: 90, frequency: 5180, linkSpeed: 300, rxLinkSpeed: 300, txLinkSpeed: 300});
    if (isConnected) details.isConnectionExpensive = false;
    return {type, isConnected, details, ...!ios && {isInternetReachable: wifi, isWifiEnabled: true}};
  }
  p.modules.RNCNetInfo = {
    configure(options) { fetchSSID = options.shouldFetchWiFiSSID; },
    addListener(name) {
      if (name === 'netInfo.networkStatusDidChange') Promise.resolve().then(() => globalThis.__rctDeviceEventEmitter?.emit(name, network()));
    },
    removeListeners() {}, getCurrentState: async type => network(type)
  };
  const wifi = () => ({type: 'WIFI', isConnected: true, isInternetReachable: true});
  module('ExpoNetwork', {getNetworkStateAsync: async () => wifi(),
    startObserving(name) { if (name === 'onNetworkStateChanged') Promise.resolve().then(() => this.emit(name, wifi())); },
    getIpAddressAsync: later(ipAddress), isAirplaneModeEnabledAsync: ios ? undefined : later(false)});
  module('ExpoLocalization', {
    getLocales: () => [{languageTag: 'en-US', languageCode: 'en', languageScriptCode: ios ? 'Latn' : null, languageRegionCode: 'US',
      regionCode: 'US', textDirection: 'ltr', decimalSeparator: '.', digitGroupingSeparator: ',', measurementSystem: 'us',
      currencyCode: 'USD', currencySymbol: '$', languageCurrencyCode: 'USD', languageCurrencySymbol: '$', temperatureUnit: 'fahrenheit'}],
    getCalendars: () => [{calendar: 'gregory', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, uses24hourClock: false, firstWeekday: 1}]
  });
  module('ExpoBattery', {isSupported: true, getBatteryLevelAsync: later(1), getBatteryStateAsync: later(3), isLowPowerModeEnabledAsync: later(false)});
  module('ExpoCellular', ios ? {...absent, getCarrierNameAsync: undefined, getIsoCountryCodeAsync: undefined,
    getMobileCountryCodeAsync: undefined, getMobileNetworkCodeAsync: undefined} : {...permissions('phone'), getCellularGenerationAsync: later(0)});
  let brightness;
  const noSettings = reject('ERR_BRIGHTNESS_PERMISSIONS', 'WRITE_SETTINGS permission has not been granted');
  module('ExpoBrightness', {
    ...(ios ? allowed : permissions('settings')),
    async setBrightnessAsync(value) { brightness = value; },
    async getBrightnessAsync() { return brightness ?? p.unsupported('ExpoBrightness.getBrightnessAsync'); },
    restoreSystemBrightnessAsync: ios ? undefined : async () => { brightness = undefined; },
    isUsingSystemBrightnessAsync: ios ? later() : async () => brightness === undefined,
    setSystemBrightnessAsync: ios ? later() : noSettings, setSystemBrightnessModeAsync: ios ? later() : noSettings,
    ...ios && {getSystemBrightnessAsync: later(), getSystemBrightnessModeAsync: later()}
  });

  const denied = ios ? reject('ERR_DENIED_FOREGROUND_LOCATION_PERMISSION', 'Location permission is required to do this operation')
    : reject('ERR_LOCATION_UNAUTHORIZED', 'Not authorized to use location services');
  const backgroundDenied = ios ? reject('ERR_DENIED_BACKGROUND_LOCATION_PERMISSION', 'Background location permission is required to do this operation')
    : reject('ERR_LOCATION_BACKGROUND_UNAUTHORIZED', 'Not authorized to use background location services');
  const motion = permissions('motion');
  const scope = () => permission('location-always').granted ? 'always' : permission('location').granted ? 'whenInUse' : 'none';
  const details = () => ({scope: scope(), accuracy: permission('location').granted ? 'full' : 'reduced'});
  const foreground = permissions('location', 'Foreground', state => ios ? {ios: details()} : {android: {accuracy: state.granted ? 'fine' : 'none'}});
  const background = permissions('location-always', 'Background', () => ios ? {ios: details(), ...details()} : {});
  const position = name => guarded('location', 'ExpoLocation.' + name, denied);
  const legacyLocation = call => ios ? async () => {
    const {ios: details, ...status} = await call();
    return {...status, ...details};
  } : call;
  module('ExpoLocation', {
    ...foreground, ...background,
    getPermissionsAsync: legacyLocation(foreground.getForegroundPermissionsAsync), requestPermissionsAsync: legacyLocation(foreground.requestForegroundPermissionsAsync),
    getProviderStatusAsync: later({locationServicesEnabled: true, backgroundModeEnabled: true, ...!ios && {gpsAvailable: true, networkAvailable: true, passiveAvailable: true}}),
    getMotionActivityPermissionsAsync: motion.getPermissionsAsync, requestMotionActivityPermissionsAsync: motion.requestPermissionsAsync,
    hasServicesEnabledAsync: later(true), getCurrentPositionAsync: position('getCurrentPositionAsync'),
    getLastKnownPositionAsync: position('getLastKnownPositionAsync'), watchPositionImplAsync: position('watchPositionImplAsync'),
    hasStartedLocationUpdatesAsync: later(false),
    startLocationUpdatesAsync: async (task, options) => {
      if (ios && !permission('location').granted) return denied();
      if (!ios && (!permission('location').granted || (!options?.foregroundService && !permission('location-always').granted))) return backgroundDenied();
      return p.unsupported('ExpoLocation.startLocationUpdatesAsync');
    },
    startGeofencingAsync: guarded('location-always', 'ExpoLocation.startGeofencingAsync', backgroundDenied),
    hasStartedGeofencingAsync: async () => ios || permission('location-always').granted ? false : backgroundDenied(),
    ...ios ? {enableNetworkProviderAsync: undefined, watchDeviceHeading: position('watchDeviceHeading')} : {
      geocodeAsync: position('geocodeAsync'), reverseGeocodeAsync: position('reverseGeocodeAsync'),
      stopGeofencingAsync: guarded('location-always', 'ExpoLocation.stopGeofencingAsync', backgroundDenied)
    }
  });
  const nextLocation = call => async () => {
    const {status, granted, expires, canAskAgain} = await call();
    const access = scope();
    return {status, granted, expires, canAskAgain, scope: access === 'none' ? 'notGranted' : access, accuracy: access === 'none' ? 'notGranted' : 'full'};
  };
  module('LocationModuleNext', {
    getForegroundPermissions: nextLocation(foreground.getForegroundPermissionsAsync),
    requestForegroundPermissions: nextLocation(foreground.requestForegroundPermissionsAsync),
    getBackgroundPermissions: nextLocation(background.getBackgroundPermissionsAsync),
    async requestBackgroundPermissions() {
      if (!ios && !permission('location').granted) return reject('ERR_REQUESTING_BACKGROUND_PERMISSIONS_WITHOUT_FOREGROUND_GRANT',
        'Need to have foreground permissions granted, before asking for background permissions. Call requestForegroundPermissions() first and make sure the foreground location is granted.')();
      return nextLocation(background.requestBackgroundPermissionsAsync)();
    },
    hasLocationServicesEnabled: () => true,
    getPosition: async () => checkPosition('getPosition'),
    watchPosition: () => checkPosition('watchPosition')
  });
  function checkPosition(method) {
    if (permission('location').granted) return p.unsupported('LocationModuleNext.' + method);
    const message = ios ? 'LOCATION_FOREGROUND permission is required to do this operation. Request it with requestForegroundPermissions() before calling this method'
      : 'Foreground location permissions are not granted. Call requestForegroundPermissions() and make sure the user grants precise or approximate location.';
    throw Object.assign(new Error(message), {code: ios ? 'ERR_MISSING_PERMISSIONS' : 'ERR_FOREGROUND_LOCATION_PERMISSIONS_NOT_GRANTED'});
  }
  for (const name of ['ExponentAccelerometer', 'ExpoBarometer', 'ExponentGyroscope', 'ExponentMagnetometer', 'ExponentMagnetometerUncalibrated'])
    module(name, {...absent, setUpdateInterval: later()});
  module('ExponentDeviceMotion', {...motion, Gravity: 9.80665, setUpdateInterval: later()});
  module('ExponentPedometer', {...motion, ...!ios && {getStepCountAsync: reject('ERR_NOT_SUPPORTED', 'Getting step count for date range is not supported on Android yet')}});
  if (ios) p.absent.add('ExpoLightSensor');
  else module('ExpoLightSensor', {...absent, setUpdateInterval: later()});

  // The JS wrappers extend native classes at import time. Guard their static calls too.
  function classes(moduleName, names) {
    return Object.fromEntries(names.map(name => {
      class Native extends expo.SharedObject {
        constructor() { super(); p.unsupported(moduleName + '.' + name); }
      }
      return [name, new Proxy(Native, {get(target, key) {
        if (key in target || typeof key !== 'string' || key === 'then') return target[key];
        return () => p.unsupported(moduleName + '.' + name + '.' + key);
      }})];
    }));
  }
  const privileges = state => ({accessPrivileges: state.granted ? 'all' : 'none'});
  const contacts = permissions('contacts', '', ios ? privileges : undefined);
  module('ExpoContacts', {...contacts, ...!ios && {getContactsAsync: guarded('contacts', 'ExpoContacts.getContactsAsync', reject('ERR_MISSING_PERMISSION', 'Missing android.permission.READ_CONTACTS permission'))}});
  module('ExpoContactsNext', {...contacts, ...classes('ExpoContactsNext', ios ? ['ContactNext', 'Group', 'Container'] : ['Contact']),
    ...!ios && {Group: undefined, Container: undefined}});
  const media = permissions('photos', '', privileges);
  const noMedia = ios ? reject('ERR_MEDIA_LIBRARY_PERMISSIONS', 'Media Library permission is required to do this operation')
    : reject('ERR_PERMISSIONS', 'Missing MEDIA_LIBRARY permissions.');
  const assets = name => guarded('photos', 'ExpoMediaLibrary.' + name, noMedia);
  module('ExpoMediaLibrary', {...media, getAssetsAsync: assets('getAssetsAsync'), ...!ios && {getAlbumsAsync: assets('getAlbumsAsync'), getAlbumAsync: assets('getAlbumAsync')}});
  module('ExpoMediaLibraryNext', {...media, ...classes('ExpoMediaLibraryNext', ['Asset', 'Album', 'Query'])});
  const calendar = {...permissions('calendar', 'Calendar'), ...ios && permissions('reminders', 'Reminders')};
  module('ExpoCalendar', {...calendar, async getCalendarsAsync(type) {
    if (permission(ios && type === 'reminder' ? 'reminders' : 'calendar').granted) return p.unsupported('ExpoCalendar.getCalendarsAsync');
    return ios ? reject('ERR_MISSING_PERMISSIONS', (type === 'reminder' ? 'REMINDERS' : 'CALENDAR') + ' permission is required to do this operation')()
      : reject('E_MISSING_PERMISSIONS', 'CALENDAR permission is required to do this operation.')();
  }});
  module('CalendarNext', {...classes('CalendarNext', ['ExpoCalendar', 'ExpoCalendarEvent', 'ExpoCalendarAttendee', 'ExpoCalendarReminder']),
    async getCalendars(type) {
      if (permission(type === 'reminder' ? 'reminders' : 'calendar').granted) return p.unsupported('CalendarNext.getCalendars');
      if (ios) return reject('ERR_MISSING_PERMISSIONS', (type === 'reminder' ? 'REMINDERS' : 'CALENDARWRITEONLY') + ' permission is required to do this operation')();
      if (type === 'reminder') return reject('ERR_CALENDAR_NOT_SUPPORTED', 'Calendars of type `reminder` are not supported on Android')();
      return reject('ERR_PERMISSION', 'Missing android.permission.READ_CALENDAR permission')();
    },
    getCalendarPermissions: calendar.getCalendarPermissionsAsync, requestCalendarPermissions: calendar.requestCalendarPermissionsAsync,
    getRemindersPermissions: calendar.getRemindersPermissionsAsync, requestRemindersPermissions: calendar.requestRemindersPermissionsAsync});

  // ponytail: window flags don't affect the host's rendering or its virtual clock.
  module('ExpoScreenOrientation', {getOrientationAsync: async () => p.device.height > p.device.width ? 1 : p.unsupported('ExpoScreenOrientation.getOrientationAsync')});
  module('ExpoScreenCapture', {...(ios ? absent : allowed), preventScreenCapture: later(), allowScreenCapture: later(),
    enableAppSwitcherProtection: ios ? later() : undefined, disableAppSwitcherProtection: ios ? later() : undefined});
  if (ios) p.absent.add('ExpoNavigationBar').add('ExpoIntentLauncher');
  else {
    module('ExpoNavigationBar', {setStyle: later(), setHidden: later()});
    module('ExpoIntentLauncher', {});
  }
  const defaultColor = ios ? '#FFFFFF' : '#ffffff';
  let backgroundColor = defaultColor;
  module('ExpoSystemUI', {
    async setBackgroundColorAsync(color) {
      const rgb = (color & 0xffffff).toString(16).padStart(6, '0');
      backgroundColor = color == null ? defaultColor : '#' + (ios ? rgb.toUpperCase() : rgb);
    },
    async getBackgroundColorAsync() { return backgroundColor; }
  });
  const tags = new Set();
  module('ExpoKeepAwake', {isAvailableAsync: undefined, isActivated: async () => !!tags.size,
    async activate(tag) { tags.add(tag); if (ios) return true; }, async deactivate(tag) { tags.delete(tag); if (ios) return true; }});
  module('ExpoTaskManager', {EVENT_NAME: 'TaskManager.executeTask', isAvailableAsync: later(true),
    isTaskRegisteredAsync: later(false), getRegisteredTasksAsync: async () => [], getTaskOptionsAsync: later(null), unregisterAllTasksAsync: later()});
  module('ExpoBackgroundTask', {getStatusAsync: later(2)});
  module('ExpoBackgroundFetch', ios ? {setMinimumIntervalAsync: later()} : {getStatusAsync: undefined, setMinimumIntervalAsync: undefined});
  // ponytail: DisabledAppController, without a manifest or an embedded update.
  module('ExpoUpdates', {isEnabled: false, updateId: null, channel: null, runtimeVersion: null, checkAutomatically: 'NEVER',
    localAssets: {}, isEmergencyLaunch: false, emergencyLaunchReason: null, launchDuration: null, isEmbeddedLaunch: false,
    isUsingEmbeddedAssets: true, manifestString: undefined, manifest: null, commitTime: null, initialContext: {},
    shouldDeferToNativeForAPIMethodAvailabilityInDevelopment: false,
    ...Object.fromEntries(['checkForUpdateAsync', 'fetchUpdateAsync', 'getExtraParamsAsync', 'setExtraParamAsync'].map(name =>
      [name, reject('ERR_UPDATES_DISABLED', 'Updates.' + name + '() is not supported when expo-updates is not enabled.')]))});
  // No share extension or app group is configured in the host.
  const noGroup = () => { throw Object.assign(new Error('Expo-sharing has failed to fetch the app group id'), {code: 'ERR_FAILED_TO_RESOLVE_APP_GROUP_ID'}); };
  module('ExpoSharing', {isAvailableAsync: undefined, getSharedPayloads: ios ? noGroup : () => [],
    getResolvedSharedPayloadsAsync: async () => ios ? noGroup() : [], clearSharedPayloads() { if (ios) noGroup(); }});
  module('ExpoSpeech', {isSpeaking: later(false), ...ios && {maxSpeechInputLength: undefined}, ...!ios && {stop: later(), pause: undefined, resume: undefined}});
  module('ExpoPrint', {Orientation: {portrait: 'portrait', landscape: 'landscape'}, ...!ios && {selectPrinter: undefined}});
  module('ExpoDocumentPicker', {getDocumentAsync: later({canceled: true, assets: null})});
  if (ios) module('ExpoAppleAuthentication', {isAvailableAsync: later(true)});
  else p.absent.add('ExpoAppleAuthentication');
  for (const name of ['ExpoLocalAuthentication', 'ExpoSMS', 'ExpoMailComposer', 'ExpoImageManipulator', 'ExpoVideoThumbnails']) module(name, {});
})();
