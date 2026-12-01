import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../js/analysis.js';
import { midiToFreq, midiToName } from '../js/notes.js';
import { pickNotes, DEFAULT_DISPLAY } from '../js/display.js';

const RATE = 44100;

// notes: [[midi, gain], ...], each with 1/h harmonics.
function synth(notes, seconds = 2) {
  const out = new Float32Array(RATE * seconds);
  for (const [midi, gain] of notes) {
    const f0 = midiToFreq(midi);
    for (let h = 1; h <= 6; h++) {
      const w = (2 * Math.PI * f0 * h) / RATE;
      for (let i = 0; i < out.length; i++) out[i] += (gain * 0.2 / h) * Math.sin(w * i);
    }
  }
  return out;
}

const mid = (r) => Math.floor(r.frameCount / 2);
const show = (ps) => ps.map((p) => `${midiToName(p.midi)} ${Math.round(p.rel * 100)}%`).join(', ');

test('band isolates notes and the loudest in band is 100%', () => {
  const r = analyze(synth([[40, 1], [64, 1]]), RATE);
  const high = pickNotes(r, mid(r), { ...DEFAULT_DISPLAY, lo: 64, hi: 88 });
  assert.deepEqual(high.map((p) => p.midi), [64], show(high));
  assert.equal(high[0].rel, 1);
  const low = pickNotes(r, mid(r), { ...DEFAULT_DISPLAY, lo: 40, hi: 46 });
  assert.deepEqual(low.map((p) => p.midi), [40], show(low));
  assert.equal(low[0].rel, 1);
});

test('a quieter note is a share of the loudest, and the curve hides it', () => {
  const r = analyze(synth([[52, 1], [59, 0.35]]), RATE);
  const linear = pickNotes(r, mid(r), { ...DEFAULT_DISPLAY, gamma: 1 });
  const quiet = linear.find((p) => p.midi === 59);
  assert.equal(linear[0].midi, 52, show(linear));
  assert.ok(quiet && quiet.rel > 0.15 && quiet.rel < 0.6, show(linear));
  const curved = pickNotes(r, mid(r), { ...DEFAULT_DISPLAY, gamma: 5 });
  assert.deepEqual(curved.map((p) => p.midi), [52], show(curved));
});

test('a band with nothing in it shows nothing', () => {
  const r = analyze(synth([[45, 1]]), RATE);
  assert.deepEqual(pickNotes(r, mid(r), { ...DEFAULT_DISPLAY, lo: 70, hi: 88 }), []);
});

test('level shifts how many notes are listed', () => {
  const r = analyze(synth([[52, 1], [59, 0.35]]), RATE);
  const down = pickNotes(r, mid(r), { ...DEFAULT_DISPLAY, gamma: 1, shift: -1 });
  assert.deepEqual(down.map((p) => p.midi), [52], show(down));
  const up = pickNotes(r, mid(r), { ...DEFAULT_DISPLAY, gamma: 2, shift: 1 });
  assert.ok(up.some((p) => p.midi === 59), show(up));
});
