import { test } from "node:test";
import assert from "node:assert/strict";
import { VOCAL_STYLES, DEFAULT_STYLE, styleSettings, saturationCurve, tailSeconds, createStudioVoice, compressorMakeup } from "../src/pitch/voicefx.js";

/** A stand-in AudioContext that records what is created and how it's wired. */
function fakeContext() {
  const nodes = [];
  const param = (value = 0) => ({ value });
  const node = (kind, extra = {}) => {
    const n = { kind, out: [], connect(dest) { n.out.push(dest); return dest; }, disconnect() { n.out = []; }, ...extra };
    nodes.push(n);
    return n;
  };
  const ctx = {
    sampleRate: 48000,
    nodes,
    createGain: () => node("gain", { gain: param(1) }),
    createBiquadFilter: () => node("filter", { type: "", frequency: param(), gain: param(), Q: param(1) }),
    createDynamicsCompressor: () =>
      node("compressor", { threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() }),
    createWaveShaper: () => node("shaper", { curve: null, oversample: "none" }),
    createDelay: () => node("delay", { delayTime: param() }),
    createConvolver: () => node("convolver", { buffer: null }),
    createBuffer: (channels, length) => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return { getChannelData: (c) => data[c] };
    },
  };
  return ctx;
}

/** Every path from `from` to `to` as a list of nodes (the delay feedback loop is skipped). */
function paths(from, to, seen = new Set()) {
  if (from === to) return [[to]];
  if (seen.has(from)) return [];
  const next = new Set(seen).add(from);
  return from.out.flatMap((n) => paths(n, to, next).map((p) => [from, ...p]));
}

test("every style has settings Web Audio accepts", () => {
  for (const [name, s] of Object.entries(VOCAL_STYLES)) {
    for (const comp of [s.comp1, s.comp2].filter(Boolean)) {
      assert.ok(comp.threshold >= -100 && comp.threshold <= 0, `${name} threshold`);
      assert.ok(comp.ratio >= 1 && comp.ratio <= 20, `${name} ratio`);
      assert.ok(comp.knee >= 0 && comp.knee <= 40, `${name} knee`);
      assert.ok(comp.attack >= 0 && comp.attack <= 1, `${name} attack`);
      assert.ok(comp.release >= 0 && comp.release <= 1, `${name} release`);
    }
    assert.ok(s.reverb.wet > 0 && s.reverb.wet < 0.5, `${name} reverb wet`);
    if (s.delay) assert.ok(s.delay.feedback < 1 && s.delay.time <= 2, `${name} delay`);
    assert.equal(typeof s.label, "string");
  }
});

test("no single compressor is set up to do the heavy lifting alone", () => {
  // Strong compression is split into a fast stage and a gentler leveling stage.
  for (const [name, s] of Object.entries(VOCAL_STYLES)) {
    if (s.comp1.ratio >= 4) assert.ok(s.comp2, `${name} should use two compressors`);
    if (s.comp2) assert.ok(s.comp2.ratio < s.comp1.ratio && s.comp2.attack > s.comp1.attack, `${name} second stage gentler`);
  }
});

test("compressor make-up gain matches what Chrome's DynamicsCompressorNode adds", () => {
  // Measured in Chrome: gain on a -60 dB tone (below threshold), in dB.
  const measured = [
    [{ threshold: -30, ratio: 4, knee: 6 }, 12.35],
    [{ threshold: -24, ratio: 4, knee: 6 }, 9.65],
    [{ threshold: -18, ratio: 2, knee: 12 }, 3.51],
    [{ threshold: -26, ratio: 6, knee: 4 }, 12.23],
    [{ threshold: -22, ratio: 3, knee: 12 }, 6.4],
    [{ threshold: -28, ratio: 2.5, knee: 12 }, 7.87],
    [{ threshold: -34, ratio: 3, knee: 6 }, 12.53],
  ];
  for (const [settings, db] of measured) {
    assert.ok(Math.abs(20 * Math.log10(compressorMakeup(settings)) - db) < 0.05, JSON.stringify(settings));
  }
  assert.ok(Math.abs(20 * Math.log10(compressorMakeup({ threshold: -24, ratio: 4, knee: 0 })) - 10.8) < 1e-9);
});

test("unknown style names fall back to the default", () => {
  assert.equal(styleSettings("nope"), VOCAL_STYLES[DEFAULT_STYLE]);
  assert.equal(styleSettings("rap"), VOCAL_STYLES.rap);
});

test("saturation curves keep silence silent, full scale at full scale, and never fold back", () => {
  for (const mode of ["soft", "tape"]) {
    const curve = saturationCurve(4, mode, 2049);
    assert.ok(Math.abs(curve[1024]) < 1e-6, `${mode} centre`);
    assert.ok(Math.max(...curve.map(Math.abs)) <= 1 + 1e-6, `${mode} bounded`);
    for (let i = 1; i < curve.length; i++) assert.ok(curve[i] >= curve[i - 1], `${mode} monotonic`);
  }
  const soft = saturationCurve(4, "soft");
  assert.ok(Math.abs(soft[0] + soft[soft.length - 1]) < 1e-6, "soft is symmetric");
  const tape = saturationCurve(4, "tape");
  assert.ok(Math.abs(tape[0] + tape[tape.length - 1]) > 0.01, "tape leans one way");
  // More drive pushes quiet signals up harder (more squash).
  const quiet = (c) => c[Math.round(1024 + 0.1 * 1024)];
  assert.ok(quiet(saturationCurve(6)) > quiet(saturationCurve(1)));
});

test("the tail covers the reverb and the delay's echoes", () => {
  const pop = VOCAL_STYLES.pop;
  assert.ok(tailSeconds(pop) >= pop.reverb.seconds);
  const longEcho = { ...pop, reverb: { ...pop.reverb, seconds: 0.5 }, delay: { ...pop.delay, time: 0.5, feedback: 0.5 } };
  assert.ok(tailSeconds(longEcho) > 4); // ten repeats to fall 60 dB
  assert.ok(tailSeconds({ ...pop, delay: { ...pop.delay, feedback: 0.999 } }) <= 8); // capped
});

for (const name of Object.keys(VOCAL_STYLES)) {
  test(`${name}: dry voice runs straight through the chain, effects ride on sends`, () => {
    const ctx = fakeContext();
    const s = VOCAL_STYLES[name];
    const { input, output } = createStudioVoice(ctx, s);
    const all = paths(input, output);
    // The echo is a send; the de-esser's short alignment delay is part of the dry path.
    const dry = all.filter((p) => !p.some((n) => n.kind === "convolver" || (n.kind === "delay" && n.delayTime.value === s.delay?.time)));
    assert.ok(dry.length > 0, "a dry path exists");
    for (const p of dry) {
      // Every dry path is compressed, and saturation comes after the compressors.
      const kinds = p.map((n) => n.kind);
      assert.ok(kinds.includes("compressor"));
      if (s.saturation) assert.ok(kinds.lastIndexOf("compressor") < kinds.indexOf("shaper"));
    }
    // Two dry paths with a de-esser (its low and high bands), one without.
    assert.equal(dry.length, s.deEss ? 2 : 1);
    if (s.deEss) {
      const bandComps = dry.map((p) => p.filter((n) => n.kind === "compressor").length);
      assert.deepEqual(bandComps.sort(), [s.comp2 ? 2 : 1, s.comp2 ? 3 : 2]);
    }
    assert.ok(all.some((p) => p.some((n) => n.kind === "convolver")), "reverb send");
    assert.equal(all.some((p) => p.some((n) => n.kind === "delay" && n.delayTime.value === s.delay?.time)), Boolean(s.delay));
    const comps = ctx.nodes.filter((n) => n.kind === "compressor");
    assert.equal(comps.length, 1 + (s.comp2 ? 1 : 0) + (s.deEss ? 1 : 0));
  });
}
