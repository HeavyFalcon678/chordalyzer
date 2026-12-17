// Synthetic "songs" that look more like real guitar recordings than pure
// tones: plucked, decaying, slightly inharmonic and detuned strings,
// strummed in real voicings, with optional bass, melody, drums and an
// off-440 tuning. Each comes with chord labels for scoring.

export const RATE = 22050;

// Guitar voicings (MIDI), low string first.
export const VOICINGS = {
  C: [48, 52, 55, 60, 64],          // x32010
  G: [43, 47, 50, 55, 59, 67],      // 320003
  Am: [45, 52, 57, 60, 64],         // x02210
  F: [41, 48, 53, 57, 60, 65],      // 133211
  D: [50, 57, 62, 66],              // xx0232
  Em: [40, 47, 52, 55, 59, 64],     // 022000
  E: [40, 47, 52, 56, 59, 64],      // 022100
  A: [45, 52, 57, 61, 64],          // x02220
  Dm: [50, 57, 62, 65],             // xx0231
  G7: [43, 47, 50, 55, 59, 65],     // 320001
  'C/E': [40, 48, 52, 55, 60, 64],  // 032010
  Cmaj7: [48, 52, 55, 59, 64],      // x32000
};

// Root pitch class of a chord name, for the optional bass line.
const ROOT_PC = { C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11 };
const rootPc = (name) => ROOT_PC[name.match(/^[A-G]#?/)[0]];
const bassPc = (name) => (name.includes('/') ? ROOT_PC[name.split('/')[1]] : rootPc(name));

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

// Add one plucked string to out.
function pluck(out, rate, t0, midi, { gain = 1, dur = 2, cents = 0, rand }) {
  const f0 = 440 * 2 ** ((midi - 69 + (cents + (rand() - 0.5) * 8) / 100) / 12);
  const B = 1e-4; // string stiffness
  const s0 = Math.round(t0 * rate);
  const n = Math.min(out.length - s0, Math.round(dur * rate));
  for (let h = 1; h <= 10; h++) {
    const f = h * f0 * Math.sqrt(1 + B * h * h);
    if (f > rate / 2 - 500) break;
    const amp = (0.12 * gain) / h ** 1.1;
    const tau = 1.6 / (1 + 0.35 * h);
    const w = (2 * Math.PI * f) / rate;
    const ph = rand() * 2 * Math.PI;
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const env = Math.min(1, t / 0.003) * Math.exp(-t / tau) * (i > n - 200 ? (n - i) / 200 : 1);
      out[s0 + i] += amp * env * Math.sin(w * i + ph);
    }
  }
}

function drum(out, rate, t0, kind, rand) {
  const s0 = Math.round(t0 * rate);
  const len = Math.round(rate * (kind === 'hat' ? 0.04 : 0.15));
  for (let i = 0; i < len && s0 + i < out.length; i++) {
    const t = i / rate;
    let v;
    if (kind === 'kick') v = 0.6 * Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-t * 40)) * t) * Math.exp(-t * 18);
    else if (kind === 'snare') v = 0.35 * (rand() * 2 - 1) * Math.exp(-t * 25) + 0.15 * Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 30);
    else v = 0.12 * (rand() * 2 - 1) * Math.exp(-t * 90);
    out[s0 + i] += v;
  }
}

const C_MAJOR = [0, 2, 4, 5, 7, 9, 11];

/**
 * @returns {{samples: Float32Array, rate: number, labels: {start:number, end:number, name:string}[]}}
 */
export function song(chords, {
  secPerChord = 2, strumEvery = 0.5, bass = true, melody = false, drums = false,
  cents = 0, seed = 7, rate = RATE,
} = {}) {
  const rand = rng(seed);
  const total = chords.length * secPerChord;
  const out = new Float32Array(Math.round(total * rate));
  const labels = [];
  chords.forEach((name, c) => {
    const t0 = c * secPerChord;
    labels.push({ start: t0, end: t0 + secPerChord, name });
    const voicing = VOICINGS[name];
    if (!voicing) throw new Error(`no voicing for ${name}`);
    for (let t = t0; t < t0 + secPerChord - 1e-6; t += strumEvery) {
      const down = Math.round((t - t0) / strumEvery) % 2 === 0;
      const strings = down ? voicing : [...voicing].reverse();
      strings.forEach((midi, i) => pluck(out, rate, t + i * 0.012, midi, {
        gain: 0.7 + rand() * 0.5, dur: Math.min(strumEvery + 0.3, t0 + secPerChord - t + 0.05), cents, rand,
      }));
    }
    if (bass) {
      const midi = 40 + ((bassPc(name) - 4 + 12) % 12); // E2..D#3
      pluck(out, rate, t0, midi, { gain: 1.6, dur: secPerChord, cents, rand });
    }
    if (melody) {
      for (let t = t0; t < t0 + secPerChord - 1e-6; t += 0.25) {
        const pc = C_MAJOR[Math.floor(rand() * C_MAJOR.length)];
        pluck(out, rate, t, 72 + pc, { gain: 1.3, dur: 0.3, cents, rand });
      }
    }
  });
  if (drums) {
    for (let t = 0; t < total; t += 0.25) {
      const beat = Math.round(t / 0.25) % 8;
      drum(out, rate, t, 'hat', rand);
      if (beat === 0 || beat === 4) drum(out, rate, t, 'kick', rand);
      if (beat === 2 || beat === 6) drum(out, rate, t, 'snare', rand);
    }
  }
  return { samples: out, rate, labels };
}

// The scenarios the eval script and tests score.
export const SUITE = {
  'I-V-vi-IV in C': () => song(['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F']),
  'I-V-vi-IV in G': () => song(['G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C'], { seed: 3 }),
  'minor/major mix': () => song(['Am', 'Dm', 'E', 'Am', 'C', 'G7', 'C', 'A'], { seed: 11 }),
  'with melody': () => song(['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F'], { melody: true, seed: 5 }),
  'with drums': () => song(['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F'], { drums: true, seed: 9 }),
  '+30 cents tuning': () => song(['C', 'G', 'Am', 'F', 'G', 'D', 'Em', 'C'], { cents: 30, seed: 13 }),
  'inversion and 7ths': () => song(['C', 'C/E', 'F', 'G7', 'C', 'Cmaj7', 'F', 'G'], { seed: 17 }),
  'quick changes': () => song(['C', 'Am', 'F', 'G', 'Em', 'Am', 'Dm', 'G', 'C', 'F', 'G', 'C'], { secPerChord: 1, strumEvery: 0.25, seed: 23 }),
  'no bass line': () => song(['C', 'G', 'Am', 'F', 'D', 'Em', 'C', 'G'], { bass: false, seed: 19 }),
};
