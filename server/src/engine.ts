// Deterministic edit engine: everything the AI decides is expressed as parameters
// or operations that this module applies to the timeline.
import { angleClips, clipAt, flatClips, groupWords, isVideo, mainAngleOf } from "./angles.ts";
import { DEFAULT_DNA, audioHits, dnaFromTimeline, flowCut, sourceSilences, sourceWords, speakerAngle } from "./editor.ts";
import type {
  Analysis, ClipItem, EditDNA, MediaAsset, MulticamGroup, PlanParams, Range, StyleProfile,
  Timeline, TimelineItem, Track, Transcript,
} from "../../shared/types.ts";
import { podcastEdit, type PodcastBounds } from "./podcast.ts";
import { footageAspect, skipInto, speedOf } from "../../shared/frame.ts";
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
export function resolveAudio(clip: Pick<ClipItem, "assetId" | "multicamId" | "angle" | "sound" | "speed">, t: number, ctx: Ctx): (Resolved & { angle?: number }) | null {
  if (clip.sound) {
    const asset = ctx.media.find((m) => m.id === clip.sound!.assetId);
    return asset ? { asset, time: t + clip.sound.offset } : null;
  }
  if (speedOf(clip) !== 1) return null; // slowed or sped up: the picture's own sound is off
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

export function sourceTranscript(clip: ClipItem, ctx: Ctx): { transcript?: Transcript; shift: number } {
  if (clip.sound) return { transcript: ctx.media.find((m) => m.id === clip.sound!.assetId)?.transcript, shift: -clip.sound.offset };
  if (clip.assetId) return { transcript: ctx.media.find((m) => m.id === clip.assetId)?.transcript, shift: 0 };
  const g = ctx.multicams.find((m) => m.id === clip.multicamId);
  if (!g) return { shift: 0 };
  const words = groupWords(g, ctx.media, clip.angle);
  return words.length ? { transcript: { words }, shift: 0 } : { shift: 0 };
}

/** Words spoken in the edited timeline, in timeline time. */
export function timelineWords(tl: Timeline, ctx: Ctx) {
  const words: { text: string; start: number; end: number }[] = [];
  for (const it of mainTrack(tl).items) {
    if (it.type !== "clip" || (speedOf(it) !== 1 && !it.sound)) continue;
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
  // the first clip sets the shape of the video, unless a shape was already picked
  if (!v1.items.length && tl.aspect === "16:9") tl.aspect = footageAspect(asset ? [asset] : cams.flatMap((c) => ctx.media.find((m) => m.id === c.assetId) ?? [])) ?? tl.aspect;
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
    ...(p.dna ? { dna: p.dna } : {}),
  };
}

const meanOf = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);

/** The learned cutting decisions, re-paced when the user (or Claude) asked for a different shot length. */
export function pacedDNA(params: PlanParams): EditDNA {
  const base = params.dna ?? DEFAULT_DNA;
  const dna: EditDNA = { ...base, shotLengths: [...(base.shotLengths.length ? base.shotLengths : DEFAULT_DNA.shotLengths)] };
  const target = params.targetShotLength;
  // 0 = "keep the current pacing": only take out pauses, no extra cuts
  if (!target || target <= 0) { if (!params.dna) { dna.shotLengths = [1e6]; dna.hookShotLength = undefined; } }
  else {
    const m = meanOf(dna.shotLengths);
    if (m > 0 && Math.abs(m - target) / target > 0.15) {
      const k = target / m;
      dna.shotLengths = dna.shotLengths.map((x) => Math.max(0.4, x * k));
      if (dna.hookShotLength) dna.hookShotLength = Math.max(0.4, dna.hookShotLength * k);
    }
  }
  // the punch-in setting decides how often the frame changes
  const every = params.punchIns.everyNShots;
  if (params.punchIns.enabled && every > 0 && !params.dna) dna.zoomShare = 1 / every;
  if (!params.punchIns.enabled) dna.zoomShare = 0;
  return dna;
}

/** What the cutter needs to know about one V1 clip's source, all in source time. */
function sourceFacts(clip: ClipItem, ctx: Ctx) {
  // files the sound comes from (and their offsets), and files the picture comes from
  let sound: { a?: Analysis; off: number }[] = [], picture: { a?: Analysis; off: number }[] = [];
  if (clip.assetId) { const a = ctx.media.find((m) => m.id === clip.assetId)?.analysis; sound = picture = [{ a, off: 0 }]; }
  else {
    const g = ctx.multicams.find((m) => m.id === clip.multicamId);
    if (g) {
      const of = (i: number) => angleClips(g.angles[i] ?? g.angles[0]).map((c) => ({ a: ctx.media.find((m) => m.id === c.assetId)?.analysis, off: c.offset }));
      sound = of(typeof g.mainAudio === "number" && g.angles[g.mainAudio] ? g.mainAudio : mainAngleOf(g, ctx.media));
      picture = of(clip.angle ?? mainAngleOf(g, ctx.media));
    }
  }
  const scenes = picture.flatMap((p) => (p.a?.scenes ?? []).map((t) => t + p.off)).sort((x, y) => x - y);
  const hits = sound.flatMap((p) => audioHits(p.a?.envelope ?? []).map((t) => t + p.off)).sort((x, y) => x - y);
  const all = sound.flatMap((p) => p.a?.envelope ?? []);
  const avg = meanOf(all) || 1;
  const energy = (r: Range) => {
    let s = 0, n = 0;
    for (const p of sound) {
      const e = p.a?.envelope;
      if (!e?.length) continue;
      const a = Math.max(0, Math.floor((r.start - p.off) * 10)), b = Math.min(e.length, Math.ceil((r.end - p.off) * 10));
      for (let i = a; i < b; i++) { s += e[i]; n++; }
    }
    return n ? s / n / avg : 1;
  };
  // the quietest 0.1s step between two times: where a breath is, so a cut there doesn't clip a word
  const quietest = (a: number, b: number) => {
    let best: number | null = null, low = Infinity;
    for (let t = a; t <= b; t += 0.1) {
      const e = energy({ start: t, end: t + 0.1 });
      if (e < low) { low = e; best = t + 0.05; }
    }
    return best;
  };
  return { words: sourceWords(clip, ctx), silences: sourceSilences(clip, ctx), scenes, hits, energy, quietest };
}

const seedOf = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

/** The next camera after `from` that is rolling at group time t (cycles through up to 9 cameras). */
function nextCamera(g: MulticamGroup, from: number, t: number, ctx: Ctx) {
  for (let k = 1; k <= g.angles.length; k++) {
    const i = (from + k + g.angles.length) % g.angles.length;
    const at = clipAt(g.angles[i], t, ctx.media);
    if (at && isVideo(at.asset)) return i;
  }
  return mainAngleOf(g, ctx.media);
}

export function applyStyle(tl: Timeline, params: PlanParams, ctx: Ctx, bounds?: PodcastBounds): string[] {
  if (params.mode === "podcast") {
    const notes = podcastEdit(tl, params, ctx, bounds);
    tl.aspect = params.aspect;
    tl.color = { ...params.color };
    tl.captions = { ...params.captions };
    buildCaptionCues(tl, ctx);
    tl.autoCut = dnaFromTimeline(tl, ctx) ?? undefined;
    return notes;
  }
  const notes: string[] = [];
  const v1 = mainTrack(tl);
  const before = v1.items.reduce((s, i) => s + i.duration, 0);
  const pieces: (ClipItem & { energy: number })[] = [];
  const dna = pacedDNA(params);
  let hadWords = false, removed = 0, zoomCuts = 0, switches = 0, between = 0, talkCuts = 0;
  let outT = 0, lastZoom = 1;

  for (const it of v1.items) {
    if (it.type !== "clip") continue;
    const f = sourceFacts(it, ctx);
    if (f.words.length) hadWords = true;
    const range = { start: it.srcIn, end: it.srcIn + it.duration };
    const cut = flowCut({
      range, words: f.words, silences: f.silences, scenes: f.scenes, hits: f.hits, dna,
      trimPauses: params.silenceTrim.enabled, minPause: params.silenceTrim.minSilence,
      punch: { enabled: params.punchIns.enabled, scale: params.punchIns.scale }, energy: f.energy, quietest: f.quietest,
      seed: seedOf(`${it.assetId ?? it.multicamId}:${Math.round(it.srcIn * 10)}`), hookUntil: outT < 5 ? 5 - outT : undefined,
    });
    removed += range.end - range.start - cut.reduce((s, p) => s + p.duration, 0);
    const g = it.multicamId ? ctx.multicams.find((m) => m.id === it.multicamId) : undefined;
    let angle = it.angle ?? (g ? mainAngleOf(g, ctx.media) : 0), held = Infinity;
    const rolling = (i: number, t: number) => { const at = g && clipAt(g.angles[i], t, ctx.media); return !!at && isVideo(at.asset); };
    for (const p of cut) {
      const r = { start: p.srcIn, end: p.srcIn + p.duration };
      const piece: ClipItem & { energy: number } = { ...it, id: id("it"), srcIn: p.srcIn, duration: p.duration, zoom: p.zoom, energy: f.energy(r) };
      if (g && g.angles.length > 1) {
        const mid = (r.start + r.end) / 2;
        let want = params.multicamAutoSwitch ? speakerAngle(g, r, ctx.media) : nextCamera(g, angle, mid, ctx);
        // hold a camera long enough not to flicker, unless it stopped rolling
        if (want !== angle && held < 1.5 && rolling(angle, mid)) want = angle;
        // a removed pause on the same camera: cut to another angle (the wide if there is one) instead of jumping
        if (p.jump && want === angle && p.zoom === lastZoom) {
          const alt = typeof g.wideAngle === "number" && g.wideAngle !== angle && rolling(g.wideAngle, mid) ? g.wideAngle : nextCamera(g, angle, mid, ctx);
          if (alt !== angle) { want = alt; piece.zoom = 1; }
        }
        // a split in continuous speech on the same speaker: every other time, show it from another camera instead of zooming
        else if (!p.jump && want === angle && p.zoom !== lastZoom && held >= 1.5 && (seedOf(`${p.srcIn}`) & 1)) {
          const alt = typeof g.wideAngle === "number" && g.wideAngle !== angle && rolling(g.wideAngle, mid) ? g.wideAngle : nextCamera(g, angle, mid, ctx);
          if (alt !== angle) want = alt;
        }
        if (!rolling(want, mid)) want = nextCamera(g, want - 1, mid, ctx);
        if (want !== angle) { switches++; held = 0; piece.zoom = 1; }
        angle = want;
        held += p.duration;
        piece.angle = angle;
      }
      lastZoom = piece.zoom;
      outT += p.duration;
      const prev = pieces[pieces.length - 1];
      // a split on continuous footage with the same camera and framing is invisible: keep it one shot
      if (prev && !p.jump && (prev.assetId ?? prev.multicamId) === (piece.assetId ?? piece.multicamId) && Math.abs(prev.srcIn + prev.duration - piece.srcIn) < 0.002 && prev.zoom === piece.zoom && prev.angle === piece.angle) {
        prev.duration = round(prev.duration + piece.duration);
        prev.energy = (prev.energy + piece.energy) / 2;
        continue;
      }
      if (prev) {
        if (piece.zoom !== prev.zoom) zoomCuts++;
        if (f.words.length) { talkCuts++; if (!f.words.some((x) => p.srcIn > x.start + 0.01 && p.srcIn < x.end - 0.01)) between++; }
      }
      piece.transitionIn = prev ? params.transition : undefined;
      pieces.push(piece);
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
  tl.autoCut = dnaFromTimeline(tl, ctx) ?? undefined;

  const after = v1.items.reduce((s, i) => s + i.duration, 0);
  const n = v1.items.length;
  if (params.silenceTrim.enabled && removed > 0.05) notes.push(`Took out ${removed.toFixed(1)}s of pauses${hadWords && dna.fillersCut !== false ? " and filler words" : ""}, keeping ${Math.round(dna.padBefore * 1000)} ms of air after a line and ${Math.round(dna.padAfter * 1000)} ms before the next.`);
  notes.push(`Cut into ${n} shots averaging ${(after / Math.max(1, n)).toFixed(1)}s, with the length varying shot to shot (was ${before.toFixed(1)}s total, now ${after.toFixed(1)}s).`);
  if (talkCuts) notes.push(`${between} of ${talkCuts} cuts land between words, preferring the ends of sentences, so the conversation flows.`);
  if (zoomCuts) notes.push(`${zoomCuts} punch-in${zoomCuts === 1 ? "" : "s"} (${params.punchIns.scale}x)${dna.zoomAlternate ? ", going in and back out to hide the jump cuts" : ""}.`);
  if (switches) notes.push(`Switched cameras ${switches} times, following who is talking and changing angle where a pause was cut.`);
  if (params.dna) notes.push(`Cutting decisions learned from ${params.dna.source === "edits" ? "your own edits" : params.dna.source === "reference" ? "the reference video" : "your references and edits"} (${params.dna.cuts} cuts studied).`);
  notes.push(`Aspect ${params.aspect}, captions: ${params.captions.style}.`);
  return notes;
}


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
  if (right.type === "clip") skipInto(right, offset);
  t.items.splice(idx, 1, left as TimelineItem, right);
}
