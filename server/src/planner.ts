// Prompt box: turn a plain-English editing request into timeline operations.
import { z } from "zod";
import type {
  Aspect, AudioSettings, EditResult, PlanParams, Position, Preset, Region, TextAnim, Timeline, TimelineItem,
} from "../../shared/types.ts";
import { aiEnabled, askStructured } from "./ai.ts";
import {
  applyStyle, buildCaptionCues, ensureTrack, mainTrack, profileToParams, timelineDuration, timelineWords,
  type Ctx, DEFAULT_COLOR,
} from "./engine.ts";
import { sfxDuration, sfxIds, soundGuide } from "./sfx.ts";
import { id } from "./store.ts";

const POSITIONS = ["top-left", "top-center", "top-right", "center-left", "center", "center-right", "bottom-left", "bottom-center", "bottom-right"] as const;
const ANIMS = ["none", "fade", "drop-down", "slide-up", "pop", "slide-left"] as const;

const Op = z.object({
  op: z.enum(["apply_style", "add_text", "add_flash", "add_sfx", "add_effect", "remove_items", "set_aspect", "set_captions", "set_audio"]),
  // apply_style
  presetId: z.string().nullable().describe("apply_style: preset to start from, or null for the timeline's current settings"),
  targetShotLength: z.number().nullable(),
  silenceTrim: z.object({ enabled: z.boolean(), minSilence: z.number(), padding: z.number() }).nullable(),
  punchIns: z.object({ enabled: z.boolean(), scale: z.number(), everyNShots: z.number() }).nullable(),
  color: z.object({ brightness: z.number(), contrast: z.number(), saturation: z.number(), warmth: z.number() }).nullable(),
  maxDuration: z.number().nullable(),
  multicamAutoSwitch: z.boolean().nullable(),
  podcast: z.boolean().nullable().describe("apply_style: true = full-length podcast edit (keep the whole conversation, trim only dead start/end, cut cameras to the speaker)"),
  // set_audio
  audioChannels: z.enum(["stereo", "left", "right", "mono", "swap"]).nullable().describe("left = copy the left channel to both sides (fill right with left); right = fill left with right"),
  gainDb: z.number().nullable().describe("Main audio level change in dB, -20..20 (absolute, replaces the current value)"),
  normalize: z.boolean().nullable(),
  denoise: z.boolean().nullable(),
  voice: z.boolean().nullable().describe("Clean up speech: cut rumble and gently compress"),
  mainAudioAngle: z.number().nullable().describe("Multicam angle index (0-based) to use as the sound for the whole edit, -1 = follow the camera"),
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
  layout: z.enum(["inline", "stacked"]).nullable().describe("stacked = small label above a big number, e.g. DAY over 44"),
  // add_effect
  effect: z.enum(["light-sweep", "glow", "spotlight", "shake"]).nullable(),
  regions: z.array(z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number(), label: z.string() })).nullable()
    .describe("Boxes in the frame, normalized 0..1 (x,y = top-left). In the order the effect should visit them."),
  sequential: z.boolean().nullable().describe("true = visit regions one after another across the duration"),
  effectColor: z.string().nullable(),
  intensity: z.number().nullable().describe("0..1"),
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
  /** Boxes the user drew on the preview (normalized). */
  regions?: Region[];
  /** Earlier requests in this session, oldest first, for follow-ups like "and add a ding". */
  history?: { prompt: string; explanation: string[] }[];
  /** JPEG of the frame under the playhead (or the selected clip), so Claude can see what's on screen. */
  frame?: { jpeg: Buffer; time: number };
  /** What the editor has learned about this user's taste (from references and approved exports). */
  memory?: string[];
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
    audio: tl.audio ?? null,
    multicams: ctx.multicams
      .filter((g) => tl.tracks[0]?.items.some((i) => i.type === "clip" && i.multicamId === g.id))
      .map((g) => ({ name: g.name, mainAudio: g.mainAudio ?? "follows camera", angles: g.angles.map((a, i) => ({ index: i, label: a.label, audioOnly: ctx.media.find((m) => m.id === a.assetId)?.hasVideo === false })) })),
  };
  const presets = input.presets.map((p) => ({ id: p.id, name: p.name, videoType: p.videoType, creator: p.creator, summary: p.profile.summary, recipe: p.breakdown?.recipe?.slice(0, 8), retentionTactics: p.breakdown?.retentionTactics?.slice(0, 6) }));
  const selectedClips = tl.tracks.flatMap((t) => t.items.filter((i) => input.selectedItemIds.includes(i.id)).map((i) => ({ track: t.id, id: i.id, type: i.type, start: i.start, end: i.start + i.duration })));
  const transcript = words.length
    ? words.map((w) => `[${w.start.toFixed(2)}] ${w.text}`).join("\n")
    : "(no transcript available: the footage has not been transcribed)";

  return askStructured(Plan, {
    effort: "medium",
    system: `You are the planning brain of Stark Choppa, a prompt-driven video editor. Convert the user's request into a list of operations on a multi-track timeline.

Tracks: V1 is the main cut (source clips). V2+ draw on top (text, counters, flashes). A1 holds the clip audio; A2+ hold sound effects. Put new items on the track the user names; otherwise text on V2, flashes on V3, sfx on A2.

Operations (fill only the fields an op uses; every other field null):
- apply_style: re-cut V1 using a preset (presetId) and/or overrides (targetShotLength seconds between cuts, silenceTrim, punchIns, color, aspect, captionStyle/captionPosition, maxDuration, multicamAutoSwitch). Use it for pacing, "make it punchy", "remove pauses", "tighten", "in the style of <preset>", "under 60 seconds".
- add_text: animated text overlay. animIn/animOut: drop-down, slide-up, pop, fade, slide-left, none. Counters: text contains {n} and counter {from,to,easing}.
- add_flash: full-frame flash (default white, ~0.25s).
- add_sfx: sound effect. Library, with when each one works:
${soundGuide}
  Use big-ding or volume>=1.6 for "louder".
- add_effect: visual effect on V2+ (default V4). effect: light-sweep (a shine passing across each region), glow (pulsing outline around regions), spotlight (darken everything outside the regions), shake (camera shake, no regions needed). Locate the objects the user names in the attached frame and give their boxes as regions (normalized 0..1, x,y = top-left corner, generous padding), in the order requested ("starting from the bottom" = sort bottom to top). sequential=true when they say "one by one".
- remove_items: delete items by id.
- set_aspect / set_captions.
- set_audio: fix the main (dialogue) audio: audioChannels ("fill right with left" = left, "fill left with right" = right, mono, swap, stereo), gainDb, normalize, denoise, voice cleanup, and for multicam mainAudioAngle (which camera or recorder track supplies the sound; angles are listed in the timeline summary).
- Full-length podcasts: use apply_style with podcast=true. It never cuts content from the middle; it trims only dead air at the start and end and times camera switches to the speaker.

Text layout: use layout "stacked" for counters with a label (DAY 0 to 100 shows a small "DAY" above a big number).

Selection: if the user has items selected ("1 clip selected"), a request without other timing applies to the selected item's time range (start to end).
Follow-ups: the earlier requests are listed; "and add…", "make it louder", "move it" refer to what the last request created.

Timing: use the transcript word timestamps (timeline seconds) to place items "when I say/mention X". "Until the end of the clip it's mentioned in" means until the end of the V1 clip that contains that moment. If no timing is given, start at the playhead. Keep explanations short and concrete.

Presets: when you apply a preset that has a recipe, also carry out its recipe steps (text, sounds, effects, captions), adapted to this footage and its transcript, unless the user asked only for pacing.
${input.memory?.length ? `\nThis user's learned taste (from their references and approved edits). Follow it unless the request says otherwise:\n- ${input.memory.join("\n- ")}` : ""}`,
    content: [
      ...(input.frame && input.frame.jpeg.length > 1000
        ? [
          { type: "text" as const, text: `Current frame (timeline ${input.frame.time.toFixed(2)}s):` },
          { type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data: input.frame.jpeg.toString("base64") } },
        ]
        : []),
      {
        type: "text" as const,
        text: `${(input.history ?? []).length ? `Earlier requests:\n${input.history!.map((h, i) => `${i + 1}. "${h.prompt}" -> ${h.explanation.join(" ")}`).join("\n")}\n\n` : ""}Request: ${input.prompt}

${input.presetId ? `The user picked preset ${input.presetId} in the preset menu.\n` : ""}${input.regions?.length ? `The user drew these boxes on the frame (use them as the regions): ${JSON.stringify(input.regions)}\n` : ""}Selected items: ${JSON.stringify(selectedClips)}

Timeline:
${JSON.stringify(summary)}

Presets:
${JSON.stringify(presets)}

Transcript (timeline time):
${transcript}`,
      },
    ],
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
          mode: op.podcast === true ? "podcast" : op.podcast === false ? "standard" : base.mode,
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
          ...(op.layout ? { layout: op.layout } : {}),
        });
        break;
      }
      case "add_effect": {
        const track = ensureTrack(tl, op.track ?? "V4");
        const sel = selectedRange(tl, input.selectedItemIds);
        track.items.push({
          id: id("it"), type: "effect", effect: op.effect ?? "light-sweep",
          start: op.start ?? sel?.start ?? input.playhead,
          duration: Math.max(0.3, op.duration ?? (sel ? sel.end - sel.start : 2)),
          regions: (op.regions?.length ? op.regions : input.regions ?? []).map(clampRegion),
          sequential: op.sequential ?? true, color: op.effectColor ?? "#ffffff", intensity: op.intensity ?? 0.8,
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
      case "set_audio":
        notes.push(...setAudio(tl, ctx, {
          channels: op.audioChannels ?? undefined, gainDb: op.gainDb ?? undefined, normalize: op.normalize ?? undefined,
          denoise: op.denoise ?? undefined, voice: op.voice ?? undefined, mainAudio: op.mainAudioAngle ?? undefined,
        }));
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

const c01 = (v: number) => Math.max(0, Math.min(1, v));
function clampRegion(r: Region): Region {
  const x = c01(r.x), y = c01(r.y);
  return { x, y, w: Math.max(0.01, Math.min(1 - x, r.w)), h: Math.max(0.01, Math.min(1 - y, r.h)), ...(r.label ? { label: r.label } : {}) };
}
function selectedRange(tl: Timeline, ids: string[]) {
  const items = tl.tracks.flatMap((t) => t.items).filter((i) => ids.includes(i.id));
  if (!items.length) return null;
  return { start: Math.min(...items.map((i) => i.start)), end: Math.max(...items.map((i) => i.start + i.duration)) };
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

export const DEFAULT_AUDIO: AudioSettings = { channels: "stereo", gainDb: 0, normalize: false, denoise: false, voice: false };

const CHANNEL_LABEL = { stereo: "normal stereo", left: "left channel on both sides", right: "right channel on both sides", mono: "both channels mixed to mono", swap: "left and right swapped" };

/** Applies audio changes to the timeline (and the main-audio angle of its multicam groups). */
export function setAudio(tl: Timeline, ctx: Ctx, ch: Partial<AudioSettings> & { mainAudio?: number }): string[] {
  const notes: string[] = [];
  const a = (tl.audio = { ...DEFAULT_AUDIO, ...tl.audio });
  if (ch.channels) { a.channels = ch.channels; notes.push(`Audio: ${CHANNEL_LABEL[ch.channels]}.`); }
  if (ch.gainDb !== undefined) { a.gainDb = Math.max(-20, Math.min(20, ch.gainDb)); notes.push(`Audio level ${a.gainDb >= 0 ? "+" : ""}${a.gainDb} dB.`); }
  if (ch.normalize !== undefined) { a.normalize = ch.normalize; notes.push(ch.normalize ? "Evened out the loudness to podcast level (-16 LUFS)." : "Loudness evening off."); }
  if (ch.denoise !== undefined) { a.denoise = ch.denoise; notes.push(ch.denoise ? "Reduced background hiss and hum." : "Noise reduction off."); }
  if (ch.voice !== undefined) { a.voice = ch.voice; notes.push(ch.voice ? "Voice cleanup on (rumble cut, gentle compression)." : "Voice cleanup off."); }
  if (ch.mainAudio !== undefined) {
    const ids = new Set(mainTrack(tl).items.flatMap((i) => (i.type === "clip" && i.multicamId ? [i.multicamId] : [])));
    for (const g of ctx.multicams.filter((m) => ids.has(m.id))) {
      if (ch.mainAudio < 0) { g.mainAudio = null; notes.push(`${g.name}: sound follows the camera.`); }
      else if (g.angles[ch.mainAudio]) { g.mainAudio = ch.mainAudio; notes.push(`${g.name}: sound from ${g.angles[ch.mainAudio].label} for the whole edit.`); }
    }
  }
  return notes;
}

/** Audio requests in plain words, for the rule-based fallback. */
function audioFromPrompt(p: string): (Partial<AudioSettings> & { mainAudio?: number }) | null {
  const out: Partial<AudioSettings> & { mainAudio?: number } = {};
  if (/fill (the )?left (side |channel )?with (the )?right|right (channel )?(on|to|into) both|copy (the )?right/.test(p)) out.channels = "right";
  else if (/fill (the )?right (side |channel )?with (the )?left|left (channel )?(on|to|into) both|copy (the )?left|only (in|on) the left|audio is (only )?(in|on) the left/.test(p)) out.channels = "left";
  else if (/only (in|on) the right|audio is (only )?(in|on) the right/.test(p)) out.channels = "right";
  else if (/\bmono\b/.test(p)) out.channels = "mono";
  else if (/swap (the )?(left and right|channels|l\/r)/.test(p)) out.channels = "swap";
  if (/normali[sz]e|even out|level (out )?the (audio|volume|sound)|loudness/.test(p)) out.normalize = true;
  if (/denoise|noise|hiss|hum\b|background sound/.test(p)) out.denoise = true;
  if (/clean ?up (the )?(voice|audio|dialogue)|clearer (voice|audio)|voice cleanup|rumble/.test(p)) out.voice = true;
  const cam = p.match(/(?:cam(?:era)?|angle|audio|mic|recorder)\s*(\d)\s*(?:'s)?\s*(?:audio|sound|mic)?/);
  if (cam && /audio|sound|mic|recorder/.test(p) && /use|switch|from|main|change/.test(p)) out.mainAudio = Number(cam[1]) - 1;
  if (/audio follow|sound follow|follow the camera/.test(p)) out.mainAudio = -1;
  if (/(audio|voice|dialogue|sound) (is )?(too )?(quiet|low)|(louder|turn up) (the )?(audio|voice|dialogue)/.test(p)) out.gainDb = 4;
  if (/(audio|voice|dialogue|sound) (is )?too loud|(quieter|turn down) (the )?(audio|voice|dialogue)/.test(p)) out.gainDb = -4;
  return Object.keys(out).length ? out : null;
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

  if (/full (length )?podcast|whole podcast|podcast mode|full episode/.test(p)) { params.mode = "podcast"; params.silenceTrim = { enabled: false, minSilence: 4, padding: 0.6 }; params.punchIns.enabled = false; restyle = true; }
  const audio = audioFromPrompt(p);
  if (audio) explanation.push(...setAudio(tl, ctx, audio));

  if (restyle) {
    explanation.push(...applyStyle(tl, params, ctx));
    if (preset) { tl.appliedPresetId = preset.id; explanation.unshift(`Applied preset "${preset.name}".`); }
  }

  const trackName = (p.match(/\bon (v\d+|a\d+)\b/) ?? [])[1]?.toUpperCase();
  const quoted = input.prompt.match(/["“']([^"”']+)["”']/)?.[1];
  const sound = /louder ding|big ding/.test(p) ? "big-ding" : sfxIds.find((s) => p.includes(s.replace("-", " ")));
  const atSec = p.match(/at (\d+(?:\.\d+)?)\s*s/);
  const sel = selectedRange(tl, input.selectedItemIds);
  const at = atSec ? Number(atSec[1]) : sel?.start ?? input.playhead;
  const span = sel ? Math.max(1, sel.end - sel.start) : 4;

  const counter = p.match(/from (?:day )?(\d+) to (\d+)/);
  if (counter) {
    const t = ensureTrack(tl, trackName?.startsWith("V") ? trackName : "V2");
    const label = /day/.test(p) ? "DAY {n}" : "{n}";
    t.items.push({ id: id("it"), type: "text", start: at, duration: span, text: label, position: /top/.test(p) ? "top-center" : "center", size: 12, color: "#ffffff", bold: true, animIn: "drop-down", animOut: "fade", layout: label.includes("DAY") ? "stacked" : "inline", counter: { from: Number(counter[1]), to: Number(counter[2]), easing: /expon/.test(p) ? "exponential" : "linear" } });
    explanation.push(`Added a ${counter[1]} → ${counter[2]} counter at ${at.toFixed(1)}s.`);
    if (/flash/.test(p)) {
      ensureTrack(tl, "V3").items.push({ id: id("it"), type: "flash", start: at + span - 0.6, duration: 0.25, color: "#ffffff" });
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
  const fx = /light sweep|shine|sweep/.test(p) ? "light-sweep" : /glow|outline|highlight/.test(p) ? "glow" : /spotlight/.test(p) ? "spotlight" : /shake/.test(p) ? "shake" : null;
  if (fx) {
    const regions = (input.regions ?? []).map(clampRegion);
    if (/from the bottom|bottom (one )?first/.test(p)) regions.sort((a, b) => b.y + b.h - (a.y + a.h));
    ensureTrack(tl, trackName?.startsWith("V") ? trackName : "V4").items.push({
      id: id("it"), type: "effect", effect: fx, start: at, duration: sel ? span : 2, regions,
      sequential: true, color: "#ffffff", intensity: 0.8,
    });
    explanation.push(fx === "shake" ? `Added a camera shake at ${at.toFixed(1)}s.`
      : regions.length ? `Added a ${fx} across ${regions.length} region${regions.length > 1 ? "s" : ""}${regions.length > 1 ? ", one by one" : ""}.`
        : `Added a ${fx} over the whole frame. Draw boxes with the region tool (or turn on AI) to target specific objects.`);
  }
  if (sound) {
    const t = ensureTrack(tl, trackName?.startsWith("A") ? trackName : "A2");
    t.items.push({ id: id("it"), type: "sfx", start: counter ? at + span - 0.6 : at, duration: sfxDuration(sound), sound, volume: /loud/.test(p) ? 1.7 : 1 } as TimelineItem);
    explanation.push(`Added a ${sound} sound effect on ${t.id}.`);
  }

  if (!explanation.length) {
    explanation.push("I couldn't map that request without the AI planner. Add an ANTHROPIC_API_KEY to the server for full natural-language editing, or try: \"vertical, remove pauses, punchy\", \"add text 'Tip #1' top left at 3s\", \"counter from day 0 to 100 with a flash and a louder ding\".");
  }
  for (const t of tl.tracks) t.items.sort((a, b) => a.start - b.start);
  if (!mainTrack(tl).items.length) explanation.push("Tip: add clips from the media bin to V1 first.");
  return { timeline: tl, explanation, usedAI: false };
}
