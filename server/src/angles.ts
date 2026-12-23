// A multicam angle (camera) can hold several files: split recordings, or a camera restarted later.
import type { AngleClip, ColorFix, ColorGrade, MediaAsset, MulticamAngle, MulticamGroup } from "../../shared/types.ts";

export const angleClips = (a: MulticamAngle): AngleClip[] => [{ assetId: a.assetId, offset: a.offset }, ...(a.more ?? [])];

export const isVideo = (a?: MediaAsset) => !!a && a.hasVideo !== false;

/** The file of angle `a` that is rolling at group time `t` (with its file time), or null. */
export function clipAt(a: MulticamAngle | undefined, t: number, media: MediaAsset[]): { asset: MediaAsset; time: number; clip: AngleClip } | null {
  if (!a) return null;
  for (const c of angleClips(a)) {
    const asset = media.find((m) => m.id === c.assetId);
    if (asset && t >= c.offset - 0.02 && t < c.offset + asset.duration) return { asset, time: Math.max(0, t - c.offset), clip: c };
  }
  return null;
}

/** Every file in the group with its angle index. */
export function flatClips(g: MulticamGroup) {
  return g.angles.flatMap((a, angle) => angleClips(a).map((c) => ({ ...c, angle })));
}

/** Seconds of the group this angle covers. */
export function coverage(a: MulticamAngle, media: MediaAsset[]) {
  return angleClips(a).reduce((s, c) => s + (media.find((m) => m.id === c.assetId)?.duration ?? 0), 0);
}

/** Main camera: the one set by the user, else the video angle that covers the most of the shoot. */
export function mainAngleOf(g: MulticamGroup, media: MediaAsset[]): number {
  if (typeof g.mainAngle === "number" && g.angles[g.mainAngle]) return g.mainAngle;
  let best = 0, bv = -1;
  g.angles.forEach((a, i) => {
    if (!isVideo(media.find((m) => m.id === a.assetId))) return;
    const c = coverage(a, media);
    if (c > bv) { bv = c; best = i; }
  });
  return best;
}

/**
 * Rebuilds angle `i` from a list of files: the earliest becomes the primary, the rest go in `more`.
 * Returns false when the list is empty.
 */
export function setAngleClips(a: MulticamAngle, clips: AngleClip[]): boolean {
  if (!clips.length) return false;
  const sorted = [...clips].sort((x, y) => x.offset - y.offset);
  a.assetId = sorted[0].assetId;
  a.offset = sorted[0].offset;
  if (sorted.length > 1) a.more = sorted.slice(1).map((c) => ({ assetId: c.assetId, offset: c.offset }));
  else delete a.more;
  return true;
}

/** Group length: until the last camera stops (audio-only angles don't extend it). */
export function groupDuration(g: MulticamGroup, media: MediaAsset[]) {
  let end = 0;
  for (const c of flatClips(g)) {
    const m = media.find((x) => x.id === c.assetId);
    if (isVideo(m)) end = Math.max(end, c.offset + (m?.duration ?? 0));
  }
  return Math.round(end * 1000) / 1000;
}

/** Earliest file back to 0, duration recomputed. Returns how much everything moved. */
export function normalizeGroup(g: MulticamGroup, media: MediaAsset[]) {
  const all = flatClips(g);
  const min = Math.min(...all.map((c) => c.offset));
  const r = (x: number) => Math.round((x - min) * 10000) / 10000;
  for (const a of g.angles) { a.offset = r(a.offset); for (const c of a.more ?? []) c.offset = r(c.offset); }
  g.duration = groupDuration(g, media);
  return min;
}

/** Per-angle confidence = its weakest file. */
export function angleConfidence(g: MulticamGroup) {
  g.syncConfidence = g.angles.map((a) => Math.min(...angleClips(a).map((c) => g.clipConfidence?.[c.assetId] ?? 1)));
}

/**
 * Words spoken in a multicam group, in group time. They come from the sound source first (the main-audio angle,
 * then the preferred camera, then the main camera, then the rest), and every file adds only the stretch no
 * earlier source covered, so split files and later restarts all count and nothing is doubled.
 */
export function groupWords(g: MulticamGroup, media: MediaAsset[], prefer?: number) {
  const order = [...new Set([g.mainAudio, prefer, mainAngleOf(g, media), ...g.angles.keys()])].filter((i): i is number => typeof i === "number" && !!g.angles[i]);
  const covered: [number, number][] = [];
  const out: { text: string; start: number; end: number }[] = [];
  for (const i of order) {
    const add: [number, number][] = [];
    for (const c of angleClips(g.angles[i])) {
      const a = media.find((m) => m.id === c.assetId);
      if (!a?.transcript?.words.length) continue;
      for (const w of a.transcript.words) {
        const s = w.start + c.offset;
        if (covered.some(([x, y]) => s >= x && s < y)) continue;
        out.push({ text: w.text, start: Math.round(s * 1000) / 1000, end: Math.round((w.end + c.offset) * 1000) / 1000 });
      }
      add.push([c.offset, c.offset + a.duration]);
    }
    covered.push(...add);
  }
  return out.sort((x, y) => x.start - y.start);
}

export const NEUTRAL_GRADE: ColorGrade = { exposure: 0, contrast: 1, saturation: 1, temp: 0, tint: 0 }
export const isNeutral = (x?: ColorGrade) => !x || (Math.abs(x.exposure) < 0.005 && Math.abs(x.contrast - 1) < 0.005 && Math.abs(x.saturation - 1) < 0.005 && Math.abs(x.temp) < 0.005 && Math.abs(x.tint) < 0.005)

/** Hand adjustments on top of a color fix. */
function addGrade(f: ColorFix, x: ColorGrade) {
  const gain = Math.pow(2, x.exposure)
  f.r *= gain * (1 + 0.15 * x.temp)
  f.g *= gain * (1 - 0.12 * x.tint)
  f.b *= gain * (1 - 0.15 * x.temp)
  f.contrast *= x.contrast
  f.saturation = (f.saturation ?? 1) * x.saturation
}

/** One file's full color: its camera's match, then the camera's adjustments, the file's own, then the clip's. Null when untouched. */
export function fixFor(g: MulticamGroup | undefined, assetId: string, clipGrade?: ColorGrade): ColorFix | null {
  const a = g?.angles.find((x) => angleClips(x).some((c) => c.assetId === assetId))
  const grades = [a?.grade, g?.fileGrade?.[assetId], clipGrade].filter((x): x is ColorGrade => !isNeutral(x))
  if (!a?.color && !grades.length) return null
  const f: ColorFix = { saturation: 1, ...(a?.color ?? { r: 1, g: 1, b: 1, contrast: 1, brightness: 0 }) }
  for (const x of grades) addGrade(f, x)
  return f
}
