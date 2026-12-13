import { test } from "node:test";
import assert from "node:assert/strict";
import { activeLevelDb, harmonyGain } from "../src/melody/mix.js";

const rate = 8000;
const sine = (amp, seconds) => Float32Array.from({ length: rate * seconds }, (_, i) => amp * Math.sin((2 * Math.PI * 440 * i) / rate));

test("activeLevelDb measures the sounding parts and skips silence", () => {
  const tone = sine(0.1, 2); // RMS 0.0707 -> about -23 dB
  const withGaps = new Float32Array(rate * 6);
  withGaps.set(tone, rate * 2); // 2 s of tone in 6 s of silence
  assert.ok(Math.abs(activeLevelDb([tone], rate) + 23) < 0.5);
  assert.ok(Math.abs(activeLevelDb([withGaps], rate) + 23) < 0.5);
  assert.equal(activeLevelDb([new Float32Array(rate * 2)], rate), null);
});

test("harmonyGain lifts quiet backing vocals to just under the music", () => {
  // Backing 12 dB under the music (played at gain 1): needs +12 dB to match it, +9 dB to sit 3 dB under.
  assert.ok(Math.abs(harmonyGain(-32, -20, 1) - 10 ** (12 / 20)) < 1e-9);
  assert.ok(Math.abs(harmonyGain(-32, -20, 1, { belowDb: 3 }) - 10 ** (9 / 20)) < 1e-9);
  // The music's own gain counts: at 0.5 (about -6 dB) the target drops by the same.
  assert.ok(Math.abs(harmonyGain(-32, -20, 0.5) - 10 ** (12 / 20) * 0.5) < 1e-9);
});

test("harmonyGain is clamped and falls back when a level is missing", () => {
  assert.equal(harmonyGain(-80, -10, 1), 6);
  assert.equal(harmonyGain(0, -40, 1), 0.3);
  assert.equal(harmonyGain(null, -20, 1), 0.6);
});
