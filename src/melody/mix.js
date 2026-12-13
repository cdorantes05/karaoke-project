// Levels for mixing stems under a take. Separated stems come out at very different loudness
// (backing vocals are often 10-15 dB under the instrumental), so fixed volumes bury some of them.

const WINDOW_SECONDS = 0.5;
const SILENCE_DB = -50; // windows quieter than this are gaps (e.g. verses with no harmonies)

/**
 * How loud a stem is while it's actually sounding, in dB: the 75th percentile of 0.5 s window
 * levels, ignoring near-silent windows. null when it's silent throughout.
 * channels: Float32Array[] (an AudioBuffer's channel data).
 */
export function activeLevelDb(channels, sampleRate) {
  const size = Math.max(1, Math.round(WINDOW_SECONDS * sampleRate));
  const step = 4; // every 4th sample is plenty for a loudness estimate
  const levels = [];
  for (let start = 0; start + size <= channels[0].length; start += size) {
    let sum = 0;
    let count = 0;
    for (const ch of channels) {
      for (let i = start; i < start + size; i += step) {
        sum += ch[i] * ch[i];
        count++;
      }
    }
    const db = 10 * Math.log10(sum / count + 1e-12);
    if (db > SILENCE_DB) levels.push(db);
  }
  if (!levels.length) return null;
  levels.sort((a, b) => a - b);
  return levels[Math.floor(0.75 * (levels.length - 1))];
}

/**
 * Gain for the backing vocals so they sit `belowDb` under the music they're played with
 * (default 0: level with it, as in the original mix).
 * musicDb/musicGain: the music's active level and the gain it plays at. Clamped so a near-empty
 * backing stem (mostly bleed) isn't blown up.
 */
export function harmonyGain(backingDb, musicDb, musicGain, { belowDb = 0, min = 0.3, max = 6 } = {}) {
  if (backingDb === null || musicDb === null) return 0.6;
  const target = musicDb + 20 * Math.log10(musicGain) - belowDb;
  const gain = 10 ** ((target - backingDb) / 20);
  return Math.min(max, Math.max(min, gain));
}
