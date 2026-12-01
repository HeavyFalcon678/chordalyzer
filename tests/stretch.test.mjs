import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PhaseVocoder } from '../js/stretch.js';
import { analyze } from '../js/analysis.js';
import { MIDI_MIN } from '../js/notes.js';

const RATE = 44100;

function stretch(src, rate) {
  const pv = new PhaseVocoder(4096, 1024);
  const chunks = [];
  for (let pos = 0; pos < src.length; pos += pv.hop * rate) chunks.push(pv.synthesize(src, pos));
  const out = new Float32Array(chunks.length * pv.hop);
  chunks.forEach((c, i) => out.set(c, i * pv.hop));
  return out;
}

test('0.1x stretch is 10x longer, keeps pitch and level', () => {
  const src = new Float32Array(RATE);
  for (let i = 0; i < src.length; i++) src[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / RATE);
  const out = stretch(src, 0.1);
  assert.ok(Math.abs(out.length / src.length - 10) < 0.2, `ratio ${out.length / src.length}`);

  const mid = out.subarray(out.length * 0.3, out.length * 0.7);
  let peak = 0;
  for (const v of mid) peak = Math.max(peak, Math.abs(v));
  assert.ok(peak > 0.4 && peak < 0.6, `peak ${peak}`);

  const r = analyze(mid, RATE);
  const f = r.frameCount >> 1;
  assert.equal(r.top[f * r.topK] + MIDI_MIN, 69); // A4
});
