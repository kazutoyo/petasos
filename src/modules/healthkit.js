// HealthKit eagerly binds the complete API even when the device has no health store.
(() => {
  if (__petasosConfig.platform !== 'ios') return;
  const p = globalThis.__petasos;
  ['CoreModule', 'MedicationModule', 'WorkoutsModule', 'CharacteristicTypeModule',
    'QuantityTypeModule', 'CategoryTypeModule', 'CorrelationTypeModule', 'ElectrocardiogramModule',
    'HeartbeatSeriesModule', 'StateOfMindModule'].forEach(name => {
    const raw = p.hybrid(name, name === 'CoreModule' ? {
      isHealthDataAvailable: () => false,
      isHealthDataAvailableAsync: async () => false,
    } : {});
    const instance = p.wrapModule('HealthKit.' + name, raw);
    raw.equals = other => other === instance;
    p.registerHybrid?.(instance);
    p.hybrids[name] = () => instance;
  });
})();
