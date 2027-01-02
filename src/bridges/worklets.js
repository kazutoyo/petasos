// Session diagnostics never include arguments or results: each invocation is only a module and method name.
// Counts are buffered in memory until a serve launch proves itself through its internal initial-prop marker.
// The marker is removed before the app can receive it, and ordinary e2e runs never emit these protocol lines.
(() => {
  const p = globalThis.__petasos;
  if (!p?.wrapModule) return;
  const host = p.native?.NativeFantomCxx;
  if (!host) return;
  const write = (module, method, count = 1) => host.reportTestSuiteResultsJSON(JSON.stringify({type: 'native-call', module, method, count}));
  const writeOverflow = count => host.reportTestSuiteResultsJSON(JSON.stringify({type: 'native-call', overflow: count}));
  const pendingCounts = new Map();
  let enabled = false, pendingOverflow = 0;
  function note(module, method) {
    module = module.slice(0, 200);
    method = method.slice(0, 200);
    if (enabled) return write(module, method);
    if (pendingCounts.size < 512 || pendingCounts.has(module + '\0' + method)) {
      const key = module + '\0' + method;
      pendingCounts.set(key, (pendingCounts.get(key) ?? 0) + 1);
    } else pendingOverflow++;
  }
  function enable() {
    if (enabled) return;
    enabled = true;
    for (const [key, count] of pendingCounts) {
      const separator = key.indexOf('\0');
      write(key.slice(0, separator), key.slice(separator + 1), count);
    }
    pendingCounts.clear();
    if (pendingOverflow) writeOverflow(pendingOverflow);
    pendingOverflow = 0;
  }

  // React Native assigns RN$AppRegistry while the bundle loads, before the driver's launch command uses it.
  // Intercepting that assignment is the only launch-argument channel available outside driver.js.
  const patchRegistry = registry => {
    if (!registry || typeof registry.runApplication !== 'function' || registry.__petasosDiagnosticsPatched) return registry;
    const runApplication = registry.runApplication;
    try {
      Object.defineProperty(registry, '__petasosDiagnosticsPatched', {value: true});
      registry.runApplication = function (key, options, ...rest) {
        const initialProps = options?.initialProps;
        if (initialProps && typeof initialProps === 'object' && initialProps.__petasosDiagnostics === true) {
          enable();
          const cleaned = {...initialProps};
          delete cleaned.__petasosDiagnostics;
          options = {...options, initialProps: cleaned};
        }
        return runApplication.call(this, key, options, ...rest);
      };
    } catch {}
    return registry;
  };
  const existingRegistry = Object.getOwnPropertyDescriptor(globalThis, 'RN$AppRegistry');
  let currentRegistry = existingRegistry && 'value' in existingRegistry ? patchRegistry(existingRegistry.value) : undefined;
  try {
    Object.defineProperty(globalThis, 'RN$AppRegistry', {
      configurable: true,
      get() { return currentRegistry; },
      set(registry) { currentRegistry = patchRegistry(registry); },
    });
  } catch {
    if (currentRegistry) patchRegistry(currentRegistry);
  }

  const wrapModule = p.wrapModule;
  const instrumented = new WeakMap();
  p.wrapModule = (name, target, skipKeys) => {
    const module = wrapModule(name, target, skipKeys);
    if (!module || (typeof module !== 'object' && typeof module !== 'function')) return module;
    if (instrumented.has(module)) return instrumented.get(module);
    const functions = new Map();
    const proxy = new Proxy(module, {
      get(obj, key, receiver) {
        const value = Reflect.get(obj, key, receiver);
        if (typeof key !== 'string' || typeof value !== 'function') return value;
        const cached = functions.get(key);
        if (cached?.value === value) return cached.proxy;
        const wrapped = new Proxy(value, {
          apply(fn, thisArg, args) {
            note(name, key);
            return Reflect.apply(fn, thisArg, args);
          },
          construct(fn, args, newTarget) {
            note(name, key);
            return Reflect.construct(fn, args, newTarget);
          },
        });
        functions.set(key, {value, proxy: wrapped});
        return wrapped;
      },
    });
    instrumented.set(module, proxy);
    return proxy;
  };
})();

// Compatibility for additive react-native-worklets/Reanimated APIs when an app's JS is newer than the host.
// Petasos normally requires matching versions, but --allow-mismatch is meant for investigation; these small
// additions are safe to emulate closely enough for a test renderer.
(() => {
  const weak = typeof WeakRef === 'function';
  const markers = new WeakMap();
  const workletFallbacks = {
    // Worklets 0.14 keeps remote-function-bearing serializables through non-owning native markers.
    // A JS WeakRef has the same non-owning shape here. Where Hermes lacks WeakRef, keep the object:
    // leaking for the lifetime of a test render is preferable to crashing every newer Reanimated app.
    makeWeakSerializableRef(serializable) {
      const marker = {__petasosWeakSerializableMarker: true};
      if (weak) {
        try {
          markers.set(marker, new WeakRef(serializable));
          return marker;
        } catch {}
      }
      markers.set(marker, {serializable});
      return marker;
    },
    derefWeakSerializableRef(marker) {
      const entry = markers.get(marker);
      return typeof entry?.deref === 'function' ? entry.deref() : entry?.serializable;
    },
  };

  const patch = (name, makeFallbacks) => {
    const augment = value => {
      if (!value) return value;
      const fallbacks = makeFallbacks(value);
      const missing = Object.keys(fallbacks).filter(key => fallbacks[key] !== undefined);
      if (!missing.length) return value;
      return new Proxy(value, {get(target, key) {
        if (fallbacks[key] !== undefined) return fallbacks[key];
        const result = target[key];
        return typeof result === 'function' ? result.bind(target) : result;
      }});
    };
    const existing = Object.getOwnPropertyDescriptor(globalThis, name);
    if (existing && existing.configurable === false) return;
    let current = existing && 'value' in existing ? augment(existing.value) : undefined;
    try {
      Object.defineProperty(globalThis, name, {
        configurable: true,
        get() { return current; },
        set(value) { current = augment(value); },
      });
    } catch {}
  };

  patch('__workletsModuleProxy', target => Object.fromEntries(Object.entries(workletFallbacks).filter(([key]) => target[key] == null)));
  patch('__reanimatedModuleProxy', target => {
    const fallbacks = {};
    // Reanimated 4.8 detaches descriptors so a shadow node can outlive its mount. The host object already
    // identifies the node for Petasos' synchronous renderer, so the identity is the useful approximation.
    if (target.createDetachedShadowNodeWrapper == null) fallbacks.createDetachedShadowNodeWrapper = wrapper => wrapper;
    // Hosts before 4.8 can have getSettledUpdates without hasPendingSettledUpdates and use an incompatible
    // update shape. Only override when a Reanimated 4.8+ app runs on such a host; matching 4.7.x apps expect
    // the host's own getSettledUpdates.
    if (target.hasPendingSettledUpdates == null && globalThis.__petasos?.versionGte?.('react-native-reanimated', '4.8.0')) {
      fallbacks.getSettledUpdates = () => [];
      fallbacks.hasPendingSettledUpdates = () => false;
    }
    return fallbacks;
  });
})();
