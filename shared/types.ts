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
  /** Voice-band levels in dBFS: background noise, typical speech, and the share of clipped samples. */
  audio?: { floorDb: number; speechDb: number; clipping: number };
  /** How much the picture moves (0 = locked off, 10+ = busy handheld), from its key frames. */
  motion?: number;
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
  /** false for audio-only files (a recorder or mic track). Missing means true. */
  hasVideo?: boolean;
  /** What recorded it (make/model or encoder + picture format), to group files from the same camera. */
  device?: string;
  /** When it was filmed (seconds since epoch), and where that came from: the camera, the file name, or only the file's date. */
  recordedAt?: number;
  recordedFrom?: "camera" | "name" | "file";
  /** Folder the original sits in, e.g. one folder per person's phone. */
  folder?: string;
  /** Filmed in HDR (iPhone / Android HDR video): converted to normal color for previews and exports. */
  hdr?: "hlg" | "pq";
  /** Recorded with standard-definition colour (some phones and older cameras): converted on export. */
  sdMatrix?: boolean;
  /** Video codec and pixel format from ffprobe (e.g. hevc / yuv422p10le). */
  codec?: string;
  pixFmt?: string;
  /** Loudness of each side of the sound (dBFS RMS), measured when a fill suggestion was needed. */
  channelLevels?: { channels: number; left: number; right: number };
  /** Light H.264 copy the editor plays when the browser can't show the original (exports use the original). */
  preview?: string;
  /** Which way of turning HDR into normal colour the preview was made with; an older one is made again. */
  hdrLook?: number;
  /** A picture shown as a still clip: where the photo itself is on disk. */
  photo?: string;
  /** Music that came with the editor. */
  builtIn?: boolean;
  /** Somebody looked: one person talks to the camera in it (they can be cut out), or it shows something else. */
  alone?: boolean;
  /** Filmed sideways and turned upright here: degrees clockwise. */
  turned?: number;
  /** Linked file: the original stays where it is on disk and nothing is copied. */
  srcPath?: string;
  /** Set when the copy in the project was shrunk to a lightweight version to save space. */
  shrunk?: { fromBytes: number; toBytes: number; at: number };
  analysis?: Analysis;
  transcript?: Transcript;
  /** A meme or reaction picture: dropped in for a joke, never treated as footage. */
  meme?: boolean;
  /** What this clip is, worked out for story edits. */
  story?: ClipStory;
  /** A piece of an edit that acts out what is said, with everything needed to change it or take it off again. */
  design?: Design;
  createdAt: number;
}

/** What is behind the person while a beat lasts. */
export type StageWorld = "room" | "footage" | "photo" | "wall" | "empty" | "color" | "dark" | "numbers";
/** What happens to the person or the room. */
export type StageAct = "none" | "delete" | "copies" | "shrink" | "grow" | "shake" | "flip" | "slices" | "vanish" | "bend" | "freeze";
/** What else is there. */
export type StageThing = "none" | "one" | "big" | "tiny" | "giant" | "rain" | "orbit" | "pile" | "less" | "list" | "count" | "meter" | "versus" | "phone" | "stamp" | "board";
/** How the object moves. */
export type StageMotion = "drop" | "rise" | "cross" | "bounce" | "swing" | "swell" | "wither" | "chase" | "hat" | "spin" | "hit" | "peek";
/** The handwriting of one edit: drawn anew every time, so two edits never look alike, not even of the same clip. */
export interface StageHand {
  seed: number;
  font: "loud" | "heavy" | "serif" | "tall";
  /** How big words are dressed, how they arrive, how one place turns into the next, and what a flat colour is filled with. */
  words: "solid" | "outline" | "echo" | "tilt" | "bars" | "steps";
  enter: "rise" | "slam" | "slide" | "letters" | "drop" | "flicker";
  cut: "wipe" | "circle" | "strips" | "push" | "blocks" | "tear" | "zoom";
  pattern: "rays" | "dots" | "stripes" | "grid" | "waves" | "rings";
  edge: string;
  palette: string[];
}
/** One thing that happens on a word, and lasts until the next one. */
export interface StageBeat {
  start: number; end: number;
  /** The words it happens on, as they are said. */
  on: string;
  world: StageWorld; act: StageAct; thing: StageThing;
  /** An emoji for the object, "" for none. */
  object: string;
  motion?: StageMotion;
  /** Big words on screen, and where. */
  words: string; where: "behind" | "front";
  voice: "loud" | "heavy" | "serif" | "tall";
  /** Blocks of a pile, points of a list ("x " in front: crossed out), the two sides of a versus, lines of a board. */
  items: string[];
  from: number; to: number;
  color: string;
  /** The place shown: a stretch of the user's own footage, or a free photo (a file on disk) and what it shows. */
  clip?: { assetId: string; at: number };
  photo?: { file: string; about: string; credit?: string };
}
/** A stretch of an edit that acts out what is said. */
export interface Design {
  /** The idea in one sentence. */
  idea: string;
  accent: string;
  hand: StageHand;
  beats: StageBeat[];
  /** The plain cut it was made from. */
  base: ClipItem[];
}

export type ClipKind = "confessional" | "scene" | "visual" | "unusable";

/** How a story edit sees one clip. */
export interface ClipStory {
  kind: ClipKind;
  /** Who is in it, by name when known. */
  people: string[];
  /** What happens, in a sentence. */
  summary: string;
  place?: string;
  /** Best moments to show without words: seconds into the clip. */
  moments: { at: number; what: string }[];
  /** "claude" watched it, "rules" = worked out from sound, movement and names, "you" = set by hand. */
  by: "claude" | "rules" | "you";
}

export type Aspect = "16:9" | "9:16" | "1:1" | "4:5";
export type CaptionStyle = "none" | "subtle" | "bold-pop" | "karaoke";
/** How big captions are dressed: see captions.ts. Missing: yellow capitals. */
export type CaptionLook = "box" | "accent" | "white" | "plate" | "one" | "soft";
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
  captions: { style: CaptionStyle; position: "top" | "center" | "bottom"; look?: CaptionLook; accent?: string };
  transition: Transition;
  energy: Energy;
  /** Short human description of the style. */
  summary: string;
  /** Extra notes (b-roll, music, sound effects) the engine can't apply yet. */
  notes: string[];
  /** "podcast" = full-length conversation edit (see PlanParams.mode). */
  mode?: "standard" | "podcast";
  /** The editor's decisions, measured cut by cut (from a reference video or the user's own edits). */
  dna?: EditDNA;
}

/**
 * How an editor actually cuts, measured from their work: where cuts land relative to speech,
 * how much breath is left around a cut, how jump cuts are hidden, how zooms are used, and the pace.
 */
export interface EditDNA {
  /** Where this was learned from, and from how many cuts. */
  source: "reference" | "edits" | "mixed";
  cuts: number;
  /** Shot lengths in seconds (a sample of the real distribution, so pacing varies like a person's). */
  shotLengths: number[];
  /** Average shot length in the first 5 seconds (the hook), if it differs. */
  hookShotLength?: number;
  /** Share of cuts that land between words rather than mid-word (0..1). */
  cutOnPause: number;
  /** Seconds of air kept after the last word before a cut. */
  padBefore: number;
  /** Seconds of air kept before the first word after a cut. */
  padAfter: number;
  /** Share of cuts that stay on the same shot (jump cuts, punch-ins) rather than changing shot. */
  jumpCutShare: number;
  /** Share of cuts that change the zoom (punch in or out). */
  zoomShare: number;
  /** Typical punch-in scale. */
  zoomScale: number;
  /** Zooms go in then back out (alternating), the classic way to hide jump cuts. */
  zoomAlternate: boolean;
  /** Share of cuts that land on an audio hit or beat. */
  beatSync: number;
  /** Share of the video with someone talking (decides talk-led or picture-led cutting). */
  speechShare: number;
  /** Filler words (um, uh) are cut out. */
  fillersCut?: boolean;
  /** Plain-English notes on what was measured ("cuts land 0.08s after the last word"). */
  notes?: string[];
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
/** What the footage looks like it was filmed for. */
export interface VideoGuess {
  mode: "reality" | "documentary" | "vlog" | "recap" | "scripted" | "podcast" | "standard";
  name: string;
  /** 0 to 1. */
  sure: number;
  why: string;
  /** What the video would be about, when Claude looked at it. */
  story?: string;
}
export interface Recognized {
  options: VideoGuess[];
  /** One of them is clear enough to start on. */
  clear: boolean;
  aspect?: Aspect;
  clips: number;
  /** Clips still being studied or listened to: until then this is a first look. */
  pending: number;
}

export interface Learnings {
  /** Short rules ("Cut every ~1.5s in shorts", "Always ding on numbered tips"). Fed to Claude on every edit. */
  memory: string[];
  /** Rules the user said out loud or typed ("always put names at the bottom"). Never rewritten by the editor. */
  told?: string[];
  /** Words the user corrected ("Bri, not Bree"): fixed in every new transcript. */
  spelling?: { from: string; to: string }[];
  examples: { at: number; kind: "reference" | "approved"; title: string; stats: Record<string, number | string>; prompts?: string[]; dna?: EditDNA }[];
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
  /** For built-in styles: who the look is best known from, and what it is, in a sentence or two. */
  about?: string;
  profile: StyleProfile;
  analyzedWithAI: boolean;
  createdAt: number;
}

/** One file placed on the group timeline. */
export interface AngleClip {
  assetId: string;
  /** Seconds into the group timeline where this file's first frame sits. */
  offset: number;
}

/** A camera (or a recorder). Its first file is assetId/offset; later files from the same camera are in `more`. */
export interface MulticamAngle {
  assetId: string;
  label: string;
  /** Seconds into the group timeline where this angle's first frame sits. */
  offset: number;
  /** More files from the same camera (split recordings, or it was restarted later in the shoot). */
  more?: AngleClip[];
  /** Correction that makes this camera look like the reference camera. */
  color?: ColorFix;
  /** The user's own color adjustments for this camera (on top of the match). */
  grade?: ColorGrade;
  /** Angle whose audio tells when this camera's subject talks (their own mic). Default: this angle. */
  voiceFrom?: number;
}

/** Per-camera color correction: channel gains, then contrast/brightness around mid grey. */
export interface ColorFix {
  r: number;
  g: number;
  b: number;
  contrast: number;
  brightness: number;
  /** 1 = unchanged. */
  saturation?: number;
}

/** Hand color adjustments. Neutral: exposure 0, contrast 1, saturation 1, temp 0, tint 0. */
export interface ColorGrade {
  /** Stops, -1.5..1.5. */
  exposure: number;
  contrast: number;
  saturation: number;
  /** -1 cool .. 1 warm. */
  temp: number;
  /** -1 green .. 1 magenta. */
  tint: number;
}

/** How angles get lined up: matching sound, a clap/slate, embedded timecode, or all starting together. */
export type SyncMethod = "audio" | "clap" | "timecode" | "start";

export interface MulticamGroup {
  id: string;
  name: string;
  angles: MulticamAngle[];
  duration: number;
  /** How confident the audio sync was for each angle (0..1): the weakest of its files. */
  syncConfidence: number[];
  /** Sync confidence per file (asset id -> 0..1). */
  clipConfidence?: Record<string, number>;
  /** Color adjustments for single files, on top of their camera's. */
  fileGrade?: Record<string, ColorGrade>;
  syncMethod?: SyncMethod;
  /** Plain-language warnings from the last sync (weak match, clock drift). */
  syncNotes?: string[];
  /** Angle that supplies the sound for the whole edit. Missing or null: sound follows the camera. */
  mainAudio?: number | null;
  /** The main camera: new clips start on it, and it fills in when another camera isn't rolling. */
  mainAngle?: number;
  /** How each sound source scored when the best audio was picked automatically. */
  audioScores?: { angle: number; score: number; snrDb: number | null; levelDb: number | null; clipping: number; coverage: number; note: string }[];
  /** The wide / two-shot camera, used when people talk over each other or a shot runs long. */
  wideAngle?: number | null;
  /** Angle the others were color matched to. */
  colorRef?: number;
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
  /**
   * How the picture fits a frame of another shape. "fill" crops to fill it, "blur" shows all of it over a blurred
   * copy of itself. Missing: blur for upright phone video in a wide frame, otherwise fill.
   */
  fit?: "fill" | "blur";
  /** Which part is kept when the picture is cropped: 0 = left or top, 0.5 = the middle, 1 = right or bottom. */
  keep?: { x: number; y: number };
  /** Seconds of fade from / to black. */
  fadeIn?: number;
  fadeOut?: number;
  /**
   * Sound from another file under this picture: a confessional or an interview keeps talking while we see what
   * they are talking about. `offset` is added to the picture's source time, so splitting or trimming keeps sync.
   */
  sound?: { assetId: string; offset: number };
  /** Slow push in while the clip plays: 0.06 ends 6% closer than it started. */
  push?: number;
  /** How fast the picture plays: 0.5 is half speed (slow motion). Its own sound is off then; `sound` still plays normally. */
  speed?: number;
  /** Color adjustments for this clip only. */
  grade?: ColorGrade;
}

/** Dressed-up kinds of text; each line of the words has its own job. See textlook.ts. */
export type TextLook = "name-tag" | "family" | "chapter" | "glam" | "meme";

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
  /** "stacked" puts the words in small type above the big number (e.g. DAY / 44); "name" sets the lines under the first one smaller (name / role). */
  layout?: "inline" | "stacked" | "name";
  look?: TextLook;
  /** A reminder for the maker ("family tagline goes here"): shown while editing, never in the finished video. */
  note?: boolean;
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

/** An imported audio file (music, a voice-over, a separate recording) on an audio track. */
export interface AudioItem extends ItemBase {
  type: "audio";
  assetId: string;
  /** Start point inside the file (seconds). */
  srcIn: number;
  volume: number; // 0..2
  fadeIn: number; // seconds
  fadeOut: number; // seconds
  /** Lower this under the dialogue automatically (music bed). */
  duck: boolean;
}

export type TimelineItem = ClipItem | TextItem | FlashItem | SfxItem | EffectItem | AudioItem;

export interface Track {
  id: string; // "V1", "A2"...
  kind: "video" | "audio";
  muted: boolean;
  hidden: boolean;
  items: TimelineItem[];
}

/** Fixes for the main audio (the dialogue), applied to the whole edit. */
export interface AudioSettings {
  /** left = left channel on both sides ("fill right with left"), right = the opposite, mono = both mixed, swap = L/R swapped. */
  channels: "stereo" | "left" | "right" | "mono" | "swap";
  gainDb: number;
  /** Even out the level to a podcast loudness (-16 LUFS). */
  normalize: boolean;
  /** Remove steady background hiss / hum. */
  denoise: boolean;
  /** Cut rumble and gently compress for clearer speech. */
  voice: boolean;
}

export interface CaptionCue { start: number; end: number; text: string; /** The same words one by one, for captions that follow the voice. */ words?: { text: string; start: number; end: number }[] }

export interface Timeline {
  /** Video tracks V1..Vn (V1 = main cut, higher tracks draw on top) then audio tracks A1..An. */
  tracks: Track[];
  aspect: Aspect;
  color: StyleProfile["color"];
  captions: StyleProfile["captions"];
  /** Caption cues in timeline time, generated from transcripts. */
  captionCues?: CaptionCue[];
  appliedPresetId?: string;
  audio?: AudioSettings;
  /** How the auto edit cut V1, measured right after it ran. Compared with the approved timeline to learn the user's corrections. */
  autoCut?: EditDNA;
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
  /**
   * "podcast": full-length conversation. Keeps everything that is said, trims only dead air
   * at the very start and end, and cuts cameras to whoever is talking.
   */
  mode?: "standard" | "podcast";
  /** Learned cutting decisions. Without it, sensible human defaults are used. */
  dna?: EditDNA;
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

/** Something the check of a finished export noticed. */
export interface ExportNote { time: number | null; level: "warn" | "info"; text: string }

export interface ExportResult {
  /** Every video, when all of them were exported at once. */
  files?: { name: string; url: string }[]; url: string; name: string; duration: number; bytes: number; notes: ExportNote[] }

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

export interface StorageReport {
  dataDir: string;
  /** Bytes per category inside the project folder. */
  imported: number;
  exports: number;
  cache: number;
  thumbs: number;
  /** Media used in place from elsewhere on disk (not counted against the project folder). */
  linked: number;
  linkedMissing: number;
  free: number | null;
  exportFiles: { name: string; url: string; bytes: number; createdAt: number }[];
  /** Imported media that could be shrunk: id, name, bytes. */
  shrinkable: { id: string; name: string; bytes: number }[];
  settings: StorageSettings;
}

export interface StorageSettings {
  /** Clear the cache folder after every export. */
  clearCacheAfterExport: boolean;
  /** New imports from the file browser are linked in place instead of copied. */
  linkByDefault: boolean;
}

export interface FsEntry { name: string; path: string; dir: boolean; bytes?: number; media?: boolean }
