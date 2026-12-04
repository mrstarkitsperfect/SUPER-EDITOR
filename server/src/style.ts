// Learn an editing style from a reference video.
import { z } from "zod";
import type Anthropic from "@anthropic-ai/sdk";
import type { Analysis, Aspect, EditDNA, StyleBreakdown, StyleProfile, Transcript } from "../../shared/types.ts";
import { frameJpeg } from "./ffmpeg.ts";
import { studyEdit, type CutStudy } from "./editor.ts";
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

/**
 * The measured cut-by-cut study overrides the rough scene count: it sees jump cuts and punch-ins that a scene
 * detector misses, so pace, pause trimming and zoom habits come from what the editor really did.
 */
export function withDNA(p: StyleProfile, dna: EditDNA | undefined, duration: number): StyleProfile {
  if (!dna || dna.cuts < 3) return p;
  const shots = dna.shotLengths;
  const avg = r1(Math.max(0.4, Math.min(12, duration / (dna.cuts + 1))));
  const cpm = r1((dna.cuts / Math.max(1, duration)) * 60);
  const energy = cpm > 20 ? "high" : cpm > 8 ? "medium" : "low";
  const talky = dna.speechShare > 0.35;
  return {
    ...p,
    avgShotLength: avg, cutsPerMinute: cpm, shotLengthP50: r1(pct(shots, 0.5)), shotLengthP90: r1(pct(shots, 0.9)),
    silenceTrim: talky
      ? { enabled: dna.jumpCutShare > 0.15 || dna.padBefore < 0.3 || p.silenceTrim.enabled, minSilence: dna.padBefore + dna.padAfter < 0.25 ? 0.3 : 0.45, padding: r2((dna.padBefore + dna.padAfter) / 2) }
      : p.silenceTrim,
    punchIns: dna.zoomShare > 0.06
      ? { enabled: true, scale: dna.zoomScale, everyNShots: Math.max(1, Math.round(1 / dna.zoomShare)) }
      : { ...p.punchIns, enabled: false },
    energy,
    summary: `${energy[0].toUpperCase() + energy.slice(1)}-energy ${p.aspect} edit, ${dna.cuts} cuts (one every ${avg}s)${talky ? `, ${Math.round(dna.cutOnPause * 100)}% of them between words` : ", cut to the picture"}${dna.zoomShare > 0.06 ? `, punch-ins on ${Math.round(dna.zoomShare * 100)}% of cuts` : ""}.`,
    notes: [...(dna.notes ?? []), ...p.notes],
    dna,
  };
}

const KIND: Record<string, string> = { "new-shot": "cut to a new shot", jump: "jump cut (same framing)", "zoom-in": "punch-in", "zoom-out": "punch-out", flash: "flash" };
const cutLabel = (c: CutStudy["cuts"][number]) =>
  `${KIND[c.kind] ?? c.kind}${c.scale ? ` ${c.scale}x` : ""}${c.onBeat ? ", on a beat/hit" : ""}${c.between === true ? `, between words (${Math.round((c.tail ?? 0) * 1000)} ms after, ${Math.round((c.lead ?? 0) * 1000)} ms before)` : c.between === false ? ", mid-word" : ""}`;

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
function studyTimes(a: Analysis, cuts: number[], max = 22): { t: number; label: string }[] {
  const hook = [0.1, 0.7, 1.4, 2.2, 3.0].filter((t) => t < a.duration).map((t) => ({ t, label: `hook ${t}s` }));
  const bounds = [0, ...cuts, a.duration];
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

function measuredBreakdown(a: Analysis, base: StyleProfile, hits: number[], study?: CutStudy | null): StyleBreakdown {
  const cutTimes = study?.cuts.length ? study.cuts.map((c) => c.t) : a.scenes;
  const hookCuts = cutTimes.filter((s) => s < 3).length;
  const firstHalf = cutTimes.filter((s) => s < a.duration / 2).length;
  const secondHalf = cutTimes.length - firstHalf;
  const cuts = study?.cuts ?? [];
  return {
    hook: { seconds: 3, what: `${hookCuts} cut${hookCuts === 1 ? "" : "s"} in the first 3 seconds`, why: hookCuts >= 2 ? "Fast visual changes up front stop the scroll." : "Opens on a single shot; the words carry the hook." },
    structure: [],
    shots: cuts.slice(0, 120).map((c, i) => ({
      start: r2(c.t), end: r2(cuts[i + 1]?.t ?? a.duration), what: `Shot ${i + 2}`,
      technique: cutLabel(c),
      why: c.kind === "jump" || c.kind === "zoom-in" || c.kind === "zoom-out" ? "Removes a pause or a stumble while keeping the speaker on screen; the reframe hides the jump." : c.onBeat ? "Lands the cut on the beat so it feels intentional." : "Changes the picture to reset attention.",
    })),
    textOverlays: [],
    soundDesign: hits.slice(0, 20).map((t) => ({ time: t, kind: "audio hit", why: "Loud spike, probably a sound effect or beat drop" })),
    captions: base.captions.style === "none" ? "None detected (measured mode)" : `${base.captions.style}, ${base.captions.position}`,
    pacing: `A cut every ${base.avgShotLength}s on average (${firstHalf} cuts in the first half, ${secondHalf} in the second)${base.dna?.hookShotLength ? `, every ${base.dna.hookShotLength}s in the hook` : ""}.`,
    look: `Saturation ${base.color.saturation}x, warmth ${base.color.warmth}, ${base.aspect}.`,
    retentionTactics: [
      ...(base.dna?.notes ?? []),
      ...(base.silenceTrim.enabled ? ["Pauses trimmed tight"] : []),
      ...(base.punchIns.enabled ? [base.punchIns.everyNShots <= 1 ? "Punch-in or out on almost every cut" : `Punch-in zoom every ${base.punchIns.everyNShots} shots`] : []),
      ...(hits.length > 3 ? [`${hits.length} sound hits`] : []),
    ],
    recipe: [],
    why: "Measured frame by frame: every cut, whether it changed the shot, stayed on the same framing or zoomed, and how it sits against the words and beats. Add a Claude key for a written shot-by-shot study.",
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
  onProgress?.(0.86, "Breaking the edit down cut by cut");
  let study: CutStudy | null = null;
  try { study = await studyEdit(file, a, extras?.transcript?.words); } catch (e) { console.warn("cut study failed:", (e as Error).message); }
  const base = withDNA(heuristicProfile(a, width, height), study?.dna, a.duration);
  const hits = audioHits(a);
  if (!aiEnabled()) return { profile: base, videoType: guessType(base), usedAI: false, breakdown: measuredBreakdown(a, base, hits, study) };

  onProgress?.(0.9, "Studying the edit shot by shot");
  const cutTimes = study?.cuts.length ? study.cuts.map((c) => c.t) : a.scenes;
  const times = studyTimes(a, cutTimes);
  // what the editor did at the quiet cuts: the frame either side of up to 8 jump cuts and punch-ins
  const quiet = (study?.cuts ?? []).filter((c) => c.kind !== "new-shot" && c.kind !== "flash");
  for (const c of pickEven(quiet, 8)) {
    times.push({ t: Math.max(0, r2(c.t - 0.1)), label: `just before cut at ${r2(c.t)}s` }, { t: r2(c.t + 0.05), label: `just after it (measured: ${cutLabel(c)})` });
  }
  const frames = await Promise.all(times.map((x) => frameJpeg(file, x.t, 512).catch(() => Buffer.alloc(0))));
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  frames.forEach((f, i) => {
    if (f.length < 1000) return;
    content.push({ type: "text", text: `Frame at ${times[i].t}s (${times[i].label})` });
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: f.toString("base64") } });
  });

  const bounds = [0, ...cutTimes, a.duration];
  const stats = {
    duration: r1(a.duration), width, height, title: meta.title, uploader: meta.uploader,
    cuts: (study?.cuts ?? []).slice(0, 150).map((c) => `${r2(c.t)}s ${cutLabel(c)}`), avgShotLength: base.avgShotLength, cutsPerMinute: base.cutsPerMinute,
    measuredHabits: base.dna?.notes ?? [],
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
      "Every cut was measured frame by frame (kind of cut, and how it sits against the words). Explain the editor's decisions behind them: why cut there, why a jump cut or punch-in instead of a new shot, how the pace follows the conversation or the visuals. " +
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
      // measured pacing and zoom habits win over the model's guesses when the cut study found them
      profile: { ...base, summary: ai.summary, energy: ai.energy, punchIns: base.dna ? base.punchIns : ai.punchIns, captions: ai.captions, transition: ai.transition, color: ai.color, notes: [...(base.dna?.notes ?? []), ...ai.notes] },
      videoType: ai.videoType,
      usedAI: true,
      breakdown: ai.breakdown,
    };
  } catch (e) {
    console.warn("AI style study failed, using measured profile:", (e as Error).message);
    return { profile: base, videoType: guessType(base), usedAI: false, breakdown: measuredBreakdown(a, base, hits, study) };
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
