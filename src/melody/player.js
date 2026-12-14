// Plays a song's reference melody (as a synth) and/or its audio stems, all on one
// AudioContext clock so the synth and the recording stay exactly in sync.

import { parseMelody, applyLyrics } from "./melody.js";
import { midiToFrequency } from "../pitch/notes.js";

export async function loadSongIndex() {
  const res = await fetch("/songs/index.json");
  if (!res.ok) throw new Error(`couldn't load song list (${res.status})`);
  return res.json();
}

export async function loadMelody(songId) {
  const res = await fetch(`/songs/${songId}/melody.json`);
  if (!res.ok) throw new Error(`couldn't load ${songId}/melody.json (${res.status})`);
  const melody = parseMelody(await res.json());
  const lyrics = await loadLyrics(songId);
  return lyrics ? applyLyrics(melody, lyrics) : melody;
}

/** Optional lyrics.json (gitignored, made by tools/extract/align_lyrics.py). null when absent. */
async function loadLyrics(songId) {
  try {
    const res = await fetch(`/songs/${songId}/lyrics.json`);
    if (!res.ok) return null;
    return await res.json(); // the dev server answers missing files with index.html, which fails here
  } catch {
    return null;
  }
}

export class ReferencePlayer {
  constructor(onTick) {
    this.onTick = onTick; // (songTime, playing) => void, every animation frame while playing
    this.context = null;
    this.melody = null;
    this.songId = null;
    this.buffers = {}; // stem name -> AudioBuffer
    this.nodes = [];
    this.rafId = null;
    this.startedAt = 0; // context time when song time `from` played
    this.from = 0;
    this.playing = false;
  }

  ensureContext() {
    if (!this.context) {
      this.context = new AudioContext();
      if (this.sinkId) this.context.setSinkId?.(this.sinkId).catch(() => {});
    }
    return this.context;
  }

  /** Play through this output device ("" = system default), where the browser supports it. */
  async setOutput(sinkId) {
    this.sinkId = sinkId;
    if (this.context?.setSinkId) await this.context.setSinkId(sinkId);
  }

  async load(songId) {
    this.stop();
    this.songId = songId;
    this.melody = await loadMelody(songId);
    this.buffers = {};
    return this.melody;
  }

  /** Stems the melody says exist (e.g. original, instrumental, vocals). */
  get stems() {
    return Object.keys(this.melody?.audio ?? {});
  }

  async loadStem(stem) {
    if (this.buffers[stem]) return this.buffers[stem];
    const file = this.melody.audio[stem];
    const res = await fetch(`/songs/${this.songId}/${file}`);
    if (!res.ok) throw new Error(`${file} not found. Audio files aren't in git; re-run the extraction or copy it in.`);
    const buffer = await this.ensureContext().decodeAudioData(await res.arrayBuffer());
    this.buffers[stem] = buffer;
    return buffer;
  }

  /** Song time in seconds (0 at the start of the audio). */
  get time() {
    if (!this.playing) return this.from;
    return this.from + (this.context.currentTime - this.startedAt);
  }

  get duration() {
    const audioLength = Math.max(0, ...Object.values(this.buffers).map((b) => b.duration));
    return Math.max(this.melody?.duration ?? 0, audioLength);
  }

  /** stem: name of an audio stem or null; synth: play the melody notes as tones;
   * extras: more layers on top, as [{ stem | buffer, volume, pan?, gate? }]: a stem by name (e.g. the
   * backing vocals) or a ready AudioBuffer, panned -1 (left) to 1 (right), and gated by
   * gate = { curve, step, at }: a gain curve, one value per `step` seconds from song time `at`. */
  async play({ from = 0, stem = null, synth = true, synthVolume = 0.25, stemVolume = 1, extras = [] } = {}) {
    this.stop();
    const ctx = this.ensureContext();
    await ctx.resume();
    const layers = [...(stem ? [{ stem, volume: stemVolume }] : []), ...extras];
    const buffers = await Promise.all(layers.map((l) => l.buffer ?? this.loadStem(l.stem)));

    const lead = 0.1; // schedule slightly ahead so the first note isn't clipped
    this.startedAt = ctx.currentTime + lead;
    this.from = from;

    layers.forEach((layer, i) => {
      const buffer = buffers[i];
      if (from >= buffer.duration) return;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const volume = ctx.createGain();
      volume.gain.value = layer.volume;
      let out = src.connect(volume);
      if (layer.gate) out = out.connect(this.gateNode(layer.gate, from));
      if (layer.pan) {
        const pan = ctx.createStereoPanner();
        pan.pan.value = layer.pan;
        out = out.connect(pan);
        this.nodes.push(pan);
      }
      out.connect(ctx.destination);
      this.nodes.push(volume);
      src.start(this.startedAt, from);
      this.nodes.push(src);
    });

    if (synth) {
      const master = ctx.createGain();
      master.gain.value = synthVolume;
      master.connect(ctx.destination);
      this.nodes.push(master);
      for (const note of this.melody.notes) {
        if (note.end <= from) continue;
        const start = this.startedAt + Math.max(0, note.start - from);
        const end = this.startedAt + (note.end - from);
        const osc = ctx.createOscillator();
        osc.type = "triangle";
        osc.frequency.value = midiToFrequency(note.midi);
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, start);
        env.gain.linearRampToValueAtTime(1, start + 0.02);
        env.gain.setValueAtTime(1, Math.max(start + 0.02, end - 0.04));
        env.gain.linearRampToValueAtTime(0, end);
        osc.connect(env).connect(master);
        osc.start(start);
        osc.stop(end + 0.01);
        this.nodes.push(osc);
      }
    }

    this.playing = true;
    const tick = () => {
      if (!this.playing) return;
      const t = this.time;
      if (t >= this.duration + 0.5) {
        this.stop();
        this.from = 0;
        this.onTick(this.duration, false);
        return;
      }
      this.onTick(t, true);
      this.rafId = requestAnimationFrame(tick);
    };
    tick();
  }

  /** A gain node that follows gate.curve in song time, for a run starting at song time `from`. */
  gateNode({ curve, step, at = 0 }, from) {
    const node = this.context.createGain();
    // Curve value i is for song time at + i*step, which plays at startedAt + (that - from).
    const first = Math.max(0, Math.ceil((from - at) / step));
    const rest = curve.subarray(first);
    node.gain.value = 0;
    if (rest.length >= 2) node.gain.setValueCurveAtTime(rest, this.startedAt + at + first * step - from, (rest.length - 1) * step);
    this.nodes.push(node);
    return node;
  }

  stop() {
    if (this.playing) this.from = this.time;
    this.playing = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    for (const node of this.nodes) {
      try {
        if (node.stop) node.stop();
        node.disconnect();
      } catch {
        // already stopped
      }
    }
    this.nodes = [];
  }
}
