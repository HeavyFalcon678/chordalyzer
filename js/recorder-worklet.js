// Collects stereo PCM from the captured tab stream and posts it in blocks
// of { l, r, stereo } (r copies l when the input is mono).

const BLOCK = 4096;

class RecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.l = new Float32Array(BLOCK);
    this.r = new Float32Array(BLOCK);
    this.len = 0;
    this.stereo = false;
    this.port.onmessage = (e) => {
      if (e.data === 'flush') this.flush();
    };
  }

  flush() {
    if (this.len === 0) return;
    const l = this.l.slice(0, this.len);
    const r = this.r.slice(0, this.len);
    this.port.postMessage({ l, r, stereo: this.stereo }, [l.buffer, r.buffer]);
    this.len = 0;
    this.stereo = false;
  }

  process(inputs) {
    const input = inputs[0];
    if (input && input.length) {
      const left = input[0];
      const right = input[1] ?? input[0];
      if (input.length > 1) this.stereo = true;
      for (let i = 0; i < left.length; i++) {
        this.l[this.len] = left[i];
        this.r[this.len] = right[i];
        if (++this.len === BLOCK) this.flush();
      }
    }
    return true;
  }
}

registerProcessor('recorder', RecorderProcessor);
