// Built-in presets: editing styles that are proven to hold attention on today's platforms.
// Sources for the numbers in the notes are in docs/builtin-styles.md.
import type { Preset, StyleBreakdown, StyleProfile } from "../../shared/types.ts";
import { db, save } from "./store.ts";

type Def = {
  id: string; name: string; videoType: string;
  /** Creator best known for the look (named for recognition only, no affiliation). */
  creator: string; about: string;
  profile: Omit<StyleProfile, "cutsPerMinute" | "shotLengthP50" | "shotLengthP90" | "notes">;
  b: Pick<StyleBreakdown, "hook" | "captions" | "pacing" | "look" | "retentionTactics" | "recipe" | "why">;
};

const neutral = { brightness: 0, contrast: 1.05, saturation: 1.1, warmth: 0 };

const DEFS: Def[] = [
  {
    id: "builtin-hook-talking-head", name: "Hormozi-style hook short", creator: "Alex Hormozi", about: "The look Alex Hormozi's shorts made famous: open on the boldest line, cut every breath, big word-by-word captions with the key word highlighted, and a zoom change on almost every sentence.", videoType: "short-form",
    profile: { avgShotLength: 1.6, silenceTrim: { enabled: true, minSilence: 0.25, padding: 0.05 }, punchIns: { enabled: true, scale: 1.22, everyNShots: 2 }, color: neutral, aspect: "9:16", captions: { style: "bold-pop", position: "center" }, transition: "hard-cut", energy: "high", summary: "Vertical talking head cut to the bone: every breath removed, a punch-in every other shot, word-by-word bold captions, payoff first." },
    b: {
      hook: { seconds: 2, what: "Opens on the most surprising line, with a bold hook title at the top", why: "Most top clips open with a shock or a direct question, never an intro" },
      captions: "One or two words at a time, white with dark outline, key word highlighted, center-lower, above the app's bottom UI",
      pacing: "A cut or zoom change every 1–2 seconds so attention resets constantly",
      look: "Clean, slightly punchy color, tight framing",
      retentionTactics: ["Lead with the payoff", "Remove every pause and filler", "Alternate punch-in and wide every shot", "Captions on every word", "End on a loop back to the hook"],
      recipe: ["Remove the pauses and make it punchy with punch-in zooms", "Vertical for TikTok with bold captions", "Top center, drop down a short bold hook title for the first 2 seconds with a whoosh"],
      why: "Viewers decide in the first seconds. Leading with the best line, cutting every gap and changing the frame every couple of seconds gives the eye a reason to stay, and captions keep sound-off viewers.",
    },
  },
  {
    id: "builtin-high-retention-youtube", name: "MrBeast-style retention", creator: "MrBeast", about: "MrBeast's formula for long videos: promise the payoff in the first seconds, then change something on screen every couple of seconds (cut, zoom, pop-up text, sound hit) so attention never gets a chance to drop.", videoType: "YouTube",
    profile: { avgShotLength: 2.4, silenceTrim: { enabled: true, minSilence: 0.3, padding: 0.06 }, punchIns: { enabled: true, scale: 1.18, everyNShots: 2 }, color: { brightness: 0.02, contrast: 1.1, saturation: 1.25, warmth: 0.1 }, aspect: "16:9", captions: { style: "subtle", position: "bottom" }, transition: "hard-cut", energy: "high", summary: "Bright, saturated 16:9 with jump cuts every couple of seconds, constant zoom changes, pop-up text and sound hits on every beat." },
    b: {
      hook: { seconds: 5, what: "States the promise of the video in the first line and shows the end result", why: "Sets up a question the viewer needs answered" },
      captions: "Light captions; key numbers and words pop up as big text",
      pacing: "Fast at the start, keeps a change every 2–3 seconds, never more than ~5s on one frame",
      look: "Bright, high saturation, warm",
      retentionTactics: ["Promise the payoff up front", "Pop-up text for numbers", "Sound effect on every visual change", "Reset with a zoom or angle change every few seconds"],
      recipe: ["Remove the pauses and make it punchy with punch-in zooms", "Vibrant, saturated, warm color", "Add a pop sound and a quick white flash on big moments"],
      why: "Constant small changes (zooms, text, sounds) keep re-earning attention through a long video, while the up-front promise gives viewers a reason to wait for the end.",
    },
  },
  {
    id: "builtin-podcast-clip", name: "Viral podcast clip", creator: "podcast clip pages", about: "The vertical clip style podcast clip pages run on: start mid-thought on the most quotable line, cut between speakers, karaoke captions that light up each word.", videoType: "podcast",
    profile: { avgShotLength: 3.5, silenceTrim: { enabled: true, minSilence: 0.5, padding: 0.1 }, punchIns: { enabled: true, scale: 1.12, everyNShots: 3 }, color: { brightness: 0, contrast: 1.05, saturation: 1.05, warmth: 0.15 }, aspect: "9:16", captions: { style: "karaoke", position: "center" }, transition: "hard-cut", energy: "medium", summary: "Vertical podcast moment: starts mid-thought on the strongest line, cuts between speakers, karaoke captions." },
    b: {
      hook: { seconds: 3, what: "Starts on the most controversial or quotable line", why: "Context can come later; the line earns the next 30 seconds" },
      captions: "Karaoke-style, the spoken word lights up, center of frame",
      pacing: "Cut to whoever is speaking; trim long pauses but keep natural rhythm",
      look: "Warm, natural",
      retentionTactics: ["Open on the quote", "Cut on speaker changes", "Karaoke captions", "Title bar naming the topic"],
      recipe: ["Remove only long pauses, keep it natural", "Vertical with karaoke captions", "Top center, fade in a short topic title for the first 3 seconds"],
      why: "A strong quote plus readable captions works with sound off, and speaker cuts give natural visual change without feeling over-edited.",
    },
  },
  {
    id: "builtin-tips-countdown", name: "Ali Abdaal-style numbered tips", creator: "Ali Abdaal", about: "Numbered advice the way Ali Abdaal structures it: a clear count up front, a big #1, #2, #3 badge for each point, tight cuts in between, so viewers always know how far along they are.", videoType: "short-form",
    profile: { avgShotLength: 2.0, silenceTrim: { enabled: true, minSilence: 0.3, padding: 0.06 }, punchIns: { enabled: true, scale: 1.2, everyNShots: 2 }, color: neutral, aspect: "9:16", captions: { style: "bold-pop", position: "center" }, transition: "hard-cut", energy: "high", summary: "Each tip gets a big \"#1, #2…\" badge that drops in with a ding, tight cuts and captions." },
    b: {
      hook: { seconds: 2, what: "\"3 things nobody tells you about…\" with the count on screen", why: "A visible count creates an open loop: viewers stay to finish the list" },
      captions: "Bold word-by-word captions",
      pacing: "Quick, a new beat every 2 seconds",
      look: "Clean",
      retentionTactics: ["Promise a count", "Number badge per item", "Sound cue per item", "Save the best for last"],
      recipe: ["Remove the pauses and make it punchy with punch-in zooms", "Top left, drop down \"#1\", \"#2\"... every time I mention the tip number, slide up at the end of that clip, ding on each", "Vertical for TikTok with bold captions"],
      why: "Counting creates an open loop. People stay to see how many are left, and the badge plus ding marks progress.",
    },
  },
  {
    id: "builtin-day-progress", name: "Ryan Trahan-style day counter", creator: "Ryan Trahan", about: "The day-by-day challenge look Ryan Trahan is known for: a running day counter that speeds up as the montage builds, then a flash and a big hit on the final reveal.", videoType: "short-form",
    profile: { avgShotLength: 1.2, silenceTrim: { enabled: true, minSilence: 0.3, padding: 0.05 }, punchIns: { enabled: false, scale: 1.1, everyNShots: 3 }, color: { brightness: 0.02, contrast: 1.1, saturation: 1.15, warmth: 0.05 }, aspect: "9:16", captions: { style: "none", position: "center" }, transition: "hard-cut", energy: "high", summary: "Transformation montage with a counter that speeds up (day 0 → 100), a white flash and a big ding on the final reveal." },
    b: {
      hook: { seconds: 1, what: "Shows \"DAY 0\" on the before shot", why: "The viewer instantly wants to see day 100" },
      captions: "No captions; the counter is the story",
      pacing: "Accelerating montage, very short shots",
      look: "Punchy, slightly bright",
      retentionTactics: ["Counter as an open loop", "Exponential speed-up", "Flash + sound on the reveal", "Loop back to day 0"],
      recipe: ["Add a counter from day 0 to 100, exponential, top center, flash white at 100 with a louder ding"],
      why: "A visible counter is a progress bar for the story. Speeding it up builds anticipation and the flash lands the payoff.",
    },
  },
  {
    id: "builtin-ugc-product", name: "TikTok Shop UGC ad", creator: "TikTok Shop creators", about: "How the best-selling creator ads on TikTok Shop are cut: a problem hook, handheld and casual, the product in close-up by the middle, reaction captions and a clear call to action.", videoType: "product ad",
    profile: { avgShotLength: 1.5, silenceTrim: { enabled: true, minSilence: 0.3, padding: 0.05 }, punchIns: { enabled: true, scale: 1.25, everyNShots: 2 }, color: { brightness: 0.03, contrast: 1.05, saturation: 1.1, warmth: 0.15 }, aspect: "9:16", captions: { style: "bold-pop", position: "center" }, transition: "hard-cut", energy: "high", summary: "Handheld creator-style ad: problem hook, product close-up by the middle with a shine on it, reaction captions, clear call to action." },
    b: {
      hook: { seconds: 2, what: "Calls out the viewer's problem in text and voice", why: "Self-identification stops the scroll" },
      captions: "Bold captions with reaction words",
      pacing: "Fast, product shown by the halfway point",
      look: "Natural light, warm",
      retentionTactics: ["Problem-first hook", "Product close-up halfway", "Light sweep on the product", "Specific call to action at the end"],
      recipe: ["Remove the pauses and make it punchy with punch-in zooms", "Vertical for TikTok with bold captions", "Top center, pop in a bold hook line for the first 2 seconds with a whoosh"],
      why: "It feels like a friend's recommendation, not an ad. The problem hook selects the right viewer and the shine draws the eye to the product.",
    },
  },
  {
    id: "builtin-micro-story", name: "Zach King-style micro story", creator: "Zach King", about: "Zach King's under-15-second format: a full beginning, middle and twist so short that people watch it twice, with an ending that loops straight back into the start.", videoType: "short-form",
    profile: { avgShotLength: 1.0, silenceTrim: { enabled: true, minSilence: 0.2, padding: 0.04 }, punchIns: { enabled: true, scale: 1.2, everyNShots: 2 }, color: neutral, aspect: "9:16", captions: { style: "bold-pop", position: "center" }, transition: "hard-cut", energy: "high", summary: "A complete beginning-middle-end in under 15 seconds, built to be rewatched and looped." },
    b: {
      hook: { seconds: 1, what: "Starts mid-action", why: "No setup: the story is already moving" },
      captions: "Bold, minimal",
      pacing: "About one second per shot",
      look: "Clean",
      retentionTactics: ["Start mid-action", "Under 15 seconds", "Ending loops into the start"],
      recipe: ["Make it vertical for TikTok, under 15 seconds", "Remove the pauses and make it punchy with punch-in zooms", "Add bold captions"],
      why: "Very short stories get finished and rewatched, and completion and loops are the strongest signals on short-form feeds.",
    },
  },
  {
    id: "builtin-documentary", name: "Johnny Harris-style documentary", creator: "Johnny Harris", about: "The story-led documentary feel Johnny Harris is known for: longer shots, slow push-ins, one warm consistent grade, captions only where they help, tension carried by the story.", videoType: "YouTube",
    profile: { avgShotLength: 5, silenceTrim: { enabled: true, minSilence: 0.8, padding: 0.2 }, punchIns: { enabled: true, scale: 1.08, everyNShots: 4 }, color: { brightness: -0.03, contrast: 1.12, saturation: 0.9, warmth: 0.2 }, aspect: "16:9", captions: { style: "subtle", position: "bottom" }, transition: "crossfade", energy: "low", summary: "Slow, graded, story-led: longer shots, gentle push-ins, one consistent warm grade, captions only where needed." },
    b: {
      hook: { seconds: 8, what: "Cold open on the most dramatic moment, then title", why: "Tension first, context second" },
      captions: "Subtle lower captions",
      pacing: "Longer shots that breathe, quicker during tension",
      look: "Warm filmic grade, lower saturation, higher contrast",
      retentionTactics: ["Cold open", "Slow push-ins for emphasis", "One grade for the whole piece"],
      recipe: ["Remove only long pauses, keep it natural and calm", "Warmer, more cinematic color", "Center, fade in a title for 3 seconds"],
      why: "Story tension and a consistent cinematic look build trust and keep people watching longer pieces.",
    },
  },
  {
    id: "builtin-explainer", name: "Result-first tutorial", creator: "top tutorial channels", about: "The tutorial structure top how-to channels use: show the finished result first, then numbered steps, with zooms on exactly where to click or look and no dead air.", videoType: "tutorial",
    profile: { avgShotLength: 3, silenceTrim: { enabled: true, minSilence: 0.35, padding: 0.07 }, punchIns: { enabled: true, scale: 1.15, everyNShots: 2 }, color: neutral, aspect: "16:9", captions: { style: "subtle", position: "bottom" }, transition: "hard-cut", energy: "medium", summary: "Shows the result first, then steps with on-screen step numbers, zooms on the important part, no dead air." },
    b: {
      hook: { seconds: 4, what: "Shows the finished result first", why: "Proves the tutorial is worth it" },
      captions: "Subtle captions, step titles as text",
      pacing: "Every pause removed; a zoom on each key action",
      look: "Clean, neutral",
      retentionTactics: ["Result first", "Numbered steps", "Zoom on what matters", "No dead air"],
      recipe: ["Remove the pauses and make it punchy with punch-in zooms", "Top left, drop down \"Step 1\", \"Step 2\"... every time I mention a step, ding on each"],
      why: "Showing the result sets the reward, and numbered steps tell viewers exactly how far along they are.",
    },
  },
  {
    id: "builtin-full-podcast", name: "Diary of a CEO-style full episode", creator: "Steven Bartlett", videoType: "podcast",
    about: "The full-length, multicam look The Diary of a CEO is known for: every camera graded to match, cuts timed to whoever is talking, nothing cut from the conversation, only the dead air where recording starts and stops.",
    profile: { mode: "podcast", avgShotLength: 8, silenceTrim: { enabled: false, minSilence: 4, padding: 0.6 }, punchIns: { enabled: false, scale: 1.08, everyNShots: 4 }, color: { brightness: 0, contrast: 1.06, saturation: 1.02, warmth: 0.08 }, aspect: "16:9", captions: { style: "none", position: "bottom" }, transition: "hard-cut", energy: "low", summary: "Full-length podcast: cameras cut to whoever is talking, all angles color matched, only the dead start and end trimmed." },
    b: {
      hook: { seconds: 0, what: "The show starts where the conversation starts; no pre-show talk, no mic checks", why: "Full episodes are watched for the conversation, so the edit stays out of the way" },
      captions: "None on the full episode; save captions for clips",
      pacing: "Set by the conversation: a camera change when someone new takes the floor, a wide shot when people talk over each other, a short cutaway on very long answers",
      look: "One consistent grade with every camera matched to the main angle",
      retentionTactics: ["Cut to the speaker just before they start talking", "Never cut content or context", "Matched color so camera changes feel invisible", "One clean, steady audio source for the whole show"],
      recipe: [],
      why: "Long-form viewers stay for the people and the ideas. Clean audio, invisible camera changes and an edit that never loses context let the conversation carry the video.",
    },
  },
];

function toPreset(d: Def): Preset {
  const p = d.profile;
  return {
    id: d.id, name: d.name, videoType: d.videoType, creator: d.creator, about: d.about,
    source: { kind: "builtin", ref: "trending styles" },
    profile: { ...p, cutsPerMinute: Math.round((60 / p.avgShotLength) * 10) / 10, shotLengthP50: p.avgShotLength, shotLengthP90: Math.round(p.avgShotLength * 18) / 10, notes: [] },
    breakdown: { ...d.b, structure: [], shots: [], textOverlays: [], soundDesign: [] },
    analyzedWithAI: false,
    createdAt: 0,
  };
}

/** Adds the built-in presets, and refreshes them when this list changes. User presets are untouched. */
export function seedBuiltins() {
  for (const d of DEFS) {
    const fresh = toPreset(d);
    const i = db.presets.findIndex((p) => p.id === d.id);
    if (i === -1) db.presets.push(fresh);
    else db.presets[i] = fresh;
  }
  save();
}
