// "Reference melody" panel: pick a song, play the melody synth and/or audio stems,
// and watch the piano roll and lyrics. While a song plays, mic readings passed to
// scoreFrame() are compared with the target note, drawn on the roll and scored,
// and the voice is recorded (a "take") so the singer can listen back to their voice alone.

import { ReferencePlayer, loadSongIndex } from "./melody/player.js";
import { drawRoll } from "./melody/roll.js";
import { noteAt, lyricLines } from "./melody/melody.js";
import { midiToNoteName } from "./pitch/notes.js";
import { ScoreKeeper, describeTendency } from "./melody/score.js";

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
  score: $("score"),
  listen: $("listen-btn"),
  save: $("take-save"),
  takeInfo: $("take-info"),
};

// The mic hears the singer a little after the song clock says the note started
// (analysis window + smoothing), so compare against slightly earlier song time.
const MIC_LATENCY = 0.05;

const STEM_LABELS = { original: "Original recording", instrumental: "Instrumental (no vocals)", vocals: "Vocals only" };
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

const player = new ReferencePlayer(update);
let lines = [];
let keeper = null; // ScoreKeeper for the current song
let trail = []; // { t, midi, grade }: what the singer sang, in song time
let lastFrameAt = -Infinity; // performance.now() of the last mic reading

function resetScore() {
  keeper?.reset();
  trail = [];
}

/**
 * Called with every mic reading. Returns the comparison with the target note
 * ({ note, grade, cents, octaves } or null when no note is due or no song is playing).
 */
export function scoreFrame(reading) {
  lastFrameAt = performance.now();
  if (!keeper || !player.playing || listening) return null;
  const t = player.time - MIC_LATENCY;
  const midi = reading.pitch ? reading.pitch.midiExact : null;
  const result = keeper.add(t, midi);
  if (midi !== null) {
    // Draw octave-off singing that's near the note on the target row so it lines up;
    // wrong notes stay where they were sung.
    const shift = result && result.grade !== "off" ? 12 * result.octaves : 0;
    trail.push({ t, midi: midi - shift, grade: result?.grade ?? null });
  }
  return result;
}

function renderScore(t, playing) {
  const s = keeper?.summary();
  if (!s || s.score === null) {
    const micOn = performance.now() - lastFrameAt < 500;
    els.score.textContent = playing && !micOn ? "Start the microphone below to be scored as you sing." : "\u00a0";
    els.score.className = "score";
    return;
  }
  const done = !playing && t >= player.duration - 0.01;
  const tendency = describeTendency(s.tendency);
  els.score.textContent =
    `${done ? "Final score" : "Score"}: ${s.score}% · ${s.notesHit}/${s.notesAttempted} notes hit` +
    (done && s.notesAttempted < s.notesTotal ? ` (of ${s.notesTotal})` : "") +
    (tendency ? ` · ${tendency}` : "");
  els.score.className = `score ${done ? "final" : ""}`;
}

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

// --- Recording a take and listening back ---------------------------------

const MIN_TAKE_SECONDS = 1; // shorter recordings (e.g. a quick seek) don't replace the last take
let voiceStream = null; // set by main.js while the mic (or test tone) is on
let voiceLabel = ""; // the input's device name, shown with the take
let recorder = null;
let take = null; // { url, from }: recording URL and the song time it starts at
let listening = false;
const takeAudio = new Audio();
takeAudio.addEventListener("ended", () => stopListening());

/** main.js calls this with the input's MediaStream when it starts, and null when it stops. */
export function setVoiceStream(stream, label = "") {
  voiceStream = stream;
  if (stream) voiceLabel = label;
  if (!stream) finishTake();
  else if (player.playing && !listening) startTake();
}

function startTake() {
  finishTake();
  if (!voiceStream || typeof MediaRecorder === "undefined") return;
  const rec = new MediaRecorder(voiceStream);
  const chunks = [];
  const label = voiceLabel;
  let from = player.time;
  let startedAt = performance.now();
  rec.onstart = () => {
    from = player.time;
    startedAt = performance.now();
  };
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.onstop = () => {
    const seconds = (performance.now() - startedAt) / 1000;
    if (seconds >= MIN_TAKE_SECONDS && chunks.length) {
      setTake(new Blob(chunks, { type: rec.mimeType }), from, seconds, label);
    }
  };
  rec.start();
  recorder = rec;
}

function finishTake() {
  if (recorder && recorder.state !== "inactive") recorder.stop();
  recorder = null;
}

function setTake(blob, from, seconds, label) {
  clearTake();
  take = { url: URL.createObjectURL(blob), from };
  const ext = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
  els.save.href = take.url;
  els.save.download = `${player.songId}-take.${ext}`;
  els.save.hidden = false;
  els.listen.disabled = false;
  // The input name helps spot a device that also carries the computer's sound (a virtual or
  // mixing device), which would put the song in the recording.
  els.takeInfo.textContent =
    `Your last take: ${fmt(Math.max(0, from))}–${fmt(from + seconds)}` + (label ? ` · recorded from ${label}` : "");
}

function clearTake() {
  stopListening();
  if (take) URL.revokeObjectURL(take.url);
  take = null;
  els.listen.disabled = true;
  els.save.hidden = true;
  els.takeInfo.textContent = "Sing along with the mic on to record a take.";
}

/** Play the last take on its own (no song audio or synth), from where it was sung. The player
 * still runs silently so the piano roll and the singer's pitch line move with the voice. */
async function listenBack() {
  if (!take) return;
  finishTake();
  listening = true;
  els.listen.textContent = "⏹ Stop listening";
  // A take started during the play-in lead can begin just before 0:00; skip that bit.
  const from = Math.max(0, take.from);
  takeAudio.src = take.url;
  takeAudio.currentTime = from - take.from;
  try {
    await player.play({ from, stem: null, synth: false });
    // The player schedules its clock slightly ahead; start the voice at the same moment.
    const delay = Math.max(0, (player.startedAt - player.context.currentTime) * 1000);
    setTimeout(() => listening && takeAudio.play(), delay);
  } catch (err) {
    els.info.textContent = err.message;
    stopListening();
  }
}

function stopListening() {
  if (!listening) return;
  listening = false;
  takeAudio.pause();
  player.stop();
  els.listen.textContent = "🎧 Listen back";
  update(player.time, false);
}

function update(t, playing = player.playing) {
  if (!playing) {
    finishTake();
    stopListening();
  }
  const melody = player.melody;
  drawRoll(els.roll, melody, t, trail);
  if (!melody) return;
  renderScore(t, playing);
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
    keeper = new ScoreKeeper(melody);
    trail = [];
    clearTake();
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
  stopListening();
  if (from === 0) resetScore(); // a fresh run through the song gets a fresh score
  try {
    await player.play({ from, stem: els.stem.value || null, synth: els.synth.checked });
    startTake();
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
  if (listening) {
    stopListening();
    player.from = t;
    update(t, false);
  } else if (player.playing) play(t);
  else {
    player.from = t;
    update(t, false);
  }
});
// Changing synth/stem while playing restarts from the same spot with the new mix.
for (const el of [els.synth, els.stem]) el.addEventListener("change", () => player.playing && !listening && play(player.time));
els.listen.addEventListener("click", () => (listening ? stopListening() : listenBack()));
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
