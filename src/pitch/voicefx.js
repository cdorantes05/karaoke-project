// "Studio voice": the vocal processing a recording engineer puts on a singer, built from
// Web Audio nodes, rendered offline into the pitch-corrected take. Works with AudioContext and OfflineAudioContext.
//
// Signal order follows a standard mixing chain:
//
//   voice -> high-pass -> cutting EQ (problem frequencies) -> de-esser (tames "s" sounds)
//         -> compressor 1 (fast, catches peaks) -> compressor 2 (slow, evens out phrases)
//         -> boosting EQ (warmth, presence, air) -> saturation (character) -> make-up gain
//         -> dry out
//         -> reverb send: pre-delay -> reverb -> tone -> wet out
//         -> delay send:  delay (with filtered feedback) -> wet out
//
// Reverb and delay are sends, mixed in beside the dry voice, never in line with it.
// Each style below is a preset for that chain.

const peaking = (frequency, gain, Q = 1) => ({ type: "peaking", frequency, gain, Q });
const highShelf = (frequency, gain) => ({ type: "highshelf", frequency, gain });

/**
 * Presets. Compressor values use Web Audio's units: threshold and knee in dB, attack and
 * release in seconds. Saturation drive and make-up are in dB. Times are in seconds. Make-up
 * brings a normal singing level back to about where it went in (-14 dB RMS).
 */
export const VOCAL_STYLES = {
  pop: {
    label: "Pop: bright, clean, present",
    highPass: 80,
    cuts: [peaking(250, -3), peaking(4000, -2, 1.5)],
    deEss: { frequency: 6500, threshold: -30, ratio: 4 },
    comp1: { threshold: -24, knee: 6, ratio: 4, attack: 0.005, release: 0.06 },
    comp2: { threshold: -18, knee: 12, ratio: 2, attack: 0.03, release: 0.25 },
    boosts: [peaking(100, 2, 0.9), peaking(5000, 2), highShelf(12000, 2)],
    saturation: { drive: 2, mode: "soft" },
    makeup: 10,
    reverb: { seconds: 2.2, preDelay: 0.04, wet: 0.2, tone: 9000 },
    delay: { time: 0.36, feedback: 0.25, wet: 0.12, tone: 4000 }, // a dotted eighth at 125 bpm
  },
  rap: {
    label: "Rap: aggressive, up front",
    highPass: 100,
    cuts: [peaking(300, -2, 1.2)],
    deEss: { frequency: 6000, threshold: -32, ratio: 6 },
    comp1: { threshold: -26, knee: 4, ratio: 6, attack: 0.003, release: 0.04 },
    comp2: { threshold: -18, knee: 10, ratio: 3, attack: 0.03, release: 0.2 },
    boosts: [peaking(200, 2), peaking(5000, 3)],
    saturation: { drive: 5, mode: "soft" },
    makeup: 8,
    reverb: { seconds: 1, preDelay: 0.01, wet: 0.1, tone: 7000 }, // short, plate-like
    delay: { time: 0.12, feedback: 0, wet: 0.1, tone: 5000 }, // one slap-back repeat
  },
  rnb: {
    label: "R&B: smooth and lush",
    highPass: 80,
    cuts: [peaking(300, -2)],
    deEss: { frequency: 7000, threshold: -30, ratio: 4 },
    comp1: { threshold: -24, knee: 8, ratio: 3, attack: 0.008, release: 0.1 },
    comp2: { threshold: -20, knee: 12, ratio: 2, attack: 0.04, release: 0.3 },
    boosts: [peaking(120, 1.5, 0.9), peaking(3000, 1.5, 0.8), highShelf(11000, 3)],
    saturation: { drive: 1.5, mode: "tape" },
    makeup: 10,
    reverb: { seconds: 3, preDelay: 0.05, wet: 0.25, tone: 8000 },
    delay: { time: 0.5, feedback: 0.3, wet: 0.1, tone: 3500 },
  },
  indie: {
    label: "Indie / lo-fi: warm, a little distant",
    highPass: 70,
    cuts: [],
    deEss: null,
    comp1: { threshold: -22, knee: 12, ratio: 3, attack: 0.03, release: 0.08 },
    comp2: null,
    boosts: [highShelf(8000, -1)], // slightly dull on purpose
    saturation: { drive: 4, mode: "tape" },
    makeup: 8,
    reverb: { seconds: 2.8, preDelay: 0.02, wet: 0.28, tone: 5000 }, // dark, roomy
    delay: null,
  },
  intimate: {
    label: "Intimate: breathy, barely processed",
    highPass: 90,
    cuts: [peaking(250, -2)],
    deEss: { frequency: 6500, threshold: -34, ratio: 3 },
    comp1: { threshold: -28, knee: 12, ratio: 2.5, attack: 0.01, release: 0.12 },
    comp2: null,
    boosts: [highShelf(10000, 2.5)],
    saturation: null,
    makeup: 13,
    reverb: { seconds: 1.4, preDelay: 0.02, wet: 0.1, tone: 7000 },
    delay: null,
  },
};

export const DEFAULT_STYLE = "pop";

/** The preset for a style name, falling back to the default for unknown names. */
export function styleSettings(name) {
  return VOCAL_STYLES[name] ?? VOCAL_STYLES[DEFAULT_STYLE];
}

const dbToGain = (db) => 10 ** (db / 20);

/**
 * Transfer curve for the saturator (a WaveShaper maps -1..1 onto this table). "soft" is a
 * symmetric tanh soft clip; "tape" leans one way for the warmer, even-harmonic sound of tape.
 * Both pass silence through as silence and map full scale to full scale.
 */
export function saturationCurve(drive, mode = "soft", size = 2049) {
  const g = dbToGain(drive);
  const bias = mode === "tape" ? 0.15 : 0;
  const shape = (x) => Math.tanh(g * (x + bias)) - Math.tanh(g * bias);
  const scale = Math.max(Math.abs(shape(1)), Math.abs(shape(-1)));
  const curve = new Float32Array(size);
  for (let i = 0; i < size; i++) curve[i] = shape((i / (size - 1)) * 2 - 1) / scale;
  return curve;
}

/** How long the effects keep ringing after the voice stops, so offline renders keep the tail. */
export function tailSeconds(settings) {
  const reverb = settings.reverb.seconds + settings.reverb.preDelay;
  let delay = 0;
  if (settings.delay) {
    const { time, feedback } = settings.delay;
    // Repeats until the echo has dropped by 60 dB.
    const repeats = feedback > 0 ? Math.log(0.001) / Math.log(feedback) : 0;
    delay = time * (1 + repeats);
  }
  return Math.min(8, Math.max(reverb, delay));
}

/** A smooth hall-like impulse response: decaying noise, different in each ear for width. */
function reverbImpulse(ctx, seconds) {
  const length = Math.round(seconds * ctx.sampleRate);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const data = impulse.getChannelData(c);
    let seed = 12345 + c * 999; // fixed noise so every take sounds the same
    for (let i = 0; i < length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const noise = seed / 0x3fffffff - 1;
      const t = i / length;
      data[i] = noise * (1 - t) ** 3 * Math.min(1, i / (0.005 * ctx.sampleRate)); // soft attack, fading tail
    }
  }
  return impulse;
}

function filter(ctx, type, frequency, { gain = 0, Q } = {}) {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = frequency;
  f.gain.value = gain;
  if (Q !== undefined) f.Q.value = Q;
  return f;
}

/**
 * The make-up gain (linear) a DynamicsCompressorNode adds on its own, following the Web Audio
 * spec's compression curve: a soft knee of the form T + (1 - e^(-k(x-T)))/k, steepness k chosen
 * so the knee's slope meets 1/ratio, then the ratio above the knee; make-up = (1/curve(1))^0.6.
 */
export function compressorMakeup({ threshold, knee, ratio }) {
  const lin = (db) => 10 ** (db / 20);
  const dB = (x) => 20 * Math.log10(x);
  const T = lin(threshold);
  const kneeEnd = lin(threshold + knee);
  const kneeCurve = (x, k) => T + (1 - Math.exp(-k * (x - T))) / k;
  const slopeDb = (x, k) => (x * Math.exp(-k * (x - T))) / kneeCurve(x, k); // d(dB out)/d(dB in)
  let full; // the curve's output for a full-scale input
  if (knee <= 0) {
    full = lin(threshold + (0 - threshold) / ratio);
  } else {
    // Slope at the knee's end falls as k grows; find k where it equals 1/ratio.
    let lo = 1e-6, hi = 1e4;
    for (let i = 0; i < 100; i++) {
      const mid = Math.sqrt(lo * hi);
      if (slopeDb(kneeEnd, mid) > 1 / ratio) lo = mid;
      else hi = mid;
    }
    const k = Math.sqrt(lo * hi);
    full = lin(dB(kneeCurve(kneeEnd, k)) + (0 - (threshold + knee)) / ratio);
  }
  return (1 / full) ** 0.6;
}

/**
 * A compressor that only turns loud parts down. The node's automatic make-up gain is undone
 * right after it, so stacking stages (or compressing one band) doesn't lift quiet sound too;
 * each style sets its make-up gain once, at the end of the chain.
 */
/** Web Audio's DynamicsCompressorNode looks ahead this far, so whatever goes through one comes out this much later. */
const COMPRESSOR_LOOKAHEAD = 0.006;

function compressor(ctx, settings) {
  const comp = ctx.createDynamicsCompressor();
  for (const [key, value] of Object.entries(settings)) comp[key].value = value;
  const undo = ctx.createGain();
  undo.gain.value = 1 / compressorMakeup(settings);
  comp.connect(undo);
  return { input: comp, output: undo };
}

/** Chain nodes in series; returns { input, output }. */
function series(nodes) {
  for (let i = 1; i < nodes.length; i++) nodes[i - 1].connect(nodes[i]);
  return { input: nodes[0], output: nodes[nodes.length - 1] };
}

/**
 * Split-band de-esser. Web Audio's compressor can't be keyed from another signal, so the
 * voice is split at the crossover: everything below passes untouched, and only the band
 * above (where "s" and "t" sounds live) is compressed. Linkwitz-Riley filters (two
 * Butterworth stages per side) sum back to a flat response when nothing is being reduced.
 */
function deEsser(ctx, { frequency, threshold, ratio }) {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const lr = (type) => series([filter(ctx, type, frequency, { Q: Math.SQRT1_2 }), filter(ctx, type, frequency, { Q: Math.SQRT1_2 })]);
  const low = lr("lowpass");
  const high = lr("highpass");
  const comp = compressor(ctx, { threshold, ratio, knee: 6, attack: 0.001, release: 0.05 });
  // The compressor delays the high band; hold the low band back as long so the two still line up.
  const align = ctx.createDelay(0.05);
  align.delayTime.value = COMPRESSOR_LOOKAHEAD;
  input.connect(low.input);
  low.output.connect(align);
  align.connect(output);
  input.connect(high.input);
  high.output.connect(comp.input);
  comp.output.connect(output);
  return { input, output };
}

/** Build the chain. Returns { input, output } nodes to connect between voice and speakers. */
export function createStudioVoice(ctx, settings = styleSettings(DEFAULT_STYLE)) {
  const input = ctx.createGain();
  const output = ctx.createGain();

  // Each stage is a node, or an { input, output } block wired up inside (the de-esser).
  const stages = [input, filter(ctx, "highpass", settings.highPass)];
  for (const cut of settings.cuts) stages.push(filter(ctx, cut.type, cut.frequency, cut));
  if (settings.deEss) stages.push(deEsser(ctx, settings.deEss));
  stages.push(compressor(ctx, settings.comp1));
  if (settings.comp2) stages.push(compressor(ctx, settings.comp2));
  for (const boost of settings.boosts) stages.push(filter(ctx, boost.type, boost.frequency, boost));
  if (settings.saturation) {
    const shaper = ctx.createWaveShaper();
    shaper.curve = saturationCurve(settings.saturation.drive, settings.saturation.mode);
    shaper.oversample = "4x"; // keeps the added harmonics from folding back as aliasing
    stages.push(shaper);
  }
  const makeup = ctx.createGain();
  makeup.gain.value = dbToGain(settings.makeup);
  stages.push(makeup);
  for (let i = 1; i < stages.length; i++) {
    const from = stages[i - 1].output ?? stages[i - 1];
    from.connect(stages[i].input ?? stages[i]);
  }
  makeup.connect(output);

  // Reverb send.
  const { reverb } = settings;
  const preDelay = ctx.createDelay(1);
  preDelay.delayTime.value = reverb.preDelay;
  const room = ctx.createConvolver();
  room.buffer = reverbImpulse(ctx, reverb.seconds);
  const reverbWet = ctx.createGain();
  reverbWet.gain.value = reverb.wet;
  makeup.connect(preDelay);
  series([preDelay, room, filter(ctx, "lowpass", reverb.tone), reverbWet]).output.connect(output);

  // Delay send: each repeat goes back through a low-pass so the echoes soften as they fade.
  if (settings.delay) {
    const { time, feedback, wet, tone } = settings.delay;
    const echo = ctx.createDelay(2);
    echo.delayTime.value = time;
    const darken = filter(ctx, "lowpass", tone);
    const loop = ctx.createGain();
    loop.gain.value = feedback;
    const delayWet = ctx.createGain();
    delayWet.gain.value = wet;
    makeup.connect(echo);
    echo.connect(darken);
    darken.connect(delayWet).connect(output);
    darken.connect(loop).connect(echo);
  }

  return { input, output };
}

/**
 * Render mono samples through the studio voice offline. Returns [left, right] with the
 * effects' tail, peak-normalised so the take plays at a steady level next to the music.
 */
export async function renderStudioVoice(samples, sampleRate, settings = styleSettings(DEFAULT_STYLE)) {
  const tail = Math.round(tailSeconds(settings) * sampleRate);
  // The chain's compressors delay the voice; render that much longer and cut it off the front so
  // the studio voice lines up with the music exactly where the raw take does.
  const lag = await chainLatency(sampleRate, settings);
  const ctx = new OfflineAudioContext(2, samples.length + tail + lag, sampleRate);
  const buffer = ctx.createBuffer(1, samples.length, sampleRate);
  buffer.copyToChannel(samples, 0);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const chain = createStudioVoice(ctx, settings);
  src.connect(chain.input);
  chain.output.connect(ctx.destination);
  src.start();
  const rendered = await ctx.startRendering();
  const channels = [rendered.getChannelData(0).subarray(lag), rendered.getChannelData(1).subarray(lag)];
  let peak = 0;
  for (const ch of channels) for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]));
  const gain = peak > 0 ? Math.min(4, 0.89 / peak) : 1;
  for (const ch of channels) for (let i = 0; i < ch.length; i++) ch[i] *= gain;
  return channels;
}

/** Where a sound first reaches `fraction` of its peak (sample index; 0 if silent). */
export function onsetIndex(samples, fraction = 0.1) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  if (peak === 0) return 0;
  for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]) >= fraction * peak) return i;
  return 0;
}

/**
 * How many samples late the chain puts the voice: a short sung-like tone (220 Hz with its
 * harmonics, sharp start) is rendered through it and its start compared with the original's.
 * Measured rather than added up so it holds in any browser and for any style.
 */
async function chainLatency(sampleRate, settings) {
  const start = Math.round(0.05 * sampleRate);
  const probe = new Float32Array(Math.round(0.25 * sampleRate));
  for (let i = start; i < probe.length; i++) {
    const t = (i - start) / sampleRate;
    let v = 0;
    for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * 220 * h * t) / h;
    probe[i] = 0.3 * v * Math.min(1, (i - start) / (0.001 * sampleRate));
  }
  const ctx = new OfflineAudioContext(1, probe.length, sampleRate);
  const buffer = ctx.createBuffer(1, probe.length, sampleRate);
  buffer.copyToChannel(probe, 0);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const chain = createStudioVoice(ctx, { ...settings, reverb: { ...settings.reverb, wet: 0 }, delay: null });
  src.connect(chain.input);
  chain.output.connect(ctx.destination);
  src.start();
  const out = (await ctx.startRendering()).getChannelData(0);
  return Math.max(0, onsetIndex(out) - onsetIndex(probe));
}
