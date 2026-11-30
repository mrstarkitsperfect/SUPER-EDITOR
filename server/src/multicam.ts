// Multicam: sync angles by audio cross-correlation.
import type { ColorFix, MediaAsset, MulticamGroup } from "../../shared/types.ts";
import { envelope, frameColor } from "./ffmpeg.ts";
import { assetPath, id } from "./store.ts";

const RATE = 100; // envelope samples per second
const WINDOW = 240; // seconds of audio used for sync
const MAX_LAG = 90; // seconds

function onsets(env: number[]): Float32Array {
  // positive first difference highlights claps, plosives, word onsets
  const out = new Float32Array(env.length);
  for (let i = 1; i < env.length; i++) out[i] = Math.max(0, env[i] - env[i - 1]);
  let mean = 0;
  for (const v of out) mean += v;
  mean /= out.length || 1;
  let sd = 0;
  for (const v of out) sd += (v - mean) ** 2;
  sd = Math.sqrt(sd / (out.length || 1)) || 1;
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - mean) / sd;
  return out;
}

/** Returns lag (seconds) such that angle time t matches master time t + lag, and a 0..1 confidence. */
export function bestLag(master: Float32Array, other: Float32Array): { lag: number; confidence: number } {
  const maxLag = Math.min(MAX_LAG * RATE, Math.max(master.length, other.length));
  let best = 0, bestScore = -Infinity, second = -Infinity;
  const scores: number[] = [];
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let s = 0, n = 0;
    const i0 = Math.max(0, -lag), i1 = Math.min(other.length, master.length - lag);
    for (let i = i0; i < i1; i++) { s += other[i] * master[i + lag]; n++; }
    const score = n > RATE * 5 ? s / n : -Infinity;
    scores.push(score);
    if (score > bestScore) { second = bestScore; bestScore = score; best = lag; }
  }
  // confidence: how far the peak stands above the rest
  const finite = scores.filter(Number.isFinite);
  const mean = finite.reduce((a, b) => a + b, 0) / (finite.length || 1);
  const sd = Math.sqrt(finite.reduce((a, b) => a + (b - mean) ** 2, 0) / (finite.length || 1)) || 1;
  const z = (bestScore - mean) / sd;
  void second;
  return { lag: best / RATE, confidence: Math.max(0, Math.min(1, (z - 3) / 7)) };
}

const isVideo = (a?: MediaAsset) => !!a && a.hasVideo !== false;

export async function createMulticam(name: string, input: MediaAsset[], onProgress?: (p: number, m: string) => void): Promise<MulticamGroup> {
  if (input.length < 2) throw new Error("Pick at least two angles");
  // cameras first (the first camera sets the group length), then audio-only recorder / mic tracks
  const assets = [...input.filter(isVideo), ...input.filter((a) => !isVideo(a))];
  if (!isVideo(assets[0])) throw new Error("Pick at least one video angle");
  const envs: Float32Array[] = [];
  for (const [i, a] of assets.entries()) {
    onProgress?.(0.05 + (0.55 * i) / assets.length, `Reading audio from ${a.name}`);
    envs.push(a.hasAudio ? onsets(await envelope(assetPath(a), RATE, WINDOW)) : new Float32Array());
  }
  onProgress?.(0.65, "Lining up angles");
  const offsets = [0];
  const confidence = [1];
  for (let i = 1; i < assets.length; i++) {
    if (!envs[0].length || !envs[i].length) { offsets.push(0); confidence.push(0); continue; }
    const { lag, confidence: c } = bestLag(envs[0], envs[i]);
    // angle sample i matches master sample i + lag -> angle starts at master time `lag`
    offsets.push(lag);
    confidence.push(Math.round(c * 100) / 100);
  }
  // shift so the earliest angle starts at 0
  const minOff = Math.min(...offsets);
  let cam = 0, mic = 0;
  const angles = assets.map((a, i) => ({
    assetId: a.id,
    label: isVideo(a) ? `Cam ${++cam}` : `Audio ${++mic}`,
    offset: Math.round((offsets[i] - minOff) * 1000) / 1000,
  }));
  // group runs while the master angle has footage
  const duration = angles[0].offset + assets[0].duration;
  const firstAudioOnly = assets.findIndex((a) => !isVideo(a) && a.hasAudio);
  const g: MulticamGroup = {
    id: id("mc"), name, angles, duration, syncConfidence: confidence,
    // a separate recorder track is almost always the good audio
    ...(firstAudioOnly >= 0 ? { mainAudio: firstAudioOnly } : {}),
  };
  onProgress?.(0.8, "Matching camera colors");
  await colorMatch(g, assets).catch((e: Error) => console.warn("color match:", e.message));
  return g;
}

/**
 * Makes every camera look like the reference camera: per-channel gains (white balance and exposure)
 * and contrast, measured on frames from the stretch where all cameras are rolling.
 * Corrections are softened and capped so different framing (a dark wall behind one person) isn't "fixed".
 */
export async function colorMatch(g: MulticamGroup, media: MediaAsset[], ref = g.colorRef ?? 0): Promise<void> {
  const cams = g.angles.map((a, i) => ({ a, i, asset: media.find((m) => m.id === a.assetId) })).filter((x) => isVideo(x.asset));
  if (cams.length < 2) return;
  const refCam = cams.find((c) => c.i === ref) ?? cams[0];
  const from = Math.max(...cams.map((c) => c.a.offset));
  const to = Math.min(...cams.map((c) => c.a.offset + (c.asset?.duration ?? 0)));
  const span = to > from + 2 ? [from, to] : [refCam.a.offset, refCam.a.offset + (refCam.asset?.duration ?? 0)];
  const times = Array.from({ length: 8 }, (_, k) => span[0] + ((k + 0.5) / 8) * (span[1] - span[0]));
  const stats = new Map<number, { r: number; g: number; b: number; sd: number }>();
  for (const c of cams) {
    const got = (await Promise.all(times.map((t) => frameColor(assetPath(c.asset!), Math.max(0, t - c.a.offset))))).filter((x): x is NonNullable<typeof x> => !!x);
    if (!got.length) continue;
    const avg = (k: "r" | "g" | "b" | "sd") => got.reduce((s, x) => s + x[k], 0) / got.length;
    stats.set(c.i, { r: avg("r"), g: avg("g"), b: avg("b"), sd: avg("sd") });
  }
  const R = stats.get(refCam.i);
  if (!R) return;
  const soften = (ratio: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, 1 + (ratio - 1) * 0.9));
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  for (const c of cams) {
    const S = stats.get(c.i);
    if (!S || c.i === refCam.i) { delete c.a.color; continue; }
    const fix: ColorFix = {
      r: r3(soften(R.r / Math.max(1, S.r), 0.7, 1.45)),
      g: r3(soften(R.g / Math.max(1, S.g), 0.7, 1.45)),
      b: r3(soften(R.b / Math.max(1, S.b), 0.7, 1.45)),
      contrast: r3(soften(R.sd / Math.max(1, S.sd), 0.85, 1.2)),
      brightness: 0,
    };
    // eq contrast pivots on mid grey; shift back so overall exposure still matches the reference
    const mRef = (0.2126 * R.r + 0.7152 * R.g + 0.0722 * R.b) / 255;
    fix.brightness = r3((mRef - 0.5) * (1 - fix.contrast));
    g.angles[c.i].color = fix;
  }
  g.colorRef = refCam.i;
}
