// Prompt box: turn a plain-English editing request into timeline operations.
import { z } from "zod";
import type {
  Aspect, AudioSettings, EditResult, PlanParams, Position, Preset, Region, TextAnim, Timeline, TimelineItem,
  MediaAsset,
} from "../../shared/types.ts";
import { aiEnabled, askStructured, isLocal } from "./ai.ts";
import {
  applyStyle, buildCaptionCues, ensureTrack, mainTrack, profileToParams, timelineDuration, timelineWords,
  type Ctx, DEFAULT_COLOR,
} from "./engine.ts";
import { HAND_OPS, cutRange, handEdit, type HandEdit, removeItems } from "./handedits.ts";
import { isKnownWord, remember } from "./learn.ts";
import { findMeme, isMeme, memeGuide } from "./memes.ts";
import { SOUNDTRACKS, sfxDuration, sfxIds, soundGuide } from "./sfx.ts";
import { SONGS, songFor } from "./songs.ts";
import { actOutBest } from "./moments.ts";
import { actOut, plainAgain, sceneHere } from "./scene.ts";
import { speedOf } from "../../shared/frame.ts";
import { timeMap } from "../../shared/overlays.ts";
import { id } from "./store.ts";

const POSITIONS = ["top-left", "top-center", "top-right", "center-left", "center", "center-right", "bottom-left", "bottom-center", "bottom-right"] as const;
const ANIMS = ["none", "fade", "drop-down", "slide-up", "pop", "slide-left"] as const;

const Op = z.object({
  op: z.enum(["apply_style", "add_text", "add_flash", "add_sfx", "add_effect", "remove_items", "set_aspect", "set_captions", "set_audio", "act_out", "plain_again", ...HAND_OPS]),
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
  // hand edits
  itemId: z.string().nullable().describe("The item this changes, by id"),
  otherId: z.string().nullable().describe("move_item, insert_clip: the shot to put it next to. swap_items: the other one"),
  before: z.boolean().nullable().describe("With otherId: true = in front of it, false = after it"),
  end: z.number().nullable().describe("trim, cut_range, add_music: timeline seconds where it stops"),
  source: z.string().nullable().describe("insert_clip, replace_clip: id of the file from the footage list. add_music: id of a song file or a built-in track"),
  srcIn: z.number().nullable().describe("Seconds into the file to start from"),
  srcOut: z.number().nullable().describe("insert_clip: seconds into the file to stop at"),
  speed: z.number().nullable().describe("1 = normal, 0.5 = half speed slow motion, 2 = double speed"),
  zoom: z.number().nullable().describe("1 = whole picture, 1.2 = a bit closer"),
  fit: z.enum(["fill", "blur"]).nullable().describe("How a wide shot sits in a tall frame: fill = cropped, blur = all of it over a blurred copy"),
  fadeIn: z.number().nullable(),
  fadeOut: z.number().nullable(),
  // memes, looks
  look: z.enum(["plain", "name-tag", "family", "chapter", "glam", "meme"]).nullable().describe("add_text, edit_text: a dressed-up look. name-tag = reality show lower third (line 1 name, line 2 who they are); family = big gold family or team name (line 1 THE, line 2 the name, line 3 their tagline); chapter = section title (line 1 small, line 2 title, line 3 one sentence); glam = glossy celebrity reality show, elegant with no plates (two lines: name, who they are; three lines: small line, scene title, one sentence); meme = white letters with a black edge"),
  cutaway: z.boolean().nullable().describe("insert_meme: true = shown over the picture while the talking goes on; false = full screen between two shots"),
  // remove_items
  itemIds: z.array(z.string()).nullable(),
});
type OpT = z.infer<typeof Op>;

/**
 * What Claude answers with. The API allows at most 16 fields that can be null in one schema (Claude 5.5 and earlier)
 * and an operation has far more, so each operation lists only the fields it uses, as name and JSON value, and is checked here.
 */
const FIELDS = Object.keys(Op.shape).filter((k) => k !== "op") as [string, ...string[]];
const Plan = z.object({
  ops: z.array(z.object({
    op: Op.shape.op,
    fields: z.array(z.object({ name: z.enum(FIELDS), value: z.string().describe('The value as JSON: 2.5, true, "text in quotes", ["a","b"], {"x":0.1,"y":0.2}') })).describe("Only the fields this operation uses"),
  })),
  explanation: z.array(z.string()).describe("One short line per change, written to the user"),
  remember: z.array(z.string()).describe("Rules to follow in every later edit, only when the user says so (always, never, from now on, I told you, I hate it when…) or corrects the same kind of thing again. One short sentence each. Usually empty."),
  cannot: z.string().describe("If some part of the request can't be done with these operations: say which part, and the closest thing you did instead. Otherwise empty."),
});

/** The fields and what goes in them, for the instructions. */
const fieldGuide = FIELDS.map((k) => {
  const s = z.toJSONSchema(Op.shape[k as keyof typeof Op.shape]) as { description?: string; anyOf?: Record<string, unknown>[] };
  const kind = JSON.stringify(s.anyOf?.find((x) => x.type !== "null") ?? s, (key, v) => (key === "additionalProperties" || key === "required" || key === "$schema" || key === "description" ? undefined : v));
  return `${k}: ${kind}${s.description ? ` ${s.description}` : ""}`;
}).join("\n");

const NO_FIELDS = Object.fromEntries(FIELDS.map((k) => [k, null]));
/** Puts an operation together from its fields. One with a value of the wrong kind loses only that field. */
function readOp(raw: z.infer<typeof Plan>["ops"][number]): OpT {
  const op: Record<string, unknown> = { ...NO_FIELDS, op: raw.op };
  for (const f of raw.fields) {
    let v: unknown;
    try { v = JSON.parse(f.value); } catch { v = f.value; } // plain words without quotes
    const ok = Op.shape[f.name as keyof typeof Op.shape]?.safeParse(v);
    if (ok?.success) op[f.name] = ok.data;
    else if (Op.shape[f.name as keyof typeof Op.shape]?.safeParse(String(f.value)).success) op[f.name] = f.value; // a title like 2026
    else console.warn(`plan: ${raw.op}.${f.name} = ${f.value} ignored`);
  }
  return op as OpT;
}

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
  /** Tells how far a long step is. */
  tell?: (p: number, m: string) => void;
  /** What the editor has learned about this user's taste (from references and approved exports). */
  memory?: string[];
}

export async function runPrompt(input: PromptInput, ctx: Ctx): Promise<EditResult> {
  const tl = structuredClone(input.timeline);
  if (aiEnabled()) {
    // short, plain requests ("mute this", "make the second clip slower") don't need the free AI: the built-in parser is exact and instant
    if (isLocal() && !input.presetId && input.prompt.split(/\s+/).length <= 14) {
      const done = structuredClone(tl), told = await spokenEdit(input, done, ctx).catch(() => null);
      if (told) { if (done.captions.style !== "none") buildCaptionCues(done, ctx); return { timeline: done, explanation: told, usedAI: false }; }
    }
    try {
      const plan = await planWithClaude(input, tl, ctx);
      const notes = await applyOps(tl, plan.ops.map(readOp), input, ctx);
      // the free AI likes to make a rule out of everything: only when the words really ask for one
      const lasting = !isLocal() || /\b(always|never|every time|from now on|remember|stop (?:using|doing|adding|putting)|i (?:hate|told you)|don'?t ever|in the future|next time)\b/i.test(input.prompt);
      const kept = lasting ? remember(plan.remember) : [];
      return { timeline: tl, explanation: [...plan.explanation, ...notes, ...(plan.cannot ? [plan.cannot] : []), ...kept.map((k) => `I'll remember this from now on: ${k}`)], usedAI: true };
    } catch (e) {
      console.warn("Claude planning failed, falling back:", (e as Error).message);
      const r = await heuristic(input, structuredClone(input.timeline), ctx);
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
        ...(i.type === "audio" ? { song: ctx.media.find((m) => m.id === i.assetId)?.name, volume: i.volume } : {}),
        ...(i.type === "clip" ? {
          source: i.assetId ? ctx.media.find((m) => m.id === i.assetId)?.name : `multicam angle ${i.angle}`, srcIn: i.srcIn,
          ...(i.assetId && t.id === "V1" ? { shows: ctx.media.find((m) => m.id === i.assetId)?.story?.summary?.slice(0, 120) } : {}),
          ...(speedOf(i) !== 1 ? { speed: speedOf(i) } : {}), ...(i.zoom !== 1 ? { zoom: i.zoom } : {}), ...(i.volume !== 1 ? { volume: i.volume } : {}),
        } : {}),
      })),
    })),
    selectedItemIds: input.selectedItemIds,
    audio: tl.audio ?? null,
    multicams: ctx.multicams
      .filter((g) => tl.tracks[0]?.items.some((i) => i.type === "clip" && i.multicamId === g.id))
      .map((g) => ({ name: g.name, mainAudio: g.mainAudio ?? "follows camera", angles: g.angles.map((a, i) => ({ index: i, label: a.label, audioOnly: ctx.media.find((m) => m.id === a.assetId)?.hasVideo === false })) })),
  };
  // what could be put in: every file, with what is known about it
  // the free AI reads less at once: the clips that share words with the request come first, then as many as fit
  const asked = new Set(input.prompt.toLowerCase().match(/[\p{L}\d]{4,}/gu) ?? []), near = (m: MediaAsset) => `${m.name} ${m.story?.summary ?? ""} ${m.story?.people.join(" ") ?? ""}`.toLowerCase().split(/[^\p{L}\d]+/u).filter((w) => asked.has(w)).length;
  const files = ctx.media.filter((m) => !m.builtIn && !isMeme(m));
  const footage = (isLocal() ? [...files].sort((a, b) => near(b) - near(a)).slice(0, 60) : files.slice(0, 400)).map((m) => ({
    id: m.id, name: m.name, seconds: Math.round(m.duration * 10) / 10, kind: m.photo ? "photo" : m.hasVideo === false ? "sound" : m.story?.kind ?? "video",
    ...(m.story ? { shows: m.story.summary.slice(0, 140), people: m.story.people, moments: m.story.moments.slice(0, 3) } : {}),
  }));
  const presets = input.presets.map((p) => ({ id: p.id, name: p.name, videoType: p.videoType, creator: p.creator, summary: p.profile.summary, recipe: p.breakdown?.recipe?.slice(0, 8), retentionTactics: p.breakdown?.retentionTactics?.slice(0, 6) }));
  const selectedClips = tl.tracks.flatMap((t) => t.items.filter((i) => input.selectedItemIds.includes(i.id)).map((i) => ({ track: t.id, id: i.id, type: i.type, start: i.start, end: i.start + i.duration })));
  const transcript = words.length
    ? words.map((w) => `[${w.start.toFixed(2)}] ${w.text}`).join("\n")
    : "(no transcript available: the footage has not been transcribed)";

  return askStructured(Plan, {
    effort: "medium",
    system: `You are the planning brain of Stark Choppa, a prompt-driven video editor. Convert the user's request into a list of operations on a multi-track timeline.

Use common sense. The user says what they want in a few words and expects you to fill in the rest the way most people would want it: a change to one name tag that clearly applies to all of them goes on all of them, words stay on the picture and off faces, music dips under talking, nothing is left half done. When a request can be read two ways, take the reading that leaves the user less to fix, and say in the explanation what you took it to mean. Do what was asked and what it needs, never extra changes they would have to undo.

Tracks: V1 is the main cut (source clips). V2+ draw on top (text, counters, flashes). A1 holds the clip audio; A2+ hold sound effects. Put new items on the track the user names; otherwise text on V2, flashes on V3, sfx on A2.

Operations (list only the fields an op uses):
- apply_style: re-cut V1 using a preset (presetId) and/or overrides (targetShotLength seconds between cuts, silenceTrim, punchIns, color, aspect, captionStyle/captionPosition, maxDuration, multicamAutoSwitch). Use it for pacing, "make it punchy", "remove pauses", "tighten", "in the style of <preset>", "under 60 seconds".
- add_text: animated text overlay. animIn/animOut: drop-down, slide-up, pop, fade, slide-left, none. Counters: text contains {n} and counter {from,to,easing}.
- add_flash: full-frame flash (default white, ~0.25s).
- add_sfx: sound effect. Library, with when each one works:
${soundGuide}
  Use big-ding or volume>=1.6 for "louder".
- add_effect: visual effect on V2+ (default V4). effect: light-sweep (a shine passing across each region), glow (pulsing outline around regions), spotlight (darken everything outside the regions), shake (camera shake, no regions needed). Locate the objects the user names in the attached frame and give their boxes as regions (normalized 0..1, x,y = top-left corner, generous padding), in the order requested ("starting from the bottom" = sort bottom to top). sequential=true when they say "one by one".
- remove_items: delete items by id.
- set_aspect / set_captions.
- Hand edits, for anything about particular shots. They work on every item, and titles, sounds and music follow their shots by themselves, so never re-place those after moving a shot:
  - split (start, itemId if not on V1), cut_range (start, end: takes that part out and closes the gap), trim (itemId, new start and/or end in timeline seconds; earlier or later than now shows more of the file), remove_items (a shot's titles and sounds go with it).
  - move_item (itemId, then otherId + before, or start), swap_items (itemId, otherId), duplicate_item (itemId).
  - insert_clip (source, srcIn, srcOut or duration, then otherId + before, or start), replace_clip (itemId, source, srcIn): pick the file from the footage list by what it shows.
  - set_clip (itemId; speed, zoom, volume, fit, fadeIn, fadeOut, color): slow motion, closer, quieter, muted (volume 0), fades, or a look for one shot. Also volume and fades of a sound or music item.
  - edit_text (itemId; text, look, position, size, textColor, animIn, animOut, start, duration): change words or a look that is already there instead of adding a second text.
  - add_music (source, start, end, volume 0..2 where 0.5 is a bed under talking). Pick a song for what is happening in that part; one song carries a whole activity, and it changes only where the activity or the mood does. To swap a song, remove the old item first. Built-in songs: ${[...SONGS, ...SOUNDTRACKS].map((s) => `${s.id} (${s.about})`).join("; ")}. The user's own songs are in the footage list as kind "sound".

People often talk to the editor instead of typing: requests can ramble, repeat, correct themselves or name things loosely ("the part where they come up the stairs", "that first family"). Work out what they want done, do all of it, in one go, and don't ask back. Find shots by what they show, by what is said in them, and by what is selected or under the playhead. If they describe a result ("this drags", "I'm confused here", "make it funnier"), decide which edits get there, and make them. If they give a reason, fix the cause everywhere it occurs, not only the example.
All times you give refer to the timeline as listed below, before any of your changes. Operations run in order.
  - insert_meme (source: a meme id or the feeling it should have, start, duration 1.2 to 2.5, cutaway, text "top line\\nbottom line" or one bottom line or none). Pick the one that says what everyone is thinking at that moment; a cutaway over the line keeps the flow best. Memes: 
${memeGuide()}
  - fix_spelling (source: the wrong spelling, text: the right one): a name or word spelled wrong. Changes it everywhere: on screen, in captions, in what people say, and in later clips. Once for each wrong form that appears.
  - act_out (start, end; text: what the user asked for in a few words, or leave it out): turns a part where someone talks into a wild scene in which everything they say really happens around them. For "be creative", "go crazy with it", "act it out", "make it look amazing", "give me another idea". Choose whole sentences, 5 to 20 seconds. plain_again (start): takes such a scene off again.
  - match_levels: every voice equally loud from clip to clip. Use it for "match the levels", "some clips are too quiet".
- set_audio: fix the main (dialogue) audio: audioChannels ("fill right with left" = left, "fill left with right" = right, mono, swap, stereo), gainDb, normalize, denoise, voice cleanup, and for multicam mainAudioAngle (which camera or recorder track supplies the sound; angles are listed in the timeline summary).
- Full-length podcasts: use apply_style with podcast=true. It never cuts content from the middle; it trims only dead air at the start and end and times camera switches to the speaker.

Fields, with the kind of value each takes:
${fieldGuide}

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

Footage in the project:
${JSON.stringify(footage)}

Presets:
${JSON.stringify(presets)}

Transcript (timeline time):
${transcript}`,
      },
    ],
  });
}

async function applyOps(tl: Timeline, ops: OpT[], input: PromptInput, ctx: Ctx): Promise<string[]> {
  const notes: string[] = [];
  // times in the plan are from before any of its changes: follow them to where those moments are now
  const first = structuredClone(mainTrack(tl).items);
  let restyled = false;
  for (const raw of ops) {
    const now = restyled ? null : timeMap(first, mainTrack(tl).items);
    const op = now ? { ...raw, start: raw.start == null ? null : now(raw.start), end: raw.end == null ? null : now(raw.end) } : raw;
    if ((HAND_OPS as readonly string[]).includes(op.op)) {
      const wrong = await handEdit(tl, op as HandEdit, ctx);
      // a half-finished step next to steps that worked is the model's slip, nothing the user can answer
      if (wrong && !(ops.length > 1 && /^(?:Tell me where|I need a start)/.test(wrong))) notes.push(wrong);
      continue;
    }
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
        restyled = true;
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
          ...(op.look && op.look !== "plain" ? { look: op.look } : {}),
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
        removeItems(tl, op.itemIds ?? (op.itemId ? [op.itemId] : []));
        break;
      }
      case "set_aspect":
        if (op.aspect) tl.aspect = op.aspect;
        break;
      case "act_out": {
        const a = op.start ?? 0, b = op.end ?? a + (op.duration ?? 15);
        try { notes.push((await actOut(tl, a, Math.min(b, a + 40, timelineDuration(tl)), ctx, input.tell ?? (() => {}), { wish: op.text ?? undefined })).says); } catch (e) { notes.push((e as Error).message); }
        break;
      }
      case "plain_again": { const s = sceneHere(tl, ctx, op.start ?? input.playhead); if (s) plainAgain(tl, s, ctx); else notes.push("There is no scene to take off there."); break; }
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
  if (tl.captions.style !== "none") buildCaptionCues(tl, ctx);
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

const SPOKEN: Record<string, number> = { half: 0.5, a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50 };
/** "1:20", "80 seconds", "2 minutes", "a minute 20" as seconds. */
function seconds(t: string): number | null {
  const s = t.replace(/\b([a-z]+)\b/g, (w) => (w in SPOKEN ? String(SPOKEN[w]) : w));
  const clock = s.match(/(\d+):(\d{2})/);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  const m = s.match(/(\d+(?:\.\d+)?)\s*(?:m\b|min)/), sec = s.match(/(\d+(?:\.\d+)?)\s*(?:s\b|sec|$)/);
  return m || sec ? (m ? Number(m[1]) * 60 : 0) + (sec ? Number(sec[1]) : 0) : null;
}

const ORDER = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
/** The everyday hand edits, understood without AI: what to do to the shot that is selected or under the playhead. */
async function spokenEdit(input: PromptInput, tl: Timeline, ctx: Ctx): Promise<string[] | null> {
  const p = input.prompt.toLowerCase().replace(/[.!?]+$/, "").trim(), v1 = mainTrack(tl).items, lasting = /^(?:please )?(?:remember|from now on|always|never)\b/.test(p);
  // "the last shot", "the second clip", "the song in the last scene": that one, wherever the playhead is
  const named = lasting ? null : p.match(new RegExp(`\\b(?:the |my )?(${ORDER.join("|")}|last|final|opening|closing) (?:shot|clip|scene|part|video)\\b`));
  if (named && v1.length) {
    const n = /last|final|closing/.test(named[1]) ? v1.length - 1 : named[1] === "opening" ? 0 : ORDER.indexOf(named[1]);
    if (!v1[n]) return [`There are only ${v1.length} shots in this edit.`];
    // a place next to it ("put a meme after the third shot") starts there; anything else is about the shot itself
    input = { ...input, selectedItemIds: [v1[n].id], playhead: v1[n].start + 0.01 };
  }
  // a place only someone who knows the footage can find ("the first confessional", "the part where they cook"): not a job for rules
  else if (!lasting && aiEnabled() && /\b(?:confessional|interview|the (?:part|bit|moment|scene|clip|shot|one) (?:where|when|with|of|about|they|he|she|we)\b|when (?:he|she|they|we|i|someone)\b)/.test(p)) return null;
  const rule = /^(?:please )?(?:remember|from now on|always|never)\b/.test(p);
  if (rule) return remember([input.prompt.trim().replace(/^(?:please )?(?:remember(?: that| to)?|from now on),? /i, "")]).map((k) => `I'll remember this from now on: ${k}`).concat("It counts for the next edits.").slice(0, 2);
  const k = Math.max(v1.findIndex((i) => input.selectedItemIds.includes(i.id)), v1.findIndex((i) => input.playhead >= i.start && input.playhead < i.start + i.duration && !input.selectedItemIds.length));
  const it = v1[k], say = async (e: HandEdit, done: string) => [(await handEdit(tl, e, ctx)) ?? done];

  // "it's Kris, not Chris", "change Smyth to Smith": a word that is really in there, spelled wrong
  const said = input.prompt.trim().replace(/[.!?]+$/, ""), W = "[\"“']?([\\p{L}'’-]{2,})[\"”']?";
  const isnt = said.match(new RegExp(`${W},?\\s+(?:and )?not\\s+${W}(?:\\s|$)`, "iu")), to = said.match(new RegExp(`\\b(?:change|rename|replace|fix|correct)\\s+(?:the (?:name|word|spelling)(?: of)? )?${W}\\s+(?:to|with|into)\\s+${W}(?: everywhere)?$`, "iu"));
  const spell = isnt ? { from: isnt[2], to: isnt[1] } : to ? { from: to[1], to: to[2] } : null;
  if (spell && !/^(this|that|it|the|shot|clip|music|song)$/i.test(spell.from) && isKnownWord(tl, spell.from)) return say({ op: "fix_spelling", source: spell.from, text: spell.to }, `Changed "${spell.from}" to "${spell.to}" everywhere. New clips will be spelled that way too.`);
  if (/\b(match|balance|equal|even|same)\b.*\b(levels?|volumes?|audio|sound|loudness)\b|\b(levels?|volumes?|audio|sound)\b.*\b(match|matched|equal|even|the same)\b/.test(p)) {
    if (tl.audio) tl.audio.normalize = true;
    return say({ op: "match_levels" }, "Matched the sound from clip to clip, so every voice plays equally loud.");
  }
  if (/\bmemes?\b/.test(p) && /\b(?:remove|delete|lose|get rid of|no more|without|take (?:out|off|away)|take .* (?:out|off|away))\b/.test(p)) {
    const all = tl.tracks.flatMap((t) => t.items).filter((i) => ((i.type === "clip" || i.type === "audio") && ctx.media.some((m) => m.id === i.assetId && isMeme(m))) || (i.type === "text" && i.look === "meme"));
    const some = /\b(?:this|that)\b/.test(p) ? all.filter((i) => input.selectedItemIds.includes(i.id) || (input.playhead >= i.start - 0.3 && input.playhead < i.start + i.duration + 0.3)) : all;
    if (!some.length) return [all.length ? "There is no meme here." : "There are no memes in this edit."];
    removeItems(tl, some.map((i) => i.id));
    return [some.length < all.length ? "Took that meme out." : "Took the memes out."];
  }
  if (/\bmemes?\b/.test(p)) {
    const words = input.prompt.match(/["“]([^"”]+)["”]/)?.[1] ?? input.prompt.match(/\b(?:that says|saying|with the words)\s+(.+)$/i)?.[1];
    const which = p.replace(/["“][^"”]*["”]|\b(?:that says|saying|with the words)\b.*$/g, " ");
    const mid = findMeme(which);
    if (!mid) return ["Which meme? Name one or the feeling, like \"add a confused meme here\" or \"this is fine meme\". The Memes button shows them all."];
    const over = /\b(over|while|cut ?away|during|on top)\b/.test(p), sel = selectedRange(tl, input.selectedItemIds);
    return say({ op: "insert_meme", source: mid, start: over ? sel?.start ?? input.playhead : sel?.end ?? input.playhead, cutaway: over, text: words }, over ? "Put the meme over the picture; the sound goes on underneath." : "Dropped the meme in.");
  }

  // scenes that act out what is said
  const there = sceneHere(tl, ctx, input.selectedItemIds.length ? (selectedRange(tl, input.selectedItemIds)?.start ?? input.playhead) + 0.02 : input.playhead);
  if (there && /\b(?:back to (?:plain|normal|the original)|plain again|undo the scene|(?:take|turn) (?:off|out) the (?:scene|effects?)|(?:remove|delete|lose) the (?:scene|effects?)|(?:take|turn) the (?:scene|effects?) off)\b/.test(p)) { plainAgain(tl, there, ctx); return ["Took the scene off. The plain shots are back."]; }
  if (!there && /^(?:go )?back to (?:plain|normal)|^plain again/.test(p)) return ["There is no acted-out scene at this spot. Click on the one you want plain, then ask again."];
  if (/\b(?:act (?:(?:this|it|that|everything) )?out|go (?:crazy|wild|all out|nuts)|(?:more |really |super |be )creative|bring (?:this|it|that) to life|(?:another|different|new) idea|make (?:this|it|that|the edit|everything) (?:\w+ )?(?:creative|unique|crazy|insane|wild|amazing))\b/.test(p)) {
    const sel = selectedRange(tl, input.selectedItemIds), tell = input.tell ?? (() => {}), wish = p.split(" ").length > 6 ? input.prompt : undefined;
    if (sel || there) {
      const r = sel ?? { start: there!.start, end: there!.start + there!.duration };
      if (r.end - r.start > 40) return ["That is a long part. Pick 40 seconds or less, or ask without selecting anything and I choose the best moments."];
      return [(await actOut(tl, r.start, r.end, ctx, tell, { wish })).says];
    }
    const ideas = await actOutBest(tl, ctx, tell, { wish });
    return ideas.length ? ideas.map((i) => `Acted out: ${i}`) : ["I found nobody talking to the camera to build it around. Select a part where someone talks and ask again."];
  }

  const part = p.match(/(?:cut|take|remove|delete|lose|get rid of)(?: out)?(?: everything| the part| the bit| it)? (?:from|between) (.+?) (?:to|and|through|until) (.+?)(?: out)?$/);
  if (part) {
    const b = seconds(part[2]), a = seconds(part[1]) ?? (/start|beginning/.test(part[1]) ? 0 : null);
    if (a != null && b != null && b > a) return [cutRange(tl, a, b) ? `Took out ${a} to ${b} seconds and closed the gap.` : "There is nothing between those two times."];
  }
  const ends = p.match(/^(?:cut|take|remove|trim|lose)(?: off)? the (first|last) (.+)$/);
  if (ends && seconds(ends[2]) != null) {
    const n = seconds(ends[2])!, all = v1.reduce((e, i) => Math.max(e, i.start + i.duration), 0);
    return [cutRange(tl, ends[1] === "first" ? 0 : all - n, ends[1] === "first" ? n : all) ? `Took off the ${ends[1]} ${n} seconds.` : "There is nothing there."];
  }
  // the song that plays at the playhead, with the parts it was split into; every song when asked for all of it
  const songs = tl.tracks.flatMap((t) => t.items).filter((i) => i.type === "audio" && ctx.media.find((m) => m.id === i.assetId)?.hasVideo === false);
  const here = songs.find((i) => input.selectedItemIds.includes(i.id)) ?? songs.find((i) => input.playhead >= i.start && input.playhead < i.start + i.duration);
  const about = /\b(?:music|songs?|track|beat)\b/.test(p);
  if (about && /\b(?:remove|delete|lose|get rid of|no|without|take (?:out|off)|take .* (?:out|off))\b/.test(p)) {
    const gone = /\b(?:this|that|here)\b/.test(p) && here ? songs.filter((i) => i.type === "audio" && here.type === "audio" && i.assetId === here.assetId) : songs;
    if (!gone.length) return ["There is no music in this edit."];
    removeItems(tl, gone.map((i) => i.id));
    return [gone.length < songs.length ? "Took that song out." : "Took the music out."];
  }
  const music = /\b(?:add|put|play|lay)\b.*\b(?:music|song|track|beat)\b/.test(p);
  const swap = about && /\b(?:change|swap|replace|switch|different|another|new)\b/.test(p);
  // two songs at once is never what anyone means by "add some party music"
  if ((swap || music) && here?.type === "audio") {
    const old = songs.filter((i) => i.type === "audio" && i.assetId === here.assetId), from = Math.min(...old.map((i) => i.start)), to = Math.max(...old.map((i) => i.start + i.duration));
    const used = new Set(songs.map((i) => (i.type === "audio" ? i.assetId.replace(/^music_/, "") : "")));
    const own = ctx.media.find((m) => m.hasVideo === false && !m.builtIn && p.includes(m.name.toLowerCase().replace(/\.[a-z0-9]+$/, "")));
    const next = own ?? SONGS.find((s) => p.includes(s.name.toLowerCase())) ?? SONGS.find((s) => s.id === songFor(p, used, true))!;
    const wrong = await handEdit(tl, { op: "add_music", source: next.id, start: from, end: to }, ctx);
    if (wrong) return [wrong];
    removeItems(tl, old.map((i) => i.id));
    return [`Changed the song here to "${next.name}".`];
  }
  if (swap || music) {
    const own = ctx.media.filter((m) => m.hasVideo === false && !m.builtIn);
    const named = own.find((m) => p.includes(m.name.toLowerCase().replace(/\.[a-z0-9]+$/, "")));
    const built = [...SONGS, ...SOUNDTRACKS].find((s) => p.includes(s.name.toLowerCase().replace(/ \(.*/, ""))) ?? SONGS.find((s) => s.id === songFor(p, new Set(), true))!;
    const sel = selectedRange(tl, input.selectedItemIds), song = named ?? own[0];
    return say({ op: "add_music", source: song?.id ?? built.id, start: sel?.start ?? (/here/.test(p) ? input.playhead : 0), end: sel?.end }, `Put "${song?.name ?? built.name}" under ${sel ? "the selected part" : "the edit"}. It dips when people talk.`);
  }
  if (!it) return null;
  const one = /\b(?:this|that|it|the) ?(?:clip|shot|part|one|video)?\b/.test(p) || input.selectedItemIds.length > 0;
  const whole = /\b(everything|whole|entire|all|edit|movie|pac(?:e|ing))\b/.test(p);
  if (one && !whole) {
    const times = p.match(/(\d+(?:\.\d+)?)\s*(?:x\b|times)/), pct = p.match(/(\d+)\s*(?:%|percent)/);
    const zoom = /\bzoom(?:ed)? out\b/.test(p) ? 1 : /\bzoom|\bcloser\b|\bpunch in\b/.test(p) ? (/little|bit|slight/.test(p) ? 1.12 : /lot|way|really|much/.test(p) ? 1.5 : 1.25) : null, also = zoom == null ? {} : { zoom }, too = zoom == null ? "" : zoom === 1 ? " and zoomed out" : " and zoomed in";
    if (/slow[- ]?mo|slow (?:this|that|it|the)|slower|half speed/.test(p)) return say({ op: "set_clip", itemId: it.id, speed: pct ? Number(pct[1]) / 100 : 0.5, ...also }, `Slowed this shot down${too}.`);
    if (/normal speed|regular speed/.test(p)) return say({ op: "set_clip", itemId: it.id, speed: 1 }, "Back to normal speed.");
    if (/speed (?:this|that|it|the)|speed up|faster|double speed/.test(p)) return say({ op: "set_clip", itemId: it.id, speed: times ? Number(times[1]) : 2, ...also }, `Sped this shot up${too}.`);
    if (zoom != null && named) return say({ op: "set_clip", itemId: it.id, zoom }, zoom === 1 ? "Zoomed out on this shot." : "Zoomed in on this shot.");
    if (/\bswap\b|\bswitch\b/.test(p) && /next|previous|before|after/.test(p)) {
      const o = v1[/next|after/.test(p) ? k + 1 : k - 1];
      return o ? say({ op: "swap_items", itemId: it.id, otherId: o.id }, "Swapped the two shots.") : ["There is no shot there to swap with."];
    }
    if (/\b(?:move|put|bring|send)\b/.test(p)) {
      const to = p.match(/\b(?:to|at) (?!the )(.+)$/), t = to ? seconds(to[1]) : null;
      if (/(?:the )?(?:start|beginning|front|very top)\b/.test(p)) return k === 0 ? ["That shot is already at the start."] : say({ op: "move_item", itemId: it.id, otherId: v1[0].id, before: true }, "Moved this shot to the start.");
      if (/\bthe end\b/.test(p)) return k === v1.length - 1 ? ["That shot is already at the end."] : say({ op: "move_item", itemId: it.id, otherId: v1[v1.length - 1].id, before: false }, "Moved this shot to the end.");
      if (/\b(?:earlier|before the (?:previous|last)|back one|up one)\b/.test(p) && v1[k - 1]) return say({ op: "move_item", itemId: it.id, otherId: v1[k - 1].id, before: true }, "Moved this shot one earlier.");
      if (/\b(?:later|after the next|forward one|down one)\b/.test(p) && v1[k + 1]) return say({ op: "move_item", itemId: it.id, otherId: v1[k + 1].id, before: false }, "Moved this shot one later.");
      if (t != null) return say({ op: "move_item", itemId: it.id, start: t }, `Moved this shot to ${t} seconds.`);
    }
    if (/\bfade\b/.test(p)) return say({ op: "set_clip", itemId: it.id, ...(/\bout\b|to black/.test(p) ? { fadeOut: 1 } : { fadeIn: 1 }) }, /\bout\b|to black/.test(p) ? "This shot fades to black." : "This shot fades in.");
    const swap = p.match(/\b(?:replace|change|swap)\b.*\bwith (.+)$/);
    if (swap) return say({ op: "replace_clip", itemId: it.id, source: swap[1] }, "Replaced this shot.");
    const long = p.match(/\b(?:make|cut|trim|keep)\b.*?\b(?:to |only )?((?:\d+(?:\.\d+)?|[a-z]+) (?:s|sec|seconds?))(?: long)?$/), n = long ? seconds(long[1]) : null;
    if (n) return say({ op: "trim", itemId: it.id, duration: n }, `This shot is ${n} seconds now.`);
  }
  const insert = p.match(/^(?:add|insert|put in|drop in) (?:the )?(?:clip |video |photo )(.+?)(?: here)?$/);
  if (insert) return say({ op: "insert_clip", source: insert[1], start: input.playhead }, "Put it in here.");
  return null;
}

async function heuristic(input: PromptInput, tl: Timeline, ctx: Ctx): Promise<EditResult> {
  const p = input.prompt.toLowerCase();
  const byHand = input.presetId ? null : await spokenEdit(input, tl, ctx);
  if (byHand) {
    if (tl.captions.style !== "none") buildCaptionCues(tl, ctx);
    return { timeline: tl, explanation: byHand, usedAI: false };
  }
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
    explanation.push("I couldn't work that one out without the AI. Start the free AI (Ollama) on this computer and ask again, or try: \"vertical, remove pauses, punchy\", \"add text 'Tip #1' top left at 3s\", \"counter from day 0 to 100 with a flash and a louder ding\".");
  }
  for (const t of tl.tracks) t.items.sort((a, b) => a.start - b.start);
  if (!mainTrack(tl).items.length) explanation.push("Tip: add clips from the media bin to V1 first.");
  return { timeline: tl, explanation, usedAI: false };
}
