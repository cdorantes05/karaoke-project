import { test } from "node:test";
import assert from "node:assert/strict";
import { PitchDetector } from "pitchy";
import {
  frequencyToMidi,
  midiToFrequency,
  midiToNoteName,
  describePitch,
  centsBetween,
} from "../src/pitch/notes.js";
import { analyseFrame, DEFAULTS } from "../src/pitch/tracker.js";

const SAMPLE_RATE = 48000;
const SIZE = DEFAULTS.fftSize;

/** Synthesize a voice-like tone: fundamental plus decaying harmonics. */
function tone(frequency, { amplitude = 0.3, harmonics = 1 } = {}) {
  const buf = new Float32Array(SIZE);
  for (let i = 0; i < SIZE; i++) {
    let v = 0;
    for (let h = 1; h <= harmonics; h++) {
      v += Math.sin((2 * Math.PI * frequency * h * i) / SAMPLE_RATE) / h;
    }
    buf[i] = amplitude * v;
  }
  return buf;
}

test("frequency <-> MIDI round-trips", () => {
  assert.equal(frequencyToMidi(440), 69);
  assert.ok(Math.abs(frequencyToMidi(261.6256) - 60) < 1e-4);
  assert.ok(Math.abs(midiToFrequency(60) - 261.6256) < 1e-3);
});

test("note names include octave", () => {
  assert.equal(midiToNoteName(69), "A4");
  assert.equal(midiToNoteName(60), "C4");
  assert.equal(midiToNoteName(61), "C#4");
  assert.equal(midiToNoteName(59), "B3");
  assert.equal(midiToNoteName(40), "E2");
});

test("describePitch reports cents sharp and flat", () => {
  const sharp = describePitch(440 * 2 ** (20 / 1200));
  assert.equal(sharp.name, "A4");
  assert.ok(Math.abs(sharp.cents - 20) < 1e-6);

  const flat = describePitch(440 * 2 ** (-30 / 1200));
  assert.equal(flat.name, "A4");
  assert.ok(Math.abs(flat.cents + 30) < 1e-6);

  // 60 cents sharp of A4 is closer to A#4 (40 cents flat).
  const next = describePitch(440 * 2 ** (60 / 1200));
  assert.equal(next.name, "A#4");
  assert.ok(Math.abs(next.cents + 40) < 1e-6);

  assert.ok(Math.abs(centsBetween(440, 880) - 1200) < 1e-9);
});

test("detects pure and harmonic-rich tones across the vocal range within 5 cents", () => {
  const detector = PitchDetector.forFloat32Array(SIZE);
  for (const f of [82.41, 110, 196, 261.63, 440, 659.25, 987.77]) {
    for (const harmonics of [1, 6]) {
      const r = analyseFrame(detector, tone(f, { harmonics }), SAMPLE_RATE);
      assert.ok(r.voiced, `${f} Hz (h=${harmonics}) should be voiced, clarity ${r.clarity}`);
      const err = centsBetween(f, r.rawFrequency);
      assert.ok(Math.abs(err) < 5, `${f} Hz (h=${harmonics}) off by ${err.toFixed(2)}¢`);
    }
  }
});

test("silence and noise are not voiced", () => {
  const detector = PitchDetector.forFloat32Array(SIZE);
  assert.equal(analyseFrame(detector, new Float32Array(SIZE), SAMPLE_RATE).voiced, false);
  assert.equal(analyseFrame(detector, tone(440, { amplitude: 0.001 }), SAMPLE_RATE).voiced, false);

  let seed = 1;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const noise = Float32Array.from({ length: SIZE }, () => 0.3 * rand());
  assert.equal(analyseFrame(detector, noise, SAMPLE_RATE).voiced, false);
});
