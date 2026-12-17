// Which of a frame's detected notes to show, given the note range (band)
// and the linear-to-curved slider. Pure, so it runs under Node for tests.

import { MIDI_MIN, MIDI_MAX } from './notes.js';

// A note is shown when (its strength / the loudest in band) ** gamma
// reaches this, i.e. >= 10% at gamma 1, ~32% at 2, ~63% at 5. Notes must
// also reach this share of the frame's loudest note overall, so a band
// with only leftover overtones in it doesn't blow them up to 100%.
export const CUTOFF = 0.1;

// shift (-1..1) is the Level slider: up lists quieter notes (and brightens
// the roll), down lists fewer. Each step of 1 moves the cutoff 10x.
export const DEFAULT_DISPLAY = { lo: MIDI_MIN, hi: MIDI_MAX, gamma: 1.5, shift: 0 };

export function cutoffFor(shift = 0) {
  return Math.min(1, CUTOFF * 10 ** -shift);
}

/**
 * mask (optional, from marks.js rasterize): per frame and note, -1 drops
 * the note, +1 marks it important: listed (inside the Range) whatever
 * Curve and Level say.
 * @returns {{n:number, midi:number, strength:number, rel:number, important:boolean}[]} loudest first
 */
export function pickNotes(result, frame, { lo, hi, gamma, shift = 0 } = DEFAULT_DISPLAY, mask = null) {
  const cutoff = cutoffFor(shift);
  const K = result.topK;
  const N = result.noteCount;
  const markOf = (n) => (mask ? mask[frame * N + n] : 0);
  let overall = 0;
  for (let k = 0; k < K; k++) {
    const n = result.top[frame * K + k];
    if (n >= 0 && markOf(n) >= 0) overall = Math.max(overall, result.topStrength[frame * K + k]);
  }
  const picks = [];
  let loudest = 0;
  for (let k = 0; k < K; k++) {
    const n = result.top[frame * K + k];
    if (n < 0) continue;
    const mark = markOf(n);
    if (mark < 0) continue;
    const midi = result.midiMin + n;
    const important = mark > 0;
    if (midi < lo || midi > hi) continue;
    const strength = result.topStrength[frame * K + k];
    if (strength <= 0) continue;
    if (!important && strength < overall * CUTOFF) continue;
    picks.push({ n, midi, strength, rel: 0, important });
    if (strength > loudest) loudest = strength;
  }
  const shown = [];
  for (const p of picks) {
    p.rel = p.strength / loudest;
    if (p.important || p.rel ** gamma >= cutoff - 1e-9) shown.push(p);
  }
  return shown.sort((a, b) => b.strength - a.strength);
}
