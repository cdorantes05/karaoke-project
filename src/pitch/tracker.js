// Live pitch tracking from the microphone (or a test tone) using the Web Audio API
// and pitchy's McLeod Pitch Method detector.

import { PitchDetector } from "pitchy";
import { describePitch, frequencyToMidi, midiToFrequency } from "./notes.js";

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
  constructor(onFrame, options = {}) {
    this.onFrame = onFrame;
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
  }

  get running() {
    return this.context !== null;
  }

  /** source: "mic" or "tone". toneFrequency only applies to "tone". */
  async start({ source = "mic", toneFrequency = 440 } = {}) {
    await this.stop();
    this.context = new AudioContext();
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = this.options.fftSize;
    const recordTap = this.context.createMediaStreamDestination();
    this.recordStream = recordTap.stream;

    if (source === "mic") {
      // Browser voice processing distorts pitch; turn it off for detection.
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      // Not connected to the speakers, to avoid feedback.
      const mic = this.context.createMediaStreamSource(this.stream);
      this.inputLabel = this.stream.getAudioTracks()[0]?.label || "microphone";
      mic.connect(this.analyser);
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
      gain.connect(this.context.destination);
      this.oscillator.start();
    }

    this.buffer = new Float32Array(this.analyser.fftSize);
    this.detector = PitchDetector.forFloat32Array(this.analyser.fftSize);
    this.recent = [];
    this.loop();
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
    this.oscillator?.stop();
    this.oscillator = null;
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
