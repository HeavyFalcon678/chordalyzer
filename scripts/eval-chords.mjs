// Score note and chord detection.
//
//   node scripts/eval-chords.mjs                 synthetic suite (tests/fixtures/songs.mjs)
//   node scripts/eval-chords.mjs song.wav labels.txt [song2.wav labels2.txt ...]
//
// labels.txt: one "start end chord" per line, times in seconds (e.g. "0 2.1 C").
// A real song's label may list accepted alternatives, sheet chord first:
// "0 2.1 C|Csus2|Cmaj7". Lines starting with # are comments.
// Chord accuracy is over frames away from label boundaries (±0.15 s).
// Synthetic: "exact" compares full names, "root+quality" ignores the slash bass.
// Real songs: "ok" = any alternative (slash bass ignored), "sheet" = the
// sheet's chord; also strip pieces, slash pieces and the top confusions.
// WINDOW=seconds sets the chord window (default 0.5).

import { readFileSync } from 'node:fs';
import { analyze } from '../js/analysis.js';
import { pickNotes, DEFAULT_DISPLAY } from '../js/display.js';
import { MIDI_MIN, MIDI_MAX } from '../js/notes.js';
import * as chords from '../js/chords.js';
import { gridFrames } from '../js/beats.js';
import { SUITE, VOICINGS } from '../tests/fixtures/songs.mjs';

const EDGE = 0.15;
const A4 = process.env.A4 ? Number(process.env.A4) : 'auto'; // A4=440 for the old analyser
const base = (name) => (name ?? 'N').split('/')[0];

// Chord name per frame, through whichever API chords.js offers.
// SNAP=off|0.25|0.5|1|2|bar sets the beat grid (default: off).
const SNAP = process.env.SNAP && process.env.SNAP !== 'off' ? (process.env.SNAP === 'bar' ? 'bar' : Number(process.env.SNAP)) : 'off';

function chordGrid(result, ev, snap = SNAP) {
  if (snap === 'off' || !result.beats) return null;
  return gridFrames(result.beats, snap, result.frameDuration, result.frameCount, chords.barPhase(ev, result, result.beats));
}

function chordPath(result, windowSec) {
  const ev = chords.chordEvidence(result, { ...DEFAULT_DISPLAY, ...EVAL.display });
  const runs = chords.decodeChords
    ? chords.decodeChords(ev, result, windowSec, chordGrid(result, ev)).runs
    : chords.chordLane(chords.notePrefix(result, DEFAULT_DISPLAY), result,
      Math.round(windowSec / 2 / result.frameDuration));
  const path = new Array(result.frameCount).fill(null);
  for (const r of runs) for (let f = r.start; f <= r.end; f++) path[f] = r.name;
  return { path, runs };
}

// Display overrides (Curve gamma, Level shift) for the chord evidence.
export const EVAL = { display: {} };

export function scoreChords(result, labels, windowSec = 0.5) {
  const { path, runs } = chordPath(result, windowSec);
  let n = 0, exact = 0, loose = 0;
  const confusions = new Map();
  for (let f = 0; f < result.frameCount; f++) {
    const t = f * result.frameDuration;
    const label = labels.find((l) => t >= l.start + EDGE && t < l.end - EDGE);
    if (!label) continue;
    n++;
    if (path[f] === label.name) exact++;
    if (base(path[f]) === base(label.name)) loose++;
    else {
      const key = `${label.name} -> ${path[f] ?? 'N'}`;
      confusions.set(key, (confusions.get(key) ?? 0) + 1);
    }
  }
  const top = [...confusions].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k} (${v})`);
  return { exact: exact / n, loose: loose / n, runs: runs.length, labels: labels.length, confusions: top };
}

// Notes: compare the listed notes with the voicing (+ bass) in each label.
function scoreNotes(result, labels) {
  let frames = 0, hit = 0, truth = 0, listed = 0, ghosts = 0, exactSets = 0;
  for (let f = 0; f < result.frameCount; f++) {
    const t = f * result.frameDuration;
    const label = labels.find((l) => t >= l.start + EDGE && t < l.end - EDGE);
    if (!label || !VOICINGS[label.name]) continue;
    const want = new Set(VOICINGS[label.name]);
    const pcs = new Set([...want].map((m) => m % 12));
    // the fixture's bass note
    const root = [...pcs][0];
    void root;
    const got = new Set(pickNotes(result, f, DEFAULT_DISPLAY).map((p) => p.midi));
    frames++;
    truth += want.size;
    listed += got.size;
    let ok = true;
    for (const m of got) {
      if (want.has(m)) hit++;
      else if (want.has(m - 1) || want.has(m + 1)) { ghosts++; ok = false; } else if (!pcs.has(m % 12)) ok = false;
    }
    if (ok) exactSets++;
  }
  return { recall: hit / truth, precision: hit / listed, ghostsPerFrame: ghosts / frames, cleanFrames: exactSets / frames };
}

const pct = (x) => `${(x * 100).toFixed(0)}%`.padStart(4);

export function readWav(path) {
  const buf = readFileSync(path);
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let off = 12, fmt = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = v.getUint32(off + 4, true);
    if (id === 'fmt ') {
      fmt = { format: v.getUint16(off + 8, true), channels: v.getUint16(off + 10, true),
        rate: v.getUint32(off + 12, true), bits: v.getUint16(off + 22, true) };
    } else if (id === 'data') {
      const { channels, bits, format } = fmt;
      const bytes = bits / 8;
      const frames = Math.floor(size / (bytes * channels));
      const out = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let s = 0;
        for (let c = 0; c < channels; c++) {
          const p = off + 8 + (i * channels + c) * bytes;
          if (format === 3) s += v.getFloat32(p, true);
          else if (bits === 16) s += v.getInt16(p, true) / 32768;
          else if (bits === 24) s += ((v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getInt8(p + 2) << 16)) / 8388608);
          else if (bits === 32) s += v.getInt32(p, true) / 2147483648;
        }
        out[i] = s / channels;
      }
      return { samples: out, rate: fmt.rate };
    }
    off += 8 + size + (size & 1);
  }
  throw new Error('no audio data in WAV');
}

/** Score a real song against labels with alternatives. */
export function scoreReal(result, labels, windowSec = 0.5) {
  const { path, runs } = chordPath(result, windowSec);
  let n = 0, ok = 0, sheet = 0;
  const confusions = new Map();
  for (let f = 0; f < result.frameCount; f++) {
    const t = f * result.frameDuration;
    const label = labels.find((l) => t >= l.start + EDGE && t < l.end - EDGE);
    if (!label) continue;
    n++;
    const got = base(path[f]);
    if (label.names.includes(got)) ok++;
    else {
      const key = `${label.names[0]} -> ${got}`;
      confusions.set(key, (confusions.get(key) ?? 0) + 1);
    }
    if (got === label.names[0]) sheet++;
  }
  const sec = (v) => `${(v * result.frameDuration).toFixed(1)}s`;
  const top = [...confusions].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k} ${sec(v)}`);
  return { ok: ok / n, sheet: sheet / n, runs: runs.length, slash: runs.filter((r) => r.name.includes('/')).length, confusions: top };
}

export function readLabels(file) {
  return readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    .map((l) => { const [s, e, names] = l.split(/\s+/); return { start: +s, end: +e, names: names.split('|') }; });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const win = Number(process.env.WINDOW ?? 0.5);
  if (args.length) {
    let sumOk = 0, sumSheet = 0;
    for (let i = 0; i + 1 < args.length; i += 2) {
      const { samples, rate } = readWav(args[i]);
      const r = analyze(samples, rate, { a4: A4 });
      const s = scoreReal(r, readLabels(args[i + 1]), win);
      sumOk += s.ok; sumSheet += s.sheet;
      const name = args[i].split('/').pop().replace(/\.wav$/i, '');
      console.log(`${name.padEnd(14)} ok ${pct(s.ok)}  sheet ${pct(s.sheet)}  pieces ${String(s.runs).padStart(3)}  slash ${String(s.slash).padStart(3)}  A4 ${r.a4.toFixed(1)}`);
      console.log(`${''.padEnd(14)} ${s.confusions.join(', ') || 'no confusions'}`);
    }
    const k = Math.floor(args.length / 2);
    console.log(`${'MEAN'.padEnd(14)} ok ${pct(sumOk / k)}  sheet ${pct(sumSheet / k)}`);
  } else {
    let sumE = 0, sumL = 0, k = 0;
    for (const [name, make] of Object.entries(SUITE)) {
      const { samples, rate, labels } = make();
      const r = analyze(samples, rate, { a4: A4 });
      const s = scoreChords(r, labels);
      const nt = scoreNotes(r, labels);
      sumE += s.exact; sumL += s.loose; k++;
      console.log(`${name.padEnd(20)} chords ${pct(s.exact)} exact ${pct(s.loose)} r+q  runs ${String(s.runs).padStart(3)}/${s.labels}`
        + `  | notes recall ${pct(nt.recall)} precision ${pct(nt.precision)} ghosts/frame ${nt.ghostsPerFrame.toFixed(2)} clean ${pct(nt.cleanFrames)}`
        + `  A4 ${(r.a4 ?? 440).toFixed(1)}`);
      if (s.confusions.length) console.log(`${''.padEnd(20)} ${s.confusions.join(', ')}`);
    }
    console.log(`MEAN                 chords ${pct(sumE / k)} exact ${pct(sumL / k)} r+q`);
  }
}
void MIDI_MIN; void MIDI_MAX;
