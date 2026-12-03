// Compare the singer's live pitch with the reference melody and keep a score.
// Pure functions only (no browser APIs) so they can be unit-tested in Node.

import { noteIndexAt } from "./melody.js";

/** Cents thresholds against the target note: "good" within GOOD, "close" within CLOSE, else "off". */
export const TOLERANCE = { good: 25, close: 50 };

/** Ignore this much of the start of each note: singers slide in, and that shouldn't cost points. */
export const NOTE_GRACE = 0.08;

/** A note counts as hit when at least this share of its frames earned credit. */
export const HIT_THRESHOLD = 0.5;

/**
 * Signed distance in cents from the target note to the sung pitch, folded into
 * [-600, 600) so singing in a different octave (e.g. a man singing a soprano line)
 * is judged on the note, not the octave. Both arguments are (fractional) MIDI numbers.
 */
export function centsFromTarget(sungMidi, targetMidi) {
  const diff = sungMidi - targetMidi;
  const octaves = Math.round(diff / 12);
  return { cents: (diff - 12 * octaves) * 100, octaves };
}

/** "good" | "close" | "off" for a distance in cents. */
export function grade(cents) {
  const a = Math.abs(cents);
  if (a <= TOLERANCE.good) return "good";
  if (a <= TOLERANCE.close) return "close";
  return "off";
}

const CREDIT = { good: 1, close: 0.5, off: 0, silent: 0 };

/**
 * Tracks how well each note of a melody was sung. Feed it one frame at a time with
 * add(songTime, sungMidi | null); read summary() for the score.
 */
export class ScoreKeeper {
  constructor(melody) {
    this.melody = melody;
    this.reset();
  }

  reset() {
    this.notes = new Map(); // note index -> { frames, credit, voiced, centsSum }
  }

  /**
   * Record one frame. Returns the comparison for this instant, or null when no note
   * is due (between phrases). sungMidi = null means the singer was silent.
   */
  add(t, sungMidi) {
    const index = noteIndexAt(this.melody, t);
    if (index === -1) return null;
    const note = this.melody.notes[index];
    const compared = sungMidi === null ? null : centsFromTarget(sungMidi, note.midi);
    const g = compared ? grade(compared.cents) : "silent";
    const result = { index, note, grade: g, cents: compared?.cents ?? null, octaves: compared?.octaves ?? 0 };

    if (t - note.start < NOTE_GRACE) return result;
    const s = this.notes.get(index) ?? { frames: 0, credit: 0, voiced: 0, centsSum: 0 };
    s.frames += 1;
    s.credit += CREDIT[g];
    if (compared && g !== "off") {
      // Only near-misses say anything about singing sharp or flat; a wrong note doesn't.
      s.voiced += 1;
      s.centsSum += compared.cents;
    }
    this.notes.set(index, s);
    return result;
  }

  /** Accuracy 0..1 of one note, or null if it wasn't heard yet. */
  noteAccuracy(index) {
    const s = this.notes.get(index);
    return s && s.frames ? s.credit / s.frames : null;
  }

  /**
   * score: 0..100, duration-weighted over the notes that were sung along to
   * notesHit / notesAttempted / notesTotal; tendency: average cents sharp (+) or flat (−)
   * on notes that were close, or null.
   */
  summary() {
    let weighted = 0;
    let totalTime = 0;
    let hit = 0;
    let voiced = 0;
    let centsSum = 0;
    for (const [index, s] of this.notes) {
      const note = this.melody.notes[index];
      const accuracy = s.credit / s.frames;
      const length = note.end - note.start;
      weighted += accuracy * length;
      totalTime += length;
      if (accuracy >= HIT_THRESHOLD) hit += 1;
      voiced += s.voiced;
      centsSum += s.centsSum;
    }
    return {
      score: totalTime ? Math.round((100 * weighted) / totalTime) : null,
      notesHit: hit,
      notesAttempted: this.notes.size,
      notesTotal: this.melody.notes.length,
      tendency: voiced ? centsSum / voiced : null,
    };
  }
}

/** Short words for a summary, e.g. "a little flat (−12¢)". */
export function describeTendency(cents) {
  if (cents === null) return "";
  const a = Math.abs(cents);
  if (a < 5) return "right in the middle of the notes";
  const dir = cents > 0 ? "sharp" : "flat";
  const amount = a < 15 ? "a touch" : a < 30 ? "a little" : "quite";
  return `${amount} ${dir} (${cents > 0 ? "+" : "−"}${a.toFixed(0)}¢)`;
}
