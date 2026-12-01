// Records the current tab's audio via getDisplayMedia (Chrome/Edge).

export class TabCapture {
  constructor() {
    this.stream = null;
    this.ctx = null;
    this.node = null;
    this.chunks = [];
    this.syncPoints = [];
    this.timer = null;
    this.t0 = 0;
    this.onEnded = null;
  }

  // Why capture can't work here, or null if it can.
  static get unsupportedReason() {
    if (!window.isSecureContext) {
      return `Tab capture only works on secure pages. Open this page at http://localhost:${location.port || 80}/ `
        + `(or the github.io site) instead of ${location.origin}.`;
    }
    if (!navigator.mediaDevices?.getDisplayMedia || !('AudioWorkletNode' in window)) {
      return 'This browser can\'t capture tab audio. Use Chrome or Edge, or the Audio file tab.';
    }
    return null;
  }

  // getVideoState: () => ({ v, playing, rate }) sampled for the time map,
  // or null when recording another tab whose position we can't read.
  async start(getVideoState, { otherTab = false } = {}) {
    const stream = await navigator.mediaDevices.getDisplayMedia(otherTab
      ? {
        video: true,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        preferCurrentTab: false,
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'exclude',
      }
      : {
        video: true,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        preferCurrentTab: true,
        selfBrowserSurface: 'include',
        systemAudio: 'exclude',
      });
    stream.getVideoTracks().forEach((t) => t.stop());
    const audioTracks = stream.getAudioTracks();
    if (!audioTracks.length) {
      stream.getTracks().forEach((t) => t.stop());
      const which = otherTab ? 'the YouTube tab under "Chrome tab"' : '"This tab"';
      throw new Error(`No audio was shared. Pick ${which} and make sure "Share tab audio" is switched on. `
        + '(Firefox and Safari can\'t share tab audio. Use Chrome or Edge.)');
    }

    this.stream = stream;
    this.ctx = new AudioContext();
    await this.ctx.audioWorklet.addModule(new URL('./recorder-worklet.js', import.meta.url));
    const source = this.ctx.createMediaStreamSource(stream);
    this.node = new AudioWorkletNode(this.ctx, 'recorder', {
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 2,
      channelCountMode: 'explicit', // keep a stereo tab stereo (for vocal removal)
    });
    this.node.port.onmessage = (e) => this.chunks.push(e.data);
    source.connect(this.node);
    // The worklet outputs silence; connecting keeps the graph pulling it.
    this.node.connect(this.ctx.destination);

    this.chunks = [];
    this.syncPoints = [];
    this.t0 = this.ctx.currentTime;
    if (getVideoState) {
      const sample = () => {
        const s = getVideoState();
        this.syncPoints.push({ t: this.ctx.currentTime - this.t0, ...s });
      };
      sample();
      this.timer = setInterval(sample, 250);
    }
    audioTracks[0].addEventListener('ended', () => this.onEnded?.());
  }

  get elapsed() {
    return this.ctx ? this.ctx.currentTime - this.t0 : 0;
  }

  async stop() {
    clearInterval(this.timer);
    const sampleRate = this.ctx.sampleRate;
    // Ask the worklet for its partial block, then give the message a moment to land.
    this.node.port.postMessage('flush');
    await new Promise((r) => setTimeout(r, 100));
    this.stream.getTracks().forEach((t) => t.stop());
    this.node.disconnect();
    await this.ctx.close();

    const total = this.chunks.reduce((n, c) => n + c.l.length, 0);
    const left = new Float32Array(total);
    const right = new Float32Array(total);
    let off = 0;
    let stereo = false;
    for (const c of this.chunks) {
      left.set(c.l, off);
      right.set(c.r, off);
      off += c.l.length;
      stereo ||= c.stereo;
    }
    const samples = new Float32Array(total);
    for (let i = 0; i < total; i++) samples[i] = (left[i] + right[i]) / 2;
    const result = { samples, left, right: stereo ? right : null, sampleRate, syncPoints: this.syncPoints };
    this.stream = this.ctx = this.node = null;
    this.chunks = [];
    return result;
  }
}
