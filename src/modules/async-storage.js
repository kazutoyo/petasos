// @react-native-async-storage/async-storage (RNCAsyncStorage).
(() => {
  const p = globalThis.__petasos, ios = __petasosConfig.platform === 'ios';
  const data = p.persistentMap('async');
  const object = x => x && typeof x === 'object' && !Array.isArray(x);
  function merge(old, next) {
    for (const [key, value] of Object.entries(next)) {
      if (Object.hasOwn(old, key) && object(old[key]) && object(value)) merge(old[key], value);
      else Object.defineProperty(old, key, {value, enumerable: true, configurable: true, writable: true});
    }
    return old;
  }
  // RNCAsyncStorage.mm and AsyncStorageModule.java use error-first callbacks.
  p.modules.RNCAsyncStorage = {
    multiGet(keys, done) { done(null, keys.map(key => [key, data.get(key) ?? null])); },
    multiSet(pairs, done) { for (const [key, value] of pairs) data.set(key, value); done(null); },
    multiRemove(keys, done) { for (const key of keys) data.delete(key); done(null); },
    multiMerge(pairs, done) {
      // Android wraps the whole batch in a transaction. iOS records errors per entry.
      const changes = new Map(), errors = [];
      for (const [key, value] of pairs) {
        try {
          const previous = changes.get(key) ?? data.get(key);
          if (previous == null) changes.set(key, value);
          else {
            const old = JSON.parse(previous), next = JSON.parse(value);
            if (!object(old) || !object(next)) throw Error('Expected JSON objects');
            changes.set(key, JSON.stringify(merge(old, next)));
          }
        } catch (e) { errors.push({key, message: e.message}); }
      }
      if (ios || !errors.length) for (const [key, value] of changes) data.set(key, value);
      done(errors.length ? errors : null);
    },
    getAllKeys(done) { done(null, [...data.keys()]); },
    clear(done) { data.clear(); done(null); }
  };
})();
