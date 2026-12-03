// Scrolling piano-roll of the reference melody with a fixed playhead.

import { midiToNoteName } from "../pitch/notes.js";
import { noteIndexAt } from "./melody.js";

const WINDOW_SECONDS = 8;
const PLAYHEAD = 0.25; // playhead position as a fraction of the width

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** sung: optional [{ t, midi, grade }] of what the singer sang, drawn over the notes. */
export function drawRoll(canvas, melody, time, sung = []) {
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
  if (!melody) return;

  const lo = melody.range.low - 2;
  const hi = melody.range.high + 2;
  const row = h / (hi - lo + 1);
  const y = (midi) => h - (midi - lo + 0.5) * row; // center of the midi row
  const labelW = 34;
  const pxPerSec = (w - labelW) / WINDOW_SECONDS;
  const x = (t) => labelW + (w - labelW) * PLAYHEAD + (t - time) * pxPerSec;
  const tMin = time - WINDOW_SECONDS * PLAYHEAD;
  const tMax = tMin + WINDOW_SECONDS;

  // Rows: shade black keys, label every row.
  ctx.font = "11px system-ui, sans-serif";
  for (let m = lo; m <= hi; m++) {
    const black = [1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12);
    if (black) {
      ctx.fillStyle = cssVar("--grid");
      ctx.fillRect(labelW, y(m) - row / 2, w - labelW, row);
    }
    if (row >= 11 || m % 12 === 0) {
      ctx.fillStyle = cssVar("--muted");
      ctx.fillText(midiToNoteName(m), 2, y(m) + 4);
    }
  }

  // Notes.
  const current = noteIndexAt(melody, time);
  melody.notes.forEach((note, i) => {
    if (note.end < tMin || note.start > tMax) return;
    const x0 = Math.max(labelW, x(note.start));
    const x1 = x(note.end);
    if (x1 <= labelW) return;
    ctx.fillStyle = cssVar(i === current ? "--accent" : "--note");
    const r = Math.min(6, row / 2 - 1);
    ctx.beginPath();
    ctx.roundRect(x0, y(note.midi) - row / 2 + 1, Math.max(2, x1 - x0), row - 2, r);
    ctx.fill();
    if (note.lyric && x1 - x0 > 14) {
      ctx.fillStyle = cssVar("--note-text");
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, 0, x1 - x0, h);
      ctx.clip();
      ctx.fillText(note.lyric, x0 + 4, y(note.midi) - row / 2 - 3);
      ctx.restore();
    }
  });

  // Studio singer's exact pitch (slides, vibrato), when the melody has a contour.
  if (melody.contour) {
    const { hop, start, midi } = melody.contour;
    ctx.strokeStyle = cssVar("--contour");
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let drawing = false;
    const i0 = Math.max(0, Math.floor((tMin - start) / hop));
    const i1 = Math.min(midi.length - 1, Math.ceil((tMax - start) / hop));
    for (let i = i0; i <= i1; i++) {
      const m = midi[i];
      const px = x(start + i * hop);
      if (m === null || px < labelW) {
        drawing = false;
        continue;
      }
      if (drawing) ctx.lineTo(px, y(m));
      else ctx.moveTo(px, y(m));
      drawing = true;
    }
    ctx.stroke();
  }

  // The singer's pitch, colored by how close it is to the target note.
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  for (let i = 1; i < sung.length; i++) {
    const a = sung[i - 1];
    const b = sung[i];
    // Skip gaps (silence) and jumps between notes, which would draw as vertical bars.
    if (b.t < tMin || b.t - a.t > 0.25 || Math.abs(b.midi - a.midi) > 1.5 || x(a.t) < labelW) continue;
    ctx.strokeStyle = cssVar(`--${b.grade ?? "muted"}`);
    ctx.beginPath();
    ctx.moveTo(x(a.t), y(a.midi));
    ctx.lineTo(x(b.t), y(b.midi));
    ctx.stroke();
  }

  // Playhead.
  ctx.strokeStyle = cssVar("--text");
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x(time), 0);
  ctx.lineTo(x(time), h);
  ctx.stroke();
}
