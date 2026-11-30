// Multicam: sync angles by audio cross-correlation.
import type { MediaAsset, MulticamGroup } from "../../shared/types.ts";
import { envelope } from "./ffmpeg.ts";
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

export async function createMulticam(name: string, assets: MediaAsset[], onProgress?: (p: number, m: string) => void): Promise<MulticamGroup> {
  if (assets.length < 2) throw new Error("Pick at least two angles");
  const envs: Float32Array[] = [];
  for (const [i, a] of assets.entries()) {
    onProgress?.(0.1 + (0.6 * i) / assets.length, `Reading audio from ${a.name}`);
    envs.push(a.hasAudio ? onsets(await envelope(assetPath(a), RATE, WINDOW)) : new Float32Array());
  }
  onProgress?.(0.75, "Lining up angles");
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
  const angles = assets.map((a, i) => ({ assetId: a.id, label: `Cam ${i + 1}`, offset: Math.round((offsets[i] - minOff) * 1000) / 1000 }));
  // group runs while the master angle has footage
  const duration = angles[0].offset + assets[0].duration;
  return { id: id("mc"), name, angles, duration, syncConfidence: confidence };
}
