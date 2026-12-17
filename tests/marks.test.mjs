import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyMarks, boxAt, boxesIn, markAt, rasterize, EXCLUDE, IMPORTANT } from '../js/marks.js';
import { pickNotes, DEFAULT_DISPLAY } from '../js/display.js';
import { MIDI_MIN, NOTE_COUNT } from '../js/notes.js';

const K = 8;

// frames[f] = [[midi, strength], ...]
function fake(frames, frameDuration = 0.05) {
  const F = frames.length;
  const top = new Int8Array(F * K).fill(-1);
  const topStrength = new Float32Array(F * K);
  frames.forEach((notes, f) => notes.forEach(([midi, s], k) => {
    top[f * K + k] = midi - MIDI_MIN;
    topStrength[f * K + k] = s;
  }));
  return { frameCount: F, noteCount: NOTE_COUNT, midiMin: MIDI_MIN, topK: K, frameDuration, top, topStrength };
}

// C4 in frames 2-5 and 9-11, E4 in frames 0-11.
const C4 = 60, E4 = 64;
const frames = Array.from({ length: 12 }, (_, f) => [
  [E4, 1],
  ...((f >= 2 && f <= 5) || f >= 9 ? [[C4, 0.5]] : []),
]);
const r = fake(frames);
const n = (midi) => midi - MIDI_MIN;

test('a box is the run of frames a note is picked in', () => {
  assert.deepEqual(boxAt(r, 3, n(C4)), { n: n(C4), start: 2, end: 5 });
  assert.deepEqual(boxAt(r, 10, n(C4)), { n: n(C4), start: 9, end: 11 });
  assert.equal(boxAt(r, 7, n(C4)), null);
});

test('a rectangle finds every box it touches, once each', () => {
  const boxes = boxesIn(r, 4, 10, n(E4), n(C4));
  assert.deepEqual(boxes.map((b) => [b.n + MIDI_MIN, b.start, b.end]), [[C4, 2, 5], [C4, 9, 11], [E4, 0, 11]]);
});

test('marking, toggling and clearing', () => {
  const box = boxAt(r, 3, n(C4));
  let marks = applyMarks([], r, [box], 'exclude', { toggle: true });
  assert.equal(marks.length, 1);
  assert.equal(markAt(marks, r, 2, n(C4)), 'exclude');
  assert.equal(markAt(marks, r, 5, n(C4)), 'exclude');
  assert.equal(markAt(marks, r, 6, n(C4)), null);
  assert.equal(markAt(marks, r, 9, n(C4)), null, 'the other C4 box is untouched');
  // Important replaces exclude; toggling the same kind again clears it.
  marks = applyMarks(marks, r, [box], 'important', { toggle: true });
  assert.deepEqual(marks.map((m) => m.kind), ['important']);
  marks = applyMarks(marks, r, [box], 'important', { toggle: true });
  assert.deepEqual(marks, []);
  // null clears.
  marks = applyMarks(applyMarks([], r, [box], 'exclude'), r, [box], null);
  assert.deepEqual(marks, []);
});

test('the mask covers the box frames, also at another frame rate', () => {
  const marks = applyMarks([], r, [boxAt(r, 3, n(C4))], 'exclude');
  const mask = rasterize(marks, r);
  const row = (m, res) => Array.from({ length: res.frameCount }, (_, f) => m[f * NOTE_COUNT + n(C4)]);
  assert.deepEqual(row(mask, r), [0, 0, EXCLUDE, EXCLUDE, EXCLUDE, EXCLUDE, 0, 0, 0, 0, 0, 0]);
  // Twice the frame rate: the same 0.075-0.275 s.
  const r2 = fake(Array.from({ length: 24 }, () => []), 0.025);
  assert.deepEqual(row(rasterize(marks, r2), r2).map((v, f) => (v ? f : -1)).filter((f) => f >= 0), [3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(rasterize([], r), null);
});

test('excluded notes are not listed; important ones are, below the cutoffs', () => {
  const quiet = fake([[[E4, 1], [C4, 0.05]]]);
  assert.deepEqual(pickNotes(quiet, 0, DEFAULT_DISPLAY).map((p) => p.midi), [E4]);
  const imp = rasterize(applyMarks([], quiet, [boxAt(quiet, 0, n(C4))], 'important'), quiet);
  const listed = pickNotes(quiet, 0, DEFAULT_DISPLAY, imp);
  assert.deepEqual(listed.map((p) => [p.midi, p.important]), [[E4, false], [C4, true]]);
  const ex = rasterize(applyMarks([], quiet, [boxAt(quiet, 0, n(E4))], 'exclude'), quiet);
  const left = pickNotes(quiet, 0, DEFAULT_DISPLAY, ex);
  assert.deepEqual(left.map((p) => p.midi), [C4]);
  assert.equal(left[0].rel, 1, 'the loudest remaining note becomes 100%');
  assert.equal(IMPORTANT, 1);
});
