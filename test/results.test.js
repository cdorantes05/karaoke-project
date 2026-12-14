import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMelody, lyricLines } from "../src/melody/melody.js";
import { ScoreKeeper } from "../src/melody/score.js";
import { lineText, lineAccuracies, bestAndWorst, summarizeRun, ScoreHistory, HISTORY_LENGTH, coachRequest, coachPrompt } from "../src/melody/results.js";

const melody = parseMelody({
  version: 1,
  title: "Twinkle",
  artist: "Traditional",
  notes: [
    { start: 1, end: 2, midi: 60, lyric: "Twin-", newLine: true },
    { start: 2, end: 3, midi: 60, lyric: "kle" },
    { start: 4, end: 5, midi: 67, lyric: "Little", newLine: true },
    { start: 5, end: 6, midi: 67, lyric: "star" },
    { start: 7, end: 8, midi: 69, lyric: "How", newLine: true },
  ],
});
const lines = lyricLines(melody);

function sing(keeper, t0, t1, pitch) {
  for (let t = t0; t < t1 - 1e-9; t += 0.01) keeper.add(t, pitch);
}

/** A run: first line on the note, second 40 cents flat (half credit), third not sung. */
function run() {
  const keeper = new ScoreKeeper(melody);
  sing(keeper, 1, 3, 60);
  sing(keeper, 4, 6, 66.6);
  return keeper;
}

/** A Storage stand-in. */
function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
}

test("lineText joins hyphenated syllables", () => {
  assert.equal(lineText(lines[0]), "Twinkle");
  assert.equal(lineText(lines[1]), "Little star");
});

test("lineAccuracies judges only the lines that were sung", () => {
  const acc = lineAccuracies(run(), lines);
  assert.equal(acc.length, 2);
  assert.equal(acc[0].text, "Twinkle");
  assert.ok(acc[0].accuracy > 0.95);
  assert.ok(Math.abs(acc[1].accuracy - 0.5) < 0.05, `${acc[1].accuracy}`);
});

test("bestAndWorst picks distinct lines, and no worst when all are equal", () => {
  const { best, worst } = bestAndWorst(lineAccuracies(run(), lines));
  assert.equal(best.text, "Twinkle");
  assert.equal(worst.text, "Little star");
  assert.deepEqual(bestAndWorst([{ text: "a", accuracy: 1 }]), { best: { text: "a", accuracy: 1 }, worst: null });
  assert.deepEqual(bestAndWorst([]), { best: null, worst: null });
});

test("summarizeRun adds the lines to the score summary", () => {
  const s = summarizeRun(run(), lines);
  assert.equal(s.notesTotal, 5);
  assert.equal(s.notesAttempted, 4);
  assert.ok(s.tendency < -15 && s.tendency > -25, `in tune, then 40 cents flat: ${s.tendency}`);
  assert.equal(s.bestLine.text, "Twinkle");
  assert.equal(s.worstLine.text, "Little star");
});

test("ScoreHistory keeps the best and the last runs, and flags a new best", () => {
  const h = new ScoreHistory(memoryStorage());
  assert.deepEqual(h.get("twinkle"), { best: null, runs: [] });
  const first = h.record("twinkle", { score: 60, notesHit: 3, notesTotal: 5 }, new Date("2026-12-01"));
  assert.deepEqual(first, { previousBest: null, isNewBest: false, runs: [] }, "a first try isn't a new best");
  const second = h.record("twinkle", { score: 75, notesHit: 4, notesTotal: 5 });
  assert.equal(second.previousBest, 60);
  assert.equal(second.isNewBest, true);
  assert.equal(second.runs[0].score, 60);
  const third = h.record("twinkle", { score: 50, notesHit: 2, notesTotal: 5 });
  assert.equal(third.isNewBest, false);
  assert.equal(third.previousBest, 75);
  assert.equal(h.get("twinkle").best.score, 75);
  assert.deepEqual(h.bests(), { twinkle: 75 });
  for (let i = 0; i < 20; i++) h.record("twinkle", { score: 10, notesHit: 1, notesTotal: 5 });
  assert.equal(h.get("twinkle").runs.length, HISTORY_LENGTH);
  assert.equal(h.get("twinkle").best.score, 75, "the best survives falling out of the recent runs");
});

test("ScoreHistory survives damaged or missing storage", () => {
  const storage = memoryStorage();
  storage.setItem("karaokeScores", "{not json");
  const h = new ScoreHistory(storage);
  assert.deepEqual(h.get("x"), { best: null, runs: [] });
  h.record("x", { score: 40, notesHit: 1, notesTotal: 2 });
  assert.equal(h.get("x").best.score, 40);
  const none = new ScoreHistory(null);
  assert.deepEqual(none.record("x", { score: 1, notesHit: 0, notesTotal: 1 }), { previousBest: null, isNewBest: false, runs: [] });
  const full = new ScoreHistory({ getItem: () => null, setItem: () => { throw new Error("quota"); } });
  assert.doesNotThrow(() => full.record("x", { score: 1, notesHit: 0, notesTotal: 1 }));
});

test("the coach request carries the numbers and lines, and the prompt states them", () => {
  const req = coachRequest(summarizeRun(run(), lines), melody);
  assert.equal(req.title, "Twinkle");
  assert.equal(req.bestLine.text, "Twinkle");
  assert.equal(req.worstLine.accuracy, 50);
  assert.ok(req.tendencyCents < -15);
  const prompt = coachPrompt(req);
  assert.match(prompt, /"Twinkle" by Traditional/);
  assert.match(prompt, /Hardest line: "Little star" \(50% accurate\)/);
  assert.match(prompt, /flat/);
  assert.match(prompt, /2 or 3 short sentences/);
  // Junk from the browser doesn't break it or run long.
  const junk = coachPrompt({ title: "x".repeat(1000), score: "lots", bestLine: { text: 5 }, worstLine: null });
  assert.ok(junk.length < 1500);
  assert.match(junk, /Score: \?%/);
});
