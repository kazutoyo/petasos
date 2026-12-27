// Host.cpp owns the directory, including cleanup for runs without PETASOS_FILES_DIR.
(() => {
  const p = globalThis.__petasos, ios = __petasosConfig.platform === 'ios';
  let storage;
  function db() {
    if (storage) return storage;
    if (!globalThis.NitroModulesProxy) nativeModuleProxy.NitroModules.install();
    const proxy = globalThis.NitroModulesProxy, factory = proxy.createHybridObject('MMKVFactory');
    factory.initializeMMKV(proxy.createHybridObject('MMKVPlatformContext').getBaseDirectory());
    return storage = factory.createMMKV({id: '__petasos_device'});
  }

  // String keys and JSON values. Keep each write local to one entry.
  p.persistentMap = name => {
    const prefix = JSON.stringify(name) + ':';
    return {
      get(key) {
        const value = db().getString(prefix + key);
        if (value != null) return JSON.parse(value);
      },
      has: key => db().contains(prefix + key),
      set(key, value) { db().set(prefix + key, JSON.stringify(value)); return this; },
      delete: key => db().remove(prefix + key),
      keys: () => db().getAllKeys().filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)),
      clear() { for (const key of this.keys()) this.delete(key); }
    };
  };

  const states = p.persistentMap('permissions');
  p.permission = function permission(name, action = 'get') {
    if (ios && name === 'location-always' && (action === 'get' || action === 'request') && permission('location').status === 'denied')
      return permission('location', action);
    const {status = 'undetermined', canAskAgain = true} = states.get(name) ?? {};
    const current = {status, granted: status === 'granted', canAskAgain, expires: 'never'};
    if (action === 'get') return current;
    if (action === 'request') {
      if (current.granted || !canAskAgain) return Promise.resolve(current);
      // A driver can return a promise that resolves when the dialog is answered.
      return Promise.resolve(p.permissionDialog?.(name) ?? 'denied').then(answer => permission(name, answer));
    }
    // ponytail: Android shows a rationale after one refusal, then blocks further prompts.
    if (action === 'undetermined') states.delete(name);
    else states.set(name, {status: action, canAskAgain: action === 'granted' || (!ios && status === 'undetermined')});
    if (name === 'location-always' && action === 'granted') permission('location', 'granted');
    if (name === 'location' && action !== 'granted') states.delete('location-always');
    return permission(name);
  };
})();
