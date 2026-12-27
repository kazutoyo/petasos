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
  const {unsupported} = globalThis.__petasos;

  const targets = Object.create(null);
  // Registering a name again adds to it, so an app can change single entries.
  function register(name, entries) {
    if (!targets[name] && name in modules) void modules[name];
    if (targets[name]) return void Object.assign(targets[name], entries);
    const target = (targets[name] = Object.assign(new NativeModule(), entries));
    Object.defineProperty(target, '__expo_module_name__', {value: name});
    modules[name] = new Proxy(target, {
      get(obj, key) {
        if (key in obj || typeof key !== 'string') return obj[key];
        if (['ViewPrototypes', 'then', 'toJSON', '__esModule'].includes(key)) return undefined;
        return () => unsupported(name + '.' + key);
      }
    });
  }

  // An app adds mocks for its own modules with this, see the files that src/pack.mjs accepts.
  globalThis.__petasos.expoModule = register;
  // Register the module name immediately, build the palette and prototypes on first use.
  globalThis.__petasos.lazyExpoModule = (name, create) => {
    Object.defineProperty(modules, name, {enumerable: true, configurable: true, get() {
      delete modules[name];
      register(name, create());
      return modules[name];
    }});
  };
  globalThis.expo = {
    EventEmitter, NativeModule, SharedObject, SharedRef,
    getViewConfig(name, view) {
      if (name === 'ExpoUI' && globalThis.__petasos.expoUIConfig) return globalThis.__petasos.expoUIConfig(view);
      report.simulated.push('getViewConfig:' + name + '.' + (view || 'default'));
      return null;
    },
    modules: new Proxy(modules, {
      get(obj, key) {
        if (!(key in obj) && typeof key === 'string') {
          report.missingModules.push(key);
          const {modules, native, missing} = globalThis.__petasos;
          if (!modules[key] && !native[key]) missing(key);
        }
        return obj[key];
      }
    })
  };

  // Android ConstantsService, with a fixed bare phone and no embedded app.config.
  register('ExponentConstants', {
    sessionId: 'b81ebf31-b192-4fe2-867a-bf687030d663',
    executionEnvironment: 'bare', statusBarHeight: 24, deviceName: 'Pixel 9',
    systemVersion: '15', manifest: null, platform: {android: {}},
    systemFonts: ['normal', 'notoserif', 'sans-serif', 'sans-serif-light',
      'sans-serif-thin', 'sans-serif-condensed', 'sans-serif-medium', 'serif', 'Roboto', 'monospace'],
    getWebViewUserAgentAsync() {
      report.simulated.push('ExponentConstants.getWebViewUserAgentAsync');
      return Promise.resolve('Dalvik/2.1.0 (Linux; U; Android 15; Pixel 9 Build/AP3A.241105.008)');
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
