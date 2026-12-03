// "Reference melody" panel: pick a song, play the melody synth and/or audio stems,
// and watch the piano roll and lyrics. Used to check that melody.json lines up with the recording.

import { ReferencePlayer, loadSongIndex } from "./melody/player.js";
import { drawRoll } from "./melody/roll.js";
import { noteAt, lyricLines } from "./melody/melody.js";
import { midiToNoteName } from "./pitch/notes.js";

const $ = (id) => document.getElementById(id);
const els = {
  song: $("song-select"),
  play: $("ref-play"),
  restart: $("ref-restart"),
  synth: $("ref-synth"),
  stemLabel: $("stem-label"),
  stem: $("stem-select"),
  info: $("ref-info"),
  roll: $("roll"),
  seek: $("ref-seek"),
  time: $("ref-time"),
  target: $("ref-target"),
  lyrics: $("lyrics"),
};

const STEM_LABELS = { original: "Original recording", instrumental: "Instrumental (no vocals)", vocals: "Vocals only" };
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

const player = new ReferencePlayer(update);
let lines = [];

function renderLyrics(t) {
  const line = lines.find((l) => t < l.end + 0.3 && t >= l.start - 1.5) ?? lines.find((l) => l.start > t);
  if (!line) {
    els.lyrics.innerHTML = "&nbsp;";
    return;
  }
  els.lyrics.replaceChildren(
    ...line.notes.map((n) => {
      const span = document.createElement("span");
      // "Twin-" + "kle" -> "Twinkle": a trailing hyphen joins the syllable to the next one.
      span.textContent = n.lyric.endsWith("-") ? n.lyric.slice(0, -1) : n.lyric + " ";
      if (t >= n.end) span.className = "sung";
      else if (t >= n.start) span.className = "now";
      return span;
    }),
  );
}

function update(t, playing = player.playing) {
  const melody = player.melody;
  drawRoll(els.roll, melody, t);
  if (!melody) return;
  const duration = player.duration;
  els.time.textContent = `${fmt(t)} / ${fmt(duration)}`;
  els.seek.max = duration.toFixed(2);
  if (document.activeElement !== els.seek) els.seek.value = t;
  const note = noteAt(melody, t);
  els.target.textContent = `Target: ${note ? midiToNoteName(note.midi) : "–"}`;
  els.play.textContent = playing ? "⏸ Pause" : "▶ Play";
  renderLyrics(t);
}

async function selectSong(id) {
  player.stop();
  els.play.disabled = els.restart.disabled = true;
  els.info.textContent = "Loading…";
  try {
    const melody = await player.load(id);
    lines = lyricLines(melody);
    els.stem.replaceChildren(new Option("None", ""));
    for (const stem of player.stems) els.stem.add(new Option(STEM_LABELS[stem] ?? stem, stem));
    els.stemLabel.hidden = player.stems.length === 0;
    if (player.stems.includes("vocals")) els.stem.value = "vocals"; // easiest way to hear if notes line up
    const range = `${midiToNoteName(melody.range.low)}–${midiToNoteName(melody.range.high)}`;
    els.info.textContent = `${melody.title}${melody.artist ? ` · ${melody.artist}` : ""} · ${melody.notes.length} notes · range ${range} · from ${melody.source}`;
    els.play.disabled = els.restart.disabled = false;
    update(0, false);
  } catch (err) {
    els.info.textContent = `Couldn’t load this song: ${err.message}`;
  }
}

async function play(from) {
  try {
    await player.play({ from, stem: els.stem.value || null, synth: els.synth.checked });
  } catch (err) {
    els.info.textContent = err.message;
    update(player.time, false);
  }
}

els.play.addEventListener("click", () => {
  if (player.playing) {
    player.stop();
    update(player.time, false);
  } else {
    play(player.time >= player.duration ? 0 : player.time);
  }
});
els.restart.addEventListener("click", () => (player.playing ? play(0) : ((player.from = 0), update(0, false))));
els.song.addEventListener("change", () => selectSong(els.song.value));
els.seek.addEventListener("input", () => {
  const t = Number(els.seek.value);
  if (player.playing) play(t);
  else {
    player.from = t;
    update(t, false);
  }
});
// Changing synth/stem while playing restarts from the same spot with the new mix.
for (const el of [els.synth, els.stem]) el.addEventListener("change", () => player.playing && play(player.time));
window.addEventListener("resize", () => update(player.time));

export async function initReference() {
  try {
    const songs = await loadSongIndex();
    for (const s of songs) els.song.add(new Option(s.artist ? `${s.title} (${s.artist})` : s.title, s.id));
    if (songs.length) await selectSong(songs[0].id);
    else els.info.textContent = "No songs yet. Add one with tools/midi-to-melody.js or tools/extract/extract_melody.py.";
  } catch (err) {
    els.info.textContent = err.message;
  }
}
