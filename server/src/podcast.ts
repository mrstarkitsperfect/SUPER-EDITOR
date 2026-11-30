// Full-length podcast editing: keep the conversation, trim only the dead air where the
// recording starts and stops, and cut cameras to whoever is talking.
import { z } from "zod";
import type { ClipItem, MediaAsset, MulticamAngle, MulticamGroup, PlanParams, Range, TimelineItem } from "../../shared/types.ts";
import { aiEnabled, askStructured } from "./ai.ts";
import { type Ctx, mainTrack, ripple, sourceTranscript } from "./engine.ts";
import { angleClips, clipAt } from "./angles.ts";
import { id } from "./store.ts";

const HZ = 10; // analysis envelopes are 10 samples / second
const round = (x: number) => Math.round(x * 1000) / 1000;

/** Start/end (source time) to keep for each V1 clip, by clip id. */
export type PodcastBounds = Map<string, { start: number; end: number; reason?: string }>;

const isVideo = (a?: MediaAsset) => !!a && a.hasVideo !== false;

function pct(xs: number[], p: number) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))];
}

/** An asset's envelope, normalized to its own noise floor (0) and loud speech (1), on the group clock. */
function voiceCurve(asset: MediaAsset | undefined, offset: number, from: number, to: number): Float32Array | null {
  const env = asset?.analysis?.envelope;
  if (!env?.length) return null;
  const floor = pct(env, 0.2), peak = Math.max(floor + 1e-3, pct(env, 0.97));
  const n = Math.max(0, Math.ceil((to - from) * HZ));
  const out = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const i = Math.floor((from + k / HZ - offset) * HZ);
    out[k] = i >= 0 && i < env.length ? Math.max(0, Math.min(1.5, (env[i] - floor) / (peak - floor))) : 0;
  }
  return out;
}

/** Voice curve of a whole angle: every file it holds, each at its own place in the group. */
function angleVoice(a: MulticamAngle | undefined, media: MediaAsset[], from: number, to: number): Float32Array | null {
  if (!a) return null;
  let out: Float32Array | null = null;
  for (const c of angleClips(a)) {
    const v = voiceCurve(media.find((m) => m.id === c.assetId), c.offset, from, to);
    if (!v) continue;
    if (!out) out = v; else for (let i = 0; i < out.length; i++) out[i] = Math.max(out[i], v[i]);
  }
  return out;
}

function smooth(x: Float32Array, w: number) {
  const out = new Float32Array(x.length);
  let s = 0;
  for (let i = 0; i < x.length; i++) {
    s += x[i];
    if (i >= w) s -= x[i - w];
    out[i] = s / Math.min(i + 1, w);
  }
  // centre the window
  const shift = Math.floor(w / 2);
  return Float32Array.from(out, (_, i) => out[Math.min(out.length - 1, i + shift)]);
}

/** Which angle's audio is the best single source for the whole show. */
export function bestMainAudio(g: MulticamGroup, media: MediaAsset[]): number {
  if (g.audioScores?.length) return g.audioScores[0].angle;
  const audioOnly = g.angles.findIndex((a) => { const m = media.find((x) => x.id === a.assetId); return m && !isVideo(m) && m.hasAudio; });
  if (audioOnly >= 0) return audioOnly;
  let best = 0, bestScore = -1;
  g.angles.forEach((a, i) => {
    const env = media.find((m) => m.id === a.assetId)?.analysis?.envelope;
    if (!env?.length) return;
    // clean recordings have a low noise floor relative to speech
    const score = pct(env, 0.95) / Math.max(1e-3, pct(env, 0.15));
    if (score > bestScore) { bestScore = score; best = i; }
  });
  return best;
}

/** "Is anybody talking" at 10 Hz over [from, to] in source time, from the main audio (or every mic). */
function talkCurve(clip: ClipItem, ctx: Ctx, from: number, to: number): Float32Array {
  const n = Math.max(1, Math.ceil((to - from) * HZ));
  const out = new Float32Array(n);
  const add = (c: Float32Array | null) => { if (c) for (let i = 0; i < n; i++) out[i] = Math.max(out[i], c[i]); };
  if (clip.assetId) add(voiceCurve(ctx.media.find((m) => m.id === clip.assetId), 0, from, to));
  else {
    const g = ctx.multicams.find((m) => m.id === clip.multicamId);
    if (g) {
      const angles = typeof g.mainAudio === "number" ? [g.angles[g.mainAudio]] : g.angles;
      for (const a of angles) add(angleVoice(a, ctx.media, from, to));
    }
  }
  return smooth(out, 4);
}

/**
 * The stretch to keep: from the first sustained talking to the last, with breathing room.
 * A cough, a click or someone reaching for the camera is not "sustained talking".
 */
export function proposeBounds(clip: ClipItem, ctx: Ctx): { start: number; end: number; dead: Range[] } {
  const from = clip.srcIn, to = clip.srcIn + clip.duration;
  const talk = talkCurve(clip, ctx, from, to);
  const on = Array.from(talk, (v) => v > 0.22);
  const W = 3 * HZ;
  const dense = (i: number, dir: 1 | -1) => {
    let c = 0, k = 0;
    for (let j = 0; j < W; j++) { const x = i + dir * j; if (x < 0 || x >= on.length) break; k++; if (on[x]) c++; }
    return k >= HZ && c / k >= 0.35;
  };
  let first = 0;
  while (first < on.length && !(on[first] && dense(first, 1))) first++;
  let last = on.length - 1;
  while (last > first && !(on[last] && dense(last, -1))) last--;
  if (first >= on.length) return { start: from, end: to, dead: [] }; // no speech found: keep it all
  let start = from + first / HZ - 0.8;
  let end = from + last / HZ + 1.2;
  // only trim when it is real dead air, not a beat of silence
  if (start - from < 1.5) start = from;
  if (to - end < 1.5) end = to;
  // dead air inside (nobody talking for a long stretch), for the optional "tighten" pass
  const dead: Range[] = [];
  let runStart = -1;
  for (let i = 0; i <= on.length; i++) {
    if (i < on.length && !on[i]) { if (runStart < 0) runStart = i; continue; }
    if (runStart >= 0) { dead.push({ start: from + runStart / HZ, end: from + i / HZ }); runStart = -1; }
  }
  return { start: round(Math.max(from, start)), end: round(Math.min(to, end)), dead };
}

const TrimSchema = z.object({
  start: z.number().describe("Source time (seconds) where the show should begin"),
  end: z.number().describe("Source time (seconds) where the show should end"),
  reason: z.string().describe("One short sentence a person can read"),
});

/**
 * With a transcript, Claude reads the first and last minutes and moves the start/end only past
 * obvious pre-show / post-show talk (mic checks, "are we rolling?", "ok stop it there").
 */
export async function confirmBoundsWithAI(clip: ClipItem, proposal: { start: number; end: number }, ctx: Ctx): Promise<{ start: number; end: number; reason: string } | null> {
  if (!aiEnabled()) return null;
  const { transcript, shift } = sourceTranscript(clip, ctx);
  if (!transcript?.words.length) return null;
  const from = clip.srcIn, to = clip.srcIn + clip.duration;
  const words = transcript.words.map((w) => ({ t: round(w.start + shift), text: w.text })).filter((w) => w.t >= from && w.t <= to);
  const line = (ws: typeof words) => ws.map((w) => `[${w.t.toFixed(1)}] ${w.text}`).join(" ");
  const head = words.filter((w) => w.t < from + 180), tail = words.filter((w) => w.t > to - 180);
  const r = await askStructured(TrimSchema, {
    effort: "medium",
    system:
      "You trim the very start and end of a full-length podcast recording. Keep everything that is part of the show. " +
      "Only move the start later past talk that is clearly before the show begins (mic checks, 'are we recording', setup, counting in), " +
      "and only move the end earlier past talk that is clearly after the show ends ('ok we're done', 'stop recording', cleanup chatter). " +
      "Never cut an intro, a greeting to the audience, a cold open, a question, a joke the conversation refers back to, or anything needed for context. " +
      "If you are not sure, keep it: return the proposed times unchanged. Times are seconds; begin about 0.5s before the first kept word and end about 1s after the last.",
    content:
      `Recording runs ${from.toFixed(1)}s to ${to.toFixed(1)}s. Proposed from audio levels: start ${proposal.start.toFixed(1)}s, end ${proposal.end.toFixed(1)}s.\n\n` +
      `First 3 minutes (word start times):\n${line(head)}\n\nLast 3 minutes:\n${line(tail)}`,
  });
  // never let it eat into the middle of the show
  const start = Math.max(from, Math.min(r.start, from + 300, proposal.end - 10));
  const end = Math.min(to, Math.max(r.end, to - 300, start + 10));
  return { start: round(start), end: round(end), reason: r.reason };
}

interface Shot { start: number; end: number; angle: number }

/**
 * Speaker-timed camera switching. Each camera listens to its subject's mic (its own audio, or the
 * angle set as `voiceFrom`). A cut happens only when someone else clearly takes over for a moment,
 * lands just before they start talking, and never leaves a shot shorter than `minShot`.
 * Crosstalk goes to the wide shot when there is one; very long single shots get a short cutaway.
 */
export function switchCameras(g: MulticamGroup, ranges: Range[], ctx: Ctx, o = { minShot: 2.2, hold: 0.7, lead: 0.15, maxShot: 28 }): Shot[] {
  const cams = g.angles.map((a, i) => ({ a, i, asset: ctx.media.find((m) => m.id === a.assetId) })).filter((c) => isVideo(c.asset));
  if (!cams.length) return ranges.map((r) => ({ ...r, angle: 0 }));
  const wide = typeof g.wideAngle === "number" && cams.some((c) => c.i === g.wideAngle) ? g.wideAngle : null;
  const speakers = cams.filter((c) => c.i !== wide);
  if (speakers.length < 2 && wide == null) return ranges.map((r) => ({ ...r, angle: cams[0].i }));
  const shots: Shot[] = [];

  for (const r of ranges) {
    const curves = speakers.map((c) => {
      const src = g.angles[c.a.voiceFrom ?? c.i] ?? c.a;
      const v = smooth(angleVoice(src, ctx.media, r.start, r.end) ?? new Float32Array(Math.ceil((r.end - r.start) * HZ)), 6);
      // a camera that isn't rolling can't be cut to
      for (let k = 0; k < v.length; k++) { const at = clipAt(c.a, r.start + k / HZ, ctx.media); if (!at || !isVideo(at.asset)) v[k] = 0; }
      return v;
    });
    const n = Math.max(1, Math.ceil((r.end - r.start) * HZ));
    // who holds the floor at each tick: a speaker index, "both" (crosstalk) or none
    const state: (number | "both" | null)[] = new Array(n).fill(null);
    for (let k = 0; k < n; k++) {
      let b = -1, bv = 0, sv = 0;
      curves.forEach((c, j) => { const v = c[k] ?? 0; if (v > bv) { sv = bv; bv = v; b = j; } else if (v > sv) sv = v; });
      if (bv < 0.18) state[k] = null;
      else if (bv > sv * 1.35 + 0.03) state[k] = speakers[b].i;
      else if (sv > 0.18) state[k] = "both";
      else state[k] = speakers[b].i;
    }
    const first = state.find((x) => typeof x === "number") as number | undefined;
    let cur = wide ?? first ?? speakers[0].i;
    let shotStart = 0; // tick
    let lastSpeaker = typeof first === "number" ? first : speakers[0].i;
    const cut = (at: number, angle: number) => {
      if (at <= shotStart) { cur = angle; return; }
      shots.push({ start: r.start + shotStart / HZ, end: r.start + at / HZ, angle: cur });
      shotStart = at;
      cur = angle;
    };
    let runVal: number | "both" | null = null, runStart = 0;
    for (let k = 0; k < n; k++) {
      const s = state[k];
      if (s !== runVal) { runVal = s; runStart = k; }
      const runLen = (k - runStart + 1) / HZ;
      const shotLen = (k - shotStart) / HZ;
      if (typeof s === "number" && s !== cur && runLen >= o.hold) {
        // cut a beat before they started talking, but keep the current shot long enough
        const at = Math.max(shotStart + Math.round(o.minShot * HZ), runStart - Math.round(o.lead * HZ));
        if (at <= k) { cut(at, s); lastSpeaker = s; }
      } else if (s === "both" && wide != null && cur !== wide && runLen >= 1.5 && shotLen >= o.minShot) {
        cut(Math.max(shotStart + Math.round(o.minShot * HZ), runStart), wide);
      } else if (shotLen >= o.maxShot && (s === null || (typeof s === "number" && curves[speakers.findIndex((c) => c.i === s)]?.[k] < 0.3))) {
        // a long monologue: brief cutaway at a breath (wide, or the listener's reaction), then back
        const away = wide != null && cur !== wide ? wide : speakers.find((c) => c.i !== cur)?.i;
        if (away != null) {
          const back = cur;
          cut(k, away);
          const len = Math.round((wide != null && away === wide ? 3.5 : 2.5) * HZ);
          if (k + len < n - o.minShot * HZ) { cut(k + len, back); k += len - 1; runVal = null; }
        }
      }
      if (typeof s === "number") lastSpeaker = s;
    }
    void lastSpeaker;
    shots.push({ start: r.start + shotStart / HZ, end: r.end, angle: cur });
  }
  // merge back-to-back shots on the same camera
  const out: Shot[] = [];
  for (const s of shots) {
    const p = out[out.length - 1];
    if (s.end - s.start < 0.05) continue;
    if (p && p.angle === s.angle && Math.abs(p.end - s.start) < 0.01) p.end = s.end;
    else out.push({ ...s });
  }
  return out;
}

/** Remove only long stretches where nobody talks, leaving a natural pause behind. */
function tighten(range: Range, dead: Range[], minSilence: number, keep = 1.2): Range[] {
  const out: Range[] = [];
  let cursor = range.start;
  for (const d of dead) {
    // only silences fully inside the kept stretch; the start/end trim already handled the edges
    if (d.start < range.start + 0.5 || d.end > range.end - 0.5 || d.end - d.start < minSilence) continue;
    const a = Math.max(cursor, d.start + keep / 2), b = Math.min(range.end, d.end - keep / 2);
    if (b - a < 0.5) continue;
    out.push({ start: cursor, end: a });
    cursor = b;
  }
  out.push({ start: cursor, end: range.end });
  return out.filter((r) => r.end - r.start > 0.3);
}

export function podcastEdit(tl: Parameters<typeof mainTrack>[0], params: PlanParams, ctx: Ctx, bounds?: PodcastBounds): string[] {
  const notes: string[] = [];
  const v1 = mainTrack(tl);
  const out: TimelineItem[] = [];
  let trimmedHead = 0, trimmedTail = 0, tightened = 0, switches = 0;

  for (const it of v1.items) {
    if (it.type !== "clip") { out.push(it); continue; }
    const p = proposeBounds(it, ctx);
    const b = bounds?.get(it.id) ?? p;
    if ("reason" in b && b.reason) notes.push(b.reason);
    trimmedHead += b.start - it.srcIn;
    trimmedTail += it.srcIn + it.duration - b.end;
    let ranges: Range[] = [{ start: b.start, end: b.end }];
    if (params.silenceTrim.enabled) {
      ranges = tighten(ranges[0], p.dead, Math.max(3, params.silenceTrim.minSilence));
      tightened += b.end - b.start - ranges.reduce((s, r) => s + r.end - r.start, 0);
    }
    const g = it.multicamId ? ctx.multicams.find((m) => m.id === it.multicamId) : undefined;
    if (g) {
      if (g.mainAudio === undefined) {
        g.mainAudio = bestMainAudio(g, ctx.media);
        notes.push(`Using ${g.angles[g.mainAudio]?.label ?? "one"} audio for the whole show, so the sound doesn't jump when the camera changes. Change it under "Sound from" on the clip.`);
      } else if (g.mainAudio === null) notes.push("Sound follows the camera (pick one source under \"Sound from\" on the clip for steadier audio).");
      else if (typeof g.mainAudio === "number") notes.push(`Sound from ${g.angles[g.mainAudio]?.label ?? "the picked source"} for the whole show (change it under "Sound from" on the clip).`);
      const shots = params.multicamAutoSwitch ? switchCameras(g, ranges, ctx) : ranges.map((r) => ({ ...r, angle: it.angle ?? 0 }));
      switches += Math.max(0, shots.length - ranges.length);
      shots.forEach((s, i) => out.push({
        ...it, id: id("it"), srcIn: round(s.start), duration: round(s.end - s.start), angle: s.angle,
        zoom: params.punchIns.enabled && params.punchIns.everyNShots > 0 && i % (params.punchIns.everyNShots * 2) === params.punchIns.everyNShots * 2 - 1 && s.end - s.start > 4 ? Math.min(1.1, params.punchIns.scale) : 1,
        transitionIn: undefined,
      }));
    } else {
      for (const r of ranges) out.push({ ...it, id: id("it"), srcIn: round(r.start), duration: round(r.end - r.start), zoom: 1, transitionIn: undefined });
    }
  }
  v1.items = out;
  ripple(v1);
  const total = v1.items.reduce((s, i) => s + i.duration, 0);
  const t = (x: number) => (x >= 90 ? `${Math.floor(x / 60)}m ${Math.round(x % 60)}s` : `${x.toFixed(1)}s`);
  notes.unshift(
    `Podcast edit: kept the whole conversation (${t(total)}). Trimmed ${t(trimmedHead)} of dead air at the start and ${t(trimmedTail)} at the end.`,
  );
  if (tightened > 0.5) notes.push(`Shortened long silences (${Math.max(3, params.silenceTrim.minSilence)}s+ with nobody talking) by ${t(tightened)} in total, leaving a natural pause.`);
  else if (!params.silenceTrim.enabled) notes.push("Nothing was cut from the middle.");
  if (switches) notes.push(`${switches} camera switches timed to whoever is talking (cut just before they start, no shot under 2s).`);
  return notes;
}
