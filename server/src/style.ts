// Learn an editing style from a reference video.
import { z } from "zod";
import type Anthropic from "@anthropic-ai/sdk";
import type { Analysis, Aspect, StyleBreakdown, StyleProfile, Transcript } from "../../shared/types.ts";
import { frameJpeg } from "./ffmpeg.ts";
import { aiEnabled, askStructured } from "./ai.ts";

const pct = (arr: number[], p: number) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;

export function aspectOf(w: number, h: number): Aspect {
  const r = w / h;
  if (r < 0.7) return "9:16";
  if (r < 0.9) return "4:5";
  if (r < 1.2) return "1:1";
  return "16:9";
}

/** Measured style, no AI needed. */
export function heuristicProfile(a: Analysis, width: number, height: number): StyleProfile {
  const bounds = [0, ...a.scenes, a.duration];
  const shots = bounds.slice(1).map((b, i) => b - bounds[i]).filter((s) => s > 0.05);
  const avg = shots.length ? a.duration / shots.length : a.duration;
  const cpm = (a.scenes.length / Math.max(1, a.duration)) * 60;
  const silent = a.silences.reduce((s, x) => s + x.end - x.start, 0);
  const silentRatio = silent / Math.max(1, a.duration);
  const longPauses = a.silences.filter((s) => s.end - s.start > 0.6).length;
  const pausesPerMin = (longPauses / Math.max(1, a.duration)) * 60;
  const energy = cpm > 20 ? "high" : cpm > 8 ? "medium" : "low";
  const aspect = aspectOf(width, height);

  // Neutral footage averages ~ luma 110, sat 30. Express the reference's look relative to that.
  const brightness = r2(Math.max(-0.15, Math.min(0.15, (a.brightness - 110) / 600)));
  const saturation = r2(Math.max(0.6, Math.min(1.6, a.saturation > 0 ? a.saturation / 32 : 1)));
  const warmth = r2(Math.max(-1, Math.min(1, a.warmth / 12)));

  return {
    avgShotLength: r1(Math.max(0.6, Math.min(12, avg))),
    cutsPerMinute: r1(cpm),
    shotLengthP50: r1(pct(shots, 0.5)),
    shotLengthP90: r1(pct(shots, 0.9)),
    silenceTrim: {
      // tight edits have few long pauses
      enabled: pausesPerMin < 3 || silentRatio < 0.08,
      minSilence: pausesPerMin < 1 ? 0.35 : 0.6,
      padding: pausesPerMin < 1 ? 0.06 : 0.12,
    },
    punchIns: { enabled: energy !== "low", scale: energy === "high" ? 1.25 : 1.15, everyNShots: energy === "high" ? 2 : 3 },
    color: { brightness, contrast: energy === "high" ? 1.1 : 1.03, saturation, warmth },
    aspect,
    captions: { style: aspect === "9:16" ? "bold-pop" : "none", position: aspect === "9:16" ? "center" : "bottom" },
    transition: "hard-cut",
    energy,
    summary: `${energy[0].toUpperCase() + energy.slice(1)}-energy ${aspect} edit, a cut every ${r1(avg)}s (${r1(cpm)} cuts/min)${silentRatio < 0.08 ? ", pauses trimmed tight" : ""}.`,
    notes: [],
  };
}

const AIProfile = z.object({
  videoType: z.string().describe("Short category, e.g. podcast, vlog, gaming, tutorial, talking-head short, product ad, music video"),
  summary: z.string().describe("Two sentences describing the editing style a human editor could follow"),
  energy: z.enum(["low", "medium", "high"]),
  punchIns: z.object({ enabled: z.boolean(), scale: z.number(), everyNShots: z.number() }),
  captions: z.object({ style: z.enum(["none", "subtle", "bold-pop", "karaoke"]), position: z.enum(["top", "center", "bottom"]) }),
  transition: z.enum(["hard-cut", "crossfade", "whip"]),
  color: z.object({ brightness: z.number(), contrast: z.number(), saturation: z.number(), warmth: z.number() }),
  notes: z.array(z.string()).describe("Other traits: b-roll use, music, sound effects, on-screen graphics, zoom style"),
});

const AIBreakdown = z.object({
  hook: z.object({ seconds: z.number(), what: z.string(), why: z.string().describe("Why this opening stops the scroll") }),
  structure: z.array(z.object({ start: z.number(), end: z.number(), part: z.string().describe("hook, setup, payoff, CTA, ..."), what: z.string() })),
  shots: z.array(z.object({ start: z.number(), end: z.number(), what: z.string().describe("What is on screen"), technique: z.string().describe("Edit technique: jump cut, punch-in, b-roll, text pop, sound hit, effect, speed ramp..."), why: z.string().describe("Why the editor did it here") })),
  textOverlays: z.array(z.object({ start: z.number(), text: z.string(), position: z.string(), animation: z.string(), purpose: z.string() })),
  soundDesign: z.array(z.object({ time: z.number(), kind: z.string().describe("ding, whoosh, boom, riser, music drop, ..."), why: z.string() })),
  captions: z.string().describe("Caption look: words per beat, font weight, color, highlight, position, animation"),
  pacing: z.string().describe("How cut speed changes over the video and why"),
  look: z.string().describe("Color grade, framing, zoom habits"),
  retentionTactics: z.array(z.string()).describe("Concrete things this edit does to keep people watching"),
  recipe: z.array(z.string()).describe(
    "3-8 plain-English editing instructions that recreate this style on NEW footage, written as prompts for an editor that can: cut pauses, set shot length, punch-in zooms, captions (bold-pop/karaoke/subtle), aspect, color, animated text (drop-down/pop/slide/fade, any position), counters, white flashes, sound effects (ding, big-ding, pop, whoosh, boom, click, riser), light sweep/glow/spotlight/shake effects. Example: 'Top center, drop down a bold hook line for the first 2 seconds with a whoosh'.",
  ),
  why: z.string().describe("One paragraph: why this edit keeps viewers watching"),
});

const AIStudy = AIProfile.extend({ breakdown: AIBreakdown });

/** Loud, short audio spikes: likely sound effects, beat drops or hits. */
function audioHits(a: Analysis): number[] {
  const e = a.envelope;
  if (e.length < 20) return [];
  const mean = e.reduce((s, x) => s + x, 0) / e.length;
  const hits: number[] = [];
  for (let i = 3; i < e.length - 3; i++) {
    const local = (e[i - 3] + e[i - 2] + e[i + 2] + e[i + 3]) / 4;
    if (e[i] > mean * 1.8 && e[i] > local * 1.6 && e[i] >= e[i - 1] && e[i] >= e[i + 1]) {
      if (!hits.length || i / 10 - hits[hits.length - 1] > 0.6) hits.push(r1(i / 10));
    }
  }
  return hits.slice(0, 60);
}

/** Frame times: dense in the hook, then one per shot (middle), capped. */
function studyTimes(a: Analysis, max = 28): { t: number; label: string }[] {
  const hook = [0.1, 0.7, 1.4, 2.2, 3.0].filter((t) => t < a.duration).map((t) => ({ t, label: `hook ${t}s` }));
  const bounds = [0, ...a.scenes, a.duration];
  const shots = bounds.slice(1).map((b, i) => ({ start: bounds[i], end: b })).filter((s) => s.end - s.start > 0.2 && s.start >= 3);
  const picked = shots.length > max - hook.length ? pickEven(shots, max - hook.length) : shots;
  const rest = picked.length
    ? picked.map((s, i) => ({ t: r1((s.start + s.end) / 2), label: `shot ${i + 1}: ${r1(s.start)}-${r1(s.end)}s` }))
    : Array.from({ length: Math.min(12, max - hook.length) }, (_, i) => {
        const t = r1(3 + ((i + 0.5) * Math.max(0, a.duration - 3)) / 12);
        return { t, label: `${t}s` };
      }).filter((x) => x.t < a.duration);
  return [...hook, ...rest];
}

function measuredBreakdown(a: Analysis, base: StyleProfile, hits: number[]): StyleBreakdown {
  const hookCuts = a.scenes.filter((s) => s < 3).length;
  const firstHalf = a.scenes.filter((s) => s < a.duration / 2).length;
  const secondHalf = a.scenes.length - firstHalf;
  return {
    hook: { seconds: 3, what: `${hookCuts} cut${hookCuts === 1 ? "" : "s"} in the first 3 seconds`, why: hookCuts >= 2 ? "Fast visual changes up front stop the scroll." : "Opens on a single shot; the words carry the hook." },
    structure: [],
    shots: [],
    textOverlays: [],
    soundDesign: hits.slice(0, 20).map((t) => ({ time: t, kind: "audio hit", why: "Loud spike, probably a sound effect or beat drop" })),
    captions: base.captions.style === "none" ? "None detected (measured mode)" : `${base.captions.style}, ${base.captions.position}`,
    pacing: `A cut every ${base.avgShotLength}s on average (${firstHalf} cuts in the first half, ${secondHalf} in the second).`,
    look: `Saturation ${base.color.saturation}x, warmth ${base.color.warmth}, ${base.aspect}.`,
    retentionTactics: [
      ...(base.silenceTrim.enabled ? ["Pauses trimmed tight"] : []),
      ...(base.punchIns.enabled ? [`Punch-in zoom every ${base.punchIns.everyNShots} shots`] : []),
      ...(hits.length > 3 ? [`${hits.length} sound hits`] : []),
    ],
    recipe: [],
    why: "Measured from the video's cuts, pauses, loudness and color. Add a Claude key for a shot-by-shot study.",
  };
}

export async function learnStyle(
  file: string,
  a: Analysis,
  width: number,
  height: number,
  meta: { title?: string; uploader?: string },
  onProgress?: (p: number, msg: string) => void,
  extras?: { transcript?: Transcript; memory?: string[] },
): Promise<{ profile: StyleProfile; videoType: string; usedAI: boolean; breakdown: StyleBreakdown }> {
  const base = heuristicProfile(a, width, height);
  const hits = audioHits(a);
  if (!aiEnabled()) return { profile: base, videoType: guessType(base), usedAI: false, breakdown: measuredBreakdown(a, base, hits) };

  onProgress?.(0.88, "Studying the edit shot by shot");
  const times = studyTimes(a);
  const frames = await Promise.all(times.map((x) => frameJpeg(file, x.t, 512).catch(() => Buffer.alloc(0))));
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  frames.forEach((f, i) => {
    if (f.length < 1000) return;
    content.push({ type: "text", text: `Frame at ${times[i].t}s (${times[i].label})` });
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: f.toString("base64") } });
  });

  const bounds = [0, ...a.scenes, a.duration];
  const stats = {
    duration: r1(a.duration), width, height, title: meta.title, uploader: meta.uploader,
    cuts: a.scenes.map(r1), avgShotLength: base.avgShotLength, cutsPerMinute: base.cutsPerMinute,
    shotLengths: bounds.slice(1).map((b, i) => r1(b - bounds[i])).slice(0, 200),
    pauses: a.silences.map((s) => [r1(s.start), r1(s.end)]).slice(0, 80),
    audioHits: hits, loudnessLUFS: a.loudness, measuredColor: base.color,
  };
  const words = extras?.transcript?.words ?? [];
  const transcript = words.length
    ? words.map((w) => `[${r1(w.start)}] ${w.text}`).join(" ").slice(0, 12000)
    : "(no transcript available)";
  content.push({
    type: "text",
    text:
      `Measured edit data:\n${JSON.stringify(stats)}\n\nTranscript with timestamps:\n${transcript}\n\n` +
      (extras?.memory?.length ? `What this user already likes (from earlier references and approved edits):\n- ${extras.memory.join("\n- ")}\n\n` : "") +
      "Study this reference edit thoroughly. For every shot, say what is on screen, which technique the editor used, and why it helps retention. " +
      "Read on-screen text and captions from the frames. Match audio hits to likely sound effects. Then give reusable parameters and a recipe that recreates the style on new footage.",
  });

  try {
    const ai = await askStructured(AIStudy, {
      system:
        "You are a senior short-form and YouTube editor who reverse-engineers why edits hold attention. Be concrete and specific to THIS video: timestamps, exact on-screen text, exact techniques. " +
        "Color values: brightness -0.2..0.2 (0 neutral), contrast 0.8..1.4 (1 neutral), saturation 0.5..1.6 (1 neutral), warmth -1..1 (0 neutral). Punch-in scale 1.05..1.4. " +
        "Decide caption style and position from burned-in captions you can see.",
      content,
      effort: "high",
    });
    return {
      profile: { ...base, summary: ai.summary, energy: ai.energy, punchIns: ai.punchIns, captions: ai.captions, transition: ai.transition, color: ai.color, notes: ai.notes },
      videoType: ai.videoType,
      usedAI: true,
      breakdown: ai.breakdown,
    };
  } catch (e) {
    console.warn("AI style study failed, using measured profile:", (e as Error).message);
    return { profile: base, videoType: guessType(base), usedAI: false, breakdown: measuredBreakdown(a, base, hits) };
  }
}

function pickEven<T>(arr: T[], n: number): T[] {
  if (arr.length <= n) return arr;
  return Array.from({ length: n }, (_, i) => arr[Math.floor((i * arr.length) / n)]);
}

function guessType(p: StyleProfile) {
  if (p.aspect === "9:16") return p.energy === "high" ? "short-form (fast)" : "short-form";
  if (p.energy === "low") return "podcast / long-form";
  return p.energy === "high" ? "high-energy YouTube" : "vlog";
}
