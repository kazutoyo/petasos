// Offline store. No purchase or entitlement is simulated.
(() => {
  const p = globalThis.__petasos;
  p.expoModule('ExpoOnsideModule', {async checkInstallationFromOnsideAsync() { return null; }});
  p.expoModule('ExpoIap', {
    async initConnection() { return false; },
    async endConnection() { return true; },
  });
})();
