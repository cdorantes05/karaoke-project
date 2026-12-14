import { test } from "node:test";
import assert from "node:assert/strict";
import { visibleLines } from "../src/karaoke/screen.js";

// Back-to-back lines, as in a fast song: each 2 s long with no gap.
const lines = Array.from({ length: 7 }, (_, i) => ({ start: i * 2, end: i * 2 + 2 }));

test("before and during the first line, the first three lines are up", () => {
  assert.deepEqual(visibleLines(lines, -5), [0, 1, 2]);
  assert.deepEqual(visibleLines(lines, 1.9), [0, 1, 2]);
});

test("the moment a line has been sung, its row shows the line after next", () => {
  assert.deepEqual(visibleLines(lines, 2), [3, 1, 2]); // line 0 done: row 0 now reads ahead to line 3
  assert.deepEqual(visibleLines(lines, 4), [3, 4, 2]);
  assert.deepEqual(visibleLines(lines, 6), [3, 4, 5]);
  assert.deepEqual(visibleLines(lines, 8.5), [6, 4, 5]);
});

test("at the end the last lines stay up, in the same rows", () => {
  assert.deepEqual(visibleLines(lines, 10.5), [6, 4, 5]);
  assert.deepEqual(visibleLines(lines, 99), [6, 4, 5]);
});

test("songs with fewer lines than rows", () => {
  assert.deepEqual(visibleLines(lines.slice(0, 2), 3), [0, 1]);
  assert.deepEqual(visibleLines([], 3), []);
});
