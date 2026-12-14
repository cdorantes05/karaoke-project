import { test } from "node:test";
import assert from "node:assert/strict";
import { autotune, trackPitch, fillDropouts, targetNoteAt, correctedMidi, Corrector, psola } from "../src/pitch/autotune.js";
import { frequencyToMidi, midiToFrequency } from "../src/pitch/notes.js";
import { AUTOTUNE_DEFAULTS as DEFAULTS } from "../src/pitch/autotune.js";

const SR = 48000;

/** Voice-like tone following freq(t), with harmonics, as a Float32Array. */
function voice(seconds, freq) {
  const out = new Float32Array(Math.round(seconds * SR));
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    phase += (2 * Math.PI * freq(i / SR)) / SR;
    out[i] = 0.3 * (Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.25 * Math.sin(3 * phase));
  }
  return out;
}

/** Median sung MIDI between t0 and t1 seconds. */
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

test("targetNoteAt finds the note, snaps to near ones, and is null in gaps", () => {
  const notes = [
    { start: 1, end: 2, midi: 60 },
    { start: 3, end: 4, midi: 64 },
  ];
  assert.equal(targetNoteAt(notes, 1.5), 60);
  assert.equal(targetNoteAt(notes, 2.1), 60); // sung a bit late
  assert.equal(targetNoteAt(notes, 2.9), 64); // came in early
  assert.equal(targetNoteAt(notes, 2.5), null);
  assert.equal(targetNoteAt(notes, 0), null);
});

test("correctedMidi keeps the singer's octave", () => {
  assert.equal(correctedMidi(61.4, 60), 60);
  assert.equal(correctedMidi(49, 60), 48); // an octave down stays an octave down
  assert.equal(correctedMidi(65.6, null), 66); // no target: nearest semitone
});

test("a flat note is pulled up onto the target", () => {
  const sung = voice(1.5, () => midiToFrequency(69 - 0.7)); // 70 cents flat of A4
  const notes = [{ start: 0, end: 1.5, midi: 69 }];
  const { samples } = autotune(sung, SR, notes, 0);
  assert.ok(Math.abs(medianMidi(sung, 0.3, 1.2) - 68.3) < 0.05);
  assert.ok(Math.abs(medianMidi(samples, 0.3, 1.2) - 69) < 0.1, `got ${medianMidi(samples, 0.3, 1.2)}`);
});

test("a wrong note is moved to the right one, and the next note too", () => {
  // Sings D4 then F4; the song wants C4 then G4.
  const sung = voice(2, (t) => midiToFrequency(t < 1 ? 62 : 65));
  const notes = [
    { start: 0, end: 1, midi: 60 },
    { start: 1, end: 2, midi: 67 },
  ];
  const { samples } = autotune(sung, SR, notes, 0);
  assert.ok(Math.abs(medianMidi(samples, 0.2, 0.9) - 60) < 0.1);
  assert.ok(Math.abs(medianMidi(samples, 1.2, 1.9) - 67) < 0.1);
});

test("the recording's start time lines it up with the song", () => {
  const sung = voice(1, () => midiToFrequency(57.5));
  const notes = [{ start: 10, end: 11, midi: 57 }];
  const { samples } = autotune(sung, SR, notes, 10);
  assert.ok(Math.abs(medianMidi(samples, 0.2, 0.8) - 57) < 0.1);
});

test("silence stays silent and the length is unchanged", () => {
  const quiet = new Float32Array(SR);
  const { samples } = autotune(quiet, SR, [{ start: 0, end: 1, midi: 60 }], 0);
  assert.equal(samples.length, quiet.length);
  assert.ok(samples.every((v) => v === 0));
});

test("encodeWav writes a mono 16-bit header and clipped samples", async () => {
  const { encodeWav } = await import("../src/pitch/autotune.js");
  const wav = new DataView(encodeWav(new Float32Array([0, 1, -1, 2]), 48000));
  assert.equal(wav.byteLength, 44 + 8);
  assert.equal(wav.getUint32(24, true), 48000);
  assert.equal(wav.getInt16(46, true), 32767);
  assert.equal(wav.getInt16(48, true), -32768);
  assert.equal(wav.getInt16(50, true), 32767); // clipped
});

/** Pitch (MIDI) every analysis frame between t0 and t1 seconds. */
function pitchTrace(samples, t0, t1) {
  const freqs = trackPitch(samples, SR);
  const vals = [];
  for (let k = 0; k < freqs.length; k++) {
    const t = (k * 256 + 1024) / SR;
    if (t >= t0 && t < t1 && freqs[k]) vals.push(frequencyToMidi(freqs[k]));
  }
  return vals;
}

test("natural mode keeps vibrato, centred on the note; hard mode flattens it", () => {
  // 40 cents flat of A4 with ±30 cent vibrato at 5.5 Hz
  const sung = voice(2, (t) => midiToFrequency(68.6 + 0.3 * Math.sin(2 * Math.PI * 5.5 * t)));
  const notes = [{ start: 0, end: 2, midi: 69 }];
  const spread = (v) => Math.max(...v) - Math.min(...v);
  const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;

  const natural = pitchTrace(autotune(sung, SR, notes, 0).samples, 0.4, 1.8);
  assert.ok(Math.abs(mean(natural) - 69) < 0.08, `natural centre ${mean(natural)}`);
  assert.ok(spread(natural) > 0.35, `natural vibrato depth ${spread(natural)}`);

  const hard = pitchTrace(autotune(sung, SR, notes, 0, { natural: false }).samples, 0.4, 1.8);
  assert.ok(Math.abs(mean(hard) - 69) < 0.08);
  assert.ok(spread(hard) < spread(natural) / 2, `hard ${spread(hard)} vs natural ${spread(natural)}`);
});

test("encodeWav interleaves stereo", async () => {
  const { encodeWav } = await import("../src/pitch/autotune.js");
  const wav = new DataView(encodeWav([new Float32Array([0.5, 0]), new Float32Array([-0.5, 1])], 44100));
  assert.equal(wav.getUint16(22, true), 2);
  assert.equal(wav.byteLength, 44 + 8);
  assert.equal(wav.getInt16(44, true), Math.trunc(0.5 * 0x7fff));
  assert.equal(wav.getInt16(46, true), -0x4000);
  assert.equal(wav.getInt16(50, true), 32767);
});

/** Run a Corrector over sung(t) with target(t) for `seconds`; returns [{ t, sung, out }]. */
function correct(seconds, sung, target) {
  const step = 256 / SR;
  const c = new Corrector(step);
  const trace = [];
  for (let t = 0; t < seconds; t += step) {
    const s = sung(t);
    const shift = c.next(s, s === null ? null : target(t));
    trace.push({ t, sung: s, out: s === null ? null : s + shift });
  }
  return trace;
}

test("a slide between notes keeps its shape instead of snapping into a step", () => {
  // 30 cents sharp on 60, a 150 ms slide up to 64 (still 30 cents sharp), the song changes note mid-slide.
  const sung = (t) => (t < 1 ? 60.3 : t < 1.15 ? 60.3 + ((t - 1) / 0.15) * 4 : 64.3);
  const trace = correct(1.6, sung, (t) => (t < 1.07 ? 60 : 64));
  const slide = trace.filter((p) => p.t >= 1 && p.t < 1.15);
  const steps = slide.slice(1).map((p, i) => p.out - slide[i].out);
  const sungStep = (4 / 0.15) * (256 / SR);
  assert.ok(Math.max(...steps) < sungStep * 1.5, `biggest jump ${Math.max(...steps)} vs sung ${sungStep}`);
  assert.ok(Math.min(...steps) > 0, "the output never goes backwards during the slide");
  const end = trace.filter((p) => p.t > 1.4);
  assert.ok(Math.abs(end.at(-1).out - 64) < 0.05, `lands on 64, got ${end.at(-1).out}`);
});

test("a short unvoiced gap (a consonant) doesn't restart the correction", () => {
  // Wobbling around 60.4, with a 40 ms gap; after it the correction carries on smoothly.
  const sung = (t) => (t > 0.5 && t < 0.54 ? null : 60.4 + 0.3 * Math.sin(2 * Math.PI * 5 * t));
  const trace = correct(0.8, sung, () => 60);
  const before = trace.filter((p) => p.t < 0.5 && p.out !== null).at(-1);
  const after = trace.find((p) => p.t >= 0.54);
  const shiftBefore = before.out - before.sung;
  const shiftAfter = after.out - after.sung;
  assert.ok(Math.abs(shiftAfter - shiftBefore) < 0.05, `shift ${shiftBefore} -> ${shiftAfter}`);
});

/** A voice whose period wobbles a little from cycle to cycle, as a real one does (too fast for the pitch tracker to follow). */
function jitteryVoice(seconds) {
  return voice(seconds, (t) => 200 * (1 + 0.015 * Math.sin(2 * Math.PI * 37 * t) + 0.01 * Math.sin(2 * Math.PI * 91 * t + 1)));
}

function snrDb(clean, test, offset = 0) {
  let e = 0;
  let s = 0;
  for (let i = offset; i < clean.length; i++) {
    e += (test[i] - clean[i - offset]) ** 2;
    s += clean[i - offset] ** 2;
  }
  return 10 * Math.log10(s / Math.max(e, 1e-30));
}

test("with nothing to correct, the voice passes through untouched (its natural unevenness kept)", () => {
  const sung = jitteryVoice(1);
  const freqs = trackPitch(sung, SR);
  const out = psola(sung, SR, freqs, new Float64Array(freqs.length).fill(1));
  const snr = snrDb(sung, out);
  assert.ok(snr > 60, `SNR ${snr} dB`);
});

test("strength moves a flat note only part of the way (0 leaves it alone)", () => {
  const sung = voice(1.5, () => midiToFrequency(69 - 0.6)); // 60 cents flat
  const notes = [{ start: 0, end: 1.5, midi: 69 }];
  const half = autotune(sung, SR, notes, 0, { strength: 0.5 });
  const none = autotune(sung, SR, notes, 0, { strength: 0 });
  const halfMidi = medianMidi(half.samples, 0.3, 1.2);
  assert.ok(Math.abs(halfMidi - 68.7) < 0.08, `half strength: got ${halfMidi}`);
  assert.ok(Math.abs(half.report.averageCorrection - 30) < 6, `reported ${half.report.averageCorrection}`);
  assert.equal(none.report.averageCorrection, 0);
  assert.ok(Math.abs(medianMidi(none.samples, 0.3, 1.2) - 68.4) < 0.05);
});

test("Corrector.setStrength scales the shift and clamps to 0..1", () => {
  const c = new Corrector(0.005);
  const full = c.next(68.5, 69);
  c.setStrength(0.25);
  assert.ok(Math.abs(c.next(68.5, 69) - full * 0.25) < 0.02);
  c.setStrength(3);
  assert.equal(c.strength, 1);
  c.setStrength(-1);
  assert.equal(c.strength, 0);
  c.setStrength(NaN);
  assert.equal(c.strength, 1);
});

test("fillDropouts fills short gaps' weak frames and leaves the rest unvoiced", () => {
  const freqs = Float64Array.from([200, 200, 0, 0, 0, 200, 0, 0]);
  const weak = Float64Array.from([0, 0, 205, 600, 0, 0, 190, 0]);
  fillDropouts(freqs, weak, 3);
  assert.ok(Math.abs(freqs[2] - 205) < 1e-9, "its own pitch, close to the glide");
  assert.ok(Math.abs(freqs[3] - 200) < 1e-9, "an outlier (an octave slip) is replaced by the glide");
  assert.equal(freqs[4], 0, "no weak pitch: stays unvoiced");
  assert.equal(freqs[6], 0, "no tracked pitch after it: not filled");

  const long = Float64Array.from([200, 0, 0, 0, 0, 200]);
  fillDropouts(long, Float64Array.from([0, 200, 200, 200, 200, 0]), 3);
  assert.deepEqual(Array.from(long), [200, 0, 0, 0, 0, 200], "a gap longer than maxGap is left alone");

  const slide = Float64Array.from([200, 0, 400]);
  fillDropouts(slide, Float64Array.from([0, 360, 0]), 3);
  assert.ok(Math.abs(slide[1] - 200 * Math.SQRT2) < 1e-6, "between two notes the glide is in log frequency");
});

test("a noisy moment mid-note is still tracked and tuned", () => {
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const sung = voice(1.2, () => 215); // a flat A3
  for (let i = Math.round(0.5 * SR); i < Math.round(0.58 * SR); i++) sung[i] += 0.21 * rnd(); // a breathy, strained moment
  const inBurst = (freqs) => freqs.filter((_, k) => Math.abs((k * 256 + 1024) / SR - 0.54) < 0.02);
  const before = inBurst(Array.from(trackPitch(sung, SR, { ...DEFAULTS, fillGap: 0 })));
  assert.ok(before.some((f) => f === 0), "without filling the noisy frames drop out");
  const after = inBurst(Array.from(trackPitch(sung, SR)));
  assert.ok(after.every((f) => Math.abs(f - 215) < 5), `filled near 215 Hz: ${after.map((f) => f.toFixed(0))}`);

  const notes = [{ start: 0, end: 1.2, midi: 57 }];
  const { samples } = autotune(sung, SR, notes, 0);
  const tuned = medianMidi(samples, 0.52, 0.56);
  assert.ok(Math.abs(tuned - 57) < 0.15, `noisy moment tuned onto A3, got ${tuned}`);
});
