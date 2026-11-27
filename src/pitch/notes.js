// Pure music math: frequency <-> MIDI note <-> name + cents.
// No browser APIs here, so it can be unit-tested in Node.

export const A4_FREQUENCY = 440;
export const A4_MIDI = 69;

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** Frequency in Hz -> fractional MIDI note number (A4 = 69). */
export function frequencyToMidi(frequency) {
  return A4_MIDI + 12 * Math.log2(frequency / A4_FREQUENCY);
}

/** MIDI note number (may be fractional) -> frequency in Hz. */
export function midiToFrequency(midi) {
  return A4_FREQUENCY * 2 ** ((midi - A4_MIDI) / 12);
}

/** Integer MIDI note -> name with octave, e.g. 69 -> "A4", 60 -> "C4". */
export function midiToNoteName(midi) {
  const rounded = Math.round(midi);
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${name}${octave}`;
}

/**
 * Describe a sung frequency relative to the nearest note.
 * cents is in [-50, +50): negative = flat, positive = sharp.
 */
export function describePitch(frequency) {
  const midiExact = frequencyToMidi(frequency);
  const midi = Math.round(midiExact);
  const cents = (midiExact - midi) * 100;
  return { frequency, midiExact, midi, name: midiToNoteName(midi), cents };
}

/** Signed distance in cents between two frequencies (b relative to a). */
export function centsBetween(a, b) {
  return 1200 * Math.log2(b / a);
}
