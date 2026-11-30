// Learn an editing style from a reference video.
import { z } from "zod";
import type { Analysis, Aspect, StyleProfile } from "../../shared/types.ts";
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

export async function learnStyle(
  file: string,
  a: Analysis,
  width: number,
  height: number,
  meta: { title?: string; uploader?: string },
  onProgress?: (p: number, msg: string) => void,
): Promise<{ profile: StyleProfile; videoType: string; usedAI: boolean }> {
  const base = heuristicProfile(a, width, height);
  if (!aiEnabled()) return { profile: base, videoType: guessType(base), usedAI: false };

  onProgress?.(0.9, "Asking Claude to describe the style");
  // sample up to 8 frames: just after cuts if there are any, else evenly
  const times = a.scenes.length >= 4
    ? pickEven(a.scenes.map((s) => s + 0.3), 8)
    : Array.from({ length: 8 }, (_, i) => ((i + 0.5) * a.duration) / 8);
  const frames = await Promise.all(times.map((t) => frameJpeg(file, t, 480)));
  const images = frames.filter((f) => f.length > 1000).map((f) => ({
    type: "image" as const,
    source: { type: "base64" as const, media_type: "image/jpeg" as const, data: f.toString("base64") },
  }));

  const stats = {
    duration: r1(a.duration), width, height,
    cuts: a.scenes.length, avgShotLength: base.avgShotLength, cutsPerMinute: base.cutsPerMinute,
    shotLengthP50: base.shotLengthP50, shotLengthP90: base.shotLengthP90,
    pauses: a.silences.length, loudnessLUFS: a.loudness,
    measuredColor: base.color, title: meta.title, uploader: meta.uploader,
  };
  try {
    const ai = await askStructured(AIProfile, {
      system:
        "You are a senior video editor. You study a reference video's measured editing statistics and sampled frames (in order) and describe its editing style as concrete, reusable parameters. " +
        "Color values: brightness -0.2..0.2 (0 neutral), contrast 0.8..1.4 (1 neutral), saturation 0.5..1.6 (1 neutral), warmth -1..1 (0 neutral). Punch-in scale 1.05..1.4. " +
        "Look for burned-in captions in the frames to decide caption style and position.",
      content: [...images, { type: "text", text: `Measured stats:\n${JSON.stringify(stats, null, 1)}\n\nDescribe this editing style.` }],
    });
    return {
      profile: {
        ...base,
        summary: ai.summary,
        energy: ai.energy,
        punchIns: ai.punchIns,
        captions: ai.captions,
        transition: ai.transition,
        color: ai.color,
        notes: ai.notes,
      },
      videoType: ai.videoType,
      usedAI: true,
    };
  } catch (e) {
    console.warn("AI style analysis failed, using measured profile:", (e as Error).message);
    return { profile: base, videoType: guessType(base), usedAI: false };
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
