// No URI is ever opened on the host.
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

  // ponytail: service isolation only, no keychain, encryption or biometric prompt.
  // clearState erases this too, even though an iOS keychain item can survive reinstall.
  const secrets = p.persistentMap('secure');
  function id(key, options = {}) {
    if (ios && options.accessGroup) p.unsupported('ExpoSecureStore.accessGroup');
    return JSON.stringify([options.keychainService ?? (ios ? 'app' : 'key_v1'), key]);
  }
  const get = (key, options) => secrets.get(id(key, options)) ?? null;
  function set(value, key, options) {
    if (options?.requireAuthentication) p.unsupported('ExpoSecureStore.requireAuthentication');
    secrets.set(id(key, options), value);
    if (ios) return true;
  }
  p.expoModule('ExpoSecureStore', {
    AFTER_FIRST_UNLOCK: ios ? 0 : undefined, AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: ios ? 1 : undefined,
    ALWAYS: ios ? 2 : undefined, WHEN_PASSCODE_SET_THIS_DEVICE_ONLY: ios ? 3 : undefined,
    ALWAYS_THIS_DEVICE_ONLY: ios ? 4 : undefined, WHEN_UNLOCKED: ios ? 5 : undefined, WHEN_UNLOCKED_THIS_DEVICE_ONLY: ios ? 6 : undefined,
    getValueWithKeySync: get, getValueWithKeyAsync: async (...args) => get(...args),
    setValueWithKeySync: set, setValueWithKeyAsync: async (...args) => set(...args),
    deleteValueWithKeyAsync: async (key, options) => { secrets.delete(id(key, options)); }
  });

  const {documentDirectory, cacheDirectory} = expo.modules.ExponentFileSystem;
  const bundleDirectory = ios ? 'file:///petasos/bundle/' : 'asset://';
  const files = p.persistentMap('files');
  const entries = {
    ...files,
    has: key => roots.includes(key) || files.has(key),
    get(key) {
      if (roots.includes(key)) return root;
      const record = files.get(key);
      if (record?.bytes != null) record.bytes = encode(record.bytes, {encoding: 'base64'});
      return record;
    },
    set(key, record) { files.set(key, {...record, bytes: record.bytes && btoa(binary(record.bytes))}); }
  };
  const path = uri => uri.replace(/\/$/, ''), parent = uri => uri.slice(0, uri.lastIndexOf('/'));
  const fail = (code, message) => { throw Object.assign(new Error(message), {code: 'ERR_' + code}); };
  function put(uri, bytes) {
    const now = Date.now();
    entries.set(uri, {bytes, creationTime: entries.get(uri)?.creationTime ?? now, modificationTime: now});
  }
  const roots = [documentDirectory, cacheDirectory, bundleDirectory].map(path);
  const root = {bytes: null, creationTime: Date.now(), modificationTime: Date.now()};
  const children = uri => [...entries.keys()].filter(key => key.startsWith(uri + '/'));
  const directory = uri => entries.get(uri)?.bytes === null;
  function binary(bytes) {
    let result = '';
    for (const byte of bytes) result += String.fromCharCode(byte);
    return result;
  }
  function encode(value, options) {
    if (typeof value !== 'string') return new Uint8Array(value).slice();
    if (options?.encoding !== 'base64') return new TextEncoder().encode(value);
    return Uint8Array.from(atob(value), c => c.charCodeAt(0));
  }
  class Path extends expo.SharedObject {
    constructor(uri) { super(); this.key = path(uri); }
    get uri() { return this.key + (this instanceof Directory ? '/' : ''); }
    get exists() { return entries.has(this.key) && directory(this.key) === (this instanceof Directory); }
    validatePath() { if (entries.has(this.key) && !this.exists) fail(this instanceof Directory ? 'INVALID_TYPE_DIRECTORY' : 'INVALID_TYPE_FILE', 'Wrong type: ' + this.uri); }
    require() {
      this.validatePath();
      // ponytail: omit the OS and bridge prefixes around filesystem errors.
      if (!this.exists) fail('UNEXPECTED', 'No such file or directory: ' + this.uri);
      return entries.get(this.key);
    }
    get size() {
      if (!this.exists) return this instanceof Directory ? null : 0;
      // ponytail: count file bytes, excluding filesystem overhead.
      return this instanceof Directory ? children(this.key).reduce((n, k) => n + (entries.get(k).bytes?.length ?? 0), 0) : this.require().bytes.length;
    }
    info(options) {
      this.validatePath();
      const result = {exists: this.exists, uri: this.uri};
      if (!this.exists) return result;
      const {creationTime, modificationTime} = this.require();
      if (this instanceof Directory) result.files = this.listAsRecords().map(r => path(r.uri).slice(this.uri.length));
      else if (options?.md5) result.md5 = this.md5;
      return {...result, creationTime, modificationTime, size: this.size};
    }
    create(options = {}) {
      this.validatePath();
      if (this.exists) {
        if (this instanceof Directory && options.idempotent) return;
        if (!options.overwrite) fail(ios ? 'FILE_ALREADY_EXISTS' : 'UNABLE_TO_CREATE', this.uri + ' already exists');
        if (ios && this instanceof Directory) return;
        this.delete();
      }
      const base = parent(this.key);
      if (!directory(base)) {
        if (!options.intermediates || !base.startsWith('file:///petasos/')) fail('UNABLE_TO_CREATE', 'Parent directory does not exist');
        new Directory(base).create(options);
      }
      put(this.key, this instanceof Directory ? null : new Uint8Array());
    }
    delete() {
      if (!this.exists) fail('UNABLE_TO_DELETE', 'Unable to delete file or directory: ' + (ios ? 'path does not exist' : "uri '" + this.uri + "' does not exist"));
      for (const key of children(this.key)) entries.delete(key);
      entries.delete(this.key);
    }
    relocate(to, move, options, exact = false) {
      this.require();
      let dest = to.key;
      if (!exact && to instanceof Directory && (to.exists || this instanceof File)) dest += this.key.slice(this.key.lastIndexOf('/'));
      if (!ios && !exact && to instanceof Directory && !directory(parent(dest)))
        fail('DESTINATION_DOES_NOT_EXIST', 'The destination path does not exist');
      if (!directory(parent(dest)) || (!exact && this instanceof Directory && to instanceof File))
        fail('UNABLE_TO_CREATE', 'Invalid destination: ' + dest);
      if (dest === this.key || dest.startsWith(this.key + '/') || this.key.startsWith(dest + '/'))
        fail('DESTINATION_CONTAINS_SOURCE', 'Overlapping paths');
      if (entries.has(dest)) {
        if (!options?.overwrite) fail('FILE_ALREADY_EXISTS', dest + ' already exists');
        at(dest).delete();
      }
      for (const key of [this.key, ...children(this.key)]) {
        entries.set(dest + key.slice(this.key.length), entries.get(key));
        if (move) entries.delete(key);
      }
      if (move) this.key = dest;
    }
    copySync(to, options) { this.relocate(to, false, options); }
    moveSync(to, options) { this.relocate(to, true, options); }
    async copy(to, options) { this.copySync(to, options); }
    async move(to, options) { this.moveSync(to, options); }
    rename(name) { this.moveSync(new this.constructor(parent(this.key) + '/' + child(name))); }
  }
  function child(name) {
    if (!name || name === '.' || name === '..' || name.includes('/')) fail('UNABLE_TO_CREATE', 'Expected a single path segment');
    return name;
  }
  class Directory extends Path {
    listAsRecords() {
      if (!ios && !entries.has(this.key)) return [];
      this.require();
      return children(this.key).filter(k => parent(k) === this.key).map(k => ({uri: at(k).uri, isDirectory: directory(k)}));
    }
    createFile(name) { const file = new File(this.uri + child(name)); file.create(); return file; }
    createDirectory(name) { const dir = new Directory(this.uri + child(name)); dir.create(); return dir; }
  }
  class File extends Path {
    get modificationTime() { return entries.get(this.key)?.modificationTime ?? null; }
    get lastModified() { return this.modificationTime; }
    get creationTime() { return entries.get(this.key)?.creationTime ?? null; }
    get md5() { return this.exists ? p.unsupported('FileSystemFile.md5') : null; }
    get contentUri() { return ios ? undefined : p.unsupported('FileSystemFile.contentUri'); }
    get type() {
      // ponytail: common extensions only.
      return ({txt: 'text/plain', json: 'application/json', png: 'image/png', jpg: 'image/jpeg', pdf: 'application/pdf'})[this.key.split('.').pop().toLowerCase()] ?? null;
    }
    bytesSync() { return this.require().bytes.slice(); }
    textSync() { const bytes = this.bytesSync(); return new TextDecoder().decode(bytes); }
    base64Sync() { const bytes = this.bytesSync(); return btoa(binary(bytes)); }
    async bytes() { return this.bytesSync(); }
    async text() { return this.textSync(); }
    async base64() { return this.base64Sync(); }
    async write(value, options) { this.writeSync(value, options); }
    writeSync(value, options) {
      this.validatePath();
      const bytes = encode(value, options);
      if (!this.exists) this.create();
      if (!options?.append) return put(this.key, bytes);
      const joined = new Uint8Array(this.size + bytes.length);
      joined.set(this.require().bytes);
      joined.set(bytes, this.size);
      put(this.key, joined);
    }
    async canPreview() { return this.exists ? p.unsupported('FileSystemFile.canPreview') : false; }
    async preview() {
      if (!this.exists) fail('FILE_PREVIEW_FILE_NOT_FOUND', 'File does not exist: ' + this.uri);
      p.unsupported('FileSystemFile.preview');
    }
    async digest() { p.unsupported('FileSystemFile.digest'); }
    open(mode = 'rw') {
      if (!ios && !this.exists && mode !== 'r') this.create();
      this.require();
      if (mode === 'wt') this.writeSync(new Uint8Array());
      const file = this;
      return {
        offset: mode === 'wa' ? file.size : 0,
        get size() { return this.offset === null ? null : file.size; },
        close() { this.offset = null; },
        readBytesSync(length) {
          if (mode.startsWith('w') || this.offset === null) fail('UNABLE_TO_READ_HANDLE', 'File is not readable');
          const bytes = file.require().bytes.slice(this.offset, this.offset + length);
          this.offset += bytes.length;
          return bytes;
        },
        writeBytesSync(bytes) {
          if (mode === 'r' || this.offset === null) fail('UNABLE_TO_WRITE_HANDLE', 'File is not writable');
          const result = new Uint8Array(Math.max(file.size, this.offset + bytes.length));
          result.set(file.require().bytes);
          result.set(bytes, this.offset);
          file.writeSync(result);
          this.offset += bytes.length;
        },
        async readBytes(n) { return this.readBytesSync(n); },
        async writeBytes(bytes) { this.writeBytesSync(bytes); }
      };
    }
  }
  // These constructors are invoked with new, which cannot call the module proxy's arrow function.
  const unsupportedClass = name => class { constructor() { p.unsupported('FileSystem.' + name); } };
  const at = uri => directory(path(uri)) ? new Directory(uri) : new File(uri);
  p.expoModule('FileSystem', {
    FileSystemWatcher: unsupportedClass('FileSystemWatcher'), FileSystemUploadTask: unsupportedClass('FileSystemUploadTask'),
    FileSystemDownloadTask: unsupportedClass('FileSystemDownloadTask'),
    FileSystemFile: File, FileSystemDirectory: Directory, documentDirectory, cacheDirectory, bundleDirectory,
    appleSharedContainers: ios ? {} : undefined, totalDiskSpace: 128e9, availableDiskSpace: 64e9,
    info: uri => ({exists: entries.has(path(uri)), isDirectory: ios && !entries.has(path(uri)) ? null : directory(path(uri))})
  });
  p.expoModule('ExponentFileSystem', {
    bundleDirectory: ios ? bundleDirectory : 'asset:///',
    async getInfoAsync(uri, options) {
      const item = at(uri);
      if (!item.exists) return {exists: false, isDirectory: false};
      const {size, modificationTime} = item.info(options);
      return {uri: item.uri, exists: true, isDirectory: item instanceof Directory, size, modificationTime: modificationTime / 1000};
    },
    async readAsStringAsync(uri, options = {}) {
      const file = new File(uri);
      if (ios && !file.exists) fail('FILE_NOT_EXISTS', "File '" + uri.slice(7) + "' does not exist");
      const {position = 0, length = file.size} = options;
      const bytes = file.bytesSync();
      const range = ios || (options?.position != null && options?.length != null) ? bytes.slice(position, position + length) : bytes;
      return options?.encoding === 'base64' ? btoa(binary(range)) : new TextDecoder().decode(range);
    },
    async writeAsStringAsync(uri, text, options) { new File(uri).writeSync(text, options); },
    async deleteAsync(uri, options) {
      if (!entries.has(path(uri))) {
        if (options?.idempotent) return;
        if (ios) fail('FILE_CANNOT_DELETE', "File '" + uri.slice(7) + "' could not be deleted");
        fail('FILE_SYSTEM_FILE_NOT_FOUND', "File '" + uri + "' could not be deleted because it could not be found");
      }
      at(uri).delete();
    },
    async makeDirectoryAsync(uri, options) { new Directory(uri).create({...options, idempotent: options?.intermediates}); },
    async readDirectoryAsync(uri) {
      const dir = new Directory(uri);
      if (!ios && !dir.exists) fail('FILE_SYSTEM_CANNOT_READ_DIRECTORY', "Uri '" + uri + "' doesn't exist or isn't a directory");
      dir.require();
      return dir.info().files;
    },
    async copyAsync({from, to}) { at(from).relocate(at(to), false, null, true); },
    async moveAsync({from, to}) { at(from).relocate(at(to), true, {overwrite: true}, true); },
    getFreeDiskStorageAsync: async () => 64e9, getTotalDiskCapacityAsync: async () => 128e9
  });
})();
