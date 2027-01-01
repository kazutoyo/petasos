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
