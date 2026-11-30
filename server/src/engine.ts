// Deterministic edit engine: everything the AI decides is expressed as parameters
// or operations that this module applies to the timeline.
import { clipAt, flatClips, isVideo, mainAngleOf } from "./angles.ts";
import type {
  Analysis, ClipItem, MediaAsset, MulticamGroup, PlanParams, Range, StyleProfile,
  Timeline, TimelineItem, Track, Transcript,
} from "../../shared/types.ts";
import { podcastEdit, type PodcastBounds } from "./podcast.ts";
import { id } from "./store.ts";

export interface Ctx {
  media: MediaAsset[];
  multicams: MulticamGroup[];
}

export const DEFAULT_COLOR = { brightness: 0, contrast: 1, saturation: 1, warmth: 0 };

export function emptyTimeline(): Timeline {
  return {
    tracks: [
      ...["V1", "V2", "V3"].map((t) => ({ id: t, kind: "video" as const, muted: false, hidden: false, items: [] })),
      ...["A1", "A2"].map((t) => ({ id: t, kind: "audio" as const, muted: false, hidden: false, items: [] })),
    ],
    aspect: "16:9",
    color: { ...DEFAULT_COLOR },
    captions: { style: "none", position: "bottom" },
  };
}

/** Get a track by id ("V6", "A3"), creating it and any missing lower tracks. */
export function ensureTrack(tl: Timeline, tid: string): Track {
  const m = /^([VA])(\d+)$/i.exec(tid.trim());
  if (!m) return ensureTrack(tl, "V2");
  const kind = m[1].toUpperCase() === "V" ? "video" : "audio";
  const n = Math.min(12, Math.max(1, Number(m[2])));
  const prefix = kind === "video" ? "V" : "A";
  for (let i = 1; i <= n; i++) {
    const key = `${prefix}${i}`;
    if (!tl.tracks.find((t) => t.id === key)) {
      tl.tracks.push({ id: key, kind, muted: false, hidden: false, items: [] });
    }
  }
  sortTracks(tl);
  return tl.tracks.find((t) => t.id === `${prefix}${n}`)!;
}

export function sortTracks(tl: Timeline) {
  const key = (t: Track) => (t.kind === "video" ? 0 : 100) + Number(t.id.slice(1));
  tl.tracks.sort((a, b) => key(a) - key(b));
}

export const mainTrack = (tl: Timeline) => ensureTrack(tl, "V1");

export function timelineDuration(tl: Timeline) {
  let d = 0;
  for (const t of tl.tracks) for (const it of t.items) d = Math.max(d, it.start + it.duration);
  return d;
}

// ---- source resolution ----

export interface Resolved {
  asset: MediaAsset;
  /** Time inside the asset file. */
  time: number;
}

/** For a clip at source time `t` (asset or group time), return the asset + file time. */
export function resolveSource(clip: Pick<ClipItem, "assetId" | "multicamId" | "angle">, t: number, ctx: Ctx): Resolved | null {
  if (clip.assetId) {
    const asset = ctx.media.find((m) => m.id === clip.assetId);
    return asset ? { asset, time: t } : null;
  }
  const g = ctx.multicams.find((m) => m.id === clip.multicamId);
  if (!g) return null;
  // the chosen camera if it's rolling; else the main camera; else any camera that is (audio-only angles have no picture)
  const pick = (i: number) => {
    const at = clipAt(g.angles[i], t, ctx.media);
    return at && isVideo(at.asset) ? { asset: at.asset, time: at.time } : null;
  };
  for (const i of [clip.angle ?? mainAngleOf(g, ctx.media), mainAngleOf(g, ctx.media), ...g.angles.keys()]) { const r = pick(i); if (r) return r; }
  // nothing rolling: hold on the chosen camera's nearest file (renders as black outside it)
  const ang = g.angles[clip.angle ?? 0] ?? g.angles[0];
  const asset = ctx.media.find((m) => m.id === ang.assetId);
  return asset && isVideo(asset) ? { asset, time: t - ang.offset } : null;
}

/** Where a clip's sound comes from: the group's main audio angle when one is set, else the clip's own source. */
export function resolveAudio(clip: Pick<ClipItem, "assetId" | "multicamId" | "angle">, t: number, ctx: Ctx): (Resolved & { angle?: number }) | null {
  if (clip.assetId) {
    const asset = ctx.media.find((m) => m.id === clip.assetId);
    return asset ? { asset, time: t } : null;
  }
  const g = ctx.multicams.find((m) => m.id === clip.multicamId);
  if (!g) return null;
  const order = typeof g.mainAudio === "number" && g.angles[g.mainAudio] ? [g.mainAudio] : [];
  order.push(clip.angle ?? mainAngleOf(g, ctx.media));
  // the main source stopped (or has a gap): use whichever other source has sound then
  order.push(...(g.audioScores ?? []).map((x) => x.angle), ...g.angles.keys());
  for (const i of order) {
    const at = clipAt(g.angles[i], t, ctx.media);
    if (at?.asset.hasAudio) return { asset: at.asset, time: at.time, angle: i };
  }
  return null;
}

/** Group times inside [a, b) where some file of the group starts or stops: a render piece must not cross one. */
export function fileBoundaries(clip: Pick<ClipItem, "multicamId">, a: number, b: number, ctx: Ctx): number[] {
  const g = clip.multicamId ? ctx.multicams.find((m) => m.id === clip.multicamId) : undefined;
  if (!g) return [];
  const out = new Set<number>();
  for (const c of flatClips(g)) {
    const d = ctx.media.find((m) => m.id === c.assetId)?.duration ?? 0;
    for (const x of [c.offset, c.offset + d]) if (x > a + 0.05 && x < b - 0.05) out.add(Math.round(x * 1000) / 1000);
  }
  return [...out].sort((x, y) => x - y);
}

export function sourceDuration(clip: Pick<ClipItem, "assetId" | "multicamId">, ctx: Ctx): number {
  if (clip.assetId) return ctx.media.find((m) => m.id === clip.assetId)?.duration ?? 0;
  return ctx.multicams.find((m) => m.id === clip.multicamId)?.duration ?? 0;
}

/** Analysis to use for a clip's source (for multicam: the master angle, shifted to group time). */
function sourceAnalysis(clip: ClipItem, ctx: Ctx): { analysis?: Analysis; shift: number } {
  if (clip.assetId) return { analysis: ctx.media.find((m) => m.id === clip.assetId)?.analysis, shift: 0 };
  const g = ctx.multicams.find((m) => m.id === clip.multicamId);
  if (!g) return { shift: 0 };
  // the sound source's first file (pauses and energy come from what you hear)
  const ang = g.angles[typeof g.mainAudio === "number" && g.angles[g.mainAudio] ? g.mainAudio : mainAngleOf(g, ctx.media)] ?? g.angles[0];
  const a = ctx.media.find((m) => m.id === ang.assetId);
  return { analysis: a?.analysis, shift: ang.offset };
}

export function sourceTranscript(clip: ClipItem, ctx: Ctx): { transcript?: Transcript; shift: number } {
  if (clip.assetId) return { transcript: ctx.media.find((m) => m.id === clip.assetId)?.transcript, shift: 0 };
  const g = ctx.multicams.find((m) => m.id === clip.multicamId);
  if (!g) return { shift: 0 };
  for (const c of flatClips(g)) {
    const a = ctx.media.find((m) => m.id === c.assetId);
    if (a?.transcript) return { transcript: a.transcript, shift: c.offset };
  }
  return { shift: 0 };
}

/** Words spoken in the edited timeline, in timeline time. */
export function timelineWords(tl: Timeline, ctx: Ctx) {
  const words: { text: string; start: number; end: number }[] = [];
  for (const it of mainTrack(tl).items) {
    if (it.type !== "clip") continue;
    const { transcript, shift } = sourceTranscript(it, ctx);
    if (!transcript) continue;
    const a = it.srcIn, b = it.srcIn + it.duration;
    for (const w of transcript.words) {
      const ws = w.start + shift, we = w.end + shift;
      if (ws >= a - 0.05 && ws < b) {
        words.push({ text: w.text, start: it.start + (ws - a), end: it.start + Math.min(we, b) - a });
      }
    }
  }
  return words.sort((x, y) => x.start - y.start);
}

export function buildCaptionCues(tl: Timeline, ctx: Ctx) {
  const words = timelineWords(tl, ctx);
  const cues: { start: number; end: number; text: string }[] = [];
  const maxWords = tl.captions.style === "bold-pop" || tl.captions.style === "karaoke" ? 3 : 7;
  let cur: typeof words = [];
  const flush = () => {
    if (!cur.length) return;
    cues.push({ start: cur[0].start, end: cur[cur.length - 1].end, text: cur.map((w) => w.text).join(" ").trim() });
    cur = [];
  };
  for (const w of words) {
    if (cur.length && (cur.length >= maxWords || w.start - cur[cur.length - 1].end > 0.6 || /[.!?]$/.test(cur[cur.length - 1].text))) flush();
    cur.push(w);
  }
  flush();
  tl.captionCues = cues;
}

/** Re-lay out V1 items back to back (ripple). Other tracks keep their positions. */
export function ripple(track: Track) {
  let t = 0;
  for (const it of track.items) {
    it.start = round(t);
    t += it.duration;
  }
}

const round = (x: number) => Math.round(x * 1000) / 1000;

/** Base timeline: each asset / multicam back to back on V1. */
const mainOf = (gid: string | undefined, ctx: Ctx) => { const g = ctx.multicams.find((m) => m.id === gid); return g ? mainAngleOf(g, ctx.media) : 0; };

export function appendSource(tl: Timeline, src: { assetId?: string; multicamId?: string }, ctx: Ctx) {
  const asset = src.assetId ? ctx.media.find((m) => m.id === src.assetId) : undefined;
  if (asset && asset.hasVideo === false) {
    // audio files (music, a voice-over) go under the picture on A2+, starting at the top, lowered under speech
    let n = 2;
    while (ensureTrack(tl, `A${n}`).items.some((i) => i.start < asset.duration) && n < 6) n++;
    ensureTrack(tl, `A${n}`).items.push({ id: id("it"), type: "audio", assetId: asset.id, start: 0, duration: round(asset.duration), srcIn: 0, volume: 0.6, fadeIn: 1, fadeOut: 2, duck: true });
    return;
  }
  const v1 = mainTrack(tl);
  const dur = sourceDuration(src, ctx);
  if (!dur) return;
  const start = v1.items.reduce((m, i) => Math.max(m, i.start + i.duration), 0);
  // a multicam starts where the first camera rolls (a recorder started earlier would give black picture)
  const g = src.multicamId ? ctx.multicams.find((m) => m.id === src.multicamId) : undefined;
  const cams = g ? flatClips(g).filter((c) => isVideo(ctx.media.find((m) => m.id === c.assetId))) : [];
  const lead = cams.length ? Math.max(0, Math.min(...cams.map((c) => c.offset))) : 0;
  if (dur - lead <= 0) return;
  v1.items.push({
    id: id("it"), type: "clip", start: round(start), duration: round(dur - lead), srcIn: round(lead), zoom: 1, volume: 1,
    ...(src.assetId ? { assetId: src.assetId } : { multicamId: src.multicamId, angle: mainOf(src.multicamId, ctx) }),
  });
}

// ---- style application ----

export function profileToParams(p: StyleProfile): PlanParams {
  return {
    targetShotLength: p.avgShotLength,
    silenceTrim: { ...p.silenceTrim },
    punchIns: { ...p.punchIns },
    color: { ...p.color },
    aspect: p.aspect,
    captions: { ...p.captions },
    transition: p.transition,
    maxDuration: null,
    multicamAutoSwitch: true,
    mode: p.mode ?? "standard",
  };
}

function keepRanges(range: Range, silences: Range[], minSilence: number, padding: number): Range[] {
  const out: Range[] = [];
  let cursor = range.start;
  for (const s of silences) {
    if (s.end <= range.start || s.start >= range.end) continue;
    if (s.end - s.start < minSilence) continue;
    const cutA = Math.max(range.start, s.start + padding);
    const cutB = Math.min(range.end, s.end - padding);
    if (cutB - cutA < 0.15) continue;
    if (cutA - cursor > 0.2) out.push({ start: cursor, end: cutA });
    cursor = cutB;
  }
  if (range.end - cursor > 0.2) out.push({ start: cursor, end: range.end });
  return out;
}

function splitEven(r: Range, target: number, cuts: number[]): Range[] {
  const len = r.end - r.start;
  if (target <= 0 || len < target * 1.6) return [r];
  const n = Math.round(len / target);
  const out: Range[] = [];
  let a = r.start;
  for (let i = 1; i < n; i++) {
    let b = r.start + (len * i) / n;
    // snap to a natural scene cut if one is close
    const near = cuts.find((c) => Math.abs(c - b) < target * 0.25 && c > a + 0.5);
    if (near) b = near;
    out.push({ start: a, end: b });
    a = b;
  }
  out.push({ start: a, end: r.end });
  return out;
}

function energyOf(analysis: Analysis | undefined, r: Range, shift: number) {
  if (!analysis?.envelope.length) return 0.5;
  const a = Math.max(0, Math.floor((r.start - shift) * 10));
  const b = Math.min(analysis.envelope.length, Math.ceil((r.end - shift) * 10));
  if (b <= a) return 0;
  let s = 0;
  for (let i = a; i < b; i++) s += analysis.envelope[i];
  return s / (b - a);
}

/** The next camera after `from` that is rolling at group time t (cycles through up to 9 cameras). */
function nextCamera(g: MulticamGroup, from: number, t: number, ctx: Ctx) {
  for (let k = 1; k <= g.angles.length; k++) {
    const i = (from + k + g.angles.length) % g.angles.length;
    const at = clipAt(g.angles[i], t, ctx.media);
    if (at && isVideo(at.asset)) return i;
  }
  return mainAngleOf(g, ctx.media);
}

/** Pick the angle whose own audio is loudest (relative to its average) during a range. */
export function loudestAngle(g: MulticamGroup, r: Range, ctx: Ctx): number {
  let best = mainAngleOf(g, ctx.media), bestScore = -1;
  const mid = (r.start + r.end) / 2;
  g.angles.forEach((ang, i) => {
    if (!clipAt(ang, mid, ctx.media) || !isVideo(clipAt(ang, mid, ctx.media)!.asset)) return; // camera not rolling
    const src = g.angles[ang.voiceFrom ?? i] ?? ang;
    const at = clipAt(src, mid, ctx.media);
    const a = at?.asset.analysis;
    if (!a?.envelope.length) return;
    const mean = a.envelope.reduce((x, y) => x + y, 0) / a.envelope.length || 1;
    const score = energyOf(a, r, at!.clip.offset) / mean;
    if (score > bestScore) { bestScore = score; best = i; }
  });
  return best;
}

export function applyStyle(tl: Timeline, params: PlanParams, ctx: Ctx, bounds?: PodcastBounds): string[] {
  if (params.mode === "podcast") {
    const notes = podcastEdit(tl, params, ctx, bounds);
    tl.aspect = params.aspect;
    tl.color = { ...params.color };
    tl.captions = { ...params.captions };
    buildCaptionCues(tl, ctx);
    return notes;
  }
  const notes: string[] = [];
  const v1 = mainTrack(tl);
  const before = v1.items.reduce((s, i) => s + i.duration, 0);
  const pieces: (ClipItem & { energy: number })[] = [];
  let removedSilence = 0;
  let shotIndex = 0;

  for (const it of v1.items) {
    if (it.type !== "clip") continue;
    const { analysis, shift } = sourceAnalysis(it, ctx);
    const range = { start: it.srcIn, end: it.srcIn + it.duration };
    const silences = (analysis?.silences ?? []).map((s) => ({ start: s.start + shift, end: s.end + shift }));
    const cuts = (analysis?.scenes ?? []).map((c) => c + shift);
    const keeps = params.silenceTrim.enabled
      ? keepRanges(range, silences, params.silenceTrim.minSilence, params.silenceTrim.padding)
      : [range];
    removedSilence += range.end - range.start - keeps.reduce((s, k) => s + k.end - k.start, 0);
    const g = it.multicamId ? ctx.multicams.find((m) => m.id === it.multicamId) : undefined;
    let lastAngle = it.angle ?? 0;
    for (const k of keeps) {
      for (const r of splitEven(k, params.targetShotLength, cuts)) {
        const piece: ClipItem & { energy: number } = {
          ...it,
          id: id("it"),
          srcIn: round(r.start),
          duration: round(r.end - r.start),
          zoom: 1,
          energy: energyOf(analysis, r, shift),
        };
        if (g && g.angles.length > 1) {
          if (params.multicamAutoSwitch) {
            piece.angle = loudestAngle(g, r, ctx);
            // avoid staying on one angle for too many shots in a row
            if (piece.angle === lastAngle && shotIndex % 4 === 3) piece.angle = nextCamera(g, lastAngle, (r.start + r.end) / 2, ctx);
          } else {
            piece.angle = nextCamera(g, shotIndex === 0 ? -1 : lastAngle, (r.start + r.end) / 2, ctx);
          }
          lastAngle = piece.angle;
        }
        if (params.punchIns.enabled && params.punchIns.everyNShots > 0 && shotIndex % params.punchIns.everyNShots === params.punchIns.everyNShots - 1) {
          piece.zoom = params.punchIns.scale;
        }
        piece.transitionIn = shotIndex === 0 ? undefined : params.transition;
        pieces.push(piece);
        shotIndex++;
      }
    }
  }

  let kept = pieces;
  if (params.maxDuration && params.maxDuration > 0) {
    const total = pieces.reduce((s, p) => s + p.duration, 0);
    if (total > params.maxDuration) {
      // drop the quietest shots until it fits, keep order
      const order = [...pieces].sort((a, b) => a.energy - b.energy);
      const drop = new Set<string>();
      let t = total;
      for (const p of order) {
        if (t <= params.maxDuration) break;
        drop.add(p.id);
        t -= p.duration;
      }
      kept = pieces.filter((p) => !drop.has(p.id));
      notes.push(`Trimmed to ${Math.round(t)}s by dropping the ${drop.size} lowest-energy shots.`);
    }
  }

  v1.items = kept.map(({ energy: _e, ...p }) => p as TimelineItem);
  ripple(v1);
  tl.aspect = params.aspect;
  tl.color = { ...params.color };
  tl.captions = { ...params.captions };
  buildCaptionCues(tl, ctx);

  const after = v1.items.reduce((s, i) => s + i.duration, 0);
  if (params.silenceTrim.enabled) notes.push(`Removed ${removedSilence.toFixed(1)}s of pauses longer than ${params.silenceTrim.minSilence}s.`);
  notes.push(`Cut into ${v1.items.length} shots averaging ${(after / Math.max(1, v1.items.length)).toFixed(1)}s (was ${before.toFixed(1)}s total, now ${after.toFixed(1)}s).`);
  if (params.punchIns.enabled) notes.push(`Punch-in zoom (${params.punchIns.scale}x) on every ${params.punchIns.everyNShots === 1 ? "" : ordinal(params.punchIns.everyNShots) + " "}shot.`);
  notes.push(`Aspect ${params.aspect}, captions: ${params.captions.style}.`);
  return notes;
}

const ordinal = (n: number) => (n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`);

/** Split the item under `time` on a track. */
export function splitAt(tl: Timeline, trackId: string, time: number) {
  const t = tl.tracks.find((x) => x.id === trackId);
  if (!t) return;
  const idx = t.items.findIndex((i) => time > i.start + 0.05 && time < i.start + i.duration - 0.05);
  if (idx < 0) return;
  const it = t.items[idx];
  const offset = time - it.start;
  const left = { ...it, duration: round(offset) };
  const right = { ...it, id: id("it"), start: round(time), duration: round(it.duration - offset) } as TimelineItem;
  if (right.type === "clip") right.srcIn = round((it as ClipItem).srcIn + offset);
  t.items.splice(idx, 1, left as TimelineItem, right);
}
