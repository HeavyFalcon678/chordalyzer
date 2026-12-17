// Beat tracking. Pure, so it runs under Node.
//
// 1. Onset strength: spectral flux of a short-window spectrogram (log
//    magnitude rises, summed over frequency), minus its local mean.
// 2. Tempo: autocorrelation of the onset envelope at one, two and four
//    beats (a real beat also repeats at the half bar and bar), weighted
//    towards about 100 BPM. When unsure it leans to the faster reading,
//    which only makes the snap grid finer.
// 3. Beats: dynamic programming (Ellis 2007): beats sit on strong onsets
//    and keep close to the tempo's spacing.

import { FFT } from './fft.js';

const N = 1024;         // ~46 ms at 22 kHz: short enough for sharp onsets
const H = 256;          // ~12 ms between onset frames
const TIGHTNESS = 100;  // how strongly beats keep to the tempo
const MIN_BPM = 40;
const MAX_BPM = 200;
const CENTRE_BPM = 100;
const BPM_STEP = 0.5;
const DOUBLE_SHARE = 0.8; // take double time if it scores at least this share of the best
const OCTAVE_SPREAD = 1; // tempo prior: Gaussian over log2(bpm), in octaves

/** Onset strength per frame of H samples, and the frame rate. */
export function onsetEnvelope(samples, sampleRate) {
  const frames = Math.max(1, Math.floor(samples.length / H));
  const fft = new FFT(N);
  const re = new Float64Array(N), im = new Float64Array(N);
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const bins = N / 2;
  let prev = new Float64Array(bins), cur = new Float64Array(bins);
  const flux = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const start = f * H - N / 2;
    for (let i = 0; i < N; i++) {
      const idx = start + i;
      re[i] = idx >= 0 && idx < samples.length ? samples[idx] * win[i] : 0;
      im[i] = 0;
    }
    fft.transform(re, im);
    let sum = 0;
    for (let k = 1; k < bins; k++) {
      cur[k] = Math.log1p(100 * Math.hypot(re[k], im[k]));
      if (f > 0 && cur[k] > prev[k]) sum += cur[k] - prev[k];
    }
    flux[f] = sum;
    [prev, cur] = [cur, prev];
  }
  // Remove the local mean (~0.4 s) so sustained loudness doesn't count.
  const rate = sampleRate / H;
  const half = Math.max(1, Math.round(0.2 * rate));
  const env = new Float32Array(frames);
  let acc = 0;
  const prefix = new Float64Array(frames + 1);
  for (let f = 0; f < frames; f++) prefix[f + 1] = (acc += flux[f]);
  for (let f = 0; f < frames; f++) {
    const a = Math.max(0, f - half), b = Math.min(frames, f + half + 1);
    env[f] = Math.max(0, flux[f] - (prefix[b] - prefix[a]) / (b - a));
  }
  return { env, rate };
}

function gaussianSmooth(x, sigma) {
  const r = Math.ceil(3 * sigma);
  const k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-0.5 * ((i - r) / sigma) ** 2));
  const out = new Float64Array(x.length);
  for (let f = 0; f < x.length; f++) {
    let s = 0;
    for (let i = -r; i <= r; i++) {
      const g = f + i;
      if (g >= 0 && g < x.length) s += k[i + r] * x[g];
    }
    out[f] = s;
  }
  return out;
}

/** Tempo in BPM from an onset envelope. */
export function estimateTempo(rawEnv, rate) {
  // Smooth (~30 ms) so a strum's spread-out onsets still line up beat to beat.
  const sigma = Math.max(1, 0.03 * rate);
  const env = gaussianSmooth(rawEnv, sigma);
  const ac = new Map();
  const acAt = (lag) => {
    const L = Math.round(lag);
    if (L < 1 || L >= env.length) return 0;
    if (!ac.has(L)) {
      let a = 0;
      for (let f = L; f < env.length; f++) a += env[f] * env[f - L];
      ac.set(L, a / (env.length - L));
    }
    return ac.get(L);
  };
  const scoreOf = (bpm) => {
    const lag = (60 * rate) / bpm;
    const z = Math.log2(bpm / CENTRE_BPM) / OCTAVE_SPREAD;
    return (acAt(lag) + acAt(2 * lag) + acAt(4 * lag)) * Math.exp(-0.5 * z * z);
  };
  let best = CENTRE_BPM, bestScore = -1;
  for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm += BPM_STEP) {
    const score = scoreOf(bpm);
    if (score > bestScore) { bestScore = score; best = bpm; }
  }
  // Too slow a beat would forbid real chord changes; take double time
  // when it's nearly as well supported.
  if (2 * best <= MAX_BPM && scoreOf(2 * best) >= DOUBLE_SHARE * bestScore) best *= 2;
  return best;
}

/**
 * Beats of a recording.
 * @returns {{bpm:number, beats:Float64Array}} beat times in seconds
 */
export function trackBeats(samples, sampleRate) {
  const { env, rate } = onsetEnvelope(samples, sampleRate);
  const bpm = estimateTempo(env, rate);
  const period = (60 * rate) / bpm;
  const F = env.length;

  // Normalise and lightly smooth the onsets (Gaussian, sigma = period / 32).
  let sd = 0;
  for (let f = 0; f < F; f++) sd += env[f] * env[f];
  sd = Math.sqrt(sd / F) || 1;
  const local = gaussianSmooth(env, Math.max(1, period / 32));
  for (let f = 0; f < F; f++) local[f] /= sd;

  // Dynamic programming: best total onset strength with tempo-consistent gaps.
  const score = new Float64Array(F);
  const back = new Int32Array(F).fill(-1);
  const lo = Math.round(period / 2), hi = Math.round(2 * period);
  for (let f = 0; f < F; f++) {
    let best = 0, from = -1;
    for (let g = f - hi; g <= f - lo; g++) {
      if (g < 0) continue;
      const s = score[g] - TIGHTNESS * Math.log((f - g) / period) ** 2;
      if (from < 0 || s > best) { best = s; from = g; }
    }
    score[f] = local[f] + (from >= 0 ? Math.max(0, best) : 0);
    back[f] = from >= 0 && best > 0 ? from : -1;
  }

  // Last beat: the best score within the final period; then trace back.
  let last = Math.max(0, F - 1);
  for (let f = Math.max(0, F - Math.ceil(period)); f < F; f++) if (score[f] > score[last]) last = f;
  const frames = [];
  for (let f = last; f >= 0; f = back[f]) frames.push(f);
  frames.reverse();
  return { bpm, beats: Float64Array.from(frames, (f) => f / rate) };
}

/**
 * Frames where the chord may change, for a snap division.
 * @param {Float64Array} beats beat times in seconds
 * @param {number|'bar'|'off'} division beats per grid step: 0.25, 0.5, 1, 2, or 'bar' (4)
 * @param {number} barPhase which beat (0-3) starts a bar
 * @returns {Uint8Array|null} 1 where a change is allowed; null for 'off'
 */
export function gridFrames(beats, division, frameDuration, frameCount, barPhase = 0) {
  if (division === 'off' || !beats || beats.length < 2) return null;
  const grid = new Uint8Array(frameCount);
  grid[0] = 1;
  const mark = (t) => {
    const f = Math.round(t / frameDuration);
    if (f >= 0 && f < frameCount) grid[f] = 1;
  };
  const gaps = [];
  for (let i = 1; i < beats.length; i++) gaps.push(beats[i] - beats[i - 1]);
  const period = gaps.sort((a, b) => a - b)[gaps.length >> 1];
  const end = frameCount * frameDuration;
  // The beats, extended at the same period before the first and after the last.
  const all = [];
  for (let t = beats[0] - period, i = -1; t > -period; t -= period, i--) all.unshift({ t, i });
  beats.forEach((t, i) => all.push({ t, i }));
  for (let t = beats[beats.length - 1] + period, i = beats.length; t < end + period; t += period, i++) all.push({ t, i });
  const step = division === 'bar' ? 4 : division;
  if (step < 1) {
    const parts = Math.round(1 / step);
    for (let k = 0; k + 1 < all.length; k++) {
      const a = all[k].t, b = all[k + 1].t;
      for (let p = 0; p < parts; p++) mark(a + ((b - a) * p) / parts);
    }
  } else {
    for (const { t, i } of all) if ((((i - barPhase) % step) + step) % step === 0) mark(t);
  }
  return grid;
}
