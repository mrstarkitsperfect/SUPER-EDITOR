// Photos and flyers as footage: each becomes a short still clip, so the edit can use it like any other shot.
import fs from "node:fs";
import path from "node:path";
import { run } from "./ffmpeg.ts";

export const PHOTO_EXT = /\.(jpe?g|png|webp)$/i;
export const PHOTO_SECONDS = 8;

/** When a photo was taken and which way up it goes, from the notes the camera leaves in the file. */
export function exif(file: string): { taken?: number; turn: number } {
  const fd = fs.openSync(file, "r"), buf = Buffer.alloc(256 * 1024);
  const size = fs.readSync(fd, buf, 0, buf.length, 0);
  fs.closeSync(fd);
  const b = buf.subarray(0, size), at = b.indexOf("Exif\0\0", 0, "latin1");
  let turn = 1;
  if (at < 0) return { turn };
  const tiff = at + 6, le = b.toString("latin1", tiff, tiff + 2) === "II";
  const u16 = (o: number) => (o + 2 <= size ? (le ? b.readUInt16LE(o) : b.readUInt16BE(o)) : 0), u32 = (o: number) => (o + 4 <= size ? (le ? b.readUInt32LE(o) : b.readUInt32BE(o)) : 0);
  const text = (o: number) => b.toString("latin1", o, o + 19);
  let taken: string | undefined;
  const read = (ifd: number, depth = 0) => {
    for (let i = 0, n = Math.min(200, u16(ifd)); i < n; i++) {
      const e = ifd + 2 + i * 12, tag = u16(e);
      if (tag === 0x0112) turn = u16(e + 8);
      else if (tag === 0x9003 || (tag === 0x0132 && !taken)) taken = text(tiff + u32(e + 8));
      else if (tag === 0x8769 && !depth) read(tiff + u32(e + 8), 1);
    }
  };
  read(tiff + u32(tiff + 4));
  const m = /^(20\d\d):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(taken ?? "");
  const ms = m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : NaN;
  return { turn, ...(Number.isFinite(ms) ? { taken: ms / 1000 } : {}) };
}

export async function photoClip(file: string, out: string): Promise<{ taken?: number }> {
  const { taken, turn } = exif(file);
  const spin = ({ 2: "hflip,", 3: "hflip,vflip,", 4: "vflip,", 5: "transpose=0,", 6: "transpose=1,", 7: "transpose=3,", 8: "transpose=2," } as Record<number, string>)[turn] ?? "";
  const r = await run("ffmpeg", ["-y", "-v", "error", "-noautorotate", "-i", file, "-filter_complex",
    `[0:v]format=rgba,${spin}scale='min(2160,iw)':'min(2160,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,split[a][b];[a]drawbox=c=black:t=fill:replace=1[k];[k][b]overlay=format=auto,format=yuv420p,setsar=1,loop=loop=-1:size=1,setpts=N/10/TB,fps=10,trim=duration=${PHOTO_SECONDS}[v]`,
    "-map", "[v]", "-an", "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-crf", "18", "-movflags", "+faststart", out]);
  if (r.code !== 0) throw new Error("this picture couldn't be read: " + path.basename(file));
  return { taken };
}
