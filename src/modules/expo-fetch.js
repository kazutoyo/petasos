// expo/fetch, which Expo SDK 58+ also installs as the global fetch. Bodies arrive in one piece.
(() => {
  const p = globalThis.__petasos;
  const {send, binary, bytes} = p.network;

  class NativeResponse extends expo.SharedObject {
    get status() { return this.answer?.status ?? -1; }
    get statusText() { return this.answer?.statusText ?? ''; }
    get url() { return this.answer?.url ?? this.requested; }
    get redirected() { return this.url !== this.requested; }
    get _rawHeaders() { return this.answer?.headers ?? []; }
    get data() { return bytes(atob(this.answer?.body ?? '')); }
    startStreaming() { return Promise.resolve(this.data); }
    cancelStreaming() {}
    async arrayBuffer() { return this.data.buffer; }
    async text() { return new TextDecoder().decode(this.data); }
  }
  class NativeRequest extends expo.SharedObject {
    constructor(response) { super(); this.response = response; }
    start(url, {method = 'GET', headers = []}, data) {
      return new Promise((resolve, reject) => {
        this.cancel = send({method, url, headers, body: data ? btoa(binary(data)) : null}, 0, answer => {
          if (answer.error) return reject(new Error(answer.error));
          resolve(Object.assign(this.response, {answer, requested: url}));
        });
      });
    }
    cancel() {}
  }
  p.expoModule('ExpoFetchModule', {NativeRequest, NativeResponse});
})();
