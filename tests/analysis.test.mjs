import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../js/analysis.js';
import { MIDI_MIN, midiToFreq, midiToName } from '../js/notes.js';
import { pickNotes, DEFAULT_DISPLAY } from '../js/display.js';

const RATE = 44100;

// Sum of notes, each with harmonics decaying as 1/h (rough plucked-string spectrum).
function synth(midis, { seconds = 2, harmonics = 6 } = {}) {
  const out = new Float32Array(RATE * seconds);
  for (const midi of midis) {
    const f0 = midiToFreq(midi);
    for (let h = 1; h <= harmonics; h++) {
      const amp = 0.2 / h;
      const w = (2 * Math.PI * f0 * h) / RATE;
      for (let i = 0; i < out.length; i++) out[i] += amp * Math.sin(w * i);
    }
  }
  return out;
}

// Notes shown (default display settings) in the middle frame, away from edge effects.
function detected(result) {
  const f = Math.floor(result.frameCount / 2);
  return pickNotes(result, f, DEFAULT_DISPLAY).map((p) => p.midi);
}

const names = (ms) => ms.map(midiToName).join(' ');

test('pure sine A2 is detected as A2', () => {
  const r = analyze(synth([45], { harmonics: 1 }), RATE);
  const notes = detected(r);
  assert.equal(notes[0], 45, names(notes));
});

test('low E with harmonics is E2, without octave/fifth ghosts', () => {
  const r = analyze(synth([40]), RATE);
  const notes = detected(r);
  assert.equal(notes[0], 40, names(notes));
  for (const ghost of [52, 59, 64]) assert.ok(!notes.includes(ghost), `ghost in ${names(notes)}`);
});

test('E major triad (E3 G#3 B3) finds all three notes', () => {
  const r = analyze(synth([52, 56, 59]), RATE);
  const notes = detected(r);
  for (const m of [52, 56, 59]) assert.ok(notes.includes(m), `missing ${midiToName(m)} in ${names(notes)}`);
});

test('adjacent semitones at the bottom (E2 + F2) are separated', () => {
  const r = analyze(synth([40, 41]), RATE);
  const notes = detected(r);
  assert.ok(notes.includes(40) && notes.includes(41), names(notes));
});

test('silence produces no notes and frame timing is consistent', () => {
  const r = analyze(new Float32Array(RATE), RATE);
  assert.deepEqual(detected(r), []);
  assert.ok(Math.abs(r.frameCount * r.frameDuration - 1) < 0.1);
});

// Alternating A3 / C4 every 120 ms, like a fast picked passage.
function fastPassage(seconds = 2, noteMs = 120) {
  const out = new Float32Array(RATE * seconds);
  const len = Math.round((RATE * noteMs) / 1000);
  for (let i = 0; i < out.length; i++) {
    const idx = Math.floor(i / len);
    const f0 = midiToFreq(idx % 2 ? 60 : 57);
    const env = Math.exp(-(i % len) / (RATE * 0.08));
    for (let h = 1; h <= 4; h++) out[i] += (0.2 / h) * env * Math.sin((2 * Math.PI * f0 * h * i) / RATE);
  }
  return { out, len };
}

test('"fast" detail resolves 120 ms alternating notes', () => {
  const { out, len } = fastPassage();
  const r = analyze(out, RATE, { detail: 'fast' });
  let correct = 0, total = 0;
  for (let note = 2; note < 14; note++) {
    const centre = (note * len + len * 0.35) / RATE; // early in the note, where it's loudest
    const f = Math.round(centre / r.frameDuration);
    total++;
    if (r.top[f * r.topK] === (note % 2 ? 60 : 57) - MIDI_MIN) correct++;
  }
  assert.ok(correct / total >= 0.8, `${correct}/${total} notes correct`);
});
