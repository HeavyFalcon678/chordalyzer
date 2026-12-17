// Pure analysis core: mono PCM -> note salience over time.
// No DOM usage, so it runs in a Web Worker and under Node for tests.

import { FFT } from './fft.js';
import { MIDI_MIN, NOTE_COUNT, midiToFreq } from './notes.js';
import { trackBeats } from './beats.js';

export const TOP_K = 8;

// Long window = fine pitch resolution (needed to split low-E semitones);
// short window = sharper timing for fast passages.
export const DETAIL = {
  balanced: { fftSize: 8192, hop: 1024 },
  fast: { fftSize: 4096, hop: 512 },
};

const SALIENCE_HARMONICS = [1, 0.5, 0.33, 0.25, 0.2];
const SUBTRACT_HARMONICS = 8;
const DB_RANGE = 45;
const PEAK_CENTS = 45;       // a note needs a spectral peak this close to its pitch
const RESIDUAL_SHARE = 0.3;  // ...and this much of its fundamental left after louder notes are taken out
const NEXT_PICK = 0.08;      // stop picking below this share of the first pick
const NEIGHBOUR_SHARE = 0.4; // a low note beside a picked one needs this much of its fundamental

// Decimate by an integer factor with a windowed-sinc low-pass so
// a 44.1/48 kHz song ends up around 22-24 kHz.
export function downsample(samples, sampleRate) {
  const factor = Math.max(1, Math.floor(sampleRate / 20000));
  if (factor === 1) return { samples, sampleRate };

  const taps = 63;
  const half = (taps - 1) / 2;
  const cutoff = 0.45 / factor;
  const kernel = new Float32Array(taps);
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - half;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    const win = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1));
    kernel[i] = sinc * win;
    sum += kernel[i];
  }
  for (let i = 0; i < taps; i++) kernel[i] /= sum;

  const outLen = Math.floor(samples.length / factor);
  const out = new Float32Array(outLen);
  for (let o = 0; o < outLen; o++) {
    const center = o * factor;
    let acc = 0;
    for (let t = 0; t < taps; t++) {
      const idx = center + t - half;
      if (idx >= 0 && idx < samples.length) acc += samples[idx] * kernel[t];
    }
    out[o] = acc;
  }
  return { samples: out, sampleRate: sampleRate / factor };
}

// Peak magnitude near a frequency, allowing ~quarter-semitone of detune.
function peakNear(mag, bin) {
  const lo = Math.max(1, Math.floor(bin * 0.985));
  const hi = Math.min(mag.length - 1, Math.ceil(bin * 1.015));
  let best = 0;
  for (let k = lo; k <= hi; k++) if (mag[k] > best) best = mag[k];
  return best;
}

function harmonicAmps(mag, f0Bin, count, out) {
  for (let h = 0; h < count; h++) {
    const bin = f0Bin * (h + 1);
    out[h] = bin < mag.length - 1 ? peakNear(mag, bin) : 0;
  }
  return out;
}

function salienceOf(amps) {
  let s = 0;
  for (let h = 0; h < SALIENCE_HARMONICS.length; h++) s += SALIENCE_HARMONICS[h] * amps[h];
  return s;
}

// Hann window magnitude response at d bins from a sinusoid (1 at d = 0).
function hannLobe(d) {
  d = Math.abs(d);
  if (d < 1e-6) return 1;
  if (Math.abs(d - 1) < 1e-6) return 0.5;
  return Math.abs(Math.sin(Math.PI * d) / (Math.PI * d * (1 - d * d)));
}
const LOBE = 3; // bins either side; beyond this the response is under 3%

// Remove a detected note's partials from the residual spectrum. Each
// partial is located in the original spectrum and its whole window lobe
// is subtracted, which also removes the leakage that would otherwise
// show up as a ghost a semitone away. The fundamental goes entirely;
// higher partials are only reduced to a spectrally smoothed estimate so
// a coinciding note (e.g. a fifth or an octave above) keeps its share.
function subtractNote(rem, mag, f0Bin, amps) {
  for (let h = 0; h < SUBTRACT_HARMONICS; h++) {
    const a = amps[h];
    if (a <= 0) continue;
    let share = 1;
    if (h > 0) {
      const prev = amps[h - 1];
      const next = h + 1 < SUBTRACT_HARMONICS ? amps[h + 1] : a;
      share = Math.min(a, (prev + a + next) / 3) / a;
    }
    // Strongest original bin within half a semitone, refined by a parabola.
    const bin = f0Bin * (h + 1);
    const lo = Math.max(1, Math.ceil(bin / 1.029));
    const hi = Math.min(mag.length - 2, Math.floor(bin * 1.029));
    let kp = -1;
    for (let k = lo; k <= hi; k++) if (kp < 0 || mag[k] > mag[kp]) kp = k;
    if (kp < 0 || mag[kp] <= 0) continue;
    const l = mag[kp - 1], c = mag[kp], r = mag[kp + 1];
    const den = l - 2 * c + r;
    const delta = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / den)) : 0;
    const pos = kp + delta;
    const amp = (c / hannLobe(delta)) * share;
    const k0 = Math.max(1, Math.ceil(pos - LOBE));
    const k1 = Math.min(rem.length - 1, Math.floor(pos + LOBE));
    for (let k = k0; k <= k1; k++) rem[k] = Math.max(0, rem[k] - amp * hannLobe(k - pos));
  }
}

// Is there a local maximum in mag within PEAK_CENTS of this pitch? Low
// notes whose neighbours are under 3 bins away can share one merged peak,
// so there the test can't tell and always passes.
const crowded = (f0Bin) => f0Bin * (2 ** (1 / 12) - 1) < 3;
function hasPeak(mag, f0Bin) {
  if (crowded(f0Bin)) return true;
  const r = 2 ** (PEAK_CENTS / 1200);
  const lo = Math.max(1, Math.floor(f0Bin / r));
  const hi = Math.min(mag.length - 2, Math.ceil(f0Bin * r));
  for (let k = lo; k <= hi; k++) {
    if (mag[k] > mag[k - 1] && mag[k] >= mag[k + 1]) {
      const l = mag[k - 1], c = mag[k], rr = mag[k + 1];
      const den = l - 2 * c + rr;
      const pos = k + (den < 0 ? (0.5 * (l - rr)) / den : 0);
      if (pos >= f0Bin / r && pos <= f0Bin * r) return true;
    }
  }
  return false;
}

/**
 * Estimate the recording's tuning (A4 in Hz) from where its spectral peaks
 * sit between semitones: a weighted circular mean of their offsets.
 */
export function estimateTuning(samples, sampleRate, fftSize = 8192) {
  const fft = new FFT(fftSize);
  const re = new Float64Array(fftSize), im = new Float64Array(fftSize);
  const win = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / fftSize);
  const mag = new Float32Array(fftSize / 2);
  const binHz = sampleRate / fftSize;
  const step = Math.max(fftSize / 2, Math.floor((samples.length - fftSize) / 200));
  let sx = 0, sy = 0;
  for (let start = 0; start + fftSize <= samples.length; start += step) {
    for (let i = 0; i < fftSize; i++) { re[i] = samples[start + i] * win[i]; im[i] = 0; }
    fft.transform(re, im);
    let max = 0;
    for (let k = 0; k < mag.length; k++) { mag[k] = Math.hypot(re[k], im[k]); if (mag[k] > max) max = mag[k]; }
    const k0 = Math.ceil(75 / binHz), k1 = Math.min(mag.length - 2, Math.floor(1000 / binHz));
    for (let k = k0; k <= k1; k++) {
      const c = mag[k];
      if (c < max * 0.1 || c <= mag[k - 1] || c < mag[k + 1]) continue;
      const l = mag[k - 1], r = mag[k + 1];
      const den = l - 2 * c + r;
      const pos = k + (den < 0 ? (0.5 * (l - r)) / den : 0);
      const cents = 1200 * Math.log2((pos * binHz) / 440);
      const a = (2 * Math.PI * cents) / 100;
      sx += c * Math.cos(a);
      sy += c * Math.sin(a);
    }
  }
  if (!sx && !sy) return 440;
  const offset = (Math.atan2(sy, sx) / (2 * Math.PI)) * 100; // cents, -50..50
  return Math.min(480, Math.max(400, 440 * 2 ** (offset / 1200)));
}

function percentile(values, p) {
  const sorted = Float32Array.from(values).sort();
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

/**
 * @param {Float32Array} input mono PCM
 * @param {number} inputRate sample rate of input
 * @param {{a4?: number, detail?: keyof DETAIL, onProgress?: (fraction:number)=>void}} opts
 */
export function analyze(input, inputRate, opts = {}) {
  const { fftSize: FFT_SIZE, hop: HOP } = DETAIL[opts.detail] ?? DETAIL.balanced;
  const onProgress = opts.onProgress ?? (() => {});

  const { samples, sampleRate } = downsample(input, inputRate);
  const a4 = opts.a4 === 'auto' ? Math.round(estimateTuning(samples, sampleRate) * 10) / 10 : (opts.a4 ?? 440);
  const binHz = sampleRate / FFT_SIZE;
  const frameCount = Math.max(1, Math.ceil(samples.length / HOP));

  const window = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE);

  const f0Bins = new Float64Array(NOTE_COUNT);
  for (let n = 0; n < NOTE_COUNT; n++) f0Bins[n] = midiToFreq(MIDI_MIN + n, a4) / binHz;
  const crowdedNote = f0Bins.map((b) => (crowded(b) ? 1 : 0));

  const fft = new FFT(FFT_SIZE);
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const mag = new Float32Array(FFT_SIZE / 2);
  const rem = new Float32Array(FFT_SIZE / 2);
  const amps = new Float32Array(SUBTRACT_HARMONICS);
  const origSal = new Float32Array(NOTE_COUNT);
  const origF0 = new Float32Array(NOTE_COUNT);
  const peak = new Uint8Array(NOTE_COUNT);
  const picked = new Uint8Array(NOTE_COUNT);

  const rawSalience = new Float32Array(frameCount * NOTE_COUNT);
  const top = new Int8Array(frameCount * TOP_K).fill(-1);
  const topRaw = new Float32Array(frameCount * TOP_K);
  const frameMax = new Float32Array(frameCount);

  for (let f = 0; f < frameCount; f++) {
    // Frame f is centred on sample f * HOP.
    const start = f * HOP - FFT_SIZE / 2;
    for (let i = 0; i < FFT_SIZE; i++) {
      const idx = start + i;
      re[i] = idx >= 0 && idx < samples.length ? samples[idx] * window[i] : 0;
      im[i] = 0;
    }
    fft.transform(re, im);
    for (let k = 0; k < mag.length; k++) {
      mag[k] = Math.hypot(re[k], im[k]);
      rem[k] = mag[k];
    }

    let fmax = 0;
    for (let n = 0; n < NOTE_COUNT; n++) {
      harmonicAmps(mag, f0Bins[n], SALIENCE_HARMONICS.length, amps);
      // Fade notes with little energy at their own fundamental, which
      // otherwise light up an octave below every real note.
      let hmax = 0;
      for (let h = 0; h < SALIENCE_HARMONICS.length; h++) if (amps[h] > hmax) hmax = amps[h];
      const fundamental = hmax > 0 ? Math.sqrt(amps[0] / hmax) : 0;
      peak[n] = hasPeak(mag, f0Bins[n]) ? 1 : 0;
      origSal[n] = salienceOf(amps);
      origF0[n] = amps[0];
      const s = origSal[n] * fundamental;
      rawSalience[f * NOTE_COUNT + n] = s;
      if (s > fmax) fmax = s;
    }
    frameMax[f] = fmax;

    // Greedy multi-note estimation on the residual spectrum. A candidate
    // needs a real spectral peak at its own pitch (leakage beside a loud
    // note has none), and enough of its fundamental left once louder notes
    // are taken out (otherwise it's their overtone).
    let first = 0;
    picked.fill(0);
    for (let k = 0; k < TOP_K; k++) {
      let best = -1;
      let bestSal = 0;
      for (let n = 0; n < NOTE_COUNT; n++) {
        if (picked[n] || !peak[n]) continue;
        const s = salienceOf(harmonicAmps(rem, f0Bins[n], SALIENCE_HARMONICS.length, amps));
        // An overtone of a louder note has its "fundamental" used up by
        // that note; a real lower note (C3 under C4) keeps its own.
        if (amps[0] < origF0[n] * RESIDUAL_SHARE) continue;
        // Where semitones are too close for the peak test, what's left
        // beside a picked note is mostly its leakage unless it's strong.
        if (crowdedNote[n] && ((n > 0 && picked[n - 1] && amps[0] < origF0[n - 1] * NEIGHBOUR_SHARE)
          || (n + 1 < NOTE_COUNT && picked[n + 1] && amps[0] < origF0[n + 1] * NEIGHBOUR_SHARE))) continue;
        if (s > bestSal) { bestSal = s; best = n; }
      }
      if (best < 0 || bestSal <= 0) break;
      if (k === 0) first = bestSal;
      else if (bestSal < first * NEXT_PICK) break;
      picked[best] = 1;
      top[f * TOP_K + k] = best;
      topRaw[f * TOP_K + k] = bestSal;
      harmonicAmps(rem, f0Bins[best], SUBTRACT_HARMONICS, amps);
      subtractNote(rem, mag, f0Bins[best], amps);
    }

    if ((f & 63) === 0) onProgress(f / frameCount);
  }

  // Normalise against a loud-but-not-peak reference so a single
  // transient doesn't squash the rest of the song.
  const ref = Math.max(percentile(frameMax, 0.98), 1e-9);
  const floor = ref * 0.03;

  const salience = new Float32Array(rawSalience.length);
  for (let i = 0; i < rawSalience.length; i++) {
    const db = 20 * Math.log10(rawSalience[i] / ref + 1e-12);
    salience[i] = Math.min(1, Math.max(0, 1 + db / DB_RANGE));
  }

  // Per-note strength tracks, smoothed with a 3-frame median: drops notes
  // seen in a single frame and fills single-frame gaps.
  const track = new Float32Array(frameCount * NOTE_COUNT);
  for (let i = 0; i < topRaw.length; i++) {
    if (top[i] < 0 || topRaw[i] < floor) continue;
    const f = Math.floor(i / TOP_K);
    track[f * NOTE_COUNT + top[i]] = Math.min(1, topRaw[i] / ref);
  }
  top.fill(-1);
  const topStrength = new Float32Array(topRaw.length);
  const order = [];
  for (let f = 0; f < frameCount; f++) {
    order.length = 0;
    for (let n = 0; n < NOTE_COUNT; n++) {
      const a = track[Math.max(0, f - 1) * NOTE_COUNT + n];
      const b = track[f * NOTE_COUNT + n];
      const c = track[Math.min(frameCount - 1, f + 1) * NOTE_COUNT + n];
      const m = Math.max(Math.min(a, b), Math.min(Math.max(a, b), c)); // median of 3
      if (m > 0) order.push([n, m]);
    }
    order.sort((x, y) => y[1] - x[1]);
    for (let k = 0; k < Math.min(TOP_K, order.length); k++) {
      top[f * TOP_K + k] = order[k][0];
      topStrength[f * TOP_K + k] = order[k][1];
    }
  }

  const { bpm, beats } = trackBeats(samples, sampleRate);
  onProgress(1);
  return {
    a4,
    bpm,
    beats,
    sampleRate,
    hop: HOP,
    frameDuration: HOP / sampleRate,
    frameCount,
    noteCount: NOTE_COUNT,
    midiMin: MIDI_MIN,
    topK: TOP_K,
    salience,
    top,
    topStrength,
  };
}
