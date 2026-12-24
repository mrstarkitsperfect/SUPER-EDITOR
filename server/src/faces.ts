import { createCanvas, loadImage } from "@napi-rs/canvas";
import * as ort from "onnxruntime-node";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Finds faces in stills (YuNet from OpenCV, MIT licence, 230 KB, in ../assets): only where they are, never whose.
// Runs on this computer in a few milliseconds.

const MODEL = path.join(path.dirname(fileURLToPath(import.meta.url)), "../assets/face_detection_yunet_2023mar.onnx");
const N = 640;
let session: Promise<ort.InferenceSession> | null = null;

interface Face { x: number; y: number; w: number; h: number; score: number; /** The eyes are above the mouth. */ upright: boolean }

async function find(img: Awaited<ReturnType<typeof loadImage>>, turn: number): Promise<Face[]> {
  const c = createCanvas(N, N), x = c.getContext("2d"), k = N / Math.max(img.width, img.height);
  x.translate(N / 2, N / 2); x.rotate((turn * Math.PI) / 180); x.drawImage(img, (-img.width * k) / 2, (-img.height * k) / 2, img.width * k, img.height * k);
  const px = x.getImageData(0, 0, N, N).data, d = new Float32Array(3 * N * N);
  for (let i = 0; i < N * N; i++) { d[i] = px[i * 4 + 2]; d[i + N * N] = px[i * 4 + 1]; d[i + 2 * N * N] = px[i * 4]; }
  const s = await (session ??= ort.InferenceSession.create(MODEL).catch((e) => { session = null; throw e; }));
  const out = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", d, [1, 3, N, N]) });
  const all: Face[] = [];
  for (const st of [8, 16, 32]) {
    const get = (n: string) => out[`${n}_${st}`].data as Float32Array, cls = get("cls"), obj = get("obj"), box = get("bbox"), kps = get("kps"), side = N / st;
    for (let i = 0; i < cls.length; i++) {
      const score = Math.sqrt(Math.max(0, Math.min(1, cls[i])) * Math.max(0, Math.min(1, obj[i])));
      if (score < 0.7) continue;
      const col = i % side, row = Math.floor(i / side), w = Math.exp(box[i * 4 + 2]) * st, h = Math.exp(box[i * 4 + 3]) * st;
      const at = (n: number) => [kps[i * 10 + n * 2], kps[i * 10 + n * 2 + 1]], [a, b, , m, o] = [0, 1, 2, 3, 4].map(at);
      const dx = m[0] + o[0] - a[0] - b[0], dy = m[1] + o[1] - a[1] - b[1];
      all.push({ x: (col + box[i * 4]) * st - w / 2, y: (row + box[i * 4 + 1]) * st - h / 2, w, h, score, upright: dy > Math.abs(dx) });
    }
  }
  const keep: Face[] = [];
  for (const f of all.sort((p, q) => q.score - p.score)) {
    if (keep.every((g) => { const w = Math.min(f.x + f.w, g.x + g.w) - Math.max(f.x, g.x), h = Math.min(f.y + f.h, g.y + g.h) - Math.max(f.y, g.y); return w <= 0 || h <= 0 || (w * h) / (f.w * f.h + g.w * g.h - w * h) < 0.3; })) keep.push(f);
  }
  return keep;
}

export interface Heads { /** Degrees clockwise that put the heads up; 0 when it is fine or too close to call. */ turn: 0 | 90 | 180 | 270; /** People close enough to matter, in a typical still. */ people: number; /** The biggest face, as a part of the picture's longest side. */ size: number; /** Stills with a face in them. */ seen: number }

/** Which way is up, and how many people are close by. */
export async function heads(stills: Buffer[]): Promise<Heads> {
  const turns = [0, 90, 180, 270] as const, votes = [0, 0, 0, 0], imgs = await Promise.all(stills.filter((s) => s.length).map((s) => loadImage(s))), found: Face[][][] = [];
  // a big face is also found on its side, but never as surely: that is why a sure face counts for so much more
  for (const [t, turn] of turns.entries()) {
    found[t] = [];
    for (const img of imgs) { const f = (await find(img, turn)).filter((g) => g.upright); found[t].push(f); votes[t] += f.reduce((n, g) => n + ((g.score - 0.7) / 0.25) ** 6, 0); }
  }
  let best = votes.indexOf(Math.max(...votes));
  // turning a good clip is worse than leaving a sideways one: it has to be plain, in more than one still
  if (best && (votes[best] < 0.6 || votes[best] < votes[0] * 2.5 || found[best].filter((f) => f.length).length < 2)) best = 0;
  const each = found[best].map((f) => { const big = Math.max(0, ...f.map((g) => g.w)); return { n: f.filter((g) => g.w > big * 0.4).length, big: big / N }; }).filter((e) => e.n).sort((a, b) => a.n - b.n);
  return { turn: turns[best], people: each[Math.floor(each.length / 2)]?.n ?? 0, size: Math.max(0, ...each.map((e) => e.big)), seen: each.length };
}
