// Live pitch tracking from the microphone (or a test tone) using the Web Audio API
// and pitchy's McLeod Pitch Method detector.

import { PitchDetector } from "pitchy";
import { describePitch, frequencyToMidi, midiToFrequency } from "./notes.js";
import { createStudioVoice, styleSettings, DEFAULT_STYLE } from "./voicefx.js";

export const DEFAULTS = {
  fftSize: 2048, // ~43 ms window at 48 kHz; resolves down to ~50 Hz
  minVolume: 0.01, // RMS below this is treated as silence
  minClarity: 0.9, // pitchy confidence (0..1); below this the frame is noise/unvoiced
  minFrequency: 60, // ~B1, below a low bass voice
  maxFrequency: 1500, // ~F#6, above a high soprano
  smoothing: 5, // median over this many voiced frames
};

/** Root-mean-square volume of a buffer (0..1). */
export function rms(buffer) {
  let sum = 0;
  for (let i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i];
  return Math.sqrt(sum / buffer.length);
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Analyse one buffer of samples. Returns { volume, clarity, rawFrequency, voiced }.
 * Exported separately so it can be tested without a browser.
 */
export function analyseFrame(detector, buffer, sampleRate, options = DEFAULTS) {
  const volume = rms(buffer);
  if (volume < options.minVolume) {
    return { volume, clarity: 0, rawFrequency: null, voiced: false };
  }
  const [frequency, clarity] = detector.findPitch(buffer, sampleRate);
  const voiced =
    clarity >= options.minClarity &&
    frequency >= options.minFrequency &&
    frequency <= options.maxFrequency;
  return { volume, clarity, rawFrequency: voiced ? frequency : null, voiced };
}

/**
 * PitchTracker: start() opens an audio source and calls onFrame(reading) once per
 * animation frame. reading = { time, volume, clarity, voiced, pitch } where pitch is
 * describePitch(...) of the smoothed frequency, or null when silent/unvoiced.
 */
export class PitchTracker {
  /** options.liveTuneUrl: URL of livetune.worklet.js, needed for setMonitor(). */
  constructor(onFrame, { liveTuneUrl = null, ...options } = {}) {
    this.onFrame = onFrame;
    this.liveTuneUrl = liveTuneUrl;
    this.options = { ...DEFAULTS, ...options };
    this.context = null;
    this.analyser = null;
    this.stream = null;
    this.oscillator = null;
    this.recordStream = null; // MediaStream of the input, for recording a take
    this.filteredStream = null; // echo-cancelled mic stream, when the browser supports it
    this.recordFiltered = false; // true when takes come from the echo-cancelled stream
    this.inputLabel = ""; // name of the input device ("Test tone" for the tone)
    this.rafId = null;
    this.recent = []; // recent voiced readings in MIDI space, for median smoothing
    this.inputNode = null; // the voice (mic or test tone) as an audio node
    this.monitorWanted = false; // "hear yourself in tune" is ticked
    this.monitor = null; // { node, gain } while the live pitch correction is playing
    this.monitorTarget = undefined;
    this.monitorMuted = false;
    this.voiceSettings = styleSettings(DEFAULT_STYLE); // studio-voice preset for the monitor
  }

  get running() {
    return this.context !== null;
  }

  /** source: "mic" or "tone". toneFrequency only applies to "tone"; deviceId picks the mic
   * (from enumerateDevices; empty for the system default). */
  async start({ source = "mic", toneFrequency = 440, deviceId = "" } = {}) {
    await this.stop();
    this.context = new AudioContext();
    await this.applyOutput();
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = this.options.fftSize;
    const recordTap = this.context.createMediaStreamDestination();
    this.recordStream = recordTap.stream;

    if (source === "mic") {
      // Browser voice processing distorts pitch; turn it off for detection.
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(deviceId ? { deviceId: { ideal: deviceId } } : {}), // ideal: falls back if it's unplugged
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      // Not connected to the speakers, to avoid feedback.
      const mic = this.context.createMediaStreamSource(this.stream);
      this.inputLabel = this.stream.getAudioTracks()[0]?.label || "microphone";
      mic.connect(this.analyser);
      this.inputNode = mic;
      this.recordStream = await this.openFilteredStream(this.stream);
      this.recordFiltered = this.recordStream !== null;
      if (!this.recordStream) {
        mic.connect(recordTap);
        this.recordStream = recordTap.stream;
      }
    } else {
      this.inputLabel = "Test tone";
      this.oscillator = this.context.createOscillator();
      this.oscillator.type = "sine";
      this.oscillator.frequency.value = toneFrequency;
      const gain = this.context.createGain();
      gain.gain.value = 0.15;
      this.oscillator.connect(gain);
      gain.connect(this.analyser);
      gain.connect(recordTap);
      this.inputNode = gain;
      this.toneDirect = gain; // heard directly unless the live correction is playing it instead
      gain.connect(this.context.destination);
      this.oscillator.start();
    }

    this.buffer = new Float32Array(this.analyser.fftSize);
    this.detector = PitchDetector.forFloat32Array(this.analyser.fftSize);
    this.recent = [];
    if (this.monitorWanted) await this.startMonitor();
    this.loop();
  }

  /**
   * Hear yourself in tune: play the voice back through the speakers/headphones with live
   * pitch correction and studio vocal effects (~25 ms behind). Remembered across stop/start. Headphones only, or
   * the speakers feed back into the mic.
   */
  async setMonitor(on) {
    this.monitorWanted = on;
    if (on) await this.startMonitor();
    else this.stopMonitor();
  }

  async startMonitor() {
    if (this.monitor || !this.context) return;
    const context = this.context;
    await context.audioWorklet.addModule(this.liveTuneUrl);
    if (this.context !== context || this.monitor || !this.monitorWanted) return; // stopped meanwhile
    const node = new AudioWorkletNode(context, "live-tune", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    const gain = context.createGain();
    gain.gain.value = this.monitorMuted ? 0 : 1;
    const studio = createStudioVoice(context, this.voiceSettings); // EQ, compression, reverb: a studio vocal
    this.inputNode.connect(node);
    node.connect(studio.input);
    studio.output.connect(gain);
    gain.connect(context.destination);
    this.toneDirect?.disconnect(context.destination); // hear the tuned tone, not both
    this.monitor = { node, gain, studio };
    this.monitorTarget = undefined;
    node.port.postMessage({ strength: this.tuneStrength ?? 0.7 });
  }

  stopMonitor() {
    if (!this.monitor) return;
    this.monitor.node.port.close();
    this.monitor.node.disconnect();
    this.monitor.studio.output.disconnect();
    this.monitor.gain.disconnect();
    this.monitor = null;
    if (this.toneDirect && this.context) this.toneDirect.connect(this.context.destination);
  }

  /** Send the live voice (and the test tone) to this output device ("" = system default).
   * Needs AudioContext.setSinkId (Chrome and Edge); elsewhere it stays on the default output. */
  async setOutput(sinkId) {
    this.sinkId = sinkId;
    await this.applyOutput();
  }

  async applyOutput() {
    if (this.context?.setSinkId && (this.sinkId ?? "") !== (this.context.sinkId ?? "")) await this.context.setSinkId(this.sinkId ?? "");
  }

  /** Switch the monitor's studio-voice preset; swaps the effects in place if it's playing. */
  setVoiceSettings(settings) {
    this.voiceSettings = settings;
    if (!this.monitor) return;
    const { node, gain, studio: old } = this.monitor;
    const studio = createStudioVoice(this.context, settings);
    node.disconnect(old.input);
    old.output.disconnect();
    node.connect(studio.input);
    studio.output.connect(gain);
    this.monitor.studio = studio;
  }

  /** 0..1: how far the live monitor moves the voice onto the note. */
  setTuneStrength(strength) {
    this.tuneStrength = strength;
    this.monitor?.node.port.postMessage({ strength });
  }

  /** The song's note right now (MIDI), or null between notes (then it snaps to the nearest semitone). */
  setMonitorTarget(midi) {
    if (!this.monitor || midi === this.monitorTarget) return;
    this.monitorTarget = midi;
    this.monitor.node.port.postMessage({ target: midi });
  }

  /** Silence the live voice (e.g. while listening back to a take) without tearing it down. */
  setMonitorMuted(muted) {
    if (muted === this.monitorMuted) return;
    this.monitorMuted = muted;
    if (this.monitor) this.monitor.gain.gain.setTargetAtTime(muted ? 0 : 1, this.context.currentTime, 0.02);
  }

  /**
   * A second track from the same mic with the browser's echo cancellation on, for recording
   * only: it removes the song playing from this page's speakers so a take is just the voice.
   * Returns null (record the raw mic instead) when the browser can't give two tracks different
   * processing, since echo cancellation on the detection track would distort the pitch.
   */
  async openFilteredStream(rawStream) {
    const [rawTrack] = rawStream.getAudioTracks();
    const { deviceId } = rawTrack.getSettings();
    let filtered;
    try {
      filtered = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
        },
      });
    } catch {
      return null;
    }
    const [track] = filtered.getAudioTracks();
    const separate = track?.getSettings().echoCancellation === true && rawTrack.getSettings().echoCancellation === false;
    if (!separate) {
      filtered.getTracks().forEach((t) => t.stop());
      return null;
    }
    this.filteredStream = filtered;
    return filtered;
  }

  setToneFrequency(frequency) {
    if (this.oscillator) {
      this.oscillator.frequency.setTargetAtTime(frequency, this.context.currentTime, 0.02);
    }
  }

  loop = () => {
    if (!this.context) return;
    this.analyser.getFloatTimeDomainData(this.buffer);
    const frame = analyseFrame(this.detector, this.buffer, this.context.sampleRate, this.options);

    let pitch = null;
    if (frame.voiced) {
      this.recent.push(frequencyToMidi(frame.rawFrequency));
      if (this.recent.length > this.options.smoothing) this.recent.shift();
      pitch = describePitch(midiToFrequency(median(this.recent)));
    } else {
      this.recent = []; // don't smear a new note into the previous one
    }

    this.onFrame({ time: this.context.currentTime, ...frame, pitch });
    this.rafId = requestAnimationFrame(this.loop);
  };

  async stop() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.stopMonitor();
    this.oscillator?.stop();
    this.oscillator = null;
    this.toneDirect = null;
    this.inputNode = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.filteredStream?.getTracks().forEach((t) => t.stop());
    this.filteredStream = null;
    this.recordStream = null;
    this.recordFiltered = false;
    this.inputLabel = "";
    if (this.context) await this.context.close();
    this.context = null;
  }
}
