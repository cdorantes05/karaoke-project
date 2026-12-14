// What the end-of-song results screen shows: how each lyric line went, the singer's
// sharp/flat tendency, their score history per song, and the request for the AI coach.
// Pure functions only (storage is passed in) so they can be unit-tested in Node.

import { HIT_THRESHOLD } from "./score.js";

/** A line needs this share of its sung time heard to be judged (so a line sung after a seek isn't). */
const LINE_COVERAGE = 0.5;
/** How many recent runs the history keeps per song (the best is kept separately). */
export const HISTORY_LENGTH = 10;

/** The words of a lyric line, joining "Twin-" + "kle" into "Twinkle". */
export function lineText(line) {
  let text = "";
  for (const n of line.notes) {
    if (!n.lyric) continue;
    const joins = n.lyric.endsWith("-");
    text += (joins ? n.lyric.slice(0, -1) : n.lyric) + (joins ? "" : " ");
  }
  return text.trim();
}

/**
 * Accuracy 0..1 of each lyric line that was sung along to, weighted by note length.
 * keeper: a ScoreKeeper; lines: lyricLines(melody). Returns [{ text, start, accuracy }].
 */
export function lineAccuracies(keeper, lines) {
  const out = [];
  for (const line of lines) {
    let heard = 0;
    let total = 0;
    let weighted = 0;
    for (const n of line.notes) {
      const length = n.end - n.start;
      total += length;
      const accuracy = keeper.noteAccuracy(n.index);
      if (accuracy === null) continue;
      heard += length;
      weighted += accuracy * length;
    }
    if (total > 0 && heard / total >= LINE_COVERAGE) out.push({ text: lineText(line), start: line.start, accuracy: weighted / heard });
  }
  return out;
}

/** The best and worst sung lines ({ text, accuracy } or null). Worst is null when it isn't worse than the best. */
export function bestAndWorst(lineScores) {
  if (!lineScores.length) return { best: null, worst: null };
  let best = lineScores[0];
  let worst = lineScores[0];
  for (const l of lineScores) {
    if (l.accuracy > best.accuracy) best = l;
    if (l.accuracy < worst.accuracy) worst = l;
  }
  return { best, worst: worst.accuracy < best.accuracy ? worst : null };
}

/** Everything the results screen needs from one run through a song. */
export function summarizeRun(keeper, lines) {
  const s = keeper.summary();
  const { best, worst } = bestAndWorst(lineAccuracies(keeper, lines));
  return { ...s, bestLine: best, worstLine: worst };
}

/**
 * Score history per song, kept in a Storage-like object (getItem/setItem), e.g. localStorage.
 * Each song keeps its best run and its last HISTORY_LENGTH runs, newest first.
 */
export class ScoreHistory {
  constructor(storage, key = "karaokeScores") {
    this.storage = storage;
    this.key = key;
  }

  /** { [songId]: { best: run | null, runs: run[] } } where run = { score, notesHit, notesTotal, date } */
  all() {
    try {
      const data = JSON.parse(this.storage?.getItem(this.key) ?? "{}");
      return data && typeof data === "object" && !Array.isArray(data) ? data : {};
    } catch {
      return {}; // damaged or missing: start over rather than break the results screen
    }
  }

  get(songId) {
    const entry = this.all()[songId];
    return { best: entry?.best ?? null, runs: Array.isArray(entry?.runs) ? entry.runs : [] };
  }

  /** songId -> best score, for the song list. */
  bests() {
    const out = {};
    for (const [id, entry] of Object.entries(this.all())) if (Number.isFinite(entry?.best?.score)) out[id] = entry.best.score;
    return out;
  }

  /**
   * Save a finished run. Returns { previousBest, isNewBest, runs } where previousBest is the
   * best score before this run (null on a first try) and runs are the earlier runs, newest first.
   */
  record(songId, { score, notesHit, notesTotal }, date = new Date()) {
    const data = this.all();
    const { best, runs } = this.get(songId);
    const run = { score, notesHit, notesTotal, date: date.toISOString() };
    const isNewBest = !best || score > best.score;
    data[songId] = { best: isNewBest ? run : best, runs: [run, ...runs].slice(0, HISTORY_LENGTH) };
    try {
      this.storage?.setItem(this.key, JSON.stringify(data));
    } catch {
      // storage full or blocked (private mode): the results still show, just not saved
    }
    return { previousBest: best?.score ?? null, isNewBest: isNewBest && best !== null, runs };
  }
}

/** What the browser sends the coach: only numbers and lyric lines, nothing personal. */
export function coachRequest(run, melody) {
  const line = (l) => (l ? { text: l.text, accuracy: Math.round(l.accuracy * 100) } : null);
  return {
    title: melody.title ?? "",
    artist: melody.artist ?? "",
    score: run.score,
    notesHit: run.notesHit,
    notesAttempted: run.notesAttempted,
    notesTotal: run.notesTotal,
    hitThreshold: Math.round(HIT_THRESHOLD * 100),
    tendencyCents: run.tendency === null ? null : Math.round(run.tendency),
    bestLine: line(run.bestLine),
    worstLine: line(run.worstLine),
  };
}

const clip = (s, n) => String(s ?? "").slice(0, n);
const num = (v) => (Number.isFinite(v) ? v : null);

/** The prompt for the coach, built on the server from a (checked) coachRequest. */
export function coachPrompt(req) {
  const tendency = num(req.tendencyCents);
  const lineInfo = (label, l) => (l && l.text ? `${label}: "${clip(l.text, 120)}" (${num(l.accuracy) ?? "?"}% accurate)` : null);
  const facts = [
    `Song: "${clip(req.title, 100)}"${req.artist ? ` by ${clip(req.artist, 100)}` : ""}`,
    `Score: ${num(req.score) ?? "?"}% (duration-weighted pitch accuracy; within 25 cents of the note counts fully, within 50 cents half)`,
    `Notes hit: ${num(req.notesHit) ?? "?"} of the ${num(req.notesAttempted) ?? "?"} sung along to (song has ${num(req.notesTotal) ?? "?"})`,
    tendency === null ? "Sharp/flat tendency: not enough near-misses to tell" : `Average offset on near-miss notes: ${tendency > 0 ? "+" : ""}${tendency} cents (${tendency > 0 ? "sharp" : tendency < 0 ? "flat" : "centred"})`,
    lineInfo("Best line", req.bestLine),
    lineInfo("Hardest line", req.worstLine),
  ].filter(Boolean);
  // Keep the size of any pitch advice honest: 100 cents is a semitone, and a 15-cent drift is small.
  const scale = "For scale: 100 cents is one semitone (a half step); a drift under 30 cents is slight and calls for a small adjustment, not a different note.";
  return [
    "You are a warm, encouraging vocal coach in a karaoke app. A singer just finished a song. Here is how their pitch measured:",
    "",
    ...facts.map((f) => `- ${f}`),
    scale,
    "",
    "Write 2 or 3 short sentences of coaching for them: one specific thing that went well, and one concrete, practical tip for next time (tied to the hardest line or the sharp/flat tendency where it applies). Speak to the singer as \"you\". Plain text only, no lists, headings or emoji, under 70 words.",
  ].join("\n");
}
