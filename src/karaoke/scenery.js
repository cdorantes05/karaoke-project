// Animated nature scenery behind the karaoke lyrics, in the spirit of the stock
// lakes, waterfalls and beaches that played behind early-2000s karaoke discs.
//
// If public/backgrounds/nature.mp4 (or .webm) exists it is played instead, so you
// can drop in your own nature footage. Otherwise a set of painted scenes is drawn
// on a canvas, slowly panning and cross-fading from one to the next.

const W = 480; // drawn small and scaled up: soft, a bit like an old TV
const H = 270;
const SCENE_SECONDS = 22;
const FADE_SECONDS = 3;
const FPS = 30;
const VIDEO_SOURCES = ["/backgrounds/nature.mp4", "/backgrounds/nature.webm"];

const SCENES = [
  {
    name: "Golden lake",
    seed: 3,
    sky: ["#3b2a6b", "#c4577a", "#ffb35c"],
    sun: { x: 0.5, y: 0.3, r: 22, color: "#fff1b8", glow: "rgba(255,190,90,0.55)" },
    clouds: "rgba(255,170,190,0.35)",
    mountains: ["#7a4f86", "#4d3266", "#2a1d40"],
    water: ["#e8935f", "#3a2450"],
    trees: "pine",
    treeColor: "#160f22",
  },
  {
    name: "Mountain falls",
    seed: 11,
    sky: ["#3f86d8", "#86c3f0", "#d9f1ff"],
    sun: { x: 0.18, y: 0.18, r: 15, color: "#fffef0", glow: "rgba(255,255,220,0.45)" },
    clouds: "rgba(255,255,255,0.8)",
    mountains: ["#9fb9d6", "#5f8a74", "#2f5a3c"],
    water: ["#4fa3b8", "#1d4a52"],
    trees: "pine",
    treeColor: "#163322",
    waterfall: 0.6,
  },
  {
    name: "Tropical lagoon",
    seed: 7,
    sky: ["#1f8fe0", "#6fd0ff", "#e6fbff"],
    sun: { x: 0.8, y: 0.2, r: 17, color: "#ffffff", glow: "rgba(255,255,200,0.5)" },
    clouds: "rgba(255,255,255,0.85)",
    mountains: ["#8fc6c8", "#4f9a7a", "#2c6e4c"],
    water: ["#3fe0d0", "#0b6c96"],
    trees: "palm",
    treeColor: "#1c3a1c",
    sand: "#f1dca0",
  },
  {
    name: "Twilight valley",
    seed: 19,
    sky: ["#0b0b2e", "#2c2370", "#7b4fa8"],
    sun: { x: 0.72, y: 0.22, r: 12, color: "#f6f3ff", glow: "rgba(200,200,255,0.4)" },
    stars: true,
    clouds: "rgba(150,130,220,0.18)",
    mountains: ["#3c3277", "#272056", "#151033"],
    water: ["#4a3a8c", "#0d0a26"],
    trees: "pine",
    treeColor: "#07051a",
  },
];

function rng(seed) {
  let a = seed * 9301 + 49297;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Everything random about a scene, fixed once so it doesn't flicker. */
function prepare(scene) {
  const r = rng(scene.seed);
  const horizon = Math.round(H * 0.66);
  return {
    ...scene,
    horizon,
    ridges: scene.mountains.map((color, i) => ({
      color,
      base: horizon - 70 + i * 22,
      waves: [0, 1, 2].map((k) => ({ amp: (22 - i * 4) / (k + 1), freq: (0.008 + r() * 0.01) * (k + 1), phase: r() * 6.28 })),
      speed: 0.6 + i * 0.9,
    })),
    clouds: Array.from({ length: 6 }, () => ({ x: r() * W, y: 12 + r() * 70, s: 0.6 + r() * 0.9, v: 2 + r() * 4, puffs: 3 + Math.floor(r() * 3) })),
    stars: Array.from({ length: 70 }, () => ({ x: r() * W, y: r() * horizon * 0.8, tw: r() * 6.28 })),
    glints: Array.from({ length: 40 }, () => ({ x: r() * W, y: horizon + 4 + r() * (H - horizon - 6), len: 3 + r() * 8, tw: r() * 6.28 })),
    forest: Array.from({ length: 14 }, (_, i) => {
      const left = i % 2 === 0;
      const x = left ? r() * W * 0.17 : W - r() * W * 0.17;
      return { x, h: 40 + r() * 70, w: 0.8 + r() * 0.5, sway: r() * 6.28 };
    }).sort((a, b) => b.h - a.h),
    birds: Array.from({ length: 3 }, () => ({ y: 30 + r() * 60, v: 8 + r() * 6, off: r() * W * 2, flap: r() * 6.28 })),
  };
}

const ridgeY = (ridge, x, t) =>
  ridge.base - ridge.waves.reduce((sum, w) => sum + w.amp * Math.sin((x + t * ridge.speed) * w.freq + w.phase), 0) - 18;

function drawScene(ctx, s, t) {
  const { horizon } = s;

  // Sky
  const sky = ctx.createLinearGradient(0, 0, 0, horizon);
  sky.addColorStop(0, s.sky[0]);
  sky.addColorStop(0.6, s.sky[1]);
  sky.addColorStop(1, s.sky[2]);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, horizon);

  if (s.stars) {
    for (const st of s.stars) {
      ctx.globalAlpha = 0.45 + 0.55 * Math.abs(Math.sin(t * 1.3 + st.tw));
      ctx.fillStyle = "#fff";
      ctx.fillRect(st.x, st.y, 1, 1);
    }
    ctx.globalAlpha = 1;
  }

  // Sun / moon with a glow
  const sx = s.sun.x * W;
  const sy = s.sun.y * H;
  const glow = ctx.createRadialGradient(sx, sy, s.sun.r * 0.5, sx, sy, s.sun.r * 4);
  glow.addColorStop(0, s.sun.glow);
  glow.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(sx - s.sun.r * 4, sy - s.sun.r * 4, s.sun.r * 8, s.sun.r * 8);
  ctx.fillStyle = s.sun.color;
  ctx.beginPath();
  ctx.arc(sx, sy, s.sun.r, 0, Math.PI * 2);
  ctx.fill();

  // Clouds drifting by
  ctx.fillStyle = s.clouds;
  ctx.filter = "blur(2px)";
  for (const c of s.clouds) {
    const x = ((c.x + t * c.v) % (W + 120)) - 60;
    ctx.beginPath(); // one path per cloud so overlapping puffs don't stack up
    for (let p = 0; p < c.puffs; p++) {
      const px = x + p * 12 * c.s;
      const py = c.y + (p % 2) * -4 * c.s;
      ctx.moveTo(px + 13 * c.s, py);
      ctx.ellipse(px, py, 13 * c.s, 6 * c.s, 0, 0, Math.PI * 2);
    }
    ctx.fill("nonzero");
  }
  ctx.filter = "none";

  // Birds
  ctx.strokeStyle = "rgba(20,20,30,0.7)";
  ctx.lineWidth = 1;
  for (const b of s.birds) {
    const x = ((b.off + t * b.v) % (W * 2)) - W * 0.5;
    if (x < -10 || x > W + 10) continue;
    const y = b.y + Math.sin(t * 0.7 + b.flap) * 4;
    const f = Math.sin(t * 8 + b.flap) * 2.5;
    ctx.beginPath();
    ctx.moveTo(x - 4, y - f);
    ctx.lineTo(x, y);
    ctx.lineTo(x + 4, y - f);
    ctx.stroke();
  }

  // Mountains, far to near, slowly sliding sideways
  for (const ridge of s.ridges) {
    ctx.fillStyle = ridge.color;
    ctx.beginPath();
    ctx.moveTo(0, horizon);
    for (let x = 0; x <= W; x += 4) ctx.lineTo(x, ridgeY(ridge, x, t));
    ctx.lineTo(W, horizon);
    ctx.fill();
  }

  if (s.waterfall) drawWaterfall(ctx, s, t);

  // Water, with the hills and sun reflected in it
  const water = ctx.createLinearGradient(0, horizon, 0, H);
  water.addColorStop(0, s.water[0]);
  water.addColorStop(1, s.water[1]);
  ctx.fillStyle = water;
  ctx.fillRect(0, horizon, W, H - horizon);

  const near = s.ridges[s.ridges.length - 1];
  ctx.globalAlpha = 0.3;
  ctx.fillStyle = near.color;
  ctx.beginPath();
  ctx.moveTo(0, horizon);
  for (let x = 0; x <= W; x += 4) {
    const wobble = Math.sin(t * 2 + x * 0.15) * 1.2;
    ctx.lineTo(x + wobble, 2 * horizon - ridgeY(near, x, t));
  }
  ctx.lineTo(W, horizon);
  ctx.fill();

  ctx.fillStyle = s.sun.color;
  for (let y = horizon + 2; y < H; y += 3) {
    const depth = (y - horizon) / (H - horizon);
    const half = s.sun.r * (0.4 + depth * 1.4) * (0.6 + 0.4 * Math.sin(t * 3 + y * 0.4));
    ctx.globalAlpha = 0.45 * (1 - depth);
    ctx.fillRect(sx - half, y, half * 2, 1);
  }
  ctx.fillStyle = "#fff";
  for (const g of s.glints) {
    ctx.globalAlpha = Math.max(0, Math.sin(t * 1.8 + g.tw)) * 0.5;
    ctx.fillRect(g.x + Math.sin(t * 0.5 + g.tw) * 4, g.y, g.len, 1);
  }
  ctx.globalAlpha = 1;

  if (s.sand) {
    ctx.fillStyle = s.sand;
    ctx.beginPath();
    ctx.moveTo(0, H);
    ctx.quadraticCurveTo(W * 0.3, H - 34, W * 0.55, H - 10);
    ctx.quadraticCurveTo(W * 0.8, H + 4, W, H - 26);
    ctx.lineTo(W, H);
    ctx.fill();
    ctx.globalAlpha = 0.6 + 0.3 * Math.sin(t * 1.5); // foam where the waves reach the sand
    ctx.strokeStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(0, H - 3);
    ctx.quadraticCurveTo(W * 0.3, H - 37 - Math.sin(t) * 2, W * 0.55, H - 13);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // Trees framing the picture
  ctx.fillStyle = s.treeColor;
  ctx.strokeStyle = s.treeColor;
  if (s.trees === "pine") {
    // wooded banks on both sides of the water
    for (const side of [0, 1]) {
      const edge = side ? W : 0;
      const reach = side ? W * 0.7 : W * 0.3;
      ctx.beginPath();
      ctx.moveTo(edge, horizon - 2);
      ctx.quadraticCurveTo((edge + reach) / 2, horizon - 2, reach, H);
      ctx.lineTo(edge, H);
      ctx.fill();
    }
  }
  for (const tree of s.forest) {
    if (s.trees === "palm") drawPalm(ctx, tree, t);
    else drawPine(ctx, tree, horizon, t);
  }
}

function drawPine(ctx, tree, horizon, t) {
  const base = horizon + 2 + (110 - tree.h) * 0.12;
  const sway = Math.sin(t * 0.8 + tree.sway) * 1.2;
  const w = tree.h * 0.32 * tree.w;
  ctx.fillRect(tree.x - 1.5, base - 6, 3, 8);
  for (let i = 0; i < 4; i++) {
    const top = base - tree.h + (i * tree.h) / 5;
    const bottom = top + tree.h * 0.4;
    const half = w * (0.45 + i * 0.18);
    ctx.beginPath();
    ctx.moveTo(tree.x + sway * (1 - i / 4), top);
    ctx.lineTo(tree.x - half, bottom);
    ctx.lineTo(tree.x + half, bottom);
    ctx.fill();
  }
}

function drawPalm(ctx, tree, t) {
  const baseY = H + 4;
  const lean = (tree.x < W / 2 ? 1 : -1) * tree.h * 0.35;
  const sway = Math.sin(t * 0.9 + tree.sway) * 3;
  const topX = tree.x + lean + sway;
  const topY = baseY - tree.h * 1.25;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(tree.x, baseY);
  ctx.quadraticCurveTo(tree.x + lean * 0.2, baseY - tree.h * 0.7, topX, topY);
  ctx.stroke();
  ctx.lineWidth = 3;
  for (let f = 0; f < 7; f++) {
    const a = -Math.PI + (f / 6) * Math.PI + Math.sin(t * 1.4 + tree.sway + f) * 0.08;
    const len = tree.h * 0.45;
    const ex = topX + Math.cos(a) * len;
    const ey = topY + Math.sin(a) * len * 0.5 + len * 0.35;
    ctx.beginPath();
    ctx.moveTo(topX, topY);
    ctx.quadraticCurveTo((topX + ex) / 2, topY + Math.sin(a) * len * 0.5 - 6, ex, ey);
    ctx.stroke();
  }
}

function drawWaterfall(ctx, s, t) {
  const x = s.waterfall * W;
  const top = ridgeY(s.ridges[1], x, t) + 4;
  const bottom = s.horizon;
  const w = 12;
  ctx.fillStyle = "rgba(225,245,255,0.85)";
  ctx.fillRect(x - w / 2, top, w, bottom - top);
  ctx.fillStyle = "rgba(160,210,235,0.9)";
  for (let i = 0; i < 9; i++) {
    const sx = x - w / 2 + 1 + i * 1.2;
    const y = top + ((t * 60 + i * 17) % (bottom - top));
    ctx.fillRect(sx, y, 1, 7);
  }
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  for (let i = 0; i < 4; i++) {
    const puff = 8 + 3 * Math.sin(t * 2 + i);
    ctx.beginPath();
    ctx.ellipse(x - 9 + i * 6, bottom + 1, puff, 4, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

export class Scenery {
  /** @param {HTMLCanvasElement} canvas @param {HTMLVideoElement} video */
  constructor(canvas, video) {
    this.canvas = canvas;
    this.video = video;
    canvas.width = W;
    canvas.height = H;
    this.ctx = canvas.getContext("2d");
    this.scenes = SCENES.map(prepare);
    this.buffers = [0, 1].map(() => {
      const c = document.createElement("canvas");
      c.width = W;
      c.height = H;
      return c;
    });
    this.visible = true;
    this.lastDraw = 0;
    this.started = performance.now();
    this.still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    new IntersectionObserver(([e]) => {
      this.visible = e.isIntersecting;
      if (this.visible) this.loop();
    }).observe(canvas);
    this.tryVideo(0);
    this.loop();
  }

  /** Use the user's own nature footage if public/backgrounds has some. */
  tryVideo(i) {
    if (i >= VIDEO_SOURCES.length) return;
    const v = this.video;
    v.onloadeddata = () => {
      v.hidden = false;
      this.canvas.hidden = true;
      v.play().catch(() => {});
    };
    v.onerror = () => this.tryVideo(i + 1);
    v.src = VIDEO_SOURCES[i];
  }

  loop() {
    if (this.raf || !this.visible || this.canvas.hidden) return;
    const tick = (now) => {
      this.raf = 0;
      if (!this.visible || this.canvas.hidden) return;
      if (now - this.lastDraw >= 1000 / FPS - 2) {
        this.lastDraw = now;
        this.draw(Math.max(0, now - this.started) / 1000); // rAF time can be a hair before `started`
      }
      if (!this.still) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  draw(t) {
    const n = this.scenes.length;
    const cycle = t / SCENE_SECONDS;
    const index = Math.floor(cycle) % n;
    const into = (cycle % 1) * SCENE_SECONDS;
    const fade = Math.max(0, (into - (SCENE_SECONDS - FADE_SECONDS)) / FADE_SECONDS);

    const [a, b] = this.buffers;
    drawScene(a.getContext("2d"), this.scenes[index], t);
    if (fade > 0) drawScene(b.getContext("2d"), this.scenes[(index + 1) % n], t);

    // A slow "Ken Burns" drift across the picture
    const zoom = 1.08 + 0.04 * Math.sin(t / 11);
    const sw = W / zoom;
    const sh = H / zoom;
    const sx = (W - sw) * (0.5 + 0.5 * Math.sin(t / 17));
    const sy = (H - sh) * (0.5 + 0.5 * Math.cos(t / 13));
    const ctx = this.ctx;
    ctx.globalAlpha = 1;
    ctx.drawImage(a, sx, sy, sw, sh, 0, 0, W, H);
    if (fade > 0) {
      ctx.globalAlpha = fade;
      ctx.drawImage(b, sx, sy, sw, sh, 0, 0, W, H);
      ctx.globalAlpha = 1;
    }
  }
}
