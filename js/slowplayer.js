// Main-thread side of the slow playback worklet. Used for speeds the
// browser/YouTube can't do (below 0.25x).

export class SlowPlayer {
  constructor() {
    this.ctx = null;
    this.node = null;
    this.source = null;
    this.sampleRate = 44100;
    this.rate = 0.25;
    this.playing = false;
    this.last = { pos: 0, time: 0 };
    this.onEnded = null;
  }

  // Load (once per source) the samples the roll was analysed from.
  ensure(source) {
    if (this.source !== source) {
      this.source = source;
      this.loading = this.load(source);
    }
    return this.loading;
  }

  async load(source) {
    if (this.ctx) {
      const old = this.ctx;
      this.ctx = this.node = null;
      await old.close();
    }
    this.sampleRate = source.sampleRate;
    this.ctx = new AudioContext({ sampleRate: source.sampleRate });
    await this.ctx.audioWorklet.addModule(new URL('./slow-worklet.js', import.meta.url));
    this.node = new AudioWorkletNode(this.ctx, 'slow-player', { numberOfInputs: 0, outputChannelCount: [1] });
    this.node.connect(this.ctx.destination);
    this.node.port.onmessage = (e) => {
      const msg = e.data;
      if (msg.type === 'pos') {
        this.last = { pos: msg.pos, time: msg.time };
      } else if (msg.type === 'ended') {
        this.playing = false;
        this.onEnded?.();
      }
    };
    this.node.port.postMessage({ type: 'load', samples: source.samples });
    this.node.port.postMessage({ type: 'rate', rate: this.rate });
    this.playing = false;
    this.last = { pos: 0, time: this.ctx.currentTime };
  }

  get ready() { return !!this.node; }

  getTime() {
    if (!this.ctx) return 0;
    const sec = this.last.pos / this.sampleRate;
    if (!this.playing) return sec;
    return sec + Math.max(0, this.ctx.currentTime - this.last.time) * this.rate;
  }

  isPlaying() { return this.playing; }

  play() {
    if (!this.node) return;
    this.ctx.resume();
    this.playing = true;
    this.node.port.postMessage({ type: 'play' });
  }

  pause() {
    if (!this.node) return;
    this.last = { pos: this.getTime() * this.sampleRate, time: this.ctx.currentTime };
    this.playing = false;
    this.node.port.postMessage({ type: 'pause' });
  }

  seek(t) {
    if (!this.node) return;
    this.last = { pos: t * this.sampleRate, time: this.ctx.currentTime };
    this.node.port.postMessage({ type: 'seek', pos: t * this.sampleRate });
  }

  setRate(r) {
    this.rate = r;
    this.node?.port.postMessage({ type: 'rate', rate: r });
  }
}
