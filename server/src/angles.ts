// A multicam angle (camera) can hold several files: split recordings, or a camera restarted later.
import type { AngleClip, MediaAsset, MulticamAngle, MulticamGroup } from "../../shared/types.ts";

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
