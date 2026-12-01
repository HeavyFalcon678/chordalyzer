import { test } from 'node:test';
import assert from 'node:assert/strict';
import { separate } from '../js/separate.js';
import { analyze } from '../js/analysis.js';
import { FFT } from '../js/fft.js';
import { midiToFreq, midiToName } from '../js/notes.js';

const RATE = 44100;
const SECONDS = 2;

function tone(midi, gain = 1, harmonics = 6) {
  const out = new Float32Array(RATE * SECONDS);
  const f0 = midiToFreq(midi);
  for (let h = 1; h <= harmonics; h++) {
    const w = (2 * Math.PI * f0 * h) / RATE;
    for (let i = 0; i < out.length; i++) out[i] += ((gain * 0.15) / h) * Math.sin(w * i);
  }
  return out;
}

// Short decaying noise bursts every 250 ms, like a hi-hat/snare pattern.
function clicks(gain = 0.5) {
  const out = new Float32Array(RATE * SECONDS);
  let seed = 1;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  for (let t = 0.1; t < SECONDS; t += 0.25) {
    const s = Math.round(t * RATE);
    for (let i = 0; i < RATE * 0.03; i++) out[s + i] += gain * rand() * Math.exp(-i / (RATE * 0.006));
  }
  return out;
}

const mix = (...xs) => {
  const out = new Float32Array(xs[0].length);
  for (const x of xs) for (let i = 0; i < out.length; i++) out[i] += x[i];
  return out;
};
const scale = (x, g) => x.map((v) => v * g);

// Energy between lo and hi Hz, summed over 4096-sample blocks (middle of the signal).
function bandEnergy(x, lo, hi) {
  const n = 4096;
  const fft = new FFT(n);
  const re = new Float64Array(n), im = new Float64Array(n);
  let e = 0;
  for (let s = n; s + n < x.length - n; s += n) {
    for (let i = 0; i < n; i++) { re[i] = x[s + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)); im[i] = 0; }
    fft.transform(re, im);
    for (let k = Math.floor((lo * n) / RATE); k <= Math.ceil((hi * n) / RATE); k++) e += re[k] * re[k] + im[k] * im[k];
  }
  return e;
}
const db = (a, b) => 10 * Math.log10(a / b);
const near = (midi) => [midiToFreq(midi) * 0.98, midiToFreq(midi) * 1.02];

function topNote(samples) {
  const r = analyze(samples, RATE);
  const f = Math.floor(r.frameCount / 2);
  return r.midiMin + r.top[f * r.topK];
}

test('STFT round trip with no masks reconstructs the input', () => {
  const x = mix(tone(57), clicks(0.2));
  const { samples } = separate({ left: x, right: x, sampleRate: RATE }, { identity: true });
  let err = 0, sig = 0;
  for (let i = 0; i < x.length; i++) { err += (samples[i] - x[i]) ** 2; sig += x[i] ** 2; }
  assert.ok(db(err, sig) < -60, `error ${db(err, sig).toFixed(1)} dB`);
});

test('drums: clicks drop, the sustained note stays', () => {
  const note = tone(57);
  const x = mix(note, clicks());
  const { samples } = separate({ left: x, right: x, sampleRate: RATE }, { drums: true });
  const hfDrop = db(bandEnergy(x, 5000, 15000), bandEnergy(samples, 5000, 15000));
  const noteChange = db(bandEnergy(samples, ...near(57)), bandEnergy(note, ...near(57)));
  assert.ok(hfDrop >= 10, `clicks only down ${hfDrop.toFixed(1)} dB`);
  assert.ok(Math.abs(noteChange) <= 2, `note changed ${noteChange.toFixed(1)} dB`);
  assert.equal(topNote(samples), 57, midiToName(topNote(samples)));
});

test('vocals: a centred voice drops, a panned guitar stays', () => {
  const voice = tone(72, 1.2, 4);   // C5, centred
  const guitar = tone(55);          // G3, panned left
  const left = mix(voice, scale(guitar, 0.9));
  const right = mix(voice, scale(guitar, 0.3));
  const { samples, centreSkipped } = separate({ left, right, sampleRate: RATE }, { vocals: true });
  assert.equal(centreSkipped, false);
  const monoIn = mix(scale(left, 0.5), scale(right, 0.5));
  const voiceDrop = db(bandEnergy(monoIn, ...near(72)), bandEnergy(samples, ...near(72)));
  const guitarChange = db(bandEnergy(samples, ...near(55)), bandEnergy(monoIn, ...near(55)));
  assert.ok(voiceDrop >= 12, `voice only down ${voiceDrop.toFixed(1)} dB`);
  assert.ok(guitarChange >= -6, `guitar down ${(-guitarChange).toFixed(1)} dB`);
  assert.equal(topNote(samples), 55, midiToName(topNote(samples)));
});

test('vocal removal is skipped (not silencing everything) on mono input', () => {
  const x = mix(tone(60), tone(64));
  const { samples, centreSkipped } = separate({ left: x, right: x.slice(), sampleRate: RATE }, { vocals: true });
  assert.equal(centreSkipped, true);
  let err = 0;
  for (let i = 0; i < x.length; i++) err = Math.max(err, Math.abs(samples[i] - x[i]));
  assert.ok(err < 1e-6, `max diff ${err}`);
});
