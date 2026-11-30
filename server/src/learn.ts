// The editor's memory: it learns from every reference video and every export the user approves.
import { z } from "zod";
import type { Learnings, Preset, StyleProfile, Timeline } from "../../shared/types.ts";
import { aiEnabled, askStructured } from "./ai.ts";
import { db, save } from "./store.ts";

const r1 = (x: number) => Math.round(x * 10) / 10;
const MAX_EXAMPLES = 60;

export function learnings(): Learnings {
  db.learnings ??= { memory: [], examples: [], approvedCount: 0 };
  return db.learnings;
}

/** Measurable facts about a finished edit. */
export function editStats(tl: Timeline): Record<string, number | string> {
  const items = tl.tracks.flatMap((t) => t.items);
  const clips = (tl.tracks.find((t) => t.id === "V1")?.items ?? []).filter((i) => i.type === "clip");
  const duration = Math.max(0, ...items.map((i) => i.start + i.duration));
  const sounds: Record<string, number> = {};
  for (const i of items) if (i.type === "sfx") sounds[i.sound] = (sounds[i.sound] ?? 0) + 1;
  const effects = items.filter((i) => i.type === "effect").map((i) => (i.type === "effect" ? i.effect : ""));
  const texts = items.filter((i) => i.type === "text");
  return {
    duration: r1(duration),
    aspect: tl.aspect,
    shots: clips.length,
    avgShotLength: r1(clips.length ? clips.reduce((s, c) => s + c.duration, 0) / clips.length : 0),
    punchIns: clips.filter((c) => c.type === "clip" && c.zoom > 1.05).length,
    textOverlays: texts.length,
    counters: texts.filter((t) => t.type === "text" && t.counter).length,
    textAnimations: [...new Set(texts.map((t) => (t.type === "text" ? t.animIn : "")))].join(",") || "none",
    flashes: items.filter((i) => i.type === "flash").length,
    soundEffects: Object.entries(sounds).map(([k, v]) => `${k}x${v}`).join(",") || "none",
    effects: effects.join(",") || "none",
    captions: tl.captions.style,
    saturation: tl.color.saturation,
    warmth: tl.color.warmth,
  };
}

function rememberExample(e: Learnings["examples"][number]) {
  const L = learnings();
  L.examples.push(e);
  if (L.examples.length > MAX_EXAMPLES) L.examples.splice(0, L.examples.length - MAX_EXAMPLES);
}

/** Rules that hold across approved edits, without AI. */
function measuredMemory(L: Learnings): string[] {
  const ok = L.examples.filter((e) => e.kind === "approved");
  if (!ok.length) return L.memory;
  const avg = (k: string) => r1(ok.reduce((s, e) => s + Number(e.stats[k] ?? 0), 0) / ok.length);
  const mode = (k: string) => {
    const c: Record<string, number> = {};
    for (const e of ok) c[String(e.stats[k])] = (c[String(e.stats[k])] ?? 0) + 1;
    return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0];
  };
  const rules = [
    `Approved edits cut every ~${avg("avgShotLength")}s on average.`,
    `Usual format: ${mode("aspect")}; usual captions: ${mode("captions")}.`,
  ];
  if (avg("punchIns") >= 1) rules.push(`Uses punch-in zooms (~${avg("punchIns")} per video).`);
  if (avg("textOverlays") >= 1) rules.push(`Adds animated text (~${avg("textOverlays")} per video).`);
  if (ok.some((e) => e.stats.soundEffects !== "none")) rules.push(`Likes sound effects: ${mode("soundEffects")}.`);
  if (avg("flashes") >= 0.5) rules.push("Uses white flashes on big moments.");
  return rules;
}

const Memory = z.object({
  memory: z.array(z.string()).describe("At most 15 short, concrete, reusable editing rules for this user, most important first"),
});

async function updateMemory(newFacts: string) {
  const L = learnings();
  if (!aiEnabled()) { L.memory = measuredMemory(L); return; }
  try {
    const r = await askStructured(Memory, {
      effort: "low",
      system:
        "You keep a short memory of a video creator's editing taste for an AI video editor. Merge the new evidence into the existing rules. " +
        "Keep rules concrete (numbers, positions, sounds, caption looks, hook tactics). Drop rules the evidence contradicts. Approved exports outweigh references.",
      content: `Existing rules:\n${L.memory.map((m) => `- ${m}`).join("\n") || "(none yet)"}\n\nNew evidence:\n${newFacts}`,
    });
    L.memory = r.memory.slice(0, 15);
  } catch (e) {
    console.warn("memory update failed:", (e as Error).message);
    L.memory = measuredMemory(L);
  }
}

/** Called after a reference is studied. */
export async function learnFromReference(p: Preset) {
  rememberExample({
    at: Date.now(), kind: "reference", title: p.name,
    stats: { avgShotLength: p.profile.avgShotLength, cutsPerMinute: p.profile.cutsPerMinute, aspect: p.profile.aspect, captions: p.profile.captions.style, energy: p.profile.energy, videoType: p.videoType },
  });
  const b = p.breakdown;
  await updateMemory(
    `Reference "${p.name}" (${p.videoType}, by ${p.creator}): ${p.profile.summary}\n` +
    (b ? `Hook: ${b.hook.what} (${b.hook.why})\nPacing: ${b.pacing}\nCaptions: ${b.captions}\nRetention tactics: ${b.retentionTactics.join("; ")}\nWhy it works: ${b.why}` : ""),
  );
  save();
}

/** Called when the user approves a finished export. Also refreshes the "My style" preset. */
export async function learnFromApproved(tl: Timeline, prompts: string[], title: string) {
  const L = learnings();
  const stats = editStats(tl);
  rememberExample({ at: Date.now(), kind: "approved", title, stats, prompts: prompts.slice(-12) });
  L.approvedCount++;
  await updateMemory(`Approved export "${title}": ${JSON.stringify(stats)}\nPrompts the user gave while editing it: ${prompts.slice(-12).map((p) => `"${p}"`).join(", ") || "(none)"}`);
  updateMyStylePreset(tl);
  save();
  return L;
}

/** A preset that tracks the average of everything the user approved. */
function updateMyStylePreset(tl: Timeline) {
  const ok = learnings().examples.filter((e) => e.kind === "approved");
  const avg = (k: string, d: number) => (ok.length ? ok.reduce((s, e) => s + Number(e.stats[k] ?? d), 0) / ok.length : d);
  const shot = Math.max(0.8, r1(avg("avgShotLength", 3)));
  const punch = avg("punchIns", 0) / Math.max(1, avg("shots", 1));
  const profile: StyleProfile = {
    avgShotLength: shot, cutsPerMinute: r1(60 / shot), shotLengthP50: shot, shotLengthP90: r1(shot * 1.8),
    silenceTrim: { enabled: true, minSilence: shot < 2 ? 0.3 : 0.45, padding: 0.08 },
    punchIns: { enabled: punch > 0.1, scale: 1.18, everyNShots: Math.max(1, Math.round(1 / Math.max(0.1, punch))) },
    color: { ...tl.color },
    aspect: tl.aspect,
    captions: { ...tl.captions },
    transition: "hard-cut",
    energy: shot < 2 ? "high" : shot < 4 ? "medium" : "low",
    summary: `Learned from your ${ok.length} approved edit${ok.length === 1 ? "" : "s"}: a cut every ~${shot}s, ${tl.aspect}, ${tl.captions.style === "none" ? "no captions" : `${tl.captions.style} captions`}.`,
    notes: [],
  };
  const recipe = learnings().memory.slice(0, 6);
  let p = db.presets.find((x) => x.source.kind === "learned");
  if (!p) {
    p = { id: "preset_mystyle", name: "My style", videoType: "learned", creator: "Me", source: { kind: "learned", ref: "approved exports" }, profile, analyzedWithAI: aiEnabled(), createdAt: Date.now() };
    db.presets.push(p);
  }
  p.profile = profile;
  p.breakdown = {
    hook: { seconds: 3, what: "Your usual opening", why: "Learned from approved edits" },
    structure: [], shots: [], textOverlays: [], soundDesign: [],
    captions: tl.captions.style, pacing: `~${shot}s per shot`, look: `saturation ${tl.color.saturation}, warmth ${tl.color.warmth}`,
    retentionTactics: learnings().memory.slice(0, 6), recipe, why: "Built from the edits you approved.",
  };
}
