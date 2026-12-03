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
