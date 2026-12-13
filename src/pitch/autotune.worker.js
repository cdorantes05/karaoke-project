// Runs pitch correction off the main thread so the page stays responsive (a song-length
// take takes a few seconds). Receives { samples, sampleRate, notes, from, strength }, replies with
// { samples, report } or { error }.

import { autotune } from "./autotune.js";

self.onmessage = (e) => {
  const { samples, sampleRate, notes, from, strength = 1 } = e.data;
  try {
    const result = autotune(samples, sampleRate, notes, from, { strength });
    self.postMessage(result, [result.samples.buffer]);
  } catch (err) {
    self.postMessage({ error: err.message });
  }
};
