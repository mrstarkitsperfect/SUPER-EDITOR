// Multicam groups: sync (see sync.ts), labels, main audio, color match.
import type { ColorFix, MediaAsset, MulticamGroup, SyncMethod } from "../../shared/types.ts";
import { frameColor } from "./ffmpeg.ts";
import { syncAngles } from "./sync.ts";
import { assetPath, id } from "./store.ts";

const isVideo = (a?: MediaAsset) => !!a && a.hasVideo !== false;

export async function createMulticam(
  name: string, input: MediaAsset[], onProgress?: (p: number, m: string) => void,
  opts: { method?: SyncMethod; thorough?: boolean } = {},
): Promise<MulticamGroup> {
  if (input.length < 2) throw new Error("Pick at least two angles");
  // cameras first (the first camera sets the group length), then audio-only recorder / mic tracks
  const assets = [...input.filter(isVideo), ...input.filter((a) => !isVideo(a))];
  if (!isVideo(assets[0])) throw new Error("Pick at least one video angle");
  const method = opts.method ?? "audio";
  const s = await syncAngles(assets, method, { thorough: opts.thorough, onProgress: (p, m) => onProgress?.(p * 0.8, m) });
  let cam = 0, mic = 0;
  const angles = assets.map((a, i) => ({ assetId: a.id, label: isVideo(a) ? `Cam ${++cam}` : `Audio ${++mic}`, offset: s.offsets[i] }));
  const firstAudioOnly = assets.findIndex((a) => !isVideo(a) && a.hasAudio);
  const g: MulticamGroup = {
    id: id("mc"), name, angles, duration: groupDuration(angles, assets), syncConfidence: s.confidence, syncMethod: method, syncNotes: s.notes,
    // a separate recorder track is almost always the good audio
    ...(firstAudioOnly >= 0 ? { mainAudio: firstAudioOnly } : {}),
  };
  onProgress?.(0.8, "Matching camera colors");
  await colorMatch(g, assets).catch((e: Error) => console.warn("color match:", e.message));
  return g;
}

/** The group runs while the main camera has footage. */
function groupDuration(angles: { offset: number }[], assets: (MediaAsset | undefined)[]) {
  return Math.round((angles[0].offset + (assets[0]?.duration ?? 0)) * 1000) / 1000;
}

/** Sync an existing group again (keeps labels, colors and audio choices). */
export async function resyncMulticam(g: MulticamGroup, media: MediaAsset[], method: SyncMethod, thorough = false, onProgress?: (p: number, m: string) => void) {
  const assets = g.angles.map((a) => media.find((m) => m.id === a.assetId));
  if (assets.some((a) => !a)) throw new Error("An angle's file is missing from the media bin");
  const s = await syncAngles(assets as MediaAsset[], method, { thorough, onProgress });
  g.angles.forEach((a, i) => { a.offset = s.offsets[i]; });
  g.syncConfidence = s.confidence;
  g.syncMethod = method;
  g.syncNotes = s.notes;
  g.duration = groupDuration(g.angles, assets);
}

/** After a manual offset change: earliest angle back to 0, duration follows the main camera. */
export function normalizeOffsets(g: MulticamGroup, media: MediaAsset[]) {
  const min = Math.min(...g.angles.map((a) => a.offset));
  g.angles.forEach((a) => { a.offset = Math.round((a.offset - min) * 10000) / 10000; });
  g.duration = groupDuration(g.angles, g.angles.map((a) => media.find((m) => m.id === a.assetId)));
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
