(function (host) {
  const modules = Object.create(null);
  const previous = globalThis.__turboModuleProxy;
  const calls = host.modules = [];
  host.register = (name, methods) => {
    const target = Object.assign(Object.create(null), methods);
    modules[name] = new Proxy(target, {
      get(obj, key) {
        if (typeof key !== 'string' || ['then', 'toJSON', '__esModule'].includes(key)) return undefined;
        const id = name + '.' + key;
        if (key in obj && typeof obj[key] !== 'function') {
          calls.push(id);
          return obj[key];
        }
        return (...args) => {
          calls.push(id);
          if (!(key in obj)) throw Error('Unimplemented native method ' + id);
          return obj[key](...args);
        };
      }
    });
  };
  globalThis.__turboModuleProxy = name => previous?.(name) ?? modules[name] ?? null;
})(globalThis.__petasos);
