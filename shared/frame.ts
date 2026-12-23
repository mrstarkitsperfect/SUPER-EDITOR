// Framing rules used by both the live preview and the export, so they always agree.
import type { ClipItem, MediaAsset } from "./types.ts";

/** Upright phone video in a wide frame: cropping would cut off most of it, so show it whole over a blurred copy. */
export function clipFit(clip: Pick<ClipItem, "fit">, asset: Pick<MediaAsset, "width" | "height"> | undefined, frameRatio: number): "fill" | "blur" {
  if (clip.fit) return clip.fit;
  if (!asset?.width || !asset.height) return "fill";
  return asset.width / asset.height < frameRatio * 0.5 ? "blur" : "fill";
}
