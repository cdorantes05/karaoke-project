// "Pitch Hero": a Guitar Hero-style game played with the voice. The notes of the melody come
// down a highway, and the singer holds each one by singing its pitch. Every frame on the note
// earns points (times the combo multiplier), each note gets a judgment when it ends
// (PERFECT / GREAT / OK / MISS), hits build a streak and fill the rock meter, misses break it.
// Pure functions only (no browser APIs) so they can be unit-tested in Node.

import { noteIndexAt } from "../melody/melody.js";
import { centsFromTarget, grade, NOTE_GRACE } from "../melody/score.js";

/** Points per second held on the note, before the multiplier. "good" pays full, "close" half. */
export const POINTS_PER_SECOND = 100;
const CREDIT = { good: 1, close: 0.6, off: 0, silent: 0 };

/** Seconds after a note ends that singing it still counts (singers and mics run a little late). */
export const LATE_WINDOW = 0.12;

/** Share of a note's frames on pitch needed for each judgment. */
export const JUDGMENTS = [
  { name: "PERFECT", min: 0.85 },
  { name: "GREAT", min: 0.6 },
  { name: "OK", min: 0.35 },
];

/** Notes in a row needed for each step of the multiplier (x1 → x2 → x3 → x4). */
export const STREAK_PER_STEP = 6;
export const MAX_MULTIPLIER = 4;

/** Bonus points for a judged note, before the multiplier. */
const NOTE_BONUS = { PERFECT: 50, GREAT: 25, OK: 10, MISS: 0 };

/** How far the rock meter (0..1) moves for each judgment. */
const METER_STEP = { PERFECT: 0.06, GREAT: 0.04, OK: 0.015, MISS: -0.08 };

/** Name the judgment for a note held on pitch for `share` (0..1) of its frames. */
export function judge(share) {
  for (const j of JUDGMENTS) if (share >= j.min) return j.name;
  return "MISS";
}

export function multiplierFor(streak) {
  return Math.min(MAX_MULTIPLIER, 1 + Math.floor(streak / STREAK_PER_STEP));
}

/** 1-5 stars from the share (0..1) of points earned out of the best possible. */
export function starsFor(share) {
  if (share >= 0.9) return 5;
  if (share >= 0.75) return 4;
  if (share >= 0.55) return 3;
  if (share >= 0.35) return 2;
  return 1;
}

export class HeroGame {
  constructor(melody) {
    this.melody = melody;
    this.reset(0);
  }

  /** Start over from song time `from` (notes before it are skipped, not missed). */
  reset(from = 0) {
    this.points = 0;
    this.streak = 0;
    this.bestStreak = 0;
    this.meter = 0.5;
    this.counts = { PERFECT: 0, GREAT: 0, OK: 0, MISS: 0 };
    this.stats = new Map(); // note index -> { frames, credit }
    this.judged = new Map(); // note index -> judgment name
    this.events = []; // { index, name, t, multiplier }: judgments not yet shown, for the screen
    this.lastT = from;
    // Notes already under way or finished at `from` don't count.
    this.next = this.melody.notes.findIndex((n) => n.start >= from - 1e-6);
    if (this.next < 0) this.next = this.melody.notes.length;
    this.firstCounted = this.next;
    this.onNote = null; // { index, grade } while the singer is on the current note
  }

  /**
   * Carry on from song time t after a pause or a seek, keeping the score. Notes jumped over
   * (or cut short by the jump) are skipped, not missed.
   */
  skipTo(t) {
    const notes = this.melody.notes;
    if (t < this.lastT) {
      // Jumped back: notes from there on are played again, judged afresh.
      const back = notes.findIndex((n) => n.start >= t - 1e-6);
      const from = back < 0 ? notes.length : back;
      for (let i = from; i < this.next; i++) this.stats.delete(i);
      this.next = Math.min(this.next, from);
      this.firstCounted = Math.min(this.firstCounted, from);
    } else {
      while (this.next < notes.length && notes[this.next].start < t - 1e-6) {
        this.stats.delete(this.next);
        this.next += 1;
      }
    }
    this.lastT = t;
    this.onNote = null;
  }

  get multiplier() {
    return multiplierFor(this.streak);
  }

  /**
   * One frame of singing at song time t (sungMidi null = silent). Judges every note whose
   * timing window has closed. Returns { index, grade, cents, octaves } for the note the frame
   * counted toward (the note due now, or the one just ended if the singer is still on it), or null.
   */
  add(t, sungMidi) {
    const dt = Math.max(0, Math.min(0.1, t - this.lastT));
    this.lastT = t;
    this.judgeUntil(t);
    this.onNote = null;

    // The note due now, and the one that just ended (still open for a singer who's a bit late).
    const now = noteIndexAt(this.melody, t);
    const late = noteIndexAt(this.melody, t - LATE_WINDOW);
    const candidates = [now, late].filter((i, k, all) => i >= this.firstCounted && i >= this.next && all.indexOf(i) === k);
    if (!candidates.length) return null;
    const compare = (index) => {
      const compared = sungMidi === null ? null : centsFromTarget(sungMidi, this.melody.notes[index].midi);
      return { index, grade: compared ? grade(compared.cents) : "silent", cents: compared?.cents ?? null, octaves: compared?.octaves ?? 0 };
    };
    // Credit the note the singer is actually on; a frame on neither counts against the note due now.
    const results = candidates.map(compare);
    const result = results.find((r) => r.grade === "good") ?? results.find((r) => r.grade === "close") ?? results[0];
    const onPitch = result.grade === "good" || result.grade === "close";
    if (onPitch) this.onNote = { index: result.index, grade: result.grade };
    else if (result.index !== now) return result; // after a note, off it: the window only ever helps

    const note = this.melody.notes[result.index];
    // Singers slide in: skip the start of each note (less of it on short notes).
    if (result.index === now && t - note.start < Math.min(NOTE_GRACE, 0.3 * (note.end - note.start))) return result;
    const st = this.stats.get(result.index) ?? { frames: 0, credit: 0 };
    st.frames += 1;
    st.credit += CREDIT[result.grade];
    this.stats.set(result.index, st);
    this.points += POINTS_PER_SECOND * CREDIT[result.grade] * dt * this.multiplier;
    return result;
  }

  /** Judge every note whose timing window has closed by time t. */
  judgeUntil(t) {
    const notes = this.melody.notes;
    while (this.next < notes.length && notes[this.next].end + LATE_WINDOW <= t) {
      const i = this.next++;
      const s = this.stats.get(i);
      const name = judge(s && s.frames ? s.credit / s.frames : 0);
      this.judged.set(i, name);
      this.counts[name] += 1;
      if (name === "MISS") this.streak = 0;
      else {
        this.streak += 1;
        this.bestStreak = Math.max(this.bestStreak, this.streak);
      }
      this.points += NOTE_BONUS[name] * this.multiplier;
      this.meter = Math.max(0, Math.min(1, this.meter + METER_STEP[name]));
      this.events.push({ index: i, name, t: notes[i].end, multiplier: this.multiplier });
    }
  }

  /** The judgments made since the last call (for pop-up text on screen). */
  takeEvents() {
    const out = this.events;
    this.events = [];
    return out;
  }

  /**
   * The run so far: points (whole number), stars 1-5, accuracy 0..1 (share of the notes
   * judged that were hit), the judgment counts and the best streak.
   */
  summary() {
    const notes = this.melody.notes;
    const judgedCount = Object.values(this.counts).reduce((a, b) => a + b, 0);
    const hits = judgedCount - this.counts.MISS;
    // The best possible points over the judged notes: every frame "good" at x4 after the first notes.
    let possible = 0;
    let streak = 0;
    for (let i = this.firstCounted; i < this.next; i++) {
      const m = multiplierFor(streak);
      const length = notes[i].end - notes[i].start;
      const held = length - Math.min(NOTE_GRACE, 0.3 * length);
      possible += (POINTS_PER_SECOND * held + NOTE_BONUS.PERFECT) * m;
      streak += 1;
    }
    const share = possible ? Math.min(1, this.points / possible) : 0;
    return {
      points: Math.round(this.points),
      stars: judgedCount ? starsFor(share) : 0,
      accuracy: judgedCount ? hits / judgedCount : 0,
      counts: { ...this.counts },
      notesJudged: judgedCount,
      bestStreak: this.bestStreak,
    };
  }
}

/** Lane layout: the semitones shown on the highway for a melody, low to high. */
export function laneRange(melody) {
  return { low: melody.range.low - 1, high: melody.range.high + 1 };
}

/**
 * Where to draw the singer on the highway: their pitch folded into the octave of the note they
 * are aiming at (the note due now, or the next one), or into the lanes when there is none.
 * Returns a fractional MIDI number.
 */
export function voiceLane(sungMidi, melody, t) {
  const { low, high } = laneRange(melody);
  const notes = melody.notes;
  let index = noteIndexAt(melody, t);
  if (index === -1) index = notes.findIndex((n) => n.start > t);
  if (index === -1) index = notes.length - 1;
  const target = notes[index].midi;
  const m = sungMidi - 12 * Math.round((sungMidi - target) / 12);
  // Folded next to the target it can still be off the road (a narrow song): pin it to the edge.
  return Math.max(low - 0.5, Math.min(high + 0.5, m));
}
