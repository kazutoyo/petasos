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

  // --- Clock. Timers, animation frames, Date and performance.now() share it. ---
  const FRAME = 16;
  const RealDate = Date, perfStart = 100_000; // as if the device had been on for a while
  const envClock = config.clock ?? nativeModules.PetasosState?.getEnv?.('PETASOS_CLOCK');
  const parsedClock = envClock == null ? NaN : /^\d+$/.test(String(envClock)) ? Number(envClock) : RealDate.parse(String(envClock));
  const epoch = Number.isFinite(parsedClock) ? parsedClock : RealDate.now();
  let now = 0;
  config.timestamp = () => perfStart + now;
  let later = []; // native work due at a point in virtual time
  globalThis.Date = class Date extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(epoch + now); }
    static now() { return epoch + now; }
  };
  host.setTimerMockEnabled(true);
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
  if (typeof globalThis.HermesInternal?.enablePromiseRejectionTracker === 'function') {
    globalThis.HermesInternal.enablePromiseRejectionTracker({
      allRejections: true,
      onUnhandled(id, error) {
        try {
          const detail = formatRejection(error);
          unhandledRejections.set(id, detail);
          if (typeof globalThis.nativeLoggingHook === 'function') {
            globalThis.nativeLoggingHook(`Possible Unhandled Promise Rejection (id: ${id}): ${detail}`, 2);
          }
        } catch {}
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
  if (ios) {
    modules.NativeAnimatedTurboModule = nativeModules.NativeAnimatedModule; // the name on iOS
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
  const nativeViewConfigs = Object.create(null);
  petasos.registerNativeView = (name, config) => {
    nativeViewConfigs[name] = config;
    globalThis.RN$LegacyInterop_UIManager_getConstantsForViewManager = key => nativeViewConfigs[key] ?? null;
    // The bridgeless UIManager copies entries of the constants object onto itself. Supplying this one there is
    // what exposes it as UIManager.getDefaultEventTypes, which the view-config normalizer requires.
    globalThis.RN$LegacyInterop_UIManager_getConstants = () => ({
      // RN 0.77 iOS would replace eager configs with getters for an Android-only method.
      ...(!ios && {ViewManagerNames: Object.keys(nativeViewConfigs)}),
      getDefaultEventTypes: () => ({}),
      ...nativeViewConfigs,
    });
    globalThis.RN$LegacyInterop_UIManager_getDefaultEventTypes ??= () => ({});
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
  const whole = new WeakMap(), complete = new Set(['NativePerformanceCxx', 'NativeReactNativeFeatureFlagsCxx']); // these answer for themselves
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
      if (tag === surface) { fiberRoot = root; byTag = null; committed = true; }
    },
    onCommitFiberUnmount(_, f) {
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
  function describe(fiber, clip, insideAccessible, out) {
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
      if (!text && !accessible && p.testID == null && label == null && (role === 'generic' || role === 'image')) { describe(f, inner, insideAccessible, out); continue; }
      if (isText(f) && !text) continue;
      const s = p.accessibilityState ?? {}, gone = opacity === 0 || !(seen.width > 0 && seen.height > 0), states = {hidden: gone || !!underKeyboard(seen)};
      for (const k of ['disabled', 'checked', 'selected', 'expanded']) { const v = s[k] ?? p['aria-' + k]; if (v != null) states[k] = v; }
      const node = {id: String(tagOf(f)), role, rect: ios ? rect : seen, states, children: []};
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
      if (!text) describe(f, inner, insideAccessible || accessible, node.children);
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
  function seen() {
    const nodes = w => w.render().items.map(item => ({...petasos.node(item), id: idIn(w, item)}));
    if (topWindow()?.modal) return nodes(topWindow());
    return describe(topPresented() ?? fiberRoot?.current, screen(), false, []).concat([...exiting.values()], windows.flatMap(nodes));
  }
  const commands = {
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
    observe({advance: ms = 0} = {}) {
      advance(ms);
      if (focused != null && !find(focused)) { focused = null; if (keyboard) showKeyboard(false); }
      return {viewport: {width: device.width, height: device.height}, keyboardVisible: ios && keyboard,
        root: {id: 'root', role: 'generic', rect: screen(), states: {hidden: false}, children: seen()}};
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
