// MIDI <-> note name / frequency helpers.

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

// Analysis range: E2 (low E string) up to E6.
export const MIDI_MIN = 40;
export const MIDI_MAX = 88;
export const NOTE_COUNT = MIDI_MAX - MIDI_MIN + 1;

export function midiToFreq(midi, a4 = 440) {
  return a4 * Math.pow(2, (midi - 69) / 12);
}

export function midiToName(midi) {
  return NOTE_NAMES[midi % 12] + (Math.floor(midi / 12) - 1);
}

export function isSharp(midi) {
  return NOTE_NAMES[midi % 12].length > 1;
}
