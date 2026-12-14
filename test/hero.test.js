import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMelody } from "../src/melody/melody.js";
import { HeroGame, judge, multiplierFor, starsFor, voiceLane, STREAK_PER_STEP, MAX_MULTIPLIER } from "../src/hero/game.js";

const melody = parseMelody({
  version: 1,
  notes: [
    { start: 1, end: 2, midi: 60 },
    { start: 2, end: 3, midi: 62 },
    { start: 4, end: 6, midi: 64 },
  ],
});

/** Feed frames every 10 ms from t0 to t1 with pitch(t). */
function sing(game, t0, t1, pitch) {
  for (let t = t0; t < t1 - 1e-9; t += 0.01) game.add(t, pitch(t));
}

test("judge, multiplier and stars", () => {
  assert.equal(judge(1), "PERFECT");
  assert.equal(judge(0.7), "GREAT");
  assert.equal(judge(0.4), "OK");
  assert.equal(judge(0.1), "MISS");
  assert.equal(multiplierFor(0), 1);
  assert.equal(multiplierFor(STREAK_PER_STEP), 2);
  assert.equal(multiplierFor(1000), MAX_MULTIPLIER);
  assert.equal(starsFor(0.95), 5);
  assert.equal(starsFor(0), 1);
});

test("singing every note in tune is all PERFECT with a streak", () => {
  const game = new HeroGame(melody);
  const target = (t) => (t < 2 ? 60 : t < 3 ? 62 : 64);
  sing(game, 0, 6.2, target);
  const s = game.summary();
  assert.deepEqual(s.counts, { PERFECT: 3, GREAT: 0, OK: 0, MISS: 0 });
  assert.equal(s.bestStreak, 3);
  assert.equal(s.accuracy, 1);
  assert.equal(s.stars, 5);
  assert.ok(s.points > 0);
  assert.deepEqual(game.takeEvents().map((e) => e.name), ["PERFECT", "PERFECT", "PERFECT"]);
  assert.deepEqual(game.takeEvents(), []);
});

test("an octave down still counts, silence is a miss that breaks the streak", () => {
  const game = new HeroGame(melody);
  sing(game, 0, 3.15, (t) => (t < 2 ? 48 : null)); // first note an octave low, second silent
  assert.equal(game.judged.get(0), "PERFECT");
  assert.equal(game.judged.get(1), "MISS");
  assert.equal(game.streak, 0);
  assert.equal(game.bestStreak, 1);
});

test("singing a little late still counts, singing off-key doesn't", () => {
  const target = (t) => (t < 2 ? 60 : t < 3 ? 62 : t < 4 ? null : 64);
  const late = new HeroGame(melody);
  sing(late, 0, 6.3, (t) => target(t - 0.1)); // 100 ms behind the song
  assert.equal(late.summary().counts.MISS, 0);
  const wrong = new HeroGame(melody);
  sing(wrong, 0, 6.3, (t) => (target(t) === null ? null : target(t) + 3)); // a minor third off
  assert.equal(wrong.summary().counts.MISS, 3);
  assert.equal(wrong.summary().stars, 1);
});

test("points grow with the multiplier", () => {
  const long = parseMelody({ version: 1, notes: Array.from({ length: 20 }, (_, i) => ({ start: i, end: i + 0.9, midi: 60 })) });
  const game = new HeroGame(long);
  sing(game, 0, 1, () => 60);
  const early = game.points;
  sing(game, 1, 19, () => 60);
  const before = game.points;
  sing(game, 19, 20, () => 60);
  assert.equal(game.multiplier, MAX_MULTIPLIER);
  assert.ok(game.points - before > 3 * early, "a note at x4 is worth about four times one at x1");
});

test("skipTo jumps over notes without missing them, reset clears the run", () => {
  const game = new HeroGame(melody);
  sing(game, 0, 1.5, () => 60);
  game.skipTo(4.5); // seek into the middle of the last note
  sing(game, 4.5, 6.1, () => 64);
  const s = game.summary();
  assert.equal(s.counts.MISS, 0);
  assert.equal(s.notesJudged, 0, "note 0 was cut short and the last note was joined late");
  game.reset(0);
  assert.equal(game.points, 0);
  assert.equal(game.summary().stars, 0);
});

test("voiceLane folds the voice into the target note's octave and the lanes", () => {
  assert.equal(voiceLane(48.3, melody, 1.5), 60.3); // an octave low, drawn on the note
  assert.equal(voiceLane(74, melody, 2.5), 62); // an octave high
  assert.equal(voiceLane(64, melody, 3.5), 64); // between notes: aims at the next one
  const lane = voiceLane(30, melody, 1.5);
  assert.ok(lane >= 58.5 && lane <= 65.5);
});
