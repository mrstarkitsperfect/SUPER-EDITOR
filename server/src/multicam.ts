// Multicam groups: cameras that can each hold several files, sync (see sync.ts), main camera,
// best-audio pick, editing after the fact, color match.
import type { ColorFix, MediaAsset, MulticamAngle, MulticamGroup, SyncMethod } from "../../shared/types.ts";
import { angleClips, angleConfidence, clipAt, coverage, flatClips, groupDuration, isVideo, mainAngleOf, normalizeGroup, setAngleClips } from "./angles.ts";
import { frameColor, measureLevels, startStamp } from "./ffmpeg.ts";
import { syncAngles } from "./sync.ts";
import { assetPath, id } from "./store.ts";

export const MAX_CAMERAS = 9;
type Progress = (p: number, m: string) => void;

/** Fills in what recorded each file and when (cached on the asset). */
async function identify(assets: MediaAsset[]) {
  for (const a of assets) {
    if (a.device !== undefined) continue;
    const st = await startStamp(assetPath(a)).catch(() => ({} as { created?: number; device?: string }));
    a.device = st.device ?? "";
    if (st.created != null) { a.recordedAt = st.created; a.recordedFrom = "camera"; }
  }
}

/** A short file-name family, e.g. GX010123 and GX020123 -> "GX", C0001 / C0002 -> "C", ZOOM0001_LR -> "ZOOM_LR". */
const nameFamily = (n: string) => n.replace(/\.[^.]+$/, "").replace(/\d+/g, "").replace(/[\s_-]+$/, "").toUpperCase();
const cameraKey = (a: MediaAsset) => `${a.device ?? ""} || ${nameFamily(a.name)}`;

/**
 * Puts files on cameras. A file joins an existing camera with the same signature when it doesn't overlap
 * anything already on it (a split file or a restart); otherwise it becomes a new camera.
 */
function assignCameras(g: MulticamGroup, files: { asset: MediaAsset; offset: number }[], media: MediaAsset[]) {
  const ends = (a: MulticamAngle) => angleClips(a).map((c) => ({ s: c.offset, e: c.offset + (media.find((m) => m.id === c.assetId)?.duration ?? 0) }));
  for (const f of [...files].sort((x, y) => x.offset - y.offset)) {
    const key = cameraKey(f.asset), video = isVideo(f.asset);
    const s = f.offset, e = f.offset + f.asset.duration;
    let best = -1, bestGap = Infinity;
    g.angles.forEach((a, i) => {
      const first = media.find((m) => m.id === a.assetId);
      if (!first || isVideo(first) !== video || cameraKey(first) !== key) return;
      const spans = ends(a);
      if (spans.some((x) => s < x.e - 1 && e > x.s + 1)) return; // rolling at the same time: a different camera
      const gap = Math.min(...spans.map((x) => (s >= x.e ? s - x.e : x.s - e)));
      if (gap < bestGap) { bestGap = gap; best = i; }
    });
    if (best >= 0) setAngleClips(g.angles[best], [...angleClips(g.angles[best]), { assetId: f.asset.id, offset: f.offset }]);
    else {
      const n = g.angles.filter((a) => isVideo(media.find((m) => m.id === a.assetId)) === video).length + 1;
      const angle: MulticamAngle = { assetId: f.asset.id, offset: f.offset, label: video ? `Cam ${n}` : `Audio ${n}` };
      // cameras before audio-only tracks, so keys 1-9 are always cameras
      const firstAudio = g.angles.findIndex((a) => !isVideo(media.find((m) => m.id === a.assetId)));
      if (video && firstAudio >= 0) {
        g.angles.splice(firstAudio, 0, angle);
        // indexes after the insert moved up by one
        const bump = (x: number | null | undefined) => (typeof x === "number" && x >= firstAudio ? x + 1 : x);
        g.mainAudio = bump(g.mainAudio); g.wideAngle = bump(g.wideAngle); g.colorRef = bump(g.colorRef) ?? undefined; g.mainAngle = bump(g.mainAngle) ?? undefined;
        for (const a of g.angles) if (typeof a.voiceFrom === "number" && a.voiceFrom >= firstAudio && a !== angle) a.voiceFrom++;
      } else g.angles.push(angle);
    }
  }
  const cams = g.angles.filter((a) => isVideo(media.find((m) => m.id === a.assetId))).length;
  if (cams > MAX_CAMERAS) throw new Error(`That's ${cams} cameras. A multicam holds up to ${MAX_CAMERAS}; make two groups, or move files onto the same camera after.`);
}

/**
 * Scores every sound source and picks the best one for the whole edit: clean speech well above the room
 * noise, a healthy level, no clipping, and present for the whole shoot. Separate recorders get a small edge.
 */
export async function pickBestAudio(g: MulticamGroup, media: MediaAsset[]) {
  const scores: NonNullable<MulticamGroup["audioScores"]> = [];
  for (const [i, a] of g.angles.entries()) {
    const files = angleClips(a).map((c) => media.find((m) => m.id === c.assetId)).filter((m): m is MediaAsset => !!m?.hasAudio);
    if (!files.length) continue;
    let w = 0, snr = 0, level = 0, clip = 0;
    for (const m of files) {
      let lv = m.analysis?.audio;
      if (!lv) { lv = await measureLevels(assetPath(m)).catch(() => undefined); if (lv && m.analysis) m.analysis.audio = lv; }
      if (!lv) continue;
      w += m.duration; snr += (lv.speechDb - lv.floorDb) * m.duration; level += lv.speechDb * m.duration; clip += lv.clipping * m.duration;
    }
    const cov = Math.min(1, files.reduce((s, m) => s + m.duration, 0) / Math.max(1, g.duration));
    if (!w) { scores.push({ angle: i, score: -99, snrDb: null, levelDb: null, clipping: 0, coverage: cov, note: "Couldn't measure" }); continue; }
    snr /= w; level /= w; clip /= w;
    const recorder = !files.some(isVideo);
    const score = snr - Math.max(0, -40 - level) * 0.8 - Math.min(30, clip * 3000) - (1 - cov) * 30 + (recorder ? 3 : 0);
    const notes: string[] = [];
    notes.push(snr >= 30 ? "very clean" : snr >= 20 ? "clean" : snr >= 12 ? "some background noise" : "noisy");
    if (level < -40) notes.push("quiet");
    if (clip > 0.001) notes.push("distorts on loud parts");
    if (cov < 0.9) notes.push(`covers ${Math.round(cov * 100)}% of the shoot`);
    scores.push({ angle: i, score: Math.round(score * 10) / 10, snrDb: Math.round(snr), levelDb: Math.round(level), clipping: Math.round(clip * 1e5) / 1e5, coverage: Math.round(cov * 100) / 100, note: notes.join(", ") });
  }
  scores.sort((x, y) => y.score - x.score);
  g.audioScores = scores;
  if (scores.length) g.mainAudio = scores[0].angle;
  return scores[0]?.angle ?? null;
}

async function syncInto(g: MulticamGroup, media: MediaAsset[], files: MediaAsset[], method: SyncMethod, thorough: boolean | undefined, onProgress?: Progress) {
  const placed = flatClips(g);
  const all = [...placed.map((c) => media.find((m) => m.id === c.assetId)!), ...files];
  await identify(all);
  const fixed = new Map(placed.map((c, i) => [i, c.offset] as const));
  const s = await syncAngles(all, method, {
    thorough, onProgress, fixed: fixed.size ? fixed : undefined,
    camera: all.map(cameraKey), created: all.map((a) => (a.recordedFrom && a.recordedFrom !== "camera" ? undefined : a.recordedAt)),
  });
  g.clipConfidence = { ...(g.clipConfidence ?? {}) };
  files.forEach((f, k) => { g.clipConfidence![f.id] = s.confidence[placed.length + k]; });
  return { s, offsets: files.map((_, k) => s.offsets[placed.length + k]) };
}

export async function createMulticam(name: string, input: MediaAsset[], onProgress?: Progress, opts: { method?: SyncMethod; thorough?: boolean } = {}): Promise<MulticamGroup> {
  if (input.length < 2) throw new Error("Pick at least two clips");
  if (!input.some(isVideo)) throw new Error("Pick at least one video clip");
  const method = opts.method ?? "audio";
  const g: MulticamGroup = { id: id("mc"), name, angles: [], duration: 0, syncConfidence: [], syncMethod: method };
  const { s, offsets } = await syncInto(g, input, input, method, opts.thorough, (p, m) => onProgress?.(p * 0.75, m));
  // cameras first, then recorders; split files of one camera land on the same angle
  const order = [...input.keys()].sort((a, b) => Number(isVideo(input[b])) - Number(isVideo(input[a])));
  assignCameras(g, order.map((i) => ({ asset: input[i], offset: offsets[i] })), input);
  normalizeGroup(g, input);
  angleConfidence(g);
  g.syncNotes = s.notes;
  g.mainAngle = mainAngleOf({ ...g, mainAngle: undefined }, input);
  onProgress?.(0.78, "Picking the best audio");
  await pickBestAudio(g, input);
  onProgress?.(0.85, "Matching camera colors");
  await colorMatch(g, input, g.mainAngle).catch((e: Error) => console.warn("color match:", e.message));
  return g;
}

/** Adds files to an existing group: synced against what's already there, put on their camera or a new one. Returns the group-time shift. */
export async function addToMulticam(g: MulticamGroup, media: MediaAsset[], files: MediaAsset[], method: SyncMethod, onProgress?: Progress) {
  const have = new Set(flatClips(g).map((c) => c.assetId));
  const fresh = files.filter((f) => !have.has(f.id));
  if (!fresh.length) throw new Error("Those clips are already in this multicam");
  const { s, offsets } = await syncInto(g, media, fresh, method, false, onProgress);
  assignCameras(g, fresh.map((f, i) => ({ asset: f, offset: offsets[i] })), media);
  const shift = normalizeGroup(g, media);
  angleConfidence(g);
  g.syncNotes = s.notes;
  return shift;
}

/** Sync every file again (cameras stay as they are). Returns the shift so the timeline can follow. */
export async function resyncMulticam(g: MulticamGroup, media: MediaAsset[], method: SyncMethod, thorough = false, onProgress?: Progress) {
  const clips = flatClips(g);
  const files = clips.map((c) => media.find((m) => m.id === c.assetId));
  if (files.some((a) => !a)) throw new Error("A file in this multicam is missing from the media bin");
  const ref = angleClips(g.angles[mainAngleOf(g, media)])[0];
  const before = ref.offset;
  const fresh: MulticamGroup = { ...g, angles: [] };
  const { s, offsets } = await syncInto(fresh, media, files as MediaAsset[], method, thorough, onProgress);
  g.clipConfidence = fresh.clipConfidence;
  g.angles.forEach((a, ai) => setAngleClips(a, clips.map((c, k) => ({ ...c, offset: offsets[k] })).filter((c) => c.angle === ai)));
  normalizeGroup(g, media);
  angleConfidence(g);
  g.syncConfidence = g.syncConfidence.map((c) => Math.round(c * 100) / 100);
  g.syncMethod = method;
  g.syncNotes = s.notes;
  return before - angleClips(g.angles[mainAngleOf(g, media)]).find((c) => c.assetId === ref.assetId)!.offset;
}

export type ClipEdit =
  | { op: "move"; assetId: string; to: number | "new" }
  | { op: "remove"; assetId: string }
  | { op: "offset"; assetId: string; offset: number };

/**
 * Edits a group's files after it was made. Returns `remap` (old angle index -> new, -1 = gone)
 * and `shift` (group time moved by this much) so timeline clips can follow.
 */
export function editClips(g: MulticamGroup, media: MediaAsset[], edits: ClipEdit[]) {
  const clips = flatClips(g).map((c) => ({ ...c, angle: c.angle as number }));
  let added = 0;
  for (const e of edits) {
    const c = clips.find((x) => x.assetId === e.assetId);
    if (!c) throw new Error("That file isn't in this multicam");
    if (e.op === "remove") clips.splice(clips.indexOf(c), 1);
    else if (e.op === "offset") c.offset = e.offset;
    else c.angle = e.to === "new" ? g.angles.length + added++ : e.to;
  }
  if (!clips.length) throw new Error("A multicam needs at least one file");
  const old = g.angles;
  const next: MulticamAngle[] = [];
  const remap = old.map(() => -1);
  const total = old.length + added;
  for (let i = 0; i < total; i++) {
    const mine = clips.filter((c) => c.angle === i);
    if (!mine.length) continue;
    const base: MulticamAngle = i < old.length ? { ...old[i] } : { assetId: "", offset: 0, label: "" };
    setAngleClips(base, mine);
    if (i >= old.length) {
      const video = isVideo(media.find((m) => m.id === base.assetId));
      base.label = `${video ? "Cam" : "Audio"} ${next.filter((a) => isVideo(media.find((m) => m.id === a.assetId)) === video).length + 1}`;
    }
    if (i < old.length) remap[i] = next.length;
    next.push(base);
  }
  const map = (x: number | null | undefined) => (typeof x === "number" ? (remap[x] ?? -1) : x);
  g.angles = next;
  for (const a of g.angles) { const v = map(a.voiceFrom); if (typeof v === "number" && v >= 0) a.voiceFrom = v; else delete a.voiceFrom; }
  const ma = map(g.mainAudio); g.mainAudio = typeof ma === "number" && ma < 0 ? undefined : ma;
  const wa = map(g.wideAngle); g.wideAngle = typeof wa === "number" && wa < 0 ? null : wa;
  const cr = map(g.colorRef); g.colorRef = typeof cr === "number" && cr >= 0 ? cr : undefined;
  const mn = map(g.mainAngle); g.mainAngle = typeof mn === "number" && mn >= 0 ? mn : undefined;
  if (g.clipConfidence) for (const k of Object.keys(g.clipConfidence)) if (!clips.some((c) => c.assetId === k)) delete g.clipConfidence[k];
  for (const e of edits) if (e.op === "offset") (g.clipConfidence ??= {})[e.assetId] = 1; // set by hand
  const cams = g.angles.filter((a) => isVideo(media.find((m) => m.id === a.assetId))).length;
  if (cams > MAX_CAMERAS) throw new Error(`A multicam holds up to ${MAX_CAMERAS} cameras`);
  if (!cams) throw new Error("A multicam needs at least one camera");
  const shift = normalizeGroup(g, media);
  angleConfidence(g);
  return { remap, shift };
}

/**
 * Makes every camera look like the reference camera: per-channel gains (white balance and exposure)
 * and contrast, measured on frames from the stretch where all cameras are rolling.
 * Corrections are softened and capped so different framing (a dark wall behind one person) isn't "fixed".
 */
export async function colorMatch(g: MulticamGroup, media: MediaAsset[], ref = g.colorRef ?? g.mainAngle ?? 0): Promise<void> {
  const cams = g.angles.map((a, i) => ({ a, i, asset: media.find((m) => m.id === a.assetId) })).filter((x) => isVideo(x.asset));
  if (cams.length < 2) return;
  const refCam = cams.find((c) => c.i === ref) ?? cams[0];
  // moments where every camera is rolling (any of its files); else each camera's own footage
  const grid = Array.from({ length: 60 }, (_, k) => ((k + 0.5) / 60) * Math.max(1, g.duration));
  const shared = grid.filter((t) => cams.every((c) => clipAt(c.a, t, media)));
  const pick = (ts: number[]) => (ts.length <= 8 ? ts : Array.from({ length: 8 }, (_, k) => ts[Math.floor(((k + 0.5) / 8) * ts.length)]));
  const stats = new Map<number, { r: number; g: number; b: number; sd: number }>();
  for (const c of cams) {
    const ts = pick(shared.length >= 3 ? shared : grid.filter((t) => clipAt(c.a, t, media)));
    const got = (await Promise.all(ts.map((t) => { const at = clipAt(c.a, t, media)!; return frameColor(assetPath(at.asset), at.time); }))).filter((x): x is NonNullable<typeof x> => !!x);
    if (!got.length) continue;
    const avg = (k: "r" | "g" | "b" | "sd") => got.reduce((s, x) => s + x[k], 0) / got.length;
    stats.set(c.i, { r: avg("r"), g: avg("g"), b: avg("b"), sd: avg("sd") });
  }
  const R = stats.get(refCam.i);
  if (!R) return;
  const soften = (ratio: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, 1 + (ratio - 1) * 0.9));
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  for (const c of cams) {
    const S = stats.get(c.i);
    if (!S || c.i === refCam.i) { delete c.a.color; continue; }
    const fix: ColorFix = {
      r: r3(soften(R.r / Math.max(1, S.r), 0.7, 1.45)),
      g: r3(soften(R.g / Math.max(1, S.g), 0.7, 1.45)),
      b: r3(soften(R.b / Math.max(1, S.b), 0.7, 1.45)),
      contrast: r3(soften(R.sd / Math.max(1, S.sd), 0.85, 1.2)),
      brightness: 0,
    };
    // eq contrast pivots on mid grey; shift back so overall exposure still matches the reference
    const mRef = (0.2126 * R.r + 0.7152 * R.g + 0.0722 * R.b) / 255;
    fix.brightness = r3((mRef - 0.5) * (1 - fix.contrast));
    g.angles[c.i].color = fix;
  }
  g.colorRef = refCam.i;
}
