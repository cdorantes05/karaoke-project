// Live pitch correction: the streaming version of autotune.js, for hearing yourself in tune
// through headphones while you sing. Fed one block of mic samples at a time; returns the
// corrected voice a fixed ~25 ms later. Runs inside an AudioWorklet (livetune.worklet.js)
// but has no browser APIs itself, so it can be unit-tested in Node.
//
// Same method as the offline version (pitch track -> target -> TD-PSOLA), with two changes
// forced by having to answer within milliseconds:
// - the pitch comes from the most recent window of audio (it can't look ahead), so the
//   first few milliseconds of a new note are shifted by the previous note's amount;
// - grains are at most half the delay long, so very low voices (below ~80 Hz) are
//   corrected less cleanly;
// - short dropouts (a shaky or breathy moment mid-note) can't be bridged by looking at the pitch
//   on both sides, as the offline fillDropouts does, so a weak frame is held to the last clear
//   pitch instead: its own pitch if it's within a semitone and a half of that, else that pitch.

import { PitchDetector } from "pitchy";
import { rms } from "./tracker.js";
import { frequencyToMidi } from "./notes.js";
import { Corrector } from "./autotune.js";

export const LIVETUNE_DEFAULTS = {
  latency: 0.025, // seconds between singing and hearing yourself back (plus the device's own delay)
  window: 2048, // pitch analysis window (samples)
  hop: 256, // re-detect the pitch this often (samples)
  minVolume: 0.01,
  minClarity: 0.85,
  minFrequency: 60,
  maxFrequency: 1500,
  retune: 0.05, // seconds to glide onto a new note (same as the offline take)
  natural: true, // keep vibrato and expression (see Corrector in autotune.js)
  strength: 1, // 0..1, how far onto the note (see Corrector in autotune.js)
  weakClarity: 0.6, // a loud frame this clear (but under minClarity) is still tuned in a short dropout
  fillGap: 0.15, // seconds after the last clear pitch that weak frames are still tuned (0 = off)
};

const RING = 1 << 15; // must hold the delay plus the analysis window
const MASK = RING - 1;

export class LiveTuner {
  constructor(sampleRate, options = {}) {
    this.sampleRate = sampleRate;
    this.options = { ...LIVETUNE_DEFAULTS, ...options };
    const { window, hop, latency, retune } = this.options;
    this.delay = Math.round(latency * sampleRate);
    this.maxHalf = Math.floor(this.delay / 2);
    this.fillHops = Math.round((this.options.fillGap * sampleRate) / hop);
    this.unvoicedPeriod = Math.round(sampleRate * 0.005);
    this.corrector = new Corrector(hop / sampleRate, { retune, natural: this.options.natural, strength: this.options.strength });
    this.detector = PitchDetector.forFloat32Array(window);
    this.frame = new Float32Array(window);
    this.input = new Float32Array(RING);
    this.out = new Float32Array(RING);
    this.weight = new Float32Array(RING);
    this.target = null; // MIDI note to tune to, or null for the nearest semitone
    this.enabled = true; // false = pass the voice through unchanged (still delayed the same)
    this.reset();
  }

  reset() {
    this.input.fill(0);
    this.out.fill(0);
    this.weight.fill(0);
    this.n = 0; // samples received
    this.freq = 0; // latest detected pitch (0 = unvoiced)
    this.lastClear = 0; // the last pitch detected at minClarity or better (0 = none)
    this.sinceClear = Infinity; // hops since then
    this.shift = null; // correction in semitones (null while unvoiced)
    this.corrector.reset();
    this.marks = []; // analysis marks still needed: { pos, period, ratio }
    this.nextMark = 0;
    this.prevVoiced = false;
    this.polarity = 1; // which side's peaks (+1 or -1) the marks follow in a voiced stretch
    this.synth = 0; // next synthesis mark (output sample index)
  }

  /** 0..1: how far to move the voice onto the note. */
  setStrength(strength) {
    this.corrector.setStrength(strength);
  }

  /** The note to tune to right now (MIDI), or null to snap to the nearest semitone. */
  setTarget(midi) {
    this.target = Number.isFinite(midi) ? midi : null;
  }

  /** Process one block. output[i] is the corrected input from `delay` samples earlier
   * (the sample just written is index n - 1, so output lags input by exactly `delay`). */
  process(input, output) {
    for (let i = 0; i < input.length; i++) {
      this.input[this.n & MASK] = input[i];
      this.n++;
      const o = this.n - 1 - this.delay;
      const j = o & MASK;
      if (!this.enabled) {
        // Pass the voice straight through, with the same delay so switching doesn't jump.
        output[i] = o < 0 ? 0 : this.input[j];
        this.out[j] = this.weight[j] = 0;
        this.marks = [];
        this.nextMark = this.synth = this.n;
        this.prevVoiced = false;
        this.shift = null;
        this.corrector.reset();
        this.lastClear = 0;
        this.sinceClear = Infinity;
        continue;
      }
      if (this.n % this.options.hop === 0 && this.n >= this.options.window) this.detect();
      this.makeMarks();
      this.placeGrains();
      if (o < 0) {
        output[i] = 0;
        continue;
      }
      const w = this.weight[j];
      output[i] = this.out[j] / Math.max(w, 0.3); // the floor stops a gap between grains blowing up
      this.out[j] = 0;
      this.weight[j] = 0;
    }
  }

  detect() {
    const { window } = this.options;
    for (let i = 0; i < window; i++) this.frame[i] = this.input[(this.n - window + i) & MASK];
    const { minClarity, weakClarity, minFrequency, maxFrequency } = this.options;
    let f = 0;
    this.sinceClear += 1;
    if (rms(this.frame) >= this.options.minVolume) {
      const [freq, clarity] = this.detector.findPitch(this.frame, this.sampleRate);
      if (freq >= minFrequency && freq <= maxFrequency) {
        if (clarity >= minClarity) {
          f = freq;
          this.lastClear = freq;
          this.sinceClear = 0;
        } else if (clarity >= weakClarity && this.lastClear && this.sinceClear <= this.fillHops) {
          // A dropout mid-note: keep tuning, held to the last clear pitch.
          f = Math.abs(Math.log2(freq / this.lastClear)) <= 1.5 / 12 ? freq : this.lastClear;
        }
      }
    }
    this.freq = f;
    this.shift = this.corrector.next(f ? frequencyToMidi(f) : null, this.target);
  }

  /** Lay analysis marks one pitch period apart (snapped to waveform peaks) up to the newest audio. */
  makeMarks() {
    while (true) {
      const voiced = this.freq > 0;
      const period = voiced ? this.sampleRate / this.freq : this.unvoicedPeriod;
      let pos = this.nextMark;
      if (voiced && this.prevVoiced) {
        if (pos + period / 4 >= this.n) return; // need audio past the mark to find the peak
        const lo = Math.round(pos - period / 4);
        const hi = Math.round(pos + period / 4);
        const p = this.polarity;
        let best = Math.round(pos);
        for (let i = lo; i <= hi; i++) if (p * this.input[i & MASK] > p * this.input[best & MASK]) best = i;
        pos = best;
      } else if (voiced) {
        // A voiced stretch starts: follow peaks of the sign of the biggest one in the next
        // period, so marks don't hop between + and - peaks (see psola in autotune.js).
        if (pos >= this.n) return;
        let big = pos;
        // Look a period ahead, or as far as has arrived, so a low voice doesn't stall the output.
        for (let i = pos; i < Math.min(pos + period, this.n); i++) if (Math.abs(this.input[i & MASK]) > Math.abs(this.input[big & MASK])) big = i;
        this.polarity = this.input[big & MASK] < 0 ? -1 : 1;
      } else if (pos >= this.n) return;
      const ratio = voiced && this.shift !== null ? 2 ** (this.shift / 12) : 1;
      this.marks.push({ pos, period, ratio });
      this.prevVoiced = voiced;
      this.nextMark = Math.max(pos + 1, Math.round(pos + period));
    }
  }

  /** Copy grains from the nearest analysis mark to each synthesis mark, at the corrected period. */
  placeGrains() {
    const marks = this.marks;
    while (marks.length) {
      // Choose the nearest analysis mark; wait until one past the synthesis point exists.
      while (marks.length > 1 && Math.abs(marks[1].pos - this.synth) <= Math.abs(marks[0].pos - this.synth)) marks.shift();
      const m = marks[0];
      if (marks.length === 1 && m.pos < this.synth) return;
      // The pulse's real length when the next mark is known (see psola in autotune.js), so the
      // voice's natural cycle-to-cycle variation survives; otherwise the detected period.
      let half = Math.max(1, Math.min(this.maxHalf, Math.round(Math.max(m.period, m.period / m.ratio))));
      // Wait for the next mark while there's time; place the grain anyway before output needs it.
      if (this.options.natural && marks.length === 1 && this.synth - half > this.n - this.delay + 1) return;
      const length = this.options.natural && marks.length > 1 ? marks[1].pos - m.pos : m.period;
      const step = length / m.ratio;
      half = Math.max(1, Math.min(this.maxHalf, Math.round(Math.max(m.period, step))));
      if (m.pos + half > this.n || this.synth + half > this.n) return; // grain not fully recorded yet
      const at = Math.round(this.synth);
      for (let j = -half; j <= half; j++) {
        const src = m.pos + j;
        if (src < 0 || at + j < 0) continue;
        const w = 0.5 + 0.5 * Math.cos((Math.PI * j) / half);
        this.out[(at + j) & MASK] += this.input[src & MASK] * w;
        this.weight[(at + j) & MASK] += w;
      }
      this.synth += Math.max(1, step);
    }
  }
}
