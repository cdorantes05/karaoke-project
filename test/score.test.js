import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMelody } from "../src/melody/melody.js";
import { centsFromTarget, grade, ScoreKeeper, NOTE_GRACE, describeTendency } from "../src/melody/score.js";

const melody = parseMelody({
  version: 1,
  notes: [
    { start: 1, end: 2, midi: 60 },
    { start: 2, end: 3, midi: 62 },
    { start: 4, end: 6, midi: 64 },
  ],
});

/** Feed frames every 10 ms from t0 to t1 with pitch(t). */
function sing(keeper, t0, t1, pitch) {
  for (let t = t0; t < t1 - 1e-9; t += 0.01) keeper.add(t, pitch(t));
}

test("centsFromTarget is signed and folds octaves", () => {
  assert.equal(centsFromTarget(60.3, 60).cents.toFixed(0), "30");
  assert.equal(centsFromTarget(59.8, 60).cents.toFixed(0), "-20");
  const low = centsFromTarget(48.1, 60); // an octave down, 10 cents sharp
  assert.equal(low.octaves, -1);
  assert.equal(low.cents.toFixed(0), "10");
  assert.equal(centsFromTarget(67, 60).cents, -500); // a fifth up folds to a fourth down
});

test("grade uses the tolerance bands", () => {
  assert.equal(grade(-20), "good");
  assert.equal(grade(40), "close");
  assert.equal(grade(-80), "off");
});

test("perfect singing scores 100 and hits every note", () => {
  const k = new ScoreKeeper(melody);
  sing(k, 0, 6, (t) => (t < 2 ? 60 : t < 3 ? 62 : 64));
  assert.deepEqual(k.summary(), { score: 100, notesHit: 3, notesAttempted: 3, notesTotal: 3, tendency: 0 });
});

test("between notes nothing is scored", () => {
  const k = new ScoreKeeper(melody);
  assert.equal(k.add(3.5, 70), null);
  assert.equal(k.summary().score, null);
});

test("the start of each note is a grace period", () => {
  const k = new ScoreKeeper(melody);
  sing(k, 1, 1 + NOTE_GRACE - 0.001, () => 55); // sliding in from far away
  sing(k, 1 + NOTE_GRACE, 2, () => 60);
  assert.equal(k.noteAccuracy(0), 1);
});

test("silence, wrong notes and near misses are weighted by note length", () => {
  const k = new ScoreKeeper(melody);
  sing(k, 1, 2, () => null); // note 0 (1 s): silent -> 0
  sing(k, 2, 3, () => 62.4); // note 1 (1 s): 40 cents sharp -> 0.5
  sing(k, 4, 6, () => 63.8); // note 2 (2 s): 20 cents flat -> 1
  const s = k.summary();
  assert.equal(k.noteAccuracy(0), 0);
  assert.equal(s.score, Math.round((100 * (0 + 0.5 + 2)) / 4));
  assert.equal(s.notesHit, 2);
  // +40¢ for 1 s and −20¢ for 2 s roughly cancel out.
  assert.ok(Math.abs(s.tendency) < 5, `tendency ${s.tendency}`);
});

test("notes not reached yet don't count against the score", () => {
  const k = new ScoreKeeper(melody);
  sing(k, 1, 2, () => 60);
  assert.equal(k.summary().score, 100);
  assert.equal(k.summary().notesAttempted, 1);
});

test("describeTendency", () => {
  assert.equal(describeTendency(null), "");
  assert.equal(describeTendency(2), "right in the middle of the notes");
  assert.equal(describeTendency(-20), "a little flat (−20¢)");
});
