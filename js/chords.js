// Chord recognition from the detected notes. Pure, so it runs under Node.
//
// 1. Evidence: per frame, a treble chroma (every detected note, loudness
//    compressed so a loud melody note can't drown the chord) and a bass
//    chroma (the lowest detected note). Running totals make any window's
//    sum one subtraction.
// 2. Scoring: correlation of the window's chroma with each chord's
//    template (notes outside the chord count against it), plus a bass
//    term, minus a small penalty for more complex chords.
// 3. Decoding: Viterbi over the whole song with a cost for changing
//    chord, so the strip doesn't flicker.
// Likelihoods shown to the user are a softmax over the scores.

import { NOTE_NAMES } from './notes.js';
import { pickNotes } from './display.js';

// weights: chord tones; extensions slightly lighter. penalty: prior
// against complexity, in score units.
export const QUALITIES = [
  { suffix: '', tones: { 0: 1, 4: 1, 7: 1 }, penalty: 0 },
  { suffix: 'm', tones: { 0: 1, 3: 1, 7: 1 }, penalty: 0 },
  { suffix: '5', tones: { 0: 1, 7: 1 }, penalty: 0.22 },
  { suffix: '7', tones: { 0: 1, 4: 1, 7: 1, 10: 0.8 }, penalty: 0.05 },
  { suffix: 'm7', tones: { 0: 1, 3: 1, 7: 1, 10: 0.8 }, penalty: 0.05 },
  { suffix: 'maj7', tones: { 0: 1, 4: 1, 7: 1, 11: 0.8 }, penalty: 0.12 },
  { suffix: 'sus2', tones: { 0: 1, 2: 1, 7: 1 }, penalty: 0.16 },
  { suffix: 'sus4', tones: { 0: 1, 5: 1, 7: 1 }, penalty: 0.16 },
  { suffix: 'dim', tones: { 0: 1, 3: 1, 6: 1 }, penalty: 0.1 },
  { suffix: 'add9', tones: { 0: 1, 2: 0.8, 4: 1, 7: 1 }, penalty: 0.12 },
  { suffix: '6', tones: { 0: 1, 4: 1, 7: 1, 9: 0.8 }, penalty: 0.12 },
  { suffix: 'm6', tones: { 0: 1, 3: 1, 7: 1, 9: 0.8 }, penalty: 0.12 },
  { suffix: 'aug', tones: { 0: 1, 4: 1, 8: 1 }, penalty: 0.15 },
];

// Tunables (exported so the eval script can search them).
export const PARAMS = {
  IMPORTANT_GAIN: 3,  // weight of a note marked important, against an ordinary one
  GHOST_MAX_MIDI: 60,  // below this (C4), a pick beside a louder pick (a semitone away) is leakage: dropped
  GHOST_RATIO: 1,  // ...if the neighbour is at least this many times louder
  BASS_MAX_MIDI: 55,  // G3: the lowest note up to here is the bass
  BASS_SHARE: 0.2,  // ...if it's at least this share of the loudest low note
  BASS_ROOT: 0.35,  // score added per unit of bass share on the root
  BASS_TONE: 0.15,  // ...on another chord tone
  BASS_OTHER: -0.2,  // ...on a note outside the chord
  SUS_THIRD: 0.3,  // sus score lost when a third sounds as loud as the root and fifth
  NC_SCORE: 0.15,  // "no chord" score (silence, noise, unclear)
  QUIET: 0.08,  // windows quieter than this share of the song's typical level are "no chord"
  TEMP: 0.1,  // softmax temperature, in score units
  SWITCH: 48,  // log-likelihood cost of changing chord
  SLASH_SHARE: 0.7,  // the bass note must be this share of the window's bass to name a slash chord
};
const REF_FRAME = 1024 / 22050; // emission weight is per this much time

// Every chord: root x quality, with its zero-mean template.
const CHORDS = [];
for (let root = 0; root < 12; root++) {
  for (const q of QUALITIES) {
    const w = new Float64Array(12);
    for (const [i, v] of Object.entries(q.tones)) w[(root + Number(i)) % 12] = v;
    const mean = w.reduce((a, b) => a + b, 0) / 12;
    let norm = 0;
    for (let k = 0; k < 12; k++) { w[k] -= mean; norm += w[k] * w[k]; }
    const tones = new Set(Object.keys(q.tones).map((i) => (root + Number(i)) % 12));
    CHORDS.push({ root, q, w, norm: Math.sqrt(norm), tones, sus: q.suffix.startsWith('sus') });
  }
}
const NC = CHORDS.length; // state index of "no chord"

/**
 * Running totals of treble and bass chroma per frame, from the notes the
 * readout lists: the display's Range, Curve and Level (gamma 1 and shift 0
 * when not given) and the hand marks in `mask` (marks.js rasterize):
 * excluded notes are left out, important ones always count, IMPORTANT_GAIN
 * times as much.
 */
export function chordEvidence(result, display = {}, mask = null) {
  const { frameCount: F, topK: K, top, topStrength } = result;
  const shown = { lo: -Infinity, hi: Infinity, gamma: 1, shift: 0, ...display };
  const treble = new Float64Array((F + 1) * 12);
  const bass = new Float64Array((F + 1) * 12);
  const energy = new Float64Array(F);
  for (let f = 0; f < F; f++) {
    const o = f * 12;
    for (let k = 0; k < 12; k++) { treble[o + 12 + k] = treble[o + k]; bass[o + 12 + k] = bass[o + k]; }
    const picks = pickNotes(result, f, shown, mask);
    let loudestLow = 0, loudest = 0;
    for (const p of picks) {
      if (!p.important) loudest = Math.max(loudest, p.strength);
      if (p.midi <= PARAMS.BASS_MAX_MIDI) loudestLow = Math.max(loudestLow, p.strength);
    }
    let low = -1, lowS = 0;
    for (const { n, midi, strength: s, important } of picks) {
      if (!important && midi < PARAMS.GHOST_MAX_MIDI && louderNeighbour(top, topStrength, f, K, n, s * PARAMS.GHOST_RATIO)) continue;
      // An important note counts at least as much as the loudest ordinary one.
      const w = important ? Math.max(Math.sqrt(s) * PARAMS.IMPORTANT_GAIN, Math.sqrt(loudest)) : Math.sqrt(s);
      treble[o + 12 + (midi % 12)] += w;
      energy[f] += w;
      if (midi <= PARAMS.BASS_MAX_MIDI && (important || s >= loudestLow * PARAMS.BASS_SHARE) && (low < 0 || midi < low)) { low = midi; lowS = w; }
    }
    if (low >= 0) bass[o + 12 + (low % 12)] += lowS;
  }
  // The song's typical level, for telling quiet passages from chords.
  const loud = Array.from(energy).filter((e) => e > 0).sort((a, b) => a - b);
  const typical = loud.length ? loud[Math.floor(loud.length * 0.5)] : 0;
  return { treble, bass, typical, frameCount: F };
}

// Is a note a semitone from n picked in frame f with strength >= min?
function louderNeighbour(top, strength, f, K, n, min) {
  for (let k = 0; k < K; k++) {
    const m = top[f * K + k];
    if (m >= 0 && Math.abs(m - n) === 1 && strength[f * K + k] >= min) return true;
  }
  return false;
}

function windowOf(ev, frame, half, t, b) {
  const a = Math.max(0, frame - half);
  const z = Math.min(ev.frameCount, frame + half + 1);
  for (let k = 0; k < 12; k++) {
    t[k] = ev.treble[z * 12 + k] - ev.treble[a * 12 + k];
    b[k] = ev.bass[z * 12 + k] - ev.bass[a * 12 + k];
  }
  return z - a;
}

// Score every chord (and "no chord") for one window into scores[0..NC].
function scoreWindow(t, b, frames, ev, scores) {
  const { typical } = ev;
  let sum = 0;
  for (let k = 0; k < 12; k++) sum += t[k];
  const mean = sum / 12;
  let norm = 0;
  for (let k = 0; k < 12; k++) norm += (t[k] - mean) ** 2;
  norm = Math.sqrt(norm);
  let bsum = 0;
  for (let k = 0; k < 12; k++) bsum += b[k];
  const quiet = sum / frames < typical * PARAMS.QUIET || norm < 1e-9;
  for (let c = 0; c < NC; c++) {
    const ch = CHORDS[c];
    let dot = 0;
    for (let k = 0; k < 12; k++) dot += (t[k] - mean) * ch.w[k];
    let s = quiet ? -1 : dot / (norm * ch.norm);
    // A sus chord has no third: when one is clearly sounding, it's a plain chord.
    if (ch.sus && !quiet) {
      const third = Math.max(t[(ch.root + 3) % 12], t[(ch.root + 4) % 12]);
      const frame = (t[ch.root] + t[(ch.root + 7) % 12]) / 2;
      if (frame > 0) s -= PARAMS.SUS_THIRD * Math.min(1, third / frame);
    }
    if (bsum > 0) {
      for (let k = 0; k < 12; k++) {
        if (!b[k]) continue;
        const share = b[k] / bsum;
        s += share * (k === ch.root ? PARAMS.BASS_ROOT : ch.tones.has(k) ? PARAMS.BASS_TONE : PARAMS.BASS_OTHER);
      }
    }
    scores[c] = s - ch.q.penalty;
  }
  scores[NC] = PARAMS.NC_SCORE;
  return scores;
}

// Slash name when the bass is a chord tone other than the root.
function chordName(c, b) {
  const { root, q, tones } = CHORDS[c];
  const name = NOTE_NAMES[root] + q.suffix;
  let best = -1, bsum = 0;
  for (let k = 0; k < 12; k++) { bsum += b[k]; if (best < 0 || b[k] > b[best]) best = k; }
  if (bsum <= 0 || best === root || b[best] < bsum * PARAMS.SLASH_SHARE || !tones.has(best)) return name;
  return `${name}/${NOTE_NAMES[best]}`;
}

const halfFrames = (result, windowSec) => Math.max(0, Math.round(windowSec / 2 / result.frameDuration));

/**
 * Most likely chord sequence over the whole song.
 * @returns {{runs: {start:number, end:number, name:string}[], state: Int16Array}}
 *   runs: frames start..end (inclusive) with a chord; state: chord index per frame (-1 = none)
 */
export function decodeChords(ev, result, windowSec = 1, grid = null) {
  const F = result.frameCount;
  const S = NC + 1;
  const half = halfFrames(result, windowSec);
  const gain = result.frameDuration / REF_FRAME / PARAMS.TEMP;
  const t = new Float64Array(12), b = new Float64Array(12), scores = new Float64Array(S);
  let prev = new Float64Array(S), cur = new Float64Array(S);
  const back = new Int16Array(F * S);
  for (let f = 0; f < F; f++) {
    const frames = windowOf(ev, f, half, t, b);
    scoreWindow(t, b, frames, ev, scores);
    let bestPrev = 0;
    for (let s = 1; s < S; s++) if (prev[s] > prev[bestPrev]) bestPrev = s;
    for (let s = 0; s < S; s++) {
      const stay = prev[s];
      // Off the snap grid, only staying is allowed.
      const move = grid && !grid[f] ? -Infinity : prev[bestPrev] - (f ? PARAMS.SWITCH : 0);
      const from = stay >= move ? s : bestPrev;
      back[f * S + s] = from;
      cur[s] = Math.max(stay, move) + scores[s] * gain;
    }
    [prev, cur] = [cur, prev];
  }
  const state = new Int16Array(F);
  let s = 0;
  for (let k = 1; k < S; k++) if (prev[k] > prev[s]) s = k;
  for (let f = F - 1; f >= 0; f--) {
    state[f] = s === NC ? -1 : s;
    s = back[f * S + s];
  }

  // Merge into runs. Within a chord, the bass can still move (C then C/E),
  // so name each frame by its window's bass and split where that name
  // holds for at least MIN_BASS_SEC; shorter bass moves are absorbed.
  const minBass = Math.max(1, Math.round(TIMING.MIN_BASS_SEC / result.frameDuration));
  const runs = [];
  for (let f = 0; f < F;) {
    let e = f;
    while (e + 1 < F && state[e + 1] === state[f]) e++;
    if (state[f] >= 0) {
      const segs = [];
      for (let g = f; g <= e; g++) {
        const last = segs[segs.length - 1];
        // The bass name, too, only changes on the grid.
        if (last && grid && !grid[g]) { last.end = g; continue; }
        windowOf(ev, g, half, t, b);
        const name = chordName(state[f], b);
        if (last && last.name === name) last.end = g;
        else segs.push({ start: g, end: g, name });
      }
      const kept = [];
      for (const s of segs) {
        const prev = kept[kept.length - 1];
        if (s.end - s.start + 1 >= minBass || !prev) kept.push({ ...s });
        else prev.end = s.end;
      }
      // A short first segment was kept only because it was first: fold it forward.
      if (kept.length > 1 && kept[0].end - kept[0].start + 1 < minBass) {
        kept[1].start = kept[0].start;
        kept.shift();
      }
      for (let i = 0; i < kept.length; i++) {
        const prev = runs[runs.length - 1];
        if (i > 0 && prev.name === kept[i].name) prev.end = kept[i].end;
        else runs.push(kept[i]);
      }
    }
    f = e + 1;
  }
  // Blends at a change last about half a window; on a grid a change is
  // already a whole cell, so only the floor applies.
  const minRun = grid ? TIMING.MIN_RUN_SEC : Math.max(TIMING.MIN_RUN_SEC, windowSec * 0.6);
  return { runs: absorbShort(runs, Math.ceil(minRun / result.frameDuration)), state };
}

export const TIMING = {
  MIN_BASS_SEC: 0.8, // a bass move must last this long to change the name (C -> C/E)
  MIN_RUN_SEC: 0.25, // shorter chords are the blend of a change: fold them into a neighbour
};

// Fold runs shorter than minFrames into the touching neighbour (the
// previous one if it touches, else the next), merging equal names.
function absorbShort(runs, minFrames) {
  const out = [];
  for (let i = 0; i < runs.length; i++) {
    const r = { ...runs[i] };
    const prev = out[out.length - 1];
    const next = runs[i + 1];
    if (r.end - r.start + 1 < minFrames) {
      if (prev && prev.end + 1 === r.start) { prev.end = r.end; continue; }
      if (next && r.end + 1 === next.start) { runs[i + 1] = { ...next, start: r.start }; continue; }
    }
    if (prev && prev.name === r.name && prev.end + 1 === r.start) prev.end = r.end;
    else out.push(r);
  }
  return out;
}

/**
 * Which beat (0-3) starts a bar, assuming 4/4: the phase where the
 * chroma changes most from the beat before to the beat after.
 */
export function barPhase(ev, result, beats) {
  if (!beats || beats.length < 8) return 0;
  const fd = result.frameDuration;
  const t1 = new Float64Array(12), b1 = new Float64Array(12), t2 = new Float64Array(12), b2 = new Float64Array(12);
  const sum = [0, 0, 0, 0];
  for (let i = 1; i + 1 < beats.length; i++) {
    // The beat before (previous beat to this one) and the beat after.
    const p = beats[i - 1] / fd, at = beats[i] / fd, n = beats[i + 1] / fd;
    const clamp = (x) => Math.min(ev.frameCount - 1, Math.max(0, Math.round(x)));
    windowOf(ev, clamp((p + at) / 2), Math.max(0, Math.floor((at - p) / 2)), t1, b1);
    windowOf(ev, clamp((at + n) / 2), Math.max(0, Math.floor((n - at) / 2)), t2, b2);
    let dot = 0, n1 = 0, n2 = 0;
    for (let k = 0; k < 12; k++) {
      const x = t1[k] + b1[k], y = t2[k] + b2[k];
      dot += x * y; n1 += x * x; n2 += y * y;
    }
    if (n1 > 0 && n2 > 0) sum[i % 4] += 1 - dot / Math.sqrt(n1 * n2);
  }
  let best = 0;
  for (let p = 1; p < 4; p++) if (sum[p] > sum[best]) best = p;
  return best;
}

/**
 * Likely chords for the window centred on `frame`, best first, as
 * likelihoods (softmax over every chord and "no chord", so they sum to
 * at most 1). `first`, if given, is listed first (the strip's chord).
 * @returns {{name:string, prob:number}[]}
 */
export function chordsAt(ev, result, frame, windowSec = 1, count = 5, first = null) {
  const t = new Float64Array(12), b = new Float64Array(12);
  const frames = windowOf(ev, frame, halfFrames(result, windowSec), t, b);
  return rankChords(t, b, frames, ev, count, first);
}

/**
 * Likely chords for exactly frames a..z (inclusive), e.g. a selection.
 * @returns {{name:string, prob:number}[]}
 */
export function chordsInRange(ev, result, a, z, count = 5) {
  const t = new Float64Array(12), b = new Float64Array(12);
  const lo = Math.max(0, Math.min(a, z)), hi = Math.min(ev.frameCount, Math.max(a, z) + 1);
  for (let k = 0; k < 12; k++) {
    t[k] = ev.treble[hi * 12 + k] - ev.treble[lo * 12 + k];
    b[k] = ev.bass[hi * 12 + k] - ev.bass[lo * 12 + k];
  }
  return rankChords(t, b, Math.max(1, hi - lo), ev, count, null);
}

function rankChords(t, b, frames, ev, count, first) {
  const scores = scoreWindow(t, b, frames, ev, new Float64Array(NC + 1));
  let max = -Infinity;
  for (const s of scores) max = Math.max(max, s);
  let z = 0;
  const p = new Float64Array(scores.length);
  for (let c = 0; c < scores.length; c++) z += p[c] = Math.exp((scores[c] - max) / PARAMS.TEMP);
  const list = [];
  for (let c = 0; c < NC; c++) list.push({ name: chordName(c, b), prob: p[c] / z });
  list.sort((x, y) => y.prob - x.prob);
  const shown = list.filter((x) => x.prob >= 0.01);
  if (first) {
    // The strip's chord leads even when this window alone rates it lower.
    const base = first.split('/')[0];
    const match = list.find((x) => x.name.split('/')[0] === base);
    const rest = shown.filter((x) => x.name.split('/')[0] !== base);
    return [{ name: first, prob: match?.prob ?? 0 }, ...rest].slice(0, count);
  }
  return shown.slice(0, count);
}
