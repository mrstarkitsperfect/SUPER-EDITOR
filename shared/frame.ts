// Framing rules used by both the live preview and the export, so they always agree.
import type { ClipItem, MediaAsset } from "./types.ts";

/** Upright phone video in a wide frame: cropping would cut off most of it, so show it whole over a blurred copy. */
export function clipFit(clip: Pick<ClipItem, "fit">, asset: Pick<MediaAsset, "width" | "height"> | undefined, frameRatio: number): "fill" | "blur" {
  if (clip.fit) return clip.fit;
  if (!asset?.width || !asset.height) return "fill";
  return asset.width / asset.height < frameRatio * 0.5 ? "blur" : "fill";
}

/** Playing speed of a clip's picture. */
export const speedOf = (c: Pick<ClipItem, "speed">) => (c.speed && c.speed > 0 ? Math.max(0.1, Math.min(4, c.speed)) : 1);

/** Source time of the picture at timeline time t. */
export const pictureAt = (c: Pick<ClipItem, "srcIn" | "start" | "speed">, t: number) => c.srcIn + (t - c.start) * speedOf(c);

/** Moves a clip's start `by` seconds of the edit later into its file, keeping sound from another file in step. */
export function skipInto(c: ClipItem, by: number) {
  const v = speedOf(c), round = (x: number) => Math.round(x * 1000) / 1000;
  if (c.sound && v !== 1) c.sound = { ...c.sound, offset: round(c.sound.offset + by * (1 - v)) };
  c.srcIn = round(c.srcIn + by * v);
}
