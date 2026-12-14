// Pitch correction ("auto-tune") for a recorded take: every sung moment is moved onto the
// song's note, so the take plays back in tune. Works offline on the whole recording.
// Pure functions only (no browser APIs) so they can be unit-tested in Node.
//
// 1. Track the voice's pitch every few milliseconds (pitchy, as for live detection).
// 2. Pick the target for each moment: the melody note sung then (in the octave the singer
//    is in), or the nearest semitone between notes.
// 3. Shift the pitch with TD-PSOLA: cut the voice into one-period grains at each glottal
//    pulse and lay them back down closer together (higher) or further apart (lower). This
//    keeps the timing and the voice's timbre, unlike speeding the audio up or down.

import { PitchDetector } from "pitchy";
import { rms } from "./tracker.js";
import { frequencyToMidi } from "./notes.js";

export const AUTOTUNE_DEFAULTS = {
  window: 2048, // pitch analysis window (samples)
  hop: 256, // pitch analysis step (samples), ~5 ms at 48 kHz
  minVolume: 0.01,
  minClarity: 0.85,
  minFrequency: 60,
  maxFrequency: 1500,
  retune: 0.05, // seconds to glide onto a new note; smaller sounds more robotic
  natural: true, // keep the singer's vibrato and expression, centred on the right note (false = flat "auto-tune" sound)
  strength: 1, // how far to move each note onto the target: 0 = untouched, 0.5 = halfway, 1 = all the way
  snapWindow: 0.15, // a sung moment this close to a note (early or late entry) is tuned to it
  weakClarity: 0.6, // a loud frame this clear (but under minClarity) can still be tuned inside a short dropout
  fillGap: 0.15, // seconds: dropouts this short between two tracked stretches are filled in (0 = off)
};

function median3(a, b, c) {
  return Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
}

/**
 * Fill short dropouts in a pitch track, in place. Shaky, breathy or strained singing often dips
 * under minClarity for a few frames in the middle of a note, and frames that aren't tracked
 * aren't tuned, so those moments played back out of tune. Inside a run of untracked frames no
 * longer than maxGap frames, with tracked pitch on both sides, each weak frame (loud, with a
 * pitch at weakClarity or better) gets a pitch: its own if it lies within a semitone and a half
 * of the line between the two sides, else that line (a glide in log frequency). Frames with no
 * weak pitch (silence, breaths, "s" and "f" sounds) stay unvoiced, so they're never shifted.
 * freqs: confident pitch per frame (0 = none); weak: weak pitch per frame (0 = none).
 */
export function fillDropouts(freqs, weak, maxGap) {
  const n = freqs.length;
  let k = 0;
  while (k < n) {
    if (freqs[k]) {
      k++;
      continue;
    }
    let end = k;
    while (end < n && !freqs[end]) end++;
    const before = k - 1;
    if (before >= 0 && end < n && end - k <= maxGap) {
      const a = Math.log2(freqs[before]);
      const b = Math.log2(freqs[end]);
      for (let j = k; j < end; j++) {
        if (!weak[j]) continue;
        const line = a + ((b - a) * (j - before)) / (end - before);
        const own = Math.log2(weak[j]);
        freqs[j] = 2 ** (Math.abs(own - line) <= 1.5 / 12 ? own : line);
      }
    }
    k = end;
  }
  return freqs;
}

/** Pitch track of the whole recording: Float64Array of frequencies per hop (0 = unvoiced). */
export function trackPitch(samples, sampleRate, options = AUTOTUNE_DEFAULTS) {
  const { window, hop } = options;
  const weakClarity = options.weakClarity ?? AUTOTUNE_DEFAULTS.weakClarity;
  const fillGap = options.fillGap ?? AUTOTUNE_DEFAULTS.fillGap;
  const frames = Math.max(0, Math.floor((samples.length - window) / hop) + 1);
  const raw = new Float64Array(frames);
  const weak = new Float64Array(frames);
  const detector = PitchDetector.forFloat32Array(window);
  for (let k = 0; k < frames; k++) {
    const buf = samples.subarray(k * hop, k * hop + window);
    if (rms(buf) < options.minVolume) continue;
    const [f, clarity] = detector.findPitch(buf, sampleRate);
    if (f < options.minFrequency || f > options.maxFrequency) continue;
    if (clarity >= options.minClarity) raw[k] = f;
    else if (clarity >= weakClarity) weak[k] = f;
  }
  if (fillGap > 0) fillDropouts(raw, weak, Math.round((fillGap * sampleRate) / hop));
  // A 3-frame median removes single-frame octave slips without flattening vibrato much.
  const freqs = new Float64Array(frames);
  for (let k = 0; k < frames; k++) {
    if (!raw[k]) continue;
    const a = raw[k - 1] || raw[k];
    const c = raw[k + 1] || raw[k];
    freqs[k] = median3(a, raw[k], c);
  }
  return freqs;
}

/**
 * Target MIDI note for song time t: the melody note sounding then, else one within
 * snapWindow (a late or early entry), else null. notes = [{ start, end, midi }] sorted.
 */
export function targetNoteAt(notes, t, snapWindow = AUTOTUNE_DEFAULTS.snapWindow) {
  let lo = 0;
  let hi = notes.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t < notes[mid].start) hi = mid - 1;
    else if (t >= notes[mid].end) lo = mid + 1;
    else return notes[mid].midi;
  }
  // t is between notes[hi] and notes[lo]
  const before = notes[hi];
  const after = notes[lo];
  const gapBefore = before ? t - before.end : Infinity;
  const gapAfter = after ? after.start - t : Infinity;
  const best = Math.min(gapBefore, gapAfter);
  if (best > snapWindow) return null;
  return gapBefore <= gapAfter ? before.midi : after.midi;
}

/**
 * The pitch a sung MIDI value should become: the target note in whichever octave is
 * nearest the singer (so a man singing a soprano line stays in his octave), or the
 * nearest semitone when there is no target.
 */
export function correctedMidi(sungMidi, targetMidi) {
  if (targetMidi === null || targetMidi === undefined) return Math.round(sungMidi);
  return targetMidi + 12 * Math.round((sungMidi - targetMidi) / 12);
}

/** How long a note's centre is averaged over, so vibrato (~5 per second) isn't corrected away. */
const CENTRE_TIME = 0.12;
/** A jump this many semitones from the centre means the voice is moving to a new note. */
const NEW_NOTE_JUMP = 0.8;
/** Hard mode's glide onto the note: fast enough to flatten vibrato. */
const HARD_RETUNE = 0.02;
/** How fast the centre follows the voice to a new note. */
const CATCH_UP_TIME = 0.02;
/** After the voice moves, hold the correction this long so slides and scoops stay the singer's own. */
const SETTLE_TIME = 0.06;
/** Unvoiced gaps shorter than this (a consonant, a breathy moment) don't restart the correction. */
const GAP_TIME = 0.08;

/**
 * Turns the sung pitch into a correction, one analysis step at a time. Shared by the
 * offline and live correctors so they sound the same.
 *
 * Natural mode corrects where the note is centred rather than every wobble: vibrato,
 * scoops and expression stay, but the note they're around is moved onto the target,
 * which is how a good singer sounds. While the voice slides between notes the correction
 * is held where it was, so the slide keeps its shape instead of being snapped into a step
 * (that snapping is what makes auto-tune sound robotic). Hard mode pins every instant to the note.
 *
 * strength scales the correction that comes out (0.5 = move each note halfway onto the target),
 * so a lighter setting keeps more of the singer's own tuning. The state inside stays at full
 * strength, so changing it mid-note just rescales the shift without a jump in the glide.
 */
export class Corrector {
  constructor(stepSeconds, { retune = AUTOTUNE_DEFAULTS.retune, natural = true, strength = 1 } = {}) {
    this.alpha = 1 - Math.exp(-stepSeconds / Math.max(retune, 1e-4));
    this.hardAlpha = 1 - Math.exp(-stepSeconds / Math.min(retune, HARD_RETUNE)); // the deliberate "auto-tune" snap
    this.centreAlpha = 1 - Math.exp(-stepSeconds / CENTRE_TIME);
    this.catchUpAlpha = 1 - Math.exp(-stepSeconds / CATCH_UP_TIME);
    this.settleSteps = Math.round(SETTLE_TIME / stepSeconds);
    this.gapSteps = Math.round(GAP_TIME / stepSeconds);
    this.natural = natural;
    this.setStrength(strength);
    this.reset();
  }

  /** 0..1: how much of the correction to apply. */
  setStrength(strength) {
    this.strength = Number.isFinite(strength) ? Math.min(1, Math.max(0, strength)) : 1;
  }

  reset() {
    this.centre = null;
    this.shift = null;
    this.moving = 0; // steps left before the correction may follow again after a move
    this.gap = 0; // unvoiced steps in a row
  }

  /** sungMidi (null = unvoiced) and the target note -> semitones to shift, or null. */
  next(sungMidi, targetMidi) {
    if (sungMidi === null) {
      // A short gap keeps the state, so the note picks up where it was instead of jumping.
      if (++this.gap > this.gapSteps) this.reset();
      return null;
    }
    this.gap = 0;
    if (!this.natural) {
      const wanted = correctedMidi(sungMidi, targetMidi) - sungMidi;
      this.shift = this.shift === null ? wanted : this.shift + this.hardAlpha * (wanted - this.shift);
      return this.shift * this.strength;
    }
    if (this.centre === null) {
      this.centre = sungMidi;
    } else if (Math.abs(sungMidi - this.centre) > NEW_NOTE_JUMP) {
      // Moving to a new note: the centre catches up quickly, the correction waits.
      this.centre += this.catchUpAlpha * (sungMidi - this.centre);
      this.moving = this.settleSteps;
    } else {
      this.centre += this.centreAlpha * (sungMidi - this.centre);
    }
    const wanted = correctedMidi(this.centre, targetMidi) - this.centre;
    if (this.shift === null) this.shift = wanted;
    else if (this.moving > 0) this.moving -= 1; // mid-slide: keep the correction steady
    else this.shift += this.alpha * (wanted - this.shift);
    return this.shift * this.strength;
  }
}

/**
 * Pitch-shift ratio per analysis frame (1 = unchanged), gliding onto each new target
 * over `retune` seconds. targetAt(seconds into the recording) -> MIDI note or null.
 */
export function shiftRatios(freqs, sampleRate, targetAt, options = AUTOTUNE_DEFAULTS) {
  const { hop, window } = options;
  const ratios = new Float64Array(freqs.length).fill(1);
  const corrector = new Corrector(hop / sampleRate, options);
  for (let k = 0; k < freqs.length; k++) {
    const t = (k * hop + window / 2) / sampleRate; // centre of the analysis window
    const shift = corrector.next(freqs[k] ? frequencyToMidi(freqs[k]) : null, freqs[k] ? targetAt(t) : null);
    if (shift !== null) ratios[k] = 2 ** (shift / 12);
  }
  return ratios;
}

/**
 * TD-PSOLA pitch shift. freqs/ratios are per analysis frame (hop samples apart,
 * describing the window centred window/2 later). Returns a new Float32Array.
 */
export function psola(samples, sampleRate, freqs, ratios, options = AUTOTUNE_DEFAULTS) {
  const { hop, window } = options;
  const n = samples.length;
  const frameAt = (pos) => Math.min(freqs.length - 1, Math.max(0, Math.round((pos - window / 2) / hop)));
  const unvoicedPeriod = Math.round(sampleRate * 0.005);

  // Analysis marks: one per pitch period in voiced parts, aligned to the waveform's peaks
  // so every grain starts at the same point in the cycle; every 5 ms elsewhere.
  const marks = [];
  const periods = [];
  const markRatios = [];
  let pos = 0;
  let prevVoiced = false;
  let polarity = 1;
  while (pos < n) {
    const k = frameAt(pos);
    const f = freqs.length ? freqs[k] : 0;
    const voiced = f > 0;
    const period = voiced ? sampleRate / f : unvoicedPeriod;
    marks.push(pos);
    periods.push(period);
    markRatios.push(voiced ? ratios[k] : 1);
    let next = pos + period;
    if (voiced && !prevVoiced) {
      // A voiced stretch starts: follow the peaks on the side (+ or -) where the biggest one is.
      // Taking the biggest of either sign lets marks hop between the two from period to period,
      // so the grains don't line up and the voice comes out buzzy and robotic.
      let big = pos;
      for (let i = pos; i < Math.min(n, pos + period); i++) if (Math.abs(samples[i]) > Math.abs(samples[big])) big = i;
      polarity = samples[big] < 0 ? -1 : 1;
    } else if (voiced) {
      // Snap to the strongest peak of that sign within a quarter period of where the next pulse should be.
      const lo = Math.max(0, Math.round(next - period / 4));
      const hi = Math.min(n - 1, Math.round(next + period / 4));
      let best = Math.min(n - 1, Math.round(next));
      for (let i = lo; i <= hi; i++) if (polarity * samples[i] > polarity * samples[best]) best = i;
      next = best;
    }
    prevVoiced = voiced;
    pos = Math.max(pos + 1, Math.round(next));
  }

  // Synthesis: walk the output at the new period, copying the nearest analysis grain.
  const out = new Float32Array(n);
  const weight = new Float32Array(n);
  let m = 0;
  let ts = 0;
  while (ts < n) {
    while (m + 1 < marks.length && Math.abs(marks[m + 1] - ts) <= Math.abs(marks[m] - ts)) m++;
    const period = periods[m];
    // Step by this pulse's real length (its distance to the next mark), not the smoothed pitch:
    // a voice's periods vary a little from cycle to cycle, and evening that out is a big part
    // of what makes corrected singing sound buzzy and machine-like. At ratio 1 this puts every
    // grain back exactly where it came from, so uncorrected moments pass through untouched.
    // (Hard mode wants the flat, even sound, so it keeps the smoothed period.)
    const length = options.natural !== false && m + 1 < marks.length ? marks[m + 1] - marks[m] : period;
    const step = length / markRatios[m];
    const half = Math.max(1, Math.round(Math.max(period, step)));
    const center = marks[m];
    const at = Math.round(ts);
    for (let j = -half; j <= half; j++) {
      const src = center + j;
      const dst = at + j;
      if (src < 0 || src >= n || dst < 0 || dst >= n) continue;
      const w = 0.5 + 0.5 * Math.cos((Math.PI * j) / half); // Hann
      out[dst] += samples[src] * w;
      weight[dst] += w;
    }
    ts += Math.max(1, step);
  }
  for (let i = 0; i < n; i++) if (weight[i] > 1e-3) out[i] /= weight[i];
  return out;
}

/**
 * Pitch-correct a recorded take.
 * notes: the melody's [{ start, end, midi }] in song time; from: song time where the
 * recording starts. Returns { samples, report } where report has how much was tuned.
 */
export function autotune(samples, sampleRate, notes, from, options = {}) {
  const opts = { ...AUTOTUNE_DEFAULTS, ...options };
  const freqs = trackPitch(samples, sampleRate, opts);
  const targetAt = (t) => targetNoteAt(notes, from + t, opts.snapWindow);
  const ratios = shiftRatios(freqs, sampleRate, targetAt, opts);
  let voiced = 0;
  let centsSum = 0;
  for (let k = 0; k < freqs.length; k++) {
    if (!freqs[k]) continue;
    voiced += 1;
    centsSum += Math.abs(1200 * Math.log2(ratios[k]));
  }
  return {
    samples: psola(samples, sampleRate, freqs, ratios, opts),
    report: {
      voicedSeconds: (voiced * opts.hop) / sampleRate,
      averageCorrection: voiced ? centsSum / voiced : 0, // cents moved, on average
    },
  };
}

/**
 * Two copies of a vocal, one detuned up and one down by `cents`, with the timing unchanged:
 * the "vocal doubles" a mix engineer pans hard left and right under a lead. The pitch is
 * tracked once and both copies are shifted with the same PSOLA as the correction.
 * Returns { up, down } (Float32Arrays the length of samples).
 */
export function detunePair(samples, sampleRate, cents, options = {}) {
  const opts = { ...AUTOTUNE_DEFAULTS, ...options };
  const freqs = trackPitch(samples, sampleRate, opts);
  const shifted = (c) => psola(samples, sampleRate, freqs, new Float64Array(freqs.length).fill(2 ** (c / 1200)), opts);
  return { up: shifted(cents), down: shifted(-cents) };
}

/** 16-bit PCM WAV bytes (ArrayBuffer) from one Float32Array (mono) or an array of channels. */
export function encodeWav(channels, sampleRate) {
  if (!Array.isArray(channels)) channels = [channels];
  const count = channels.length;
  const length = channels[0].length;
  const buffer = new ArrayBuffer(44 + length * count * 2);
  const view = new DataView(buffer);
  const text = (offset, s) => [...s].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + length * count * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, count, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * count * 2, true); // bytes per second
  view.setUint16(32, count * 2, true); // bytes per frame
  view.setUint16(34, 16, true); // bits per sample
  text(36, "data");
  view.setUint32(40, length * count * 2, true);
  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < count; c++) {
      const v = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(offset, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      offset += 2;
    }
  }
  return buffer;
}
