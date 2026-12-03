import { PitchTracker } from "./pitch/tracker.js";
import { midiToNoteName } from "./pitch/notes.js";
import { initReference } from "./reference.js";

const $ = (id) => document.getElementById(id);
const els = {
  micBtn: $("mic-btn"),
  toneBtn: $("tone-btn"),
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
  if (pitch) {
    const cls = centsClass(pitch.cents);
    els.note.textContent = pitch.name;
    els.note.className = `note ${cls}`;
    els.needle.className = `needle ${cls}`;
    // Map -50..+50 cents onto 0..100% of the meter width.
    els.needle.style.left = `${50 + pitch.cents}%`;
    const sign = pitch.cents >= 0 ? "+" : "−";
    const hint = cls === "good" ? "in tune" : pitch.cents > 0 ? "sharp: go a little lower" : "flat: go a little higher";
    els.cents.textContent = `${sign}${Math.abs(pitch.cents).toFixed(0)}¢ (${hint})`;
    els.freq.textContent = `${pitch.frequency.toFixed(1)} Hz`;
  } else {
    els.note.className = "note idle";
    els.needle.className = "needle idle";
    els.cents.innerHTML = "&nbsp;";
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

const tracker = new PitchTracker(render);

function setRunning(mode) {
  els.micBtn.disabled = mode === "mic";
  els.toneBtn.disabled = mode === "tone";
  els.stopBtn.disabled = mode === null;
  els.toneControls.hidden = mode !== "tone";
}

async function start(source) {
  try {
    history = [];
    await tracker.start({ source, toneFrequency: Number(els.toneSlider.value) });
    setRunning(source);
    els.status.textContent =
      source === "mic"
        ? "Listening… sing or hum a steady note. Headphones help if music is playing."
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
}

els.micBtn.addEventListener("click", () => start("mic"));
els.toneBtn.addEventListener("click", () => start("tone"));
els.stopBtn.addEventListener("click", async () => {
  await tracker.stop();
  setRunning(null);
  render({ time: 0, volume: 0, clarity: 0, pitch: null });
  els.status.textContent = "Stopped.";
});
els.toneSlider.addEventListener("input", () => {
  const f = Number(els.toneSlider.value);
  els.toneLabel.textContent = `${f.toFixed(1)} Hz`;
  tracker.setToneFrequency(f);
});

drawHistory(0);
initReference();
