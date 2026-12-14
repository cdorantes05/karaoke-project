import liveTuneUrl from "./pitch/livetune.worklet.js?worker&url";
import { PitchTracker } from "./pitch/tracker.js";
// Vite bundles the live-correction worklet (and pitchy with it) into its own file and gives its URL.
import { midiToNoteName } from "./pitch/notes.js";
import { initReference, scoreFrame, setVoiceStream, isListeningBack, setVoiceSettings, setTuneStrength, setOutputDevice } from "./reference.js";
import { styleSettings } from "./pitch/voicefx.js";

const $ = (id) => document.getElementById(id);
const els = {
  micBtn: $("mic-btn"),
  monitor: $("monitor-check"),
  input: $("input-select"),
  output: $("output-select"),
  outputLabel: $("output-label"),
  toneBtn: $("tone-btn"),
  tuneStrength: $("tune-strength"),
  tuneStrengthLabel: $("tune-strength-label"),
  stopBtn: $("stop-btn"),
  toneControls: $("tone-controls"),
  toneSlider: $("tone-slider"),
  toneLabel: $("tone-label"),
  note: $("note"),
  needle: $("needle"),
  cents: $("cents"),
  freq: $("freq"),
  clarity: $("clarity"),
  volBar: $("vol-bar"),
  status: $("status"),
  canvas: $("history"),
  micLamp: $("mic-lamp"),
};

const IN_TUNE_CENTS = 15; // green within this; yellow up to 30; red beyond
const HISTORY_SECONDS = 8;
let history = []; // { time, midi } with midi = null for silence

function centsClass(cents) {
  const a = Math.abs(cents);
  if (a <= IN_TUNE_CENTS) return "good";
  if (a <= 30) return "close";
  return "off";
}

function render(reading) {
  els.volBar.style.width = `${Math.min(100, reading.volume * 400)}%`;
  els.clarity.textContent = reading.clarity ? reading.clarity.toFixed(2) : "–";

  const { pitch } = reading;
  // While a song plays, judge against the song's note instead of the nearest note.
  const target = scoreFrame(reading);
  // Live autotune tunes to the song's note, or the nearest semitone when there isn't one,
  // and goes quiet while a take plays back.
  tracker.setMonitorTarget(target ? target.note.midi : null);
  tracker.setMonitorMuted(isListeningBack());
  if (pitch) {
    const cents = target ? target.cents : pitch.cents;
    const cls = target ? target.grade : centsClass(cents);
    els.note.textContent = pitch.name;
    els.note.className = `note ${cls}`;
    els.needle.className = `needle ${cls}`;
    // Map -50..+50 cents onto 0..100% of the meter width (pinned at the ends).
    els.needle.style.left = `${50 + Math.max(-50, Math.min(50, cents))}%`;
    const sign = cents >= 0 ? "+" : "−";
    const wrongNote = Math.abs(cents) >= 100;
    const hint = cls === "good" ? "in tune" : cents > 0 ? `sharp: go ${wrongNote ? "" : "a little "}lower` : `flat: go ${wrongNote ? "" : "a little "}higher`;
    const octave = target && target.octaves && cls !== "off" ? ` (an octave ${target.octaves < 0 ? "below" : "above"} is fine)` : "";
    const prefix = target ? `Target ${midiToNoteName(target.note.midi)}${octave}: ` : "";
    const distance = wrongNote
      ? `${sign}${Math.round(Math.abs(cents) / 100)} semitone${Math.round(Math.abs(cents) / 100) === 1 ? "" : "s"}`
      : `${sign}${Math.abs(cents).toFixed(0)}¢`;
    els.cents.textContent = `${prefix}${distance} (${hint})`;
    els.freq.textContent = `${pitch.frequency.toFixed(1)} Hz`;
  } else {
    els.note.className = "note idle";
    els.needle.className = "needle idle";
    els.cents.textContent = target ? `Target ${midiToNoteName(target.note.midi)}: sing!` : "\u00a0";
    els.freq.textContent = "–";
  }

  history.push({ time: reading.time, midi: pitch ? pitch.midiExact : null, cents: pitch?.cents ?? 0 });
  history = history.filter((h) => h.time >= reading.time - HISTORY_SECONDS);
  drawHistory(reading.time);
}

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function drawHistory(now) {
  const canvas = els.canvas;
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // Vertical range: center on recent notes, show at least 1 octave.
  const voiced = history.filter((p) => p.midi !== null).map((p) => p.midi);
  let lo = 57, hi = 69; // A3..A4 default
  if (voiced.length) {
    const mid = (Math.min(...voiced) + Math.max(...voiced)) / 2;
    const span = Math.max(12, Math.max(...voiced) - Math.min(...voiced) + 4);
    lo = Math.floor(mid - span / 2);
    hi = Math.ceil(mid + span / 2);
  }
  const y = (midi) => h - ((midi - lo) / (hi - lo)) * h;
  const x = (t) => w - ((now - t) / HISTORY_SECONDS) * w;

  // Semitone grid with note labels.
  ctx.font = "11px system-ui, sans-serif";
  for (let m = lo; m <= hi; m++) {
    const isC = ((m % 12) + 12) % 12 === 0;
    ctx.strokeStyle = cssVar(isC ? "--grid-strong" : "--grid");
    ctx.beginPath();
    ctx.moveTo(32, y(m));
    ctx.lineTo(w, y(m));
    ctx.stroke();
    ctx.fillStyle = cssVar("--muted");
    ctx.fillText(midiToNoteName(m), 2, y(m) + 4);
  }

  // Pitch trace, colored by how in-tune each segment is.
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  for (let i = 1; i < history.length; i++) {
    const a = history[i - 1];
    const b = history[i];
    if (a.midi === null || b.midi === null) continue;
    ctx.strokeStyle = cssVar(`--${centsClass(b.cents)}`);
    ctx.beginPath();
    ctx.moveTo(x(a.time), y(a.midi));
    ctx.lineTo(x(b.time), y(b.midi));
    ctx.stroke();
  }
}

const tracker = new PitchTracker(render, { liveTuneUrl });

function setRunning(mode) {
  els.micBtn.disabled = mode === "mic";
  els.toneBtn.disabled = mode === "tone";
  els.stopBtn.disabled = mode === null;
  els.toneControls.hidden = mode !== "tone";
  els.micLamp.classList.toggle("on", mode !== null);
  els.micLamp.setAttribute("aria-label", mode ? "Microphone on" : "Microphone off");
}

async function start(source) {
  try {
    history = [];
    await tracker.start({ source, toneFrequency: Number(els.toneSlider.value), deviceId: els.input.value || localStorage.getItem("inputDevice") || "" });
    if (source === "mic") listDevices(); // device names only show once the mic is allowed
    setVoiceStream(tracker.recordStream, tracker.inputLabel);
    setRunning(source);
    els.status.textContent =
      source === "mic"
        ? tracker.recordFiltered
          ? "Mic on. Pick a song and press START. Headphones give the cleanest recording."
          : "Mic on. Wear headphones: this browser can’t keep the song out of your recording."
        : "Playing a test tone. Move the slider; the readout should match it exactly.";
  } catch (err) {
    setRunning(null);
    els.status.textContent =
      err.name === "NotAllowedError"
        ? "Microphone access was blocked. Allow it in your browser’s site settings and try again."
        : err.name === "NotFoundError"
          ? "No microphone found. Plug one in and try again."
          : `Couldn’t start audio: ${err.message}`;
  }
  return tracker.running;
}

async function stopAudio(message = "Mic off.") {
  await tracker.stop();
  setVoiceStream(null);
  setRunning(null);
  render({ time: 0, volume: 0, clarity: 0, pitch: null });
  els.status.textContent = message;
}

els.micBtn.addEventListener("click", () => start("mic"));
els.toneBtn.addEventListener("click", () => start("tone"));
els.stopBtn.addEventListener("click", () => stopAudio());
// Live autotune: hear yourself tuned while you sing.
els.monitor.addEventListener("change", async () => {
  try {
    await tracker.setMonitor(els.monitor.checked);
    if (els.monitor.checked && !tracker.running) els.status.textContent = "Live autotune is on: press MIC ON to hear yourself.";
  } catch (err) {
    els.monitor.checked = false;
    els.status.textContent = `Couldn’t start live autotune: ${err.message}`;
  }
});

// Input and output devices, remembered between visits.
const canPickOutput = typeof AudioContext !== "undefined" && "setSinkId" in AudioContext.prototype;
els.outputLabel.hidden = !canPickOutput; // Safari and Firefox always use the system output
async function listDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const devices = await navigator.mediaDevices.enumerateDevices();
  const fill = (select, kind, fallback, saved) => {
    const current = select.value || localStorage.getItem(saved) || "";
    select.replaceChildren(new Option(fallback, ""));
    let n = 0;
    for (const d of devices) {
      if (d.kind !== kind || !d.deviceId || d.deviceId === "default" || d.deviceId === "communications") continue;
      select.add(new Option(d.label || `${kind === "audioinput" ? "Microphone" : "Output"} ${++n}`, d.deviceId));
    }
    select.value = [...select.options].some((o) => o.value === current) ? current : "";
  };
  fill(els.input, "audioinput", "Default microphone", "inputDevice");
  if (canPickOutput) fill(els.output, "audiooutput", "Default output", "outputDevice");
}
async function applyOutput() {
  try {
    await Promise.all([tracker.setOutput(els.output.value), setOutputDevice(els.output.value)]);
  } catch (err) {
    els.status.textContent = `Couldn’t switch the output: ${err.message}`;
  }
}
els.input.addEventListener("change", () => {
  localStorage.setItem("inputDevice", els.input.value);
  if (els.micBtn.disabled) start("mic"); // the mic is on: switch to the new one
});
els.output.addEventListener("change", () => {
  localStorage.setItem("outputDevice", els.output.value);
  applyOutput();
});
navigator.mediaDevices?.addEventListener?.("devicechange", listDevices);
listDevices().then(() => canPickOutput && els.output.value && applyOutput());

// Vocal style: always the pop preset, for live autotune and the takes.
const voiceSettings = styleSettings("pop");
tracker.setVoiceSettings(voiceSettings);
setVoiceSettings(voiceSettings);
localStorage.removeItem("voiceStyle"); // left over from when the style could be picked

// Tuning strength: how far the voice is moved onto the note, live and in takes, remembered too.
// Starts at 70% (index.html) so the voice keeps some of its own pitch. The key changed when the
// default went from 100% to 70%, so a slider saved at the old default starts at 70% once.
const STRENGTH_KEY = "tuneStrength70";
localStorage.removeItem("tuneStrength");
const savedStrength = Number(localStorage.getItem(STRENGTH_KEY));
if (localStorage.getItem(STRENGTH_KEY) !== null && savedStrength >= 0 && savedStrength <= 100) els.tuneStrength.value = savedStrength;
function applyTuneStrength(final) {
  const percent = Number(els.tuneStrength.value);
  els.tuneStrengthLabel.textContent = `${percent}%`;
  tracker.setTuneStrength(percent / 100); // live: follows the slider as it moves
  if (final) {
    localStorage.setItem(STRENGTH_KEY, percent);
    setTuneStrength(percent / 100); // takes: re-tuned once the slider is let go
  }
}
applyTuneStrength(true);
els.tuneStrength.addEventListener("input", () => applyTuneStrength(false));
els.tuneStrength.addEventListener("change", () => applyTuneStrength(true));

els.toneSlider.addEventListener("input", () => {
  const f = Number(els.toneSlider.value);
  els.toneLabel.textContent = `${f.toFixed(1)} Hz`;
  tracker.setToneFrequency(f);
});

drawHistory(0);
// START turns the mic on for the song, and PAUSE or the song ending turns it off again.
initReference({
  isOn: () => tracker.running,
  start: () => start("mic"),
  stop: () => stopAudio("Mic off. Press START to sing again."),
});
