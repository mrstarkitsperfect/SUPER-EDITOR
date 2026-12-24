// Where in an edit a scene that acts out the words belongs, and short videos cut out of a long one.
import type { ClipItem, ClipSuggestion, MediaAsset, Timeline } from "../../shared/types.ts";
import { CAPTION_LOOKS } from "../../shared/captions.ts";
import { applyStyle, appendSource, buildCaptionCues, emptyTimeline, mainTrack, timelineDuration, timelineWords, type Ctx } from "./engine.ts";
import type { PlanParams } from "../../shared/types.ts";
import { objectFor, toLines } from "./ideas.ts";
import { actOut, watch } from "./scene.ts";
import { ripple } from "./engine.ts";

type Tell = (p: number, m: string) => void;
export interface Stretch { start: number; end: number; score: number }

/** Stretches where somebody talks in the picture, cut at the ends of sentences, with how much there is to see in the words. */
export function talkStretches(tl: Timeline, ctx: Ctx, long = 18): Stretch[] {
  const runs: { start: number; end: number; key: string }[] = [];
  for (const i of mainTrack(tl).items) {
    if (i.type !== "clip" || i.sound || (i.speed ?? 1) !== 1) continue;
    const a = ctx.media.find((m) => m.id === i.assetId);
    // a crowd can't be cut out around one voice: only people who talk to the camera
    if (!i.assetId || !a || a.photo || a.design || a.builtIn || (a.story && a.story.kind !== "confessional") || i.duration < 0.2) continue;
    const last = runs[runs.length - 1];
    if (last && last.key === i.assetId && Math.abs(last.end - i.start) < 0.05) last.end = i.start + i.duration; else runs.push({ start: i.start, end: i.start + i.duration, key: i.assetId });
  }
  const words = timelineWords(tl, ctx), out: Stretch[] = [];
  for (const r of runs) {
    const lines = toLines(words.filter((w) => w.start >= r.start - 0.05 && w.end <= r.end + 0.1)); if (!lines.length) continue;
    let from = r.start, k = 0;
    while (k < lines.length) {
      // as many whole sentences as fit
      let e = k; for (let j = k; j < lines.length && (lines[j].end - from <= long || j === k); j++) if (/[.!?]$/.test(lines[j].text) || j === lines.length - 1 || lines[j].end - from > long * 0.8) e = j;
      const next = lines[e + 1], end = next ? Math.min(next.start - 0.02, (lines[e].end + next.start) / 2 + 0.1) : r.end, said = lines.slice(k, e + 1), text = said.map((l) => l.text).join(" ");
      const seen = new Set(said.flatMap((l) => l.words.map((w) => objectFor(w.text, true)).filter(Boolean))).size, num = (text.match(/\d/g) ?? []).length ? 1 : 0, strong = (text.match(/\b(?:never|always|nobody|everybody|crazy|worst|best|hate|love|cheat|win|lose|lost|swear|literally|can't)\b/gi) ?? []).length;
      if (end - from >= 4 && said.reduce((n, l) => n + l.words.length, 0) >= 8) out.push({ start: from, end, score: (seen * 1.2 + num + strong * 0.7) / Math.sqrt(end - from) });
      from = end; k = e + 1;
    }
  }
  return out;
}

/** Acts out the parts that deserve it: all of a short video, the best moments of a longer one. */
export async function actOutBest(tl: Timeline, ctx: Ctx, tell: Tell, o: { all?: boolean; most?: number; wish?: string } = {}): Promise<string[]> {
  const found = talkStretches(tl, ctx, o.all ? 22 : 16), whole = o.all ?? timelineDuration(tl) <= 75;
  // the ones on top of titles and memes are taken already
  const taken = tl.tracks.filter((t) => t.kind === "video" && t.id !== "V1").flatMap((t) => t.items), free = found.filter((s) => whole || !taken.some((i) => i.start < s.end - 0.3 && i.start + i.duration > s.start + 0.3));
  const chosen = (whole ? free : [...free].sort((a, b) => b.score - a.score).slice(0, o.most ?? Math.max(1, Math.round(timelineDuration(tl) / 50)))).slice(0, 12).sort((a, b) => a.start - b.start);
  const says: string[] = [];
  for (const [k, s] of chosen.entries()) {
    try { says.push((await actOut(tl, s.start, s.end, ctx, (p, m) => tell((k + p) / chosen.length, chosen.length > 1 ? `${m} (${k + 1} of ${chosen.length})` : m), { wish: o.wish })).idea.idea); }
    catch (e) { console.warn("scene:", (e as Error).message); if (chosen.length === 1 && o.all) throw e; }
  }
  return says;
}

/** Short videos out of a long one, each cut tight, upright, captioned, and acted out with an idea of its own. */
export async function makeClips(asset: MediaAsset, found: ClipSuggestion[], params: PlanParams, ctx: Ctx, tell: Tell, wish?: string): Promise<{ name: string; timeline: Timeline }[]> {
  const out: { name: string; timeline: Timeline }[] = [], looks = CAPTION_LOOKS.map((l) => l.id).sort(() => Math.random() - 0.5);
  await watch(asset); // upright before it is cut
  for (const [k, c] of found.entries()) {
    const tl = emptyTimeline(); appendSource(tl, { assetId: asset.id }, ctx);
    const v1 = mainTrack(tl), it = v1.items[0] as ClipItem, words = asset.transcript?.words ?? [];
    // whole sentences only
    const first = [...words].reverse().find((w, i, all) => w.start <= c.start + 0.6 && (i === all.length - 1 || /[.!?]$/.test(all[i + 1].text))), last = words.find((w) => w.end >= c.end - 0.6 && /[.!?]$/.test(w.text));
    const a = first && c.start - first.start < 6 ? Math.max(0, first.start - 0.12) : c.start, b = last && last.end - c.end < 6 ? Math.min(asset.duration, last.end + 0.35) : c.end;
    v1.items = [{ ...it, start: 0, srcIn: a, duration: b - a }]; ripple(v1);
    applyStyle(tl, { ...params, aspect: "9:16", captions: { style: "bold-pop", position: "bottom", look: looks[k % looks.length] } }, ctx);
    tl.captions = { style: "bold-pop", position: "bottom", look: looks[k % looks.length] };
    tl.audio = { ...(tl.audio ?? { channels: "stereo", gainDb: 0, denoise: false, voice: false }), normalize: true };
    const say = (p: number, m: string) => tell((k + p) / found.length, `Video ${k + 1} of ${found.length}: ${m.toLowerCase()}`);
    const did = await actOutBest(tl, ctx, say, { all: true, wish }).catch((e) => { console.warn("clip:", (e as Error).message); return []; });
    // choppy talk with no clear stretch in it: then the whole of it is one scene
    if (!did.length) await actOut(tl, 0, Math.min(40, timelineDuration(tl)), ctx, say, { wish }).catch((e) => console.warn("clip:", (e as Error).message));
    buildCaptionCues(tl, ctx);
    out.push({ name: `${k + 1}. ${c.title}`.slice(0, 60), timeline: tl });
  }
  return out;
}
