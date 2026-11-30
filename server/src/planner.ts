// Prompt box: turn a plain-English editing request into timeline operations.
import { z } from "zod";
import type {
  Aspect, EditResult, PlanParams, Position, Preset, TextAnim, Timeline, TimelineItem,
} from "../../shared/types.ts";
import { aiEnabled, askStructured } from "./ai.ts";
import {
  applyStyle, buildCaptionCues, ensureTrack, mainTrack, profileToParams, timelineDuration, timelineWords,
  type Ctx, DEFAULT_COLOR,
} from "./engine.ts";
import { sfxDuration, sfxIds } from "./sfx.ts";
import { id } from "./store.ts";

const POSITIONS = ["top-left", "top-center", "top-right", "center-left", "center", "center-right", "bottom-left", "bottom-center", "bottom-right"] as const;
const ANIMS = ["none", "fade", "drop-down", "slide-up", "pop", "slide-left"] as const;

const Op = z.object({
  op: z.enum(["apply_style", "add_text", "add_flash", "add_sfx", "remove_items", "set_aspect", "set_captions"]),
  // apply_style
  presetId: z.string().nullable().describe("apply_style: preset to start from, or null for the timeline's current settings"),
  targetShotLength: z.number().nullable(),
  silenceTrim: z.object({ enabled: z.boolean(), minSilence: z.number(), padding: z.number() }).nullable(),
  punchIns: z.object({ enabled: z.boolean(), scale: z.number(), everyNShots: z.number() }).nullable(),
  color: z.object({ brightness: z.number(), contrast: z.number(), saturation: z.number(), warmth: z.number() }).nullable(),
  maxDuration: z.number().nullable(),
  multicamAutoSwitch: z.boolean().nullable(),
  // shared
  aspect: z.enum(["16:9", "9:16", "1:1", "4:5"]).nullable(),
  captionStyle: z.enum(["none", "subtle", "bold-pop", "karaoke"]).nullable(),
  captionPosition: z.enum(["top", "center", "bottom"]).nullable(),
  track: z.string().nullable().describe("Track id like V2..V8 for text/flash, A2..A6 for sfx"),
  start: z.number().nullable().describe("Timeline seconds"),
  duration: z.number().nullable(),
  // add_text
  text: z.string().nullable().describe("Overlay text. For counters include {n} where the number goes, e.g. 'DAY {n}'"),
  position: z.enum(POSITIONS).nullable(),
  size: z.number().nullable().describe("Text height as % of frame height, 4..20"),
  textColor: z.string().nullable(),
  animIn: z.enum(ANIMS).nullable(),
  animOut: z.enum(ANIMS).nullable(),
  counter: z.object({ from: z.number(), to: z.number(), easing: z.enum(["linear", "exponential", "ease-out"]) }).nullable(),
  // add_flash
  flashColor: z.string().nullable(),
  // add_sfx
  sound: z.string().nullable(),
  volume: z.number().nullable().describe("0..2, 1 = normal, 1.6+ = louder"),
  // remove_items
  itemIds: z.array(z.string()).nullable(),
});
type OpT = z.infer<typeof Op>;

const Plan = z.object({
  ops: z.array(Op),
  explanation: z.array(z.string()).describe("One short line per change, written to the user"),
});

export interface PromptInput {
  prompt: string;
  timeline: Timeline;
  presets: Preset[];
  presetId?: string;
  selectedItemIds: string[];
  playhead: number;
}

export async function runPrompt(input: PromptInput, ctx: Ctx): Promise<EditResult> {
  const tl = structuredClone(input.timeline);
  if (aiEnabled()) {
    try {
      const plan = await planWithClaude(input, tl, ctx);
      const notes = applyOps(tl, plan.ops, input, ctx);
      return { timeline: tl, explanation: [...plan.explanation, ...notes], usedAI: true };
    } catch (e) {
      console.warn("Claude planning failed, falling back:", (e as Error).message);
      const r = heuristic(input, tl, ctx);
      r.explanation.unshift(`AI planner unavailable (${(e as Error).message}); used the built-in rules.`);
      return r;
    }
  }
  return heuristic(input, tl, ctx);
}

async function planWithClaude(input: PromptInput, tl: Timeline, ctx: Ctx) {
  const words = timelineWords(tl, ctx);
  const summary = {
    duration: Math.round(timelineDuration(tl) * 100) / 100,
    playhead: input.playhead,
    aspect: tl.aspect,
    color: tl.color,
    captions: tl.captions,
    tracks: tl.tracks.map((t) => ({
      id: t.id,
      items: t.items.map((i) => ({
        id: i.id, type: i.type, start: i.start, duration: i.duration,
        ...(i.type === "text" ? { text: i.text } : {}),
        ...(i.type === "sfx" ? { sound: i.sound } : {}),
        ...(i.type === "clip" ? { source: i.assetId ? ctx.media.find((m) => m.id === i.assetId)?.name : `multicam angle ${i.angle}` } : {}),
      })),
    })),
    selectedItemIds: input.selectedItemIds,
  };
  const presets = input.presets.map((p) => ({ id: p.id, name: p.name, videoType: p.videoType, creator: p.creator, summary: p.profile.summary }));
  const transcript = words.length
    ? words.map((w) => `[${w.start.toFixed(2)}] ${w.text}`).join("\n")
    : "(no transcript available: the footage has not been transcribed)";

  return askStructured(Plan, {
    effort: "medium",
    system: `You are the planning brain of Stylecut, a prompt-driven video editor. Convert the user's request into a list of operations on a multi-track timeline.

Tracks: V1 is the main cut (source clips). V2+ draw on top (text, counters, flashes). A1 holds the clip audio; A2+ hold sound effects. Put new items on the track the user names; otherwise text on V2, flashes on V3, sfx on A2.

Operations (fill only the fields an op uses; every other field null):
- apply_style: re-cut V1 using a preset (presetId) and/or overrides (targetShotLength seconds between cuts, silenceTrim, punchIns, color, aspect, captionStyle/captionPosition, maxDuration, multicamAutoSwitch). Use it for pacing, "make it punchy", "remove pauses", "tighten", "in the style of <preset>", "under 60 seconds".
- add_text: animated text overlay. animIn/animOut: drop-down, slide-up, pop, fade, slide-left, none. Counters: text contains {n} and counter {from,to,easing}.
- add_flash: full-frame flash (default white, ~0.25s).
- add_sfx: sound effect. Library: ${sfxIds.join(", ")}. Use big-ding or volume>=1.6 for "louder".
- remove_items: delete items by id.
- set_aspect / set_captions.

Timing: use the transcript word timestamps (timeline seconds) to place items "when I say/mention X". "Until the end of the clip it's mentioned in" means until the end of the V1 clip that contains that moment. If no timing is given, start at the playhead. Keep explanations short and concrete.`,
    content: `Request: ${input.prompt}

${input.presetId ? `The user picked preset ${input.presetId} in the preset menu.\n` : ""}Timeline:
${JSON.stringify(summary)}

Presets:
${JSON.stringify(presets)}

Transcript (timeline time):
${transcript}`,
  });
}

function applyOps(tl: Timeline, ops: OpT[], input: PromptInput, ctx: Ctx): string[] {
  const notes: string[] = [];
  for (const op of ops) {
    switch (op.op) {
      case "apply_style": {
        const preset = input.presets.find((p) => p.id === (op.presetId ?? input.presetId));
        const base: PlanParams = preset ? profileToParams(preset.profile) : currentParams(tl);
        const params: PlanParams = {
          ...base,
          targetShotLength: op.targetShotLength ?? base.targetShotLength,
          silenceTrim: op.silenceTrim ?? base.silenceTrim,
          punchIns: op.punchIns ?? base.punchIns,
          color: op.color ?? base.color,
          aspect: op.aspect ?? base.aspect,
          captions: { style: op.captionStyle ?? base.captions.style, position: op.captionPosition ?? base.captions.position },
          maxDuration: op.maxDuration ?? base.maxDuration,
          multicamAutoSwitch: op.multicamAutoSwitch ?? base.multicamAutoSwitch,
        };
        notes.push(...applyStyle(tl, params, ctx));
        if (preset) tl.appliedPresetId = preset.id;
        break;
      }
      case "add_text": {
        const track = ensureTrack(tl, op.track ?? "V2");
        track.items.push({
          id: id("it"), type: "text",
          start: op.start ?? input.playhead, duration: Math.max(0.2, op.duration ?? 2),
          text: op.text ?? "Text", position: (op.position ?? "center") as Position, size: op.size ?? 9,
          color: op.textColor ?? "#ffffff", bold: true,
          animIn: (op.animIn ?? "pop") as TextAnim, animOut: (op.animOut ?? "fade") as TextAnim,
          ...(op.counter ? { counter: op.counter } : {}),
        });
        break;
      }
      case "add_flash": {
        const track = ensureTrack(tl, op.track ?? "V3");
        track.items.push({ id: id("it"), type: "flash", start: op.start ?? input.playhead, duration: op.duration ?? 0.25, color: op.flashColor ?? "#ffffff" });
        break;
      }
      case "add_sfx": {
        const track = ensureTrack(tl, op.track ?? "A2");
        const sound = sfxIds.includes(op.sound ?? "") ? op.sound! : "ding";
        track.items.push({ id: id("it"), type: "sfx", start: op.start ?? input.playhead, duration: sfxDuration(sound), sound, volume: op.volume ?? 1 });
        break;
      }
      case "remove_items": {
        const ids = new Set(op.itemIds ?? []);
        for (const t of tl.tracks) t.items = t.items.filter((i) => !ids.has(i.id));
        break;
      }
      case "set_aspect":
        if (op.aspect) tl.aspect = op.aspect;
        break;
      case "set_captions":
        tl.captions = { style: op.captionStyle ?? tl.captions.style, position: op.captionPosition ?? tl.captions.position };
        buildCaptionCues(tl, ctx);
        break;
    }
  }
  for (const t of tl.tracks) t.items.sort((a, b) => a.start - b.start);
  return notes;
}

function currentParams(tl: Timeline): PlanParams {
  return {
    targetShotLength: 0,
    silenceTrim: { enabled: false, minSilence: 0.5, padding: 0.1 },
    punchIns: { enabled: false, scale: 1.15, everyNShots: 3 },
    color: tl.color ?? { ...DEFAULT_COLOR },
    aspect: tl.aspect,
    captions: tl.captions,
    transition: "hard-cut",
    maxDuration: null,
    multicamAutoSwitch: true,
  };
}

// ---------- rule-based fallback (no API key) ----------

function heuristic(input: PromptInput, tl: Timeline, ctx: Ctx): EditResult {
  const p = input.prompt.toLowerCase();
  const explanation: string[] = [];
  const preset =
    input.presets.find((x) => x.id === input.presetId) ??
    input.presets.find((x) => p.includes(x.name.toLowerCase()) || (x.creator && p.includes(x.creator.toLowerCase())));
  const params: PlanParams = preset ? profileToParams(preset.profile) : currentParams(tl);
  let restyle = !!preset;

  const aspect: Aspect | null = /vertical|tiktok|reels?|shorts|9:16/.test(p) ? "9:16" : /square|1:1/.test(p) ? "1:1" : /horizontal|landscape|youtube|16:9/.test(p) ? "16:9" : null;
  if (aspect) { params.aspect = aspect; restyle = true; }
  if (/silence|pause|tight|jump ?cut|dead air/.test(p)) { params.silenceTrim = { enabled: true, minSilence: 0.4, padding: 0.08 }; restyle = true; }
  if (/keep (the )?pauses|no silence/.test(p)) { params.silenceTrim.enabled = false; restyle = true; }
  if (/punchy|fast|faster|energetic|hype/.test(p)) { params.targetShotLength = Math.max(1, (params.targetShotLength || 4) * 0.6); params.punchIns = { enabled: true, scale: 1.2, everyNShots: 2 }; restyle = true; }
  if (/slow|cinematic|calm/.test(p)) { params.targetShotLength = (params.targetShotLength || 4) * 1.6; restyle = true; }
  if (/zoom|punch/.test(p) && !/no zoom/.test(p)) { params.punchIns = { enabled: true, scale: 1.2, everyNShots: 2 }; restyle = true; }
  if (/no zoom/.test(p)) { params.punchIns.enabled = false; restyle = true; }
  if (/caption|subtitle/.test(p)) { params.captions = { style: /karaoke/.test(p) ? "karaoke" : "bold-pop", position: params.aspect === "9:16" ? "center" : "bottom" }; restyle = true; }
  if (/warm/.test(p)) { params.color = { ...params.color, warmth: 0.5 }; restyle = true; }
  if (/cool|cold/.test(p)) { params.color = { ...params.color, warmth: -0.5 }; restyle = true; }
  if (/vibrant|pop|saturated/.test(p)) { params.color = { ...params.color, saturation: 1.3, contrast: 1.1 }; restyle = true; }
  if (/moody|dark/.test(p)) { params.color = { ...params.color, brightness: -0.06, saturation: 0.8, contrast: 1.15 }; restyle = true; }
  const max = p.match(/(?:under|max(?:imum)?|less than|within)\s*(\d+)\s*(s|sec|seconds|m|min|minutes)\b/);
  if (max) { params.maxDuration = Number(max[1]) * (max[2].startsWith("m") ? 60 : 1); restyle = true; }

  if (restyle) {
    explanation.push(...applyStyle(tl, params, ctx));
    if (preset) { tl.appliedPresetId = preset.id; explanation.unshift(`Applied preset "${preset.name}".`); }
  }

  const trackName = (p.match(/\bon (v\d+|a\d+)\b/) ?? [])[1]?.toUpperCase();
  const quoted = input.prompt.match(/["“']([^"”']+)["”']/)?.[1];
  const sound = /louder ding|big ding/.test(p) ? "big-ding" : sfxIds.find((s) => p.includes(s.replace("-", " ")));
  const atSec = p.match(/at (\d+(?:\.\d+)?)\s*s/);
  const at = atSec ? Number(atSec[1]) : input.playhead;

  const counter = p.match(/from (?:day )?(\d+) to (\d+)/);
  if (counter) {
    const t = ensureTrack(tl, trackName?.startsWith("V") ? trackName : "V2");
    const label = /day/.test(p) ? "DAY {n}" : "{n}";
    t.items.push({ id: id("it"), type: "text", start: at, duration: 4, text: label, position: /top/.test(p) ? "top-center" : "center", size: 12, color: "#ffffff", bold: true, animIn: "drop-down", animOut: "fade", counter: { from: Number(counter[1]), to: Number(counter[2]), easing: /expon/.test(p) ? "exponential" : "linear" } });
    explanation.push(`Added a ${counter[1]} → ${counter[2]} counter at ${at.toFixed(1)}s.`);
    if (/flash/.test(p)) {
      ensureTrack(tl, "V3").items.push({ id: id("it"), type: "flash", start: at + 4, duration: 0.25, color: "#ffffff" });
      explanation.push("Added a white flash when it hits the end.");
    }
  } else if (quoted) {
    const t = ensureTrack(tl, trackName?.startsWith("V") ? trackName : "V2");
    const pos = POSITIONS.find((x) => p.includes(x.replace("-", " "))) ?? (/top/.test(p) ? "top-center" : /bottom/.test(p) ? "bottom-center" : "center");
    t.items.push({ id: id("it"), type: "text", start: at, duration: 2.5, text: quoted, position: pos, size: 9, color: "#ffffff", bold: true, animIn: /drop/.test(p) ? "drop-down" : "pop", animOut: /slide/.test(p) ? "slide-up" : "fade" });
    explanation.push(`Added text "${quoted}" at ${at.toFixed(1)}s on ${t.id}.`);
  } else if (/flash/.test(p)) {
    ensureTrack(tl, "V3").items.push({ id: id("it"), type: "flash", start: at, duration: 0.25, color: "#ffffff" });
    explanation.push(`Added a white flash at ${at.toFixed(1)}s.`);
  }
  if (sound) {
    const t = ensureTrack(tl, trackName?.startsWith("A") ? trackName : "A2");
    t.items.push({ id: id("it"), type: "sfx", start: counter ? at + 4 : at, duration: sfxDuration(sound), sound, volume: /loud/.test(p) ? 1.7 : 1 } as TimelineItem);
    explanation.push(`Added a ${sound} sound effect on ${t.id}.`);
  }

  if (!explanation.length) {
    explanation.push("I couldn't map that request without the AI planner. Add an ANTHROPIC_API_KEY to the server for full natural-language editing, or try: \"vertical, remove pauses, punchy\", \"add text 'Tip #1' top left at 3s\", \"counter from day 0 to 100 with a flash and a louder ding\".");
  }
  for (const t of tl.tracks) t.items.sort((a, b) => a.start - b.start);
  if (!mainTrack(tl).items.length) explanation.push("Tip: add clips from the media bin to V1 first.");
  return { timeline: tl, explanation, usedAI: false };
}
