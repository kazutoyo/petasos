// expo/fetch, which Expo SDK 58+ also installs as the global fetch. Deliver headers before reading the body.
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
    receive(part) {
      if (part.stream === 'data') {
        const chunk = bytes(atob(part.data));
        if (this.reading) this.emit('didReceiveResponseData', chunk);
        else this.chunks.push(chunk);
        return;
      }
      this.finished = true;
      this.failure = part.error;
      this.wake?.();
      if (this.reading) {
        if (part.error) this.emit('didFailWithError', part.error);
        else this.emit('didComplete');
      }
    }
    async startStreaming() {
      if (!this.chunks) return this.data;
      if (this.finished) return new Uint8Array(await this.arrayBuffer());
      this.reading = true;
      for (const chunk of this.chunks) this.emit('didReceiveResponseData', chunk);
      this.chunks.length = 0;
      return null;
    }
    cancelStreaming() { this.abort?.(); }
    async arrayBuffer() {
      if (!this.chunks) return this.data.buffer;
      if (!this.finished) await new Promise(resolve => { this.wake = resolve; });
      if (this.failure) throw Error(this.failure);
      const result = new Uint8Array(this.chunks.reduce((n, c) => n + c.length, 0));
      let offset = 0;
      for (const chunk of this.chunks) { result.set(chunk, offset); offset += chunk.length; }
      return result.buffer;
    }
    async text() { return new TextDecoder().decode(await this.arrayBuffer()); }
  }
  class NativeRequest extends expo.SharedObject {
    constructor(response) { super(); this.response = response; }
    start(url, {method = 'GET', headers = []}, data) {
      return new Promise((resolve, reject) => {
        this.response.abort = send({method, url, headers, streaming: 'bytes', body: data ? btoa(binary(data)) : null}, 0, answer => {
          if (this.response.chunks) return this.response.receive(answer);
          if (answer.stream === 'start') this.response.chunks = [];
          if (answer.error) return reject(new Error(answer.error));
          resolve(Object.assign(this.response, {answer, requested: url}));
        });
      });
    }
    cancel() { this.response.abort?.(); }
  }
  p.expoModule('ExpoFetchModule', {NativeRequest, NativeResponse});
})();
