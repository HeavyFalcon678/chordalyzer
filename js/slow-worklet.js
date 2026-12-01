// Pitch-preserving slow playback of an in-memory buffer.

import { PhaseVocoder } from './stretch.js';

class SlowPlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.pv = new PhaseVocoder(4096, 1024);
    this.src = null;
    this.pos = 0;
    this.rate = 0.25;
    this.playing = false;
    this.out = new Float32Array(0);
    this.outIdx = 0;
    this.quanta = 0;
    this.port.onmessage = (e) => this.handle(e.data);
  }

  handle(msg) {
    switch (msg.type) {
      case 'load':
        this.src = msg.samples;
        this.seek(0);
        break;
      case 'seek':
        this.seek(msg.pos);
        break;
      case 'rate':
        this.rate = msg.rate;
        break;
      case 'play':
        if (this.src && this.pos >= this.src.length) this.seek(0);
        this.playing = true;
        break;
      case 'pause':
        this.playing = false;
        break;
    }
    this.report();
  }

  seek(pos) {
    this.pos = Math.max(0, pos);
    this.pv.reset();
    this.out = new Float32Array(0);
    this.outIdx = 0;
  }

  // Position of the sample being heard, give or take the vocoder's latency.
  heardPos() {
    return Math.max(0, this.pos - (this.out.length - this.outIdx) * this.rate);
  }

  report() {
    this.port.postMessage({ type: 'pos', pos: this.heardPos(), time: currentTime, playing: this.playing });
  }

  process(_inputs, outputs) {
    const ch = outputs[0][0];
    if (!this.playing || !this.src) {
      ch.fill(0);
      return true;
    }
    for (let i = 0; i < ch.length; i++) {
      if (this.outIdx >= this.out.length) {
        if (this.pos >= this.src.length) {
          this.playing = false;
          ch.fill(0, i);
          this.port.postMessage({ type: 'ended' });
          break;
        }
        this.out = this.pv.synthesize(this.src, this.pos);
        this.outIdx = 0;
        this.pos += this.pv.hop * this.rate;
      }
      ch[i] = this.out[this.outIdx++];
    }
    if (++this.quanta % 16 === 0) this.report();
    return true;
  }
}

registerProcessor('slow-player', SlowPlayerProcessor);
