import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseMelody, noteAt, noteIndexAt, contourAt, lyricLines, toMonophonic } from "../src/melody/melody.js";

const base = {
  version: 1,
  title: "Test",
  notes: [
    { start: 1, end: 1.5, midi: 60, lyric: "Hel", newLine: true },
    { start: 1.5, end: 2, midi: 62, lyric: "lo" },
    { start: 3, end: 4, midi: 64, lyric: "world", newLine: true },
  ],
};

test("parseMelody normalises, applies offset and computes range", () => {
  const m = parseMelody({ ...base, offset: 0.5 });
  assert.equal(m.notes[0].start, 1.5);
  assert.equal(m.duration, 4.5);
  assert.deepEqual(m.range, { low: 60, high: 64 });
});

test("parseMelody rejects bad input with a clear message", () => {
  assert.throws(() => parseMelody({ ...base, version: 2 }), /version/);
  assert.throws(() => parseMelody({ ...base, notes: [] }), /no notes/);
  assert.throws(() => parseMelody({ ...base, notes: [{ start: 2, end: 1, midi: 60 }] }), /ends before/);
  assert.throws(
    () => parseMelody({ ...base, notes: [{ start: 0, end: 2, midi: 60 }, { start: 1, end: 3, midi: 62 }] }),
    /overlap/,
  );
});

test("noteAt finds the sounding note, including at boundaries and gaps", () => {
  const m = parseMelody(base);
  assert.equal(noteAt(m, 0.5), null);
  assert.equal(noteAt(m, 1).midi, 60);
  assert.equal(noteAt(m, 1.5).midi, 62); // end is exclusive
  assert.equal(noteAt(m, 2.5), null);
  assert.equal(noteAt(m, 3.99).midi, 64);
  assert.equal(noteIndexAt(m, 4), -1);
});

test("contourAt reads the studio pitch at a time", () => {
  const m = parseMelody({ ...base, contour: { hop: 0.5, midi: [null, 60.2, 61.9] } });
  assert.equal(contourAt(m, 0), null);
  assert.equal(contourAt(m, 0.5), 60.2);
  assert.equal(contourAt(m, 1.1), 61.9);
  assert.equal(contourAt(m, 10), null);
});

test("lyricLines groups by newLine", () => {
  const lines = lyricLines(parseMelody(base));
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0].notes.map((n) => n.lyric), ["Hel", "lo"]);
  assert.equal(lines[1].start, 3);
});

test("toMonophonic keeps the top note of chords and overlaps", () => {
  const out = toMonophonic([
    { start: 0, end: 1, midi: 48 }, // chord under the melody
    { start: 0, end: 1, midi: 60, lyric: "a" },
    { start: 1, end: 2, midi: 62, lyric: "b" },
    { start: 1.5, end: 2.5, midi: 64, lyric: "c" }, // overlaps b and is higher: cuts b short
    { start: 2, end: 3, midi: 55 }, // lower and starts under c: continues after c ends
  ]);
  assert.deepEqual(
    out.map((n) => [n.start, n.end, n.midi, n.lyric ?? ""]),
    [
      [0, 1, 60, "a"],
      [1, 1.5, 62, "b"],
      [1.5, 2.5, 64, "c"],
      [2.5, 3, 55, ""],
    ],
  );
});

test("every song in public/songs parses", () => {
  const index = JSON.parse(fs.readFileSync("public/songs/index.json", "utf8"));
  assert.ok(index.length > 0);
  for (const { id } of index) {
    const m = parseMelody(JSON.parse(fs.readFileSync(`public/songs/${id}/melody.json`, "utf8")));
    assert.ok(m.notes.length > 0, id);
  }
});

test("applyLyrics puts syllables on the note sounding at their start", async () => {
  const { applyLyrics } = await import("../src/melody/melody.js");
  const m = parseMelody({
    version: 1,
    notes: [
      { start: 1, end: 1.5, midi: 60, lyric: "old", newLine: true },
      { start: 1.5, end: 2, midi: 62 },
      { start: 2, end: 2.2, midi: 62 },
      { start: 3, end: 4, midi: 64 },
      { start: 4, end: 5, midi: 65 },
    ],
  });
  const out = applyLyrics(m, {
    version: 1,
    syllables: [
      { t: 1.1, text: "Sun-", newLine: true },
      { t: 1.6, text: "ny" },
      { t: 1.9, text: "day," }, // same note as "ny": joined with a space
      { t: 2.6, text: "blue", newLine: true }, // in a gap: goes to the closest note (3–4)
      { t: 3.5, text: "sky" },
      { t: 9, text: "end" }, // after the last note: goes on it
    ],
  });
  assert.deepEqual(
    out.notes.map((n) => [n.lyric, n.newLine]),
    [["Sun-", true], ["ny day,", false], ["", false], ["blue sky", true], ["end", false]],
  );
  assert.equal(m.notes[0].lyric, "old", "input melody is not modified");
  assert.deepEqual(lyricLines(out).map((l) => l.notes.length), [3, 2]);
});

test("applyLyrics joins hyphenated syllables and keeps a new line off the previous note", async () => {
  const { applyLyrics } = await import("../src/melody/melody.js");
  const m = parseMelody({ version: 1, notes: [{ start: 0, end: 1, midi: 60 }, { start: 1, end: 2, midi: 62 }] });
  const out = applyLyrics(m, {
    syllables: [
      { t: 0.1, text: "Hel-", newLine: true },
      { t: 0.2, text: "lo" },
      { t: 0.3, text: "there", newLine: true },
    ],
  });
  assert.deepEqual(out.notes.map((n) => [n.lyric, n.newLine]), [["Hello", true], ["there", true]]);
  assert.throws(() => applyLyrics(m, {}), /syllables/);
});
