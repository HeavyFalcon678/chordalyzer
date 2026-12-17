import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chordEvidence, chordsAt, decodeChords } from '../js/chords.js';
import { analyze } from '../js/analysis.js';
import { MIDI_MIN, NOTE_COUNT } from '../js/notes.js';
import { SUITE } from './fixtures/songs.mjs';
import { scoreChords } from '../scripts/eval-chords.mjs';

const K = 8;

// A hand-built analysis result: frames[f] = [[midi, strength], ...].
function fake(frames) {
  const F = frames.length;
  const top = new Int8Array(F * K).fill(-1);
  const topStrength = new Float32Array(F * K);
  frames.forEach((notes, f) => notes.forEach(([midi, s], k) => {
    top[f * K + k] = midi - MIDI_MIN;
    topStrength[f * K + k] = s;
  }));
  return { frameCount: F, noteCount: NOTE_COUNT, midiMin: MIDI_MIN, topK: K, frameDuration: 1024 / 22050, top, topStrength };
}

const hold = (notes, frames = 20) => Array.from({ length: frames }, () => notes);
const at = (frames, band = {}) => {
  const r = fake(frames);
  return chordsAt(chordEvidence(r, band), r, Math.floor(frames.length / 2), 0.5);
};
const list = (cs) => cs.map((c) => `${c.name} ${Math.round(c.prob * 100)}%`).join(', ');

test('C3 E3 G3 is C, clearly ahead of the rest', () => {
  const cs = at(hold([[48, 1], [52, 1], [55, 1]]));
  assert.equal(cs[0].name, 'C', list(cs));
  assert.ok(cs[0].prob >= 0.5 && cs[0].prob >= 2 * (cs[1]?.prob ?? 0), list(cs));
});

test('A2 C3 E3 is Am', () => {
  assert.equal(at(hold([[45, 1], [48, 1], [52, 1]]))[0].name, 'Am');
});

test('E2 B2 alone is E5', () => {
  assert.equal(at(hold([[40, 1], [47, 1]]))[0].name, 'E5');
});

test('E in the bass under C E G is C/E', () => {
  assert.equal(at(hold([[40, 1], [48, 1], [52, 1], [55, 1]]))[0].name, 'C/E');
});

test('a plain triad with doubled notes is not called add9, maj7 or 6', () => {
  const cs = at(hold([[43, 1], [47, 0.8], [50, 0.9], [55, 0.7], [59, 0.6], [67, 0.4]]));
  assert.equal(cs[0].name, 'G', list(cs));
});

test('a real 7th makes it G7', () => {
  assert.equal(at(hold([[43, 1], [47, 0.8], [50, 0.9], [55, 0.7], [59, 0.6], [65, 0.7]]))[0].name, 'G7');
});

test('silence has no chord, and the range band limits the notes used', () => {
  assert.deepEqual(at(hold([])), []);
  assert.equal(at(hold([[40, 1], [48, 1], [52, 1], [55, 1]]), { lo: 45 })[0].name, 'C');
});

test('the chord listed first can be forced to match the strip', () => {
  const r = fake(hold([[48, 1], [52, 1], [55, 1]]));
  const cs = chordsAt(chordEvidence(r), r, 10, 0.5, 5, 'Am');
  assert.equal(cs[0].name, 'Am');
});

test('the strip holds one chord through a held chord (no flicker)', () => {
  const frames = [...hold([[48, 1], [52, 1], [55, 1]], 40), ...hold([[43, 1], [47, 1], [50, 1]], 40)];
  // Knock out notes here and there, like a real decaying strum.
  frames.forEach((notes, f) => { if (f % 7 === 3) frames[f] = notes.slice(1); });
  const r = fake(frames);
  const { runs } = decodeChords(chordEvidence(r), r, 0.5);
  assert.deepEqual(runs.map((x) => x.name), ['C', 'G']);
});

// Strummed, decaying, slightly inharmonic guitar songs (tests/fixtures/songs.mjs).
const cases = [
  ['I-V-vi-IV in C', 0.95, true],
  ['I-V-vi-IV in G', 0.95, true],
  ['minor/major mix', 0.95, true],    // includes G7 and A major vs Am
  // C/E and G7 are found; the C -> Cmaj7 colour change is merged into C, the
  // price of the switch cost that keeps real recordings from flickering.
  ['inversion and 7ths', 0.85, false],
  ['quick changes', 0.95, true],      // a chord a second
  ['with drums', 0.95, true],
  ['+30 cents tuning', 0.95, true],
  ['with melody', 0.95, true],        // random scale notes over the chords
];
for (const [name, min, exactRuns] of cases) {
  test(`song: ${name}`, () => {
    const { samples, rate, labels } = SUITE[name]();
    const r = analyze(samples, rate, { a4: 'auto' });
    const s = scoreChords(r, labels);
    const info = `exact ${s.exact.toFixed(2)}, runs ${s.runs}/${s.labels}, ${s.confusions.join(', ')}`;
    assert.ok(s.exact >= min, info);
    if (exactRuns) assert.equal(s.runs, s.labels, info);
  });
}

// With a snap grid, chords only change on grid frames.
test('snapped strip changes only on the beat grid', async () => {
  const { gridFrames } = await import('../js/beats.js');
  const { barPhase } = await import('../js/chords.js');
  const { samples, rate } = SUITE['I-V-vi-IV in C']();
  const r = analyze(samples, rate, { a4: 'auto' });
  const ev = chordEvidence(r);
  assert.ok(r.beats.length > 8, 'beats found');
  for (const division of [0.5, 1, 'bar']) {
    const grid = gridFrames(r.beats, division, r.frameDuration, r.frameCount, barPhase(ev, r, r.beats));
    const { runs } = decodeChords(ev, r, 0.5, grid);
    for (const run of runs.slice(1)) assert.equal(grid[run.start], 1, `division ${division}: change at frame ${run.start} is off the grid`);
    assert.deepEqual(runs.map((x) => x.name), ['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F'], `division ${division}`);
  }
});

// --- Curve / Level, hand marks, selections ---------------------------------

import { applyMarks, boxAt, rasterize } from '../js/marks.js';
import { chordsInRange } from '../js/chords.js';

const markAll = (r, midi, kind) =>
  rasterize(applyMarks([], r, [boxAt(r, 0, midi - MIDI_MIN)], kind), r);

test('an excluded note no longer counts: C E G B with B excluded is C', () => {
  const r = fake(hold([[48, 1], [52, 1], [55, 1], [59, 0.9]]));
  const mid = 10;
  assert.equal(chordsAt(chordEvidence(r), r, mid, 0.5)[0].name, 'Cmaj7');
  const ev = chordEvidence(r, {}, markAll(r, 59, 'exclude'));
  assert.equal(chordsAt(ev, r, mid, 0.5)[0].name, 'C');
});

test('an important quiet note counts: G B D with a faint F marked important is G7', () => {
  const r = fake(hold([[43, 1], [47, 1], [50, 1], [53, 0.05]]));
  assert.equal(chordsAt(chordEvidence(r), r, 10, 0.5)[0].name, 'G');
  const ev = chordEvidence(r, {}, markAll(r, 53, 'important'));
  assert.equal(chordsAt(ev, r, 10, 0.5)[0].name, 'G7');
});

test('Curve and Level change the notes the chord uses', () => {
  // A quieter F (half the loudest): listed at Curve 1, dropped at Curve 4.
  const r = fake(hold([[43, 1], [47, 1], [50, 1], [53, 0.5]]));
  const name = (display) => chordsAt(chordEvidence(r, display), r, 10, 0.5)[0].name;
  assert.equal(name({ gamma: 1, shift: 0 }), 'G7');
  assert.equal(name({ gamma: 4, shift: 0 }), 'G');
  assert.equal(name({ gamma: 4, shift: 1 }), 'G7', 'Level up lists it again');
});

test('a selection gets the chord of exactly that span', () => {
  const r = fake([...hold([[48, 1], [52, 1], [55, 1]], 30), ...hold([[45, 1], [48, 1], [52, 1]], 30)]);
  const ev = chordEvidence(r);
  assert.equal(chordsInRange(ev, r, 0, 29)[0].name, 'C');
  assert.equal(chordsInRange(ev, r, 35, 59)[0].name, 'Am');
  assert.equal(chordsInRange(ev, r, 59, 35)[0].name, 'Am', 'either drag direction');
});
