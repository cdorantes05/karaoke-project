// AudioWorklet that runs LiveTuner on the audio thread: mic in, pitch-corrected voice out,
// ~25 ms later. The page sends { target: midi | null } as the song moves from note to note
// { enabled: bool } to switch correction on or off, and { strength: 0..1 } for how far
// onto the note to move the voice.

import { LiveTuner } from "./livetune.js";

class LiveTuneProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.tuner = new LiveTuner(sampleRate);
    this.silence = new Float32Array(128);
    this.port.onmessage = (e) => {
      if ("target" in e.data) this.tuner.setTarget(e.data.target);
      if ("enabled" in e.data) this.tuner.enabled = e.data.enabled;
      if ("strength" in e.data) this.tuner.setStrength(e.data.strength);
    };
  }

  process(inputs, outputs) {
    const out = outputs[0];
    const input = inputs[0]?.[0] ?? this.silence.subarray(0, out[0].length);
    this.tuner.process(input, out[0]);
    for (let c = 1; c < out.length; c++) out[c].set(out[0]);
    return true;
  }
}

registerProcessor("live-tune", LiveTuneProcessor);
