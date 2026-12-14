// Makes the detuned vocal doubles off the main thread (a song-length vocal takes a few seconds).
// Receives { samples, sampleRate, cents }, replies with { up, down } or { error }.

import { detunePair } from "./autotune.js";

self.onmessage = (e) => {
  const { samples, sampleRate, cents } = e.data;
  try {
    const { up, down } = detunePair(samples, sampleRate, cents);
    self.postMessage({ up, down }, [up.buffer, down.buffer]);
  } catch (err) {
    self.postMessage({ error: err.message });
  }
};
