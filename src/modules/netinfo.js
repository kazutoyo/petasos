// @react-native-community/netinfo (RNCNetInfo).
(() => {
  const p = globalThis.__petasos, ios = __petasosConfig.platform === 'ios';
  // ponytail: one fixed Wi-Fi link, no access to network identifiers.
  const ipAddress = '192.168.1.2', subnet = '255.255.255.0';
  let fetchSSID = false;
  function network(type) {
    type ??= 'wifi';
    const wifi = type === 'wifi', isConnected = !ios || wifi;
    const details = wifi || type === 'ethernet' ? {ipAddress, subnet} : {};
    if (ios && type === 'cellular') Object.assign(details, {cellularGeneration: null, carrier: null});
    if (wifi && ios && fetchSSID) Object.assign(details, {ssid: null, bssid: null});
    if (wifi && !ios) Object.assign(details, {bssid: '02:00:00:00:00:00', strength: 90, frequency: 5180, linkSpeed: 300, rxLinkSpeed: 300, txLinkSpeed: 300});
    if (isConnected) details.isConnectionExpensive = false;
    return {type, isConnected, details, ...!ios && {isInternetReachable: wifi, isWifiEnabled: true}};
  }
  p.modules.RNCNetInfo = {
    configure(options) { fetchSSID = options.shouldFetchWiFiSSID; },
    addListener(name) {
      if (name === 'netInfo.networkStatusDidChange') Promise.resolve().then(() => globalThis.__rctDeviceEventEmitter?.emit(name, network()));
    },
    removeListeners() {}, getCurrentState: async type => network(type),
  };
})();
