#!/usr/bin/env node
// Convert the vocal track of a MIDI file into public/songs/<id>/melody.json.
//
//   node tools/midi-to-melody.js song.mid --id my-song --title "My Song" --artist "Someone"
//   node tools/midi-to-melody.js song.mid --list            # show tracks
//   node tools/midi-to-melody.js song.mid --track 2 --id my-song
//
// Without --track it picks a track whose name looks like the vocal (vocal, voice,
// melody, lead, sing). Lyrics are taken from MIDI lyric events when present.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import pkg from "@tonejs/midi";
import { parseMidi } from "midi-file";
import { toMonophonic, parseMelody, MELODY_VERSION } from "../src/melody/melody.js";

const { Midi } = pkg;
const VOCAL_NAME = /vocal|voice|vox|melody|lead|sing/i;

function usage(message) {
  if (message) console.error(`Error: ${message}\n`);
  console.error(
    "Usage: node tools/midi-to-melody.js <file.mid> --id <song-id> [--track N] [--title T] [--artist A] [--offset S] [--list]",
  );
  process.exit(1);
}

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    id: { type: "string" },
    track: { type: "string" },
    title: { type: "string" },
    artist: { type: "string" },
    offset: { type: "string", default: "0" },
    list: { type: "boolean", default: false },
  },
});

const file = positionals[0];
if (!file) usage("no MIDI file given");
const midi = new Midi(fs.readFileSync(file));

const tracks = midi.tracks.map((t, index) => ({
  index,
  name: t.name || t.instrument?.name || "(unnamed)",
  notes: t.notes.length,
  drums: t.instrument?.percussion ?? false,
}));

if (opts.list) {
  for (const t of tracks) console.log(`${t.index}: ${t.name} (${t.notes} notes${t.drums ? ", drums" : ""})`);
  process.exit(0);
}
if (!opts.id) usage("--id is required (it becomes the folder name under public/songs/)");
if (!/^[a-z0-9-]+$/.test(opts.id)) usage("--id may only use lowercase letters, digits and dashes");

let trackIndex;
if (opts.track !== undefined) {
  trackIndex = Number(opts.track);
  if (!tracks[trackIndex]) usage(`no track ${opts.track}; run with --list to see tracks`);
} else {
  const guess = tracks.find((t) => VOCAL_NAME.test(t.name) && t.notes > 0 && !t.drums);
  if (!guess) {
    console.error("Couldn't tell which track is the vocal. Tracks:");
    for (const t of tracks) console.error(`  ${t.index}: ${t.name} (${t.notes} notes)`);
    usage("pick one with --track N");
  }
  trackIndex = guess.index;
}

const round = (x) => Math.round(x * 1000) / 1000;
const raw = midi.tracks[trackIndex].notes.map((n) => ({
  start: round(n.time),
  end: round(n.time + n.duration),
  midi: n.midi,
  ticks: n.ticks,
}));

// Lyric events can live on any track (often the vocal track or track 0).
// @tonejs/midi doesn't expose them, so read the raw parsed events.
const lyricEvents = [];
for (const track of parseMidi(fs.readFileSync(file)).tracks) {
  let ticks = 0;
  for (const e of track) {
    ticks += e.deltaTime;
    if (e.type === "lyrics" && e.text.trim()) lyricEvents.push({ ticks, text: e.text });
  }
}

// Attach each lyric to the note starting at (or just after) its tick.
for (const ev of lyricEvents) {
  const note = raw.find((n) => n.ticks >= ev.ticks && !n.lyric);
  if (!note) continue;
  const text = ev.text.replace(/[\r\n/\\]/g, "").trim();
  note.lyric = text;
  if (/[\r\n/\\]/.test(ev.text)) note.newLine = true;
}

const notes = toMonophonic(raw).map(({ ticks, ...n }) => n);
if (notes.length === 0) usage(`track ${trackIndex} has no usable notes`);

const melody = {
  version: MELODY_VERSION,
  title: opts.title ?? midi.name ?? opts.id,
  artist: opts.artist ?? "",
  source: "midi",
  offset: Number(opts.offset),
  notes,
};
parseMelody(melody); // validate before writing

const outDir = path.join("public", "songs", opts.id);
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "melody.json"), JSON.stringify(melody, null, 1) + "\n");

const indexPath = path.join("public", "songs", "index.json");
const index = fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, "utf8")) : [];
const entry = { id: opts.id, title: melody.title, artist: melody.artist };
const at = index.findIndex((s) => s.id === opts.id);
if (at === -1) index.push(entry);
else index[at] = { ...index[at], ...entry };
fs.writeFileSync(indexPath, JSON.stringify(index, null, 2) + "\n");

console.log(
  `Wrote ${outDir}/melody.json: ${notes.length} notes from track ${trackIndex} (${tracks[trackIndex].name}), ` +
    `${lyricEvents.length} lyric events, ${round(notes.at(-1).end)} s long.`,
);
console.log(`Put the backing track at ${outDir}/instrumental.mp3 and add "audio" to melody.json to hear it.`);
