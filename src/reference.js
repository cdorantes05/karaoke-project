// "Reference melody" panel: pick a song, play its instrumental (or the melody synth for songs without one),
// and watch the piano roll and lyrics. While a song plays, mic readings passed to
// scoreFrame() are compared with the target note, drawn on the roll and scored,
// and the voice is recorded (a "take") so the singer can listen back to their voice alone.

import { ReferencePlayer, loadSongIndex } from "./melody/player.js";
import { drawRoll } from "./melody/roll.js";
import { noteAt, lyricLines } from "./melody/melody.js";
import { KaraokeScreen } from "./karaoke/screen.js";
import { Scenery } from "./karaoke/scenery.js";
import { SongBook } from "./karaoke/songbook.js";
import { midiToNoteName } from "./pitch/notes.js";
import { ScoreKeeper, describeTendency } from "./melody/score.js";
import { activeLevelDb, harmonyGain, voiceGate } from "./melody/mix.js";
import { encodeWav } from "./pitch/autotune.js";
import { renderStudioVoice, styleSettings, DEFAULT_STYLE } from "./pitch/voicefx.js";

const $ = (id) => document.getElementById(id);
const els = {
  song: $("song-select"),
  play: $("ref-play"),
  restart: $("ref-restart"),
  info: $("ref-info"),
  roll: $("roll"),
  seek: $("ref-seek"),
  time: $("ref-time"),
  target: $("ref-target"),
  lyrics: $("lyrics"),
  score: $("score"),
  listen: $("listen-btn"),
  save: $("take-save"),
  tuned: $("take-tuned"),
  music: $("take-music"),
  doubles: $("take-doubles"),
  doublesLabel: $("take-doubles-label"),
  takeInfo: $("take-info"),
};

// The mic hears the singer a little after the song clock says the note started
// (analysis window + smoothing), so compare against slightly earlier song time.
const MIC_LATENCY = 0.05;

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

const player = new ReferencePlayer(update);
const screen = new KaraokeScreen({ lyrics: els.lyrics, bar: $("kbar-text"), clock: $("kbar-clock") });
new Scenery($("scenery"), $("scenery-video"));
const songBook = new SongBook(
  { menu: $("kmenu"), list: $("kmenu-list"), queue: $("kmenu-queue"), queueLed: $("led-queue"), unreserve: $("unreserve-btn") },
  {
    load: (id) => {
      els.song.value = id;
      return selectSong(id);
    },
    start: () => play(0),
    busy: () => player.playing || listening,
  },
);
const scoreCard = $("kscore");
let wasPlaying = false; // to spot the moment a song plays through to its end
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

// --- Recording a take and listening back ---------------------------------

const MIN_TAKE_SECONDS = 1; // shorter recordings (e.g. a quick seek) don't replace the last take
let voiceStream = null; // set by main.js while the mic (or test tone) is on
let voiceLabel = ""; // the input's device name, shown with the take
let recorder = null;
let voiceSettings = styleSettings(DEFAULT_STYLE); // studio-voice preset for takes
let tuneStrength = 1; // see setTuneStrength
let take = null; // { url, from, ext, info, tunedUrl, worker, tuned }: the recording, the song time it starts at,
// and its pitch-corrected version once ready
let listening = false;
let takeSource = null; // { node, startedAt, offset }: the take playing on the song's AudioContext

/** True while a take is playing back (the live voice is muted then). */
export function isListeningBack() {
  return listening;
}

/** Send the song, listen-back and doubles to this output device ("" = system default). */
export function setOutputDevice(sinkId) {
  return player.setOutput(sinkId);
}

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
    // The voice reaches the recording late: the singer hears the song after the speaker/headphone
    // delay and the mic adds its own. Count the take as starting that much earlier in the song so
    // listen-back (and the pitch correction) line the voice up with the music.
    from = player.time - recordingLatency();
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

/** Seconds between the song playing a moment and that moment's singing landing in the recording. */
function recordingLatency() {
  const ctx = player.context;
  const output = ctx ? (ctx.baseLatency || 0) + (ctx.outputLatency || 0) : 0;
  const [track] = voiceStream?.getAudioTracks() ?? [];
  const input = track?.getSettings?.().latency;
  return output + (Number.isFinite(input) && input > 0 ? input : 0.01);
}

function finishTake() {
  if (recorder && recorder.state !== "inactive") recorder.stop();
  recorder = null;
}

function setTake(blob, from, seconds, label) {
  clearTake();
  const ext = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
  // The input name helps spot a device that also carries the computer's sound (a virtual or
  // mixing device), which would put the song in the recording.
  const info = `Your last take: ${fmt(Math.max(0, from))}–${fmt(from + seconds)}` + (label ? ` · recorded from ${label}` : "");
  take = { url: URL.createObjectURL(blob), blob, from, ext, info, tunedUrl: null, worker: null, tuned: null };
  els.listen.disabled = false;
  els.save.hidden = false;
  els.takeInfo.textContent = info;
  updateSaveLink();
  tuneTake(take);
  // Start on the vocal doubles now, so they're ready by the time the singer listens back.
  if (els.doubles.checked && player.stems.includes("vocals")) vocalDoubles().catch(() => {});
}

/** The recording the singer hears and saves: the pitch-corrected one when ticked and ready. */
function takeUrl() {
  return els.tuned.checked && take?.tunedUrl ? take.tunedUrl : take?.url;
}

function updateSaveLink() {
  if (!take) return;
  const tuned = takeUrl() === take.tunedUrl;
  els.save.href = takeUrl();
  els.save.download = tuned ? `${player.songId}-take-studio.wav` : `${player.songId}-take.${take.ext}`;
  els.save.textContent = tuned ? "Save studio recording (voice only)" : "Save recording";
}

/** Make the studio version of a take: pitch-corrected in a worker (every note moved onto the
 * song's note, vibrato kept), then EQ, compression and reverb. */
async function tuneTake(t) {
  t.cancelTune?.(); // re-tuning (the strength changed): drop the run in progress
  const job = (t.job = (t.job ?? 0) + 1);
  const strength = tuneStrength;
  els.takeInfo.textContent = `${t.info} · making the studio version…`;
  try {
    // Decode at a fixed rate and mix down to mono; the voice is all that's in the take.
    const sampleRate = 48000;
    const audio = await new OfflineAudioContext(1, 1, sampleRate).decodeAudioData(await t.blob.arrayBuffer());
    const samples = new Float32Array(audio.length);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const ch = audio.getChannelData(c);
      for (let i = 0; i < ch.length; i++) samples[i] += ch[i] / audio.numberOfChannels;
    }
    if (take !== t || t.job !== job) return;
    const notes = player.melody.notes.map(({ start, end, midi }) => ({ start, end, midi }));
    const worker = new Worker(new URL("./pitch/autotune.worker.js", import.meta.url), { type: "module" });
    t.worker = worker;
    const result = await new Promise((resolve, reject) => {
      worker.onmessage = (e) => (e.data.error ? reject(new Error(e.data.error)) : resolve(e.data));
      worker.onerror = (e) => reject(new Error(e.message || "tuning failed"));
      t.cancelTune = () => {
        worker.terminate();
        reject(new Error("cancelled"));
      };
      worker.postMessage({ samples, sampleRate, notes, from: t.from, strength }, [samples.buffer]);
    });
    worker.terminate();
    if (take !== t || t.job !== job) return; // replaced, or re-tuned since (a newer run owns t.worker)
    t.worker = null;
    t.cancelTune = null;
    t.tuned = { samples: result.samples, sampleRate, moved: Math.round(result.report.averageCorrection) };
    await renderTake(t);
  } catch (err) {
    if (take === t && t.job === job) els.takeInfo.textContent = `${t.info} · couldn’t pitch-correct it: ${err.message}`;
  }
}

/** Put the pitch-corrected take through the studio voice (again, when the style changes). */
async function renderTake(t) {
  const settings = voiceSettings;
  const { samples, sampleRate, moved } = t.tuned;
  const studio = await renderStudioVoice(samples, sampleRate, settings);
  if (take !== t || settings !== voiceSettings) return; // replaced, or the style changed again
  const old = t.tunedUrl;
  t.tunedUrl = URL.createObjectURL(new Blob([encodeWav(studio, sampleRate)], { type: "audio/wav" }));
  els.takeInfo.textContent = `${t.info} · studio voice ready (notes moved ${moved}¢ on average)`;
  updateSaveLink();
  if (listening && els.tuned.checked) swapListeningSource();
  if (old) URL.revokeObjectURL(old); // after the player has moved off it
}

/** 0..1: how far takes are moved onto the song's notes. Re-tunes the current take. */
export function setTuneStrength(strength) {
  if (strength === tuneStrength) return;
  tuneStrength = strength;
  if (take) tuneTake(take);
}

/** Switch the studio-voice preset for takes, re-rendering the current one if it's tuned. */
export function setVoiceSettings(settings) {
  voiceSettings = settings;
  if (!take?.tuned) return;
  els.takeInfo.textContent = `${take.info} · re-mixing the studio voice…`;
  renderTake(take).catch((err) => {
    if (take) els.takeInfo.textContent = `${take.info} · couldn’t apply the vocal style: ${err.message}`;
  });
}

/** The take as an AudioBuffer on the song's AudioContext (the studio version when ticked and ready). */
async function takeBuffer(t = take) {
  const ctx = player.ensureContext();
  if (els.tuned.checked && t.tunedUrl) {
    if (t.tunedBufferUrl !== t.tunedUrl) {
      t.tunedBuffer = await ctx.decodeAudioData(await (await fetch(t.tunedUrl)).arrayBuffer());
      t.tunedBufferUrl = t.tunedUrl;
    }
    return t.tunedBuffer;
  }
  t.rawBuffer ??= await ctx.decodeAudioData(await t.blob.arrayBuffer());
  return t.rawBuffer;
}

/** Start the take at context time `when`, `offset` seconds into it, on the same clock as the music. */
function startTakeSource(buffer, when, offset) {
  stopTakeSource();
  const ctx = player.context;
  const node = ctx.createBufferSource();
  node.buffer = buffer;
  node.connect(ctx.destination);
  const source = { node, startedAt: when, offset };
  node.onended = () => takeSource === source && stopListening();
  if (offset < buffer.duration) node.start(when, Math.max(0, offset));
  takeSource = source;
}

function stopTakeSource() {
  if (!takeSource) return;
  const { node } = takeSource;
  takeSource = null;
  try {
    node.stop();
  } catch {
    // never started
  }
  node.disconnect();
}

/** Switch between the original and corrected take mid-playback, keeping the position. */
async function swapListeningSource() {
  if (!listening || !takeSource) return;
  const t = take;
  const buffer = await takeBuffer(t);
  if (!listening || take !== t || takeSource?.node.buffer === buffer) return;
  const ctx = player.context;
  const when = ctx.currentTime + 0.02;
  startTakeSource(buffer, when, player.from + (when - player.startedAt) - t.from);
}

function clearTake() {
  stopListening();
  if (take) {
    take.worker?.terminate();
    URL.revokeObjectURL(take.url);
    if (take.tunedUrl) URL.revokeObjectURL(take.tunedUrl);
  }
  take = null;
  els.listen.disabled = true;
  els.save.hidden = true;
  els.takeInfo.textContent = "Sing along with the mic on to record a take.";
}

/** The music to play under a take: the instrumental if the song has one, else the melody synth,
 * plus the vocal doubles when ticked. */
async function backing() {
  const music = player.stems.includes("instrumental") ? { stem: "instrumental", synth: false, stemVolume: MUSIC_VOLUME } : { stem: null, synth: true };
  return {
    ...(els.music.checked ? music : { stem: null, synth: false }),
    extras: await doubleLayers(MUSIC_VOLUME),
  };
}

// --- Vocal doubles under a take --------------------------------------------
// Two copies of the original singer's vocal, detuned in opposite directions, panned hard left and
// right and tucked well under the music. Under the singer's take they thicken the voice and mask
// the pitch correction's digital warble, the way a mix engineer doubles a lead.

const DOUBLE_CENTS = 8; // each copy's detune; 5-15 cents is the usual doubling range
const DOUBLES_BELOW_DB = 12; // how far under the music each copy sits
let doublesCache = {}; // songId -> Promise<{ up, down }>: the detuned copies as AudioBuffers

/** The song's detuned vocal copies, made once per song in a worker. */
function vocalDoubles() {
  const id = player.songId;
  doublesCache[id] ??= (async () => {
    const vocals = await player.loadStem("vocals");
    const samples = new Float32Array(vocals.length);
    for (let c = 0; c < vocals.numberOfChannels; c++) {
      const ch = vocals.getChannelData(c);
      for (let i = 0; i < ch.length; i++) samples[i] += ch[i] / vocals.numberOfChannels;
    }
    const worker = new Worker(new URL("./pitch/doubles.worker.js", import.meta.url), { type: "module" });
    try {
      const { up, down } = await new Promise((resolve, reject) => {
        worker.onmessage = (e) => (e.data.error ? reject(new Error(e.data.error)) : resolve(e.data));
        worker.onerror = (e) => reject(new Error(e.message || "couldn’t make the vocal doubles"));
        worker.postMessage({ samples, sampleRate: vocals.sampleRate, cents: DOUBLE_CENTS }, [samples.buffer]);
      });
      const toBuffer = (data) => {
        const buffer = player.ensureContext().createBuffer(1, data.length, vocals.sampleRate);
        buffer.copyToChannel(data, 0);
        return buffer;
      };
      return { up: toBuffer(up), down: toBuffer(down) };
    } finally {
      worker.terminate();
    }
  })().catch((err) => {
    delete doublesCache[id]; // try again next time
    throw err;
  });
  return doublesCache[id];
}

/** The doubles as two extra layers for player.play, gated to where the take has singing. */
async function doubleLayers(musicGain) {
  if (!els.doubles.checked || !player.stems.includes("vocals") || !take) return [];
  const t = take;
  let parts;
  try {
    parts = await Promise.all([vocalDoubles(), doublesVolume(musicGain), takeGate(t)]);
  } catch (err) {
    // Listen back without them rather than not at all.
    els.takeInfo.textContent = `${t.info} · couldn’t make the vocal doubles: ${err.message}`;
    return [];
  }
  const [{ up, down }, volume, gate] = parts;
  return [
    { buffer: up, volume, pan: -1, gate },
    { buffer: down, volume, pan: 1, gate },
  ];
}

/** Gain that puts each copy DOUBLES_BELOW_DB under the music. */
async function doublesVolume(musicGain) {
  const id = player.songId;
  if (!(id in vocalLevels)) {
    const [vocals, music] = await Promise.all([
      player.loadStem("vocals"),
      player.stems.includes("instrumental") ? player.loadStem("instrumental") : null,
    ]);
    vocalLevels[id] = { vocals: levelOf(vocals), instrumental: music ? levelOf(music) : -20 };
  }
  const { vocals, instrumental } = vocalLevels[id];
  return harmonyGain(vocals, instrumental, musicGain, { belowDb: DOUBLES_BELOW_DB, min: 0.02, max: 2 });
}
let vocalLevels = {}; // songId -> { vocals, instrumental }: active levels in dB

const levelOf = (buffer) => activeLevelDb(Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c)), buffer.sampleRate);

/** Where the take has singing, as a gate for the doubles (in song time). */
async function takeGate(t) {
  if (!t.gate) {
    const buffer = await takeBuffer(t);
    t.gate = { curve: voiceGate(buffer.getChannelData(0), buffer.sampleRate), step: 0.02, at: t.from };
  }
  return t.gate;
}

const MUSIC_VOLUME = 0.7; // the instrumental under a take
/** Play the last take from where it was sung, over the music if "With the music" is ticked.
 * The player keeps the piano roll and the singer's pitch line moving with the voice. */
async function listenBack(at = take?.from) {
  if (!take) return;
  finishTake();
  listening = true;
  els.listen.textContent = "⏹ Stop listening";
  // A take started during the play-in lead can begin just before 0:00; skip that bit.
  const from = Math.max(0, take.from, at);
  const t = take;
  try {
    const buffer = await takeBuffer(t);
    if (!listening || take !== t) return;
    await player.play({ from, ...(await backing()) });
    if (!listening || take !== t) return;
    // Schedule the voice on the music's clock, at the exact moment the music starts.
    startTakeSource(buffer, player.startedAt, from - t.from);
  } catch (err) {
    els.info.textContent = err.message;
    stopListening();
  }
}

function stopListening() {
  if (!listening) return;
  listening = false;
  stopTakeSource();
  player.stop();
  els.listen.textContent = "🎧 Listen back";
  update(player.time, false);
}

function update(t, playing = player.playing) {
  const wasListening = listening;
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
  // Start and Listen back are separate: Start only shows Pause while you're singing, and
  // Listen back waits until the song is stopped.
  const singing = playing && !listening;
  els.play.textContent = singing ? "⏸ Pause" : "▶ Start";
  els.listen.disabled = !take || singing;
  screen.render(t, duration);
  if (playing) {
    songBook.close();
    scoreCard.hidden = true;
  }
  // A song played through to the end (not a listen-back): show the score, then the next song.
  const ended = wasPlaying && !playing && !wasListening && t >= duration - 0.01;
  wasPlaying = playing && !listening;
  if (ended) {
    showScoreCard();
    songBook.songEnded();
  }
}

/** The big score at the end of a song, like the machines show. */
function showScoreCard() {
  const s = keeper?.summary();
  if (!s || s.score === null) return;
  scoreCard.replaceChildren();
  const label = document.createElement("div");
  label.className = "kscore-label";
  label.textContent = "YOUR SCORE";
  const value = document.createElement("div");
  value.className = "kscore-value";
  value.textContent = String(s.score);
  const notes = document.createElement("div");
  notes.className = "kscore-notes";
  notes.textContent = `${s.notesHit} of ${s.notesTotal} notes hit`;
  scoreCard.append(label, value, notes);
  scoreCard.hidden = false;
}

async function selectSong(id) {
  player.stop();
  els.play.disabled = els.restart.disabled = true;
  els.info.textContent = "Loading…";
  try {
    const melody = await player.load(id);
    screen.setSong(melody, lyricLines(melody));
    songBook.showCurrent(id);
    scoreCard.hidden = true;
    keeper = new ScoreKeeper(melody);
    trail = [];
    clearTake();
    els.doublesLabel.hidden = !player.stems.includes("vocals");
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
    // Karaoke: always sing over the instrumental when the song has one.
    const stem = player.stems.includes("instrumental") ? "instrumental" : null;
    // The melody synth only stands in for songs that have no instrumental.
    await player.play({ from, stem, synth: stem === null });
    startTake();
  } catch (err) {
    els.info.textContent = err.message;
    update(player.time, false);
  }
}

els.play.addEventListener("click", () => {
  if (listening) {
    // Start while listening back: stop the take and sing from that spot.
    const at = player.time;
    stopListening();
    play(at >= player.duration ? 0 : at);
  } else if (player.playing) {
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
els.listen.addEventListener("click", () => (listening ? stopListening() : listenBack()));
els.doubles.addEventListener("change", () => listening && els.music.dispatchEvent(new Event("change")));
els.music.addEventListener("change", () => {
  // Restart from the same spot with or without the music.
  if (!listening) return;
  const at = player.time;
  stopListening();
  listenBack(at);
});
els.tuned.addEventListener("change", () => {
  updateSaveLink();
  swapListeningSource();
});
window.addEventListener("resize", () => update(player.time));
$("songs-btn").addEventListener("click", () => songBook.toggle());
$("reserve-btn").addEventListener("click", () => songBook.reserve());
$("unreserve-btn").addEventListener("click", () => songBook.unreserve());

export async function initReference() {
  try {
    const songs = await loadSongIndex();
    for (const s of songs) els.song.add(new Option(s.artist ? `${s.title} (${s.artist})` : s.title, s.id));
    songBook.setSongs(songs);
    if (songs.length) {
      await selectSong(songs[0].id);
      songBook.open();
    } else els.info.textContent = "No songs yet. Add one with tools/midi-to-melody.js or tools/extract/extract_melody.py.";
  } catch (err) {
    els.info.textContent = err.message;
  }
}
