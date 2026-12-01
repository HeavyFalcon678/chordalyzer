// Cheap source separation before analysis, in one streaming STFT pass:
// - drums: harmonic/percussive separation by median filtering. Sustained
//   notes are smooth along time, drum hits are smooth along frequency,
//   so a soft mask keeps whatever looks more like the former.
// - vocals: centre removal. Bins that are identical in both channels
//   (where singers are usually mixed) are attenuated. Needs stereo.
// Pure, so it runs in the analysis worker and under Node for tests.

import { FFT } from './fft.js';

const N = 2048;
const HOP = 512;
const BINS = N / 2 + 1;
const T_MED = 17;               // frames in the time median (~200 ms at 44.1 kHz)
const F_HALF = 8;               // bins either side in the frequency median
const LAG = (T_MED - 1) / 2;
const CENTRE_MIN_HZ = 120;      // keep the bass/kick region out of centre removal
const MONO_SIDE_RATIO = 1e-3;   // side/mid energy below this counts as mono

/**
 * @param {{left: Float32Array, right?: Float32Array|null, sampleRate: number}} input
 * @param {{drums?: boolean, vocals?: boolean, onProgress?: (f:number)=>void, identity?: boolean}} opts
 *   identity: run the STFT round trip with no masks (for tests).
 * @returns {{samples: Float32Array, centreSkipped: boolean}} mono output
 */
export function separate({ left, right = null, sampleRate }, opts = {}) {
  const { drums = false, vocals = false, identity = false } = opts;
  const onProgress = opts.onProgress ?? (() => {});
  const len = left.length;
  const stereo = !!right && right !== left;
  const doVocals = vocals && stereo && hasSide(left, right);
  const centreSkipped = vocals && !doVocals;
  const R = stereo ? right : left;

  const out = new Float32Array(len);
  if (!drums && !doVocals && !identity) {
    for (let i = 0; i < len; i++) out[i] = (left[i] + R[i]) / 2;
    return { samples: out, centreSkipped };
  }

  // sqrt-Hann analysis and synthesis: their product is Hann, which sums
  // to 2 at 75% overlap.
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const gain = 1 / 2;

  const fft = new FFT(N);
  const lre = new Float64Array(N), lim = new Float64Array(N);
  const rre = new Float64Array(N), rim = new Float64Array(N);
  const centreBin = Math.ceil((CENTRE_MIN_HZ * N) / sampleRate);

  // Ring of recent frames: complex mix spectrum and its magnitude. One
  // spare slot so the frame leaving the time window is still readable.
  const slots = drums ? T_MED + 1 : 1;
  const ringRe = Array.from({ length: slots }, () => new Float32Array(BINS));
  const ringIm = Array.from({ length: slots }, () => new Float32Array(BINS));
  const ringMag = Array.from({ length: slots }, () => new Float32Array(BINS));

  // Sliding sorted windows for the medians: per bin over time, and over
  // frequency within the current frame.
  const tSorted = drums ? new Float32Array(BINS * T_MED) : null;
  let tCount = 0, tAdded = -1, tLowest = 0;
  const fSorted = new Float32Array(2 * F_HALF + 1);

  // Frame f covers samples [start, start + N), start = f * HOP - (N - HOP),
  // so every sample sits under exactly four frames.
  const frameStart = (f) => f * HOP - (N - HOP);
  const frames = Math.ceil((len + N - HOP) / HOP);
  const delay = drums ? LAG : 0;

  for (let f = 0; f < frames + delay; f++) {
    if (f < frames) {
      const start = frameStart(f);
      const slot = f % slots;
      for (let i = 0; i < N; i++) {
        const idx = start + i;
        const inside = idx >= 0 && idx < len;
        if (doVocals) {
          lre[i] = inside ? left[idx] * win[i] : 0;
          rre[i] = inside ? R[idx] * win[i] : 0;
        } else {
          lre[i] = inside ? ((left[idx] + R[idx]) / 2) * win[i] : 0; // mono mix
        }
        lim[i] = 0;
        rim[i] = 0;
      }
      fft.transform(lre, lim);
      if (doVocals) fft.transform(rre, rim);
      const mre = ringRe[slot], mim = ringIm[slot], mag = ringMag[slot];
      for (let k = 0; k < BINS; k++) {
        let re, im;
        if (doVocals) {
          re = (lre[k] + rre[k]) / 2;
          im = (lim[k] + rim[k]) / 2;
          if (k >= centreBin) {
            const pl = lre[k] * lre[k] + lim[k] * lim[k];
            const pr = rre[k] * rre[k] + rim[k] * rim[k];
            const psi = (2 * (lre[k] * rre[k] + lim[k] * rim[k])) / (pl + pr + 1e-20);
            const m = 1 - smoothstep(0.8, 0.98, psi);
            re *= m;
            im *= m;
          }
        } else {
          re = lre[k];
          im = lim[k];
        }
        mre[k] = re;
        mim[k] = im;
        mag[k] = Math.sqrt(re * re + im * im);
      }
    }

    const t = f - delay;
    if (t < 0) continue;
    const slot = t % slots;
    const mre = ringRe[slot], mim = ringIm[slot], mag = ringMag[slot];

    let fCount = 0;
    if (drums) {
      // Slide the time window to frames t-LAG..t+LAG (remove before add).
      for (; tLowest < t - LAG; tLowest++, tCount--) {
        const m = ringMag[tLowest % slots];
        for (let k = 0; k < BINS; k++) sortedRemove(tSorted, k * T_MED, tCount, m[k]);
      }
      for (; tAdded < Math.min(frames - 1, t + LAG); tCount++) {
        const m = ringMag[++tAdded % slots];
        for (let k = 0; k < BINS; k++) sortedInsert(tSorted, k * T_MED, tCount, m[k]);
      }
      for (let k = 0; k <= F_HALF; k++) sortedInsert(fSorted, 0, fCount++, mag[k]);
    }

    // Build the (masked) half spectrum in lre/lim, then mirror it.
    for (let k = 0; k < BINS; k++) {
      let mask = 1;
      if (drums) {
        const h = tSorted[k * T_MED + (tCount >> 1)];
        const p = fSorted[fCount >> 1];
        mask = (h * h) / (h * h + p * p + 1e-20);
        if (k - F_HALF >= 0) sortedRemove(fSorted, 0, fCount--, mag[k - F_HALF]);
        if (k + 1 + F_HALF < BINS) sortedInsert(fSorted, 0, fCount++, mag[k + 1 + F_HALF]);
      }
      lre[k] = mre[k] * mask;
      lim[k] = -mim[k] * mask; // conjugate, for the inverse-via-forward trick
    }
    for (let k = BINS; k < N; k++) {
      lre[k] = lre[N - k];
      lim[k] = -lim[N - k];
    }
    fft.transform(lre, lim);
    const start = frameStart(t);
    for (let i = 0; i < N; i++) {
      const idx = start + i;
      if (idx >= 0 && idx < len) out[idx] += (lre[i] / N) * win[i] * gain;
    }
    if ((t & 255) === 0) onProgress(t / frames);
  }
  onProgress(1);
  return { samples: out, centreSkipped };
}

function smoothstep(a, b, x) {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return u * u * (3 - 2 * u);
}

function hasSide(left, right) {
  let side = 0, mid = 0;
  for (let i = 0; i < left.length; i += 4) {
    const s = left[i] - right[i];
    const m = left[i] + right[i];
    side += s * s;
    mid += m * m;
  }
  return side > mid * MONO_SIDE_RATIO;
}

// Sorted run a[off .. off+n): insert v, or remove one copy of v.
function sortedInsert(a, off, n, v) {
  let j = off + n - 1;
  while (j >= off && a[j] > v) { a[j + 1] = a[j]; j--; }
  a[j + 1] = v;
}

function sortedRemove(a, off, n, v) {
  const end = off + n - 1;
  let j = off;
  while (j < end && a[j] !== v) j++;
  for (; j < end; j++) a[j] = a[j + 1];
}
