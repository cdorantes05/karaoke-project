import { test } from "node:test";
import assert from "node:assert/strict";
import { detunePair, trackPitch } from "../src/pitch/autotune.js";
import { voiceGate } from "../src/melody/mix.js";
import { frequencyToMidi } from "../src/pitch/notes.js";

const SR = 48000;

function voice(seconds, freq) {
  const out = new Float32Array(Math.round(seconds * SR));
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    phase += (2 * Math.PI * freq) / SR;
    out[i] = 0.3 * (Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.25 * Math.sin(3 * phase));
  }
  return out;
}

/** Median pitch in cents (MIDI * 100) over the middle of the clip. */
function medianCents(samples) {
  const freqs = Array.from(trackPitch(samples, SR)).filter(Boolean);
  const mid = freqs.slice(Math.floor(freqs.length * 0.2), Math.floor(freqs.length * 0.8)).map((f) => 100 * frequencyToMidi(f));
  mid.sort((a, b) => a - b);
  return mid[mid.length >> 1];
}

test("detunePair shifts one copy up and one down by the cents asked, keeping the length", () => {
  const src = voice(1, 220);
  const { up, down } = detunePair(src, SR, 8);
  assert.equal(up.length, src.length);
  assert.equal(down.length, src.length);
  const base = medianCents(src);
  assert.ok(Math.abs(medianCents(up) - base - 8) < 2.5, `up by ${medianCents(up) - base}`);
  assert.ok(Math.abs(medianCents(down) - base + 8) < 2.5, `down by ${medianCents(down) - base}`);
});

test("voiceGate opens under singing and closes after it, slowly", () => {
  const take = new Float32Array(SR * 3);
  take.set(voice(1, 220), SR); // singing from 1 s to 2 s
  const curve = voiceGate(take, SR, { step: 0.02 });
  const at = (s) => curve[Math.round(s / 0.02)];
  assert.ok(at(0.5) < 0.01, "shut before the voice");
  assert.ok(at(1.2) > 0.95, "open while singing");
  assert.ok(at(2.1) > 0.4 && at(2.1) < 0.95, "fading out just after");
  assert.ok(at(2.9) < 0.1, "shut well after");
});
