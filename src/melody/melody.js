// The reference melody for a song: the notes the studio singer sang, with timing.
// Pure functions only (no browser APIs) so they can be unit-tested in Node.
//
// melody.json format (version 1):
// {
//   "version": 1,
//   "title": "Twinkle, Twinkle, Little Star",
//   "artist": "Traditional",
//   "source": "hand-written" | "midi" | "audio-extraction",
//   "audio": { "original": "original.mp3", "instrumental": "instrumental.mp3" },  // optional, relative to the song folder
//   "offset": 0,            // seconds added to every note time to line up with the audio
//   "notes": [ { "start": 2.4, "end": 2.95, "midi": 60, "lyric": "Twin-", "newLine": true }, ... ],
//            // lyric ending in "-" joins the next syllable ("Twin-" + "kle" = "Twinkle")
//   "contour": { "hop": 0.01, "midi": [60.02, 60.1, null, ...] }   // optional: the studio singer's exact
//                                                                    // pitch every `hop` seconds (null = silent);
//                                                                    // keeps slides and vibrato that notes lose
// }
// Times are in seconds from the start of the audio; midi may be fractional only in the contour.

export const MELODY_VERSION = 1;

/** Validate and normalise parsed melody.json. Throws an Error naming the first problem. */
export function parseMelody(data) {
  if (!data || typeof data !== "object") throw new Error("melody must be an object");
  if (data.version !== MELODY_VERSION) throw new Error(`unsupported melody version: ${data.version}`);
  if (!Array.isArray(data.notes) || data.notes.length === 0) throw new Error("melody has no notes");

  const offset = Number(data.offset ?? 0);
  if (!Number.isFinite(offset)) throw new Error("offset must be a number");

  const notes = data.notes.map((n, i) => {
    const { start, end, midi } = n;
    if (![start, end, midi].every(Number.isFinite)) throw new Error(`note ${i} needs numeric start, end and midi`);
    if (end <= start) throw new Error(`note ${i} ends before it starts (${start}–${end})`);
    if (midi < 0 || midi > 127) throw new Error(`note ${i} midi ${midi} out of range`);
    return {
      start: start + offset,
      end: end + offset,
      midi,
      lyric: typeof n.lyric === "string" ? n.lyric : "",
      newLine: Boolean(n.newLine),
    };
  });
  notes.sort((a, b) => a.start - b.start);
  for (let i = 1; i < notes.length; i++) {
    if (notes[i].start < notes[i - 1].end - 1e-6) {
      throw new Error(`notes ${i - 1} and ${i} overlap; the melody must be one note at a time`);
    }
  }

  let contour = null;
  if (data.contour) {
    const { hop, midi } = data.contour;
    if (!(hop > 0) || !Array.isArray(midi)) throw new Error("contour needs hop > 0 and a midi array");
    contour = { hop, start: offset, midi: midi.map((m) => (Number.isFinite(m) ? m : null)) };
  }

  return {
    title: String(data.title ?? "Untitled"),
    artist: String(data.artist ?? ""),
    source: String(data.source ?? "unknown"),
    audio: data.audio ?? {},
    notes,
    contour,
    duration: notes[notes.length - 1].end,
    range: {
      low: Math.min(...notes.map((n) => n.midi)),
      high: Math.max(...notes.map((n) => n.midi)),
    },
  };
}

/** Index of the note sounding at time t, or -1 if none (binary search). */
export function noteIndexAt(melody, t) {
  const { notes } = melody;
  let lo = 0;
  let hi = notes.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t < notes[mid].start) hi = mid - 1;
    else if (t >= notes[mid].end) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/** The note sounding at time t, or null. */
export function noteAt(melody, t) {
  const i = noteIndexAt(melody, t);
  return i === -1 ? null : melody.notes[i];
}

/** The studio singer's exact pitch (fractional MIDI) at time t from the contour, or null. */
export function contourAt(melody, t) {
  if (!melody.contour) return null;
  const { hop, start, midi } = melody.contour;
  const i = Math.round((t - start) / hop);
  return i >= 0 && i < midi.length ? midi[i] : null;
}

/**
 * Put timed syllables from lyrics.json onto the melody's notes, replacing any lyrics there.
 * lyrics.json: { "version": 1, "syllables": [ { "t": 12.4, "end": 12.7, "text": "Hel-", "newLine": true }, ... ] }
 * Times are in audio seconds (the same clock as the stems), so the melody's offset is not added.
 * Each syllable goes on the note sounding at its start, else the closest note; syllables that
 * land on the same note are joined. A new line never merges into the previous line's note.
 */
export function applyLyrics(melody, lyrics) {
  const syllables = lyrics?.syllables;
  if (!Array.isArray(syllables)) throw new Error("lyrics.json needs a syllables array");
  const notes = melody.notes.map((n) => ({ ...n, lyric: "", newLine: false }));
  if (notes.length === 0) return { ...melody, notes };

  let last = -1; // index of the note the previous syllable went on; lyrics never move backwards
  for (const s of syllables) {
    if (!Number.isFinite(s.t) || typeof s.text !== "string" || !s.text) continue;
    let i = closestNote(notes, s.t);
    if (i < last) i = last;
    if (s.newLine && i === last && notes[i].lyric && i + 1 < notes.length) i += 1;
    const note = notes[i];
    if (!note.lyric) note.lyric = s.text;
    else if (note.lyric.endsWith("-")) note.lyric = note.lyric.slice(0, -1) + s.text;
    else note.lyric = `${note.lyric} ${s.text}`;
    if (s.newLine) note.newLine = true;
    last = i;
  }
  return { ...melody, notes };
}

function closestNote(notes, t) {
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    // A syllable in a gap usually belongs to the next note (the pitch settles after the
    // consonant), so distance to an upcoming note counts half.
    const dist = t < n.start ? (n.start - t) / 2 : t > n.end ? t - n.end : 0;
    if (dist < bestDist) {
      best = i;
      bestDist = dist;
    }
    if (n.start > t + 2 * bestDist) break; // notes are sorted; nothing later can be closer
  }
  return best;
}

/** Group notes into lyric lines (split where newLine is set). */
export function lyricLines(melody) {
  const lines = [];
  melody.notes.forEach((note, index) => {
    if (note.newLine || lines.length === 0) lines.push({ start: note.start, end: note.end, notes: [] });
    const line = lines[lines.length - 1];
    line.notes.push({ ...note, index });
    line.end = note.end;
  });
  return lines.filter((l) => l.notes.some((n) => n.lyric));
}

/**
 * Turn possibly-overlapping notes (e.g. from a MIDI track with chords) into a
 * one-note-at-a-time melody: at any instant keep the highest note, which is
 * usually the sung line. Input/output notes: { start, end, midi, lyric? }.
 */
export function toMonophonic(notes, { minDuration = 0.05 } = {}) {
  const valid = notes.filter((n) => n.end > n.start);
  const times = [...new Set(valid.flatMap((n) => [n.start, n.end]))].sort((a, b) => a - b);
  const out = [];
  let lastSource = null;
  for (let i = 0; i < times.length - 1; i++) {
    const t0 = times[i];
    const t1 = times[i + 1];
    let best = null;
    for (const n of valid) {
      if (n.start <= t0 && n.end >= t1 && (!best || n.midi > best.midi || (n.midi === best.midi && n.start < best.start))) {
        best = n;
      }
    }
    if (!best) {
      lastSource = null;
      continue;
    }
    const prev = out[out.length - 1];
    if (best === lastSource && prev.end === t0) {
      prev.end = t1;
    } else {
      out.push({ ...best, start: t0, end: t1, lyric: t0 === best.start ? (best.lyric ?? "") : "" });
    }
    lastSource = best;
  }
  return out.filter((n) => n.end - n.start >= minDuration);
}
