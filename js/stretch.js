// Phase-vocoder time stretcher with identity phase locking.
// Pure JS so it runs in an AudioWorklet and under Node for tests.

import { FFT } from './fft.js';

export class PhaseVocoder {
  constructor(n = 4096, hop = 1024) {
    this.n = n;
    this.hop = hop;
    this.fft = new FFT(n);
    this.window = new Float32Array(n);
    let wsum = 0;
    for (let i = 0; i < n; i++) {
      this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
      wsum += this.window[i] * this.window[i];
    }
    this.norm = wsum / hop; // overlap-add gain of analysis * synthesis windows
    const bins = n / 2 + 1;
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    this.mag = new Float64Array(bins);
    this.phase = new Float64Array(bins);
    this.prevPhase = new Float64Array(bins);
    this.synthPhase = new Float64Array(bins);
    this.peakOf = new Int32Array(bins);
    this.accum = new Float32Array(n);
    this.reset();
  }

  reset() {
    this.prevStart = null;
    this.accum.fill(0);
  }

  // Analyse the frame centred on src[pos] and return the next `hop`
  // output samples. Advancing pos by hop * rate between calls stretches
  // time by 1 / rate without changing pitch.
  synthesize(src, pos) {
    const { n, hop, re, im, mag, phase, prevPhase, synthPhase, window } = this;
    const bins = n / 2 + 1;
    const start = Math.round(pos) - n / 2;
    for (let i = 0; i < n; i++) {
      const idx = start + i;
      re[i] = idx >= 0 && idx < src.length ? src[idx] * window[i] : 0;
      im[i] = 0;
    }
    this.fft.transform(re, im);
    for (let k = 0; k < bins; k++) {
      mag[k] = Math.hypot(re[k], im[k]);
      phase[k] = Math.atan2(im[k], re[k]);
    }

    const ha = this.prevStart == null ? 0 : start - this.prevStart;
    if (ha <= 0 || ha > n) {
      // First frame or a jump: take the analysis phases as they are.
      synthPhase.set(phase);
    } else {
      // Each bin follows its nearest spectral peak so partials stay coherent.
      const peaks = [];
      for (let k = 1; k < bins - 1; k++) {
        if (mag[k] > mag[k - 1] && mag[k] >= mag[k + 1]) peaks.push(k);
      }
      if (!peaks.length) peaks.push(0);
      let p = 0;
      for (let k = 0; k < bins; k++) {
        while (p + 1 < peaks.length && Math.abs(peaks[p + 1] - k) < Math.abs(peaks[p] - k)) p++;
        this.peakOf[k] = peaks[p];
      }
      for (const k of peaks) {
        const omega = (2 * Math.PI * k) / n;
        let d = phase[k] - prevPhase[k] - omega * ha;
        d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
        synthPhase[k] += (omega + d / ha) * hop;
      }
      for (let k = 0; k < bins; k++) {
        const pk = this.peakOf[k];
        if (pk !== k) synthPhase[k] = synthPhase[pk] + phase[k] - phase[pk];
      }
    }
    prevPhase.set(phase);
    this.prevStart = start;

    // Inverse FFT via conj(FFT(conj(X))) / n, with a Hermitian spectrum.
    for (let k = 0; k < bins; k++) {
      re[k] = mag[k] * Math.cos(synthPhase[k]);
      im[k] = -mag[k] * Math.sin(synthPhase[k]);
    }
    for (let k = 1; k < n / 2; k++) {
      re[n - k] = re[k];
      im[n - k] = -im[k];
    }
    this.fft.transform(re, im);

    const { accum, norm } = this;
    const scale = 1 / (n * norm);
    for (let i = 0; i < n; i++) accum[i] += re[i] * window[i] * scale;
    const out = accum.slice(0, hop);
    accum.copyWithin(0, hop);
    accum.fill(0, n - hop);
    return out;
  }
}
