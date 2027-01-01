// Built-in runtime module manifest: Core, Bridges, and Ecosystem modules.
// Modules are listed in topological order (every `requires` entry appears before its dependents).

export const MODULE_API_VERSION = 1;

export const CORE_FILES = [
  'driver.js',
  'core/device-state.js',
  'core/react-native.js',
  'core/network.js',
  'core/drawing.js',
  'core/keyboard.js',
  'core/dialogs.js',
  'core/safe-area.js',
];

export const BRIDGE_FILES = [
  'bridges/worklets.js',
  'bridges/gestures.js',
  'bridges/nitro.js',
];

export const EXPO_PRELUDE_FILE = 'expo/prelude.js';

/**
 * @typedef {object} ModuleManifestEntry
 * @property {string} id
 * @property {number} apiVersion
 * @property {string[]} files
 * @property {string[]} packages
 * @property {string[]} [packagePrefixes]
 * @property {string[]} requires
 * @property {boolean} [needsExpoPrelude]
 * @property {Record<string, string[]>} [tested]
 */

/** @type {ModuleManifestEntry[]} */
export const MODULES = [
  {
    id: 'expo',
    apiVersion: MODULE_API_VERSION,
    needsExpoPrelude: true,
    files: [
      'modules/expo-sdk.js',
      'modules/expo-go.js',
      'modules/expo-fetch.js',
      'modules/expo-storage.js',
      'modules/expo-drawing.js',
    ],
    packages: [
      'expo',
      'expo-modules-core',
      'expo-router',
      'expo-constants',
      'expo-device',
      'expo-application',
      'expo-file-system',
      'expo-secure-store',
      'expo-sqlite',
      'expo-location',
      'expo-notifications',
      'expo-clipboard',
      'expo-crypto',
      'expo-font',
      'expo-haptics',
      'expo-image',
      'expo-image-picker',
      'expo-linking',
      'expo-localization',
      'expo-network',
      'expo-splash-screen',
      'expo-status-bar',
      'expo-audio',
      'expo-video',
      'expo-web-browser',
      'expo-blur',
      'expo-linear-gradient',
      'expo-symbols',
      'expo-glass-effect',
    ],
    packagePrefixes: ['expo-'],
    requires: [],
    tested: {
      expo: ['58', '59'],
    },
  },
  {
    id: 'expo-ui',
    apiVersion: MODULE_API_VERSION,
    files: [
      'modules/expo-ui-presentations.js',
      'modules/expo-ui.js',
    ],
    packages: ['@expo/ui'],
    requires: ['expo'],
    tested: {
      '@expo/ui': ['58.2.1'],
    },
  },
  {
    id: 'screens',
    apiVersion: MODULE_API_VERSION,
    files: ['modules/screens.js'],
    packages: [
      'react-native-screens',
      '@react-navigation/native-stack',
      'expo-router',
    ],
    requires: [],
  },
  {
    id: 'tabs',
    apiVersion: MODULE_API_VERSION,
    files: ['modules/tabs.js'],
    packages: [
      'react-native-screens',
      'expo-router',
    ],
    requires: ['screens'],
  },
  {
    id: 'safe-area-context',
    apiVersion: MODULE_API_VERSION,
    files: ['modules/safe-area-context.js'],
    packages: [
      'react-native-safe-area-context',
      'expo-router',
    ],
    requires: [],
  },
  {
    id: 'healthkit',
    apiVersion: MODULE_API_VERSION,
    files: ['modules/healthkit.js'],
    packages: ['@kingstinct/react-native-healthkit'],
    requires: [],
  },
  {
    id: 'expo-iap',
    apiVersion: MODULE_API_VERSION,
    files: ['modules/expo-iap.js'],
    packages: ['expo-iap'],
    requires: ['expo'],
  },
  {
    id: 'bottom-sheet',
    apiVersion: MODULE_API_VERSION,
    needsExpoPrelude: true,
    files: ['modules/bottom-sheet.js'],
    packages: ['@bsky.app/bottom-sheet'],
    requires: ['expo'],
  },
  {
    id: 'svg',
    apiVersion: MODULE_API_VERSION,
    files: ['modules/svg.js'],
    packages: ['react-native-svg'],
    requires: [],
  },
  {
    id: 'slider',
    apiVersion: MODULE_API_VERSION,
    files: ['modules/slider.js'],
    packages: ['@react-native-community/slider'],
    requires: ['svg'],
  },
  {
    id: 'skia',
    apiVersion: MODULE_API_VERSION,
    files: ['modules/skia.js'],
    packages: ['@shopify/react-native-skia'],
    requires: ['svg'],
  },
  {
    id: 'lottie',
    apiVersion: MODULE_API_VERSION,
    files: ['modules/lottie.js'],
    packages: ['lottie-react-native'],
    requires: [],
    tested: {
      'lottie-react-native': ['7.5.3'],
    },
  },
  {
    id: 'pager',
    apiVersion: MODULE_API_VERSION,
    files: ['modules/pager.js'],
    packages: ['react-native-pager-view'],
    requires: [],
    tested: {
      'react-native-pager-view': ['9'],
    },
  },
  {
    id: 'async-storage',
    apiVersion: MODULE_API_VERSION,
    files: ['modules/async-storage.js'],
    packages: ['@react-native-async-storage/async-storage'],
    requires: [],
  },
  {
    id: 'date-time-picker',
    apiVersion: MODULE_API_VERSION,
    files: ['modules/date-time-picker.js'],
    packages: ['@react-native-community/datetimepicker'],
    requires: [],
    tested: {
      '@react-native-community/datetimepicker': ['9'],
    },
  },
  {
    id: 'netinfo',
    apiVersion: MODULE_API_VERSION,
    files: ['modules/netinfo.js'],
    packages: ['@react-native-community/netinfo'],
    requires: [],
  },
  {
    id: 'firebase',
    apiVersion: MODULE_API_VERSION,
    files: ['modules/firebase.js'],
    packages: [
      '@react-native-firebase/app',
      '@react-native-firebase/auth',
      '@react-native-firebase/remote-config',
      '@react-native-firebase/messaging',
      '@react-native-firebase/crashlytics',
      '@react-native-firebase/analytics',
    ],
    packagePrefixes: ['@react-native-firebase/'],
    requires: [],
    tested: {
      '@react-native-firebase/app': ['27'],
    },
  },
  {
    id: 'libraries',
    apiVersion: MODULE_API_VERSION,
    files: ['modules/libraries.js'],
    packages: [
      'react-native-keyboard-controller',
      'react-native-edge-to-edge',
      'react-native-device-info',
    ],
    requires: [],
  },
];

export const MODULE_BY_ID = new Map(MODULES.map(m => [m.id, m]));
