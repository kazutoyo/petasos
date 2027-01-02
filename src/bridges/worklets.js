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
  const writeContract = (module, method, shape) => host.reportTestSuiteResultsJSON(JSON.stringify({type: 'native-contract', module, method, shape}));
  const writeContractOverflow = count => host.reportTestSuiteResultsJSON(JSON.stringify({type: 'native-contract', overflow: count}));
  const pendingCounts = new Map();
  const pendingShapes = new Map();
  const sentShapes = new Map();
  const observedPromises = new WeakSet();
  let enabled = false, contractsEnabled = false, pendingOverflow = 0, contractOverflow = 0;
  let allowedValues = new Set();

  function mergeShapes(shapes) {
    const unique = [];
    const seen = new Set();
    for (let i = 0; i < shapes.length; i++) {
      const s = shapes[i];
      const key = JSON.stringify(s);
      if (!seen.has(key)) { seen.add(key); unique.push(s); }
    }
    return unique.length === 1 ? unique[0] : {kind: 'union', variants: unique};
  }
  function shapeOf(value, allowValues, maxDepth, seen) {
    if (value === null) return {kind: 'null'};
    if (value === undefined) return {kind: 'undefined'};
    if (value instanceof Error) {
      const out = {kind: 'error', name: value.name || 'Error'};
      if (value.code != null) out.code = String(value.code);
      return out;
    }
    const t = typeof value;
    if (t === 'boolean') return allowValues ? {kind: 'boolean', value} : {kind: 'boolean'};
    if (t === 'number') return allowValues ? {kind: 'number', value} : {kind: 'number'};
    if (t === 'string') return allowValues ? {kind: 'string', value} : {kind: 'string'};
    if (t === 'function') return {kind: 'function'};
    if (t !== 'object' || maxDepth <= 0) return {kind: 'unknown'};
    if (seen.has(value)) return {kind: 'unknown'};
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        if (!value.length) return {kind: 'array', items: {kind: 'unknown'}};
        const truncated = value.length > 32;
        const limit = truncated ? 32 : value.length;
        const items = [];
        for (let i = 0; i < limit; i++) items.push(shapeOf(value[i], allowValues, maxDepth - 1, seen));
        const out = {kind: 'array', items: mergeShapes(items)};
        if (truncated) out.truncated = true;
        return out;
      }
      const keys = {};
      const names = Object.keys(value).sort();
      const truncated = names.length > 64;
      const limit = truncated ? 64 : names.length;
      for (let i = 0; i < limit; i++) {
        const k = names[i];
        keys[k] = shapeOf(value[k], allowValues, maxDepth - 1, seen);
      }
      const out = {kind: 'object', keys};
      if (truncated) out.truncated = true;
      return out;
    } catch {
      return {kind: 'unknown'};
    } finally {
      seen.delete(value);
    }
  }
  function noteContract(module, method, result, isError, error) {
    module = module.slice(0, 200);
    method = method.slice(0, 200);
    const key = module + '\0' + method;
    if (!contractsEnabled) {
      if (enabled) return;
      if (pendingShapes.size < 512 && !pendingShapes.has(key)) {
        const shape = isError
          ? shapeOf(error instanceof Error ? error : new Error(String(error)), false, 6, new Set())
          : shapeOf(result, false, 6, new Set());
        pendingShapes.set(key, shape);
      }
      return;
    }
    const keepValue = allowedValues.has(`${module}.${method}`);
    const shape = isError
      ? shapeOf(error instanceof Error ? error : new Error(String(error)), keepValue, 6, new Set())
      : shapeOf(result, keepValue, 6, new Set());
    const serialized = JSON.stringify(shape);
    if (sentShapes.get(key) === serialized) return;
    if (!sentShapes.has(key) && sentShapes.size >= 512) {
      contractOverflow++;
      writeContractOverflow(contractOverflow);
      return;
    }
    sentShapes.set(key, serialized);
    writeContract(module, method, shape);
  }
  function observePromise(result, module, method) {
    if (observedPromises.has(result)) return;
    observedPromises.add(result);
    const origThen = result.then;
    let callerChained = false;
    let obsId = null;
    let wrappedThen = false;
    try {
      const desc = Object.getOwnPropertyDescriptor(result, 'then');
      if (!desc || desc.configurable !== false) {
        Object.defineProperty(result, 'then', {
          configurable: true,
          value(onFulfilled, onRejected) {
            callerChained = true;
            if (obsId != null) {
              try { p.clearUnhandledRejection?.(obsId); } catch {}
              obsId = null;
            }
            return Reflect.apply(origThen, this, arguments);
          },
        });
        wrappedThen = true;
      }
    } catch {}
    // If `then` could not be wrapped (e.g. a non-extensible or frozen promise), skip observing it so we
    // never mark an unhandled rejection as handled or falsely report a later `.catch()` as unhandled.
    if (!wrappedThen) return;
    Reflect.apply(origThen, result, [
      resolved => { try { noteContract(module, method, resolved, false); } catch {} },
      error => {
        try { noteContract(module, method, undefined, true, error); } catch {}
        if (!callerChained && typeof p.reportUnhandledRejection === 'function') {
          try { obsId = p.reportUnhandledRejection(error); } catch {}
        }
      },
    ]);
  }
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
  function enableContracts(config) {
    if (contractsEnabled) return;
    contractsEnabled = true;
    const list = Array.isArray(config?.allowValues) ? config.allowValues : [];
    allowedValues = new Set(list.filter(v => typeof v === 'string'));
    for (const [key, shape] of pendingShapes) {
      if (sentShapes.size >= 512) {
        contractOverflow++;
        writeContractOverflow(contractOverflow);
        break;
      }
      const separator = key.indexOf('\0');
      const module = key.slice(0, separator);
      const method = key.slice(separator + 1);
      // Pre-launch shapes were stripped of values; skip allowValues entries so they wait for a post-launch observation.
      if (allowedValues.has(`${module}.${method}`)) continue;
      sentShapes.set(key, JSON.stringify(shape));
      writeContract(module, method, shape);
    }
    pendingShapes.clear();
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
        if (initialProps && typeof initialProps === 'object') {
          let cleaned = null;
          if (initialProps.__petasosDiagnostics === true) {
            enable();
            cleaned = {...initialProps};
            delete cleaned.__petasosDiagnostics;
          }
          if (initialProps.__petasosContracts && typeof initialProps.__petasosContracts === 'object') {
            enableContracts(initialProps.__petasosContracts);
            cleaned ??= {...initialProps};
            delete cleaned.__petasosContracts;
          } else {
            pendingShapes.clear();
          }
          if (cleaned) options = {...options, initialProps: cleaned};
        } else {
          pendingShapes.clear();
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
            if (!contractsEnabled && enabled) return Reflect.apply(fn, thisArg, args);
            let result;
            try {
              result = Reflect.apply(fn, thisArg, args);
            } catch (error) {
              try { noteContract(name, key, undefined, true, error); } catch {}
              throw error;
            }
            if (result && (typeof result === 'object' || typeof result === 'function') && typeof result.then === 'function') {
              if (contractsEnabled) observePromise(result, name, key);
            } else {
              try { noteContract(name, key, result, false); } catch {}
            }
            return result;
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
