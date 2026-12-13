import { test } from "node:test";
import assert from "node:assert/strict";
import { numberSongs, matchNumber } from "../src/karaoke/songbook.js";

const songs = numberSongs([
  { id: "a", title: "A" },
  { id: "b", title: "B" },
  { id: "c", title: "C" },
]);

test("songs are numbered from 1001 in list order", () => {
  assert.deepEqual(
    songs.map((s) => s.number),
    ["1001", "1002", "1003"],
  );
});

test("typed digits find the song by number, exact match first", () => {
  assert.equal(matchNumber(songs, "1003").id, "c");
  assert.equal(matchNumber(songs, "100").id, "a"); // still typing: the first that starts with it
  assert.equal(matchNumber(songs, "1009"), null);
  assert.equal(matchNumber(songs, ""), null);
});
