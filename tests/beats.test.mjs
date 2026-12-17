import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trackBeats, gridFrames } from '../js/beats.js';
import { song } from './fixtures/songs.mjs';

// Strummed songs with a strum on every beat.
for (const bpm of [90, 120, 140]) {
  test(`tempo and beats at ${bpm} BPM`, () => {
    const beat = 60 / bpm;
    const { samples, rate } = song(['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F'], { secPerChord: 4 * beat, strumEvery: beat, seed: bpm });
    const r = trackBeats(samples, rate);
    assert.ok(Math.abs(r.bpm / bpm - 1) < 0.02, `tempo ${r.bpm.toFixed(1)}, want ${bpm}`);
    // Every beat (away from the very ends) lands on a strum; strums start
    // with the lowest string 12 ms per string, so allow 60 ms.
    const inner = [...r.beats].filter((t) => t > 1 && t < samples.length / rate - 1);
    assert.ok(inner.length > 8, `only ${inner.length} beats`);
    for (const t of inner) {
      const off = Math.abs(t - Math.round(t / beat) * beat);
      assert.ok(off < 0.06, `beat at ${t.toFixed(3)} s is ${(off * 1000).toFixed(0)} ms off a strum`);
    }
  });
}

test('silence gives no crash and a tempo in range', () => {
  const r = trackBeats(new Float32Array(22050 * 3), 22050);
  assert.ok(r.bpm >= 40 && r.bpm <= 200);
});

test('grid spacing for each snap division', () => {
  const fd = 0.01; // 10 ms frames
  const beats = Float64Array.from({ length: 16 }, (_, i) => 1 + i * 0.5); // 120 BPM from 1 s
  const F = 1000;
  const marks = (g) => [...g].map((v, f) => (v ? f : -1)).filter((f) => f >= 100 && f <= 800);
  const spacing = (g) => { const m = marks(g); return m.slice(1).map((f, i) => f - m[i]); };
  assert.equal(gridFrames(beats, 'off', fd, F), null);
  for (const [div, step] of [[0.25, 12.5], [0.5, 25], [1, 50], [2, 100], ['bar', 200]]) {
    const g = gridFrames(beats, div, fd, F, 0);
    assert.equal(g[0], 1, 'frame 0 always allows a change');
    for (const s of spacing(g)) assert.ok(Math.abs(s - step) <= 1, `division ${div}: spacing ${s}, want ${step}`);
  }
  // Bar phase shifts which beats start a bar: phase 1 puts bars on beats 1, 5, 9...
  const g = gridFrames(beats, 'bar', fd, F, 1);
  assert.equal(g[150], 1); // beat 1 at 1.5 s
  assert.equal(g[100], 0); // beat 0 at 1.0 s is not a bar start
  // Beats are extended past the last tracked beat at the same period.
  assert.equal(gridFrames(beats, 1, fd, F)[900], 1);
});
