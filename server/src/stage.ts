// The stage: draws one frame of a scene that acts out what is being said. The person is cut out of the footage, and around
// them the world changes on the word: other places, things that land, piles that shrink, a room that gets deleted.
// What happens when is written in a list of beats (see ideas.ts); this file only knows how to draw them.
import { createCanvas, type Canvas, type Image, type SKRSContext2D } from "@napi-rs/canvas";
import type { StageBeat, StageHand } from "../../shared/types.ts";

type Ctx = SKRSContext2D;
export interface Box { x: number; y: number; w: number; h: number }
/** Everything needed to draw one frame. */
export interface Frame {
  x: Ctx; W: number; H: number;
  /** Seconds since the start. */
  t: number;
  /** The picture, and only the person in it (null when nobody is in the picture). */
  src: Canvas; who: Canvas | null;
  /** Where the person is in the picture, steadied over time. */
  box: Box | null;
  /** Nobody is cut out: what would happen to the person happens to the whole picture. */
  crowd?: boolean;
  accent: string; hand: StageHand; beats: StageBeat[];
  /** The picture for a beat's background (moving footage or a photo) and its object, when it has one. */
  place: (beat: number) => Canvas | Image | null;
  thing: (name: string) => Image | null;
}

// ---------- small tools ----------

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const out3 = (p: number) => 1 - (1 - clamp(p)) ** 3;
const inOut = (p: number) => { p = clamp(p); return p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2; };
const back = (p: number) => { p = clamp(p); return 1 + 2.4 * (p - 1) ** 3 + 1.4 * (p - 1) ** 2; };
const mix = (a: number, b: number, p: number) => a + (b - a) * p;
/** The same "random" number for the same seed, so nothing flickers. */
const rnd = (n: number) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const tint = (hex: string, a: number) => `rgba(${rgb(hex).join(",")},${a})`;
const shade = (hex: string, k: number) => `rgb(${rgb(hex).map((v) => Math.round(k < 0 ? v * (1 + k) : v + (255 - v) * k)).join(",")})`;
const light = (hex: string) => { const [r, g, b] = rgb(hex); return r * 0.3 + g * 0.59 + b * 0.11 > 140; };
const ink = (hex: string) => (light(hex) ? "#101014" : "#ffffff");

const store = new Map<string, Canvas>();
/** A picture that is drawn once and used in every frame. */
function once(key: string, w: number, h: number, draw: (x: Ctx) => void): Canvas {
  let c = store.get(key);
  if (!c) { c = createCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h))); draw(c.getContext("2d")); store.set(key, c); }
  return c;
}
/** A scratch canvas, emptied every time it is asked for. */
function scratch(key: string, w: number, h: number): Ctx {
  const c = once(`scratch:${key}:${w}x${h}`, w, h, () => {}), x = c.getContext("2d");
  x.setTransform(1, 0, 0, 1, 0, 0); x.globalCompositeOperation = "source-over"; x.globalAlpha = 1; x.filter = "none"; x.clearRect(0, 0, c.width, c.height);
  return x;
}

export const FONT = { loud: "Anton", tall: "Bebas Neue", serif: "Choppa Serif Black", italic: "Choppa Serif Italic", heavy: "Inter ExtraBold", plain: "Inter SemiBold" };
/** Letters this font draws above the line, as a share of its size. */
const CAP: Record<string, number> = { [FONT.loud]: 0.86, [FONT.tall]: 0.7, [FONT.serif]: 0.72, [FONT.italic]: 0.72, [FONT.heavy]: 0.73, [FONT.plain]: 0.73 };

interface Block { lines: string[]; px: number; gap: number; w: number; h: number; font: string; cap: number }
/** Breaks words over as many lines as makes them biggest inside a box. */
function block(x: Ctx, text: string, font: string, maxW: number, maxH: number, o: { most?: number; lines?: number; gap?: number } = {}): Block {
  const words = text.trim().split(/\s+/).filter(Boolean), cap = CAP[font] ?? 0.73, gap = o.gap ?? 0.16;
  x.font = `100px "${font}"`;
  const size = words.map((w) => x.measureText(w).width), space = x.measureText(" ").width;
  let best: Block = { lines: [text], px: 1, gap, w: 1, h: 1, font, cap };
  for (let n = 1; n <= Math.min(words.length, o.lines ?? 5); n++) {
    // the most even way over n lines: try widths until it fits
    const total = size.reduce((a, b) => a + b, 0) + space * (words.length - 1);
    for (let room = Math.max(...size, total / n); room <= total + 1; room *= 1.06) {
      const lines: string[] = [], wide: number[] = [];
      words.forEach((w, i) => { const l = lines.length - 1; if (l >= 0 && wide[l] + space + size[i] <= room) { lines[l] += ` ${w}`; wide[l] += space + size[i]; } else { lines.push(w); wide.push(size[i]); } });
      if (lines.length > n) continue;
      const w = Math.max(...wide), px = Math.min((maxW / w) * 100, maxH / (lines.length * cap + (lines.length - 1) * gap), o.most ?? Infinity);
      if (px > best.px * 1.02) best = { lines, px, gap, w: (w * px) / 100, h: px * (lines.length * cap + (lines.length - 1) * gap), font, cap };
      break;
    }
  }
  return best;
}
/** Draws a block with its top at y, centred on cx (or from the left). Each line can be moved by the caller. */
function put(x: Ctx, b: Block, cx: number, y: number, draw: (line: string, lx: number, ly: number, i: number) => void, align: "center" | "left" = "center") {
  x.font = `${b.px}px "${b.font}"`; x.textAlign = align; x.textBaseline = "alphabetic";
  b.lines.forEach((l, i) => draw(l, cx, y + b.px * (b.cap + i * (b.cap + b.gap)), i));
}
function round(x: Ctx, a: number, b: number, w: number, h: number, r: number) { x.beginPath(); x.roundRect(a, b, w, h, Math.min(r, w / 2, h / 2)); }

/** Where the top of the head is, for words that sit behind it. */
const crown = (f: Frame) => (f.box ? f.box.y : f.H * 0.34);
/** Big words behind the person's head: as big as the frame allows, with the head covering a bit of the last line. */
function behind(f: Frame, text: string, font: string, o: { color: string; second?: string; p: number; left: number; under?: boolean; hat?: number }) {
  const { x, W, H, hand } = f, top = H * ((W < H ? 0.075 : 0.05) + (o.under ? 0.045 : 0)), head = crown(f) - (o.hat ?? 0), look = hand.words;
  const room = f.crowd ? H * (W < H ? 0.1 : 0.17) : clamp(head - top + H * 0.022, H * 0.13, H * (W < H ? 0.4 : 0.6));
  const b = block(x, look === "bars" && font === FONT.heavy ? text : text.toUpperCase(), font, W * (look === "tilt" ? 0.86 : look === "bars" ? 0.84 : 0.93), room, { lines: W < H ? 4 : 3, gap: look === "bars" ? 0.3 : 0.1 });
  const y = f.crowd ? top : Math.max(top, Math.min(head + H * 0.02 - b.h, top + (room - b.h) * 0.7)), leave = clamp(o.left / 0.2);
  x.save();
  if (look === "tilt") { x.translate(W / 2, y + b.h / 2); x.rotate(hand.seed % 2 ? -0.09 : 0.09); x.translate(-W / 2, -y - b.h / 2); }
  put(x, b, W / 2, y, (l, lx0, ly, i) => {
    const q = (o.p - i * 0.09) / 0.4, p = out3(q), color = o.second && i === b.lines.length - 1 ? o.second : o.color; if (q <= 0) return;
    // "steps": every line starts further along than the one above
    const wide = x.measureText(l).width, lx = look === "steps" ? mix(W * 0.035 + wide / 2, W * 0.965 - wide / 2, b.lines.length > 1 ? i / (b.lines.length - 1) : 0.5) : lx0;
    x.save(); x.globalAlpha = leave * (hand.enter === "flicker" && q < 1 ? (Math.floor(q * 9) % 2 ? 0.25 : 1) : Math.min(1, p * 1.6));
    if (hand.enter === "rise") { x.beginPath(); x.rect(-W, ly - b.px * (b.cap + 0.13), W * 3, b.px * (b.cap + 0.3)); if (p < 1) x.clip(); x.translate(0, (1 - p) * b.px); }
    if (hand.enter === "drop") x.translate(0, (back(q) - 1) * H * 0.16);
    if (hand.enter === "slide") x.translate((i % 2 ? 1 : -1) * (1 - p) * W, 0);
    if (hand.enter === "slam") { const z = mix(1.9, 1, p); x.translate(lx, ly - (b.px * b.cap) / 2); x.scale(z, z); x.translate(-lx, -ly + (b.px * b.cap) / 2); }
    const shown = hand.enter === "letters" ? l.slice(0, Math.ceil(l.length * clamp(q * 1.1))) : l;
    if (hand.enter === "letters") x.textAlign = "left";
    const at = hand.enter === "letters" ? lx - wide / 2 : lx;
    if (look === "outline" && i !== b.lines.length - 1) { x.strokeStyle = color; x.lineWidth = Math.max(4, b.px * 0.028); x.lineJoin = "round"; x.strokeText(shown, at, ly); }
    else if (look === "bars") { const m = b.px * 0.13; x.fillStyle = i % 2 ? hand.edge : color; x.fillRect(lx - wide / 2 - m, ly - b.px * (b.cap + 0.1), (wide + m * 2) * p, b.px * (b.cap + 0.2)); x.fillStyle = ink(i % 2 ? hand.edge : color); x.fillText(shown, at, ly); }
    else {
      // "echo": the line trails off behind itself
      if (look === "echo") for (let k = 3; k >= 1; k--) { x.save(); x.globalAlpha *= 0.42 - k * 0.09; x.strokeStyle = color; x.lineWidth = Math.max(2, b.px * 0.014); x.strokeText(shown, at + k * b.px * 0.07 * p * (hand.seed % 2 ? 1 : -1), ly - k * b.px * 0.07 * p); x.restore(); }
      x.fillStyle = color; x.fillText(shown, at, ly);
    }
    x.restore();
  });
  x.restore();
}
/** The shape of the person in one colour. */
function shape(f: Frame, who: Canvas, color: string, key: string): Canvas {
  const x = scratch(key, f.W / 4, f.H / 4);
  x.drawImage(who, 0, 0, f.W / 4, f.H / 4); x.globalCompositeOperation = "source-in"; x.fillStyle = color; x.fillRect(0, 0, f.W, f.H);
  return x.canvas as Canvas;
}
/** The person as a sticker: a thick white edge all around and a soft shadow. */
function sticker(f: Frame, edge = 12, color = f.hand.edge) {
  const { x, W, H } = f; if (!f.who) return;
  const s = shape(f, f.who, color, "sticker"), e = edge * (Math.min(W, H) / 1080);
  x.save(); x.globalAlpha = 0.28; x.filter = `blur(${e * 1.4}px)`; x.drawImage(shape(f, f.who, "#000000", "drop"), e, e * 1.6, W, H); x.restore();
  for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2; x.drawImage(s, Math.cos(a) * e, Math.sin(a) * e, W, H); }
  x.drawImage(f.who, 0, 0);
}
const unit = (f: Frame) => Math.min(f.W, f.H) / 1080;
type Now = { b: StageBeat; i: number; /** Seconds since it began, seconds left. */ p: number; left: number };

// ---------- the world behind the person ----------

const checker = (W: number, H: number, q: number) => once(`check:${W}:${H}`, W, H, (a) => { a.fillStyle = "#ffffff"; a.fillRect(0, 0, W, H); a.fillStyle = "#dfe2e8"; for (let r = 0; r * q < H; r++) for (let c = r % 2; c * q < W; c += 2) a.fillRect(c * q, r * q, q, q); });

/** A picture that fills a box, drifting slowly so it never stands still. */
function fill(x: Ctx, c: Canvas | Image, b: Box, p: number, seed: number) {
  const k = Math.max(b.w / c.width, b.h / c.height) * (1.06 + Math.min(p, 6) * 0.014), w = c.width * k, h = c.height * k, d = (rnd(seed) > 0.5 ? 1 : -1) * Math.min(p, 6) * 0.03;
  x.save(); x.beginPath(); x.rect(b.x, b.y, b.w, b.h); x.clip(); x.drawImage(c, b.x + (b.w - w) * clamp(0.5 + d), b.y + (b.h - h) * 0.4, w, h); x.restore();
}
/** Where the pictures hang when they pile up behind the person. */
const wallSpots = (n: number, W: number, H: number): (Box & { r: number })[] => Array.from({ length: n }, (_, i) => {
  const tall = W < H, cols = tall ? 2 : 4, c = i % cols, r = Math.floor(i / cols) % (tall ? 4 : 2), w = (W / cols) * 1.1, h = tall ? H * 0.21 : H * 0.44;
  return { x: (W / cols) * (c + 0.5) - w / 2 + (rnd(i + 3) - 0.5) * W * 0.05, y: H * (tall ? 0.05 : 0.02) + r * h * 0.92 + (rnd(i + 5) - 0.5) * H * 0.02, w, h, r: (rnd(i + 8) - 0.5) * 0.13 };
});

function world(f: Frame, n: Now) {
  const { x, W, H } = f, u = unit(f), { b, i, p } = n;
  const pic = f.place(i);
  if (b.world === "room" || ((b.world === "footage" || b.world === "photo") && !pic)) { x.drawImage(f.src, 0, 0); if (b.words && b.where === "behind") { if (f.crowd) { const g = x.createLinearGradient(0, 0, 0, H * 0.3); g.addColorStop(0, `rgba(0,0,0,${0.6 * out3(p / 0.3)})`); g.addColorStop(1, "rgba(0,0,0,0)"); x.fillStyle = g; } else x.fillStyle = `rgba(0,0,0,${0.32 * out3(p / 0.3)})`; x.fillRect(0, 0, W, H); } return; }
  if (b.world === "empty") { x.drawImage(checker(W, H, 34 * u), 0, 0); return; }
  if (b.world === "color") {
    x.fillStyle = b.color || f.accent; x.fillRect(0, 0, W, H);
    pattern(f); // so the flat colour is alive
    return;
  }
  if (b.world === "dark") {
    x.fillStyle = "#07080b"; x.fillRect(0, 0, W, H); x.save(); x.globalAlpha = 0.13; x.filter = "grayscale(1)"; x.drawImage(f.src, 0, 0); x.restore();
    const cx = f.box ? f.box.x + f.box.w / 2 : W / 2, sway = Math.sin(f.t * 0.9) * W * 0.02, g = x.createLinearGradient(0, 0, 0, H); g.addColorStop(0, "rgba(255,244,214,.62)"); g.addColorStop(1, "rgba(255,244,214,.05)"); x.fillStyle = g; x.beginPath(); x.moveTo(cx - W * 0.05, -10); x.lineTo(cx + W * 0.05, -10); x.lineTo(cx + W * 0.46 + sway, H); x.lineTo(cx - W * 0.46 + sway, H); x.fill();
    return;
  }
  if (b.world === "numbers") { numbers(f); return; }
  if (b.world === "wall") {
    x.drawImage(checker(W, H, 34 * u), 0, 0);
    // every place shown so far comes back as a print, one after the other
    const seen = f.beats.map((_, k) => k).filter((k) => k <= i && f.place(k)).slice(-8), spots = wallSpots(seen.length, W, H);
    seen.forEach((k, j) => { const q = back((p - j * 0.09) / 0.28), s = spots[j]; if (p - j * 0.09 <= 0) return; x.save(); x.translate(s.x + s.w / 2, s.y + s.h / 2); x.rotate(s.r); x.scale(mix(1.5, 1, q), mix(1.5, 1, q)); x.shadowColor = "rgba(0,0,0,.4)"; x.shadowBlur = 22 * u; x.fillStyle = "#fff"; x.fillRect(-s.w / 2, -s.h / 2, s.w, s.h); x.shadowColor = "transparent"; fill(x, f.place(k)!, { x: -s.w / 2 + 10 * u, y: -s.h / 2 + 10 * u, w: s.w - 20 * u, h: s.h - 20 * u }, p, k); x.restore(); });
    return;
  }
  // footage or a photo: another place, toned a little so the person and the words stay in front
  x.save(); if (b.world === "photo") x.filter = "saturate(1.15) contrast(1.06)"; fill(x, pic!, { x: 0, y: 0, w: W, h: H }, p, i); x.restore();
  const g = x.createLinearGradient(0, 0, 0, H); g.addColorStop(0, `rgba(0,0,0,${b.words ? 0.5 : 0.18})`); g.addColorStop(0.5, "rgba(0,0,0,.12)"); g.addColorStop(1, "rgba(0,0,0,.42)"); x.fillStyle = g; x.fillRect(0, 0, W, H);
}

/** What moves in a flat colour. */
function pattern(f: Frame) {
  const { x, W, H, t } = f, big = Math.max(W, H), u = unit(f); x.save(); x.fillStyle = x.strokeStyle = "rgba(255,255,255,.14)";
  switch (f.hand.pattern) {
    case "rays": x.translate(W / 2, H * 0.55); x.rotate(t * 0.12); for (let k = 0; k < 12; k++) { x.rotate(Math.PI / 6); x.beginPath(); x.moveTo(0, 0); x.lineTo(-W * 0.2, -H * 1.3); x.lineTo(W * 0.2, -H * 1.3); x.fill(); } break;
    case "dots": { const q = 92 * u, o = (t * 40 * u) % (q * 2); for (let r = -2; r * q < H + q; r++) for (let c = -1; c * q < W + q; c++) { const s = 0.12 + 0.3 * clamp((r * q) / H); x.beginPath(); x.arc(c * q + (r % 2 ? q / 2 : 0), r * q + o, q * s, 0, 7); x.fill(); } break; }
    case "stripes": { const q = 120 * u, o = (t * 90 * u) % (q * 2); x.translate(W / 2, H / 2); x.rotate(-0.6); for (let k = -big; k < big; k += q * 2) x.fillRect(-big, k + o, big * 2, q); break; }
    case "grid": { const q = 108 * u, o = (t * 50 * u) % q; x.lineWidth = 4 * u; x.beginPath(); for (let k = -q; k < big + q; k += q) { x.moveTo(k + o, 0); x.lineTo(k + o, H); x.moveTo(0, k + o); x.lineTo(W, k + o); } x.stroke(); break; }
    case "waves": for (let k = 0; k < 9; k++) { const y = (k / 8) * H; x.beginPath(); x.moveTo(0, y); for (let a = 0; a <= W; a += W / 24) x.lineTo(a, y + Math.sin(a / (W * 0.13) + t * 1.8 + k) * 34 * u); x.lineTo(W, y + H * 0.055); for (let a = W; a >= 0; a -= W / 24) x.lineTo(a, y + H * 0.055 + Math.sin(a / (W * 0.13) + t * 1.8 + k) * 34 * u); x.fill(); } break;
    case "rings": x.lineWidth = 60 * u; for (let k = 0; k < 9; k++) { const a = ((k + (t * 0.5) % 1) * big) / 8; x.beginPath(); x.arc(f.box ? f.box.x + f.box.w / 2 : W / 2, H * 0.5, a, 0, 7); x.stroke(); } break;
  }
  x.restore();
}

/** The picture made of live digits. */
function numbers(f: Frame) {
  const { x, W, H } = f, cell = Math.round(15 * unit(f)), cols = Math.ceil(W / cell), rows = Math.ceil(H / cell);
  x.fillStyle = "#050607"; x.fillRect(0, 0, W, H);
  const sm = scratch("dig", cols, rows); sm.drawImage(f.src, 0, 0, cols, rows); const d = sm.getImageData(0, 0, cols, rows).data;
  const wm = f.who ? scratch("digw", cols, rows) : null; wm?.drawImage(f.who!, 0, 0, cols, rows); const m = wm?.getImageData(0, 0, cols, rows).data;
  const atlas = once(`atlas:${cell}:${f.accent}`, cell * 10, cell * 18, (a) => {
    a.font = `${cell * 1.18}px "${FONT.heavy}"`; a.textAlign = "center"; a.textBaseline = "middle";
    for (let c = 0; c < 2; c++) for (let l = 0; l < 9; l++) for (let n = 0; n < 10; n++) { a.fillStyle = c ? tint(f.accent, (l + 1) / 9) : `rgba(235,240,245,${(l + 1) / 9})`; a.fillText(String(n), (n + 0.5) * cell, (c * 9 + l + 0.55) * cell); }
  });
  const k = Math.floor(f.t * 12), wave = (f.t * 0.45) % 1.3;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const q = (r * cols + c) * 4, on = m ? m[q + 3] / 255 : 1, v = (d[q] * 0.3 + d[q + 1] * 0.59 + d[q + 2] * 0.11) / 255;
    const b = on > 0.4 ? Math.pow(v, 0.75) * 1.15 : v * 0.22, l = Math.min(8, Math.floor(b * 9)); if (b < 0.05) continue;
    const near = Math.abs(r / rows - wave) < 0.02, n = Math.floor(rnd(r * 71 + c * 13 + (rnd(r + c * 5) > 0.75 ? k : 0)) * 10);
    x.drawImage(atlas, n * cell, ((near || on <= 0.4 ? 9 : 0) + (near ? 8 : l)) * cell, cell, cell, c * cell, r * cell, cell, cell);
  }
}

// ---------- what happens to the person ----------

/** Draws the person, doing what the beat says. */
function person(f: Frame, n: Now) {
  const { x, W, H } = f, u = unit(f), { b, p, left } = n, who = f.who;
  if (!who) return;
  const plain = b.world === "room", cx = f.box ? f.box.x + f.box.w / 2 : W / 2, in1 = Math.min(out3(p / 0.35), clamp(left / 0.25) || 1);
  const stand = (a = 0) => { if (plain) x.drawImage(who, 0, 0); else if (b.world === "empty" || b.world === "color" || b.world === "wall") sticker(f, 10 + a); else { x.save(); x.shadowColor = "rgba(0,0,0,.55)"; x.shadowBlur = 40 * u; x.drawImage(who, 0, 0); x.restore(); } };
  if (b.world === "numbers") return; // already drawn, as digits
  switch (b.act) {
    case "copies": {
      // the same person again and again, further back every time
      for (let k = 4; k >= 1; k--) { const q = back((p - k * 0.1) / 0.3), s = 1 - k * 0.12; if (p - k * 0.1 <= 0) continue; for (const d of [-1, 1]) { x.save(); x.translate(cx + d * W * 0.21 * k * q, H); x.scale(s, s); x.translate(-cx, -H); x.filter = `brightness(${1 - k * 0.13})`; x.drawImage(who, 0, 0); x.restore(); } }
      stand(); return;
    }
    case "shrink": case "grow": { const to = b.act === "shrink" ? 0.58 : 1.42, k = mix(1, to, in1 * (b.act === "grow" ? 1 : back(p / 0.4)) * (f.crowd && b.act === "shrink" ? 1 - inOut((p - 1.8) / 0.4) : 1)); /* a whole picture stays small only for a moment */ x.save(); x.translate(cx, H); x.scale(k, k); x.translate(-cx, -H); stand(); x.restore(); return; }
    case "shake": { const q = 11 * u * Math.exp(-Math.max(0, p - 1.2)); x.save(); x.translate(Math.sin(f.t * 61) * q, Math.cos(f.t * 47) * q); x.rotate(Math.sin(f.t * 53) * 0.006); stand(); x.restore(); return; }
    case "flip": { const q = inOut(p / 0.5) * (left < 0.4 ? inOut(left / 0.4) : 1); x.save(); x.translate(W / 2, H / 2); x.rotate(Math.PI * q); x.translate(-W / 2, -H / 2); stand(); x.restore(); return; }
    case "slices": {
      // cut into strips that slide apart, and back together before it gets tiring
      const q = back(p / 0.4) * clamp(Math.min(left, 1.5 - p) / 0.3), k = 7, h = H / k;
      for (let r = 0; r < k; r++) { x.save(); x.beginPath(); x.rect(0, r * h, W, h + 1); x.clip(); x.translate((r % 2 ? 1 : -1) * q * W * (0.06 + 0.09 * rnd(r + 2)), 0); x.drawImage(who, 0, 0); x.restore(); }
      return;
    }
    case "vanish": {
      // breaks up into squares that float away
      const g = Math.round(46 * u), q = clamp((p - 0.15) / Math.max(0.6, p + left - 0.35)), y0 = Math.max(0, f.box?.y ?? 0);
      for (let r = Math.floor(y0 / g); r * g < H; r++) for (let c = 0; c * g < W; c++) { const s = rnd(r * 57 + c * 131), go = clamp((q * 1.5 - s * 0.5 - (1 - (c * g) / W) * 0.25) * 1.4); if (go >= 1) continue; x.globalAlpha = 1 - go; x.drawImage(who, c * g, r * g, g, g, c * g + go * W * (0.15 + s * 0.3), r * g - go * H * (0.05 + s * 0.2), g, g); }
      x.globalAlpha = 1; return;
    }
    case "bend": {
      // a real matrix, leaning the picture over, turning it, and letting it snap back
      const e = Math.min(p + left, 3.2), q = clamp(p / e), a = Math.sin(q * Math.PI * 2) * 0.55, r = Math.sin(clamp(q * 1.4 - 0.2) * Math.PI) * 0.5, m = [Math.cos(r), Math.sin(r), -Math.sin(r) + a, Math.cos(r)];
      x.save(); x.translate(cx, H * 0.62); x.transform(m[0], m[1], m[2], m[3], 0, 0); x.translate(-cx, -H * 0.62); x.strokeStyle = tint(f.accent, 0.5); x.lineWidth = 2 * u; x.beginPath(); for (let k = -20; k < 40; k++) { x.moveTo(k * W * 0.1, -H); x.lineTo(k * W * 0.1, H * 2); x.moveTo(-W, k * W * 0.1); x.lineTo(W * 2, k * W * 0.1); } x.stroke(); x.drawImage(who, 0, 0); x.restore(); return;
    }
    case "freeze": {
      // stopped and printed: the "yes, that's me" moment
      x.save(); x.filter = "grayscale(1) contrast(1.25)"; sticker(f, 14); x.restore(); return;
    }
    default: stand();
  }
}

// ---------- things ----------

/** Beside the head on the emptier side, or above it. */
function side(f: Frame, size: number, other = false, words = false): { x: number; y: number } {
  const { W, H } = f, mid = f.box ? f.box.x + f.box.w / 2 : W / 2, right = (mid <= W * 0.52) !== other;
  return { x: right ? W - size * 0.56 - W * 0.02 : size * 0.56 + W * 0.02, y: W < H ? clamp(crown(f) + size * (words ? 0.58 : 0.12), H * 0.2, H * 0.56) : H * 0.36 };
}
function pictureOf(f: Frame, name: string, cx: number, cy: number, s: number, turn = 0) {
  const { x } = f, im = f.thing(name); if (!im) return;
  x.save(); x.translate(cx, cy); x.rotate(turn); x.shadowColor = "rgba(0,0,0,.42)"; x.shadowBlur = s * 0.09; x.shadowOffsetY = s * 0.05; x.drawImage(im, -s / 2, -s / 2, s, s); x.restore();
}
function label(f: Frame, text: string, cx: number, cy: number, maxW: number, h: number, bg: string, fg = ink(bg)) {
  const { x } = f, k = block(x, text, FONT.heavy, maxW - h * 0.7, h * 0.46, { lines: 1 }), w = k.w + h * 0.7;
  x.save(); x.shadowColor = "rgba(0,0,0,.35)"; x.shadowBlur = h * 0.2; x.fillStyle = bg; round(x, cx - w / 2, cy - h / 2, w, h, h * 0.24); x.fill(); x.shadowColor = "transparent"; x.fillStyle = fg; put(x, k, cx, cy - k.h / 2, (l, a, b) => x.fillText(l, a, b)); x.restore();
}

/** Things that stand behind the person. */
function thingsBehind(f: Frame, n: Now) {
  const { W, H } = f, { b, i, p, left } = n;
  if (b.thing === "rain") {
    // falling all over, some behind and some in front (see thingsFront)
    drops(f, n, false); return;
  }
  if (b.thing === "giant") { const s = Math.min(W * 0.98, H * 0.6), q = back(p / 0.4), a = clamp(left / 0.15); f.x.save(); f.x.globalAlpha = a; pictureOf(f, b.object, W / 2, Math.max(s * 0.46, crown(f) + s * 0.05) + (1 - q) * H * 0.2, s * mix(0.4, 1, q), Math.sin(f.t * 1.6) * 0.05 + (rnd(i) - 0.5) * 0.1); f.x.restore(); }
}
function drops(f: Frame, n: Now, front: boolean) {
  const { W, H } = f, { b, p, i } = n, u = unit(f), many = front ? 9 : 20;
  for (let k = 0; k < many; k++) {
    const s = (front ? 150 : 86) * u * (0.7 + rnd(k + 20) * 0.7), v = H * (0.42 + rnd(k + 3) * 0.4) * (front ? 1.35 : 1), at = p - rnd(k + 60) * 0.7, y = -s + at * v; if (at < 0) continue;
    const mid = f.box ? (f.box.x + f.box.w / 2) / W : 0.5; let xx = rnd(k * 7 + i + (front ? 90 : 0));
    // the ones in front fall past the face, not over it
    if (front && Math.abs(xx - mid) < 0.24) xx = xx < mid ? mid - 0.24 - rnd(k) * 0.2 : mid + 0.24 + rnd(k) * 0.2;
    pictureOf(f, b.object, xx * W, (y % (H * 1.25 + s)) - s * 0.2, s, at * (rnd(k) - 0.5) * 5);
  }
}
/** Things in front of the person. */
function thingsFront(f: Frame, n: Now) {
  const { x, W, H } = f, { b, i, p, left } = n, u = unit(f), tall = W < H;
  const gone = clamp(left / 0.18);
  switch (b.thing) {
    case "rain": drops(f, n, true); return;
    case "one": case "tiny": case "big": {
      const m = b.motion ?? "drop", s = Math.min(W, H) * (b.thing === "big" ? (tall ? 0.33 : 0.5) : b.thing === "tiny" ? 0.17 : tall ? 0.27 : 0.34), sd = side(f, s, false, !!b.words), left0 = sd.x < W / 2;
      const at = b.thing === "big" && tall ? { x: left0 ? s * 0.44 : W - s * 0.44, y: H * 0.65 } : sd, len = p + left, cx = f.box ? f.box.x + f.box.w / 2 : W / 2, q = clamp(p / 0.4), to = left0 ? 1 : -1;
      let ax = at.x, ay = at.y, k = 1, turn = Math.sin(f.t * 2.2) * 0.07;
      const hop = (n: number, h: number) => Math.abs(Math.sin(n * Math.PI)) * h;
      if (m === "drop") { const fall = clamp(p / 0.32), b2 = fall < 1 ? 0 : Math.sin(Math.min(Math.PI, (p - 0.32) * 11)) * Math.exp(-(p - 0.32) * 5) * s * 0.16; ay -= (1 - fall ** 2.2) * H * 0.55 + b2; turn += (1 - fall) * 0.7; }
      if (m === "rise") { ay += (1 - back(q)) * H * 0.5; }
      if (m === "cross") { const g = p / len; ax = mix(-s * 0.6, W + s * 0.6, left0 ? g : 1 - g); ay = Math.max(s * 0.55, crown(f) - s * 0.2) - hop(g * 2, H * 0.05); turn = (left0 ? 1 : -1) * g * 5; }
      if (m === "bounce") { ay += H * 0.1 - hop(p * 1.7, H * 0.2) + (1 - out3(q)) * H * 0.3; k = 1 + 0.06 * Math.cos(p * 1.7 * Math.PI * 2); }
      if (m === "swing") { const L = H * 0.42; ax = at.x + Math.sin(f.t * 2.6) * L * 0.2; ay = at.y - (1 - Math.cos(Math.sin(f.t * 2.6) * 0.2)) * L - (1 - out3(q)) * H * 0.6; turn = -Math.sin(f.t * 2.6) * 0.3; x.save(); x.globalAlpha = gone; x.strokeStyle = "rgba(255,255,255,.75)"; x.lineWidth = 5 * u; x.beginPath(); x.moveTo(at.x, -20); x.lineTo(ax, ay - s * 0.35); x.stroke(); x.restore(); }
      if (m === "swell") k = mix(0.25, 1.35, inOut(p / (len * 0.8)));
      if (m === "wither") { k = mix(1.25, 0.18, inOut(p / (len * 0.85))) * back(p / 0.25); turn += Math.sin(f.t * 40) * 0.03; }
      if (m === "chase") { const g = (p * 0.55) % 1; ax = mix(-s, W + s, g); ay = H * (tall ? 0.9 : 0.86) - hop(p * 2.6, H * 0.04); turn = Math.sin(p * 16) * 0.12; }
      if (m === "hat") { ax = cx; ay = crown(f) - s * 0.2 - (1 - back(q)) * H * 0.35; turn = Math.sin(f.t * 3) * 0.05; }
      if (m === "spin") { k = back(q); turn = f.t * 4.2; }
      if (m === "hit") { const g = clamp(p / 0.22); ax = g < 1 ? mix(left0 ? -s : W + s, cx - to * W * 0.16, g ** 2) : cx - to * W * 0.16 - to * out3((p - 0.22) / 0.5) * W * 0.18; ay = crown(f) + H * 0.07 + (g < 1 ? 0 : (clamp((p - 0.22) / 0.9) ** 2) * H * 0.7); turn = p * 7; }
      if (m === "peek") { ax = left0 ? -s * 0.7 + out3(q) * s * 0.95 : W + s * 0.7 - out3(q) * s * 0.95; ay = H * 0.42 + Math.sin(f.t * 2.4) * H * 0.012; turn = to * 0.25; }
      x.save(); x.globalAlpha = gone; pictureOf(f, b.object, ax, ay, s * k, turn); x.restore();
      return;
    }
    case "orbit": {
      const cx = f.box ? f.box.x + f.box.w / 2 : W / 2, cy = crown(f) + H * 0.05, s = 150 * u; for (let k = 0; k < 5; k++) { const a = f.t * 2.6 + (k / 5) * Math.PI * 2, q = back(p / 0.4); if (Math.sin(a) < -0.15) continue; pictureOf(f, b.object, cx + Math.cos(a) * W * 0.36 * q, cy + Math.sin(a) * H * 0.035, s * (0.75 + 0.25 * Math.sin(a)) * q * gone, Math.cos(a) * 0.3); } return;
    }
    case "pile": case "less": {
      // labelled blocks: a pile that grows with every word, or loses one at a time
      const its = b.items.length ? b.items : [b.words || b.object], len = p + left, w = tall ? W * 0.44 : W * 0.26, h = tall ? H * 0.058 : H * 0.1, sp = side(f, w), base = tall ? H * 0.72 : H * 0.86, step = Math.min(0.75, (len * 0.7) / its.length), up = b.thing === "pile";
      const cx = clamp(sp.x, w * 0.53, W - w * 0.53), show = its.map((t, k) => ({ t, k, q: up ? p - k * step : 9, off: up ? 9 : p - 0.5 - (its.length - 1 - k) * step }));
      let level = 0;
      for (const s of show) {
        if (s.q <= 0) continue; const land = clamp(s.q / 0.26), out = up ? 0 : clamp(s.off > 8 ? 0 : s.off / 0.3), c = [f.accent, "#ffffff", "#15161b", "#ffd84d"][s.k % 4];
        if (out >= 1) continue; x.save(); x.globalAlpha = gone * (1 - out); x.translate(cx + (rnd(s.k + 9) - 0.5) * w * 0.07 + out * W * 0.4, base - level * (h + 7 * u) - (1 - land ** 2) * H * 0.4 - out * h); x.rotate((rnd(s.k + 4) - 0.5) * 0.05 + out * 0.6);
        x.shadowColor = "rgba(0,0,0,.45)"; x.shadowBlur = 20 * u; x.shadowOffsetY = 8 * u; x.fillStyle = shade(c, -0.35); round(x, -w / 2, -h / 2 + 8 * u, w, h, 12 * u); x.fill(); x.shadowColor = "transparent"; x.fillStyle = c; round(x, -w / 2, -h / 2, w, h, 12 * u); x.fill();
        const k = block(x, s.t, FONT.heavy, w * 0.86, h * 0.5, { lines: 1 }); x.fillStyle = ink(c); put(x, k, 0, -k.h / 2, (l, a, d) => x.fillText(l, a, d)); x.restore(); level += 1 - out;
      }
      if (b.object) { const s = w * 0.55; pictureOf(f, b.object, cx, base - level * (h + 7 * u) - s * 0.36, s * gone, Math.sin(f.t * 5) * 0.03); }
      return;
    }
    case "list": {
      const its = b.items.slice(0, 5), w = tall ? W * 0.62 : W * 0.34, h = (tall ? H * 0.052 : H * 0.095), len = p + left, step = Math.min(0.7, (len * 0.65) / Math.max(1, its.length)), sp = side(f, w), cx = tall ? W / 2 : clamp(sp.x, w * 0.53, W - w * 0.53), y0 = tall ? H * 0.1 : H * 0.14;
      x.save(); x.globalAlpha = gone; x.translate(0, (1 - out3(p / 0.3)) * -H * 0.2); x.shadowColor = "rgba(0,0,0,.4)"; x.shadowBlur = 30 * u; x.fillStyle = "#fffdf6"; round(x, cx - w / 2, y0, w, h * (its.length + 0.7), 20 * u); x.fill(); x.shadowColor = "transparent";
      its.forEach((t, k) => { const q = p - 0.2 - k * step; if (q < 0) return; const bad = t.startsWith("x "), say = bad ? t.slice(2) : t, yy = y0 + h * (k + 0.85), r = h * 0.27, xx = cx - w / 2 + h * 0.65; x.fillStyle = bad ? "#e5383b" : "#2bb673"; x.beginPath(); x.arc(xx, yy, r * back(q / 0.25), 0, 7); x.fill(); x.strokeStyle = "#fff"; x.lineWidth = r * 0.3; x.lineCap = "round"; x.beginPath(); if (bad) { x.moveTo(xx - r * 0.38, yy - r * 0.38); x.lineTo(xx + r * 0.38, yy + r * 0.38); x.moveTo(xx + r * 0.38, yy - r * 0.38); x.lineTo(xx - r * 0.38, yy + r * 0.38); } else { x.moveTo(xx - r * 0.42, yy); x.lineTo(xx - r * 0.1, yy + r * 0.36); x.lineTo(xx + r * 0.45, yy - r * 0.34); } x.stroke(); const b2 = block(x, say, FONT.heavy, w - h * 1.7, h * 0.42, { lines: 1 }); x.fillStyle = "#15161b"; put(x, b2, xx + h * 0.55, yy - b2.h / 2, (l, a, d) => x.fillText(l, a, d), "left"); }); x.restore();
      return;
    }
    case "count": {
      const q = inOut(p / Math.max(0.6, Math.min(1.6, (p + left) * 0.7))), v = Math.round(mix(b.from, b.to, q)), w = tall ? W * 0.8 : W * 0.4, sp = side(f, w), cx = tall ? W / 2 : clamp(sp.x, w / 2, W - w / 2), y = tall ? H * 0.09 : H * 0.14;
      const text = v.toLocaleString("en-US"), k = block(x, text, FONT.loud, w, H * (tall ? 0.15 : 0.3), { lines: 1 }); x.save(); x.globalAlpha = gone; x.shadowColor = "rgba(0,0,0,.5)"; x.shadowBlur = 24 * u; x.fillStyle = f.accent; put(x, k, cx, y, (l, a, d) => x.fillText(l, a, d)); x.restore(); if (b.words) label(f, b.words, cx, y + k.h + 54 * u, w, 74 * u, "#ffffff"); return;
    }
    case "meter": {
      if (tall) {
        // across the top, above the words, with the object riding on its end
        const w = W * 0.8, h = H * 0.034, y = H * 0.075, q = clamp(mix(b.from, b.to, inOut(p / Math.max(0.6, (p + left) * 0.75))) / 100), hot = q > 0.75, up = b.to > b.from, c = up ? (hot ? "#ff3b30" : q > 0.4 ? "#ffb300" : "#2bb673") : q < 0.25 ? "#ff3b30" : f.accent, jig = hot && up ? Math.sin(f.t * 60) * 5 * u : 0;
        x.save(); x.globalAlpha = gone; x.translate(W / 2, y + jig); x.shadowColor = "rgba(0,0,0,.5)"; x.shadowBlur = 26 * u; x.fillStyle = "#111217"; round(x, -w / 2, -h / 2, w, h, h / 2); x.fill(); x.shadowColor = "transparent"; const e = h * 0.16, full = Math.max(h - e * 2, (w - e * 2) * q); x.fillStyle = c; round(x, -w / 2 + e, -h / 2 + e, full, h - e * 2, h / 2 - e); x.fill(); x.restore();
        if (b.object) pictureOf(f, b.object, W / 2 - w / 2 + e + full, y + jig, h * 2.6 * gone, Math.sin(f.t * 5) * 0.08); return;
      }
      // a bar that fills up, or runs empty
      const w = tall ? W * 0.13 : W * 0.06, h = H * (tall ? 0.42 : 0.6), sp = side(f, w * 1.6), y = H * (tall ? 0.24 : 0.16), q = clamp(mix(b.from, b.to, inOut(p / Math.max(0.6, (p + left) * 0.75))) / 100), hot = q > 0.75, c = b.to > b.from ? (hot ? "#ff3b30" : q > 0.4 ? "#ffb300" : "#2bb673") : q < 0.25 ? "#ff3b30" : f.accent, jig = hot && b.to > b.from ? Math.sin(f.t * 60) * 5 * u : 0;
      x.save(); x.globalAlpha = gone; x.translate(sp.x + jig, 0); x.shadowColor = "rgba(0,0,0,.5)"; x.shadowBlur = 26 * u; x.fillStyle = "#111217"; round(x, -w / 2, y, w, h, w / 2); x.fill(); x.shadowColor = "transparent"; const inner = w * 0.7, ih = (h - w * 0.3) * q; x.fillStyle = c; round(x, -inner / 2, y + h - w * 0.15 - ih, inner, ih, inner / 2); x.fill(); x.restore();
      if (b.object) pictureOf(f, b.object, sp.x + jig, y - w * 0.35, w * 1.7 * gone, Math.sin(f.t * 5) * 0.05); return;
    }
    case "versus": {
      const [l, r] = [b.items[0] ?? "", b.items[1] ?? ""], q = back(p / 0.35), h = tall ? H * 0.066 : H * 0.12, y = tall ? H * 0.17 : H * 0.18, w = W * 0.43;
      x.save(); x.globalAlpha = gone; label(f, l, W * 0.25 - (1 - q) * W * 0.5, y, w, h, f.accent); label(f, r, W * 0.75 + (1 - q) * W * 0.5, y, w, h, "#15161b"); const z = back((p - 0.25) / 0.3); if (p > 0.25) { x.save(); x.translate(W / 2, y); x.rotate(-0.12); x.scale(z, z); label(f, "VS", 0, h * 0.95, 140 * u, h * 0.8, "#ffffff"); x.restore(); } x.restore(); return;
    }
    case "phone": {
      // the same moment, playing on a phone beside them
      const h = tall ? H * 0.34 : H * 0.62, w = h * 0.5, sp = side(f, w), q = back(p / 0.4), y = tall ? H * 0.42 : H * 0.46, im = f.place(i) ?? f.src; x.save(); x.globalAlpha = gone; x.translate(sp.x, y + (1 - q) * H * 0.6); x.rotate(Math.sin(f.t * 1.5) * 0.03 + 0.05); x.shadowColor = "rgba(0,0,0,.5)"; x.shadowBlur = 34 * u; x.fillStyle = "#0c0d10"; round(x, -w / 2, -h / 2, w, h, w * 0.15); x.fill(); x.shadowColor = "transparent"; const e = w * 0.045; round(x, -w / 2 + e, -h / 2 + e, w - e * 2, h - e * 2, w * 0.11); x.clip(); fill(x, im, { x: -w / 2 + e, y: -h / 2 + e, w: w - e * 2, h: h - e * 2 }, p, i); x.restore(); return;
    }
    case "stamp": {
      if (!b.words) return; const q = clamp(p / 0.16), k = block(x, b.words.toUpperCase(), FONT.loud, W * (tall ? 0.72 : 0.4), H * 0.13, { lines: 2, gap: 0.2 }), z = mix(2.6, 1, out3(q)), y = tall ? H * 0.24 : H * 0.3; x.save(); x.globalAlpha = q * gone; x.translate(W / 2 + (p > 0.16 && p < 0.3 ? Math.sin(p * 200) * 6 * u : 0), y); x.rotate(-0.14); x.scale(z, z); const c = b.world !== "color" && b.color ? b.color : "#e5232b"; x.fillStyle = "rgba(255,255,255,.88)"; round(x, -k.w / 2 - 34 * u, -k.h / 2 - 34 * u, k.w + 68 * u, k.h + 68 * u, 14 * u); x.fill(); x.strokeStyle = c; x.lineWidth = 11 * u; x.stroke(); x.fillStyle = c; put(x, k, 0, -k.h / 2, (l, a, d) => x.fillText(l, a, d)); x.restore(); return;
    }
    case "board": board(f, n); return;
  }
}

/** A departures board that flips from one line to the next. */
function board(f: Frame, n: Now) {
  const { x, W, H } = f, u = unit(f), wide = W > H, cols = wide ? 24 : 13, m = W * (wide ? 0.14 : 0.035), cw = (W - m * 2) / cols, ch = cw * 1.4, lines = (n.b.items.length ? n.b.items : [n.b.words]).filter(Boolean), step = Math.max(1, (n.p + n.left) / lines.length), at = Math.min(lines.length - 1, Math.floor(n.p / step)), since = n.p - at * step;
  const wrap = (t: string) => t.toUpperCase().replace(/[^A-Z0-9 $%.,!?'&:-]/g, "").split(/\s+/).reduce<string[]>((o, w) => { const l = o.length - 1; if (l >= 0 && o[l].length + 1 + w.length <= cols) o[l] += ` ${w}`; else o.push(w.slice(0, cols)); return o; }, []);
  const text = wrap(lines[at] ?? ""), prev = at ? wrap(lines[at - 1]) : [], rows = Math.max(3, ...lines.map((l) => wrap(l).length)), all = " ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789$%.,!?'&:-", y0 = H * (wide ? 0.04 : 0.075) - (1 - out3(n.p / 0.35)) * H * 0.4;
  x.save(); x.globalAlpha = clamp(n.left / 0.15); x.fillStyle = "#101115"; x.shadowColor = "rgba(0,0,0,.6)"; x.shadowBlur = 40 * u; round(x, m - 16 * u, y0 - 16 * u, W - m * 2 + 28 * u, rows * (ch + 6 * u) + 26 * u, 18 * u); x.fill(); x.shadowColor = "transparent";
  x.font = `${ch * 0.78}px "${FONT.tall}"`; x.textAlign = "center"; x.textBaseline = "alphabetic";
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const want = text[r]?.[c - Math.floor((cols - text[r].length) / 2)] ?? " ", old = prev[r]?.[c - Math.floor((cols - prev[r].length) / 2)] ?? " ", ago = since - c * 0.018 - r * 0.06, busy = ago > 0 && ago < 0.32 + rnd(c * 7 + r * 3) * 0.28 && (want !== " " || old !== " ");
    const show = ago <= 0 ? old : busy ? all[1 + Math.floor(rnd(c + r * 31 + Math.floor(f.t * 24)) * (all.length - 1))] : want, a = m + c * cw, b = y0 + r * (ch + 6 * u), w = cw - 5 * u;
    x.fillStyle = "#26282f"; round(x, a, b, w, ch, 6 * u); x.fill(); if (show !== " ") { x.fillStyle = busy ? "#c9c9c9" : r % 2 ? f.accent : "#fdfdf7"; x.fillText(show, a + w / 2, b + ch * 0.77); } x.fillStyle = "rgba(0,0,0,.55)"; x.fillRect(a, b + ch / 2 - 1.5 * u, w, 3 * u);
  }
  x.restore();
}

// ---------- deleting ----------

/** The room is a layer: it gets selected, the key goes down, and it is gone. */
function deleting(f: Frame, n: Now, before: () => void) {
  const { x, W, H } = f, u = unit(f), { p } = n, hit = 0.62;
  if (p > hit + 0.22) return;
  if (p < hit) before(); else { x.save(); x.globalAlpha = 1 - (p - hit) / 0.22; before(); x.restore(); }
}
function deleteTools(f: Frame, n: Now) {
  const { x, W, H } = f, u = unit(f), { p } = n, blue = "#2347ff", hit = 0.62; if (p > hit + 0.5) return;
  const q = out3(p / 0.25), a = clamp((hit + 0.5 - p) / 0.25), b = { x: 24 * u, y: 24 * u, w: (W - 48 * u) * q, h: (H - 48 * u) * q };
  x.save(); if (p < hit) { x.strokeStyle = blue; x.lineWidth = 6 * u; x.strokeRect(b.x, b.y, b.w, b.h); for (const [cx, cy] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0], [0.5, 1], [0, 0.5], [1, 0.5]]) { x.fillStyle = "#fff"; x.fillRect(b.x + b.w * cx - 13 * u, b.y + b.h * cy - 13 * u, 26 * u, 26 * u); x.strokeRect(b.x + b.w * cx - 13 * u, b.y + b.h * cy - 13 * u, 26 * u, 26 * u); } }
  // the key itself, pressed on the word
  const kw = 330 * u, kh = 122 * u, down = p > hit - 0.08 && p < hit + 0.1 ? 12 * u : 0, kx = W / 2 - kw / 2, ky = (W < H ? H * 0.16 : H * 0.72) + (1 - out3(p / 0.25)) * H * (W < H ? -0.3 : 0.35); x.globalAlpha = a; x.shadowColor = "rgba(0,0,0,.45)"; x.shadowBlur = 30 * u; x.fillStyle = "#b9bcc4"; round(x, kx, ky + 14 * u, kw, kh, 24 * u); x.fill(); x.shadowColor = "transparent"; x.fillStyle = "#f4f5f7"; round(x, kx, ky + down, kw, kh, 24 * u); x.fill(); x.fillStyle = "#33353d"; x.font = `${46 * u}px "${FONT.plain}"`; x.textAlign = "center"; x.textBaseline = "middle"; x.fillText("delete", W / 2, ky + down + kh / 2); x.restore();
}

/** One place turns into the next: draws what is still left of the old one. */
function turning(f: Frame, i: number, p: number, before: () => void) {
  const { x, W, H, hand } = f, q = inOut(p), d = (i + hand.seed) % 2 ? 1 : -1; x.save(); x.beginPath();
  switch (hand.cut) {
    case "wipe": x.rect(d > 0 ? W * q : 0, 0, W * (1 - q), H); x.clip(); before(); break;
    case "circle": { const r = Math.hypot(W, H) * 0.6 * q; x.rect(0, 0, W, H); x.arc(f.box ? f.box.x + f.box.w / 2 : W / 2, H * 0.45, r, 0, Math.PI * 2, true); x.clip("evenodd"); before(); break; }
    case "strips": for (let k = 0; k < 8; k++) { const h = H * (1 - clamp(q * 1.7 - k * 0.1)); x.rect((k * W) / 8, d > 0 ? H - h : 0, W / 8 + 1, h); } x.clip(); before(); break;
    case "push": x.translate(d * W * q, 0); x.rect(0, 0, W, H); x.clip(); before(); break;
    case "blocks": { const g = W / 6; for (let r = 0; r * g < H; r++) for (let c = 0; c < 6; c++) if (rnd(r * 19 + c * 7 + i) > q) x.rect(c * g, r * g, g + 1, g + 1); x.clip(); before(); break; }
    case "tear": { const e = (k: number) => W * (d > 0 ? q * 1.15 - 0.1 : 1.1 - q * 1.15) + (rnd(k + i * 5) - 0.5) * W * 0.09; x.moveTo(d > 0 ? W * 1.2 : -W * 0.2, 0); for (let k = 0; k <= 26; k++) x.lineTo(e(k), (k / 26) * H); x.lineTo(d > 0 ? W * 1.2 : -W * 0.2, H); x.closePath(); x.save(); x.clip(); before(); x.restore(); x.beginPath(); for (let k = 0; k <= 26; k++) x.lineTo(e(k), (k / 26) * H); x.strokeStyle = "#ffffff"; x.lineWidth = 16 * unit(f); x.stroke(); break; }
    case "zoom": x.globalAlpha = 1 - q; x.translate(W / 2, H / 2); x.scale(1 + q * 0.8, 1 + q * 0.8); x.translate(-W / 2, -H / 2); before(); break;
  }
  x.restore();
}

// ---------- one frame ----------

const bare = (b: StageBeat) => b.act === "none" && ["color", "dark", "empty", "wall"].includes(b.world);
export function drawStage(f: Frame) {
  const { x, W, H } = f, whole = !!f.crowd;
  // nobody is cut out of a full picture, so a flat colour in which nothing happens would be an empty screen
  if (whole && f.beats.some(bare)) f = { ...f, beats: f.beats.map((k) => (bare(k) ? { ...k, world: "room" } : k)) };
  let i = 0; for (let k = 0; k < f.beats.length; k++) if (f.t >= f.beats[k].start) i = k;
  const b = f.beats[i]; if (!b) { x.drawImage(f.src, 0, 0); return; }
  const n: Now = { b, i, p: f.t - b.start, left: b.end - f.t }, was = i ? f.beats[i - 1] : null, old: Now | null = was ? { b: { ...was, words: "", thing: "none" }, i: i - 1, p: f.t - was.start, left: 9 } : null;
  const moved = !!was && (was.world !== b.world || b.world === "footage" || b.world === "photo" || b.world === "wall") && !(was.world === "room" && b.world === "room");
  if (whole) f.who = b.act !== "none" && b.act !== "grow" && b.act !== "delete" ? f.src : null;
  // the camera leans in a little on every beat, the other way every time
  const z = i % 2 ? mix(1.075, 1.02, out3(n.p / 5)) : mix(1.0, 1.06, out3(n.p / 5)), cx = f.box ? f.box.x + f.box.w / 2 : W / 2, cy = f.box ? Math.min(H * 0.6, f.box.y + f.box.h * 0.3) : H * 0.45;
  const hit = n.p < 0.12 && moved ? 1.05 - (n.p / 0.12) * 0.05 : 1;
  // a long moment gets a second look: closer, halfway through
  const long = b.end - b.start, again = !whole && long > 3.2 && b.act === "none" && n.p > long / 2 ? 1.13 : 1;
  const close = again !== 1 ? again : whole && b.world === "room" ? 1 + ((b.act === "grow" ? 0.34 : i % 2 ? 0.16 : 0) * out3(n.p / 0.25)) : 1;
  x.save(); x.translate(cx, cy); x.scale(z * hit * close, z * hit * close); x.translate(-cx, -cy);
  world(f, n);
  if (b.act === "delete" && old) deleting(f, n, () => world(f, old));
  else if (moved && n.p < 0.24 && old) {
    turning(f, i, n.p / 0.24, () => world(f, old));
  }
  if (whole) { person(f, n); x.restore(); x.save(); }
  if (b.where === "behind" && b.words && b.thing !== "stamp" && b.thing !== "board" && b.thing !== "count" && (b.act !== "delete" || n.p > 0.8)) { const pale = (!whole || (b.act === "shrink" && n.p < 2) || b.act === "vanish") && (b.world === "empty" || b.world === "wall" || (b.world === "color" && light(b.color || f.accent))); { x.save(); if (again !== 1) { x.translate(cx, cy); x.scale(1 / again, 1 / again); x.translate(-cx, -cy); } behind(f, b.words, FONT[b.voice] ?? FONT.loud, { color: pale ? "#111216" : "#ffffff", second: b.world === "color" ? undefined : f.accent, p: b.act === "delete" ? n.p - 0.8 : n.p, left: n.left, under: b.thing === "meter" && f.W < f.H, hat: b.motion === "hat" && ["one", "big", "tiny"].includes(b.thing) ? Math.min(f.W, f.H) * (b.thing === "big" ? 0.3 : 0.24) : 0 }); x.restore(); } }
  thingsBehind(f, n);
  if (!whole) person(f, n);
  x.restore();
  thingsFront(f, n);
  if (b.act === "delete") deleteTools(f, n);
  if (b.act === "freeze" && n.p < 0.18) { x.fillStyle = `rgba(255,255,255,${0.85 * (1 - n.p / 0.18)})`; x.fillRect(0, 0, W, H); }
}
