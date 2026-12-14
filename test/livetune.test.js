import { test } from "node:test";
import assert from "node:assert/strict";
import { LiveTuner } from "../src/pitch/livetune.js";
import { trackPitch } from "../src/pitch/autotune.js";
import { frequencyToMidi, midiToFrequency } from "../src/pitch/notes.js";

const SR = 48000;

function voice(seconds, freq) {
  const out = new Float32Array(Math.round(seconds * SR));
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    phase += (2 * Math.PI * freq(i / SR)) / SR;
    out[i] = 0.3 * (Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.25 * Math.sin(3 * phase));
  }
  return out;
}

/** Stream samples through a tuner in 128-sample blocks, as an AudioWorklet does. */
function stream(tuner, samples, targetAt = () => null) {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i += 128) {
    tuner.setTarget(targetAt(i / SR));
    const block = samples.subarray(i, i + 128);
    tuner.process(block, out.subarray(i, i + block.length));
  }
  return out;
}

function medianMidi(samples, t0, t1) {
  const freqs = trackPitch(samples, SR);
  const vals = [];
  for (let k = 0; k < freqs.length; k++) {
    const t = (k * 256 + 1024) / SR;
    if (t >= t0 && t < t1 && freqs[k]) vals.push(frequencyToMidi(freqs[k]));
  }
  vals.sort((a, b) => a - b);
  return vals[vals.length >> 1];
}

test("a flat note comes out on the target, about 25 ms later", () => {
  const tuner = new LiveTuner(SR);
  const out = stream(tuner, voice(1, () => midiToFrequency(68.4)), () => 69);
  assert.equal(tuner.delay, 1200);
  assert.ok(Math.abs(medianMidi(out, 0.2, 0.9) - 69) < 0.1, `got ${medianMidi(out, 0.2, 0.9)}`);
});

test("following the song: a wrong note, then the next target", () => {
  const sung = voice(2, (t) => midiToFrequency(t < 1 ? 62 : 65));
  const out = stream(new LiveTuner(SR), sung, (t) => (t < 1 ? 60 : 67));
  assert.ok(Math.abs(medianMidi(out, 0.2, 0.9) - 60) < 0.1);
  assert.ok(Math.abs(medianMidi(out, 1.2, 1.9) - 67) < 0.1);
});

test("with no target it snaps to the nearest semitone, in a low voice too", () => {
  const out = stream(new LiveTuner(SR), voice(1, () => midiToFrequency(45.3))); // A2, 30 cents sharp
  assert.ok(Math.abs(medianMidi(out, 0.2, 0.9) - 45) < 0.1);
});

test("turned off, the voice passes through unchanged (just delayed)", () => {
  const tuner = new LiveTuner(SR);
  tuner.enabled = false;
  const sung = voice(0.5, () => 300);
  const out = stream(tuner, sung, () => 60);
  for (let i = 4000; i < sung.length; i += 997) assert.ok(Math.abs(out[i] - sung[i - tuner.delay]) < 1e-4);
});

test("silence in, silence out", () => {
  const out = stream(new LiveTuner(SR), new Float32Array(SR / 2));
  assert.ok(out.every((v) => v === 0));
});

test("keeps up with real time with room to spare", () => {
  const sung = voice(3, (t) => midiToFrequency(60 + Math.sin(t * 5)));
  const start = performance.now();
  stream(new LiveTuner(SR), sung, () => 60);
  const seconds = (performance.now() - start) / 1000;
  assert.ok(seconds < 0.5, `3 s of audio took ${seconds.toFixed(2)} s`);
});

test("with nothing to correct, the live voice is an exact (delayed) copy, natural unevenness kept", () => {
  const sung = voice(1, (t) => 200 * (1 + 0.015 * Math.sin(2 * Math.PI * 37 * t) + 0.01 * Math.sin(2 * Math.PI * 91 * t + 1)));
  const tuner = new LiveTuner(SR);
  tuner.corrector.next = (midi) => (midi === null ? null : 0); // correction engaged, but by nothing
  const out = stream(tuner, sung);
  let e = 0;
  let s = 0;
  for (let i = tuner.delay; i < sung.length; i++) {
    e += (out[i] - sung[i - tuner.delay]) ** 2;
    s += sung[i - tuner.delay] ** 2;
  }
  const snr = 10 * Math.log10(s / Math.max(e, 1e-30));
  assert.ok(snr > 60, `SNR ${snr} dB`);
});

test("live strength moves the voice partway, and can change while singing", () => {
  const tuner = new LiveTuner(SR, { strength: 0.5 });
  const sung = voice(2, () => midiToFrequency(68.4)); // 60 cents flat
  const out = new Float32Array(sung.length);
  for (let i = 0; i < sung.length; i += 128) {
    if (i === SR) tuner.setStrength(1); // slider moved to 100% one second in
    tuner.setTarget(69);
    const block = sung.subarray(i, i + 128);
    tuner.process(block, out.subarray(i, i + block.length));
  }
  const first = medianMidi(out, 0.2, 0.9);
  const second = medianMidi(out, 1.2, 1.9);
  assert.ok(Math.abs(first - 68.7) < 0.08, `at 50%: got ${first}`);
  assert.ok(Math.abs(second - 69) < 0.08, `at 100%: got ${second}`);
});

test("a noisy moment mid-note keeps being tuned", () => {
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const sung = voice(1.2, () => 215); // a flat A3
  for (let i = Math.round(0.5 * SR); i < Math.round(0.58 * SR); i++) sung[i] += 0.21 * rnd(); // a breathy, strained moment
  /** Stream it, noting at each block whether the tuner had a pitch during the noise. */
  const run = (options) => {
    const tuner = new LiveTuner(SR, options);
    const out = new Float32Array(sung.length);
    let tracked = 0;
    let blocks = 0;
    for (let i = 0; i < sung.length; i += 128) {
      tuner.setTarget(57);
      const block = sung.subarray(i, i + 128);
      tuner.process(block, out.subarray(i, i + block.length));
      const t = (i + 128) / SR - 1024 / SR; // centre of the latest analysis window
      if (t > 0.52 && t < 0.56) {
        blocks += 1;
        if (tuner.freq > 0) tracked += 1;
      }
    }
    return { out, tracked, blocks };
  };
  const off = run({ fillGap: 0 });
  assert.ok(off.tracked < off.blocks, "without holding, the noisy frames drop out");
  const on = run();
  assert.equal(on.tracked, on.blocks, "held through the noise");
  const tuned = medianMidi(on.out, 0.545, 0.585); // the noisy moment, 25 ms later
  assert.ok(Math.abs(tuned - 57) < 0.15, `noisy moment tuned onto A3, got ${tuned}`);
});
