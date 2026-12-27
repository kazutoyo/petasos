// Mock for the native half of React Native Firebase 27: app, auth, remote config, messaging, crashlytics and analytics.
// Auth and Remote Config send the same kind of HTTP requests as the native SDKs, so a test answers them like any other request.
// The default app uses placeholder keys. An app sets its own with __petasos.firebase, in a file passed to src/pack.mjs.
// ponytail: a signed-in user is lost when the app restarts. Store it next to MMKV's files when a test needs that.
(() => {
  const {modules, permission} = globalThis.__petasos, ios = globalThis.__petasosConfig.platform === 'ios';
  const options = (globalThis.__petasos.firebase ??= {apiKey: 'petasos', appId: '1:1:petasos:1', projectId: 'petasos', messagingSenderId: '1', databaseURL: '', storageBucket: 'petasos.test'});
  const emit = (name, body) => globalThis.__rctDeviceEventEmitter?.emit('rnfb_' + name, body);
  const failure = (code, message) => Object.assign(new Error(message), {userInfo: {code, message}});
  const done = names => Object.fromEntries(names.map(name => [name, () => Promise.resolve(null)]));
  const missing = (module, names) => Object.fromEntries(names.map(name => [name, () => globalThis.__petasos.unsupported(`Firebase ${module}.${name}`)]));

  const apps = {'[DEFAULT]': options};
  modules.NativeRNFBTurboApp = {
    getConstants: () => ({NATIVE_FIREBASE_APPS: [{appConfig: {name: '[DEFAULT]', automaticResourceManagement: false, automaticDataCollectionEnabled: true}, options}], FIREBASE_RAW_JSON: '{}'}),
    initializeApp(options, appConfig) { apps[appConfig.name] = options; return Promise.resolve({options, appConfig}); },
    deleteApp(name) { delete apps[name]; return Promise.resolve(null); },
    setAutomaticDataCollectionEnabled() {}, setLogLevel() {}, eventsNotifyReady() {}, eventsAddListener() {}, eventsRemoveListener() {}, addListener() {}, removeListeners() {},
    ...missing('App', ['eventsGetListeners', 'eventsPing', 'metaGetAll', 'jsonGetAll', 'preferencesSetBool', 'preferencesSetString', 'preferencesGetAll', 'preferencesClearAll']),
  };

  // --- Auth ---
  const sessions = {}; // app name -> {user, idToken, refreshToken, expires}
  const codes = {EMAIL_NOT_FOUND: 'user-not-found', USER_NOT_FOUND: 'user-not-found', INVALID_PASSWORD: 'wrong-password', INVALID_LOGIN_CREDENTIALS: 'invalid-credential', EMAIL_EXISTS: 'email-already-in-use', USER_DISABLED: 'user-disabled',
    TOO_MANY_ATTEMPTS_TRY_LATER: 'too-many-requests', WEAK_PASSWORD: 'weak-password', INVALID_EMAIL: 'invalid-email', TOKEN_EXPIRED: 'user-token-expired', INVALID_CUSTOM_TOKEN: 'invalid-custom-token', OPERATION_NOT_ALLOWED: 'operation-not-allowed'};
  async function post(url, body) {
    let response, json;
    try {
      response = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
      json = await response.json();
    } catch (error) { throw failure('network-request-failed', `A network error has occurred: ${error.message}`); }
    if (response.ok) return json;
    const text = json?.error?.message ?? `HTTP ${response.status}`;
    throw failure(codes[text.split(' ')[0]] ?? 'internal-error', text);
  }
  const identity = (app, method, body) => post(`https://identitytoolkit.googleapis.com/v1/accounts:${method}?key=${apps[app].apiKey}`, body);
  function toUser(u) {
    const info = {uid: u.localId, displayName: u.displayName ?? null, email: u.email ?? null, phoneNumber: u.phoneNumber ?? null, photoURL: u.photoUrl ?? null};
    const providerData = (u.providerUserInfo ?? []).map(p => ({providerId: p.providerId, uid: p.rawId ?? p.federatedId ?? u.localId, displayName: p.displayName ?? null, email: p.email ?? null, phoneNumber: p.phoneNumber ?? null, photoURL: p.photoUrl ?? null}));
    return {...info, providerId: 'firebase', providerData, emailVerified: u.emailVerified ?? false, isAnonymous: !u.email && !providerData.length, tenantId: null,
      metadata: {creationTime: Number(u.createdAt ?? Date.now()), lastSignInTime: Number(u.lastLoginAt ?? Date.now())}, multiFactor: {enrolledFactors: []}};
  }
  const announce = app => { for (const event of ['auth_state_changed', 'auth_id_token_changed']) emit(event, {appName: app, user: sessions[app]?.user ?? null}); };
  const keep = (s, token, refresh, expiresIn) => Object.assign(s, {idToken: token, refreshToken: refresh ?? s.refreshToken, expires: Date.now() + Number(expiresIn ?? 3600) * 1000});
  async function lookup(app, session) {
    session.user = toUser((await identity(app, 'lookup', {idToken: await token(app, false, session)})).users[0]);
    return session.user;
  }
  async function signIn(app, method, body, isNewUser = false) {
    const reply = await identity(app, method, {...body, returnSecureToken: true});
    const session = keep({}, reply.idToken, reply.refreshToken, reply.expiresIn);
    await lookup(app, session);
    sessions[app] = session;
    announce(app);
    return {user: session.user, additionalUserInfo: {isNewUser: reply.isNewUser ?? isNewUser, providerId: null, profile: null, username: null}};
  }
  async function token(app, force, session = sessions[app]) {
    if (!session) throw failure('no-current-user', 'No user currently signed in.');
    if (force || session.expires < Date.now() + 300_000) {
      const reply = await post(`https://securetoken.googleapis.com/v1/token?key=${apps[app].apiKey}`, {grant_type: 'refresh_token', refresh_token: session.refreshToken});
      keep(session, reply.id_token, reply.refresh_token, reply.expires_in);
      if (session === sessions[app]) emit('auth_id_token_changed', {appName: app, user: session.user});
    }
    return session.idToken;
  }
  modules.NativeRNFBTurboAuth = {
    getConstants: () => ({APP_LANGUAGE: {'[DEFAULT]': 'ja'}, APP_USER: {}}),
    configureAuthDomain() {}, removeAuthStateListener() {}, removeIdTokenListener() {}, setLanguageCode() {}, useDeviceLanguage() {},
    // The native SDKs report the current user once to every new listener.
    addAuthStateListener: app => void Promise.resolve().then(() => emit('auth_state_changed', {appName: app, user: sessions[app]?.user ?? null})),
    addIdTokenListener: app => void Promise.resolve().then(() => emit('auth_id_token_changed', {appName: app, user: sessions[app]?.user ?? null})),
    signInAnonymously: async app => sessions[app]?.user.isAnonymous ? {user: sessions[app].user} : signIn(app, 'signUp', {}, true),
    createUserWithEmailAndPassword: (app, email, password) => signIn(app, 'signUp', {email, password}, true),
    signInWithEmailAndPassword: (app, email, password) => signIn(app, 'signInWithPassword', {email, password}),
    signInWithEmailLink: (app, email, link) => signIn(app, 'signInWithEmailLink', {email, oobCode: new URL(link).searchParams.get('oobCode')}),
    signInWithCustomToken: (app, customToken) => signIn(app, 'signInWithCustomToken', {token: customToken}),
    isSignInWithEmailLink: (app, link) => /[?&]mode=signIn/.test(link) && /[?&]oobCode=/.test(link),
    async signOut(app) {
      if (!sessions[app]) throw failure('no-current-user', 'No user currently signed in.');
      delete sessions[app];
      announce(app);
    },
    reload: app => { if (!sessions[app]) throw failure('no-current-user', 'No user currently signed in.'); return lookup(app, sessions[app]); },
    getIdToken: (app, force) => token(app, force),
    sendPasswordResetEmail: async (app, email) => { await identity(app, 'sendOobCode', {requestType: 'PASSWORD_RESET', email}); },
    fetchSignInMethodsForEmail: async (app, email) => (await identity(app, 'createAuthUri', {identifier: email, continueUri: 'http://localhost'})).signinMethods ?? [],
    ...missing('Auth', ['getCustomAuthDomain', 'forceRecaptchaFlowForTesting', 'setAutoRetrievedSmsCodeForPhoneNumber', 'setAppVerificationDisabledForTesting', 'useUserAccessGroup', 'revokeToken', 'sendSignInLinkToEmail', 'deleteUser',
      'sendEmailVerification', 'verifyBeforeUpdateEmail', 'updateEmail', 'updatePassword', 'updatePhoneNumber', 'updateProfile', 'getIdTokenResult', 'signInWithCredential', 'signInWithProvider', 'signInWithPhoneNumber',
      'verifyPhoneNumberWithMultiFactorInfo', 'verifyPhoneNumberForMultiFactor', 'resolveMultiFactorSignIn', 'resolveTotpSignIn', 'generateTotpSecret', 'generateQrCodeUrl', 'openInOtpApp', 'getSession', 'unenrollMultiFactor',
      'finalizeMultiFactorEnrollment', 'finalizeTotpEnrollment', 'confirmationResultConfirm', 'verifyPhoneNumber', 'confirmPasswordReset', 'applyActionCode', 'checkActionCode', 'linkWithCredential', 'linkWithProvider', 'unlink',
      'reauthenticateWithCredential', 'reauthenticateWithProvider', 'setTenantId', 'verifyPasswordResetCode', 'useEmulator']),
  };

  // --- Remote Config. Each app has the defaults it set, the values it fetched and the values it activated. ---
  const configs = {}, config = app => (configs[app] ??= {defaults: {}, fetched: null, active: {}, fetchTimeout: 60, minimumFetchInterval: 43200, lastFetchTime: -1, lastFetchStatus: 'no_fetch_yet'});
  const constants = app => {
    const {defaults, active, fetchTimeout, minimumFetchInterval, lastFetchTime, lastFetchStatus} = config(app), values = {};
    for (const [source, from] of [['default', defaults], ['remote', active]]) for (const key in from) values[key] = {value: String(from[key]), source};
    return {fetchTimeout, minimumFetchInterval, lastFetchTime, lastFetchStatus, values};
  };
  const after = (app, result) => ({result, constants: constants(app)});
  const activate = app => { const c = config(app), changed = c.fetched != null; if (changed) { c.active = c.fetched; c.fetched = null; } return changed; };
  async function fetchConfig(app, interval = config(app).minimumFetchInterval) {
    const c = config(app), {projectId, apiKey, appId} = apps[app];
    if (c.lastFetchTime >= 0 && Date.now() - c.lastFetchTime < interval * 1000) return;
    try {
      const reply = await post(`https://firebaseremoteconfig.googleapis.com/v1/projects/${projectId}/namespaces/firebase:fetch?key=${apiKey}`, {appId});
      Object.assign(c, {lastFetchTime: Date.now(), lastFetchStatus: 'success', fetched: reply.entries ?? c.fetched});
    } catch (error) { c.lastFetchStatus = 'failure'; throw failure('failure', error.message); }
  }
  modules.NativeRNFBTurboConfig = {
    getConstants: () => constants('[DEFAULT]'),
    ensureInitialized: async app => after(app, null),
    setConfigSettings: async (app, settings) => { Object.assign(config(app), settings); return after(app, null); },
    setDefaults: async (app, defaults) => { config(app).defaults = defaults; return after(app, null); },
    fetch: async (app, interval) => { await fetchConfig(app, interval < 0 ? undefined : interval); return after(app, null); },
    activate: async app => after(app, activate(app)),
    fetchAndActivate: async app => { await fetchConfig(app); return after(app, activate(app)); },
    reset: async app => { delete configs[app]; return after(app, null); },
    onConfigUpdated() {}, removeConfigUpdateRegistration() {},
    ...missing('RemoteConfig', ['setDefaultsFromResource', 'setCustomSignals']),
  };

  // --- Notifications are off, as on a phone where the user has not allowed them. Nothing is ever delivered. ---
  modules.NativeRNFBTurboMessaging = {
    getConstants: () => ({isAutoInitEnabled: true, isDeliveryMetricsExportToBigQueryEnabled: false, isRegisteredForRemoteNotifications: false, isNotificationDelegationEnabled: false}),
    hasPermission: async () => {
      const {status, granted} = permission('notifications');
      return ios && status === 'undetermined' ? -1 : Number(granted);
    },
    requestPermission: async () => Number((await permission('notifications', 'request')).granted),
    getToken: async () => 'petasos', getDidOpenSettingsForNotification: async () => false, getIsHeadless: async () => false, isNotificationDelegationEnabled: async () => false,
    signalBackgroundMessageHandlerSet() {}, completeNotificationProcessing() {},
    ...done(['getInitialNotification', 'setAutoInitEnabled', 'deleteToken', 'register', 'unregister', 'getAPNSToken', 'setAPNSToken', 'registerForRemoteNotifications', 'unregisterForRemoteNotifications',
      'subscribeToTopic', 'unsubscribeFromTopic', 'setDeliveryMetricsExportToBigQuery', 'setNotificationDelegationEnabled']),
    ...missing('Messaging', ['sendMessage']),
  };

  // --- Reporting goes nowhere. ---
  modules.NativeRNFBTurboCrashlytics = {
    getConstants: () => ({isCrashlyticsCollectionEnabled: false, isErrorGenerationOnJSCrashEnabled: false, isCrashlyticsJavascriptExceptionHandlerChainingEnabled: true}),
    checkForUnsentReports: async () => false, didCrashOnPreviousExecution: async () => false, log() {}, sendUnsentReports() {}, recordError() {},
    crash() { throw new Error('the app called crashlytics().crash()'); },
    ...done(['crashWithStackPromise', 'deleteUnsentReports', 'logPromise', 'setAttribute', 'setAttributes', 'setUserId', 'recordErrorPromise', 'setCrashlyticsCollectionEnabled']),
  };
  modules.NativeRNFBTurboAnalytics = done(['logEvent', 'setAnalyticsCollectionEnabled', 'setSessionTimeoutDuration', 'getAppInstanceId', 'getSessionId', 'setUserId', 'setUserProperty', 'setUserProperties', 'resetAnalyticsData', 'setDefaultEventParameters', 'setConsent',
    'logTransaction', 'initiateOnDeviceConversionMeasurementWithEmailAddress', 'initiateOnDeviceConversionMeasurementWithHashedEmailAddress', 'initiateOnDeviceConversionMeasurementWithPhoneNumber', 'initiateOnDeviceConversionMeasurementWithHashedPhoneNumber']);
  modules.NativeRNFBTurboStorage = {
    getConstants: () => ({maxDownloadRetryTime: 600000, maxOperationRetryTime: 120000, maxUploadRetryTime: 600000}), setMaxDownloadRetryTime: async () => {}, setMaxOperationRetryTime: async () => {}, setMaxUploadRetryTime: async () => {},
    ...missing('Storage', ['deleteObject', 'getDownloadURL', 'getMetadata', 'updateMetadata', 'list', 'listAll', 'useEmulator', 'writeToFile', 'putFile', 'putString', 'setTaskStatus']),
  };
  modules.NativeRNFBTurboUtils = {getConstants: () => ({isRunningInTestLab: false, MAIN_BUNDLE: '', CACHES_DIRECTORY: '', DOCUMENT_DIRECTORY: '', TEMP_DIRECTORY: '', LIBRARY_DIRECTORY: '', PICTURES_DIRECTORY: '', MOVIES_DIRECTORY: ''}),
    ...missing('Utils', ['androidGetPlayServicesStatus', 'androidPromptForPlayServices', 'androidResolutionForPlayServices', 'androidMakePlayServicesAvailable'])};
})();
