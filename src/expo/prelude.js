// Event classes adapted from expo-modules-core/src/polyfill/CoreModule.ts (see LICENSE).
(function () {
  const report = {missingModules: [], simulated: []};
  (globalThis.__petasos ??= {}).expo = report;

  class EventEmitter {
    constructor() {
      Object.defineProperty(this, 'listeners', {value: new Map()});
    }
    addListener(name, fn) {
      if (!this.listeners.has(name)) this.listeners.set(name, new Set());
      const set = this.listeners.get(name);
      const first = !set.size;
      set.add(fn);
      if (first) this.startObserving(name);
      return {remove: () => this.removeListener(name, fn)};
    }
    removeListener(name, fn) {
      const set = this.listeners.get(name);
      if (set && set.delete(fn) && !set.size) this.stopObserving(name);
    }
    removeAllListeners(name) {
      if (this.listeners.delete(name)) this.stopObserving(name);
    }
    listenerCount(name) {
      const set = this.listeners.get(name);
      return set ? set.size : 0;
    }
    emit(name, ...args) {
      new Set(this.listeners.get(name)).forEach(fn => {
        try { fn(...args); } catch (e) { console.error(e); }
      });
    }
    startObserving() {}
    stopObserving() {}
  }
  class NativeModule extends EventEmitter {}
  class SharedObject extends EventEmitter {
    release() { report.simulated.push('SharedObject.release'); }
  }
  class SharedRef extends SharedObject {
    constructor() { super(); this.nativeRefType = 'unknown'; }
  }

  const modules = Object.create(null);
  const petasos = globalThis.__petasos;
  const {unsupported} = petasos;

  const targets = Object.create(null);
  // Registering a name again adds to it, so an app can change single entries.
  function register(name, entries) {
    if (!targets[name] && name in modules) void modules[name];
    if (targets[name]) return void Object.assign(targets[name], entries);
    const target = (targets[name] = Object.assign(new NativeModule(), entries));
    Object.defineProperty(target, '__expo_module_name__', {value: name});
    modules[name] = petasos.wrapModule
      ? petasos.wrapModule(name, target, ['ViewPrototypes', 'then', 'toJSON', '__esModule'])
      : new Proxy(target, {
        get(obj, key) {
          if (key in obj || typeof key !== 'string') return obj[key];
          if (['ViewPrototypes', 'then', 'toJSON', '__esModule'].includes(key)) return undefined;
          return () => unsupported(name + '.' + key);
        }
      });
  }

  // An app adds mocks for its own modules with this, see the files that src/pack.mjs accepts.
  petasos.expoModule = register;
  // Register the module name immediately, build the palette and prototypes on first use.
  petasos.lazyExpoModule = (name, create) => {
    Object.defineProperty(modules, name, {enumerable: true, configurable: true, get() {
      delete modules[name];
      register(name, create());
      return modules[name];
    }});
  };
  globalThis.expo = {
    EventEmitter, NativeModule, SharedObject, SharedRef,
    getViewConfig(name, view) {
      const resolver = petasos.viewConfigs?.[name] ?? (name === 'ExpoUI' ? petasos.expoUIConfig : null);
      if (resolver) return resolver(view);
      report.simulated.push('getViewConfig:' + name + '.' + (view || 'default'));
      return null;
    },
    modules: new Proxy(modules, {
      get(obj, key) {
        if (typeof key === 'string' && petasos.absent?.has(key)) return undefined;
        if (!(key in obj) && typeof key === 'string') {
          report.missingModules.push(key);
          const {modules, native, missing} = petasos;
          if (!modules[key] && !native[key]) missing(key);
        }
        return obj[key];
      },
      has(obj, key) {
        if (typeof key === 'string' && petasos.absent?.has(key)) return false;
        return key in obj;
      }
    })
  };

  const ios = globalThis.__petasosConfig.platform === 'ios';
  const device = petasos.device ?? (ios
    ? {insets: {top: 62}, deviceName: 'iPhone', model: 'iPhone 17', modelId: 'iPhone18,3', osVersion: '27.2'}
    : {insets: {top: 24}, deviceName: 'Pixel 9', model: 'Pixel 9', modelId: null, osVersion: '15'});
  // ConstantsService / EXConstantsService derived from the shared DeviceProfile, with no embedded app.config.
  register('ExponentConstants', {
    sessionId: 'b81ebf31-b192-4fe2-867a-bf687030d663',
    executionEnvironment: 'bare', statusBarHeight: device.insets.top, deviceName: device.deviceName,
    systemVersion: device.osVersion, manifest: null,
    platform: ios ? {ios: {model: device.model, platform: device.modelId, systemVersion: device.osVersion}} : {android: {}},
    systemFonts: ios
      ? ['San Francisco', 'Helvetica Neue', 'Arial', 'Courier', 'Georgia', 'Times New Roman']
      : ['normal', 'notoserif', 'sans-serif', 'sans-serif-light',
        'sans-serif-thin', 'sans-serif-condensed', 'sans-serif-medium', 'serif', 'Roboto', 'monospace'],
    getWebViewUserAgentAsync() {
      report.simulated.push('ExponentConstants.getWebViewUserAgentAsync');
      return Promise.resolve(ios
        ? `Mozilla/5.0 (iPhone; CPU iPhone OS ${device.osVersion.replace('.', '_')} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148`
        : `Dalvik/2.1.0 (Linux; U; Android ${device.osVersion}; ${device.model} Build/AP3A.241105.008)`);
    }
  });
  // The JS API subclasses both native types at import time.
  register('ExpoCryptoAES', {
    EncryptionKey: class extends SharedObject {
      constructor() { super(); unsupported('ExpoCryptoAES.EncryptionKey'); }
      static generate() { unsupported('ExpoCryptoAES.EncryptionKey.generate'); }
      static import() { unsupported('ExpoCryptoAES.EncryptionKey.import'); }
    },
    SealedData: class extends SharedObject {
      constructor() { super(); unsupported('ExpoCryptoAES.SealedData'); }
      static fromParts() { unsupported('ExpoCryptoAES.SealedData.fromParts'); }
      static fromCombined() { unsupported('ExpoCryptoAES.SealedData.fromCombined'); }
    }
  });
  if (globalThis.__petasosConfig.platform === 'ios') register('ExpoGlassEffect', {isLiquidGlassAvailable: true, isGlassEffectAPIAvailable: true});
})();
