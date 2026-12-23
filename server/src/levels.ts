// The same loudness from clip to clip. Phones record at very different levels, and one file can hold a whisper and a
// shout, so what is measured is the part of the file that is heard, not the whole file.
import type { ClipItem, MediaAsset, Timeline } from "../../shared/types.ts";
import { speedOf } from "../../shared/frame.ts";
import { type Ctx, mainTrack, resolveAudio } from "./engine.ts";
import { run } from "./ffmpeg.ts";
import { assetPath } from "./store.ts";

/** Talking in every clip lands here; a shot without words sits under the music. In LUFS. */
const SPEECH = -17, AMBIENCE = -27;

async function heardLoudness(file: string, from: number, seconds: number): Promise<number | null> {
  // very short bits need some room around them to be measured at all
  const pad = Math.max(0, 1 - seconds) / 2;
  const r = await run("ffmpeg", ["-hide_banner", "-nostats", "-ss", Math.max(0, from - pad).toFixed(3), "-t", (seconds + pad * 2).toFixed(3), "-i", file, "-vn", "-map", "0:a:0", "-af", "ebur128=framelog=quiet", "-f", "null", "-"]);
  const m = [...r.stderr.matchAll(/\bI:\s*(-?[\d.]+) LUFS/g)].pop();
  const v = m ? Number(m[1]) : NaN;
  return Number.isFinite(v) && v > -69 ? v : null;
}

interface Run { clips: ClipItem[]; asset: MediaAsset; from: number; to: number; words: number }

/** Sets the volume of every shot so voices are equally loud all the way through. Muted shots stay muted. */
export async function matchLevels(tl: Timeline, ctx: Ctx): Promise<{ shots: number; from: number; to: number } | null> {
  const runs: Run[] = [];
  for (const c of mainTrack(tl).items) {
    if (c.type !== "clip" || c.volume === 0 || (speedOf(c) !== 1 && !c.sound)) continue;
    const s = resolveAudio(c, c.srcIn, ctx);
    if (!s?.asset.hasAudio || s.time >= s.asset.duration) continue;
    const from = Math.max(0, s.time), to = Math.min(s.asset.duration, from + c.duration);
    const words = (s.asset.transcript?.words ?? []).filter((w) => w.end > from && w.start < to).length;
    const last = runs[runs.length - 1];
    // one take cut into pieces keeps one level, so it doesn't pump at the cuts
    if (last?.asset === s.asset && Math.abs(from - last.to) < 6) { last.clips.push(c); last.to = to; last.words += words; }
    else runs.push({ clips: [c], asset: s.asset, from, to, words });
  }
  const loud = new Array<number | null>(runs.length).fill(null);
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (next < runs.length) { const i = next++; const r = runs[i]; loud[i] = await heardLoudness(assetPath(r.asset), r.from, r.to - r.from).catch(() => null); } }));
  let shots = 0, lo = Infinity, hi = -Infinity;
  runs.forEach((r, i) => {
    const v = loud[i];
    if (v == null) return;
    const talks = r.words >= 2;
    // a quiet room isn't pulled up to the level of a voice, only a voice is
    const db = Math.max(-24, Math.min(12, (talks ? SPEECH : Math.min(AMBIENCE, v)) - v));
    for (const c of r.clips) { c.volume = Math.round(Math.pow(10, db / 20) * 1000) / 1000; shots++; }
    if (talks) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  });
  return shots ? { shots, from: Math.round(lo), to: Math.round(hi) } : null;
}

export const levelsNote = (r: Awaited<ReturnType<typeof matchLevels>>) => !r ? "There is no sound in this edit to match."
  : Number.isFinite(r.from) && r.to - r.from > 2 ? `Matched the sound of ${r.shots} shots. Voices were up to ${r.to - r.from} dB apart and now play equally loud.` : `Matched the sound of ${r.shots} shots.`;
