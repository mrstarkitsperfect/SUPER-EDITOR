// Auto clips: find the best short moments in a long video.
import { z } from "zod";
import type { ClipSuggestion, MediaAsset } from "../../shared/types.ts";
import { aiEnabled, askStructured, isLocal } from "./ai.ts";
import { heads } from "./faces.ts";
import { frameJpeg } from "./ffmpeg.ts";
import { watch } from "./scene.ts";
import { assetPath, id } from "./store.ts";

interface Opts { minLen: number; maxLen: number; count: number; prompt?: string }

/** Score windows by audio energy, speech density and visual change. Works without a transcript. */
export function heuristicClips(asset: MediaAsset, o: Opts): ClipSuggestion[] {
  const a = asset.analysis;
  if (!a) throw new Error("Analyze the video first");
  const dur = a.duration;
  const env = a.envelope;
  const mean = env.length ? env.reduce((x, y) => x + y, 0) / env.length : 0;
  const silentAt = (t: number) => a.silences.some((s) => t >= s.start && t < s.end);
  const len = Math.min(o.maxLen, Math.max(o.minLen, (o.minLen + o.maxLen) / 2));
  const cands: ClipSuggestion[] = [];
  for (let start = 0; start + o.minLen <= dur; start += 2) {
    const end = Math.min(dur, start + len);
    const e0 = Math.floor(start * 10), e1 = Math.floor(end * 10);
    let energy = 0, peaks = 0;
    for (let i = e0; i < e1 && i < env.length; i++) { energy += env[i]; if (env[i] > mean * 1.8) peaks++; }
    energy /= Math.max(1, e1 - e0);
    let speech = 0;
    for (let t = start; t < end; t += 0.5) if (!silentAt(t)) speech++;
    const speechRatio = speech / ((end - start) / 0.5);
    const cuts = a.scenes.filter((c) => c >= start && c < end).length;
    const score = (mean ? energy / mean : 1) * 0.45 + speechRatio * 0.35 + Math.min(1, peaks / 20) * 0.15 + Math.min(1, cuts / 10) * 0.05;
    cands.push({ id: id("clip"), assetId: asset.id, start, end, score, title: "", reason: "" });
  }
  // non-overlapping top N; snap starts/ends out of silences
  cands.sort((x, y) => y.score - x.score);
  const picked: ClipSuggestion[] = [];
  for (const c of cands) {
    if (picked.length >= o.count) break;
    if (picked.some((p) => c.start < p.end && c.end > p.start)) continue;
    const s = a.silences.find((x) => c.start >= x.start && c.start < x.end);
    if (s) c.start = Math.min(s.end, c.end - o.minLen);
    picked.push(c);
  }
  const top = picked[0]?.score || 1;
  return picked
    .map((c) => ({
      ...c,
      score: Math.round((c.score / top) * 99),
      reason: "High energy and dense speech compared with the rest of the video.",
    }))
    .sort((x, y) => x.start - y.start)
    .map((c, i) => ({ ...c, title: `Highlight ${i + 1}` }));
}

const AIClips = z.object({
  clips: z.array(z.object({
    start: z.number(), end: z.number(), score: z.number().describe("0..99 virality"), title: z.string().describe("Hook-style title for the short"),
    reason: z.string().describe("Why it works as a standalone short: hook, payoff, emotion"),
  })),
});

/** What was said picks the moments; this passes over the ones where the camera shows nobody, or hung sideways, when there are better ones. */
async function seen(asset: MediaAsset, clips: ClipSuggestion[], count: number): Promise<ClipSuggestion[]> {
  if (clips.length <= count || asset.hasVideo === false) return clips.slice(0, count);
  try {
    const good: ClipSuggestion[] = [], rest: ClipSuggestion[] = [];
    for (const c of clips) {
      const h = await heads(await Promise.all([0.1, 0.35, 0.6, 0.85].map((k) => frameJpeg(assetPath(asset), c.start + (c.end - c.start) * k, 640))));
      (h.seen >= 2 && !h.turn ? good : rest).push(c);
    }
    return [...good, ...rest].slice(0, count);
  } catch (e) { console.warn("looking at the moments:", (e as Error).message); return clips.slice(0, count); }
}

export async function findClips(asset: MediaAsset, o: Opts): Promise<{ clips: ClipSuggestion[]; usedAI: boolean }> {
  await watch(asset); // upright first
  const base = heuristicClips(asset, { ...o, count: Math.max(o.count * 2, 8) });
  if (!aiEnabled() || !asset.transcript?.words.length) {
    return { clips: await seen(asset, [...base].sort((a, b) => b.score - a.score), o.count), usedAI: false };
  }
  // group words into ~sentences with timestamps
  const lines: string[] = [];
  let cur: string[] = [];
  let curStart = 0;
  for (const w of asset.transcript.words) {
    if (!cur.length) curStart = w.start;
    cur.push(w.text);
    if (/[.!?]$/.test(w.text) || cur.length > 25) { lines.push(`[${curStart.toFixed(1)}] ${cur.join(" ")}`); cur = []; }
  }
  if (cur.length) lines.push(`[${curStart.toFixed(1)}] ${cur.join(" ")}`);
  try {
    // the free AI reads a long recording in pieces of about twenty minutes, and the best of all pieces win
    const parts: string[][] = [[]];
    for (const l of lines) {
      if (isLocal() && parts[parts.length - 1].reduce((n, x) => n + x.length, 0) > 22_000) parts.push([]);
      parts[parts.length - 1].push(l);
    }
    const want = o.count + 3, each = parts.length > 1 ? Math.min(want, Math.max(2, Math.ceil((want * 1.5) / parts.length))) : want;
    const found: z.infer<typeof AIClips>["clips"] = [];
    for (const part of parts) found.push(...(await askStructured(AIClips, {
      effort: "medium",
      system: `You are a short-form video producer. From a long video's transcript, pick the ${each} best standalone clips for TikTok, Reels and Shorts. Each clip must be ${o.minLen}-${o.maxLen} seconds, start on a strong hook (not mid-sentence) and end after a payoff. Clips must not overlap. Use the timestamps given.`,
      content: `${o.prompt ? `Creator's goal: ${o.prompt}\n\n` : ""}Energy-based candidate windows (start-end, score): ${base.map((b) => `${b.start.toFixed(0)}-${b.end.toFixed(0)} (${b.score})`).join(", ")}\n\nTranscript:\n${part.join("\n")}`,
    })).clips);
    found.sort((a, b) => b.score - a.score);
    const clips = found
      .filter((c) => c.end > c.start)
      .map((c) => ({ id: id("clip"), assetId: asset.id, start: Math.max(0, c.start), end: Math.min(asset.duration, c.end), score: Math.round(c.score), title: c.title, reason: c.reason }));
    return { clips: await seen(asset, clips, o.count), usedAI: true };
  } catch (e) {
    console.warn("AI clip picking failed:", (e as Error).message);
    return { clips: base.slice(0, o.count), usedAI: false };
  }
}
