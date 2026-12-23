// The editor's memory: it learns from every reference video and every export the user approves.
import { z } from "zod";
import type { EditDNA, Learnings, Preset, StyleProfile, Timeline } from "../../shared/types.ts";
import { aiEnabled, askStructured } from "./ai.ts";
import { blendDNA, corrections, dnaFromTimeline } from "./editor.ts";
import { db, save } from "./store.ts";

const r1 = (x: number) => Math.round(x * 10) / 10;
const MAX_EXAMPLES = 60;

export function learnings(): Learnings {
  db.learnings ??= { memory: [], examples: [], approvedCount: 0 };
  return db.learnings;
}

/** Everything the editor should follow on every edit: what the user told it first, then what it picked up. */
export const rules = (): string[] => [...(learnings().told ?? []), ...learnings().memory];

/** Keeps something the user wants from now on. Returns the ones that are new. */
export function remember(said: string[]): string[] {
  const L = learnings(), plain = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const have = new Set((L.told ?? []).map(plain));
  const fresh = said.map((t) => t.trim().slice(0, 300)).filter((t) => t && !have.has(plain(t)));
  if (fresh.length) { L.told = [...fresh, ...(L.told ?? [])].slice(0, 40); save(); }
  return fresh;
}

/** The word itself, also as "the Smiths" and "Smith's". */
const wordish = (w: string) => new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(s|['’]s)?(?![\\p{L}\\p{N}])`, "giu");
/** Puts the right spelling in, keeping CAPITALS where they were. */
const respell = (text: string, from: string, to: string) => text.replace(wordish(from), (m, s = "") => (m.length > 1 && m === m.toUpperCase() && m !== m.toLowerCase() ? to.toUpperCase() : /^\p{Lu}/u.test(m) ? to[0].toUpperCase() + to.slice(1) : to) + s);

/** A name the machine heard wrong, fixed everywhere: words on screen, what people say, who is who. Remembered for new clips. Returns how many places changed. */
export function fixSpelling(tl: Timeline, from: string, to: string): number {
  let n = 0;
  const fix = (t: string) => { const x = respell(t, from, to); if (x !== t) n++; return x; };
  for (const cut of [tl, ...db.cuts.map((c) => c.timeline)]) for (const i of cut.tracks.flatMap((t) => t.items)) if (i.type === "text") i.text = fix(i.text);
  for (const m of db.media) {
    for (const w of m.transcript?.words ?? []) w.text = fix(w.text);
    if (m.story) { m.story.people = m.story.people.map(fix); m.story.summary = fix(m.story.summary); }
  }
  const L = learnings();
  L.spelling = [{ from, to }, ...(L.spelling ?? []).filter((x) => x.from.toLowerCase() !== from.toLowerCase() && x.from.toLowerCase() !== to.toLowerCase())].slice(0, 200);
  save();
  return n;
}
/** The user's spellings in a new transcript. */
export function spellWords(words: { text: string }[]) {
  for (const s of learnings().spelling ?? []) for (const w of words) w.text = respell(w.text, s.from, s.to);
}
/** Whether a word turns up in this edit or in anything that is said: tells "Kris not Chris" from "warm not cold". */
export function isKnownWord(tl: Timeline, w: string): boolean {
  const re = wordish(w), has = (t: string) => { re.lastIndex = 0; return re.test(t); };
  return tl.tracks.some((t) => t.items.some((i) => i.type === "text" && has(i.text))) || db.media.some((m) => m.story?.people.some(has) || m.transcript?.words.some((x) => has(x.text)));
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
  const dna = [...ok].reverse().find((e) => e.dna)?.dna;
  if (dna?.notes) rules.push(...dna.notes.slice(0, 3));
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
    ...(p.profile.dna ? { dna: p.profile.dna } : {}),
  });
  const b = p.breakdown;
  await updateMemory(
    `Reference "${p.name}" (${p.videoType}, by ${p.creator}): ${p.profile.summary}\n` +
    (p.profile.dna?.notes?.length ? `Measured cut by cut: ${p.profile.dna.notes.join(" ")}\n` : "") +
    (b ? `Hook: ${b.hook.what} (${b.hook.why})\nPacing: ${b.pacing}\nCaptions: ${b.captions}\nRetention tactics: ${b.retentionTactics.join("; ")}\nWhy it works: ${b.why}` : ""),
  );
  save();
}

/** Called when the user approves a finished export. Also refreshes the "My style" preset. */
export async function learnFromApproved(tl: Timeline, prompts: string[], title: string) {
  const L = learnings();
  const stats = editStats(tl);
  // how the user actually cut it: every split, trim, delete and zoom they made shows up in the final timeline
  const dna = dnaFromTimeline(tl, { media: db.media, multicams: db.multicams });
  const fixed = corrections(tl.autoCut ?? null, dna);
  rememberExample({ at: Date.now(), kind: "approved", title, stats, prompts: prompts.slice(-12), ...(dna ? { dna } : {}) });
  L.approvedCount++;
  await updateMemory(
    `Approved export "${title}": ${JSON.stringify(stats)}\nPrompts the user gave while editing it: ${prompts.slice(-12).map((p) => `"${p}"`).join(", ") || "(none)"}` +
    (dna?.notes?.length ? `\nHow they cut it (measured): ${dna.notes.join(" ")}` : "") +
    (fixed.length ? `\nWhat they changed after the auto edit: ${fixed.join(" ")}` : ""),
  );
  if (!aiEnabled() && fixed.length) L.memory = [...fixed, ...L.memory.filter((m) => !fixed.includes(m))].slice(0, 15);
  updateMyStylePreset(tl);
  save();
  return L;
}

/** A preset that tracks the average of everything the user approved. */
function updateMyStylePreset(tl: Timeline) {
  const ok = learnings().examples.filter((e) => e.kind === "approved");
  const avg = (k: string, d: number) => (ok.length ? ok.reduce((s, e) => s + Number(e.stats[k] ?? d), 0) / ok.length : d);
  // the user's own cutting decisions, newer edits weighing more; references they studied count a little
  const all = learnings().examples.filter((e) => e.dna);
  const dna: EditDNA | undefined = blendDNA(all.map((e, i) => ({ dna: e.dna!, w: (e.kind === "approved" ? 3 : 1) * (1 + i / Math.max(1, all.length)) })));
  const shotAvg = dna?.shotLengths.length ? dna.shotLengths.reduce((s, x) => s + x, 0) / dna.shotLengths.length : 0;
  const shot = Math.max(0.8, r1(shotAvg || avg("avgShotLength", 3)));
  const punch = dna ? dna.zoomShare : avg("punchIns", 0) / Math.max(1, avg("shots", 1));
  const profile: StyleProfile = {
    avgShotLength: shot, cutsPerMinute: r1(60 / shot), shotLengthP50: shot, shotLengthP90: r1(shot * 1.8),
    silenceTrim: { enabled: true, minSilence: shot < 2 ? 0.3 : 0.45, padding: dna ? Math.round(((dna.padBefore + dna.padAfter) / 2) * 100) / 100 : 0.08 },
    punchIns: { enabled: punch > 0.08, scale: dna?.zoomScale ?? 1.18, everyNShots: Math.max(1, Math.round(1 / Math.max(0.1, punch))) },
    color: { ...tl.color },
    aspect: tl.aspect,
    captions: { ...tl.captions },
    transition: "hard-cut",
    energy: shot < 2 ? "high" : shot < 4 ? "medium" : "low",
    summary: `Learned from your ${ok.length} approved edit${ok.length === 1 ? "" : "s"}: a cut every ~${shot}s, ${tl.aspect}, ${tl.captions.style === "none" ? "no captions" : `${tl.captions.style} captions`}.`,
    notes: dna?.notes ?? [],
    ...(dna ? { dna } : {}),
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
    retentionTactics: [...(dna?.notes ?? []), ...learnings().memory.slice(0, 6)], recipe, why: "Built from how you cut the edits you approved: where you split, how much air you leave, your zooms and pace.",
  };
}
