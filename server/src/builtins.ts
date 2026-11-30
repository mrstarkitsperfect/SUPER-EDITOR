// Built-in presets: editing styles that are proven to hold attention on today's platforms.
// Sources for the numbers in the notes are in docs/builtin-styles.md.
import type { Preset, StyleBreakdown, StyleProfile } from "../../shared/types.ts";
import { db, save } from "./store.ts";

type Def = {
  id: string; name: string; videoType: string;
  profile: Omit<StyleProfile, "cutsPerMinute" | "shotLengthP50" | "shotLengthP90" | "notes">;
  b: Pick<StyleBreakdown, "hook" | "captions" | "pacing" | "look" | "retentionTactics" | "recipe" | "why">;
};

const neutral = { brightness: 0, contrast: 1.05, saturation: 1.1, warmth: 0 };

const DEFS: Def[] = [
  {
    id: "builtin-hook-talking-head", name: "Hook-first talking head", videoType: "short-form",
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
    id: "builtin-high-retention-youtube", name: "High-retention YouTube", videoType: "YouTube",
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
    id: "builtin-podcast-clip", name: "Podcast clip", videoType: "podcast",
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
    id: "builtin-tips-countdown", name: "Numbered tips / listicle", videoType: "short-form",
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
    id: "builtin-day-progress", name: "Day 0 → 100 progress", videoType: "short-form",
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
    id: "builtin-ugc-product", name: "UGC product ad", videoType: "product ad",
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
    id: "builtin-micro-story", name: "Micro-story (under 15s)", videoType: "short-form",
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
    id: "builtin-documentary", name: "Documentary / cinematic", videoType: "YouTube",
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
    id: "builtin-explainer", name: "Fast explainer / tutorial", videoType: "tutorial",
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
];

function toPreset(d: Def): Preset {
  const p = d.profile;
  return {
    id: d.id, name: d.name, videoType: d.videoType, creator: "Built-in",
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
