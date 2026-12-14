// Pitch Hero's screen: a note highway in perspective, drawn on a canvas over the karaoke TV.
// Each semitone of the song has a lane (low notes left, high notes right); notes slide down
// toward the strike line, and the singer's voice is the glowing marker on that line. Sparks
// fly while the voice is on the note, judgments pop up as notes end, and the score, the
// multiplier and the rock meter sit on either side.

import { midiToNoteName } from "../pitch/notes.js";
import { laneRange, STREAK_PER_STEP, MAX_MULTIPLIER } from "./game.js";

const LOOKAHEAD = 2.6; // seconds of song shown between the strike line and the horizon
const BEHIND = 0.12; // a sliver of road past the strike line (as a share of LOOKAHEAD)
const DEPTH = 3.2; // perspective strength: the horizon is 1 / (1 + DEPTH) as wide as the strike line
const HORIZON = 0.25; // horizon height, as a share of the canvas
const STRIKE = 0.79; // strike line height
const ROAD = 0.42; // half the road's width at the strike line, as a share of the canvas width
const NOTE_WIDTH = 0.72; // share of a lane a note fills
const VOICE_HOLD = 0.35; // seconds the voice marker lingers (faded) after the singer stops
const COLORS = { good: "#3ccf7a", close: "#f0c03c", off: "#ff6b6b" };
const JUDGMENT_COLORS = { PERFECT: "#7dffb0", GREAT: "#8fe8ff", OK: "#ffe95a", MISS: "#ff6b6b" };

/** Lane colour for a MIDI note: one hue per pitch class, so octaves share a colour. */
function laneColor(midi, light = 58) {
  const pc = ((Math.round(midi) % 12) + 12) % 12;
  return `hsl(${(pc * 30 + 140) % 360} 85% ${light}%)`;
}

export class Highway {
  constructor(canvas) {
    this.canvas = canvas;
    this.melody = null;
    this.particles = [];
    this.popups = [];
    this.voice = null; // { midi (lane), grade, at (performance.now) }
    this.voiceX = null; // smoothed lane position of the marker
    this.lastFrame = performance.now();
    this.lastStreakShout = 0;
  }

  setMelody(melody) {
    this.melody = melody;
    this.reset();
  }

  reset() {
    this.particles = [];
    this.popups = [];
    this.voice = null;
    this.voiceX = null;
    this.lastStreakShout = 0;
  }

  /** The singer's pitch now, as a lane (fractional MIDI already folded by voiceLane), or null. */
  setVoice(lane, grade) {
    if (lane === null) return;
    this.voice = { midi: lane, grade, at: performance.now() };
  }

  /** Show judgments that just happened (from HeroGame.takeEvents()). */
  addJudgments(events, game) {
    for (const e of events) {
      const note = this.melody.notes[e.index];
      this.popups.push({ text: e.name, midi: note.midi, born: performance.now(), color: JUDGMENT_COLORS[e.name] });
      if (e.name !== "MISS") this.burst(note.midi, e.name === "PERFECT" ? 26 : 14, laneColor(note.midi, 70));
    }
    const shout = Math.floor(game.streak / 25) * 25;
    if (shout >= 25 && shout > this.lastStreakShout) {
      this.popups.push({ text: `${shout} NOTE STREAK!`, midi: null, born: performance.now(), color: "#ffe95a", big: true });
    }
    this.lastStreakShout = game.streak === 0 ? 0 : Math.max(this.lastStreakShout, shout);
  }

  // --- geometry ---------------------------------------------------------------

  layout() {
    const canvas = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { low, high } = laneRange(this.melody);
    return { ctx, w, h, low, high, lanes: high - low + 1, cx: w / 2, half: w * ROAD, top: h * HORIZON, strike: h * STRIKE };
  }

  /** Screen point for lane position u (-1..1 across the road) at depth z (0 = strike line, 1 = horizon). */
  point(g, u, z) {
    const s = 1 / (1 + DEPTH * z);
    const sFar = 1 / (1 + DEPTH);
    return { x: g.cx + u * g.half * s, y: g.top + (g.strike - g.top) * ((s - sFar) / (1 - sFar)), s };
  }

  /** Lane position (-1..1) of the centre of a MIDI note's lane. */
  laneU(g, midi) {
    return -1 + (2 * (midi - g.low + 0.5)) / g.lanes;
  }

  /** Fill the road strip from u0 to u1 between depths z0 and z1. */
  strip(g, u0, u1, z0, z1) {
    const a = this.point(g, u0, z0);
    const b = this.point(g, u1, z0);
    const c = this.point(g, u1, z1);
    const d = this.point(g, u0, z1);
    const { ctx } = g;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(c.x, c.y);
    ctx.lineTo(d.x, d.y);
    ctx.closePath();
  }

  // --- drawing --------------------------------------------------------------

  /** Draw the frame for song time t. game: the HeroGame (for the score and current note). */
  draw(t, game) {
    if (!this.melody) return;
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    const g = this.layout();
    const { ctx, w, h } = g;
    ctx.clearRect(0, 0, w, h);

    // Dim the scenery so the road stands out.
    const shade = ctx.createLinearGradient(0, 0, 0, h);
    shade.addColorStop(0, "rgba(5, 3, 20, 0.35)");
    shade.addColorStop(1, "rgba(5, 3, 20, 0.75)");
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, w, h);

    this.drawRoad(g, t);
    this.drawNotes(g, t, game);
    this.drawStrikeLine(g, t, game);
    this.drawVoice(g, game, now, dt);
    this.drawParticles(g, dt);
    this.drawPopups(g, now);
    this.drawHud(g, game);
  }

  drawRoad(g, t) {
    const { ctx } = g;
    const zMin = -BEHIND;
    // The road itself.
    this.strip(g, -1.04, 1.04, zMin, 1);
    const road = ctx.createLinearGradient(0, g.top, 0, g.strike);
    road.addColorStop(0, "rgba(20, 14, 50, 0.4)");
    road.addColorStop(1, "rgba(25, 18, 60, 0.92)");
    ctx.fillStyle = road;
    ctx.fill();

    // Lanes: black-key lanes a little darker, dividers between them.
    for (let m = g.low; m <= g.high; m++) {
      const u0 = -1 + (2 * (m - g.low)) / g.lanes;
      const u1 = u0 + 2 / g.lanes;
      if ([1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12)) {
        this.strip(g, u0, u1, zMin, 1);
        ctx.fillStyle = "rgba(0, 0, 0, 0.28)";
        ctx.fill();
      }
      const a = this.point(g, u0, zMin);
      const b = this.point(g, u0, 1);
      ctx.strokeStyle = ((m % 12) + 12) % 12 === 0 ? "rgba(180, 160, 255, 0.45)" : "rgba(180, 160, 255, 0.16)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    // Glowing rails along the edges.
    for (const u of [-1.04, 1.04]) {
      const a = this.point(g, u, zMin);
      const b = this.point(g, u, 1);
      ctx.strokeStyle = "rgba(143, 232, 255, 0.8)";
      ctx.lineWidth = 3;
      ctx.shadowColor = "#8fe8ff";
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    // Fret lines every half second, sliding toward the singer so the road feels like it's moving.
    const step = 0.5;
    for (let k = Math.ceil((t + zMin * LOOKAHEAD) / step); k * step <= t + LOOKAHEAD; k++) {
      const z = (k * step - t) / LOOKAHEAD;
      const a = this.point(g, -1.04, z);
      const b = this.point(g, 1.04, z);
      ctx.strokeStyle = `rgba(255, 255, 255, ${(k % 2 ? 0.07 : 0.16) * (1 - z * 0.6)})`;
      ctx.lineWidth = k % 2 ? 1 : 2 * a.s;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }

  drawNotes(g, t, game) {
    const { ctx } = g;
    const notes = this.melody.notes;
    const zMin = -BEHIND;
    // Far notes first so near ones draw on top.
    const visible = [];
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (n.start - t > LOOKAHEAD) break;
      if (n.end - t < zMin * LOOKAHEAD) continue;
      visible.push(i);
    }
    visible.reverse();
    for (const i of visible) {
      const n = notes[i];
      const u = this.laneU(g, n.midi);
      const half = NOTE_WIDTH / g.lanes;
      const z0 = Math.max(zMin, (n.start - t) / LOOKAHEAD);
      const z1 = Math.min(1, (n.end - t) / LOOKAHEAD);
      const judged = game.judged.get(i);
      const holding = game.onNote?.index === i;
      const missed = judged === "MISS";
      const fade = Math.min(1, Math.max(0.15, 1.1 - z0)); // fade in from the horizon

      // The sustain: a strip as long as the note.
      this.strip(g, u - half, u + half, z0, z1);
      ctx.globalAlpha = fade * (missed ? 0.35 : 0.85);
      ctx.fillStyle = missed ? "#555068" : laneColor(n.midi, holding ? 72 : 50);
      if (holding) {
        ctx.shadowColor = laneColor(n.midi, 70);
        ctx.shadowBlur = 18;
      }
      ctx.fill();
      ctx.shadowBlur = 0;
      // A bright core line down the middle of the sustain.
      const c0 = this.point(g, u, z0);
      const c1 = this.point(g, u, z1);
      ctx.strokeStyle = missed ? "rgba(255,255,255,0.15)" : "rgba(255,255,255,0.55)";
      ctx.lineWidth = Math.max(1, 3 * c0.s);
      ctx.beginPath();
      ctx.moveTo(c0.x, c0.y);
      ctx.lineTo(c1.x, c1.y);
      ctx.stroke();

      // The gem at the head, until it reaches the strike line.
      if (n.start >= t - 0.04) {
        const p = this.point(g, u, (n.start - t) / LOOKAHEAD);
        const rx = (g.half * 2 * p.s) / g.lanes * 0.48;
        const ry = rx * 0.55;
        ctx.fillStyle = laneColor(n.midi, 55);
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = Math.max(1, 2.5 * p.s);
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "rgba(255,255,255,0.7)";
        ctx.beginPath();
        ctx.ellipse(p.x - rx * 0.25, p.y - ry * 0.3, rx * 0.35, ry * 0.3, 0, 0, Math.PI * 2);
        ctx.fill();

        // The syllable sung on this note, above its gem.
        if (n.lyric && p.s > 0.35) {
          const size = Math.max(9, 20 * p.s);
          ctx.font = `bold ${size}px "Arial Rounded MT Bold", "Arial Black", Arial, sans-serif`;
          ctx.textAlign = "center";
          ctx.lineWidth = 3;
          ctx.strokeStyle = "#05030a";
          ctx.fillStyle = "#fff";
          const text = n.lyric.replace(/-$/, "");
          ctx.strokeText(text, p.x, p.y - ry - 4);
          ctx.fillText(text, p.x, p.y - ry - 4);
        }
      }
      ctx.globalAlpha = 1;
    }
  }

  drawStrikeLine(g, t, game) {
    const { ctx } = g;
    const a = this.point(g, -1.04, 0);
    const b = this.point(g, 1.04, 0);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
    ctx.lineWidth = 4;
    ctx.shadowColor = "#fff";
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.shadowBlur = 0;

    // A ring on the lane to sing now (or next), pulsing in time.
    const notes = this.melody.notes;
    const due = notes.find((n) => n.end > t);
    if (due && due.start - t < LOOKAHEAD * 0.6) {
      const p = this.point(g, this.laneU(g, due.midi), 0);
      const r = (g.half / g.lanes) * 0.95;
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 120);
      ctx.strokeStyle = laneColor(due.midi, 70);
      ctx.lineWidth = 3;
      ctx.globalAlpha = due.start <= t ? 1 : 0.4 + 0.3 * pulse;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, r, r * 0.5, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Note names under the strike line (every lane when there's room, else just the Cs).
    const laneW = (2 * g.half) / g.lanes;
    ctx.font = `${Math.min(12, laneW * 0.42)}px Verdana, sans-serif`;
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(220, 210, 255, 0.75)";
    for (let m = g.low; m <= g.high; m++) {
      if (laneW < 22 && ((m % 12) + 12) % 12 !== 0) continue;
      const p = this.point(g, this.laneU(g, m), 0);
      ctx.fillText(midiToNoteName(m), p.x, p.y + 18);
    }
  }

  drawVoice(g, game, now, dt) {
    const { ctx } = g;
    const v = this.voice;
    const age = v ? (now - v.at) / 1000 : Infinity;
    if (age > VOICE_HOLD) {
      this.voiceX = null;
      return;
    }
    // Glide toward the new pitch so the marker doesn't jitter.
    this.voiceX = this.voiceX === null ? v.midi : this.voiceX + (v.midi - this.voiceX) * Math.min(1, dt * 25);
    const p = this.point(g, this.laneU(g, this.voiceX), 0);
    const color = COLORS[v.grade] ?? "#d9d0ff";
    const alpha = age < 0.12 ? 1 : 1 - (age - 0.12) / (VOICE_HOLD - 0.12);
    const r = Math.max(8, (g.half / g.lanes) * 0.6);
    ctx.globalAlpha = alpha;

    // A beam up the lane while on the note.
    if (game.onNote) {
      const top = this.point(g, this.laneU(g, this.voiceX), 0.35);
      const beam = ctx.createLinearGradient(0, p.y, 0, top.y);
      beam.addColorStop(0, color);
      beam.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = beam;
      ctx.fillRect(p.x - r * 0.5, top.y, r, p.y - top.y);
      if (Math.random() < 0.9) this.spark(p.x, p.y, color);
    }

    ctx.shadowColor = color;
    ctx.shadowBlur = 24;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * 0.45, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = "bold 11px Verdana, sans-serif";
    ctx.textAlign = "center";
    ctx.fillStyle = "#fff";
    ctx.fillText("YOU", p.x, p.y + r + 30);
    ctx.globalAlpha = 1;
  }

  // --- effects ----------------------------------------------------------------

  spark(x, y, color) {
    this.particles.push({ x, y, vx: (Math.random() - 0.5) * 160, vy: -120 - Math.random() * 220, life: 0.5 + Math.random() * 0.3, age: 0, color });
  }

  burst(midi, count, color) {
    if (!this.lastGeometry) return;
    const p = this.point(this.lastGeometry, this.laneU(this.lastGeometry, midi), 0);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = 80 + Math.random() * 260;
      this.particles.push({ x: p.x, y: p.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 120, life: 0.6 + Math.random() * 0.4, age: 0, color });
    }
  }

  drawParticles(g, dt) {
    this.lastGeometry = g;
    const { ctx } = g;
    ctx.globalCompositeOperation = "lighter";
    for (const p of this.particles) {
      p.age += dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 500 * dt;
      const a = 1 - p.age / p.life;
      if (a <= 0) continue;
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color;
      ctx.fillRect(p.x - 2, p.y - 2, 4, 4);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    this.particles = this.particles.filter((p) => p.age < p.life).slice(-400);
  }

  drawPopups(g, now) {
    const { ctx } = g;
    ctx.textAlign = "center";
    for (const pop of this.popups) {
      const age = (now - pop.born) / 1000;
      const life = pop.big ? 1.6 : 0.8;
      if (age > life) continue;
      const x = pop.midi === null ? g.cx : this.point(g, this.laneU(g, pop.midi), 0).x;
      const y = pop.midi === null ? g.h * 0.5 : g.strike - 30 - age * 60;
      const size = pop.big ? 30 : 18;
      ctx.globalAlpha = 1 - age / life;
      ctx.font = `bold ${size * (1 + Math.max(0, 0.15 - age) * 2)}px "Arial Black", Arial, sans-serif`;
      ctx.lineWidth = 4;
      ctx.strokeStyle = "#05030a";
      ctx.fillStyle = pop.color;
      ctx.strokeText(pop.text, x, y);
      ctx.fillText(pop.text, x, y);
    }
    ctx.globalAlpha = 1;
    this.popups = this.popups.filter((p) => (now - p.born) / 1000 < (p.big ? 1.6 : 0.8));
  }

  drawHud(g, game) {
    const { ctx, w, h } = g;
    const side = Math.max(70, (w - 2 * g.half) / 2 - 16);
    const x = 14;
    const y = h * 0.42;

    // Score.
    ctx.textAlign = "left";
    ctx.fillStyle = "#8fe8ff";
    ctx.font = "bold 11px Verdana, sans-serif";
    ctx.fillText("SCORE", x, y);
    ctx.fillStyle = "#fff";
    ctx.font = `bold ${Math.min(30, side * 0.28)}px "Courier New", ui-monospace, monospace`;
    ctx.fillText(String(Math.round(game.points)).padStart(6, "0"), x, y + 28);

    // Multiplier: a ring that fills as the streak builds toward the next step.
    const mult = game.multiplier;
    const r = Math.min(30, side * 0.25);
    const mx = x + r + 2;
    const my = y + 70;
    const progress = mult >= MAX_MULTIPLIER ? 1 : (game.streak % STREAK_PER_STEP) / STREAK_PER_STEP;
    const multColor = ["#ffffff", "#ffb52e", "#3ccf7a", "#c27cff"][mult - 1];
    ctx.lineWidth = 6;
    ctx.strokeStyle = "rgba(255,255,255,0.15)";
    ctx.beginPath();
    ctx.arc(mx, my, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = multColor;
    ctx.shadowColor = multColor;
    ctx.shadowBlur = mult > 1 ? 12 : 0;
    ctx.beginPath();
    ctx.arc(mx, my, r, -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2);
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = multColor;
    ctx.textAlign = "center";
    ctx.font = `bold ${r * 0.8}px "Arial Black", Arial, sans-serif`;
    ctx.fillText(`x${mult}`, mx, my + r * 0.28);
    ctx.textAlign = "left";
    ctx.fillStyle = "#fff";
    ctx.font = "bold 11px Verdana, sans-serif";
    ctx.fillText(`STREAK ${game.streak}`, x, my + r + 20);

    // Rock meter on the right: red → yellow → green, with a needle.
    const mw = 16;
    const mh = Math.min(150, h * 0.32);
    const rx = w - 14 - mw;
    const ry = h * 0.4;
    const meter = ctx.createLinearGradient(0, ry + mh, 0, ry);
    meter.addColorStop(0, "#ff4b4b");
    meter.addColorStop(0.5, "#ffd23a");
    meter.addColorStop(1, "#3ccf7a");
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    ctx.fillRect(rx - 3, ry - 3, mw + 6, mh + 6);
    ctx.fillStyle = meter;
    ctx.fillRect(rx, ry, mw, mh);
    const ny = ry + mh * (1 - game.meter);
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.moveTo(rx - 10, ny - 6);
    ctx.lineTo(rx - 2, ny);
    ctx.lineTo(rx - 10, ny + 6);
    ctx.closePath();
    ctx.fill();
    ctx.textAlign = "right";
    ctx.font = "bold 10px Verdana, sans-serif";
    ctx.fillStyle = "#8fe8ff";
    ctx.fillText("CROWD", rx + mw, ry - 10);
  }
}
