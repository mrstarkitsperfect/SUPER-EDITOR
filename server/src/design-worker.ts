// Draws one stretch of video that acts out what is said (see stage.ts). Its own process, so the editor stays quick while it works.
// Reads a job file, tells how far it is on standard output.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createCanvas, GlobalFonts, loadImage, type Canvas, type Image } from "@napi-rs/canvas";
import * as ort from "onnxruntime-node";
import type { StageBeat, StageHand } from "../../shared/types.ts";
import { drawStage, type Box } from "./stage.ts";

export interface DesignJob {
  input: string; output: string; ffmpeg: string; fonts: string; model: string | null; /** Several people: the whole picture is the actor, nobody is cut out. */ crowd?: boolean;
  W: number; H: number; fps: number; fpsExpr: string; seconds: number;
  accent: string; hand: StageHand; beats: StageBeat[];
  /** For beats that show other footage: the file, where to start, and filters that make it look right. */
  clips: Record<number, { file: string; at: number; filter?: string }>;
  /** Pictures of the objects, by emoji. */
  things: Record<string, string>;
  /** Only these moments, as pictures (for checks and previews). */
  stills?: number[];
}
const job = JSON.parse(fs.readFileSync(process.argv[2], "utf8")) as DesignJob;
const say = (o: unknown) => process.stdout.write(JSON.stringify(o) + "\n");
const { W, H } = job;

const fonts: Record<string, string> = { "Anton-Regular.ttf": "Anton", "BebasNeue-Regular.ttf": "Bebas Neue", "ChoppaSerif-Black.ttf": "Choppa Serif Black", "ChoppaSerif-Italic.ttf": "Choppa Serif Italic", "Inter-ExtraBold.ttf": "Inter ExtraBold", "Inter-SemiBold.ttf": "Inter SemiBold" };
for (const [f, name] of Object.entries(fonts)) GlobalFonts.registerFromPath(path.join(job.fonts, f), name);

// ---------- cutting the person out ----------

const even32 = (v: number) => Math.max(32, Math.round(v / 32) * 32);
const mw = W < H ? 288 : even32((288 * W) / H), mh = W < H ? even32((288 * H) / W) : 288;
async function openModel(): Promise<ort.InferenceSession | null> {
  if (!job.model || job.crowd) return null;
  // the graphics card when there is one (Windows: any brand), else the processor
  const ways = process.platform === "win32" ? [["dml", "cpu"], ["cpu"]] : process.platform === "darwin" ? [["coreml", "cpu"], ["cpu"]] : [["cpu"]];
  for (const executionProviders of ways) {
    try {
      const s = await ort.InferenceSession.create(job.model, { executionProviders, graphOptimizationLevel: "all" });
      await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", new Float32Array(3 * mw * mh), [1, 3, mh, mw]) });
      say({ using: executionProviders[0] });
      return s;
    } catch (e) { say({ note: `${executionProviders[0]}: ${(e as Error).message.slice(0, 200)}` }); }
  }
  return null;
}
const small = createCanvas(mw, mh), sx = small.getContext("2d");
async function matte(s: ort.InferenceSession, c: Canvas): Promise<Float32Array> {
  sx.drawImage(c, 0, 0, mw, mh);
  const d = sx.getImageData(0, 0, mw, mh).data, n = mw * mh, f = new Float32Array(3 * n);
  for (let k = 0; k < n; k++) for (let q = 0; q < 3; q++) f[q * n + k] = d[k * 4 + q] / 127.5 - 1;
  const r = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", f, [1, 3, mh, mw]) });
  return r[s.outputNames[0]].data as Float32Array;
}
/** Drops bits that aren't joined to the biggest shape (a poster on the wall, a logo), and says how much is left and where. */
function tidy(m: Float32Array): { box: Box | null } {
  const g = 8, cw = Math.floor(mw / g), ch = Math.floor(mh / g), on = new Uint8Array(cw * ch), label = new Int16Array(cw * ch).fill(-1);
  for (let r = 0; r < ch; r++) for (let c = 0; c < cw; c++) { let s = 0; for (let a = 0; a < g; a += 2) for (let b = 0; b < g; b += 2) s += m[(r * g + a) * mw + c * g + b]; on[r * cw + c] = s > 4 ? 1 : 0; }
  const sizes: number[] = [];
  for (let i = 0; i < on.length; i++) if (on[i] && label[i] < 0) {
    const id = sizes.length, todo = [i]; label[i] = id; let n = 0;
    while (todo.length) { const k = todo.pop()!, r = Math.floor(k / cw), c = k % cw; n++; for (const [a, b] of [[r - 1, c], [r + 1, c], [r, c - 1], [r, c + 1]]) { const q = a * cw + b; if (a >= 0 && a < ch && b >= 0 && b < cw && on[q] && label[q] < 0) { label[q] = id; todo.push(q); } } }
    sizes.push(n);
  }
  const top = Math.max(0, ...sizes), all = cw * ch;
  if (top < all * 0.05) return { box: null };
  // keep the big shape and others nearly as big (two people)
  const keep = sizes.map((n) => n >= Math.max(top * 0.25, all * 0.03));
  let x0 = cw, x1 = 0, y0 = ch, y1 = 0;
  for (let r = 0; r < ch; r++) for (let c = 0; c < cw; c++) {
    const l = label[r * cw + c];
    if (l >= 0 && keep[l]) { x0 = Math.min(x0, c); x1 = Math.max(x1, c + 1); y0 = Math.min(y0, r); y1 = Math.max(y1, r + 1); continue; }
    let near = false; for (let a = -1; a <= 1 && !near; a++) for (let b = -1; b <= 1; b++) { const q = (r + a) * cw + c + b, k = r + a >= 0 && r + a < ch && c + b >= 0 && c + b < cw ? label[q] : -1; if (k >= 0 && keep[k]) { near = true; break; } }
    if (!near) for (let a = 0; a < g; a++) for (let b = 0; b < g; b++) m[(r * g + a) * mw + c * g + b] = 0;
  }
  return { box: { x: (x0 / cw) * W, y: (y0 / ch) * H, w: ((x1 - x0) / cw) * W, h: ((y1 - y0) / ch) * H } };
}
const maskC = createCanvas(mw, mh), mx = maskC.getContext("2d");
function cutOut(src: Canvas, m: Float32Array, into: Canvas) {
  const id = mx.createImageData(mw, mh);
  // a slightly tighter edge, so the old background doesn't shine through
  for (let k = 0; k < m.length; k++) id.data[k * 4 + 3] = Math.max(0, Math.min(1, (m[k] - 0.18) / 0.7)) * 255;
  mx.putImageData(id, 0, 0);
  const x = into.getContext("2d");
  x.globalCompositeOperation = "copy"; x.drawImage(maskC, 0, 0, W, H); x.globalCompositeOperation = "source-in"; x.drawImage(src, 0, 0);
}

// ---------- frames in, frames out ----------

async function* frames(file = job.input, vf = `fps=${job.fpsExpr},scale=${W}:${H}`, size = W * H * 4, seek: string[] = []): AsyncGenerator<Buffer> {
  const p = spawn(job.ffmpeg, ["-v", "error", ...seek, "-i", file, "-an", "-vf", vf, "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"], { stdio: ["ignore", "pipe", "inherit"] });
  let buf = Buffer.allocUnsafe(size), at = 0;
  for await (const chunk of p.stdout as AsyncIterable<Buffer>) {
    let from = 0;
    while (from < chunk.length) { const n = Math.min(size - at, chunk.length - from); chunk.copy(buf, at, from, from + n); at += n; from += n; if (at === size) { yield buf; buf = Buffer.allocUnsafe(size); at = 0; } }
  }
}

const model = await openModel();
const total = Math.round(job.seconds * job.fps), stills = job.stills?.map((t) => Math.min(total - 1, Math.round(t * job.fps)));
const enc = stills ? null : spawn(job.ffmpeg, ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${W}x${H}`, "-r", job.fpsExpr, "-i", "pipe:0", "-i", job.input, "-map", "0:v", "-map", "1:a?", "-c:a", "copy",
  "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-g", String(Math.round(job.fps * 2)), "-movflags", "+faststart", job.output], { stdio: ["pipe", "ignore", "inherit"] });
const done = enc ? new Promise<void>((ok, no) => enc.on("close", (c) => (c ? no(new Error(`ffmpeg stopped with ${c}`)) : ok()))) : Promise.resolve();

const things = new Map<string, Image>(), photos = new Map<number, Image>();
for (const [k, f] of Object.entries(job.things)) { try { things.set(k, await loadImage(f)); } catch { say({ note: `no picture for ${k}` }); } }
for (const [k, b] of job.beats.entries()) if (b.photo) { try { photos.set(k, await loadImage(b.photo.file)); } catch { say({ note: `photo ${k} can't be read` }); } }
/** Footage behind the person plays along: each beat reads its own stretch, and its last frame stays for the wall. */
const PW = W < H ? 540 : 960, PH = W < H ? 960 : 540, psize = PW * PH * 4;
const places = new Map<number, { c: Canvas; it: AsyncGenerator<Buffer> | null }>();
async function follow(t: number) {
  for (const [k, b] of job.beats.entries()) {
    const c = job.clips[k]; if (!c || t < b.start - 0.001 || t > b.end + 0.3) continue;
    let p = places.get(k);
    if (!p) { p = { c: createCanvas(PW, PH), it: frames(c.file, `${c.filter ? c.filter + "," : ""}fps=${job.fpsExpr},scale=${PW}:${PH}:force_original_aspect_ratio=increase,crop=${PW}:${PH}`, psize, ["-ss", String(c.at), "-t", String(b.end - b.start + 0.6)]) }; places.set(k, p); }
    const n = await p.it?.next(); if (!n || n.done) { p.it = null; continue; }
    const x = p.c.getContext("2d"), d = x.createImageData(PW, PH); d.data.set(n.value); x.putImageData(d, 0, 0);
  }
}
const out = createCanvas(W, H), ox = out.getContext("2d"), srcC = createCanvas(W, H), srcX = srcC.getContext("2d"), whoC = createCanvas(W, H);
let box: Box | null = null, missing = 0, cut: Float32Array | null = null, i = 0;
/** Every second frame is cut out for real; the one before it gets the average of its neighbours. */
type Step = { px: Buffer; mask: Float32Array | null; box: Box | null };
const show = (px: Buffer) => { const d = srcX.createImageData(W, H); d.data.set(px); srcX.putImageData(d, 0, 0); };
async function look(px: Buffer): Promise<Step> {
  if (!model) return { px, mask: null, box: null };
  show(px);
  const m = Float32Array.from(await matte(model, srcC)), b = tidy(m).box;
  return { px, mask: b ? m : null, box: b };
}
async function draw(s: Step) {
  const t = i / job.fps;
  // the person's place, steadied; when they are gone for a moment the look keeps its layout
  if (s.box) { missing = 0; const k = box ? 1 - Math.exp(-1 / (job.fps * 0.35)) : 1, b = box ?? s.box; box = { x: b.x + (s.box.x - b.x) * k, y: b.y + (s.box.y - b.y) * k, w: b.w + (s.box.w - b.w) * k, h: b.h + (s.box.h - b.h) * k }; }
  else if (++missing > job.fps * 0.5) box = null;
  await follow(t);
  if (!stills || stills.includes(i)) {
    show(s.px);
    let who: Canvas | null = null;
    if (s.mask) { who = whoC; cutOut(srcC, s.mask, who); }
    ox.reset(); ox.save();
    drawStage({ crowd: job.crowd, x: ox, W, H, t, src: srcC, who, box: who ? box : null, accent: job.accent, hand: job.hand, beats: job.beats, place: (k) => photos.get(k) ?? places.get(k)?.c ?? null, thing: (e) => things.get(e) ?? null });
    ox.restore();
    if (stills) fs.writeFileSync(`${job.output}-${stills.indexOf(i)}.jpg`, out.toBuffer("image/jpeg", 88));
    if (enc) { const d = Buffer.from(out.data()); if (!enc.stdin!.write(d)) await new Promise((ok) => enc.stdin!.once("drain", ok)); }
  }
  i++;
  if (i % 15 === 0) say({ progress: i / total });
}
let held: Buffer | null = null, seen = 0;
for await (const px of frames()) {
  if (i + (held ? 1 : 0) >= total || (stills && i > Math.max(...stills))) break;
  if (seen++ % 2 && total > 2) { held = px; continue; }
  const next = await look(px);
  if (held) {
    const a = cut, b = next.mask, mask = a && b ? a.map((v, k) => (v + b[k]) / 2) : null;
    await draw({ px: held, mask: mask ?? b ?? a, box: next.box ?? box });
    held = null;
  }
  cut = next.mask;
  await draw(next);
}
if (held && i < total) await draw({ px: held, mask: cut, box });
enc?.stdin!.end();
await done;
say({ done: true });
process.exit(0);
