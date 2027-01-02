// Operates an app from inside its JavaScript runtime. Plain script: src/pack.mjs puts it in front of any
// React Native bundle, so it may only use globals and must run before the first module of the app.
(function () {
  const config = globalThis.__petasosConfig;
  const petasos = (globalThis.__petasos ??= {});
  const ios = config.platform === 'ios';
  const nativeModules = globalThis.nativeModuleProxy;
  const host = petasos.fantom = nativeModules.NativeFantomCxx;
  // Keep globalThis.nativeFabricUIManager as the original C++ HostObject: UIManagerBinding::getBinding(rt) reads it directly.
  const fabric = globalThis.nativeFabricUIManager;
  const DISCRETE = 3, CONTINUOUS = 4; // NativeEventCategory in React Native's RawEvent.h

  // --- Package versions injected by src/pack.mjs (--app). Unknown versions never assume latest. ---
  const versions = petasos.versions = config.versions ?? {};
  const parseVersion = v => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v ?? ''));
    if (!m) return null;
    return {core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : null};
  };
  petasos.version = pkg => versions[pkg] ?? null;
  petasos.compareVersion = (a, b) => {
    const pa = parseVersion(a), pb = parseVersion(b);
    if (!pa || !pb) return null;
    for (let i = 0; i < 3; i++) if (pa.core[i] !== pb.core[i]) return pa.core[i] < pb.core[i] ? -1 : 1;
    if (!pa.pre && !pb.pre) return 0;
    if (!pa.pre) return 1;
    if (!pb.pre) return -1;
    for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
      if (i >= pa.pre.length) return -1;
      if (i >= pb.pre.length) return 1;
      const sa = pa.pre[i], sb = pb.pre[i];
      if (sa === sb) continue;
      const na = /^\d+$/.test(sa), nb = /^\d+$/.test(sb);
      if (na && nb) return Number(sa) < Number(sb) ? -1 : 1;
      if (na !== nb) return na ? -1 : 1;
      return sa < sb ? -1 : 1;
    }
    return 0;
  };
  petasos.versionGte = (pkg, min) => { const c = petasos.compareVersion(versions[pkg], min); return c !== null && c >= 0; };
  petasos.versionLt = (pkg, max) => { const c = petasos.compareVersion(versions[pkg], max); return c !== null && c < 0; };

  // --- Unified DeviceProfile resolved before app JS runs. Defaults: iPhone 17 (iOS 27.2) and Pixel 9 (Android 15). ---
  const defaultDevice = ios ? {
    platform: 'ios', width: 402, height: 874, scale: 3, fontScale: 1,
    insets: {top: 62, bottom: 34, left: 0, right: 0}, colorScheme: 'light',
    brand: 'Apple', manufacturer: 'Apple', model: 'iPhone 17', modelId: 'iPhone18,3',
    deviceName: 'iPhone', designName: null, productName: null,
    osName: 'iOS', osVersion: '27.2', apiLevel: null, keyboardHeight: 328,
  } : {
    platform: 'android', width: 411.43, height: 923.43, scale: 2.625, fontScale: 1,
    insets: {top: 24, bottom: 24, left: 0, right: 0}, colorScheme: 'light',
    brand: 'google', manufacturer: 'Google', model: 'Pixel 9', modelId: null,
    deviceName: 'Pixel 9', designName: 'tokay', productName: 'tokay',
    osName: 'Android', osVersion: '15', apiLevel: 35, keyboardHeight: 328,
  };
  const envDeviceRaw = nativeModules.PetasosState?.getEnv?.('PETASOS_DEVICE');
  const envDevice = envDeviceRaw ? JSON.parse(envDeviceRaw) : null;
  const deviceOverride = {...config.device, ...envDevice};
  const device = petasos.device = {
    ...defaultDevice, ...deviceOverride,
    insets: {...defaultDevice.insets, ...deviceOverride.insets},
  };
  let surface = null, fiberRoot = null, initialUrl = null, crash = null, exploring = false;

  // --- Clock. Timers, animation frames and performance.now() use monotonic virtual time.
  // Date is a wall clock over it, so clock jumps never retime or fire timers. ---
  const FRAME = 16;
  const RealDate = Date, perfStart = 100_000; // as if the device had been on for a while
  const MAX_WALL_MS = 8_640_000_000_000_000;
  const envClock = config.clock ?? nativeModules.PetasosState?.getEnv?.('PETASOS_CLOCK');
  const parsedClock = envClock == null ? NaN : /^\d+$/.test(String(envClock)) ? Number(envClock) : RealDate.parse(String(envClock));
  const epoch = Number.isFinite(parsedClock) ? parsedClock : RealDate.now();
  let now = 0;
  let wallBase = epoch; // wall-clock milliseconds at monotonic virtual time zero
  let frozenWall = null;
  const wallNow = () => frozenWall ?? wallBase + now;
  config.timestamp = () => perfStart + now;
  let later = []; // native work due at a point in virtual time
  globalThis.Date = class Date extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(wallNow()); }
    static now() { return wallNow(); }
  };
  const invalidClock = message => { throw Object.assign(new Error(message), {code: 'INVALID_ARGUMENT'}); };
  const checkWall = timestamp => {
    if (!Number.isFinite(timestamp) || Math.abs(timestamp) > MAX_WALL_MS) invalidClock('clock time must be a finite Date timestamp in milliseconds');
    return timestamp;
  };
  const parseWall = value => {
    if (typeof value === 'number') return checkWall(value);
    if (typeof value !== 'string' || !value.trim()) invalidClock('clock set needs an ISO-8601 time or epoch milliseconds');
    const text = value.trim();
    return checkWall(/^[+-]?\d+(?:\.\d+)?$/.test(text) ? Number(text) : RealDate.parse(text));
  };
  const setWall = timestamp => {
    checkWall(timestamp);
    if (frozenWall != null) frozenWall = timestamp;
    else wallBase = timestamp - now;
  };
  const skipWall = ms => {
    if (!Number.isFinite(ms) || ms < 0) invalidClock('clock skip needs a non-negative duration in milliseconds');
    checkWall(wallNow() + ms);
    if (frozenWall != null) frozenWall += ms;
    else wallBase += ms;
  };
  const clockStatus = () => ({wallMs: wallNow(), iso: new RealDate(wallNow()).toISOString(), frozen: frozenWall != null, monotonicMs: now});
  const animationSources = (petasos.animationSources ??= []);
  const pendingTimers = new Map();
  const pendingRaf = new Map();
  const activeNativeAnimations = new Set();
  let timersInstrumented = false;
  let rafInstrumented = false;
  let nativeAnimatedInstrumented = false;
  let timerCallDepth = 0;
  let rafCallDepth = 0;
  const isTimerId = id => id !== undefined && id !== null;
  function instrumentGlobal(name, wrap) {
    const desc = Object.getOwnPropertyDescriptor(globalThis, name);
    if (desc && !desc.configurable) {
      if (typeof desc.value === 'function') globalThis[name] = wrap(desc.value);
      return;
    }
    let current = typeof desc?.value === 'function' ? wrap(desc.value) : desc?.value;
    Object.defineProperty(globalThis, name, {
      configurable: true,
      enumerable: desc?.enumerable ?? true,
      get() { return current; },
      set(value) { current = typeof value === 'function' ? wrap(value) : value; },
    });
  }
  function wrapSetTimer(fn, isInterval) {
    timersInstrumented = true;
    return function (...args) {
      if (timerCallDepth > 0) return fn.apply(this, args);
      const [callback, delay] = args;
      const hasCallback = typeof callback === 'function';
      const rawDelay = Number(delay);
      const delayMs = Number.isFinite(rawDelay) && rawDelay > 0 ? rawDelay : 0;
      let id;
      let settled = false;
      const onFire = hasCallback ? function (...cbArgs) {
        if (isInterval) {
          if (isTimerId(id) && pendingTimers.has(id)) pendingTimers.set(id, {at: now + delayMs, interval: delayMs});
        } else {
          settled = true;
          if (isTimerId(id)) pendingTimers.delete(id);
        }
        return callback.apply(this, cbArgs);
      } : callback;
      const callArgs = hasCallback ? [onFire, delay, ...args.slice(2)] : args;
      timerCallDepth++;
      try {
        id = fn.apply(this, callArgs);
      } finally {
        timerCallDepth--;
      }
      if (hasCallback && isTimerId(id) && !settled) {
        pendingTimers.set(id, {at: now + delayMs, interval: isInterval ? delayMs : null});
      }
      return id;
    };
  }
  function wrapClearTimer(fn) {
    return function (...args) {
      const [id] = args;
      if (isTimerId(id)) pendingTimers.delete(id);
      return fn.apply(this, args);
    };
  }
  function wrapRaf(fn) {
    rafInstrumented = true;
    return function (...args) {
      if (rafCallDepth > 0) return fn.apply(this, args);
      const [callback] = args;
      const hasCallback = typeof callback === 'function';
      let id;
      let settled = false;
      const onFrame = hasCallback ? function (...cbArgs) {
        settled = true;
        if (isTimerId(id)) pendingRaf.delete(id);
        return callback.apply(this, cbArgs);
      } : callback;
      const callArgs = hasCallback ? [onFrame, ...args.slice(1)] : args;
      rafCallDepth++;
      try {
        id = fn.apply(this, callArgs);
      } finally {
        rafCallDepth--;
      }
      if (hasCallback && isTimerId(id) && !settled) {
        pendingRaf.set(id, {at: now + FRAME});
      }
      return id;
    };
  }
  function wrapCancelRaf(fn) {
    return function (...args) {
      const [id] = args;
      if (isTimerId(id)) pendingRaf.delete(id);
      return fn.apply(this, args);
    };
  }
  const wrappedNativeAnimatedCache = new WeakMap();
  function wrapNativeAnimated(target) {
    if (!target || typeof target !== 'object') return target;
    if (wrappedNativeAnimatedCache.has(target)) return wrappedNativeAnimatedCache.get(target);
    nativeAnimatedInstrumented = true;
    const cache = Object.create(null);
    const proxy = new Proxy(target, {
      get(t, key) {
        if (typeof key === 'string' && key in cache) return cache[key];
        const value = Reflect.get(t, key, t);
        if (typeof value !== 'function') return value;
        let wrapped;
        if (key === 'startAnimatingNode') {
          wrapped = function (animationId, nodeTag, animConfig, endCallback, ...rest) {
            const hasId = animationId !== undefined && animationId !== null;
            if (hasId) activeNativeAnimations.add(animationId);
            const wrappedEnd = typeof endCallback === 'function' ? function (...cbArgs) {
              if (hasId) activeNativeAnimations.delete(animationId);
              return endCallback.apply(this, cbArgs);
            } : endCallback;
            try {
              return value.call(t, animationId, nodeTag, animConfig, wrappedEnd, ...rest);
            } catch (err) {
              if (hasId) activeNativeAnimations.delete(animationId);
              throw err;
            }
          };
        } else if (key === 'stopAnimation') {
          wrapped = function (animationId, ...rest) {
            if (animationId !== undefined && animationId !== null) activeNativeAnimations.delete(animationId);
            return value.call(t, animationId, ...rest);
          };
        } else {
          wrapped = (...args) => value.apply(t, args);
        }
        if (typeof key === 'string') cache[key] = wrapped;
        return wrapped;
      },
    });
    wrappedNativeAnimatedCache.set(target, proxy);
    return proxy;
  }
  function activitySnapshot() {
    const movingRuns = new Set(moving.values());
    let movingFrames = 0, nextMove = null, nextJob = null;
    for (const job of later) {
      const inMs = Math.max(0, job.at - now);
      if (nextJob == null || inMs < nextJob) nextJob = inMs;
      if (movingRuns.has(job.run)) {
        movingFrames++;
        if (nextMove == null || inMs < nextMove) nextMove = inMs;
      }
    }
    let otherAnimations;
    if (rafInstrumented || nativeAnimatedInstrumented || animationSources.length > 0) {
      let otherCount = pendingRaf.size + activeNativeAnimations.size;
      let nextOther = null;
      for (const raf of pendingRaf.values()) {
        const inMs = Math.max(0, raf.at - now);
        if (nextOther == null || inMs < nextOther) nextOther = inMs;
      }
      if (activeNativeAnimations.size > 0 && (nextOther == null || FRAME < nextOther)) nextOther = FRAME;
      for (const source of animationSources) {
        if (typeof source !== 'function') continue;
        const result = source();
        if (typeof result === 'number') {
          if (Number.isFinite(result) && result > 0) otherCount += result;
        } else if (result && typeof result === 'object') {
          if (Number.isFinite(result.count) && result.count > 0) otherCount += result.count;
          if (Number.isFinite(result.nextInMs) && result.nextInMs >= 0 && (nextOther == null || result.nextInMs < nextOther)) {
            nextOther = result.nextInMs;
          }
        }
      }
      otherAnimations = {status: 'observed', count: otherCount, nextInMs: nextOther};
    } else {
      otherAnimations = {status: 'unknown', count: null, nextInMs: null};
    }
    const IDLE_TIMER_WINDOW_MS = 256;
    let nativeQueue;
    if (timersInstrumented) {
      let nextTimer = null;
      let imminentCount = 0;
      let intervalCount = 0;
      for (const timer of pendingTimers.values()) {
        const inMs = Math.max(0, timer.at - now);
        if (nextTimer == null || inMs < nextTimer) nextTimer = inMs;
        if (timer.interval != null) intervalCount++;
        else if (inMs <= IDLE_TIMER_WINDOW_MS) imminentCount++;
      }
      nativeQueue = {status: 'observed', count: pendingTimers.size, nextInMs: nextTimer, imminentCount, intervalCount};
    } else {
      nativeQueue = {status: 'unknown', count: null, nextInMs: null};
    }
    return {
      monotonicMs: now,
      wallMs: wallNow(),
      animations: {
        moving: {count: moving.size, tags: [...moving.keys()], scheduledFrames: movingFrames, nextInMs: nextMove},
        other: otherAnimations,
      },
      timers: {
        delayedJobs: {count: later.length, nextInMs: nextJob, movingFrames, unclassified: later.length - movingFrames},
        nativeQueue,
      },
    };
  }
  host.setTimerMockEnabled(true);
  instrumentGlobal('setTimeout', fn => wrapSetTimer(fn, false));
  instrumentGlobal('clearTimeout', wrapClearTimer);
  instrumentGlobal('setInterval', fn => wrapSetTimer(fn, true));
  instrumentGlobal('clearInterval', wrapClearTimer);
  instrumentGlobal('requestAnimationFrame', wrapRaf);
  instrumentGlobal('cancelAnimationFrame', wrapCancelRaf);
  const after = (ms, run) => later.push({at: now + ms, run});
  // Runtime tasks drain Hermes promise jobs before the next command.
  petasos.after = (ms, run) => after(ms, () => globalThis.nativeRuntimeScheduler.unstable_scheduleCallback(1, run));
  function advance(ms) {
    // One frame at a time, so timers and animations interleave as on a device.
    for (const end = now + ms; now < end;) {
      now += FRAME;
      globalThis.__petasosUI?.(perfStart + now);
      host.advanceTimers(FRAME);
      flush();
      const due = later.filter(t => t.at <= now).sort((a, b) => a.at - b.at);
      if (due.length) { later = later.filter(t => t.at > now); due.forEach(t => t.run()); }
      host.produceFramesForDuration(FRAME);
      globalThis.__petasosUI?.(perfStart + now, true);
      flush();
      if (recording && surface != null && now % (recording.intervalMs ?? 2 * FRAME) === 0) screenshot(`${recording.dir}/${String(recording.next++).padStart(6, '0')}.png`);
    }
  }
  let redactSecureFields = false;
  let recording = null; // {dir, next, intervalMs}: defaults to capturing every second frame
  function screenshot(path) {
    const drawing = (globalThis.__petasosDrawing = ios ? {layerShadows: true} : {});
    for (const [tag, f] of byTag ?? []) {
      const css = petasos.cssBackground?.(f), own = draws[f.type]?.(f);
      const operations = css || own?.length ? [...css ? [css] : [], ...own ?? []] : own;
      if (redactSecureFields && isInput(f) && inputProps(f).secureTextEntry) {
        // Paint inside the field so ancestor clipping, opacity and modal order still apply.
        // The canvas already applies the transform. Use the untransformed layout size.
        const {width, height} = rectOf(f, undefined, false);
        drawing[tag] = [...operations ?? [], {path: petasos.box(0, 0, width, height), fill: 0xff000000, over: 1}];
      } else if (operations?.length) drawing[tag] = operations;
    }
    globalThis.__petasosHidden = [...byTag?.values() ?? []].flatMap(f => [...covers[f.type]?.(f) ?? []]);
    const overlays = [];
    if (petasos.keyboard()) {
      const field = find(focused);
      overlays.push(...petasos.drawKeyboard(inputProps(field), inputState(field).text));
    }
    if (windows.length) overlays.push(...windows.flatMap(w => w.render().draw));
    if (overlays.length) drawing[0] = overlays;
    host.takeScreenshot(surface).saveToFile(path);
  }
  function parseCommandLog(line) {
    if (!line.startsWith('Command {')) return null;
    const m = /^Command \{.*? tag: (\d+), .*?name: "(\w+)(?:, args: (.*))?"\}$/s.exec(line);
    if (!m) fail('INCOMPATIBLE_REACT_INTERNALS', 'Could not parse Fabric view command log: ' + line.slice(0, 200));
    return {tag: Number(m[1]), name: m[2], args: m[3] ? JSON.parse(m[3]) : []};
  }
  petasos.parseCommandLog = parseCommandLog;
  function takeCommands() {
    if (surface == null) return [];
    // Forward-compatible structured hook when the host exposes NativeFantom::takeCommands directly.
    if (typeof host.takeCommands === 'function') return host.takeCommands(surface);
    return host.takeMountingManagerLogs(surface).map(parseCommandLog).filter(Boolean);
  }
  function flush() {
    // Handling a command can make the app issue another one.
    for (let i = 0; i < 20; i++) {
      host.flushEventQueue();
      host.flushMessageQueue();
      const pending = globalThis.__petasosUI?.(perfStart + now, false);
      if (exiting.size) for (const [view, node] of exiting) {
        const {mounted, opacity} = host.getFabricUpdateProps(view);
        if (!mounted) exiting.delete(view);
        else node.states.hidden = opacity === 0;
      }
      const answered = nativeViews();
      const commands = takeCommands();
      if (!petasos.flushGestures?.() && !pending && !answered && !commands.length) return;
      for (const {tag, name, args} of commands) onCommand(find(tag), name, args);
    }
  }

  // --- Native modules that the host lacks. src/modules and src/expo add more. ---
  // The emitter is missing while no code of the app has asked for it, so nobody listens.
  const emit = (name, body) => globalThis.__rctDeviceEventEmitter?.emit(name, body);
  const emitterMethods = {addListener() {}, removeListeners() {}};
  const metrics = () => ({width: device.width, height: device.height, scale: device.scale, fontScale: device.fontScale});
  const linking = {...emitterMethods, getInitialURL: () => Promise.resolve(initialUrl)};
  const modules = (petasos.modules ??= Object.create(null));

  // A release build ends the app on a fatal error. These two are where native code learns of one, while the bundle loads and
  // later. React Native decides whether an error counts. An app with an error handler of its own that does not pass the error on goes on, as on a device.
  const exception = ({isFatal, message, stack = []}) => {
    if (isFatal) crash = {message, stack: [message, ...stack.map(f => `    at ${f.methodName} (${f.file}:${f.lineNumber}:${f.column})`)].join('\n')};
  };
  globalThis.RN$registerExceptionListener(exception);
  modules.ExceptionsManager = {reportException: exception, dismissRedbox() {}};
  // Surface unhandled promise rejections as warnings without making release-mode apps crash.
  const unhandledRejections = new Map();
  let contractRejectionId = 0;
  const formatRejection = error => {
    try {
      if (error instanceof Error) {
        const stack = error.stack;
        if (typeof stack === 'string' && stack) return stack;
        const name = error.name, message = error.message;
        return `${typeof name === 'string' ? name : 'Error'}: ${typeof message === 'string' ? message : ''}`;
      }
      if (typeof error === 'string') return error;
      if (typeof error === 'symbol') return error.toString();
      return String(error);
    } catch {
      try { return Object.prototype.toString.call(error); } catch { return '[unprintable rejection]'; }
    }
  };
  const recordUnhandledRejection = (id, error) => {
    try {
      const detail = formatRejection(error);
      unhandledRejections.set(id, detail);
      if (typeof globalThis.nativeLoggingHook === 'function') {
        globalThis.nativeLoggingHook(`Possible Unhandled Promise Rejection (id: ${id}): ${detail}`, 2);
      }
    } catch {}
  };
  petasos.reportUnhandledRejection = error => {
    const id = `contract-${++contractRejectionId}`;
    recordUnhandledRejection(id, error);
    return id;
  };
  petasos.clearUnhandledRejection = id => {
    unhandledRejections.delete(id);
  };
  if (typeof globalThis.HermesInternal?.enablePromiseRejectionTracker === 'function') {
    globalThis.HermesInternal.enablePromiseRejectionTracker({
      allRejections: true,
      onUnhandled(id, error) {
        recordUnhandledRejection(id, error);
      },
      onHandled(id) {
        unhandledRejections.delete(id);
      },
    });
  }
  const performance = nativeModules.NativePerformanceCxx;
  modules.NativePerformanceCxx = new Proxy({}, {get: (_, name) => (name === 'now' ? () => perfStart + now : performance[name])});
  // Transparent passthrough for feature flags: RN 0.88 checks cxxNativeAnimatedEnabled() which RN 0.89+ hosts removed,
  // while other optional flags must stay undefined when absent (never wrapped in fail-closed stubs).
  const featureFlags = nativeModules.NativeReactNativeFeatureFlagsCxx;
  if (featureFlags) {
    const cxxNativeAnimatedEnabled = () => true;
    const overrides = Object.create(null);
    const resolveFlag = name => {
      if (Object.hasOwn(overrides, name)) {
        const override = overrides[name];
        return override === petasos.ABSENT ? undefined : override;
      }
      const value = featureFlags[name];
      if (value !== undefined) return value;
      if (name === 'cxxNativeAnimatedEnabled') return cxxNativeAnimatedEnabled;
      return undefined;
    };
    modules.NativeReactNativeFeatureFlagsCxx = new Proxy(Object.create(null), {
      get: (_, name) => resolveFlag(name),
      set: (_, name, value) => { overrides[name] = value; return true; },
      defineProperty: (_, name, desc) => { Object.defineProperty(overrides, name, desc); return true; },
      deleteProperty: (_, name) => { delete overrides[name]; return true; },
      has: (_, name) => typeof name === 'string' && resolveFlag(name) !== undefined,
      ownKeys: () => {
        const keys = new Set();
        for (const k of Reflect.ownKeys(featureFlags)) {
          if (typeof k === 'string' && resolveFlag(k) !== undefined) keys.add(k);
        }
        if (resolveFlag('cxxNativeAnimatedEnabled') !== undefined) keys.add('cxxNativeAnimatedEnabled');
        for (const k of Reflect.ownKeys(overrides)) {
          if (typeof k === 'string' && resolveFlag(k) !== undefined) keys.add(k);
        }
        return [...keys];
      },
      getOwnPropertyDescriptor: (_, name) => {
        if (typeof name !== 'string') return undefined;
        const value = resolveFlag(name);
        if (value === undefined) return undefined;
        return {configurable: true, enumerable: true, writable: true, value};
      },
    });
  }
  modules.DeviceInfo = {...emitterMethods, getConstants: () => ({Dimensions: {window: metrics(), screen: metrics()}, isEdgeToEdge: !ios})};
  modules.AppState = {
    ...emitterMethods,
    getConstants: () => ({initialAppState: 'active'}),
    getCurrentAppState: (success, _error) => success({app_state: 'active'}),
  };
  const parsedRn = parseVersion(versions['react-native']);
  const reactNativeVersion = parsedRn
    ? {major: parsedRn.core[0], minor: parsedRn.core[1], patch: parsedRn.core[2], prerelease: parsedRn.pre ? parsedRn.pre.join('.') : null}
    : (nativeModules.PlatformConstants?.getConstants?.()?.reactNativeVersion ?? {major: 0, minor: 0, patch: 0, prerelease: null});
  const UNBATCHED_ANIMATED_METHODS = new Set([
    'queueAndExecuteBatchedOperations',
    'addListener',
    'removeListeners',
    'startListeningToAnimatedNodeValue',
    'stopListeningToAnimatedNodeValue',
    'getConstants',
    'getValue',
  ]);
  // RN 0.77.1 iOS sends individual NativeAnimated operations without start/finishOperationBatch,
  // leaving completion callbacks unfired in Fantom; auto-batch unbatched calls without nesting explicit batches.
  const wrapNativeAnimatedModule = raw => {
    if (!raw || typeof raw.startOperationBatch !== 'function' || typeof raw.finishOperationBatch !== 'function') {
      return raw;
    }
    let batchDepth = 0;
    const cache = Object.create(null);
    return new Proxy(raw, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (typeof key !== 'string' || typeof value !== 'function') return value;
        if (key in cache) return cache[key];
        let wrapped;
        if (key === 'startOperationBatch') {
          wrapped = (...args) => {
            batchDepth++;
            try {
              return value.apply(target, args);
            } catch (err) {
              batchDepth--;
              throw err;
            }
          };
        } else if (key === 'finishOperationBatch') {
          wrapped = (...args) => {
            try {
              return value.apply(target, args);
            } finally {
              if (batchDepth > 0) batchDepth--;
            }
          };
        } else if (UNBATCHED_ANIMATED_METHODS.has(key) || Object.hasOwn(Object.prototype, key)) {
          wrapped = value.bind(target);
        } else {
          wrapped = (...args) => {
            if (batchDepth > 0) return value.apply(target, args);
            target.startOperationBatch();
            batchDepth++;
            try {
              return value.apply(target, args);
            } finally {
              batchDepth--;
              target.finishOperationBatch();
            }
          };
        }
        cache[key] = wrapped;
        return wrapped;
      },
    });
  };
  const wrappedNativeAnimated = nativeModules.NativeAnimatedModule ? wrapNativeAnimated(nativeModules.NativeAnimatedModule) : null;
  if (wrappedNativeAnimated) modules.NativeAnimatedModule = wrappedNativeAnimated;
  if (ios) {
    if (nativeModules.NativeAnimatedModule) {
      modules.NativeAnimatedTurboModule = wrapNativeAnimated(wrapNativeAnimatedModule(nativeModules.NativeAnimatedModule)); // the name on iOS
    }
    modules.PlatformConstants = {getConstants: () => ({reactNativeVersion, isTesting: false, osVersion: device.osVersion, systemName: device.osName, interfaceIdiom: /ipad/i.test(device.model ?? '') ? 'pad' : 'phone', forceTouchAvailable: false, isMacCatalyst: false})};
    modules.KeyboardObserver = emitterMethods;
    modules.LinkingManager = linking;
  } else {
    modules.PlatformConstants = {getConstants: () => ({
      reactNativeVersion,
      isTesting: false,
      Version: device.apiLevel ?? 35,
      Release: device.osVersion,
      Serial: 'unknown',
      Fingerprint: `${device.brand}/${device.productName ?? 'generic'}/${device.designName ?? 'generic'}:${device.osVersion}`,
      Model: device.model,
      Brand: device.brand,
      Manufacturer: device.manufacturer,
      ServerHost: undefined,
      uiMode: 'normal',
    })};
    modules.IntentAndroid = linking;
  }
  // What the app used and petasos does not have. From then on every command fails, also when the app caught the error:
  // on a phone it would have gone on in another way, so nothing that a test sees afterwards counts.
  const lacking = new Set();
  petasos.unsupported = id => { lacking.add(id); throw Object.assign(new Error('petasos has no ' + id), {code: 'UNSUPPORTED_NATIVE'}); };
  // Parts that a mock knowingly leaves out, while the app can still be tested. They are reported but never fail a command.
  const omissions = new Set();
  petasos.omit = id => omissions.add(id);
  // TurboModuleRegistry asks this function first, and `NativeModules.X` reads the proxy.
  const missing = new Set();
  // Modules that the app does not have on a phone either. ExpoGo is only in the Expo Go app.
  petasos.absent = new Set(['ExpoGo']);
  // An app may do without a module that it asked for with `get` or `requireOptionalNativeModule`. The other two throw, and
  // the app may catch that. Their names are on the stack, unless the bundle is minified. Expo asks for the module of every
  // view and goes on without it, so a view does not count.
  petasos.missing = name => {
    missing.add(name);
    const {stack} = new Error();
    if (!petasos.absent.has(name) && /\b(getEnforcing|requireNativeModule)\b/.test(stack) && !/\brequireNativeView/.test(stack)) lacking.add('native module ' + name);
    return null;
  };
  // For analytics and ads SDKs that only send. The functions in `sends` do nothing, and the report lists the ones the app called.
  petasos.ignored = new Set();
  petasos.ignore = (name, sends, entries = {}) => {
    const send = key => [key, () => { petasos.ignored.add(`${name}.${key}`); return Promise.resolve(null); }];
    modules[name] = {...emitterMethods, getConstants: () => ({}), ...Object.fromEntries(sends.map(send)), ...entries};
  };
  // Four-state module proxy shared by RN and Expo mocks:
  // 1. Implemented (key in target, value !== undefined && !== ABSENT && !== UNIMPLEMENTED) -> value, `in` is true
  // 2. Confirmed absent (`undefined` or `petasos.ABSENT`) -> undefined, `in` is false, hidden from ownKeys
  // 3. Confirmed present but unimplemented (`petasos.UNIMPLEMENTED`) -> stable cached stub that fails with unsupported
  // 4. Unknown (not in target) -> conservative fail-closed stable cached stub that fails with unsupported
  const ABSENT = petasos.ABSENT = Symbol('petasos.absent');
  const UNIMPLEMENTED = petasos.UNIMPLEMENTED = Symbol('petasos.unimplemented');
  petasos.viewConfigs = Object.create(null);
  // React Native's bridgeless interop layer asks these globals for the view-manager config of a non-core component.
  // Native mocks register theirs here, which lets codegenNativeComponent mount the same JS type as on a phone.
  const androidAccessibilityEventTypes = {typeViewFocused: 8, typeWindowStateChanged: 32, typeViewClicked: 1};
  const nativeViewConfigs = Object.create(null);
  const installLegacyUIManagerInterop = () => {
    globalThis.RN$LegacyInterop_UIManager_getConstantsForViewManager = key => nativeViewConfigs[key] ?? null;
    // The bridgeless UIManager copies entries of the constants object onto itself. Supplying this one there is
    // what exposes it as UIManager.getDefaultEventTypes, which the view-config normalizer requires.
    globalThis.RN$LegacyInterop_UIManager_getConstants = () => ({
      // RN 0.77 iOS would replace eager configs with getters for an Android-only method.
      ...(!ios && {
        ViewManagerNames: Object.keys(nativeViewConfigs),
        AccessibilityEventTypes: {...androidAccessibilityEventTypes},
      }),
      getDefaultEventTypes: () => ({}),
      ...nativeViewConfigs,
    });
    globalThis.RN$LegacyInterop_UIManager_getDefaultEventTypes ??= () => ({});
  };
  installLegacyUIManagerInterop();
  petasos.registerNativeView = (name, config) => {
    nativeViewConfigs[name] = config;
    installLegacyUIManagerInterop();
  };
  petasos.wrapModule = (name, target, skipKeys = []) => {
    const stubs = new Map();
    const stub = key => {
      if (!stubs.has(key)) stubs.set(key, () => petasos.unsupported(`${name}.${key}`));
      return stubs.get(key);
    };
    const isAbsent = key => typeof key === 'string' && key in target && (target[key] === undefined || target[key] === ABSENT);
    // Use an extensible virtual target so frozen supplied mocks still permit sentinel substitution without proxy-invariant TypeError.
    const virtual = Object.create(Object.getPrototypeOf(target));
    return new Proxy(virtual, {
      get(_, key, receiver) {
        if (typeof key !== 'string' || skipKeys.includes(key)) return Reflect.get(target, key, target);
        if (key in target) {
          const value = Reflect.get(target, key, target);
          if (value === undefined || value === ABSENT) return undefined;
          if (value === UNIMPLEMENTED) return stub(key);
          return value;
        }
        return stub(key);
      },
      set(_, key, value) {
        return Reflect.set(target, key, value, target);
      },
      defineProperty(_, key, descriptor) {
        return Reflect.defineProperty(target, key, descriptor);
      },
      deleteProperty(_, key) {
        return Reflect.deleteProperty(target, key);
      },
      has(_, key) {
        if (typeof key !== 'string') return key in target;
        return key in target && !isAbsent(key);
      },
      ownKeys() {
        return Reflect.ownKeys(target).filter(key => !isAbsent(key));
      },
      getOwnPropertyDescriptor(_, key) {
        if (isAbsent(key)) return undefined;
        const desc = Reflect.getOwnPropertyDescriptor(target, key);
        if (!desc) return undefined;
        return {...desc, configurable: true};
      },
    });
  };
  const whole = new WeakMap(), complete = new Set(['NativePerformanceCxx', 'NativeReactNativeFeatureFlagsCxx', ...(wrappedNativeAnimated ? ['NativeAnimatedModule', 'NativeAnimatedTurboModule'] : [])]); // these answer for themselves
  const guarded = name => {
    const module = modules[name];
    if (!module || complete.has(name)) return module;
    if (!whole.has(module)) whole.set(module, petasos.wrapModule(name, module, ['then', 'toJSON', '__esModule', 'getConstants']));
    return whole.get(module);
  };
  // Partial merge helper for RN TurboModule/NativeModules JS mocks, mirroring `expoModule`.
  petasos.nativeModule = (name, entries) => {
    if (modules[name]) Object.assign(modules[name], entries);
    else modules[name] = {...entries};
    return guarded(name);
  };
  globalThis.__turboModuleProxy = name => {
    if (petasos.absent.has(name)) return null;
    return guarded(name) ?? nativeModules[name] ?? petasos.missing(name);
  };
  petasos.native = nativeModules;
  globalThis.nativeModuleProxy = new Proxy({}, {
    get: (_, name) => (typeof name === 'string' ? globalThis.__turboModuleProxy(name) : undefined),
    has: (_, name) => typeof name === 'string' && !petasos.absent.has(name) && (name in modules || name in nativeModules),
  });

  // --- View tree & React/Fabric fiber adapter. Isolated here so RN internal changes fail loudly. ---
  const fiberAdapter = petasos.fiberAdapter = {
    HOST: 5, HOST_TEXT: 6, OFFSCREEN: 22,
    containerTag: root => root?.containerInfo?.containerTag ?? root?.containerInfo,
    isHost: f => f?.tag === fiberAdapter.HOST,
    isHostText: f => f?.tag === fiberAdapter.HOST_TEXT,
    isHiddenOffscreen: f => f?.tag === fiberAdapter.OFFSCREEN && f.memoizedState !== null,
    assertHostShape(f) {
      const sn = f.stateNode;
      if (!sn) return;
      const canonical = sn.canonical;
      if (!canonical || typeof canonical.nativeTag !== 'number' || canonical.currentProps == null) {
        fail('INCOMPATIBLE_REACT_INTERNALS', `Unexpected React Fabric host fiber shape for <${String(f.type)}>. React Native internals may have changed.`);
      }
    },
    tagOf: f => f.stateNode.canonical.nativeTag,
    propsOf: f => f.stateNode.canonical.currentProps,
    nodeOf: f => f.stateNode.node,
  };
  const exiting = new Map();
  let nextRendererId = 1;
  globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__ ??= {
    renderers: new Map(), supportsFiber: true, isDisabled: false, checkDCE() {},
    inject(renderer) {
      const id = nextRendererId++;
      this.renderers.set(id, renderer);
      return id;
    },
    onCommitFiberRoot(_, root) {
      const tag = fiberAdapter.containerTag(root);
      if (tag === surface) {
        fiberRoot = root; byTag = null; committed = true;
        if (profiling) recordProfileCommit(root);
      }
    },
    onCommitFiberUnmount(_, f) {
      if (profiling) recordProfileUnmount(f);
      if (f.type === 'SkiaPictureView') petasos.releaseSkiaView?.(propsOf(f).nativeID);
      if (!globalThis.__petasosUI || !fiberAdapter.isHost(f) || !f.stateNode) return;
      fiberAdapter.assertHostShape(f);
      const p = propsOf(f);
      if (!p.testID && !p.accessible && !isText(f)) return;
      const node = {id: String(tagOf(f)), testId: p.testID, role: roleOf(f, p), rect: rectOf(f),
        states: {hidden: false}, children: []};
      if (isText(f)) node.text = textIn(f);
      else if (p.accessible) node.name = spoken(f);
      exiting.set(fiberAdapter.nodeOf(f), node);
    },
    onPostCommitFiberRoot() {}, onScheduleFiberRoot() {},
  };
  function children(fiber, out = []) {
    for (let f = fiber?.child; f; f = f.sibling) {
      if (fiberAdapter.isHost(f)) out.push(f);
      else if (!fiberAdapter.isHiddenOffscreen(f)) children(f, out);
    }
    return out;
  }
  const tagOf = fiberAdapter.tagOf;
  const propsOf = fiberAdapter.propsOf;
  let byTag = null; // built once per commit
  function index(fiber) {
    for (let f = fiber?.child; f; f = f.sibling) {
      if (fiberAdapter.isHost(f)) {
        fiberAdapter.assertHostShape(f);
        byTag.set(tagOf(f), f);
      }
      if (!fiberAdapter.isHiddenOffscreen(f)) index(f);
    }
  }
  const find = tag => { if (!byTag) { byTag = new Map(); index(fiberRoot?.current); } return byTag.get(Number(tag)) ?? null; };

  // --- Inspection and opt-in render profiling. These commands read fibers only; they never scroll, focus, flush or advance time. ---
  const shortText = (value, max = 120) => {
    if (value == null) return undefined;
    const text = String(value);
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
  };
  const fiberKinds = {
    0: 'function', 1: 'class', 2: 'function', 3: 'root', 5: 'host', 6: 'host-text', 7: 'fragment',
    8: 'mode', 9: 'context-consumer', 10: 'context-provider', 11: 'forward-ref', 12: 'profiler',
    13: 'suspense', 14: 'memo', 15: 'memo', 16: 'lazy', 19: 'suspense-list', 22: 'offscreen',
    26: 'host', 27: 'host', 29: 'throw', 30: 'view-transition', 31: 'activity',
  };
  const fiberKind = f => fiberKinds[f?.tag] ?? `fiber-${f?.tag ?? 'unknown'}`;
  function typeName(type, depth = 0) {
    if (type == null || depth > 4) return null;
    if (typeof type === 'string') return type;
    if (typeof type === 'function') return type.displayName || type.name || null;
    if (typeof type === 'object') {
      if (type.displayName) return type.displayName;
      if (type.render) {
        const render = typeName(type.render, depth + 1);
        return render ? `ForwardRef(${render})` : 'ForwardRef';
      }
      if (type.type) return typeName(type.type, depth + 1);
    }
    return null;
  }
  const fiberName = f => typeName(f?.type) ?? (fiberKinds[f?.tag] ? fiberKind(f) : 'unknown');
  function debugSourceOf(f) {
    const source = f?._debugSource;
    if (!source || typeof source !== 'object') return null;
    const fileName = typeof source.fileName === 'string' ? source.fileName : null;
    if (!fileName) return null;
    return {
      fileName,
      ...(typeof source.lineNumber === 'number' && {lineNumber: source.lineNumber}),
      ...(typeof source.columnNumber === 'number' && {columnNumber: source.columnNumber}),
    };
  }
  const REACT_INTERNAL_FRAME_RE = /(?:\breactStackBottomFrame\b|\bfakeJSXCallSite\b|\bjsxDEV\b|\bjsxs?\b|\bcreateElement(?:WithValidation)?\b|\brenderWithHooks\b|\bbeginWork\b|\bperformUnitOfWork\b|node_modules\/(?:react|react-dom|react-reconciler|scheduler)\/|jsx-(?:dev-)?runtime|react\/cjs\/|Libraries\/Renderer\/)/;
  function debugStackLocationOf(f) {
    const raw = f?._debugStack;
    const stack = typeof raw === 'string' ? raw : (raw && typeof raw.stack === 'string' ? raw.stack : null);
    if (!stack) return null;
    const lines = stack.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line || REACT_INTERNAL_FRAME_RE.test(line)) continue;
      // Match V8/Hermes (`at fn (file:line:col)` / `at file:line:col`) and JSC (`fn@file:line:col`).
      const match = /\(([^()]+):(\d+):(\d+)\)$/.exec(line)
        ?? /^at\s+(\S+):(\d+):(\d+)$/.exec(line)
        ?? /@([^@]+):(\d+):(\d+)$/.exec(line);
      if (!match) continue;
      const lineNumber = Number(match[2]);
      const rawColumn = Number(match[3]);
      if (!Number.isInteger(lineNumber) || lineNumber < 1 || !Number.isInteger(rawColumn) || rawColumn < 0) continue;
      return {
        lineNumber,
        columnNumber: Math.max(0, rawColumn - 1),
      };
    }
    return null;
  }
  function fiberAncestry(f, limit = 32) {
    const ancestry = [];
    let current = f, truncated = false;
    for (let depth = 0; current && depth < limit; depth++, current = current.return) {
      const hostFiber = fiberAdapter.isHost(current);
      const entry = {depth, kind: fiberKind(current), name: fiberName(current)};
      if (hostFiber) {
        try { entry.hostTag = String(tagOf(current)); } catch {}
      }
      const source = debugSourceOf(current);
      if (source) {
        entry.source = source;
      } else {
        const generated = debugStackLocationOf(current);
        if (generated) entry.generatedSource = generated;
      }
      ancestry.push(entry);
    }
    if (current) truncated = true;
    return {ancestry, truncated, sourceAvailable: ancestry.some(entry => entry.source)};
  }
  function inspectIdentity(f) {
    const control = controls.get(f), p = control?.props ?? propsOf(f);
    const secure = isInput(f) && !!p.secureTextEntry;
    const label = p.accessibilityLabel ?? p['aria-label'];
    let text;
    if (!secure) {
      if (control?.text != null) text = control.text;
      else if (isText(f)) text = textIn(f);
    }
    const role = roleOf(f, p);
    return {
      id: String(tagOf(f)), type: String(f.type), role,
      ...(p.testID != null && {testId: shortText(p.testID)}),
      ...(label != null && {name: shortText(label)}),
      ...(text && {text: shortText(text)}),
      ...(secure && {secure: true}),
      rect: rectOf(f),
    };
  }
  function nearestMeaningfulAncestor(f) {
    for (let current = parentView(f); current; current = parentView(current)) {
      const control = controls.get(current), p = control?.props ?? propsOf(current);
      if (p.testID != null || p.accessible === true || p.accessibilityLabel != null || p['aria-label'] != null || control?.press || control?.input) return current;
    }
    return null;
  }
  function inspectBounds(f) {
    const rect = rectOf(f), visible = visibleRect(f);
    return {
      rect, visibleRect: visible, viewport: screen(),
      center: center(visible.width > 0 && visible.height > 0 ? visible : rect),
    };
  }
  function hiddenCover(f) {
    for (let current = f; current; current = parentView(current)) {
      if (hidden(current)) return parentView(current);
    }
    return null;
  }
  function hitDiagnosis(f) {
    const bounds = inspectBounds(f), visible = bounds.visibleRect, point = center(visible);
    const p = controls.get(f)?.props ?? propsOf(f), style = styleOf(p);
    const updates = host.getFabricUpdateProps(f.stateNode.node);
    const opacity = host.getDirectManipulationProps(f.stateNode.node).opacity ?? updates.opacity ?? style.opacity;
    let reason = null, covering = null, hitTarget = null, coveringWindow = null;
    if (isDisabled(f)) reason = 'disabled';
    else if (opacity === 0) reason = 'transparent';
    else if ((covering = hiddenCover(f))) reason = 'hidden by a containing view';
    else if (!(visible.width > 0 && visible.height > 0)) {
      const onScreen = intersect(bounds.rect, screen());
      reason = !(bounds.rect.width > 0 && bounds.rect.height > 0) ? 'zero-sized'
        : !(onScreen.width > 0 && onScreen.height > 0) ? 'off screen'
        : 'clipped by an ancestor';
    } else if (underKeyboard(visible)) reason = 'covered by the keyboard';
    else if ((coveringWindow = topWindow())) {
      // A window of the operating system takes every touch while it is open, modal or not:
      // tapAt sends the touch to tapWindow even when the point is outside the frame of a nonmodal window.
      reason = 'covered by a window of the operating system';
    } else {
      const presented = topPresented();
      if (presented && !within(f, presented)) {
        reason = 'covered by a presented view';
        covering = presented;
      } else {
        hitTarget = hit(point);
        if (!hitTarget) reason = 'no view receives a touch at the visible center';
        else if (!(within(hitTarget, f) || within(f, hitTarget))) {
          reason = 'covered by another view';
          covering = hitTarget;
        }
      }
    }
    const coveringAncestor = covering && nearestMeaningfulAncestor(covering);
    return {
      actionable: !reason,
      ...(reason && {reason}),
      point,
      ...(hitTarget && {hitTarget: inspectIdentity(hitTarget)}),
      ...(covering && {coveringView: inspectIdentity(covering)}),
      ...(coveringAncestor && coveringAncestor !== covering && {coveringAncestor: inspectIdentity(coveringAncestor)}),
      ...(coveringWindow && {coveringWindow: windowSummary(coveringWindow)}),
      sideEffects: 'none: this diagnosis does not scroll, focus, dispatch events or advance time',
    };
  }
  function inspectHostView(f) {
    const secure = isInput(f) && !!(controls.get(f)?.props ?? propsOf(f)).secureTextEntry;
    return {
      id: String(tagOf(f)),
      ...inspectIdentity(f),
      bounds: inspectBounds(f),
      states: {
        disabled: isDisabled(f),
        focused: focused === tagOf(f),
        secure,
      },
      hitTest: hitDiagnosis(f),
      fiber: fiberAncestry(f),
    };
  }
  const VERIFY_INTERACTIVE_ROLES = new Set([
    'button', 'link', 'tab', 'menuitem', 'switch', 'checkbox', 'radio', 'combobox', 'textbox', 'searchbox',
  ]);
  // Read-only mounted-tree diagnosis for reachability failures. Never mutates state, scrolls, focuses, or exposes secure/input values.
  function diagnoseTarget({testId, label, role, any, limit = 5} = {}) {
    for (const [k, v] of [['testId', testId], ['label', label], ['role', role], ['any', any]]) {
      if (v !== undefined && typeof v !== 'string') fail('INVALID_ARGUMENT', `diagnoseTarget.${k} must be a string`);
    }
    if (testId === undefined && label === undefined && role === undefined && any === undefined) {
      fail('INVALID_ARGUMENT', 'diagnoseTarget needs at least one of testId, label, role, or any');
    }
    const maxMatches = Math.max(1, Math.min(50, Math.trunc(Number(limit) || 5)));
    if (!fiberRoot?.current) return {mounted: false, matchCount: 0, matches: []};
    find(0);
    const matched = [];
    for (const f of byTag.values()) {
      const control = controls.get(f), p = control?.props ?? propsOf(f);
      const secure = isInput(f) && !!p.secureTextEntry;
      const rawRole = roleOf(f, p);
      const pressable = !!(control?.press || p.onStartShouldSetResponder || p.onPress);
      const scrollable = isScroll(f);
      const effectiveRole = scrollable ? 'scrollview' : rawRole === 'generic' && pressable ? 'pressable' : rawRole;
      const interactive = VERIFY_INTERACTIVE_ROLES.has(effectiveRole) || pressable || scrollable;
      const ownLabel = p.accessibilityLabel ?? p['aria-label'];
      const text = secure ? undefined : (control?.text != null ? control.text : isText(f) ? textIn(f) : undefined);
      const placeholder = isInput(f) ? p.placeholder : undefined;
      const hasAccessible = p.accessible === true || isInput(f);
      const computedName = ownLabel != null
        ? ownLabel
        : (!text && !isInput(f) && (hasAccessible || (!ios && givenRole(f, p) != null) || pressable) ? spoken(f) : undefined);
      const displayLabel = ownLabel ?? text ?? placeholder ?? computedName;
      if (testId !== undefined && p.testID !== testId) continue;
      if (role !== undefined && effectiveRole !== role && rawRole !== role) continue;
      if (label !== undefined && !(displayLabel === label || ownLabel === label || text === label || placeholder === label || computedName === label)) continue;
      if (any !== undefined && !(p.testID === any || displayLabel === any || ownLabel === any || text === any || placeholder === any || computedName === any)) continue;
      matched.push({f, interactive, effectiveRole});
    }
    const allowCollapse = testId === undefined && (
      role === undefined || VERIFY_INTERACTIVE_ROLES.has(role) || role === 'pressable' || role === 'scrollview'
    );
    let collapsed = matched;
    if (allowCollapse && matched.length > 1) {
      const byFiber = new Map(matched.map(entry => [entry.f, entry]));
      const ancestorTags = new Map();
      for (const entry of matched) {
        const set = new Set();
        for (let anc = parentView(entry.f); anc; anc = parentView(anc)) set.add(tagOf(anc));
        ancestorTags.set(entry.f, set);
      }
      const leaves = matched.filter(m => !matched.some(other => other !== m && ancestorTags.get(other.f).has(tagOf(m.f))));
      const picked = [], seen = new Set();
      for (const leaf of leaves) {
        const chain = [];
        for (let anc = parentView(leaf.f); anc; anc = parentView(anc)) {
          const matchAnc = byFiber.get(anc);
          if (matchAnc && !leaves.some(other => other !== leaf && ancestorTags.get(other.f).has(tagOf(anc)))) {
            chain.unshift(matchAnc);
          }
        }
        chain.push(leaf);
        let chosen = leaf;
        for (let i = chain.length - 1; i >= 0; i--) {
          if (chain[i].interactive) { chosen = chain[i]; break; }
        }
        const tag = tagOf(chosen.f);
        if (!seen.has(tag)) { seen.add(tag); picked.push(chosen); }
      }
      collapsed = picked;
    }
    const top = topPresented();
    const eps = 1;
    const matches = collapsed.slice(0, maxMatches).map(({f, interactive, effectiveRole}) => {
      const rawId = inspectIdentity(f);
      const identity = {
        id: rawId.id,
        type: rawId.type,
        role: effectiveRole,
        ...(rawId.testId != null && {testId: rawId.testId}),
        ...(rawId.name != null && {name: rawId.name}),
        ...(rawId.text != null && {text: rawId.text}),
        ...(rawId.secure && {secure: true}),
      };
      const fullBounds = inspectBounds(f);
      const rect = fullBounds.rect, visible = fullBounds.visibleRect, viewport = fullBounds.viewport;
      const ht = hitDiagnosis(f);
      let actionable = ht.actionable, htReason = ht.reason;
      if (actionable) {
        for (let anc = parentView(f); anc; anc = parentView(anc)) {
          const ap = controls.get(anc)?.props ?? propsOf(anc);
          const au = host.getFabricUpdateProps(anc.stateNode.node);
          const aop = host.getDirectManipulationProps(anc.stateNode.node).opacity ?? au.opacity ?? styleOf(ap).opacity;
          if (aop === 0) { actionable = false; htReason = 'transparent'; break; }
          if (anc === top) break;
        }
      }
      const hitTest = {
        actionable,
        ...(htReason !== undefined && {reason: htReason}),
        ...(ht.coveringView && {coveringView: ht.coveringView}),
        ...(ht.coveringAncestor && {coveringAncestor: ht.coveringAncestor}),
        ...(ht.coveringWindow && {coveringWindow: ht.coveringWindow}),
      };
      const edges = [];
      const hasSize = rect.width > 0 && rect.height > 0;
      if (hasSize) {
        if (visible.width <= 0 || visible.height <= 0) {
          if (rect.y < -eps) edges.push('top');
          if (rect.y + rect.height > viewport.height + eps) edges.push('bottom');
          if (rect.x < -eps) edges.push('left');
          if (rect.x + rect.width > viewport.width + eps) edges.push('right');
        } else {
          if (visible.y > rect.y + eps) edges.push('top');
          if (visible.y + visible.height < rect.y + rect.height - eps) edges.push('bottom');
          if (visible.x > rect.x + eps) edges.push('left');
          if (visible.x + visible.width < rect.x + rect.width - eps) edges.push('right');
        }
      }
      const rectArea = Math.max(0, rect.width) * Math.max(0, rect.height);
      const visArea = Math.max(0, visible.width) * Math.max(0, visible.height);
      const visibleRatio = rectArea > 0 ? Math.min(1, visArea / rectArea) : 0;
      let clippingAncestor;
      let running = rect;
      for (let anc = parentView(f); anc; anc = parentView(anc)) {
        if (clips(anc)) {
          const ar = rectOf(anc);
          const next = intersect(running, ar);
          if (next.width < running.width - eps || next.height < running.height - eps) {
            const ap = controls.get(anc)?.props ?? propsOf(anc);
            clippingAncestor = {
              id: String(tagOf(anc)),
              type: String(anc.type),
              role: roleOf(anc, ap),
              ...(ap.testID != null && {testId: shortText(ap.testID)}),
              rect: ar,
            };
            break;
          }
          running = next;
        }
        if (anc === top) break;
      }
      if (hasSize && !edges.length && (visible.width <= 0 || visible.height <= 0) && clippingAncestor) {
        const cr = clippingAncestor.rect;
        if (rect.y < cr.y - eps) edges.push('top');
        if (rect.y + rect.height > cr.y + cr.height + eps) edges.push('bottom');
        if (rect.x < cr.x - eps) edges.push('left');
        if (rect.x + rect.width > cr.x + cr.width + eps) edges.push('right');
      }
      const clipped = hasSize && (visible.width < rect.width - eps || visible.height < rect.height - eps);
      const scrollAncestors = [];
      for (let anc = parentView(f); anc; anc = parentView(anc)) {
        if (isScroll(anc)) {
          const ap = controls.get(anc)?.props ?? propsOf(anc);
          const s = scrollInfo(anc);
          const scrollEnabled = ap.scrollEnabled !== false;
          const horizontal = ap.horizontal === true;
          const frameHeight = s?.frame?.height ?? rectOf(anc).height;
          const contentHeight = s?.content?.height ?? frameHeight;
          const canScrollY = !!s && scrollEnabled && !horizontal && (s.maxY - s.minY) > 0.5;
          const canScrollX = !!s && scrollEnabled && horizontal && s.maxX > 0.5;
          scrollAncestors.push({
            id: String(tagOf(anc)),
            ...(ap.testID != null && {testId: shortText(ap.testID)}),
            horizontal,
            scrollEnabled,
            canScrollY,
            canScrollX,
            frameHeight,
            contentHeight,
          });
        }
        if (anc === top) break;
      }
      const fa = fiberAncestry(f);
      const firstSource = fa.ancestry.find(entry => entry.source)?.source;
      const fiber = {
        ancestry: fa.ancestry.map(entry => entry.name),
        sourceAvailable: fa.sourceAvailable,
        ...(firstSource && {source: firstSource}),
      };
      return {
        identity,
        interactive,
        bounds: {rect, visibleRect: visible, viewport},
        hitTest,
        clipping: {
          clipped,
          edges,
          visibleRatio,
          ...(clippingAncestor && {clippingAncestor}),
        },
        scrollAncestors,
        fiber,
      };
    });
    return {
      mounted: collapsed.length > 0,
      matchCount: collapsed.length,
      matches,
    };
  }

  // --- Inspection of synthetic controls. Header items and the items of operating-system windows are visible and pressable
  // but have no host view, so get() cannot find them. The diagnosis below reads the same state the tap path uses —
  // tapWindow for window items, headerAt for header items — and says when interception cannot be answered. ---
  function windowSummary(w) {
    const frame = w.render?.().frame;
    return {modal: !!w.modal, ...(frame && {frame})};
  }
  function syntheticIdentity(node) {
    return {
      ...(node.id != null && {id: String(node.id)}),
      ...(node.key != null && {key: String(node.key)}),
      ...(node.role && {role: node.role}),
      ...(node.name != null && {name: shortText(node.name)}),
      ...(node.text != null && {text: shortText(node.text)}),
      ...(node.testId != null && {testId: shortText(node.testId)}),
      ...(node.value != null && {value: shortText(node.value)}),
      rect: node.rect,
    };
  }
  const NO_TOUCH = 'none: this diagnosis does not scroll, focus, dispatch events or advance time';
  function findWindowItem(id) {
    const rest = String(id).slice('window-'.length), dash = rest.indexOf('-');
    const win = dash < 0 ? rest : rest.slice(0, dash), key = dash < 0 ? '' : rest.slice(dash + 1);
    const w = windows.find(w => String(w.id) === win);
    if (!w) fail('NODE_STALE', `view ${id} is no longer on screen`);
    const {frame, items} = w.render();
    const item = items.find(item => String(item.key) === key);
    if (!item) fail('NODE_STALE', `view ${id} is no longer on screen`);
    return {w, frame, items, item};
  }
  // Items are not clipped by the frame of their window: a dismiss region deliberately covers the whole screen outside it.
  function windowItemBounds(frame, item) {
    const visible = intersect(item.rect, screen());
    return {rect: item.rect, visibleRect: visible, viewport: screen(), center: center(visible.width > 0 && visible.height > 0 ? visible : item.rect)};
  }
  function windowItemHit(w, frame, items, item) {
    const visible = windowItemBounds(frame, item).visibleRect, point = center(visible.width > 0 && visible.height > 0 ? visible : item.rect);
    const answer = extra => ({point, sideEffects: NO_TOUCH, ...extra});
    if (item.states?.disabled) return answer({actionable: false, reason: 'disabled'});
    if (!(visible.width > 0 && visible.height > 0))
      return answer({actionable: false, reason: !(item.rect.width > 0 && item.rect.height > 0) ? 'zero-sized' : 'off screen'});
    const top = topWindow();
    if (top !== w) return answer({actionable: false, reason: 'covered by another window', coveringWindow: windowSummary(top)});
    if (!item.press) return answer({actionable: null, unsupported: {code: 'no-press-action',
      detail: 'This window item has no press action, so no tap can reach it and there is no interception to compare. Tapping it does nothing.'}});
    const hitItem = items.findLast(it => it.press && contains(it.rect, point));
    if (hitItem === item) return answer({actionable: true, hitTarget: syntheticIdentity(item)});
    if (hitItem) return answer({actionable: false, reason: 'covered by another item in the window', hitTarget: syntheticIdentity(hitItem), coveringItem: syntheticIdentity(hitItem)});
    return answer({actionable: false, reason: 'no item receives a touch at the visible center'});
  }
  function inspectWindowItem(id) {
    const {w, frame, items, item} = findWindowItem(id);
    return {
      id: String(id),
      synthetic: 'window-item',
      ...syntheticIdentity(item),
      bounds: windowItemBounds(frame, item),
      states: {disabled: !!item.states?.disabled, focused: false, secure: false, ...item.states},
      hitTest: windowItemHit(w, frame, items, item),
      fiber: {supported: false, reason: 'synthetic-control',
        detail: 'An item of an operating-system window is not a React view, so it has no fiber ancestry or source location.'},
    };
  }
  function headerOwner(item) {
    const f = item.screen ?? item.config;
    return f ? find(tagOf(f)) : null;
  }
  function headerItemBounds(item) {
    const rect = item.node.rect;
    let visible = intersect(rect, screen());
    const owner = headerOwner(item);
    if (item.screen ?? item.config) visible = owner ? intersect(visible, visibleRect(owner)) : {x: visible.x, y: visible.y, width: 0, height: 0};
    return {rect, visibleRect: visible, viewport: screen(), center: center(visible.width > 0 && visible.height > 0 ? visible : rect)};
  }
  function headerItemHit(item) {
    const bounds = headerItemBounds(item), visible = bounds.visibleRect, point = bounds.center;
    const answer = extra => ({point, sideEffects: NO_TOUCH, ...extra});
    if (item.node.states?.disabled) return answer({actionable: false, reason: 'disabled'});
    const owner = headerOwner(item);
    if (owner && petasos.hidden(owner)) return answer({actionable: false, reason: 'hidden by a containing view'});
    if (!(visible.width > 0 && visible.height > 0)) {
      const onScreen = intersect(item.node.rect, screen());
      return answer({actionable: false, reason: !(item.node.rect.width > 0 && item.node.rect.height > 0) ? 'zero-sized'
        : !(onScreen.width > 0 && onScreen.height > 0) ? 'off screen' : 'clipped by an ancestor'});
    }
    if (underKeyboard(visible)) return answer({actionable: false, reason: 'covered by the keyboard'});
    const top = topWindow();
    if (top) return answer({actionable: false, reason: 'covered by a window of the operating system', coveringWindow: windowSummary(top)});
    const presented = topPresented();
    if (presented && !(item.screen && within(item.screen, presented)))
      return answer({actionable: false, reason: 'covered by a presented view', coveringView: inspectIdentity(presented)});
    if (!item.press) return answer({actionable: null, unsupported: {code: 'no-press-action',
      detail: 'This synthetic control has no press action, so no tap can reach it and there is no interception to compare. Tapping it does nothing.'}});
    const f = hit(point);
    if (!f) return answer({actionable: false, reason: 'no view receives a touch at the visible center'});
    if (!(item.screen && within(f, item.screen)))
      return answer({actionable: false, reason: 'covered by another view', hitTarget: inspectIdentity(f), coveringView: inspectIdentity(f)});
    const reached = [...headerItems.values()].findLast(it => it.press && it.screen && !(presented && !within(it.screen, presented)) && within(f, it.screen) && contains(it.node.rect, point));
    if (!reached || reached === item) return answer({actionable: true, hitTarget: syntheticIdentity(item.node)});
    return answer({actionable: false, reason: 'covered by another item', hitTarget: syntheticIdentity(reached.node), coveringItem: syntheticIdentity(reached.node)});
  }
  function inspectHeaderItem(id) {
    const item = headerItems.get(String(id));
    if (!item) fail('NODE_STALE', `view ${id} is no longer on screen`);
    const ownerFiber = item.config ?? item.screen;
    let owner;
    try { if (ownerFiber && find(tagOf(ownerFiber))) owner = inspectIdentity(ownerFiber); } catch {}
    return {
      id: String(id),
      synthetic: 'header-item',
      ...syntheticIdentity(item.node),
      bounds: headerItemBounds(item),
      states: {disabled: !!item.node.states?.disabled, focused: false, secure: false, ...item.node.states},
      hitTest: headerItemHit(item),
      fiber: {supported: false, reason: 'synthetic-control',
        detail: 'A synthetic control is not a React view of its own, so it has no fiber ancestry or source location. The owner is the nearest React view.',
        ...(owner && {owner})},
    };
  }

  // Render profiling is deliberately opt-in. Outside profiling the only cost is two null checks in commit hooks.
  const PROFILE_MAX_COMPONENTS = 512, PROFILE_MAX_COMPONENT_OUTPUT = 100, PROFILE_MAX_COMMITS = 100;
  const PROFILE_MAX_KEYS = 32, PROFILE_MAX_EVIDENCE = 12, PROFILE_SCAN_LIMIT = 20000;
  let profiling = null;
  const profileIds = new WeakMap();
  let nextProfileId = 1;
  function profileIdOf(f) {
    let id = profileIds.get(f) ?? (f?.alternate && profileIds.get(f.alternate));
    if (!id) {
      id = 'f' + nextProfileId++;
      if (f?.alternate) profileIds.set(f.alternate, id);
    }
    profileIds.set(f, id);
    return id;
  }
  function profileAggregate(f) {
    const id = profileIdOf(f);
    let aggregate = profiling.aggregates.get(id);
    if (!aggregate) {
      if (profiling.aggregates.size >= PROFILE_MAX_COMPONENTS) {
        profiling.aggregateOverflow++;
        return null;
      }
      aggregate = {
        id, name: fiberName(f), kind: fiberKind(f),
        ...(fiberAdapter.isHost(f) && {hostTag: String(tagOf(f))}),
        count: 0, mounts: 0, unmounts: 0,
        propKeys: new Map(), evidence: new Map(), commits: [],
      };
      profiling.aggregates.set(id, aggregate);
    }
    return aggregate;
  }
  function addLimited(map, key, limit, make, overflow) {
    let entry = map.get(key);
    if (!entry) {
      if (map.size >= limit) {
        profiling[overflow]++;
        return null;
      }
      entry = make();
      map.set(key, entry);
    }
    return entry;
  }
  function notePropKey(aggregate, key) {
    const count = addLimited(aggregate.propKeys, key, PROFILE_MAX_KEYS, () => 0, 'propKeyOverflow');
    if (count == null) return;
    aggregate.propKeys.set(key, count + 1);
  }
  function noteEvidence(aggregate, item) {
    const key = JSON.stringify([item.kind, item.certainty, item.detail, item.keys]);
    const entry = addLimited(aggregate.evidence, key, PROFILE_MAX_EVIDENCE, () => ({...item, count: 0}), 'evidenceOverflow');
    if (entry) entry.count++;
  }
  function changedPropKeys(currentProps, previousProps) {
    const a = currentProps ?? {}, b = previousProps ?? {};
    const keys = [], keysObject = Object.create(null);
    let overflow = 0;
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (Object.is(a[key], b[key])) continue;
      if (!keysObject[key]) {
        keysObject[key] = true;
        if (keys.length < PROFILE_MAX_KEYS) keys.push(key);
        else overflow++;
      }
    }
    return {keys, overflow};
  }
  const profileSnapshot = f => ({type: f.type, props: f.memoizedProps, state: f.memoizedState, classState: f.stateNode?.state, dependencies: f.dependencies});
  function scanFibers(first, visit) {
    let scanned = 0, truncated = false;
    const pending = [first], seenFibers = new Set();
    while (pending.length) {
      const f = pending.pop();
      if (!f || seenFibers.has(f)) continue;
      seenFibers.add(f);
      if (scanned++ >= PROFILE_SCAN_LIMIT) { truncated = true; break; }
      if (f.child) pending.push(f.child);
      if (f.sibling) pending.push(f.sibling);
      visit(f);
    }
    return {scanned, truncated};
  }
  function hookStateEvidence(current, previousSnapshot) {
    if (![0, 1, 2, 11, 15].includes(current?.tag)) return null;
    if (Object.is(current?.memoizedState, previousSnapshot?.state)) return null;
    if (current?.tag === 1) {
      const changed = !Object.is(current?.stateNode?.state, previousSnapshot?.classState);
      return {
        kind: 'state',
        certainty: changed ? 'reference-evidence' : 'uncertain',
        detail: changed ? 'class state object reference changed' : 'class fiber memoized state changed; the state object may have been mutated in place or reassembled',
      };
    }
    let a = current?.memoizedState, b = previousSnapshot?.state, stateChanged = 0, hookChanged = 0, slots = 0, shape = false;
    while ((a || b) && slots < 24) {
      if (!a || !b) { shape = true; break; }
      slots++;
      if (!Object.is(a.memoizedState, b.memoizedState)) {
        // Only useState/useReducer hooks have a dispatch queue. useMemo values and effect objects
        // also live in hook slots, so their reference changes are not state evidence by themselves.
        const stateHook = !!(a.queue?.dispatch || b?.queue?.dispatch);
        if (stateHook) stateChanged++;
        else hookChanged++;
      }
      a = a.next;
      b = b.next;
    }
    if (a || b) shape = true;
    const other = hookChanged ? `; ${hookChanged} memo or effect hook slot${hookChanged === 1 ? '' : 's'} also changed` : '';
    if (stateChanged) return {kind: 'state', certainty: 'reference-evidence', detail: `state hook reference changed in ${stateChanged} slot${stateChanged === 1 ? '' : 's'}${other}`};
    if (hookChanged) return {kind: 'state', certainty: 'uncertain', detail: `memo or effect hook references changed in ${hookChanged} slot${hookChanged === 1 ? '' : 's'}; this is not necessarily component state`};
    if (shape) return {kind: 'state', certainty: 'reference-evidence', detail: 'hook list shape changed'};
    return {kind: 'state', certainty: 'uncertain', detail: 'hook objects were rebuilt; the state may be unchanged, mutated in place, or affected by context'};
  }
  function dependencyEvidence(current, previousSnapshot) {
    if (Object.is(current?.dependencies, previousSnapshot?.dependencies)) return null;
    return {kind: 'context-or-dependency', certainty: 'uncertain', detail: 'fiber dependency reference changed; React does not expose which context or dependency caused the render'};
  }
  function recordProfileEvidence(f, evidence, mount) {
    const aggregate = profileAggregate(f);
    profiling.updates++;
    if (mount) profiling.mounts++;
    if (!aggregate) return;
    aggregate.count++;
    if (mount) aggregate.mounts++;
    if (!aggregate.commits.includes(profiling.commits)) {
      if (aggregate.commits.length < 10) aggregate.commits.push(profiling.commits);
    }
    for (const item of evidence) {
      noteEvidence(aggregate, item);
      for (const key of item.keys ?? []) notePropKey(aggregate, key);
    }
  }
  function recordProfileCommit(root) {
    if (!profiling) return;
    profiling.commits++;
    let updated = 0;
    let reactMs = 0, reactDurationSeen = false;
    const scan = scanFibers(root.current, f => {
      if (typeof f.actualDuration === 'number' && Number.isFinite(f.actualDuration)) {
        reactDurationSeen = true;
        reactMs = Math.max(reactMs, f.actualDuration);
      }
      // Prefer the immediately previous committed alternate. The fiber object itself can be in the
      // baseline from an older commit because React alternates the two objects.
      const previousFiber = (f.alternate && profiling.baseline.has(f.alternate)) ? f.alternate : (profiling.baseline.has(f) ? f : null);
      const previous = previousFiber && profiling.baseline.get(previousFiber);
      const evidence = [];
      if (f.tag !== 3) {
        if (!previous) {
          evidence.push({kind: 'mount', certainty: 'commit-evidence', detail: 'fiber first appeared in this committed tree'});
        } else {
          if (f.type !== previous.type) evidence.push({kind: 'type', certainty: 'commit-evidence', detail: 'fiber type changed'});
          const props = changedPropKeys(f.memoizedProps, previous.props);
          if (props.keys.length || props.overflow) {
            evidence.push({
              kind: 'props', certainty: 'reference-evidence',
              detail: props.overflow ? `prop object references changed; first ${props.keys.length} keys shown, ${props.overflow} more omitted` : 'prop object references changed',
              keys: props.keys,
            });
          }
          const state = hookStateEvidence(f, previous);
          if (state) evidence.push(state);
          // Dependency objects also change during some bailouts, so they never count as render evidence alone.
          // When stronger evidence is already present, report one as a possible contributing cause.
          const dependency = evidence.length ? dependencyEvidence(f, previous) : null;
          if (dependency) evidence.push(dependency);
        }
      }
      profiling.baseline.set(f, profileSnapshot(f));
      if (f.alternate) profiling.baseline.delete(f.alternate);
      if (!evidence.length) return;
      updated++;
      recordProfileEvidence(f, evidence, !previous);
    });
    if (scan.truncated) profiling.scanTruncated++;
    if (reactDurationSeen) {
      profiling.reactDurationSeen = true;
      profiling.reactMs += reactMs;
    }
    if (profiling.commitLog.length < PROFILE_MAX_COMMITS) {
      profiling.commitLog.push({index: profiling.commits, atVirtualMs: now, scanned: scan.scanned, updated, ...(reactDurationSeen && {reactMs: +reactMs.toFixed(3)})});
    } else profiling.commitOverflow++;
  }
  function recordProfileUnmount(f) {
    if (!profiling || f.tag === 3) return;
    profiling.baseline.delete(f);
    if (f.alternate) profiling.baseline.delete(f.alternate);
    profiling.unmounts++;
    const aggregate = profileAggregate(f);
    if (aggregate) aggregate.unmounts++;
  }
  function startProfile() {
    if (profiling) fail('INVALID_ARGUMENT', 'render profiling is already running. Stop it before starting another profile');
    profiling = {
      startedVirtualMs: now, startedHostWallMs: RealDate.now(), commits: 0, updates: 0, mounts: 0, unmounts: 0,
      aggregates: new Map(), commitLog: [], commitOverflow: 0, aggregateOverflow: 0, propKeyOverflow: 0,
      evidenceOverflow: 0, scanTruncated: 0, reactDurationSeen: false, reactMs: 0,
      baseline: new WeakMap(), baselineTruncated: false,
    };
    if (fiberRoot?.current) {
      const seeded = scanFibers(fiberRoot.current, f => profiling.baseline.set(f, profileSnapshot(f)));
      profiling.baselineTruncated = seeded.truncated;
    }
    return {
      profiling: true,
      started: {deviceVirtualMs: now, hostWallMs: RealDate.now()},
      note: 'profiling is opt-in and records commit evidence only while running',
    };
  }
  function stopProfile() {
    const finished = profiling ?? fail('INVALID_ARGUMENT', 'render profiling is not running');
    profiling = null;
    const stoppedHostWallMs = RealDate.now();
    const components = [...finished.aggregates.values()].map(aggregate => ({
      id: aggregate.id,
      name: aggregate.name,
      kind: aggregate.kind,
      ...(aggregate.hostTag && {hostTag: aggregate.hostTag}),
      count: aggregate.count,
      mounts: aggregate.mounts,
      unmounts: aggregate.unmounts,
      commits: aggregate.commits,
      changedPropKeys: [...aggregate.propKeys.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([key, count]) => ({key, count})),
      evidence: [...aggregate.evidence.values()].sort((a, b) => b.count - a.count),
    })).sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name)));
    const omittedComponents = Math.max(0, components.length - PROFILE_MAX_COMPONENT_OUTPUT);
    return {
      profiling: false,
      started: {deviceVirtualMs: finished.startedVirtualMs, hostWallMs: finished.startedHostWallMs},
      stopped: {deviceVirtualMs: now, hostWallMs: stoppedHostWallMs},
      elapsed: {
        deviceVirtualMs: now - finished.startedVirtualMs,
        hostWallMs: +(stoppedHostWallMs - finished.startedHostWallMs).toFixed(3),
      },
      timings: {
        deviceVirtualMs: 'virtual time advanced by petasos commands and app timers; it is not host CPU cost',
        hostWallMs: 'real elapsed time on the machine running the host; it includes harness and profiling overhead and is not device performance',
        reactReported: finished.reactDurationSeen
          ? {available: true, totalMs: +finished.reactMs.toFixed(3), meaning: 'maximum actualDuration per commit exposed by this React build; parent spans include child work, so this is not a sum of independent fiber durations'}
          : {available: false, meaning: 'this React build does not expose per-fiber actualDuration in production fibers'},
      },
      totals: {
        commits: finished.commits,
        fibersWithCommitEvidence: finished.updates,
        mounts: finished.mounts,
        unmounts: finished.unmounts,
      },
      evidenceKind: 'React commit evidence from fiber alternates: object-reference changes in props, state hooks or dependencies, plus mounts and unmounts',
      caveats: [
        'counts are committed update evidence, not exact render counts when React reuses fiber fields or bails out without observable references',
        'prop and state values are never included; only prop keys and reference-change categories are reported',
        'in-place mutation can make a cause uncertain or invisible to reference comparison',
        'uncertain evidence explicitly means context, parent reconciliation or mutable input may be the cause',
      ],
      commits: finished.commitLog,
      components: components.slice(0, PROFILE_MAX_COMPONENT_OUTPUT),
      truncation: {
        omittedComponents,
        aggregateOverflow: finished.aggregateOverflow,
        commitOverflow: finished.commitOverflow,
        propKeyOverflow: finished.propKeyOverflow,
        evidenceOverflow: finished.evidenceOverflow,
        scanTruncatedCommits: finished.scanTruncated,
        baselineTruncated: finished.baselineTruncated,
        limits: {componentsStored: PROFILE_MAX_COMPONENTS, componentsReturned: PROFILE_MAX_COMPONENT_OUTPUT, commitsReturned: PROFILE_MAX_COMMITS, propKeysPerComponent: PROFILE_MAX_KEYS},
      },
    };
  }
  // What the native half of a library does when React changes its views. petasos.views maps a component name to a function
  // that gets the view after each commit, and says with petasos.covers which of its children a user cannot see.
  const behaviors = (petasos.views = Object.create(null)), covers = (petasos.covers = Object.create(null));
  // petasos.commands handles a view's commands. petasos.pans lets a view follow the finger, see src/modules/pager.js.
  const viewCommands = (petasos.commands = Object.create(null)), pans = (petasos.pans = Object.create(null));
  // petasos.draws maps a component name to a function that says what the native view draws: a list of paths, images, texts
  // and gradients in the view's own coordinates. native/Drawing.inc has their fields.
  const controls = petasos.controls = new WeakMap(); // native view fiber -> accessibility props, text and tap handler
  const draws = (petasos.draws = Object.create(null));
  // The host draws these, or their native half only holds its children, so nothing is missing without a mock.
  // iOS puts RCT in front of some names. The mocks in src/modules add those of the libraries.
  petasos.plain = new Set(['View', 'Text', 'VirtualText', 'SelectableText', 'ScrollView', 'ScrollContentView', 'AndroidHorizontalScrollView', 'AndroidHorizontalScrollContentView',
    'AndroidTextInput', 'SinglelineTextInputView', 'MultilineTextInputView', 'PullToRefreshView', 'AndroidSwipeRefreshLayout', 'ActivityIndicatorView', 'AndroidProgressBar',
    'Switch', 'AndroidSwitch', 'LayoutConformance', 'DebuggingOverlay']);
  // Any other view is an empty box where a phone shows something, so a test that has one on screen fails. An app that can do
  // without its content adds the name here, and the report lists it.
  petasos.empty = new Set();
  const emptied = new Set(), checked = new Set();
  function check(type) {
    checked.add(type);
    if (petasos.plain.has(type.replace(/^RCT/, '')) || [behaviors, draws, covers, viewCommands].some(known => type in known)) return;
    if (petasos.empty.has(type)) emptied.add(type); else lacking.add('native view ' + type);
  }
  // Unified presentation registry so modules (Expo UI popups, RN Modal, react-native-screens) compose
  // without depending on module load order or mutating shared hook pointers.
  const presentations = new Map(); // id -> {id, layer, current, keepsKeyboard?, screenOrigin?, outside?, back?}
  petasos.registerPresentation = entry => {
    presentations.set(entry.id, entry);
    return () => { if (presentations.get(entry.id) === entry) presentations.delete(entry.id); };
  };

  // React Native's <Modal> (ModalHostView / RCTModalHostView): size its content container to the device viewport,
  // raise it above the app in screenshots, isolate hit-testing & tree observation, and dispatch onShow/onDismiss/onRequestClose.
  const modals = [], modalShown = new WeakSet(), modalDismissed = new WeakSet(), modalLayout = new WeakMap();
  const modalKey = f => f.stateNode.canonical ?? f.stateNode;
  function isModalHidden(f) {
    if (hidden(f)) return true;
    for (let p = parentView(f); p; p = parentView(p)) {
      if (hidden(p) || styleOf(propsOf(p)).display === 'none') return true;
    }
    return false;
  }
  function activeModal() {
    for (let i = modals.length - 1; i >= 0; i--) {
      const f = find(modals[i]);
      if (f && propsOf(f).visible !== false && !isModalHidden(f)) return f;
      if (!f || propsOf(f).visible === false) modals.splice(i, 1);
    }
    return null;
  }
  const activeModalContent = () => { const m = activeModal(); return m ? [...children(m)][0] ?? null : null; };
  petasos.registerPresentation({
    id: 'rn.modal',
    layer: 'modal',
    current: activeModalContent,
    screenOrigin: true,
  });
  function activePresentation(opts = {}) {
    const popups = [], modalsActive = [], screens = [];
    for (const entry of presentations.values()) {
      if (opts.ignoreMenu && entry.keepsKeyboard?.()) continue;
      const view = entry.current?.();
      if (!view) continue;
      if (entry.layer === 'popup') popups.push({entry, view});
      else if (entry.layer === 'modal') modalsActive.push({entry, view});
      else if (entry.layer === 'screen') screens.push({entry, view});
    }
    if (popups.length) return popups.at(-1);
    const legacyPopup = petasos.popup?.() ?? null;
    const ignoreLegacyMenu = !!(opts.ignoreMenu && petasos.menuOpen?.());
    if (!ignoreLegacyMenu && legacyPopup) return {entry: null, view: legacyPopup};
    const legacyScreenRaw = petasos.presented?.() ?? null;
    const legacyScreen = ignoreLegacyMenu && legacyScreenRaw === legacyPopup ? null : legacyScreenRaw;
    const modal = modalsActive.at(-1) ?? null;
    if (modal) {
      const innerScreens = screens.filter(s => within(s.view, modal.view));
      if (innerScreens.length) return innerScreens.at(-1);
      if (legacyScreen && within(legacyScreen, modal.view)) return {entry: null, view: legacyScreen};
      return modal;
    }
    if (screens.length) return screens.at(-1);
    return legacyScreen ? {entry: null, view: legacyScreen} : null;
  }
  const topPresented = () => activePresentation()?.view ?? null;
  const keyboardBarrier = () => activePresentation({ignoreMenu: true})?.view ?? null;
  function handleOutside(target, point) {
    const active = activePresentation();
    if (active?.entry?.layer === 'popup' || active?.entry?.layer === 'screen') {
      return !!active.entry.outside?.({target, point, root: null});
    }
    const modalRoot = activeModalContent();
    if (!petasos.popup?.()) {
      for (const entry of [...presentations.values()].reverse()) {
        if (entry.layer !== 'screen' || !entry.outside) continue;
        if (entry.outside({target, point, root: modalRoot})) return true;
      }
    }
    return !!petasos.outside?.(target, point, modalRoot);
  }
  const handleModal = f => {
    const tag = tagOf(f), key = modalKey(f), p = propsOf(f), content = [...children(f)][0];
    if (p.visible === false) {
      const idx = modals.indexOf(tag);
      if (idx >= 0) modals.splice(idx, 1);
      modalShown.delete(key);
      if (modalDismissed.has(key)) return false;
      modalDismissed.add(key);
      host.enqueueNativeEvent(f.stateNode.node, 'dismiss', {target: tag}, DISCRETE);
      return true;
    }
    if (isModalHidden(f)) {
      const idx = modals.indexOf(tag);
      if (idx >= 0) modals.splice(idx, 1);
      return false;
    }
    modalDismissed.delete(key);
    if (!modals.includes(tag)) modals.push(tag);
    let changed = false;
    if (content) {
      const {width, height} = device;
      const sig = `${width},${height}`;
      if (modalLayout.get(content.stateNode) !== sig) {
        modalLayout.set(content.stateNode, sig);
        fabric.setNativeProps(content.stateNode.node, {position: 'absolute', left: 0, top: 0, width, height});
        changed = true;
      }
    }
    if (!modalShown.has(key)) {
      modalShown.add(key);
      host.enqueueNativeEvent(f.stateNode.node, 'show', {target: tag}, DISCRETE);
      changed = true;
    }
    return changed;
  };
  behaviors.ModalHostView = behaviors.RCTModalHostView = handleModal;
  covers.ModalHostView = covers.RCTModalHostView = f => (propsOf(f).visible === false ? new Set([...children(f)].map(tagOf)) : null);
  draws.ModalHostView = draws.RCTModalHostView = f => {
    const idx = modals.indexOf(tagOf(f));
    return propsOf(f).visible !== false && !isModalHidden(f) && idx >= 0
      ? [{scrim: 0, raise: 1, screen: 1, order: idx + 1}]
      : null;
  };

  petasos.now = () => now;
  // What users see and press although React has no view for it: id -> {config, screen, node, press}. Header titles, back
  // buttons and tabs. `node` belongs to the view `config` and is on screen where `screen` is.
  const headerItems = petasos.headerItems = new Map();
  // Dialogs and popovers of the operating system, the last one on top. {render, outside, back, scroll, modal}:
  // render() answers {frame, items, draw} for the state it has now. An item is a node for tests, with a `key` that is unique in
  // its window and, when a user can press it, `press(point)`, without a point when a test presses it by its node. A modal window hides the app from tests, as it does on devices.
  const windows = [], topWindow = () => windows.at(-1);
  let windowId = 0;
  petasos.open = w => { w.id = windowId++; windows.push(w); committed = true; };
  petasos.close = w => { const i = windows.indexOf(w); if (i >= 0) windows.splice(i, 1); committed = true; return i >= 0; };
  const idIn = (w, item) => `window-${w.id}-${item.key}`;
  // `swipeable` says that a swipe moves the item on a device. petasos has no such motion, so the test fails by name.
  // The text of a button is also its name, as for a view.
  petasos.node = ({key, press, swipeable, states, ...node}) => ({children: [], ...node, name: node.name ?? (node.role === 'text' ? undefined : node.text), states: {hidden: false, ...states}});
  const contains = (r, {x, y}) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
  const autoFocused = new WeakSet(), focusTag = tag => { const f = find(tag); if (f) focus(f); };
  let committed = false;
  petasos.invalidate = () => { committed = true; };
  function nativeViews() {
    if (!committed) return false;
    committed = false;
    headerItems.clear();
    find(0);
    // `owner` is the tag of the view that a popover belongs to.
    for (const w of [...windows]) if (w.owner != null && !byTag.has(w.owner)) petasos.close(w);
    let answered = false;
    for (const f of byTag.values()) {
      if (!checked.has(f.type)) check(f.type);
      if (behaviors[f.type]?.(f)) answered = true;
      if (isInput(f)) {
        const state = inputState(f), secure = !!propsOf(f).secureTextEntry;
        if (secure || state.masked) echoInput(f, state.text);
        state.masked = secure;
      }
      if (isInput(f) && propsOf(f).autoFocus) {
        const key = f.stateNode.canonical ?? f.stateNode;
        if (autoFocused.has(key)) continue;
        autoFocused.add(key);
        after(FRAME, focusTag.bind(null, tagOf(f)));
      }
    }
    if (ios && keyboard !== wantsKeyboard()) after(0, () => { if (keyboard !== wantsKeyboard()) showKeyboard(!keyboard); });
    return answered;
  }
  const parentView = f => { do f = f.return; while (f && !fiberAdapter.isHost(f)); return f; };
  const within = (f, ancestor) => { for (; f; f = parentView(f)) if (tagOf(f) === tagOf(ancestor)) return true; return false; };
  function rectOf(f, updates, includeTransform = true) {
    const [x, y, width, height] = fabric.getBoundingClientRect(f.stateNode.node, includeTransform) ?? [0, 0, 0, 0];
    const delta = (updates ?? (globalThis.__petasosUI && host.getFabricUpdateProps(f.stateNode.node)))?.layoutDelta;
    if (!delta) return {x, y, width, height};
    return {x: x + delta[0], y: y + delta[1], width: width + delta[2], height: height + delta[3]};
  }
  const intersect = (a, b) => {
    const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
    return {x, y, width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x), height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y)};
  };
  const center = r => ({x: r.x + r.width / 2, y: r.y + r.height / 2});
  const styleOf = p => Object.assign({}, ...[p.style].flat(Infinity).filter(Boolean));
  let isScroll = f => /ScrollView$/.test(f.type);
  let isInput = f => /TextInput/.test(f.type);
  petasos.enableControlRouting = () => {
    isScroll = f => /ScrollView$/.test(f.type) || controls.get(f)?.scroll;
    isInput = f => /TextInput/.test(f.type) || !!controls.get(f)?.input;
    petasos.focusField = focusTag;
    petasos.blurField = tag => { const f = find(tag); if (f) blur(ios ? f : undefined); };
  };
  const isText = f => f.type === 'RCTText' || f.type === 'RCTVirtualText';
  const clips = f => isScroll(f) || styleOf(propsOf(f)).overflow === 'hidden';
  const screen = () => ({x: 0, y: 0, width: device.width, height: device.height});
  function visibleRect(f) {
    let r = intersect(rectOf(f), screen());
    const top = topPresented();
    for (let p = parentView(f); p; p = parentView(p)) {
      if (clips(p)) r = intersect(r, rectOf(p));
      if (p === top) break;
    }
    return r;
  }
  // What the screen shows, which test tools read on both platforms. The host does the same in native/PlatformText.inc.
  const transforms = {
    uppercase: s => s.toUpperCase(), lowercase: s => s.toLowerCase(),
    capitalize(s) {
      let result = '', inWord = false, number = false, last = ' ';
      for (const c of ios ? s.toLowerCase() : s) {
        const digit = c >= '0' && c <= '9';
        if (ios && last === ' ') number = digit;
        last = c;
        if (c === "'" || c === '\u2019' || c === '.' && !ios) { result += c; continue; }
        const word = c < '\x80' ? /[a-z]/i.test(c) || !ios && (digit || c === '_') : !(c < '\u00c0' || c >= '\u2000' && c < '\u2070' || c >= '\u3000' && c < '\u3040');
        result += word && !inWord && !number ? c.toUpperCase() : c;
        inWord = word;
      }
      return result;
    },
  };
  function textIn(fiber, transform) {
    if (fiberAdapter.isHost(fiber)) transform = styleOf(propsOf(fiber)).textTransform ?? propsOf(fiber).textTransform ?? transform;
    let s = '';
    for (let f = fiber.child; f; f = f.sibling) if (!fiberAdapter.isHiddenOffscreen(f)) s += fiberAdapter.isHostText(f) ? transforms[transform]?.(f.memoizedProps) ?? f.memoizedProps : textIn(f, transform);
    return s;
  }
  const silent = p => p['aria-hidden'] || (ios ? p.accessibilityElementsHidden : p.importantForAccessibility === 'no-hide-descendants');
  // Android leaves children that take focus themselves out of their parent's name. iOS includes them.
  const spoken = f => {
    const p = controls.get(f)?.props ?? propsOf(f), own = p.accessibilityLabel ?? p['aria-label'];
    if (own != null) return own;
    if (controls.get(f)?.text != null) return controls.get(f).text;
    if (isText(f)) return textIn(f);
    return [...children(f)].filter(c => !silent(propsOf(c)) && (ios || propsOf(c).accessible !== true)).map(spoken).filter(Boolean).join(ios ? ' ' : ', ');
  };
  const skipDescribe = petasos.skipDescribe = Object.create(null);
  const roleOverrides = petasos.roleOverrides = Object.create(null);
  // iOS tells test tools neither that a view is a heading nor that it can be adjusted, measured with adapters/e2e/compare.mjs.
  const ROLES = {header: ios ? undefined : 'heading', search: 'searchbox', adjustable: ios ? undefined : 'slider', imagebutton: 'button', togglebutton: 'button', none: undefined};
  const givenRole = (f, p) => (f.type in roleOverrides ? roleOverrides[f.type](f, p) : p.role ?? p.accessibilityRole);
  function roleOf(f, p) {
    const role = givenRole(f, p);
    if (role != null && role in ROLES ? ROLES[role] : role) return ROLES[role] ?? role;
    if (isInput(f)) return 'textbox';
    if (/Switch$/.test(f.type)) return 'switch';
    if (/Image(View)?$/.test(f.type)) return 'image';
    return isText(f) ? 'text' : 'generic';
  }
  // As in e2e's mobile engine: what has its centre behind the keyboard cannot be seen. On Android that engine types
  // through an input method without a window, so there the keyboard covers nothing.
  const underKeyboard = r => ios && keyboard && r.y + r.height / 2 >= device.height - device.keyboardHeight;
  // Views without meaning for a user or a test are left out, and their children move up. An accessible view
  // speaks for the plain text inside it, as VoiceOver and TalkBack treat it. Test tools on Android still list that text, and
  // give the part of a view that its parents do not cut off. What is off screen or transparent is in no tree of a device.
  function describe(fiber, clip, insideAccessible, out, semantic) {
    if (fiber && skipDescribe[fiber.type]?.(fiber)) return out;
    for (const {config, node} of headerItems.values()) if (config === fiber) {
      const seen = intersect(node.rect, clip);
      for (const n of [node, ...node.children]) n.states.hidden = !(seen.width && seen.height) || underKeyboard(intersect(n.rect, clip));
      out.push(node);
    }
    const covered = covers[fiber?.type]?.(fiber);
    for (const f of children(fiber)) {
      const control = controls.get(f), p = control?.props ?? propsOf(f), style = styleOf(p);
      if (covered?.has(tagOf(f))) continue;
      if (style.display === 'none' || (ios && silent(p))) continue;
      const updates = host.getFabricUpdateProps(f.stateNode.node);
      const rect = rectOf(f, updates), seen = intersect(rect, clip);
      const opacity = host.getDirectManipulationProps(f.stateNode.node).opacity ?? updates.opacity ?? style.opacity;
      const inner = opacity === 0 ? {x: 0, y: 0, width: 0, height: 0} : clips(f) ? seen : clip;
      const input = isInput(f), label = p.accessibilityLabel ?? p['aria-label'], accessible = p.accessible === true || input;
      const text = control?.text != null || isText(f) && !(ios && insideAccessible && p.testID == null);
      const role = roleOf(f, p);
      if (!(semantic && isScroll(f)) && !text && !accessible && p.testID == null && label == null && (role === 'generic' || role === 'image')) { describe(f, inner, insideAccessible, out, semantic); continue; }
      if (isText(f) && !text) continue;
      const s = p.accessibilityState ?? {}, gone = opacity === 0 || !(seen.width > 0 && seen.height > 0), states = {hidden: gone || !!underKeyboard(seen)};
      for (const k of ['disabled', 'checked', 'selected', 'expanded']) { const v = s[k] ?? p['aria-' + k]; if (v != null) states[k] = v; }
      const node = {id: String(tagOf(f)), role, rect: ios ? rect : seen, states, children: []};
      if (semantic && isScroll(f)) node.scrollable = true;
      else if (semantic && (p.onStartShouldSetResponder || p.onPress)) node.pressable = true;
      if (p.testID != null) node.testId = p.testID;
      if (text) { node.text = control?.text ?? textIn(f); if (label != null) node.name = label; }
      else if (accessible || label != null || (!ios && givenRole(f, p) != null)) { const name = input ? (ios && p.multiline && p.placeholder && !inputState(f).text ? [label, p.placeholder].filter(Boolean).join(' ') : label) : spoken(f); if (name) node.name = name; }
      if (input) {
        if (p.placeholder) node.placeholder = p.placeholder;
        states.focused = focused === tagOf(f);
        if (p.editable === false) states.disabled = true;
        if (p.secureTextEntry) states.secure = true; else node.value = inputState(f).text;
      }
      if (/Switch$/.test(f.type)) states.checked ??= !!p.value;
      const {text: valueText = p['aria-valuetext'], min = p['aria-valuemin'], max = p['aria-valuemax'], now: at = p['aria-valuenow']} = p.accessibilityValue ?? {};
      if (valueText != null) node.value = valueText;
      else if (at != null && max > (min ?? 0)) node.value = `${Math.trunc((at - (min ?? 0)) / (max - (min ?? 0)) * 100)}%`;
      if (!text) describe(f, inner, insideAccessible || accessible, node.children, semantic);
      if (gone) out.push(...node.children); else out.push(node);
    }
    return out;
  }

  // --- Events ---
  const fail = (code, message) => { throw Object.assign(new Error(message), {code}); };
  // Returns the view if it still exists. React empties the fiber of a removed view, so do not use `f` afterwards.
  function send(f, type, payload, category = DISCRETE) {
    const tag = tagOf(f);
    host.enqueueNativeEvent(f.stateNode.node, type, {target: tag, ...payload}, category);
    flush();
    return find(tag);
  }
  petasos.view = {style: styleOf, find: tag => find(tag), within, children: f => [...children(f)], tag: tagOf, props: propsOf, rect: (f, includeTransform = true) => rectOf(f, undefined, includeTransform), emit: (f, type, payload, category = DISCRETE) => host.enqueueNativeEvent(f.stateNode.node, type, {target: tagOf(f), ...payload}, category)};
  petasos.frame = FRAME;
  const hidden = f => { const p = parentView(f); return p && covers[p.type]?.(p)?.has(tagOf(f)); };
  petasos.hidden = f => { for (; f; f = parentView(f)) if (hidden(f)) return true; return false; };
  // petasos.presented answers the view that the platform shows above the whole app, such as a sheet on iOS. Nothing else can
  // be found or touched then. petasos.outside handles a touch next to a sheet and answers true when it did.
  function hit(point, tops) {
    if (!tops) {
      const active = activePresentation();
      const sheet = active?.view ?? null;
      tops = sheet ? [sheet] : [...children(fiberRoot?.current)];
      // ModalHostView is a Fabric RootNodeKind (screenOrigin: true), so its child is already in screen coordinates (0, 0).
      if (sheet && !active?.entry?.screenOrigin) { const r = rectOf(parentView(sheet)); point = {x: point.x - r.x, y: point.y - r.y}; }
    }
    let found = null;
    for (const top of tops.reverse()) {
      fabric.findNodeAtPoint(top.stateNode.node, point.x, point.y, handle => { found = handle; });
      if (found) break;
    }
    // The handle can be React's alternate fiber. Look the view up in the current tree.
    found = found && find(tagOf(found));
    // Fabric also finds screens that the platform has taken off the window. Look again without them.
    let covered = null;
    for (let f = found; f; f = parentView(f)) if (hidden(f)) covered = f;
    if (!covered) return found;
    const parent = parentView(covered), r = rectOf(parent);
    return hit({x: point.x - r.x, y: point.y - r.y}, [...children(parent)].filter(f => !hidden(f))) ?? parent;
  }
  function touch(f, type, {x, y}, active) {
    const r = rectOf(f);
    const t = {identifier: 0, target: tagOf(f), pageX: x, pageY: y, screenX: x, screenY: y, locationX: x - r.x, locationY: y - r.y, timestamp: perfStart + now, force: 0};
    const payload = {...t, touches: active ? [t] : [], changedTouches: [t], targetTouches: active ? [t] : []};
    if (type === 'touchCancel') return petasos.view.emit(f, type, payload);
    return send(f, type, payload);
  }
  let activeTouchPath;
  function finger(target, point, scroller) {
    const tag = tagOf(target), path = touchedTags(target);
    activeTouchPath = path;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      activeTouchPath = undefined;
      flushDeferredScrolls();
    };
    touch(target, 'touchStart', point, true);
    stopScrolls(find(tag));
    let cancelled = false;
    const cancel = at => {
      if (!cancelled && find(tag)) touch(find(tag), 'touchCancel', at, false);
      cancelled = true;
      finish();
    };
    const gesture = petasos.gestures?.(path, point, scroller, cancel);
    if (gesture) flush();
    return {
      move(at, canScroll) {
        gesture?.move(at);
        if (gesture) flush();
        if (canScroll && (!gesture || gesture.scroll())) { cancel(at); flush(); return true; }
        if (!cancelled && find(tag)) touch(find(tag), 'touchMove', at, true);
        return false;
      },
      end(at) {
        gesture?.end(at);
        if (gesture) flush();
        const released = !cancelled && find(tag) && touch(find(tag), 'touchEnd', at, false);
        finish();
        return released;
      },
    };
  }
  function tapWindow(w, point) {
    const {frame, items} = w.render();
    if (contains(frame, point)) pressItem(items.findLast(item => item.press && contains(item.rect, point)), point);
    else { w.outside?.(); pressItem(); }
  }
  function pressItem(item, point) {
    if (item && !item.states?.disabled) item.press(point);
    committed = true;
    flush();
    advance(FRAME);
  }
  // The header item that a touch at this point of the view `f` reaches.
  function headerAt(f, point) {
    const top = topPresented();
    return [...headerItems.values()].findLast(item => item.press && !(top && !within(item.screen, top)) && within(f, item.screen) && contains(item.node.rect, point));
  }
  function tapAt(point, ms = 48) {
    if (topWindow()) return tapWindow(topWindow(), point);
    let f = hit(point);
    if (handleOutside(f, point)) { committed = true; flush(); advance(FRAME); return; }
    if (!f) return;
    const item = headerAt(f, point);
    if (item) return pressItem({...item, states: item.node.states}, point);
    for (let target = f; target; target = parentView(target)) {
      const control = controls.get(target);
      if (control?.input) { if (!isDisabled(target)) focus(target); return; }
      if (control?.press) {
        if (!isDisabled(target) && control.press(point) === true) committed = true;
        flush();
        advance(FRAME);
        return;
      }
    }
    const contact = finger(f, point);
    advance(ms);
    f = contact.end(point);
    // UIKit focuses the field itself. On Android the same happens in View.onTouchEvent.
    if (f && isInput(f)) focus(f);
    advance(FRAME);
  }

  // --- Text input. Events and their order were recorded on an iOS 27.2 simulator, see oracle/ios-keyboard.md. ---
  const inputs = new Map();
  let focused = null, keyboard = false;
  const KEYBOARD_MS = 383.3;
  const inputProps = f => controls.get(f)?.props ?? propsOf(f);
  function inputState(f) {
    const input = controls.get(f)?.input;
    if (input) return input;
    const p = propsOf(f), given = p.text ?? p.value ?? p.defaultValue ?? '';
    let s = inputs.get(tagOf(f));
    if (!s) inputs.set(tagOf(f), (s = {text: given, count: 0, given}));
    // Native keeps what the user typed until the app has seen the latest event.
    if (given !== s.given && (p.mostRecentEventCount ?? 0) >= s.count) { s.text = given; }
    s.given = given;
    return s;
  }
  const keyboardFrame = shown => ({screenX: 0, screenY: device.height - (shown ? device.keyboardHeight : 0), width: device.width, height: device.keyboardHeight});
  function keyboardEvents(names, start, end, duration) {
    const body = {duration, easing: 'keyboard', isEventFromThisApp: true, startCoordinates: start, endCoordinates: end};
    for (const name of names) emit(name, body);
    flush();
  }
  petasos.keyboard = () => (ios && keyboard && wantsKeyboard() ? device.keyboardHeight : 0);
  function showKeyboard(show) {
    const from = show ? {screenX: 0, screenY: 0, width: 0, height: 0} : keyboardFrame(true), to = keyboardFrame(show), what = show ? 'Show' : 'Hide';
    keyboard = show;
    committed = true; // sheets move for the keyboard
    if (!ios) return; // Android's keyboard events are not implemented
    keyboardEvents(['keyboardWillChangeFrame', 'keyboardWill' + what], from, to, KEYBOARD_MS);
    after(KEYBOARD_MS, () => keyboardEvents(['keyboardDidChangeFrame', 'keyboardDid' + what], from, to, KEYBOARD_MS));
  }
  // iOS hides the keyboard while an alert, a popover or a sheet is above the field, and shows it again afterwards. The field
  // keeps the focus. A menu leaves the keyboard. Seen on an iOS 27.2 simulator.
  function wantsKeyboard() {
    const f = focused != null && find(focused), above = keyboardBarrier();
    return !!f && inputProps(f).showSoftInputOnFocus !== false && !windows.length && (!above || within(f, above));
  }
  function sendBlur(f) {
    if (!f) return;
    const input = controls.get(f)?.input;
    if (input) { input.focus(false); flush(); return; }
    const {text, count} = inputState(f), order = ios ? ['endEditing', 'blur'] : ['blur', 'endEditing'];
    for (const type of order) f = f && send(f, type, {text, eventCount: count});
  }
  function focus(f) {
    const old = focused != null && find(focused);
    if (focused === tagOf(f) || propsOf(f).editable === false || controls.get(f)?.input && isDisabled(f)) return;
    const tag = (focused = tagOf(f));
    const oldTag = old && tagOf(old);
    if (keyboard && ios) keyboardEvents(['keyboardWillChangeFrame', 'keyboardWillShow', 'keyboardDidChangeFrame', 'keyboardDidShow'], keyboardFrame(true), keyboardFrame(true), 0);
    if (old) sendBlur(find(oldTag));
    f = find(tag);
    if (!f || focused !== tag) return;
    const input = inputState(f);
    if (input.focus) { input.focus(true); flush(); }
    else send(f, 'focus', {text: input.text, eventCount: input.count});
    if (ios) {
      const show = wantsKeyboard();
      if (keyboard !== show) showKeyboard(show);
    } else if (!keyboard) showKeyboard(true);
  }
  function blur(f) {
    if (focused == null || (f && focused !== tagOf(f))) return;
    const tag = focused;
    focused = null;
    if (keyboard) showKeyboard(false);
    sendBlur(find(tag));
  }
  petasos.dismissKeyboard = () => blur();
  function echoInput(f, text) {
    const shown = propsOf(f).secureTextEntry ? '•'.repeat([...text].length) : text;
    fabric.setNativeProps(f.stateNode.node, {text: shown});
  }
  function change(f, text) {
    const s = inputState(f), max = propsOf(f).maxLength;
    if (s.change) { s.change(text); flush(); return; }
    if (max != null && text.length > max) text = [...text].slice(0, max).join('');
    if (text === s.text) return;
    s.text = text;
    s.count++;
    // Echo the edit in the native view at once. React's input synchronization may replace it below.
    echoInput(f, text);
    f = send(f, 'change', {text, eventCount: s.count});
    if (f) send(f, 'selectionChange', {selection: {start: text.length, end: text.length}});
  }
  const focusedInput = () => {
    const f = focused != null && find(focused);
    if (!f) fail('NOT_ACTIONABLE', 'no text input has focus');
    const above = keyboardBarrier();
    if (above && !within(f, above)) fail('NOT_ACTIONABLE', 'the focused text input is covered by a presented view');
    return f;
  };
  function press(key) {
    let f = focusedInput();
    const input = controls.get(f)?.input;
    const p = inputProps(f), {text} = inputState(f);
    if (input && key === 'Enter') {
      if (p.multiline) return change(f, text + '\n');
      input.submit();
      flush();
      return blur(f);
    }
    if (key === 'Enter') {
      f = send(f, 'keyPress', {key});
      if (!f) return;
      const behavior = p.submitBehavior ?? (p.multiline ? (p.blurOnSubmit ? 'blurAndSubmit' : 'newline') : p.blurOnSubmit === false ? 'submit' : 'blurAndSubmit');
      if (behavior === 'newline') return change(f, text + '\n');
      f = send(f, 'submitEditing', {text, eventCount: inputState(f).count});
      if (f && behavior === 'blurAndSubmit') blur(f);
    } else if (key === 'Backspace') {
      if (!input) f = send(f, 'keyPress', {key});
      if (f) change(f, [...text].slice(0, -1).join(''));
    } else if ([...key].length === 1) {
      if (!input) f = send(f, 'keyPress', {key});
      if (f) change(f, text + key);
    } else fail('UNSUPPORTED', `key ${key}`);
  }

  // --- Scrolling ---
  // iOS keeps the ends of an adjusted scroll view clear of the bars: it rests at a negative offset. src/modules/tabs.js adds
  // the tab bar and the scroll views that it adjusts itself.
  petasos.safeBottom = () => device.height - device.insets.bottom;
  petasos.adjusts = f => propsOf(f).contentInsetAdjustmentBehavior === 'automatic';
  function insetOf(f, frame) {
    if (!ios || propsOf(f).horizontal || !petasos.adjusts(f)) return {top: 0, bottom: 0};
    return {top: Math.max(0, device.insets.top - frame.y), bottom: Math.max(0, frame.y + frame.height - petasos.safeBottom(f))};
  }
  const rested = new Map(); // tag -> inset at the top that the resting offset includes
  if (ios) behaviors.RCTScrollView = f => {
    const s = scrollInfo(f), tag = tagOf(f), old = rested.get(tag) ?? 0;
    if (!s?.frame.height || old === s.inset.top) return false;
    rested.set(tag, s.inset.top);
    if (Math.abs(s.y + old) > 0.5) return false;
    if (activeTouchPath) scrollTo(f, s.x, -s.inset.top);
    else host.enqueueScrollEvent(f.stateNode.node, {x: s.x, y: -s.inset.top, zoomScale: 1});
    return true;
  };
  function scrollInfo(f) {
    const scroll = controls.get(f)?.scroll;
    if (scroll) return {...scroll, frame: rectOf(f)};
    const frame = rectOf(f), content = children(f).at(-1); // iOS puts a RefreshControl before the content
    if (!content) return null;
    const c = rectOf(content), inset = insetOf(f, frame);
    const info = {frame, content: c, x: frame.x - c.x, y: frame.y - c.y, maxX: Math.max(0, c.width - frame.width), minY: -inset.top, maxY: Math.max(-inset.top, c.height - frame.height + inset.bottom), inset};
    const deferred = deferredScrolls.get(tagOf(f));
    return deferred ? {...info, x: deferred.x, y: deferred.y} : info;
  }
  const clamp = (v, max, min = 0) => Math.min(Math.max(min, v), max);
  // Fantom's typed enqueueScrollEvent cannot carry responderIgnoreScroll. Defer shadow updates for
  // unrelated scrollers only. A scroller on the touch path must be able to cancel the press.
  const deferredScrolls = new Map();
  function flushDeferredScrolls() {
    if (!deferredScrolls.size) return;
    const pending = [...deferredScrolls];
    deferredScrolls.clear();
    const restore = [];
    try {
      for (const [tag, point] of pending) {
        const f = find(tag);
        if (!f) continue;
        const props = f.stateNode?.canonical?.currentProps;
        if (props && typeof props.onScroll === 'function') {
          const canonical = f.stateNode.canonical;
          const muted = {...props, onScroll: undefined};
          restore.push([canonical, props, muted]);
          canonical.currentProps = muted;
        }
        host.enqueueScrollEvent(f.stateNode.node, {x: point.x, y: point.y, zoomScale: 1});
      }
      flush();
    } finally {
      for (const [canonical, props, muted] of restore) if (canonical.currentProps === muted) canonical.currentProps = props;
    }
  }
  function scrollTo(f, x, y, userTriggered = false) {
    const s = scrollInfo(f);
    if (s.move) {
      s.move(clamp(x, s.maxX), clamp(y, s.maxY));
      flush();
      return;
    }
    // Fantom defaults zoomScale to 0, which makes VirtualizedList jump to the end. Devices send 1.
    const to = {x: clamp(x, s.maxX), y: clamp(y, s.maxY, s.minY)};
    if (userTriggered) flushDeferredScrolls();
    if (!userTriggered && activeTouchPath && !activeTouchPath.includes(tagOf(f))) {
      deferredScrolls.set(tagOf(f), to);
      scrollEvent(f, 'scroll', undefined, {responderIgnoreScroll: true}, CONTINUOUS);
      return;
    }
    host.enqueueScrollEvent(f.stateNode.node, {...to, zoomScale: 1, responderIgnoreScroll: !userTriggered});
    flush();
  }
  function scrollEvent(f, type, velocity = {x: 0, y: 0}, extra, category = DISCRETE) {
    if (!f) return;
    const s = scrollInfo(f);
    if (s.move) return; // Expo UI does not register RN drag and momentum events.
    send(f, type, {contentOffset: {x: s.x, y: s.y}, contentSize: {width: s.content.width, height: s.content.height}, layoutMeasurement: {width: s.frame.width, height: s.frame.height}, contentInset: {top: 0, left: 0, bottom: 0, right: 0}, zoomScale: 1, velocity, ...extra}, category);
  }
  // Each scroll view runs one movement at a time. A finger or a new command stops the old one.
  const moving = new Map();
  const glided = tag => scrollEvent(find(tag), 'momentumScrollEnd');
  function move(tag, step, done = glided) {
    const run = () => {
      if (moving.get(tag) !== run) return;
      const f = find(tag);
      if (!f) { moving.delete(tag); return; }
      if (!step(f)) return after(FRAME, run);
      moving.delete(tag);
      done(tag);
    };
    moving.set(tag, run);
    after(FRAME, run);
  }
  petasos.move = move;
  function stopScrolls(f) {
    for (const tag of touchedTags(f)) if (isScroll(find(tag)) && moving.delete(tag)) glided(tag);
  }
  const touchedTags = f => {
    const tags = [], boundary = topPresented();
    for (; f; f = parentView(f)) {
      tags.push(tagOf(f));
      if (f === boundary) break;
    }
    return tags;
  };
  function animateScroll(tag, to, ms = 300) {
    const start = now, s = scrollInfo(find(tag));
    move(tag, f => {
      const t = Math.min(1, (now - start) / ms), k = 1 - (1 - t) ** 3;
      scrollTo(f, s.x + (to.x - s.x) * k, s.y + (to.y - s.y) * k);
      return t === 1;
    });
  }
  function snap(f, axis, from, target) {
    const p = propsOf(f), s = scrollInfo(f), size = axis === 'x' ? s.frame.width : s.frame.height;
    const interval = p.pagingEnabled ? size : p.snapToInterval;
    if (!interval) return target;
    let page = Math.round(target / interval);
    if (p.pagingEnabled || p.disableIntervalMomentum) page = Math.min(Math.max(page, Math.ceil(from / interval) - 1), Math.floor(from / interval) + 1);
    return page * interval;
  }
  function flingOf(speed) {
    const friction = 0.015 * 9.80665 * 39.37 * 160 * device.scale * 0.84, decay = Math.log(0.78) / Math.log(0.9);
    return speed && Math.sign(speed) * friction / device.scale * (0.35 * Math.abs(speed) * 1000 * device.scale / friction) ** (decay / (decay - 1));
  }
  function swipe({from, to, ms = 300, momentum = true}) {
    const w = topWindow(), target = w ? null : hit(from);
    if ((w ? w.render().items.findLast(item => contains(item.rect, from)) : target && headerAt(target, from))?.swipeable)
      fail('UNSUPPORTED', 'petasos cannot turn a wheel with a swipe. Tap the row above or below the selected one');
    if (w) { w.scroll?.(from.y - to.y); return advance(FRAME); }
    if (!target) return;
    const dx = to.x - from.x, dy = to.y - from.y, axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y', delta = axis === 'x' ? dx : dy;
    let scroller = target, pan = null;
    const boundary = topPresented();
    for (; scroller; scroller = parentView(scroller)) {
      if (pans[scroller.type]?.accepts(scroller, axis, delta)) { pan = pans[scroller.type]; break; }
      if (isScroll(scroller) && propsOf(scroller).scrollEnabled !== false) {
        const s = scrollInfo(scroller);
        if (s && (axis === 'x' ? s.maxX : s.maxY - s.minY) > 0) break;
      }
      if (scroller === boundary) { scroller = null; break; }
    }
    const SLOP = 10; // a scroll view takes over after about 10 points
    const tag = scroller && tagOf(scroller), start = scroller && !pan && scrollInfo(scroller), t0 = now;
    let dragging = false, panMoved = false;
    const contact = finger(target, from, tag);
    while (now - t0 < ms) {
      advance(FRAME);
      const k = Math.min(1, (now - t0) / ms), point = {x: from.x + dx * k, y: from.y + dy * k};
      let s = tag != null && find(tag);
      if (contact.move(point, s && !dragging && Math.abs(delta * k) > SLOP)) {
        dragging = true;
        if (axis === 'y' && !pan) petasos.dragged?.(find(tag), dy < 0);
        if (pan) { if (find(tag)) pan.begin(find(tag), from); } else scrollEvent(find(tag), 'scrollBeginDrag');
        s = find(tag);
      }
      if (dragging && s && pan) {
        if (pan.move(s, (delta * k) / pan.size(s, axis)) === true) { committed = true; panMoved = true; }
        flush();
      } else if (dragging && s) scrollTo(s, axis === 'x' ? start.x - dx * k : start.x, axis === 'y' ? start.y - dy * k : start.y, true);
    }
    contact.end(to);
    const s = tag != null && find(tag);
    if (!dragging) return {moved: false};
    if (!s) return {moved: false};
    if (pan) { pan.end(s, momentum ? delta / ms : 0); flush(); return {moved: panMoved}; }
    const track = {tag, axis, at: start[axis]};
    // UIScrollView's normal deceleration: speed falls by 0.2% per millisecond. Android: the distance of OverScroller.java.
    // ponytail: Android glides there with the curve of iOS, which takes a different time.
    const rate = 0.998, speed = momentum ? -delta / ms : 0, info = scrollInfo(s), pos = info[axis], max = axis === 'x' ? info.maxX : info.maxY;
    const end = clamp(snap(s, axis, start[axis], pos + (ios ? speed / (1 - rate) : flingOf(speed))), max, axis === 'x' ? 0 : info.minY), velocity = {x: 0, y: 0, [axis]: speed};
    const offset = v => (axis === 'x' ? {x: v, y: info.y} : {x: info.x, y: v});
    scrollEvent(s, 'scrollEndDrag', velocity, {targetContentOffset: offset(end)});
    if (Math.abs(end - pos) >= 1) {
      scrollEvent(find(tag), 'momentumScrollBegin', velocity);
      const begin = now;
      move(tag, f => {
        const left = (end - pos) * rate ** (now - begin), done = Math.abs(left) < 0.5;
        const o = offset(done ? end : end - left);
        scrollTo(f, o.x, o.y, true);
        return done;
      });
    }
    return track;
  }

  petasos.scrollToTop = f => {
    const s = f && scrollInfo(f);
    if (!s || s.y <= s.minY) return false;
    animateScroll(tagOf(f), {x: s.x, y: s.minY});
    return true;
  };
  function onCommand(f, name, args) {
    if (!f) return;
    if (viewCommands[f.type]) return viewCommands[f.type](f, name, args);
    if (isInput(f)) {
      if (name === 'focus') focus(f);
      else if (name === 'blur') blur(f);
      else if (name === 'setTextAndSelection') {
        const s = inputState(f);
        if (args[0] >= s.count && args[1] != null) {
          s.text = args[1];
          if (!s.change) echoInput(f, s.text);
        }
      }
    } else if (isScroll(f)) {
      const s = scrollInfo(f);
      if (!s || !['scrollTo', 'scrollToEnd'].includes(name)) return;
      const horizontal = propsOf(f).horizontal === true;
      const to = name === 'scrollTo' ? {x: clamp(args[0], s.maxX), y: clamp(args[1], s.maxY, s.minY)} : {x: horizontal ? s.maxX : s.x, y: horizontal ? s.y : s.maxY};
      if (args[name === 'scrollTo' ? 2 : 0]) animateScroll(tagOf(f), to); else { moving.delete(tagOf(f)); scrollTo(f, to.x, to.y); }
    }
  }

  // --- Commands ---
  const get = id => find(id) ?? fail('NODE_STALE', `view ${id} is no longer on screen`);
  const isDisabled = f => { for (; f; f = parentView(f)) { const p = controls.get(f)?.props ?? propsOf(f); if (p.accessibilityState?.disabled ?? p['aria-disabled'] ?? (isInput(f) && p.editable === false)) return true; } return false; };
  // Returns the point to touch once the view can be touched. A person would also wait for a toast to go away.
  function actionable(id, timeout = 5000) {
    for (const end = now + timeout; ; advance(FRAME)) {
      const f = get(id), r = visibleRect(f), p = center(r);
      const target = r.width > 0 && r.height > 0 ? hit(p) : null;
      const problem = isDisabled(f) ? 'disabled' : !(r.width > 0 && r.height > 0) ? 'off screen' : !target || !(within(target, f) || within(f, target)) ? 'covered by another view' : null;
      if (!problem) return p;
      if (now >= end) fail('NOT_ACTIONABLE', `view ${id} is ${problem}`);
    }
  }
  // The same for a tab or a button in a header, which have no view of their own.
  function uncovered(id, timeout = 5000) {
    for (const end = now + timeout; ; advance(FRAME)) {
      const item = headerItems.get(id);
      if (!item) fail('NODE_STALE', `view ${id} is gone`);
      if (item.node.states?.disabled) fail('NOT_ACTIONABLE', `view ${id} is disabled`);
      const p = center(item.node.rect), target = hit(p);
      if (!item.press || (target && within(target, item.screen))) return p;
      if (now >= end) fail('NOT_ACTIONABLE', `view ${id} is covered by another view`);
    }
  }
  // A list that still moves takes the first touch to stop itself, so wait for it as a person does.
  const holder = id => headerItems.get(id)?.config ?? get(id);
  function settle(id, timeout = 5000) {
    for (const end = now + timeout; now < end && touchedTags(holder(id)).some(tag => moving.has(tag));) advance(FRAME);
  }
  function scrollIntoView(id) {
    settle(id);
    const target = holder(id), boundary = topPresented();
    if (boundary && !within(target, boundary)) fail('NOT_ACTIONABLE', `view ${id} is covered by another view`);
    for (let p = parentView(target); p; p = parentView(p)) {
      const s = isScroll(p) && scrollInfo(p);
      if (s) {
        const r = headerItems.get(id)?.node.rect ?? rectOf(get(id));
        const move = (a, size, start, length) => (a < start || a + size > start + length ? a + size / 2 - (start + length / 2) : 0);
        const x = move(r.x, r.width, s.frame.x, s.frame.width), y = move(r.y, r.height, s.frame.y + s.inset.top, s.frame.height - s.inset.top - s.inset.bottom);
        if (x || y) { scrollTo(p, s.x + x, s.y + y); advance(FRAME); }
      }
      if (p === boundary) break;
    }
  }
  const assets = config.assets ?? {};
  // Tells an image view that its image is there: the pixel size of a file that came with the app, or null.
  petasos.imageSize = uri => { if (!assets[uri]) return null; host.registerAsset(uri, '?'); const [width, height] = globalThis.__petasosImageSize; return width ? {width, height} : null; };
  petasos.addImage = (uri, base64, file) => { assets[uri] = file ?? 'data:;base64,' + base64; host.registerAsset(uri, assets[uri]); return petasos.imageSize(uri); };
  // Loads a font file of the app under the family name that the app uses for it.
  // Queues calls made before launch so system fonts always occupy registry.fonts.front() first.
  const loadedFonts = (petasos.loadedFonts = new Set());
  let fontsReady = false;
  const pendingFonts = [];
  function registerAppFont(entry) {
    try {
      host.registerFont(entry);
      const split = entry.indexOf('\n');
      if (split > 0) loadedFonts.add(entry.slice(0, split));
      return true;
    } catch (e) {
      const path = entry.slice(entry.indexOf('\n') + 1);
      const msg = `petasos: skipping unreadable font ${path}: ${e?.message ?? e}`;
      if (typeof globalThis.nativeLoggingHook === 'function') globalThis.nativeLoggingHook(msg, 2);
      else globalThis.console?.warn?.(msg);
      return false;
    }
  }
  function resolveFontEntry(family, uri) {
    const cleanFamily = typeof family === 'string' ? family.trim() : '';
    const file = assets[uri] ?? (typeof uri === 'string' && uri.startsWith('/') ? uri : null);
    if (!cleanFamily || /[\r\n]/.test(cleanFamily) || !file || /[\r\n]/.test(file)) return null;
    return {family: cleanFamily, entry: `${cleanFamily}\n${file}`};
  }
  petasos.loadFont = (family, uri) => {
    const resolved = resolveFontEntry(family, uri);
    if (!resolved) return false;
    if (!fontsReady) {
      pendingFonts.push(resolved);
      return true;
    }
    return registerAppFont(resolved.entry);
  };
  petasos.loadFontAsync = (family, uri) => {
    const file = assets[uri] ?? (typeof uri === 'string' && uri.startsWith('/') ? uri : null);
    if (!file) return Promise.resolve();
    const resolved = resolveFontEntry(family, uri);
    if (!resolved) return Promise.reject(new Error(`Invalid font registration for "${String(family)}"`));
    if (!fontsReady) {
      return new Promise((resolve, reject) => pendingFonts.push({...resolved, resolve, reject}));
    }
    try {
      host.registerFont(resolved.entry);
      loadedFonts.add(resolved.family);
      return Promise.resolve();
    } catch (e) {
      return Promise.reject(e);
    }
  };
  // --- Permission dialogs. They stay open for the permissions that a test names. Nobody answers the others, so they are refused. ---
  const dialogs = [], touches = ['perform', 'fill', 'tapAt', 'swipe', 'type', 'press', 'dismissKeyboard', 'back'];
  function setPermissions(states) {
    const {permission, persistentMap} = petasos, named = persistentMap('dialogs');
    for (const [name, state] of Object.entries(states)) {
      permission(name, 'undetermined');
      // Android forgets that the app has asked when a tool revokes a permission, so it asks again. iOS records a refusal.
      if (state === 'grant' || (state === 'deny' && ios)) permission(name, state === 'grant' ? 'granted' : 'denied');
      named.set(name, true);
    }
  }
  petasos.permissionDialog = name => {
    if (!petasos.persistentMap('dialogs').has(name === 'location-always' ? 'location' : name)) return 'denied';
    let dialog = dialogs.find(d => d.name === name);
    if (!dialog) dialogs.push(dialog = {name, ...Promise.withResolvers()});
    return dialog.promise;
  };
  const covered = () => fail('NOT_ACTIONABLE', 'a dialog of the operating system covers the app. Tap one of its buttons');
  function seen(semantic) {
    const nodes = w => w.render().items.map(item => ({...petasos.node(item), id: idIn(w, item)}));
    if (topWindow()?.modal) return nodes(topWindow());
    return describe(topPresented() ?? fiberRoot?.current, screen(), false, [], semantic).concat([...exiting.values()], windows.flatMap(nodes));
  }
  const commands = {
    clock({action = 'status', at, ms} = {}) {
      if (action === 'status') return clockStatus();
      if (action === 'freeze') {
        if (frozenWall == null) frozenWall = wallNow();
        return clockStatus();
      }
      if (action === 'resume') {
        if (frozenWall != null) {
          wallBase = frozenWall - now;
          frozenWall = null;
        }
        return clockStatus();
      }
      if (action === 'set') {
        if (at == null) invalidClock('clock set needs an ISO-8601 time or epoch milliseconds');
        setWall(parseWall(at));
        return clockStatus();
      }
      if (action === 'skip') {
        skipWall(ms);
        return clockStatus();
      }
      invalidClock(`unknown clock action ${action}`);
    },
    activity() { return activitySnapshot(); },
    alert({action}) {
      for (const end = now + 5000; !dialogs.length && now < end;) advance(FRAME);
      const dialog = dialogs.shift() ?? fail('NOT_ACTIONABLE', 'no permission dialog is open. One opens when the app asks for a permission that app.permissions or device.openApp names');
      globalThis.nativeRuntimeScheduler.unstable_scheduleCallback(1, () => dialog.resolve(action === 'accept' ? 'granted' : 'denied'));
      flush();
      advance(FRAME);
    },
    respond(answer) {
      globalThis.nativeRuntimeScheduler.unstable_scheduleCallback(1, () => petasos.respond(answer));
      flush();
    },
    launch({width, height, scale, keyboardHeight, appKey, initialProps = {}, url = null, explore = false, permissions, redactSecure = false} = {}) {
      redactSecureFields = redactSecure;
      if (keyboardHeight != null) device.keyboardHeight = keyboardHeight;
      if (permissions) setPermissions(permissions);
      exploring = explore;
      const registry = globalThis.RN$AppRegistry;
      if (!registry) fail('APP_CRASHED', 'the bundle did not finish loading');
      for (const font of config.fonts) host.registerFont(font);
      fontsReady = true;
      for (const font of config.appFonts ?? []) registerAppFont(font);
      while (pendingFonts.length) {
        const item = pendingFonts.shift();
        if (item.resolve) {
          try {
            host.registerFont(item.entry);
            loadedFonts.add(item.family);
            item.resolve();
          } catch (e) {
            item.reject(e);
          }
        } else {
          registerAppFont(item.entry);
        }
      }
      for (const [uri, path] of Object.entries(assets)) host.registerAsset(uri, path);
      initialUrl = petasos.linkingUrl = url;
      if (width != null || height != null || scale != null) {
        Object.assign(device, {
          ...(width != null && {width}),
          ...(height != null && {height}),
          ...(scale != null && {scale}),
        });
        emit('didUpdateDimensions', {window: metrics(), screen: metrics()});
      }
      const keys = registry.getAppKeys().filter(k => k !== 'LogBox'), key = appKey ?? (keys.includes('main') ? 'main' : keys[0]);
      if (!keys.includes(key)) fail('APP_CRASHED', key ? `no app is registered as "${key}"` : 'the bundle failed before it registered an app, see the log');
      surface = host.startSurface(device.width, device.height, device.scale, device.fontScale ?? 1, 0, 0);
      globalThis.nativeRuntimeScheduler.unstable_scheduleCallback(1, () => registry.runApplication(key, {rootTag: surface, initialProps, fabric: true}));
      flush();
      advance(FRAME);
    },
    inspect({id} = {}) {
      if (id == null) fail('INVALID_ARGUMENT', 'inspect needs a host view id');
      if (String(id).startsWith('window-')) return inspectWindowItem(id);
      if (headerItems.has(String(id))) return inspectHeaderItem(id);
      return inspectHostView(get(id));
    },
    explain({id} = {}) {
      if (id == null) fail('INVALID_ARGUMENT', 'explain needs a host view id');
      if (String(id).startsWith('window-')) {
        const {w, frame, items, item} = findWindowItem(id);
        return {id: String(id), synthetic: 'window-item', ...windowItemHit(w, frame, items, item)};
      }
      if (headerItems.has(String(id))) return {id: String(id), synthetic: 'header-item', ...headerItemHit(headerItems.get(String(id)))};
      return {id: String(id), ...hitDiagnosis(get(id))};
    },
    diagnoseTarget(arg) { return diagnoseTarget(arg); },
    verifyDevice() {
      return {
        platform: device.platform,
        width: device.width,
        height: device.height,
        fontScale: device.fontScale,
      };
    },
    profile({action} = {}) {
      if (action === 'start') return startProfile();
      if (action === 'stop') return stopProfile();
      fail('INVALID_ARGUMENT', 'profile action is start or stop');
    },
    observe({advance: ms = 0, semantic = false} = {}) {
      advance(ms);
      if (focused != null && !find(focused)) { focused = null; if (keyboard) showKeyboard(false); }
      return {viewport: {width: device.width, height: device.height}, keyboardVisible: ios && keyboard,
        root: {id: 'root', role: 'generic', rect: screen(), states: {hidden: false}, children: seen(semantic)}};
    },
    perform({id, kind, ms}) {
      const item = String(id).replace(/-title$/, ''); // the text in a tab on Android
      if (String(id).startsWith('window-')) {
        const w = topWindow(), found = w?.render().items.find(item => idIn(w, item) === id);
        if (!found) fail('NODE_STALE', `view ${id} is no longer on screen`);
        if (kind === 'scrollIntoView') return;
        if (kind !== 'tap') fail('UNSUPPORTED', `${kind} in a dialog of the operating system`);
        if (found.states?.disabled) fail('NOT_ACTIONABLE', `view ${id} is disabled`);
        return pressItem(found.press && found);
      }
      if (topWindow()?.modal) covered();
      if (kind === 'tap' && headerItems.has(item)) { if (headerItems.get(item).config) scrollIntoView(item); return tapAt(uncovered(item)); }
      const f = get(id);
      if (kind === 'scrollIntoView') return scrollIntoView(id);
      if (kind === 'blur') return blur(f);
      if (kind === 'clear') return commands.fill({id, text: ''});
      if (kind === 'focus') {
        if (!isInput(f)) fail('NOT_ACTIONABLE', `view ${id} cannot take focus`);
        const above = topPresented();
        if (above && !within(f, above)) fail('NOT_ACTIONABLE', `view ${id} is covered by another view`);
        return focus(f);
      }
      if (!['tap', 'doubleTap', 'longPress'].includes(kind)) fail('UNSUPPORTED', kind);
      scrollIntoView(id);
      const point = actionable(id);
      if (kind === 'doubleTap') { tapAt(point); advance(64); }
      tapAt(point, kind === 'longPress' ? ms ?? 600 : undefined);
    },
    fill({id, text}) {
      if (topWindow()) covered();
      const f = get(id);
      if (!isInput(f)) fail('NOT_ACTIONABLE', `view ${id} is not a text input`);
      const above = topPresented();
      if (above && !within(f, above)) fail('NOT_ACTIONABLE', `view ${id} is covered by another view`);
      if (focused !== Number(id)) { scrollIntoView(id); tapAt(actionable(id)); }
      if (dialogs.length) fail('NOT_ACTIONABLE', `the permission dialog for ${dialogs[0].name} covers the app. Answer it with device.alert('accept') or device.alert('dismiss')`);
      if (topWindow()) covered();
      const target = get(id), nowAbove = topPresented();
      if (nowAbove && !within(target, nowAbove)) fail('NOT_ACTIONABLE', `view ${id} is covered by another view`);
      change(target, text);
      advance(FRAME);
    },
    tapAt,
    // Device tools wait for the app to come to rest after a gesture. `settle` does so in virtual time, for at most 5 seconds.
    swipe({settle, ...gesture}) {
      const tracked = swipe(gesture);
      for (const end = now + 5000; settle && moving.size && now < end;) advance(FRAME);
      if (!tracked) return {moved: false};
      if (tracked.tag == null) return {moved: !!tracked.moved};
      const f = find(tracked.tag), end = f && scrollInfo(f);
      return {moved: !!end && Math.abs(end[tracked.axis] - tracked.at) > 0.5};
    },
    type({text, replace}) { if (topWindow()?.modal) covered(); if (replace) change(focusedInput(), ''); for (const c of text) press(c === '\n' ? 'Enter' : c); advance(FRAME); },
    press({key}) { if (topWindow()?.modal) covered(); press(key); advance(FRAME); },
    dismissKeyboard() { blur(); advance(FRAME); },
    openLink({url}) { petasos.linkingUrl = url; emit('url', {url}); flush(); advance(FRAME); },
    back() {
      const w = topWindow();
      if (w) {
        if (!w.back) fail('NOT_ACTIONABLE', 'this dialog has no way back. Tap one of its buttons');
        w.back();
        committed = true;
        flush();
        advance(FRAME);
        return;
      }
      const active = activePresentation();
      if (active?.entry?.layer === 'popup' && active.entry.back?.({root: null}) === 'handled') { committed = true; flush(); advance(FRAME); return; }
      if (petasos.dismissPopup?.()) { committed = true; flush(); advance(FRAME); return; }
      const modal = activeModal();
      if (modal) {
        if (ios) {
          if (active?.entry?.layer === 'screen' && active.entry.back?.({root: modal}) === 'handled') { committed = true; flush(); advance(FRAME); return; }
          for (const entry of [...presentations.values()].reverse()) {
            if (entry === active?.entry || entry.layer !== 'screen') continue;
            if (entry.back?.({root: modal}) === 'handled') { committed = true; flush(); advance(FRAME); return; }
          }
          if (petasos.swipeBack?.(modal)) { committed = true; flush(); advance(FRAME); return; }
        }
        const mp = propsOf(modal);
        if (!ios || mp.allowSwipeDismissal === true || ['pageSheet', 'formSheet'].includes(mp.presentationStyle)) {
          host.enqueueNativeEvent(modal.stateNode.node, 'requestClose', {target: tagOf(modal)}, DISCRETE);
          committed = true;
          flush();
          advance(FRAME);
          return;
        }
        fail('NOT_ACTIONABLE', 'there is no screen to go back to');
      }
      if (ios) {
        let popped = active?.entry?.layer === 'screen' && active.entry.back?.({root: null}) === 'handled';
        if (!popped) {
          for (const entry of [...presentations.values()].reverse()) {
            if (entry === active?.entry || entry.layer !== 'screen') continue;
            if (entry.back?.({root: null}) === 'handled') { popped = true; break; }
          }
        }
        if (!popped && !petasos.swipeBack?.()) fail('NOT_ACTIONABLE', 'there is no screen to go back to');
        committed = true;
      } else globalThis.nativeRuntimeScheduler.unstable_scheduleCallback(1, () => emit('hardwareBackPress'));
      flush();
      advance(FRAME);
    },
    advance({ms}) { advance(ms); },
    // What the app asked for and the host does not have. Many of these are optional for the app.
    report() { return {unsupported: [...lacking], turboModules: [...missing], ignored: [...petasos.ignored], empty: [...emptied], expo: petasos.expo, ...(omissions.size && {omissions: [...omissions]}), ...(unhandledRejections.size && {unhandledRejections: [...unhandledRejections.values()]}), ...(config.minified && {minified: true})}; },
    screenshot,
    // Starts or, without an argument, stops a recording. Answers with the number of the next frame.
    record(arg) {
      const next = recording?.next ?? 0;
      recording = arg ?? null;
      return arg?.intervalMs ? {next, intervalMs: arg.intervalMs} : next;
    },
  };
  globalThis.$$petasos = (name, arg) => {
    const reply = o => host.reportTestSuiteResultsJSON(JSON.stringify({
      type: 'lc', ...o,
      ...(!exploring && lacking.size && name !== 'report' && {unsupported: [...lacking]}),
      virtualMs: now, inFlight: petasos.inFlight ?? 0, pending: petasos.pendingNetwork ?? petasos.inFlight ?? 0,
    }));
    try {
      if (!Object.hasOwn(commands, name)) fail('UNSUPPORTED', `command ${name}`);
      if (dialogs.length && touches.includes(name)) fail('NOT_ACTIONABLE', `the permission dialog for ${dialogs[0].name} covers the app. Answer it with device.alert('accept') or device.alert('dismiss')`);
      const value = commands[name](arg) ?? {};
      if (name !== 'report' && name !== 'screenshot') {
        if (globalThis.RN$hasHandledFatalException()) fail('APP_CRASHED', `the app crashed: ${crash?.message ?? 'see the log'}`);
        if (lacking.size && !exploring) fail('UNSUPPORTED_NATIVE', 'the app used native code that petasos has no mock for. Add one, or test this on a device');
      }
      reply({ok: true, value});
    } catch (e) {
      activeTouchPath = undefined;
      deferredScrolls.clear();
      reply({ok: false, code: e?.code ?? 'INTERNAL', error: String(e?.message ?? e) + (lacking.size ? `\nNot in petasos: ${[...lacking].join(', ')}` : ''), stack: String((crash ?? e)?.stack).slice(0, 1500)});
    }
  };
})();
