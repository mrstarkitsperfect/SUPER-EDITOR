// The editor's eye and hands: measures how a human editor cuts (from a finished reference video or from the
// user's own edits) and cuts new footage the same way, following the conversation or the picture.
import { spawn } from "node:child_process";
import type { Analysis, ClipItem, EditDNA, MediaAsset, MulticamGroup, Range, Timeline, Transcript } from "../../shared/types.ts";
import { angleClips, clipAt, groupWords, isVideo, mainAngleOf } from "./angles.ts";
import { energyFrames, ffmpegPath } from "./ffmpeg.ts";

const r2 = (x: number) => Math.round(x * 100) / 100;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const median = (a: number[]) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mean = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);

/** What a person would do with no other information: tight but natural talking-head cutting. */
export const DEFAULT_DNA: EditDNA = {
  source: "mixed", cuts: 0, shotLengths: [2.2, 2.8, 3.4, 4.1, 3.0, 2.5, 5.2, 3.6], cutOnPause: 0.9,
  padBefore: 0.12, padAfter: 0.08, jumpCutShare: 0.6, zoomShare: 0.35, zoomScale: 1.15, zoomAlternate: true,
  beatSync: 0, speechShare: 0.8, fillersCut: true,
};

// ---------------------------------------------------------------------------------------------
// Watching a finished edit
// ---------------------------------------------------------------------------------------------

const GW = 96, GH = 54;

/** Small grey frames of the whole video (or its first `maxSec`), decoded once. */
export function greyFrames(file: string, fps = 15, maxSec = 900): Promise<{ fps: number; frames: Uint8Array[] }> {
  return new Promise((resolve, reject) => {
    const size = GW * GH;
    const p = spawn(ffmpegPath(), ["-v", "error", "-t", String(maxSec), "-i", file, "-an", "-vf", `fps=${fps},scale=${GW}:${GH}:flags=area,format=gray`, "-f", "rawvideo", "pipe:1"], { stdio: ["ignore", "pipe", "pipe"] });
    const frames: Uint8Array[] = [];
    let carry = Buffer.alloc(0);
    p.stdout.on("data", (d: Buffer) => {
      let buf = carry.length ? Buffer.concat([carry, d]) : d;
      while (buf.length >= size) { frames.push(new Uint8Array(buf.subarray(0, size))); buf = buf.subarray(size); }
      carry = Buffer.from(buf);
    });
    p.stderr.on("data", () => {});
    p.on("error", reject);
    p.on("close", () => resolve({ fps, frames }));
  });
}

const mad = (a: Uint8Array, b: Uint8Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };

/** Error when `dst` is `src` zoomed in by `s` around the centre shifted by (dx, dy) pixels. Edges are skipped. */
function zoomErr(src: Uint8Array, dst: Uint8Array, s: number, dx: number, dy: number) {
  const cx = GW / 2 + dx, cy = GH / 2 + dy;
  let e = 0, n = 0;
  for (let y = 3; y < GH - 3; y += 1) {
    const sy = cy + (y - GH / 2) / s;
    const y0 = Math.floor(sy), fy = sy - y0;
    if (y0 < 0 || y0 + 1 >= GH) continue;
    for (let x = 3; x < GW - 3; x += 1) {
      const sx = cx + (x - GW / 2) / s;
      const x0 = Math.floor(sx), fx = sx - x0;
      if (x0 < 0 || x0 + 1 >= GW) continue;
      const i = y0 * GW + x0;
      const v = (src[i] * (1 - fx) + src[i + 1] * fx) * (1 - fy) + (src[i + GW] * (1 - fx) + src[i + GW + 1] * fx) * fy;
      e += Math.abs(v - dst[y * GW + x]); n++;
    }
  }
  return n ? e / n : 255;
}

export type CutKind = "new-shot" | "jump" | "zoom-in" | "zoom-out" | "flash";
export interface Cut { t: number; kind: CutKind; scale?: number; score: number }

/** How the picture changes across a cut: a new shot, the same shot (jump cut), or the same shot zoomed. */
function classifyCut(a: Uint8Array, b: Uint8Array): { kind: CutKind; scale?: number } {
  const e0 = mad(a, b);
  let best = { err: e0, s: 1, dir: 0 };
  for (let s = 1.06; s <= 1.62; s += 0.04) {
    for (let dx = -6; dx <= 6; dx += 3) for (let dy = -4; dy <= 4; dy += 2) {
      const ein = zoomErr(a, b, s, dx, dy);
      if (ein < best.err) best = { err: ein, s, dir: 1 };
      const eout = zoomErr(b, a, s, dx, dy);
      if (eout < best.err) best = { err: eout, s, dir: -1 };
    }
  }
  if (best.dir && best.err < e0 * 0.62 && best.err < 16) return { kind: best.dir > 0 ? "zoom-in" : "zoom-out", scale: r2(best.s) };
  if (e0 < 14) return { kind: "jump" };
  return { kind: "new-shot" };
}

/**
 * Every edit point in a finished video, including the quiet ones a scene detector misses: jump cuts on the
 * same framing and punch-ins. A frame-difference spike well above its neighbours is a cut; a spike that
 * comes straight back (a flash) is not.
 */
export function findCuts(g: { fps: number; frames: Uint8Array[] }): Cut[] {
  const { fps, frames } = g;
  const d = frames.map((f, i) => (i ? mad(f, frames[i - 1]) : 0));
  const cuts: Cut[] = [];
  for (let i = 2; i < frames.length - 2; i++) {
    const win: number[] = [];
    for (let k = i - 8; k <= i + 8; k++) if (k > 0 && k < d.length && Math.abs(k - i) > 1) win.push(d[k]);
    const local = median(win);
    const peak = d[i] >= d[i - 1] && d[i] >= d[i + 1];
    const hard = d[i] > 26 && peak;
    const soft = peak && d[i] > Math.max(3, local * 4.5);
    if (!hard && !soft) continue;
    // a flash or a blink: the picture comes straight back
    if (mad(frames[i + 2] ?? frames[i], frames[i - 1]) < d[i] * 0.35 && d[i + 1] > d[i] * 0.4) continue;
    const t = r3(i / fps);
    if (cuts.length && t - cuts[cuts.length - 1].t < 0.2) continue;
    cuts.push({ t, score: r2(d[i]), ...classifyCut(frames[i - 1], frames[i]) });
  }
  return cuts;
}

/** Voice activity at 100 frames per second: true while someone (or something) is clearly sounding. */
export async function voiceActivity(file: string): Promise<{ fps: number; on: boolean[] }> {
  const e = await energyFrames(file, 16000, 160, "highpass=f=90,lowpass=f=5000");
  const db = Array.from(e, (x) => 10 * Math.log10(x + 1e-12));
  const s = [...db].sort((a, b) => a - b);
  const floor = s[Math.floor(s.length * 0.1)] ?? -90, loud = s[Math.floor(s.length * 0.9)] ?? -20;
  const th = floor + Math.max(6, (loud - floor) * 0.35);
  return { fps: 100, on: db.map((v) => v > th) };
}

/** Loud short spikes (sound hits, beat drops), in seconds. */
export function audioHits(env: number[]): number[] {
  if (env.length < 20) return [];
  const m = mean(env);
  const out: number[] = [];
  for (let i = 3; i < env.length - 3; i++) {
    const local = (env[i - 3] + env[i - 2] + env[i + 2] + env[i + 3]) / 4;
    if (env[i] > m * 1.6 && env[i] > local * 1.5 && env[i] >= env[i - 1] && env[i] >= env[i + 1] && (!out.length || i / 10 - out[out.length - 1] > 0.3)) out.push(i / 10);
  }
  return out;
}

export interface CutStudy { cuts: (Cut & { tail?: number; lead?: number; between?: boolean; onBeat?: boolean })[]; dna: EditDNA }

/** Reads a finished edit like an editor would: each cut, what kind it is, and how it sits against the words. */
export async function studyEdit(file: string, a: Analysis, words?: Transcript["words"]): Promise<CutStudy> {
  const g = await greyFrames(file);
  const cuts = findCuts(g);
  const dur = a.duration;
  let vad: { fps: number; on: boolean[] } | null = null;
  try { vad = await voiceActivity(file); } catch { vad = null; }
  const speaking = (t: number) => {
    if (words?.length) return words.some((w) => t >= w.start && t < w.end);
    if (!vad) return false;
    return !!vad.on[Math.round(t * vad.fps)];
  };
  // air around a cut: time from the last sound before it, and to the first sound after it
  const gap = (t: number, dir: -1 | 1) => {
    if (words?.length) {
      if (dir < 0) { const w = [...words].reverse().find((x) => x.end <= t + 0.02); return w ? clamp(t - w.end, 0, 2) : undefined; }
      const w = words.find((x) => x.start >= t - 0.02); return w ? clamp(w.start - t, 0, 2) : undefined;
    }
    if (!vad) return undefined;
    const i0 = Math.round(t * vad.fps);
    for (let k = 1; k < 200; k++) { const i = i0 + dir * k; if (i < 0 || i >= vad.on.length) return undefined; if (vad.on[i]) return (k - 1) / vad.fps; }
    return 2;
  };
  const hits = audioHits(a.envelope);
  const speechTime = vad ? vad.on.filter(Boolean).length / vad.fps : 0;
  const speechShare = words?.length ? clamp(words.reduce((s, w) => s + (w.end - w.start), 0) / Math.max(1, dur) * 1.4, 0, 1) : clamp(speechTime / Math.max(1, dur), 0, 1);
  const studied = cuts.map((c) => {
    const tail = gap(c.t, -1), lead = gap(c.t, 1);
    const between = tail != null && lead != null ? tail > 0.015 || lead > 0.015 || !speaking(c.t) : undefined;
    return { ...c, tail, lead, between, onBeat: hits.some((h) => Math.abs(h - c.t) < 0.12) };
  });
  return { cuts: studied, dna: dnaFromCuts(studied, dur, speechShare) };
}

function dnaFromCuts(cuts: CutStudy["cuts"], dur: number, speechShare: number): EditDNA {
  const real = cuts.filter((c) => c.kind !== "flash");
  const bounds = [0, ...real.map((c) => c.t), dur];
  const shots = bounds.slice(1).map((b, i) => b - bounds[i]).filter((x) => x > 0.15);
  const hook = shots.filter((_, i) => bounds[i] < 5);
  const talk = real.filter((c) => c.between !== undefined);
  const between = talk.filter((c) => c.between);
  const tails = between.map((c) => c.tail!).filter((x) => x < 1.2);
  const leads = between.map((c) => c.lead!).filter((x) => x < 1.2);
  const zooms = real.filter((c) => c.kind === "zoom-in" || c.kind === "zoom-out");
  let alternations = 0;
  for (let i = 1; i < zooms.length; i++) if (zooms[i].kind !== zooms[i - 1].kind) alternations++;
  const dna: EditDNA = {
    source: "reference",
    cuts: real.length,
    shotLengths: sampleOf(shots, 60).map(r2),
    hookShotLength: hook.length >= 2 ? r2(mean(hook)) : undefined,
    cutOnPause: talk.length ? r2(between.length / talk.length) : DEFAULT_DNA.cutOnPause,
    padBefore: tails.length ? r3(clamp(median(tails), 0.02, 0.6)) : DEFAULT_DNA.padBefore,
    padAfter: leads.length ? r3(clamp(median(leads), 0.02, 0.5)) : DEFAULT_DNA.padAfter,
    jumpCutShare: real.length ? r2(real.filter((c) => c.kind !== "new-shot").length / real.length) : 0,
    zoomShare: real.length ? r2(zooms.length / real.length) : 0,
    zoomScale: zooms.length ? r2(clamp(median(zooms.map((z) => z.scale ?? 1.15)), 1.05, 1.6)) : DEFAULT_DNA.zoomScale,
    zoomAlternate: zooms.length >= 3 ? alternations / (zooms.length - 1) > 0.5 : true,
    beatSync: real.length ? r2(real.filter((c) => c.onBeat).length / real.length) : 0,
    speechShare: r2(speechShare),
  };
  dna.notes = describeDNA(dna);
  return dna;
}

/** Plain-English version of the measured decisions, for the style card and Claude. */
export function describeDNA(d: EditDNA): string[] {
  const n: string[] = [];
  if (d.shotLengths.length) n.push(`Shots run ${r2(median(d.shotLengths))}s typically (${r2(Math.min(...d.shotLengths))}s to ${r2(Math.max(...d.shotLengths))}s), so the pace breathes instead of ticking.`);
  if (d.hookShotLength) n.push(`The first 5 seconds cut every ${d.hookShotLength}s.`);
  if (d.speechShare > 0.4) n.push(`${Math.round(d.cutOnPause * 100)}% of cuts land between words, keeping ${Math.round(d.padBefore * 1000)} ms after the last word and ${Math.round(d.padAfter * 1000)} ms before the next.`);
  else n.push("Mostly picture-led: cuts follow the visuals and the music rather than speech.");
  if (d.jumpCutShare > 0.3) n.push(`${Math.round(d.jumpCutShare * 100)}% of cuts stay on the same shot (jump cuts).`);
  if (d.zoomShare > 0.1) n.push(`${Math.round(d.zoomShare * 100)}% of cuts punch in or out (~${d.zoomScale}x)${d.zoomAlternate ? ", alternating in and out to hide the jumps" : ""}.`);
  if (d.beatSync > 0.25) n.push(`${Math.round(d.beatSync * 100)}% of cuts hit an audio beat or sound effect.`);
  if (d.fillersCut) n.push("Filler words (um, uh) are cut out.");
  return n;
}

function sampleOf<T>(a: T[], n: number): T[] {
  if (a.length <= n) return a;
  return Array.from({ length: n }, (_, i) => a[Math.floor((i * a.length) / n)]);
}

// ---------------------------------------------------------------------------------------------
// Learning from the user's own edits
// ---------------------------------------------------------------------------------------------

const FILLER = /^(um+|uh+|uhm+|erm+|er|ah+|hmm+|mm+)[,.!?]*$/i;

export interface Ctx { media: MediaAsset[]; multicams: MulticamGroup[] }

/** Words of a clip's source in source time (asset time, or group time for a multicam). */
export function sourceWords(clip: Pick<ClipItem, "assetId" | "multicamId" | "angle">, ctx: Ctx): Transcript["words"] {
  if (clip.assetId) return ctx.media.find((m) => m.id === clip.assetId)?.transcript?.words ?? [];
  const g = ctx.multicams.find((m) => m.id === clip.multicamId);
  return g ? groupWords(g, ctx.media, clip.angle) : [];
}

/** Pauses in a clip's source (source time), from the files the sound comes from. */
export function sourceSilences(clip: Pick<ClipItem, "assetId" | "multicamId" | "angle">, ctx: Ctx): Range[] {
  if (clip.assetId) return ctx.media.find((m) => m.id === clip.assetId)?.analysis?.silences ?? [];
  const g = ctx.multicams.find((m) => m.id === clip.multicamId);
  if (!g) return [];
  const ang = g.angles[typeof g.mainAudio === "number" ? g.mainAudio : mainAngleOf(g, ctx.media)] ?? g.angles[0];
  const out: Range[] = [];
  for (const c of angleClips(ang)) {
    const a = ctx.media.find((m) => m.id === c.assetId);
    for (const s of a?.analysis?.silences ?? []) out.push({ start: s.start + c.offset, end: s.end + c.offset });
  }
  return out.sort((x, y) => x.start - y.start);
}

/**
 * The same measurements, taken from a finished timeline: where the user cut against the words, how much air
 * they left, which cuts changed the framing, and whether they took out the ums. This is the "watching the
 * editor work" signal: every split, trim, delete and zoom they made shows up here.
 */
export function dnaFromTimeline(tl: Timeline, ctx: Ctx): EditDNA | null {
  const v1 = (tl.tracks.find((t) => t.id === "V1")?.items ?? []).filter((i): i is ClipItem => i.type === "clip");
  if (v1.length < 2) return null;
  const shots: number[] = [];
  let cur = v1[0].duration;
  const tails: number[] = [], leads: number[] = [];
  let cuts = 0, jumps = 0, zooms = 0, alt = 0, lastZoomDir = 0, between = 0, talkCuts = 0;
  let fillersKept = 0, fillersCut = 0;
  const zScales: number[] = [];
  for (let i = 1; i < v1.length; i++) {
    const a = v1[i - 1], b = v1[i];
    const same = (a.assetId ?? a.multicamId) === (b.assetId ?? b.multicamId);
    const contiguous = same && Math.abs(a.srcIn + a.duration - b.srcIn) < 0.05;
    const framing = (a.zoom ?? 1) !== (b.zoom ?? 1) || (a.angle ?? 0) !== (b.angle ?? 0);
    if (contiguous && !framing) { cur += b.duration; continue; } // not a visible cut
    cuts++;
    shots.push(cur); cur = b.duration;
    if (same && (a.angle ?? 0) === (b.angle ?? 0)) jumps++;
    if ((a.zoom ?? 1) !== (b.zoom ?? 1)) {
      zooms++;
      const dir = (b.zoom ?? 1) > (a.zoom ?? 1) ? 1 : -1;
      if (lastZoomDir && dir !== lastZoomDir) alt++;
      lastZoomDir = dir;
      zScales.push(Math.max(a.zoom ?? 1, b.zoom ?? 1));
    }
    const wa = sourceWords(a, ctx), wb = sourceWords(b, ctx);
    if (!wa.length && !wb.length) continue;
    const endA = a.srcIn + a.duration, startB = b.srcIn;
    const lastA = [...wa].reverse().find((w) => w.start < endA && w.start >= a.srcIn);
    const firstB = wb.find((w) => w.end > startB && w.start < b.srcIn + b.duration);
    if (lastA && firstB) {
      talkCuts++;
      const tail = endA - lastA.end, lead = firstB.start - startB;
      if (tail >= -0.02 && lead >= -0.02) { between++; if (tail < 1.2) tails.push(Math.max(0, tail)); if (lead < 1.2) leads.push(Math.max(0, lead)); }
    }
    // what was taken out between the two pieces
    if (contiguous || !same) continue;
    for (const w of wa) if (w.start >= endA && w.end <= startB && FILLER.test(w.text)) fillersCut++;
  }
  shots.push(cur);
  for (const c of v1) for (const w of sourceWords(c, ctx)) if (w.start >= c.srcIn && w.end <= c.srcIn + c.duration && FILLER.test(w.text)) fillersKept++;
  if (!cuts) return null;
  const words = v1.flatMap((c) => sourceWords(c, ctx).filter((w) => w.start >= c.srcIn && w.end <= c.srcIn + c.duration));
  const total = v1.reduce((s, c) => s + c.duration, 0);
  const dna: EditDNA = {
    source: "edits",
    cuts,
    shotLengths: sampleOf(shots, 60).map(r2),
    cutOnPause: talkCuts ? r2(between / talkCuts) : DEFAULT_DNA.cutOnPause,
    padBefore: tails.length ? r3(clamp(median(tails), 0.02, 0.6)) : DEFAULT_DNA.padBefore,
    padAfter: leads.length ? r3(clamp(median(leads), 0.02, 0.5)) : DEFAULT_DNA.padAfter,
    jumpCutShare: r2(jumps / cuts),
    zoomShare: r2(zooms / cuts),
    zoomScale: zScales.length ? r2(median(zScales)) : DEFAULT_DNA.zoomScale,
    zoomAlternate: zooms >= 3 ? alt / (zooms - 1) > 0.5 : true,
    beatSync: 0,
    speechShare: r2(words.length
      ? clamp(words.reduce((s, w) => s + w.end - w.start, 0) / Math.max(1, total) * 1.4, 0, 1)
      // no transcript: whatever isn't a pause in the kept footage is talk
      : clamp(1 - v1.reduce((s, c) => s + sourceSilences(c, ctx).reduce((q, x) => q + Math.max(0, Math.min(x.end, c.srcIn + c.duration) - Math.max(x.start, c.srcIn)), 0), 0) / Math.max(1, total), 0, 1)),
    fillersCut: fillersCut + fillersKept >= 2 ? fillersCut > fillersKept : undefined,
  };
  dna.notes = describeDNA(dna);
  return dna;
}

/** Weighted blend of several DNAs (newer and approved edits can weigh more). */
export function blendDNA(list: { dna: EditDNA; w: number }[]): EditDNA | undefined {
  const xs = list.filter((x) => x.dna && x.w > 0);
  if (!xs.length) return undefined;
  const W = xs.reduce((s, x) => s + x.w, 0);
  const avg = (k: keyof EditDNA) => xs.reduce((s, x) => s + Number(x.dna[k] ?? 0) * x.w, 0) / W;
  const shots = xs.flatMap((x) => {
    const take = Math.max(4, Math.round((x.w / W) * 60));
    return sampleOf(x.dna.shotLengths, take);
  });
  const hooks = xs.filter((x) => x.dna.hookShotLength);
  const fill = xs.filter((x) => x.dna.fillersCut !== undefined);
  const dna: EditDNA = {
    source: new Set(xs.map((x) => x.dna.source)).size > 1 ? "mixed" : xs[0].dna.source,
    cuts: xs.reduce((s, x) => s + x.dna.cuts, 0),
    shotLengths: shots.map(r2),
    hookShotLength: hooks.length ? r2(hooks.reduce((s, x) => s + x.dna.hookShotLength! * x.w, 0) / hooks.reduce((s, x) => s + x.w, 0)) : undefined,
    cutOnPause: r2(avg("cutOnPause")), padBefore: r3(avg("padBefore")), padAfter: r3(avg("padAfter")),
    jumpCutShare: r2(avg("jumpCutShare")), zoomShare: r2(avg("zoomShare")), zoomScale: r2(avg("zoomScale")),
    zoomAlternate: xs.filter((x) => x.dna.zoomAlternate).reduce((s, x) => s + x.w, 0) >= W / 2,
    beatSync: r2(avg("beatSync")), speechShare: r2(avg("speechShare")),
    fillersCut: fill.length ? fill.filter((x) => x.dna.fillersCut).reduce((s, x) => s + x.w, 0) >= fill.reduce((s, x) => s + x.w, 0) / 2 : undefined,
  };
  dna.notes = describeDNA(dna);
  return dna;
}

/** What the user changed after the auto edit, in words (fed to memory). */
export function corrections(auto: EditDNA | null, mine: EditDNA | null): string[] {
  if (!auto || !mine) return [];
  const out: string[] = [];
  const dms = (x: number) => Math.round(x * 1000);
  if (Math.abs(mine.padBefore - auto.padBefore) > 0.04) out.push(`You ${mine.padBefore > auto.padBefore ? "left more" : "trimmed tighter"} air after words before a cut (${dms(mine.padBefore)} ms vs ${dms(auto.padBefore)} ms).`);
  if (Math.abs(mine.padAfter - auto.padAfter) > 0.04) out.push(`You ${mine.padAfter > auto.padAfter ? "left more" : "trimmed tighter"} lead-in before words after a cut (${dms(mine.padAfter)} ms vs ${dms(auto.padAfter)} ms).`);
  const ms = median(mine.shotLengths), as = median(auto.shotLengths);
  if (as && Math.abs(ms - as) / as > 0.2) out.push(`You prefer ${ms < as ? "faster" : "slower"} pacing (${r2(ms)}s shots vs ${r2(as)}s).`);
  if (Math.abs(mine.zoomShare - auto.zoomShare) > 0.12) out.push(`You use ${mine.zoomShare > auto.zoomShare ? "more" : "fewer"} punch-ins (${Math.round(mine.zoomShare * 100)}% of cuts).`);
  if (mine.fillersCut === true && auto.fillersCut !== true) out.push("You cut out filler words (um, uh).");
  return out;
}

// ---------------------------------------------------------------------------------------------
// Cutting new footage like that editor
// ---------------------------------------------------------------------------------------------

export interface Piece { srcIn: number; duration: number; zoom: number; angle?: number; jump: boolean }

/** A seeded random so the same footage and style always give the same edit. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100000) / 100000; };
}

/**
 * Cuts one source clip the way the learned editor would.
 *
 * Talking footage: keeps every word with the learned air around it, drops long pauses (and ums when that
 * editor does), and only ever cuts between words, preferring sentence ends, then commas and breaths. Shot
 * lengths are drawn from the editor's own distribution, so the rhythm varies like a person's. Where a pause
 * was taken out on the same framing, the zoom changes (or the camera does) so the jump reads as intended.
 *
 * Picture-led footage (little talking): cuts on scene changes and, if the editor cut to the beat, on beats.
 */
export function flowCut(opts: {
  range: Range; words: Transcript["words"]; silences: Range[]; scenes: number[]; hits: number[];
  dna: EditDNA; trimPauses: boolean; minPause: number; punch: { enabled: boolean; scale: number };
  energy: (r: Range) => number; seed: number; hookUntil?: number;
  /** The quietest moment (a breath) between two times, for talk with no transcript. */
  quietest?: (a: number, b: number) => number | null;
}): Piece[] {
  const { range, dna } = opts;
  const rand = rng(opts.seed);
  const words = opts.words.filter((w) => w.end > range.start && w.start < range.end);
  const spoken = words.reduce((s, w) => s + Math.max(0, Math.min(w.end, range.end) - Math.max(w.start, range.start)), 0);
  const talk = words.length >= 4 ? spoken / Math.max(1, range.end - range.start) > 0.2 : opts.silences.length > 0 && dna.speechShare > 0.35;
  const fillers = dna.fillersCut !== false && opts.trimPauses;

  // 1) what to keep
  let keeps: Range[] = [range];
  if (opts.trimPauses && talk) {
    if (words.length) {
      const said = words.filter((w) => !(fillers && FILLER.test(w.text)));
      keeps = [];
      for (const w of said) {
        // air around the word, but never reaching into a neighbouring (or removed) word
        const i = words.indexOf(w);
        const prevEnd = i > 0 ? words[i - 1].end : -Infinity, nextStart = i < words.length - 1 ? words[i + 1].start : Infinity;
        const a = Math.max(range.start, w.start - dna.padAfter, Math.min(w.start, prevEnd));
        const b = Math.min(range.end, w.end + dna.padBefore, Math.max(w.end, nextStart));
        const last = keeps[keeps.length - 1];
        const dropped = last && words.slice(words.indexOf(said[said.indexOf(w) - 1]) + 1, i).length > 0;
        if (last && !dropped && a - last.end < Math.max(0.05, opts.minPause - dna.padAfter - dna.padBefore)) last.end = Math.max(last.end, b);
        else if (last && !dropped && a <= last.end) last.end = Math.max(last.end, b);
        else keeps.push({ start: a, end: b });
      }
      // a tiny phrase on its own makes a flickering shot: an editor would rather leave a short breath in
      const fillerIn = (x: number, y: number) => words.some((w) => w.start >= x && w.end <= y && fillers && FILLER.test(w.text));
      for (let i = keeps.length - 1; i > 0; i--) {
        const p = keeps[i - 1], k = keeps[i];
        if ((k.end - k.start < 0.6 || p.end - p.start < 0.6) && k.start - p.end < 0.7 && !fillerIn(p.end, k.start)) { p.end = k.end; keeps.splice(i, 1); }
      }
      keeps = keeps.filter((k) => k.end - k.start > 0.12);
    } else {
      keeps = [];
      let cursor = range.start;
      for (const s of opts.silences) {
        if (s.end <= range.start || s.start >= range.end || s.end - s.start < opts.minPause) continue;
        const a = Math.max(range.start, s.start + dna.padBefore), b = Math.min(range.end, s.end - dna.padAfter);
        if (b - a < 0.12) continue;
        if (a - cursor > 0.15) keeps.push({ start: cursor, end: a });
        cursor = b;
      }
      if (range.end - cursor > 0.15) keeps.push({ start: cursor, end: range.end });
    }
  }
  // pause detection that would take out (nearly) everything means this isn't talk: keep the picture
  const keptLen = keeps.reduce((s, k) => s + k.end - k.start, 0);
  if (keptLen < (range.end - range.start) * 0.2) keeps = [range];
  if (!keeps.length) return [];

  // 2) where a cut may go, and how natural it is there (lower = better)
  const candidates = (k: Range): { t: number; cost: number }[] => {
    const out: { t: number; cost: number }[] = [];
    if (talk && words.length) {
      const ws = words.filter((w) => w.start >= k.start - 0.01 && w.end <= k.end + 0.01);
      for (let i = 0; i < ws.length - 1; i++) {
        const gap = ws[i + 1].start - ws[i].end;
        if (gap < 0.02) continue; // only ever between words
        const t = ws[i].end + Math.min(gap / 2, dna.padBefore);
        const end = /[.!?]["')\]]*$/.test(ws[i].text) ? 0 : /[,;:—–-]["')\]]*$/.test(ws[i].text) ? 0.35 : gap > 0.18 ? 0.55 : 1.1;
        out.push({ t, cost: end });
      }
    } else if (talk) {
      for (const s of opts.silences) if (s.start > k.start && s.end < k.end) out.push({ t: (s.start + s.end) / 2, cost: 0.4 });
    } else {
      for (const c of opts.scenes) if (c > k.start + 0.3 && c < k.end - 0.3) out.push({ t: c, cost: 0.1 });
      for (const h of opts.hits) if (h > k.start + 0.3 && h < k.end - 0.3) out.push({ t: h, cost: dna.beatSync > 0.25 ? 0.05 : 0.5 });
    }
    return out.sort((a, b) => a.t - b.t);
  };
  const lengths = dna.shotLengths.length ? dna.shotLengths : DEFAULT_DNA.shotLengths;
  const nextTarget = (t: number) => {
    if (opts.hookUntil && t < opts.hookUntil && dna.hookShotLength) return dna.hookShotLength * (0.8 + rand() * 0.4);
    return lengths[Math.floor(rand() * lengths.length)] * (0.9 + rand() * 0.2);
  };

  // 3) shots: walk each kept stretch, cutting at the most natural point near the next target length
  const pieces: Piece[] = [];
  let zoomed = false, lastChange = 0;
  const allowZoom = opts.punch.enabled && dna.zoomShare > 0;
  // how often a jump cut (removed pause) is hidden with a punch-in, as the learned editor did
  const pJump = clamp(dna.zoomShare / Math.max(0.05, dna.jumpCutShare), 0, 1);
  let outT = 0;
  keeps.forEach((k, ki) => {
    const cands = candidates(k);
    let a = k.start;
    let first = true;
    while (k.end - a > 0.05) {
      const target = nextTarget(outT);
      let b = k.end;
      if (k.end - a > target * 1.35) {
        let best: { t: number; cost: number } | null = null, bestScore = Infinity;
        for (const c of cands) {
          if (c.t <= a + Math.max(0.6, target * 0.55) || c.t >= k.end - 0.5) continue;
          const len = c.t - a;
          const score = c.cost + Math.pow((len - target) / target, 2) * 1.6;
          if (score < bestScore) { bestScore = score; best = c; }
        }
        if (best && best.t - a < target * 2.2) b = best.t;
        else if (talk && !words.length && opts.quietest) b = opts.quietest(a + target * 0.7, Math.min(k.end - 0.5, a + target * 1.4)) ?? a + target; // cut on a breath
        else if (!talk && k.end - a > target * 2) b = a + target; // picture-led footage with no visual change: a plain cut is fine
      }
      // a removed pause makes a jump cut; a cut on continuous footage only shows if the framing changes
      const jump = first && ki > 0;
      if (allowZoom && pieces.length) {
        const held = outT - lastChange;
        const loud = opts.energy({ start: a, end: b }) > 1.25;
        let flip = false;
        if (jump) flip = zoomed ? rand() < Math.max(pJump, dna.zoomAlternate ? 0.85 : 0) : rand() < pJump || (loud && rand() < 0.5);
        else flip = true; // a split inside continuous speech is only a cut if the frame changes
        // hold a framing at least ~1.2s, so short phrases don't flicker in and out
        if (flip && held < 1.2 && jump) flip = false;
        if (flip) { zoomed = !zoomed; lastChange = outT; }
      }
      const zoom = zoomed ? opts.punch.scale : 1;
      pieces.push({ srcIn: r3(a), duration: r3(b - a), zoom, jump });
      outT += b - a;
      a = b;
      first = false;
    }
  });
  return pieces;
}

/** The camera to show: whoever is talking, held long enough not to flicker, never switched mid-word. */
export function speakerAngle(g: MulticamGroup, r: Range, media: MediaAsset[]): number {
  let best = mainAngleOf(g, media), bestScore = -1;
  const mid = (r.start + r.end) / 2;
  g.angles.forEach((ang, i) => {
    const pic = clipAt(ang, mid, media);
    if (!pic || !isVideo(pic.asset)) return;
    const src = g.angles[ang.voiceFrom ?? i] ?? ang;
    const at = clipAt(src, mid, media);
    const env = at?.asset.analysis?.envelope;
    if (!env?.length) return;
    const avg = mean(env) || 1;
    const a = Math.max(0, Math.floor((r.start - at!.clip.offset) * 10)), b = Math.min(env.length, Math.ceil((r.end - at!.clip.offset) * 10));
    if (b <= a) return;
    let s = 0;
    for (let k = a; k < b; k++) s += env[k];
    const score = s / (b - a) / avg;
    if (score > bestScore) { bestScore = score; best = i; }
  });
  return best;
}
