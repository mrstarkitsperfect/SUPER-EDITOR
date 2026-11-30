// Types shared by the Stark Choppa server and web app.

export interface Range {
  start: number;
  end: number;
}

export interface Analysis {
  duration: number;
  /** Timestamps (seconds) where a hard cut / scene change happens. */
  scenes: number[];
  /** Silent stretches (seconds). */
  silences: Range[];
  /** Integrated loudness in LUFS (null when there is no audio). */
  loudness: number | null;
  /** Audio energy envelope, 10 samples per second, normalized 0..1. */
  envelope: number[];
  /** Average luma 0..255, saturation 0..~180, chroma V offset (warmth). */
  brightness: number;
  saturation: number;
  warmth: number;
}

export interface Transcript {
  words: { text: string; start: number; end: number }[];
}

export interface MediaAsset {
  id: string;
  name: string;
  url: string;
  thumb: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  analysis?: Analysis;
  transcript?: Transcript;
  createdAt: number;
}

export type Aspect = "16:9" | "9:16" | "1:1" | "4:5";
export type CaptionStyle = "none" | "subtle" | "bold-pop" | "karaoke";
export type Transition = "hard-cut" | "crossfade" | "whip";
export type Energy = "low" | "medium" | "high";

/** The learned editing style. Every field is something the edit engine can apply. */
export interface StyleProfile {
  /** Average seconds between cuts. */
  avgShotLength: number;
  cutsPerMinute: number;
  shotLengthP50: number;
  shotLengthP90: number;
  silenceTrim: { enabled: boolean; minSilence: number; padding: number };
  punchIns: { enabled: boolean; scale: number; everyNShots: number };
  color: { brightness: number; contrast: number; saturation: number; warmth: number };
  aspect: Aspect;
  captions: { style: CaptionStyle; position: "top" | "center" | "bottom" };
  transition: Transition;
  energy: Energy;
  /** Short human description of the style. */
  summary: string;
  /** Extra notes (b-roll, music, sound effects) the engine can't apply yet. */
  notes: string[];
}

/** What a reference edit did and why, plus a recipe to recreate it on new footage. */
export interface StyleBreakdown {
  hook: { seconds: number; what: string; why: string };
  structure: { start: number; end: number; part: string; what: string }[];
  shots: { start: number; end: number; what: string; technique: string; why: string }[];
  textOverlays: { start: number; text: string; position: string; animation: string; purpose: string }[];
  soundDesign: { time: number; kind: string; why: string }[];
  captions: string;
  pacing: string;
  look: string;
  retentionTactics: string[];
  /** Prompts the editor can run, in order, to recreate the style on the user's footage. */
  recipe: string[];
  /** One-paragraph explanation of why this edit keeps viewers watching. */
  why: string;
}

/** What the editor has learned from references and approved exports. */
export interface Learnings {
  /** Short rules ("Cut every ~1.5s in shorts", "Always ding on numbered tips"). Fed to Claude on every edit. */
  memory: string[];
  examples: { at: number; kind: "reference" | "approved"; title: string; stats: Record<string, number | string>; prompts?: string[] }[];
  approvedCount: number;
}

export interface Preset {
  id: string;
  name: string;
  videoType: string;
  creator: string;
  source: { kind: "url" | "upload" | "manual" | "builtin" | "learned"; ref: string };
  /** Shot-by-shot study of the reference: what was done and why. */
  breakdown?: StyleBreakdown;
  thumb?: string;
  profile: StyleProfile;
  analyzedWithAI: boolean;
  createdAt: number;
}

export interface MulticamAngle {
  assetId: string;
  label: string;
  /** Seconds into the group timeline where this angle's first frame sits. */
  offset: number;
}

export interface MulticamGroup {
  id: string;
  name: string;
  angles: MulticamAngle[];
  duration: number;
  /** How confident the audio sync was for each angle (0..1). */
  syncConfidence: number[];
}

export type TextAnim = "none" | "fade" | "drop-down" | "slide-up" | "pop" | "slide-left";
export type Position =
  | "top-left" | "top-center" | "top-right"
  | "center-left" | "center" | "center-right"
  | "bottom-left" | "bottom-center" | "bottom-right";

interface ItemBase {
  id: string;
  /** Timeline start (seconds). */
  start: number;
  /** Duration on the timeline (seconds). */
  duration: number;
}

/** A piece of source footage (plain asset or a multicam angle). */
export interface ClipItem extends ItemBase {
  type: "clip";
  assetId?: string;
  multicamId?: string;
  angle?: number;
  /** Source in point (asset time, or group time for multicam). */
  srcIn: number;
  zoom: number;
  volume: number;
  transitionIn?: Transition;
}

export interface TextItem extends ItemBase {
  type: "text";
  text: string;
  position: Position;
  size: number; // % of frame height
  color: string;
  bold: boolean;
  animIn: TextAnim;
  animOut: TextAnim;
  /** Optional animated counter: text may contain {n}, replaced by the value. */
  counter?: { from: number; to: number; easing: "linear" | "exponential" | "ease-out" };
  /** "stacked" puts the words in small type above the big number (e.g. DAY / 44). */
  layout?: "inline" | "stacked";
}

/** A box in the frame, 0..1 of width / height. */
export interface Region { x: number; y: number; w: number; h: number; label?: string }

export type EffectKind = "light-sweep" | "glow" | "spotlight" | "shake";

/** A visual effect over the frame, optionally targeting regions (one after another when sequential). */
export interface EffectItem extends ItemBase {
  type: "effect";
  effect: EffectKind;
  regions: Region[];
  sequential: boolean;
  color: string;
  intensity: number; // 0..1
}

export interface FlashItem extends ItemBase {
  type: "flash";
  color: string;
}

export interface SfxItem extends ItemBase {
  type: "sfx";
  sound: string; // id from the built-in SFX library
  volume: number; // 0..2
}

export type TimelineItem = ClipItem | TextItem | FlashItem | SfxItem | EffectItem;

export interface Track {
  id: string; // "V1", "A2"...
  kind: "video" | "audio";
  muted: boolean;
  hidden: boolean;
  items: TimelineItem[];
}

export interface Timeline {
  /** Video tracks V1..Vn (V1 = main cut, higher tracks draw on top) then audio tracks A1..An. */
  tracks: Track[];
  aspect: Aspect;
  color: StyleProfile["color"];
  captions: StyleProfile["captions"];
  /** Caption cues in timeline time, generated from transcripts. */
  captionCues?: { start: number; end: number; text: string }[];
  appliedPresetId?: string;
}

/** Parameters the planner feeds the deterministic edit engine. */
export interface PlanParams {
  targetShotLength: number;
  silenceTrim: StyleProfile["silenceTrim"];
  punchIns: StyleProfile["punchIns"];
  color: StyleProfile["color"];
  aspect: Aspect;
  captions: StyleProfile["captions"];
  transition: Transition;
  /** Max output duration in seconds, or null for no limit. */
  maxDuration: number | null;
  /** For multicam: switch angles on speaker changes. */
  multicamAutoSwitch: boolean;
}

export interface EditResult {
  timeline: Timeline;
  explanation: string[];
  usedAI: boolean;
}

export interface SocialAccount {
  id: string;
  platform: "youtube" | "tiktok" | "instagram" | "x" | "facebook";
  handle: string;
  /** "api" = can auto-post, "reminder" = we notify you and prepare the post. */
  mode: "api" | "reminder";
  connected: boolean;
  createdAt: number;
}

export interface ScheduledPost {
  id: string;
  accountIds: string[];
  title: string;
  caption: string;
  hashtags: string[];
  /** Exported video file (url under /files) */
  videoUrl?: string;
  scheduledAt: number;
  status: "draft" | "scheduled" | "ready" | "posted" | "failed";
  log: string[];
  createdAt: number;
}

export interface ClipSuggestion {
  id: string;
  assetId?: string;
  multicamId?: string;
  start: number;
  end: number;
  score: number;
  title: string;
  reason: string;
}

export interface Job<T = unknown> {
  id: string;
  kind: string;
  status: "running" | "done" | "error";
  progress: number;
  message: string;
  result?: T;
  error?: string;
  /** What it is working on, e.g. the file name. */
  label?: string;
  startedAt?: number;
  endedAt?: number;
}
