import "./env.ts";
import express from "express";
import cors from "cors";
import multer from "multer";
import fs from "node:fs";
import path from "node:path";
import type { ClipSuggestion, Aspect, ColorGrade, MediaAsset, MulticamGroup, Transcript, PlanParams, Preset, Region, ScheduledPost, SyncMethod, SocialAccount, Timeline, Recognized, VideoGuess } from "../../shared/types.ts";
import { aiEnabled, aiInfo, aiName, setAI } from "./ai.ts";
import { findClips } from "./clips.ts";
import { appendSource, applyStyle, buildCaptionCues, emptyTimeline, profileToParams, resolveAudio, resolveSource, timelineDuration } from "./engine.ts";
import { handEdit } from "./handedits.ts";
import { HDR_LOOK, analyze, channelLevels, ffmpegPath, resolveFfmpeg, frameJpeg, needsPreview, probe, run, thumbnail, waveformThumb } from "./ffmpeg.ts";
import { angleClips, flatClips, isNeutral } from "./angles.ts";
import { addToMulticam, colorMatch, createMulticam, editClips, pickBestAudio, resyncMulticam, type ClipEdit } from "./multicam.ts";
import { confirmBoundsWithAI, proposeBounds, type PodcastBounds } from "./podcast.ts";
import { runPrompt } from "./planner.ts";
import { frameSize, renderTimeline } from "./render.ts";
import { ensureSfx } from "./sfx.ts";
import { formatIn, type Playbook, playbook } from "./formats.ts";
import { type StoryOptions, type StoryResult, makeStory } from "./story.ts";
import { memeList } from "./memes.ts";
import { actOutBest, makeClips } from "./moments.ts";
import { actOut, plainAgain, sceneHere } from "./scene.ts";
import { platformCapabilities, publish, startScheduler } from "./social.ts";
import { DATA_DIR, db, DIRS, assetPath, getJob, id, listJobs, save, startJob, urlFor } from "./store.ts";
import { learnStyle } from "./style.ts";
import { DEFAULT_DNA } from "./editor.ts";
import { seedBuiltins } from "./builtins.ts";
import { footageAspect, pictureAt } from "../../shared/frame.ts";
import { isClear, recognize } from "./recognize.ts";
import { learnFromApproved, learnFromReference, learnings, rules, spellWords } from "./learn.ts";
import { transcribe, transcriptionEnabled } from "./transcribe.ts";
import { PHOTO_EXT, photoClip } from "./photo.ts";
import { type EditFile, openEdit, saveEdit } from "./editfile.ts";
import { MEDIA_EXT, clearCache, deleteExport, listDir, makePreview, mediaUnder, moveOriginals, relink, shrinkAsset, storageReport, turnVideo } from "./storage.ts";

const app = express();
app.use(cors());
app.use(express.json({ limit: "200mb" }));
// linked media plays straight from where it sits on disk
app.get("/files/ext/:id", (req, res) => {
  const a = db.media.find((m) => m.id === req.params.id);
  if (!a?.srcPath || !fs.existsSync(a.srcPath)) { res.status(404).send(a ? `${a.name} isn't at ${a.srcPath} any more. Reconnect the drive or relink it.` : "Not found"); return; }
  res.sendFile(a.srcPath, { acceptRanges: true, maxAge: "1h", dotfiles: "allow" });
});
app.use("/files", express.static(DATA_DIR, { acceptRanges: true, maxAge: "1h" }));

/** File browsing and linking only for the editor on this computer, never another site or device. */
const localOnly: express.RequestHandler = (req, res, next) => {
  const ip = req.socket.remoteAddress ?? "";
  const origin = req.headers.origin;
  const local = /^(::1|127\.|::ffff:127\.)/.test(ip);
  const okOrigin = !origin || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if (local && okOrigin) return next();
  res.status(403).json({ error: "Browsing files only works from the editor on this computer." });
};

const upload = multer({
  storage: multer.diskStorage({
    destination: DIRS.media,
    filename: (_req, file, cb) => cb(null, `${id("m")}${path.extname(file.originalname).toLowerCase() || ".mp4"}`),
  }),
  // no size cap: long 4K footage is often tens of GB. Free disk space is the only limit.
});

const ffmpegSource = await resolveFfmpeg();
const hasFfmpeg = ffmpegSource !== null;
const FFMPEG_DIR = ffmpegSource && ffmpegSource !== "system" ? ffmpegPath() : null;
if (ffmpegSource === "bundled") console.log("Using the ffmpeg bundled with the editor.");
if (!hasFfmpeg) {
  console.error("\n  ffmpeg was not found, so uploads, previews and exports won't work yet.");
  console.error("  Run `npm run setup` again to get the bundled copy, or install it (Windows: winget install Gyan.FFmpeg) and reopen the terminal.");
  console.error("  Or set FFMPEG_PATH and FFPROBE_PATH in server/.env to the full paths of ffmpeg.exe and ffprobe.exe.\n");
}
const sfxLib = hasFfmpeg ? await ensureSfx().catch((e: Error) => { console.error("Sound effects unavailable:", e.message); return []; }) : [];
if (!db.timeline) { db.timeline = emptyTimeline(); save(); }
seedBuiltins();
const ctx = () => ({ media: db.media, multicams: db.multicams });

const wrap = (fn: (req: express.Request, res: express.Response) => Promise<unknown> | unknown) =>
  (req: express.Request, res: express.Response) => {
    Promise.resolve(fn(req, res)).catch((e: Error) => {
      console.error(e);
      res.status(400).json({ error: e.message });
    });
  };

// ---------- state ----------
app.get("/api/state", (_req, res) => {
  res.json({
    media: db.media, presets: db.presets, multicams: db.multicams, timeline: db.timeline,
    accounts: db.accounts, posts: db.posts, sfx: sfxLib, learnings: learnings(), storage: db.storage,
    cuts: db.cuts.map((c) => ({ id: c.id, name: c.name, seconds: timelineDuration(c.id === db.cutId && db.timeline ? db.timeline : c.timeline) })), cutId: db.cutId,
    capabilities: { ai: aiEnabled(), aiInfo: aiInfo(), transcription: transcriptionEnabled(), platforms: platformCapabilities() },
  });
});
/** Free or Claude: only a person switches to the one that costs money. */
app.post("/api/ai", wrap(async (req, res) => { res.json(await setAI(req.body?.mode === "claude" ? "claude" : "free")); }));
app.get("/api/jobs", (_req, res) => { res.json(listJobs()); });
app.get("/api/jobs/:id", (req, res) => {
  const j = getJob(req.params.id);
  j ? res.json(j) : res.status(404).json({ error: "No such job" });
});

// ---------- media ----------
async function ingest(file: string, name: string, linked = false): Promise<MediaAsset> {
  if (PHOTO_EXT.test(name)) {
    // a photo or flyer becomes a short still clip in the project; the picture itself stays where it is
    const clip = path.join(DIRS.media, `${id("m")}.mp4`);
    const { taken } = await photoClip(file, clip);
    const a = await register(clip, name);
    if (taken) Object.assign(a, { recordedAt: taken, recordedFrom: "camera" }); else { a.recordedAt = fs.statSync(file).mtimeMs / 1000; a.recordedFrom = "file"; }
    if (linked) a.folder = path.basename(path.dirname(file)); else fs.rmSync(file, { force: true });
    return { ...a, photo: linked ? file : name };
  }
  return register(file, name, linked);
}

async function register(file: string, name: string, linked = false): Promise<MediaAsset> {
  const info = await probe(file, name);
  const aid = linked ? id("m") : path.basename(file, path.extname(file));
  const thumbFile = path.join(DIRS.thumbs, `${aid}.jpg`);
  if (info.hasVideo) await thumbnail(file, thumbFile, Math.min(1, info.duration / 3), info.hdr);
  else await waveformThumb(file, thumbFile);
  return {
    id: aid, name, url: linked ? `/files/ext/${aid}` : urlFor(file), thumb: urlFor(thumbFile), ...info, createdAt: Date.now(),
    ...(linked ? { srcPath: file, folder: path.basename(path.dirname(file)) } : {}),
  };
}

function analyzeJob(asset: MediaAsset) {
  const job = startJob("analyze", async (update) => {
    // heavy phone and camera files get their light copy first; studying that is many times quicker than the original
    let file = assetPath(asset), from = 0;
    if (asset.hasVideo !== false && !asset.preview && needsPreview(asset, asset.srcPath ?? asset.name)) {
      try { await makePreview(asset, (p, m) => update(p * 0.6, m)); save(); from = 0.6; } catch (e) { console.warn("preview:", (e as Error).message); } finally { previewJobs.delete(asset.id); }
    }
    const light = path.join(DIRS.previews, `${asset.id}.mp4`);
    if (asset.preview && fs.existsSync(light)) file = light;
    asset.analysis = await analyze(file, asset.duration, asset.hasAudio, (p, m) => update(from + p * (1 - from), m), asset.hasVideo !== false);
    save();
    // the words come in their own queue, so every clip is ready to edit before the slower listening starts
    if (transcriptionEnabled() && asset.hasAudio && !asset.transcript && asset.analysis.loudness != null && asset.analysis.loudness > -60) transcribeJob(asset);
    return asset;
  }, asset.name, "media");
  if (asset.hasVideo !== false && !asset.preview && needsPreview(asset, asset.srcPath ?? asset.name)) previewJobs.set(asset.id, job.id);
  return job;
}

const transcribeJobs = new Map<string, string>();
function transcribeJob(asset: MediaAsset) {
  const j = transcribeJobs.has(asset.id) ? getJob(transcribeJobs.get(asset.id)!) : undefined;
  if (j?.status === "running") return j;
  const job = startJob("transcribe", async (u) => {
    if (!db.media.includes(asset)) return { id: asset.id };
    try { asset.transcript = await transcribe(assetPath(asset), u); spellWords(asset.transcript.words); save(); } finally { transcribeJobs.delete(asset.id); }
    return { id: asset.id };
  }, asset.name, "speech");
  transcribeJobs.set(asset.id, job.id);
  return job;
}

app.post("/api/media", upload.array("files", 20), wrap(async (req, res) => {
  const files = (req.files as Express.Multer.File[]) ?? [];
  console.log(`Import: ${files.map((f) => `${f.originalname} (${(f.size / 1e6).toFixed(1)} MB)`).join(", ") || "no files received"}`);
  if (!files.length) throw new Error("No video arrived at the server. Try again, or try a smaller file.");
  const out: { asset: MediaAsset; jobId: string }[] = [];
  for (const f of files) {
    try {
      const asset = await ingest(f.path, f.originalname);
      db.media.push(asset);
      out.push({ asset, jobId: analyzeJob(asset).id });
    } catch (e) {
      fs.rmSync(f.path, { force: true });
      const msg = (e as Error).message;
      throw new Error(/ffprobe failed|Invalid data|moov atom/i.test(msg)
        ? `${f.originalname} isn't a readable video or audio file. It may be incomplete, still syncing from OneDrive/iCloud, or use a format ffmpeg can't open.`
        : `${f.originalname}: ${msg}`);
    }
  }
  save();
  res.json(out);
}));

app.post("/api/media/analyze-all", wrap((_req, res) => {
  const list = [...db.media];
  const job = startJob("analyze", async (u) => {
    for (const [i, a] of list.entries()) {
      u(i / list.length, `Analyzing ${a.name}`);
      try { a.analysis = await analyze(assetPath(a), a.duration, a.hasAudio, (p, m) => u((i + p) / list.length, `${a.name}: ${m.toLowerCase()}`), a.hasVideo !== false); save(); }
      catch (e) { console.warn("analyze", a.name, (e as Error).message); }
    }
    return { count: list.length };
  }, "Re-analyze all media");
  res.json({ jobId: job.id });
}));

// ---------- linking files in place (no copy) ----------
app.get("/api/fs", localOnly, wrap((req, res) => {
  res.json(listDir(typeof req.query.path === "string" && req.query.path ? req.query.path : undefined));
}));
/** Links files, or every video in a folder, right where they are. One bad file doesn't stop the rest. */
app.post("/api/media/link", localOnly, wrap((req, res) => {
  const paths = ((req.body?.paths ?? []) as string[]).filter((p) => typeof p === "string").map((p) => path.resolve(p.trim().replace(/^"(.*)"$/, "$1")));
  if (!paths.length) throw new Error("Pick at least one file");
  const files: string[] = [];
  for (const p of paths) {
    if (!fs.existsSync(p)) throw new Error(`${p} doesn't exist`);
    if (fs.statSync(p).isDirectory()) files.push(...mediaUnder(p));
    else if (MEDIA_EXT.test(p) || PHOTO_EXT.test(p)) files.push(p);
    else throw new Error(`${path.basename(p)} isn't a video, a photo or an audio file`);
  }
  if (!files.length) throw new Error("There are no videos or audio files in that folder");
  const job = startJob("import", async (u) => {
    const added: string[] = [], failed: { name: string; why: string }[] = [];
    let next = 0, done = 0;
    const one = async (file: string) => {
      if (db.media.some((m) => m.srcPath === file || m.photo === file)) return;
      try {
        const asset = await ingest(file, path.basename(file), true);
        if (!(asset.duration > 0)) throw new Error("it has no length, so it is probably incomplete");
        db.media.push(asset);
        added.push(asset.id);
        analyzeJob(asset);
        save();
      } catch (e) { failed.push({ name: path.basename(file), why: /ffprobe failed|Invalid data|moov atom/i.test((e as Error).message) ? "it isn't readable (incomplete, or still syncing from OneDrive or iCloud)" : (e as Error).message }); }
    };
    await Promise.all(Array.from({ length: 3 }, async () => { while (next < files.length) { const f = files[next++]; await one(f); u(++done / files.length, `Linked ${done} of ${files.length}`); } }));
    return { added, failed, total: files.length };
  }, files.length === 1 ? path.basename(files[0]) : `${files.length} files`);
  res.json({ jobId: job.id });
}));
app.post("/api/media/:id/relink", localOnly, wrap(async (req, res) => {
  const a = db.media.find((m) => m.id === req.params.id);
  if (!a) throw new Error("No such media");
  await relink(a, String(req.body?.path ?? ""));
  save();
  res.json(a);
}));

// ---------- storage ----------
app.get("/api/storage", wrap(async (_req, res) => { res.json(await storageReport()); }));
app.put("/api/storage/settings", wrap((req, res) => {
  const b = req.body ?? {};
  if (typeof b.clearCacheAfterExport === "boolean") db.storage.clearCacheAfterExport = b.clearCacheAfterExport;
  if (typeof b.linkByDefault === "boolean") db.storage.linkByDefault = b.linkByDefault;
  save();
  res.json(db.storage);
}));
app.post("/api/storage/clear-cache", wrap((_req, res) => { res.json({ freed: clearCache() }); }));
app.delete("/api/exports/:name", wrap((req, res) => { res.json({ freed: deleteExport(String(req.params.name)) }); }));
app.post("/api/storage/shrink", wrap((req, res) => {
  const ids = (req.body?.ids ?? []) as string[];
  const list = db.media.filter((m) => ids.includes(m.id));
  const job = startJob("storage", async (u) => {
    let freed = 0;
    for (const [i, a] of list.entries()) {
      try { freed += await shrinkAsset(a, (p, m) => u((i + p) / list.length, m)); save(); }
      catch (e) { console.warn("shrink", (e as Error).message); }
    }
    return { freed };
  }, "Shrink media");
  res.json({ jobId: job.id });
}));
app.post("/api/storage/move", localOnly, wrap((req, res) => {
  const { ids, folder } = (req.body ?? {}) as { ids: string[]; folder: string };
  const job = startJob("storage", async (u) => {
    const freed = await moveOriginals(ids ?? [], folder, u);
    save();
    return { freed };
  }, "Move media");
  res.json({ jobId: job.id });
}));

/** One preview job per file at a time. */
const previewJobs = new Map<string, string>();
function previewJob(a: MediaAsset) {
  const running = previewJobs.get(a.id);
  const j = running ? getJob(running) : undefined;
  if (j && j.status === "running") return j;
  const job = startJob("preview", async (u) => {
    try { await makePreview(a, u); save(); return a; } finally { previewJobs.delete(a.id); }
  }, `Preview of ${a.name}`, "media");
  previewJobs.set(a.id, job.id);
  return job;
}
/** The editor calls this when a file plays black; also re-makes a preview on request. */
app.post("/api/media/:id/preview", wrap((req, res) => {
  const a = db.media.find((m) => m.id === req.params.id);
  if (!a) throw new Error("No such media");
  if (a.hasVideo === false) throw new Error(`${a.name} has no picture`);
  if (a.srcPath && !fs.existsSync(a.srcPath)) throw new Error(`${a.name} isn't at ${a.srcPath} any more. Reconnect the drive or relink it.`);
  if (a.preview && !fs.existsSync(path.join(DIRS.previews, `${a.id}.mp4`))) delete a.preview;
  if (a.preview && !req.body?.force) { res.json({ jobId: "", asset: a }); return; }
  res.json({ jobId: previewJob(a).id, asset: a });
}));

/** Filmed sideways: turn it clockwise. */
app.post("/api/media/:id/turn", wrap(async (req, res) => {
  const a = db.media.find((m) => m.id === req.params.id);
  if (!a) throw new Error("No such media");
  await turnVideo(a, Number(req.body?.degrees) || 90);
  save();
  res.json(a);
}));

app.post("/api/media/:id/analyze", wrap((req, res) => {
  const a = db.media.find((m) => m.id === req.params.id);
  if (!a) throw new Error("No such media");
  res.json({ jobId: analyzeJob(a).id });
}));

app.post("/api/media/:id/transcribe", wrap((req, res) => {
  const a = db.media.find((m) => m.id === req.params.id);
  if (!a) throw new Error("No such media");
  res.json({ jobId: transcribeJob(a).id });
}));

/** Tell the story editor what a clip is, or who is in it. */
app.put("/api/media/:id/story", wrap((req, res) => {
  const a = db.media.find((m) => m.id === req.params.id);
  if (!a) throw new Error("No such media");
  const kind = req.body?.kind;
  if (kind === null) { delete a.story; save(); res.json(a); return; }
  if (!["confessional", "scene", "visual", "unusable"].includes(kind)) throw new Error("Unknown kind of clip");
  const people = Array.isArray(req.body?.people) ? (req.body.people as unknown[]).map((x) => String(x).trim().slice(0, 40)).filter(Boolean).slice(0, 6) : a.story?.people ?? [];
  a.story = { summary: "", moments: [], ...a.story, kind, people, by: "you" };
  save();
  res.json(a);
}));

app.delete("/api/media/:id", wrap((req, res) => {
  const i = db.media.findIndex((m) => m.id === req.params.id);
  if (i < 0) throw new Error("No such media");
  const [a] = db.media.splice(i, 1);
  // linked files are the user's originals: only forget them
  if (!a.srcPath) fs.rmSync(assetPath(a), { force: true });
  fs.rmSync(path.join(DIRS.previews, `${a.id}.mp4`), { force: true });
  if (db.timeline) for (const t of db.timeline.tracks) t.items = t.items.filter((it) => !(it.type === "clip" && it.assetId === a.id));
  save();
  res.json({ ok: true });
}));

// ---------- reference videos -> presets ----------
/** yt-dlp on PATH, or a copy fetched once from its official GitHub release into data/bin. */
let ytDlpBin: string | null = null;
async function ytDlp(update: (p: number, m: string) => void): Promise<string> {
  if (ytDlpBin) return ytDlpBin;
  const ok = async (bin: string) => { try { return (await run(bin, ["--version"])).code === 0; } catch { return false; } };
  if (await ok("yt-dlp")) return (ytDlpBin = "yt-dlp");
  const asset = process.platform === "win32" ? "yt-dlp.exe" : process.platform === "darwin" ? "yt-dlp_macos" : "yt-dlp_linux";
  const local = path.join(DATA_DIR, "bin", asset);
  if (!fs.existsSync(local)) {
    update(0.01, "Getting the link downloader (one time)");
    const r = await fetch(`https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`);
    if (!r.ok) throw new Error(`Couldn't download yt-dlp (${r.status}). Install it yourself or upload the video file instead.`);
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local + ".part", Buffer.from(await r.arrayBuffer()));
    fs.renameSync(local + ".part", local);
    fs.chmodSync(local, 0o755);
  }
  if (!(await ok(local))) throw new Error("The link downloader couldn't start. Upload the video file instead.");
  return (ytDlpBin = local);
}

async function downloadLink(url: string, update: (p: number, m: string) => void) {
  if (!/^https?:\/\//i.test(url)) throw new Error("That doesn't look like a link");
  const rid = id("ref");
  const tmpl = path.join(DIRS.refs, `${rid}.%(ext)s`);
  const bin = await ytDlp(update);
  update(0.02, "Downloading reference");
  const r = await run(bin, [
    ...(FFMPEG_DIR ? ["--ffmpeg-location", FFMPEG_DIR] : []),
    "-f", "bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/b[height<=720]/b",
    "--merge-output-format", "mp4", "--no-playlist", "--max-filesize", "8G",
    "--write-info-json", "-o", tmpl, "--print", "after_move:filepath", url,
  ], (line) => {
    const m = line.match(/(\d+(?:\.\d+)?)%/);
    if (m) update(0.02 + (Number(m[1]) / 100) * 0.2, `Downloading ${m[1]}%`);
  });
  if (r.code !== 0) throw new Error("Couldn't download that link: " + r.stderr.split("\n").filter((l) => l.includes("ERROR")).join(" ").slice(0, 300));
  const file = r.stdout.toString().trim().split("\n").pop()!;
  let meta: { title?: string; uploader?: string } = {};
  const infoFile = path.join(DIRS.refs, `${rid}.info.json`);
  if (fs.existsSync(infoFile)) {
    const j = JSON.parse(fs.readFileSync(infoFile, "utf8"));
    meta = { title: j.title, uploader: j.uploader ?? j.channel ?? j.creator };
    fs.rmSync(infoFile);
  }
  return { file, meta };
}

app.post("/api/references", upload.single("file"), wrap((req, res) => {
  const { url, name, videoType, creator } = req.body as Record<string, string | undefined>;
  const uploaded = req.file;
  if (!url && !uploaded) throw new Error("Paste a link or upload a video");
  const job = startJob("learn-style", async (update) => {
    let file: string, meta: { title?: string; uploader?: string } = {};
    if (uploaded) {
      file = path.join(DIRS.refs, path.basename(uploaded.path));
      fs.renameSync(uploaded.path, file);
      meta.title = uploaded.originalname.replace(/\.[^.]+$/, "");
    } else {
      ({ file, meta } = await downloadLink(url!, update));
    }
    const info = await probe(file);
    const analysis = await analyze(file, info.duration, info.hasAudio, (p, m) => update(0.25 + p * 0.6, m));
    let transcript: Transcript | undefined;
    if (transcriptionEnabled() && info.hasAudio) {
      update(0.86, "Transcribing what's said");
      transcript = await transcribe(file).catch((e: Error) => { console.warn("reference transcript:", e.message); return undefined; });
    }
    const learned = await learnStyle(file, analysis, info.width, info.height, meta, update, { transcript, memory: rules() });
    const pid = id("preset");
    const thumbFile = path.join(DIRS.thumbs, `${pid}.jpg`);
    await thumbnail(file, thumbFile, Math.min(2, info.duration / 3));
    const preset: Preset = {
      id: pid,
      name: name?.trim() || meta.title?.slice(0, 60) || "Untitled style",
      videoType: videoType?.trim() || learned.videoType,
      creator: creator?.trim() || meta.uploader || "Me",
      source: uploaded ? { kind: "upload", ref: uploaded.originalname } : { kind: "url", ref: url! },
      thumb: urlFor(thumbFile),
      profile: learned.profile,
      analyzedWithAI: learned.usedAI,
      breakdown: learned.breakdown,
      createdAt: Date.now(),
    };
    db.presets.push(preset);
    save();
    update(0.97, "Adding it to what I've learned");
    await learnFromReference(preset).catch((e: Error) => console.warn("learn:", e.message));
    // keep only the analysis, not the reference file
    if (process.env.STYLECUT_KEEP_REFS !== "1") fs.rmSync(file, { force: true });
    return preset;
  });
  job.label = uploaded?.originalname ?? url;
  res.json({ jobId: job.id });
}));

app.put("/api/presets/:id", wrap((req, res) => {
  const p = db.presets.find((x) => x.id === req.params.id);
  if (!p) throw new Error("No such preset");
  const { name, videoType, creator, profile } = req.body as Partial<Preset>;
  Object.assign(p, { ...(name != null && { name }), ...(videoType != null && { videoType }), ...(creator != null && { creator }), ...(profile && { profile: { ...p.profile, ...profile } }) });
  save();
  res.json(p);
}));
app.post("/api/presets/:id/duplicate", wrap((req, res) => {
  const p = db.presets.find((x) => x.id === req.params.id);
  if (!p) throw new Error("No such preset");
  const copy: Preset = { ...structuredClone(p), id: id("preset"), name: p.name + " (copy)", source: { kind: "manual", ref: p.id }, createdAt: Date.now() };
  db.presets.push(copy);
  save();
  res.json(copy);
}));
app.delete("/api/presets/:id", wrap((req, res) => {
  db.presets = db.presets.filter((x) => x.id !== req.params.id);
  save();
  res.json({ ok: true });
}));

// ---------- multicam ----------
app.post("/api/multicam", wrap((req, res) => {
  const { name, assetIds, method, thorough } = req.body as { name?: string; assetIds: string[]; method?: SyncMethod; thorough?: boolean };
  const assets = assetIds.map((aid) => db.media.find((m) => m.id === aid)).filter(Boolean) as MediaAsset[];
  const job = startJob("multicam", async (u) => {
    const g = await createMulticam(name || `Multicam ${db.multicams.length + 1}`, assets, u, { method, thorough });
    db.multicams.push(g);
    save();
    return g;
  });
  job.label = name || "Multicam";
  res.json({ jobId: job.id });
}));
app.put("/api/multicam/:id", wrap((req, res) => {
  const g = db.multicams.find((x) => x.id === req.params.id);
  if (!g) throw new Error("No such multicam");
  const b = (req.body ?? {}) as Partial<MulticamGroup>;
  // simple settings only; files and offsets change through /clips so the timeline can follow
  if (typeof b.name === "string" && b.name.trim()) g.name = b.name.trim();
  for (const k of ["mainAudio", "wideAngle", "mainAngle", "colorRef"] as const) {
    if (!(k in b)) continue;
    const v = b[k];
    if (v === null || v === undefined || (typeof v === "number" && g.angles[v])) (g as unknown as Record<string, unknown>)[k] = v;
  }
  if (Array.isArray(b.angles)) b.angles.forEach((a, i) => {
    if (!g.angles[i]) return;
    if (typeof a.label === "string" && a.label.trim()) g.angles[i].label = a.label.trim().slice(0, 40);
    if ("grade" in a) { const gr = cleanGrade(a.grade); if (gr) g.angles[i].grade = gr; else delete g.angles[i].grade; }
    if ("voiceFrom" in a) { if (typeof a.voiceFrom === "number" && g.angles[a.voiceFrom]) g.angles[i].voiceFrom = a.voiceFrom; else delete g.angles[i].voiceFrom; }
  });
  if (b.fileGrade && typeof b.fileGrade === "object") {
    const ids = new Set(g.angles.flatMap((a) => angleClips(a).map((c) => c.assetId)));
    const out: Record<string, ColorGrade> = {};
    for (const [k, v] of Object.entries(b.fileGrade)) { const gr = cleanGrade(v); if (gr && ids.has(k)) out[k] = gr; }
    if (Object.keys(out).length) g.fileGrade = out; else delete g.fileGrade;
  }
  save();
  res.json(g);
}));
/** A color grade from the editor, clamped; null when missing or neutral. */
function cleanGrade(v: unknown): ColorGrade | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const num = (k: string, d: number, lo: number, hi: number) => { const x = Number(o[k]); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : d; };
  const gr = { exposure: num("exposure", 0, -2, 2), contrast: num("contrast", 1, 0.3, 2), saturation: num("saturation", 1, 0, 2.5), temp: num("temp", 0, -1, 1), tint: num("tint", 0, -1, 1) };
  return isNeutral(gr) ? null : gr;
}
app.post("/api/multicam/:id/clips", wrap(async (req, res) => {
  const g = db.multicams.find((x) => x.id === req.params.id);
  if (!g) throw new Error("No such multicam");
  const draft = structuredClone(g);
  const r = editClips(draft, db.media, (req.body?.edits ?? []) as ClipEdit[]);
  // the sound source was taken out: pick the best of what's left
  if (typeof g.mainAudio === "number" && draft.mainAudio === undefined) await pickBestAudio(draft, db.media);
  Object.assign(g, draft);
  save();
  res.json({ group: g, ...r });
}));
app.post("/api/multicam/:id/add", wrap((req, res) => {
  const g = db.multicams.find((x) => x.id === req.params.id);
  if (!g) throw new Error("No such multicam");
  const { assetIds = [], method = "audio" } = (req.body ?? {}) as { assetIds?: string[]; method?: SyncMethod };
  const files = assetIds.map((aid) => db.media.find((m) => m.id === aid)).filter(Boolean) as MediaAsset[];
  if (!files.length) throw new Error("Pick clips to add");
  const job = startJob("multicam", async (u) => {
    const draft = structuredClone(g);
    const shift = await addToMulticam(draft, db.media, files, method, u);
    Object.assign(g, draft);
    save();
    return { group: g, shift };
  }, `Add to ${g.name}`);
  res.json({ jobId: job.id });
}));
app.post("/api/multicam/:id/best-audio", wrap(async (req, res) => {
  const g = db.multicams.find((x) => x.id === req.params.id);
  if (!g) throw new Error("No such multicam");
  await pickBestAudio(g, db.media);
  save();
  res.json(g);
}));
app.post("/api/multicam/:id/resync", wrap((req, res) => {
  const g = db.multicams.find((x) => x.id === req.params.id);
  if (!g) throw new Error("No such multicam");
  const { method = "audio", thorough = false } = (req.body ?? {}) as { method?: SyncMethod; thorough?: boolean };
  const job = startJob("multicam", async (u) => {
    const draft = structuredClone(g);
    const shift = await resyncMulticam(draft, db.media, method, thorough, u);
    Object.assign(g, draft);
    save();
    return { group: g, shift };
  }, `Re-sync ${g.name}`);
  res.json({ jobId: job.id });
}));
app.post("/api/multicam/:id/color-match", wrap((req, res) => {
  const g = db.multicams.find((x) => x.id === req.params.id);
  if (!g) throw new Error("No such multicam");
  const ref = Number.isInteger(req.body?.ref) ? Number(req.body.ref) : g.colorRef ?? g.mainAngle ?? 0;
  const job = startJob("multicam", async (u) => {
    u(0.2, "Matching camera colors");
    await colorMatch(g, db.media, ref);
    save();
    return g;
  }, `Color match ${g.name}`);
  res.json({ jobId: job.id });
}));
app.delete("/api/multicam/:id", wrap((req, res) => {
  db.multicams = db.multicams.filter((x) => x.id !== req.params.id);
  save();
  res.json({ ok: true });
}));

// ---------- timeline ----------
app.put("/api/timeline", wrap((req, res) => {
  db.timeline = req.body as Timeline;
  save();
  res.json({ ok: true });
}));
/** The edit as a small file, to open in another copy of the project. */
app.post("/api/edit/save", wrap((req, res) => {
  const tl = (req.body?.timeline as Timeline) ?? db.timeline!;
  res.json(saveEdit(tl, db.cuts.map((c) => (c.id === db.cutId ? { ...c, timeline: tl } : c))));
}));
/** Keeps a set of finished edits side by side, with one of them on the timeline. */
function setCuts(cuts: { name: string; timeline: Timeline }[] | undefined, open: Timeline) {
  db.cuts = (cuts ?? []).map((c) => ({ id: id("cut"), name: c.name, timeline: c.timeline }));
  const now = JSON.stringify(open);
  db.timeline = JSON.parse(now) as Timeline;
  db.cutId = db.cuts.find((c) => JSON.stringify(c.timeline) === now)?.id ?? db.cuts[0]?.id ?? null;
  save();
}
/** Switches to another of the finished edits; the one on the timeline is kept as it is now. */
app.post("/api/cuts/open", wrap((req, res) => {
  const { cutId, timeline } = req.body as { cutId: string; timeline?: Timeline };
  const next = db.cuts.find((c) => c.id === cutId), now = db.cuts.find((c) => c.id === db.cutId);
  if (!next) throw new Error("That video isn't here any more");
  if (now) now.timeline = structuredClone(timeline ?? db.timeline!);
  db.timeline = structuredClone(next.timeline);
  db.cutId = next.id;
  save();
  res.json({ timeline: db.timeline });
}));
app.get("/api/memes", (_req, res) => { res.json(memeList()); });
app.post("/api/memes/insert", wrap(async (req, res) => {
  const { meme, timeline, at, cutaway, text } = req.body as { meme: string; timeline: Timeline; at: number; cutaway?: boolean; text?: string };
  const tl = structuredClone(timeline), wrong = await handEdit(tl, { op: "insert_meme", source: meme, start: at, cutaway, text }, ctx());
  if (wrong) throw new Error(wrong);
  db.timeline = tl;
  save();
  res.json({ timeline: tl });
}));
app.post("/api/edit/open", wrap(async (req, res) => {
  const r = await openEdit(req.body as EditFile);
  setCuts(r.cuts, r.timeline);
  res.json(r);
}));
app.post("/api/timeline/append", wrap((req, res) => {
  const tl = (req.body.timeline as Timeline) ?? db.timeline!;
  appendSource(tl, req.body as { assetId?: string; multicamId?: string }, ctx());
  db.timeline = tl;
  save();
  res.json(tl);
}));
/**
 * Which side of the edit's sound has the voice: measures the files the sound comes from (weighted by how much
 * of the edit each covers) and suggests a channel fix when one side is near silent.
 */
app.post("/api/audio/check", wrap(async (req, res) => {
  const tl = (req.body?.timeline as Timeline) ?? db.timeline;
  const v1 = tl?.tracks.find((t) => t.id === "V1");
  const weight = new Map<string, number>();
  for (const c of v1?.items ?? []) {
    if (c.type !== "clip") continue;
    const steps = Math.max(1, Math.min(30, Math.round(c.duration / 5)));
    for (let k = 0; k < steps; k++) {
      const r = resolveAudio(c, c.srcIn + ((k + 0.5) / steps) * c.duration, ctx());
      if (r?.asset.hasAudio) weight.set(r.asset.id, (weight.get(r.asset.id) ?? 0) + c.duration / steps);
    }
  }
  if (!weight.size) { res.json({ suggest: null, note: "No sound on the timeline yet." }); return; }
  let L = 0, R = 0, W = 0, stereo = false;
  const files: { name: string; channels: number; left: number; right: number }[] = [];
  for (const [id, w] of weight) {
    const a = db.media.find((m) => m.id === id)!;
    if (!a.channelLevels) {
      try { a.channelLevels = await channelLevels(assetPath(a)); save(); } catch (e) { console.warn("channels", a.name, (e as Error).message); continue; }
    }
    const lv = a.channelLevels;
    files.push({ name: a.name, ...lv });
    if (lv.channels >= 2) stereo = true;
    // average in power so a loud side isn't dragged down by a quiet file
    L += w * Math.pow(10, lv.left / 10); R += w * Math.pow(10, lv.right / 10); W += w;
  }
  if (!W) { res.json({ suggest: null, note: "Couldn't measure the sound." }); return; }
  const left = Math.round(10 * Math.log10(L / W + 1e-12) * 10) / 10, right = Math.round(10 * Math.log10(R / W + 1e-12) * 10) / 10;
  const diff = left - right;
  let suggest: "stereo" | "left" | "right" = "stereo", note: string;
  if (!stereo) note = "The sound is mono, so it already plays on both sides.";
  else if (diff <= -15) { suggest = "right"; note = `The left side is almost silent (${left} dB vs ${right} dB on the right). Fill left with right.`; }
  else if (diff >= 15) { suggest = "left"; note = `The right side is almost silent (${right} dB vs ${left} dB on the left). Fill right with left.`; }
  else if (Math.abs(diff) >= 6) note = `One side is ${Math.abs(diff).toFixed(0)} dB quieter (left ${left} dB, right ${right} dB). If two people are on separate sides, try Mono.`;
  else note = `Both sides have sound (left ${left} dB, right ${right} dB). No fill needed.`;
  res.json({ suggest, left, right, note, files });
}));
app.post("/api/timeline/captions", wrap((req, res) => {
  const tl = req.body.timeline as Timeline;
  buildCaptionCues(tl, ctx());
  db.timeline = tl;
  save();
  res.json(tl);
}));

app.post("/api/prompt", wrap((req, res) => {
  const body = req.body as { prompt: string; timeline: Timeline; presetId?: string; selectedItemIds?: string[]; playhead?: number; regions?: Region[]; history?: { prompt: string; explanation: string[] }[] };
  if (!body.prompt?.trim()) throw new Error("Describe your editing idea first");
  const tl = body.timeline ?? db.timeline!;
  const selected = body.selectedItemIds ?? [];
  // "make this reality style": a whole-show request, not a change to the current cut
  const book = formatIn(body.prompt);
  const whole = !tl.tracks.find((t) => t.id === "V1")?.items.length || /\b(make|turn|edit|cut|create|build|give|do|put)\b/i.test(body.prompt) && /\b(this|it|these|all|everything|footage|clips|videos?|movie|show|episode|style|trip)\b/i.test(body.prompt);
  if (book && whole && !selected.length && db.media.length) {
    const job = startJob("prompt", async (u) => {
      await settled(db.media, u);
      const o: StoryOptions = { brief: body.prompt, seconds: lengthIn(body.prompt), ...wordsIn(body.prompt), aspect: /\b(vertical|tiktok|reels?|shorts?|9:16)\b/i.test(body.prompt) ? "9:16" : /\b(widescreen|horizontal|landscape|16:9)\b/i.test(body.prompt) ? "16:9" : undefined, memory: rules() };
      const r = await makeStory(db.media.filter((m) => !m.builtIn), book, o, ctx(), (p, m) => u(p * 0.75, m));
      await enliven(r, body.prompt, (p, m) => u(0.75 + p * 0.24, m));
      return keepStory(r, book.id, o);
    }, `${book.name} · ${body.prompt.slice(0, 40)}`);
    res.json({ jobId: job.id });
    return;
  }
  // "make 10 clips from my stream": short videos out of the longest recording
  const clips = body.prompt.match(/\b(?:make|cut|give me|create|get|turn .* into|pull|find)\b.*?\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|a few|some|several)?\s*(?:\w+ ){0,2}(?:clips|shorts|reels|tiktoks)\b/i), long = clips && [...db.media].filter((m) => !m.builtIn && m.hasVideo !== false && (m.transcript?.words.length ?? 0) > 60 && m.duration > 90).sort((a, b) => b.duration - a.duration)[0];
  if (clips && long && !selected.length && db.media.filter((m) => !m.builtIn && m.hasVideo !== false).length < 8) {
    const n = Number(clips[1]) || ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"].indexOf((clips[1] ?? "").toLowerCase()) + 1 || 4;
    const job = startJob("prompt", (u) => shorts(long, { count: Math.min(12, n), prompt: body.prompt }, u), body.prompt.slice(0, 60));
    res.json({ jobId: job.id });
    return;
  }
  const again = !selected.length ? recount(body.prompt) : null, style = again && playbook(db.lastStory!.mode);
  if (again && style) {
    const job = startJob("prompt", async (u) => {
      const mine = db.media.filter((m) => !m.builtIn);
      await settled(mine, u);
      const r = await makeStory(mine, style, { ...again, memory: rules() }, ctx(), (p, m) => u(p * 0.75, m));
      await enliven(r, again.brief, (p, m) => u(0.75 + p * 0.24, m));
      return keepStory(r, style.id, again);
    }, `${style.name} · ${body.prompt.slice(0, 40)}`);
    res.json({ jobId: job.id });
    return;
  }
  const job = startJob("prompt", async (u) => {
    let frame: { jpeg: Buffer; time: number } | undefined;
    if (aiEnabled()) {
      u(0.05, "Looking at the frame");
      frame = await frameAt(tl, selected, body.playhead ?? 0).catch(() => undefined);
    }
    u(0.1, aiEnabled() ? `${aiName()} is planning the edit` : "Applying rules");
    const result = await runPrompt(
      { prompt: body.prompt, timeline: tl, presets: db.presets, presetId: body.presetId, selectedItemIds: selected, playhead: body.playhead ?? 0, regions: body.regions, history: (body.history ?? []).slice(-6), frame, memory: rules(), tell: (p, m) => u(0.1 + p * 0.88, m) },
      ctx(),
    );
    db.timeline = result.timeline;
    save();
    return result;
  });
  job.label = body.prompt.slice(0, 60);
  res.json({ jobId: job.id });
}));

/** Files still being studied, and files whose words are still being written down. */
function unfinished(assets: MediaAsset[]) {
  const busy = new Set(listJobs().filter((j) => j.status === "running" && (j.kind === "analyze" || j.kind === "transcribe")).map((j) => j.label));
  return { study: assets.filter((a) => !a.analysis && busy.has(a.name)).length, hear: assets.filter((a) => a.analysis && !a.transcript && transcribeJobs.has(a.id)).length };
}
/** Waits until everything a story edit needs is in: studying and transcripts still running for these files. */
async function settled(assets: MediaAsset[], u: (p: number, m: string) => void) {
  for (;;) {
    const { study, hear } = unfinished(assets);
    if (!study && !hear) return;
    u(0.02, study ? `Waiting for ${study} of ${assets.length} clips to be studied` : `Writing down what's said: ${hear} clip${hear === 1 ? "" : "s"} to go`);
    await new Promise((r) => setTimeout(r, 1500));
  }
}
/** "10 minute", "45 sec": the length asked for in a sentence. */
const COUNT: Record<string, string> = { one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", fifteen: "15", twenty: "20", thirty: "30", sixty: "60", ninety: "90" };
function lengthIn(text?: string): number | null {
  const m = /(\d+(?:\.\d+)?)\s*-?\s*(min|sec|hour)/i.exec((text ?? "").replace(/\b[a-z]+\b/gi, (w) => COUNT[w.toLowerCase()] ?? w));
  return m ? Number(m[1]) * ({ min: 60, sec: 1, hour: 3600 } as Record<string, number>)[m[2].toLowerCase()] : null;
}

/** "3 minutes or less", "3 or 4 episodes", "one video for each activity", "do both": how many videos, and whether the length is a ceiling. */
function wordsIn(said = ""): Pick<StoryOptions, "atMost" | "split" | "episodes"> {
  // "8 episodes is too many, make it 4": the number they don't want isn't the number they want
  const text = said.replace(/\b[a-z]+\b/gi, (w) => COUNT[w.toLowerCase()] ?? w).replace(/\b\d+ (?:episodes?|videos?|parts|clips|reels|shorts)?\s*(?:is|are|feels?|seems?)\s+(?:way |far |just )*(?:too (?:many|much)|a lot)\b/gi, "too many");
  const ITEM = "(?:episodes?|eps|videos?|parts|reels|shorts|posts)";
  const n = new RegExp(`(?<!\\b(?:made|filmed|shot|have|took|recorded|got) )\\b(\\d+)(?:\\s*(?:-|to|or)\\s*(\\d+))?\\s+(?:(?!min|sec|hour)\\w+ )?${ITEM}\\b(?!\\s+(?:per|for (?:each|every))\\b)`, "i").exec(text);
  const count = n ? [Number(n[1]), Number(n[2] ?? n[1])].sort((a, b) => a - b) as [number, number] : undefined;
  const each = /\b(?:video|clip|episode|reel|short|edit|1)s?\s+(?:per|for (?:each|every)(?: single)?|by)\s+(?:activity|event|day|part|thing|round|game)\b|\b(?:each|every)(?: single)? (?:activity|event|thing|game)\b[^.]{0,30}\b(?:own|separate|its) (?:own )?(?:video|episode|reel)\b/i.test(text);
  const few = /\b(?:split|separate|break|divide)\w*\b[^.]{0,40}\b(?:activit(?:y|ies)|episodes?|parts|videos|events)\b|\b(?:episodes|a series|mini[- ]?series|multiple videos|several videos|(?:a few|a couple of|some) (?:\w+ )?(?:videos|reels|shorts))\b/i.test(text);
  const one = /\b(?:just|only|as|into|make it|make) (?:1|a single) (?:\w+ )?(?:video|edit|reel)\b(?!\s+(?:per|for (?:each|every))\b)/i.test(text) || count?.[1] === 1;
  const both = (each || few || !!count) && (/\bboth\b/i.test(text) || /\b(?:and|plus|also)\b[^.]{0,30}\b(?:1|a|full|whole|main|single) (?:\w+ ){0,3}(?:video|version|edit)\b[^.]{0,40}\b(?:everything|all|whole)\b/i.test(text));
  const split: StoryOptions["split"] = both ? "both" : one ? "one" : count ? "series" : each ? "activities" : few ? "series" : undefined;
  return {
    ...(/\bor (?:less|under|shorter)\b|\b(?:under|at most|no (?:more|longer) than|max(?:imum)?|less than|within|up to)\b/i.test(text) ? { atMost: true } : {}),
    ...(split ? { split } : {}), ...(count && count[1] > 1 ? { episodes: [Math.max(1, Math.min(count[0], 30)), Math.min(count[1], 30)] as [number, number] } : {}),
  };
}
/**
 * "8 is too many, make it 3 or 4", "one for every activity instead": the finished series again, with another number.
 * What was asked for the first time still counts, and so does anything else in the new sentence.
 */
function recount(prompt: string): StoryOptions | null {
  const last = db.lastStory;
  if (!last || !/\b(?:episodes?|eps|series|videos?|parts|reels|activity)\b/i.test(prompt) || !/\b(?:make|do|want|cut|give|need|instead|combine|merge|fewer|less|more|too (?:many|much)|split|turn|put|just|only)\b/i.test(prompt)) return null;
  const w = wordsIn(prompt), now = Math.max(1, db.cuts.length);
  const open = !w.split || (w.split === "series" && !w.episodes);
  const drop = /\b(?:don'?t|do not) (?:need|want)\b[^.]{0,40}\b(?:episode|video)\b|\b(?:drop|lose|skip) (?:the )?[\w ]{0,20}\b(?:episode|video)\b/i.test(prompt);
  const fold = /\b(?:put|move|work|fold|add|merge)\b[^.]{0,50}\b(?:in|into|to|with|of) (?:the )?(?:last|first|second|third|fourth|next|other|previous) (?:episode|video|part|1)\b/i.test(prompt);
  // "make it 3", "she wants like 3 or 4": the number without the word
  const bare = /\b(?:make it|make|do|wants?|like|to|just|only|need|maybe) (\d+)(?:\s*(?:-|to|or)\s*(\d+))?\b(?!\s*(?:min|sec|hour|%|x\b|times|episode|video))/i.exec(prompt.replace(/\b[a-z]+\b/gi, (x) => COUNT[x.toLowerCase()] ?? x));
  if (open && bare && Number(bare[1]) <= 30) { const a = Number(bare[1]), b = Number(bare[2] ?? a); w.split = b > 1 ? "series" : "one"; if (b > 1) w.episodes = [Math.min(a, b), Math.max(a, b)]; }
  else if (open && now > 1 && (drop || fold)) { const n = now - (drop ? 1 : 0); w.split = "series"; w.episodes = [n, n]; }
  else if (open && now > 1 && /\b(?:fewer|less|combine|merge|too (?:many|much))\b/i.test(prompt)) { w.split = "series"; w.episodes = [Math.max(1, Math.min(3, now - 2)), Math.max(2, Math.min(4, now - 1))]; }
  else if (open && now > 1 && /\bmore (?:episodes?|eps|videos?|parts|reels)\b/i.test(prompt)) { w.split = "series"; w.episodes = [now + 1, now + 3]; }
  if (!w.split) return null;
  const { episodes: _, ...before } = last.options;
  return { ...before, ...w, ...(lengthIn(prompt) ? { seconds: lengthIn(prompt) } : {}), brief: `${before.brief ? before.brief + "\n" : ""}Asked for after seeing the first cut (this wins): ${prompt}` };
}
/** A finished story goes on the timeline; a series is kept side by side. */
/** Asked for a plain edit: nothing gets acted out. */
const PLAIN = /\b(?:plain|simple|clean|natural|no (?:effects?|scenes?|graphics)|without (?:effects?|graphics)|minimal)\b/i;
/** The best confessional of every episode acts out what is said. */
async function enliven(r: StoryResult, said: string | undefined, u: (p: number, m: string) => void) {
  if (PLAIN.test(said ?? "")) return;
  const all = r.cuts?.length ? r.cuts.map((c) => c.timeline) : [r.timeline], open = JSON.stringify(r.timeline), k = all.findIndex((t) => JSON.stringify(t) === open);
  for (const [i, tl] of all.entries()) await actOutBest(tl, ctx(), (p, m) => u((i + p) / all.length, m), { all: false, most: timelineDuration(tl) > 100 ? 2 : 1 }).catch((e) => console.warn("acting out:", (e as Error).message));
  if (k >= 0) r.timeline = structuredClone(all[k]);
}
function keepStory(r: StoryResult, mode: string, options: StoryOptions): StoryResult {
  db.lastStory = { mode, options: { ...options, memory: undefined } };
  setCuts(r.cuts, r.timeline);
  return { ...r, cuts: undefined };
}

/** No style picked: cut the way the user has been cutting (learned from approved edits), else like a careful human editor. */
function defaultParams(): PlanParams {
  const mine = db.presets.find((p) => p.source.kind === "learned")?.profile.dna;
  const dna = mine ?? DEFAULT_DNA;
  const shot = dna.shotLengths.reduce((s, x) => s + x, 0) / Math.max(1, dna.shotLengths.length);
  return {
    targetShotLength: Math.round(shot * 10) / 10,
    silenceTrim: { enabled: true, minSilence: 0.45, padding: Math.round(((dna.padBefore + dna.padAfter) / 2) * 100) / 100 },
    punchIns: { enabled: dna.zoomShare > 0.06, scale: dna.zoomScale, everyNShots: Math.max(1, Math.round(1 / Math.max(0.1, dna.zoomShare))) },
    color: { brightness: 0, contrast: 1.05, saturation: 1.1, warmth: 0.1 }, aspect: "16:9", captions: { style: "none", position: "bottom" },
    transition: "hard-cut", maxDuration: null, multicamAutoSwitch: true, ...(mine ? { dna: mine } : {}),
  };
}

/** What the footage is, kept until the footage changes. */
let known: { key: string; guess: Promise<VideoGuess[]> } | null = null;
function guessKind(assets: MediaAsset[], look = true): Promise<VideoGuess[]> {
  const mine = assets.filter((m) => !m.builtIn);
  // clips are still coming in: only what can be measured, Claude looks once when they are all here
  if (!look) return recognize(mine, db.multicams, [], false);
  const key = [...mine.map((m) => `${m.id}${m.transcript ? "t" : ""}${m.analysis ? "a" : ""}`).sort(), ...db.multicams.map((g) => g.id)].join();
  if (known?.key !== key) known = { key, guess: recognize(mine, db.multicams, rules()) };
  return known.guess;
}
app.get("/api/recognize", wrap(async (_req, res) => {
  const mine = db.media.filter((m) => !m.builtIn), { study, hear } = unfinished(mine), options = await guessKind(mine, !study && !hear);
  res.json({ options, pending: study + hear, clear: isClear(options), aspect: footageAspect(mine), clips: mine.filter((m) => m.hasVideo !== false).length } satisfies Recognized);
}));

/**
 * One-click edit: lays all chosen footage on V1 (multicam groups instead of their angles),
 * then applies a saved style or a clean default, optional captions, format and length cap.
 */
app.post("/api/autoedit", wrap((req, res) => {
  const body = req.body as { assetIds?: string[]; presetId?: string; aspect?: Aspect; captions?: boolean; maxDuration?: number | null; prompt?: string; history?: { prompt: string; explanation: string[] }[]; mode?: "auto" | VideoGuess["mode"]; tightenSilence?: boolean; title?: string; cast?: string; split?: StoryOptions["split"]; episodes?: [number, number] };
  const preset = body.presetId ? db.presets.find((p) => p.id === body.presetId) : undefined;
  if (body.presetId && !preset) throw new Error("That style no longer exists");
  const wanted = body.assetIds?.length ? new Set(body.assetIds) : new Set(db.media.filter((m) => !m.builtIn).map((m) => m.id)); // songs and memes the editor fetched are not footage
  if (!wanted.size) throw new Error("Import some footage first");
  // "reality style" typed anywhere, or picked: the story editor builds it from all the footage
  const book = playbook(body.mode) ?? (body.mode === undefined || body.mode === "auto" ? formatIn(body.prompt) : undefined);
  const assets = db.media.filter((m) => wanted.has(m.id));
  const story = async (style: Playbook, u: (p: number, m: string) => void, why?: string) => {
    await settled(assets, u);
    const o: StoryOptions = { brief: body.prompt, title: body.title, cast: body.cast, seconds: body.maxDuration ?? (playbook(body.mode) && !wordsIn(body.prompt).atMost ? null : lengthIn(body.prompt)), ...wordsIn(body.prompt), ...(body.split ? { split: body.split, episodes: body.split === "series" ? wordsIn(body.prompt).episodes : undefined } : {}), aspect: body.aspect, captions: body.captions, memory: rules() };
    const r = await makeStory(assets, style, o, ctx(), (p, m) => u(p * 0.75, m));
    await enliven(r, body.prompt, (p, m) => u(0.75 + p * 0.24, m));
    if (why) r.explanation.unshift(why);
    return keepStory(r, style.id, o);
  };
  if (book) {
    const job = startJob("autoedit", (u) => story(book, u), `Auto edit · ${book.name}`);
    res.json({ jobId: job.id });
    return;
  }
  const job = startJob("autoedit", async (u) => {
    // nothing picked: look at the footage and make what it was filmed for
    if ((body.mode ?? "auto") === "auto" && !preset && !body.maxDuration) {
      await settled(assets, u);
      u(0.04, "Working out what kind of video this is");
      const [best] = await guessKind(assets), style = playbook(best?.mode);
      if (best && style && best.sure >= 0.5) return story(style, u, `This looks like a ${style.name.toLowerCase()}, so it was cut as one. ${best.why}`);
      if (best) body.mode = best.sure >= 0.5 ? best.mode : body.mode;
    }
    u(0.1, "Laying out your footage");
    const tl = emptyTimeline();
    const inGroup = new Set<string>();
    for (const g of db.multicams) {
      if (flatClips(g).some((c) => wanted.has(c.assetId))) { appendSource(tl, { multicamId: g.id }, ctx()); flatClips(g).forEach((c) => inGroup.add(c.assetId)); }
    }
    for (const m of [...db.media].sort((a, b) => a.createdAt - b.createdAt)) {
      // loose audio files (music, voice-overs) go on audio tracks by hand, not on the picture track
      if (wanted.has(m.id) && !inGroup.has(m.id) && m.hasVideo !== false && !m.photo) appendSource(tl, { assetId: m.id }, ctx());
    }
    if (!tl.tracks.find((t) => t.id === "V1")?.items.length) throw new Error("No video to edit yet. Import footage (audio files go on an audio track).");
    u(0.4, preset ? `Applying "${preset.name}"` : "Tightening the cut");
    const params: PlanParams = preset
      ? profileToParams(preset.profile)
      : defaultParams();
    // no shape picked: a style brings its own, otherwise the way it was filmed decides
    const filmed = footageAspect(db.media.filter((m) => wanted.has(m.id))) ?? "16:9";
    if (body.aspect) params.aspect = body.aspect;
    else if (!preset) params.aspect = filmed;
    if (body.captions === true && params.captions.style === "none") params.captions = { style: "bold-pop", position: params.aspect === "9:16" ? "center" : "bottom" };
    if (body.captions === false) params.captions = { ...params.captions, style: "none" };
    if (body.maxDuration) params.maxDuration = body.maxDuration;
    // Full-length conversations get the podcast edit: a multicam or long footage, no length cap, no style picked.
    const footage = tl.tracks.find((t) => t.id === "V1")!.items.reduce((s, i) => s + i.duration, 0);
    const looksLikePodcast = !preset && !body.maxDuration && (tl.tracks.find((t) => t.id === "V1")!.items.some((i) => i.type === "clip" && i.multicamId) || footage > 15 * 60);
    if (body.mode === "podcast" || (body.mode !== "standard" && looksLikePodcast)) {
      if (params.mode !== "podcast") {
        params.mode = "podcast";
        params.punchIns = { ...params.punchIns, enabled: false };
        params.silenceTrim = { enabled: false, minSilence: 4, padding: 0.6 };
        params.color = { brightness: 0, contrast: 1.04, saturation: 1.02, warmth: 0.05 };
        if (!body.aspect) params.aspect = filmed;
      }
      if (body.tightenSilence !== undefined) params.silenceTrim = { enabled: body.tightenSilence, minSilence: 4, padding: 0.6 };
    }
    let bounds: PodcastBounds | undefined;
    if (params.mode === "podcast") {
      bounds = new Map();
      for (const it of tl.tracks.find((t) => t.id === "V1")!.items) {
        if (it.type !== "clip") continue;
        const p = proposeBounds(it, ctx());
        let b: { start: number; end: number; reason?: string } = { start: p.start, end: p.end };
        if (aiEnabled()) {
          u(0.3, `${aiName()} is checking where the show starts and ends`);
          try { b = (await confirmBoundsWithAI(it, p, ctx())) ?? b; } catch (e) { console.warn("podcast trim check:", (e as Error).message); }
        }
        bounds.set(it.id, b);
      }
    }
    const explanation = applyStyle(tl, params, ctx(), bounds);
    if (preset) { tl.appliedPresetId = preset.id; explanation.unshift(`Used your "${preset.name}" style.`); }
    buildCaptionCues(tl, ctx());
    if (params.captions.style !== "none" && !tl.captionCues?.length) explanation.push(transcriptionEnabled() ? "Captions turn on once the clips finish transcribing." : "Captions need transcripts. Run npm run setup again to get the free speech engine.");
    let result = { timeline: tl, explanation, usedAI: false };
    // Pacing, format and color are already applied above; only run the recipe steps that add things (text, sounds, effects).
    const adds = /text|title|counter|ding|whoosh|pop sound|boom|riser|flash|sweep|glow|spotlight|shake|#\d|step \d|badge/i;
    const recipe = (preset?.breakdown?.recipe ?? []).filter((r) => adds.test(r));
    const extras = [body.prompt?.trim() ?? "", ...recipe].filter(Boolean).join(". Also: ");
    if (extras) {
      u(0.6, aiEnabled() ? `${aiName()} is adding text, sounds and effects` : "Adding text, sounds and effects");
      const extra = await runPrompt({ prompt: extras, timeline: tl, presets: [], selectedItemIds: [], playhead: 0, history: body.history ?? [], memory: rules() }, ctx());
      result = { timeline: extra.timeline, explanation: [...explanation, ...extra.explanation], usedAI: extra.usedAI };
    }
    // people talking to the camera: what they say comes to life. A full podcast stays as it was filmed, unless asked
    if (params.mode !== "podcast" && !PLAIN.test(body.prompt ?? "")) {
      const ideas = await actOutBest(result.timeline, ctx(), (p, m) => u(0.65 + p * 0.34, m)).catch((e) => { console.warn("acting out:", (e as Error).message); return []; });
      if (ideas.length) { result.explanation.push(...ideas.map((i) => `Acted out: ${i}`), 'Don\'t like one? Select it and say "another idea", or "back to plain".'); buildCaptionCues(result.timeline, ctx()); }
    }
    setCuts(undefined, result.timeline);
    return result;
  });
  job.label = preset ? `Auto edit · ${preset.name}` : body.mode === "podcast" ? "Auto edit · Podcast" : "Auto edit";
  res.json({ jobId: job.id });
}));

/** JPEG of what V1 shows at the playhead, or in the middle of the selected item. */
async function frameAt(tl: Timeline, selectedIds: string[], playhead: number) {
  const sel = tl.tracks.flatMap((t) => t.items).find((i) => selectedIds.includes(i.id));
  const time = sel ? sel.start + sel.duration / 2 : playhead;
  const v1 = tl.tracks.find((t) => t.id === "V1");
  const clip = v1?.items.find((i) => i.type === "clip" && time >= i.start && time < i.start + i.duration);
  if (!clip || clip.type !== "clip") return undefined;
  const r = resolveSource(clip, pictureAt(clip, time), ctx());
  if (!r || r.time < 0) return undefined;
  // frame exactly as the output shows it (aspect crop + zoom), so boxes Claude returns line up with the preview
  const [W, H] = frameSize(tl.aspect, 720);
  const z = Math.max(1, clip.zoom || 1);
  const vf = `scale=${Math.round((W * z) / 2) * 2}:${Math.round((H * z) / 2) * 2}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
  return { jpeg: await frameJpeg(assetPath(r.asset), r.time, 0, vf), time };
}

// ---------- clips ----------
/** Finds the best moments of a long video and finishes each one as its own short. */
async function shorts(asset: MediaAsset, o: { count: number; prompt?: string; minLen?: number; maxLen?: number; clips?: ClipSuggestion[] }, u: (p: number, m: string) => void) {
  await settled([asset], u);
  u(0.05, "Finding the best moments");
  const got = o.clips?.length ? { clips: o.clips, usedAI: aiEnabled() } : await findClips(asset, { minLen: o.minLen ?? 15, maxLen: o.maxLen ?? 45, count: o.count, prompt: o.prompt });
  if (!got.clips.length) throw new Error("I found no moment in there that stands on its own.");
  const cuts = await makeClips(asset, got.clips, defaultParams(), ctx(), (p, m) => u(0.12 + p * 0.86, m), o.prompt && o.prompt.split(/\s+/).length > 8 ? o.prompt : undefined);
  setCuts(cuts, cuts[0].timeline);
  return { timeline: db.timeline!, explanation: [`Made ${cuts.length} short ${cuts.length === 1 ? "video" : "videos"}, each with its own idea. Switch between them at the top of the page.`, ...cuts.map((c) => c.name)], usedAI: got.usedAI };
}
app.post("/api/clips/make", wrap((req, res) => {
  const { assetId, clips, prompt } = req.body as { assetId: string; clips: ClipSuggestion[]; prompt?: string };
  const asset = db.media.find((m) => m.id === assetId);
  if (!asset || !clips?.length) throw new Error("Pick the clips to make");
  res.json({ jobId: startJob("prompt", (u) => shorts(asset, { count: clips.length, clips: clips.slice(0, 12), prompt }, u), `Making ${clips.length} shorts`).id });
}));
/** Acts out one part of the edit, tries another idea, or puts the plain shots back. */
app.post("/api/scene", wrap((req, res) => {
  const { timeline, start, end, wish, plain } = req.body as { timeline: Timeline; start: number; end: number; wish?: string; plain?: boolean };
  const tl = structuredClone(timeline);
  if (!(end > start) || end - start > 40.5) throw new Error("Pick a part of 40 seconds or less where someone talks");
  const job = startJob("prompt", async (u) => {
    let says = "The plain shots are back.";
    if (plain) { const s = sceneHere(tl, ctx(), start + 0.02); if (!s) throw new Error("There is no scene there"); plainAgain(tl, s, ctx()); }
    else says = (await actOut(tl, start, end, ctx(), u, { wish: wish?.trim() || undefined })).says;
    buildCaptionCues(tl, ctx()); db.timeline = tl; save();
    return { timeline: tl, explanation: [says], usedAI: !plain && aiEnabled() };
  }, plain ? "Back to plain" : "Acting it out");
  res.json({ jobId: job.id });
}));
app.post("/api/clips", wrap((req, res) => {
  const { assetId, minLen = 15, maxLen = 60, count = 5, prompt } = req.body as { assetId: string; minLen?: number; maxLen?: number; count?: number; prompt?: string };
  const asset = db.media.find((m) => m.id === assetId);
  if (!asset) throw new Error("Pick a video");
  const job = startJob("clips", async (u) => {
    if (!asset.analysis) { u(0.1, "Analyzing"); asset.analysis = await analyze(assetPath(asset), asset.duration, asset.hasAudio, (p, m) => u(p * 0.6, m)); save(); }
    u(0.7, "Scoring moments");
    return findClips(asset, { minLen, maxLen, count, prompt });
  });
  job.label = "Finding highlights";
  res.json({ jobId: job.id });
}));

// ---------- export ----------
app.post("/api/learn/approve", wrap(async (req, res) => {
  const body = req.body as { timeline?: Timeline; prompts?: string[]; title?: string };
  const tl = body.timeline ?? db.timeline;
  if (!tl) throw new Error("Nothing to learn from yet");
  const L = await learnFromApproved(tl, body.prompts ?? [], body.title?.trim() || `Edit ${learnings().approvedCount + 1}`);
  res.json(L);
}));
app.put("/api/learn/memory", wrap((req, res) => {
  const { memory, told } = req.body as { memory?: string[]; told?: string[] };
  if (!Array.isArray(memory) && !Array.isArray(told)) throw new Error("memory must be a list");
  if (memory) learnings().memory = memory.map(String).filter((m) => m.trim()).slice(0, 30);
  if (told) learnings().told = told.map(String).filter((m) => m.trim()).slice(0, 40);
  save();
  res.json(learnings());
}));

app.post("/api/export", wrap((req, res) => {
  const { timeline, height, range } = req.body as { timeline?: Timeline; height?: number; range?: [number, number] };
  const tl = timeline ?? db.timeline!;
  buildCaptionCues(tl, ctx()); // captions follow the edit as it is now, never stale cues
  const job = startJob("export", async (u) => {
    const r = await renderTimeline(tl, ctx(), { height, range }, u);
    if (db.storage.clearCacheAfterExport) { try { clearCache(true); } catch (e) { console.warn("clear cache:", (e as Error).message); } }
    return { url: urlFor(r.file), name: path.basename(r.file), duration: r.duration, bytes: fs.statSync(r.file).size, notes: r.notes };
  }, "Export", "export");
  res.json({ jobId: job.id });
}));
/** Every finished video of this footage, one after the other. */
app.post("/api/export/all", wrap((req, res) => {
  const { timeline } = req.body as { timeline?: Timeline }, now = db.cuts.find((c) => c.id === db.cutId);
  if (now && timeline) now.timeline = structuredClone(timeline);
  if (db.cuts.length < 2) throw new Error("There is only one video to export");
  const cuts = structuredClone(db.cuts), job = startJob("export", async (u) => {
    const files: { name: string; url: string }[] = []; let last: Awaited<ReturnType<typeof renderTimeline>> | null = null, seconds = 0;
    for (const [k, c] of cuts.entries()) {
      buildCaptionCues(c.timeline, ctx());
      last = await renderTimeline(c.timeline, ctx(), { name: c.name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 50) || `video-${k + 1}` }, (p, m) => u((k + p) / cuts.length, `${k + 1} of ${cuts.length}: ${m}`));
      seconds += last.duration; files.push({ name: path.basename(last.file), url: urlFor(last.file) });
    }
    return { url: files[0].url, name: `${files.length} videos`, duration: seconds, bytes: 0, notes: last!.notes, files };
  }, "Export all", "export");
  res.json({ jobId: job.id });
}));
app.get("/api/exports", (_req, res) => {
  const files = fs.readdirSync(DIRS.exports).filter((f) => f.endsWith(".mp4")).sort().reverse();
  res.json(files.map((f) => ({ name: f, url: urlFor(path.join(DIRS.exports, f)) })));
});

// ---------- social ----------
app.post("/api/accounts", wrap((req, res) => {
  const { platform, handle } = req.body as Pick<SocialAccount, "platform" | "handle">;
  if (!platform || !handle) throw new Error("Pick a platform and enter your handle");
  const caps = platformCapabilities();
  const acct: SocialAccount = { id: id("acct"), platform, handle: handle.trim(), mode: caps[platform] ? "api" : "reminder", connected: true, createdAt: Date.now() };
  db.accounts.push(acct);
  save();
  res.json(acct);
}));
app.delete("/api/accounts/:id", wrap((req, res) => {
  db.accounts = db.accounts.filter((a) => a.id !== req.params.id);
  for (const p of db.posts) p.accountIds = p.accountIds.filter((a) => a !== req.params.id);
  save();
  res.json({ ok: true });
}));
app.post("/api/posts", wrap((req, res) => {
  const b = req.body as Partial<ScheduledPost>;
  const post: ScheduledPost = {
    id: id("post"), accountIds: b.accountIds ?? [], title: b.title ?? "", caption: b.caption ?? "", hashtags: b.hashtags ?? [],
    videoUrl: b.videoUrl, scheduledAt: b.scheduledAt ?? Date.now() + 3600_000, status: b.status === "draft" ? "draft" : "scheduled",
    log: [`${new Date().toISOString()} Created`], createdAt: Date.now(),
  };
  db.posts.push(post);
  save();
  res.json(post);
}));
app.put("/api/posts/:id", wrap((req, res) => {
  const p = db.posts.find((x) => x.id === req.params.id);
  if (!p) throw new Error("No such post");
  const { log: _l, id: _i, ...rest } = req.body as Partial<ScheduledPost>;
  Object.assign(p, rest);
  save();
  res.json(p);
}));
app.post("/api/posts/:id/publish", wrap(async (req, res) => {
  const p = db.posts.find((x) => x.id === req.params.id);
  if (!p) throw new Error("No such post");
  await publish(p);
  res.json(p);
}));
app.delete("/api/posts/:id", wrap((req, res) => {
  db.posts = db.posts.filter((x) => x.id !== req.params.id);
  save();
  res.json({ ok: true });
}));

// ---------- web app (production build) ----------
const webDist = path.resolve(process.cwd(), "../web/dist");
if (fs.existsSync(webDist)) {
  app.use(express.static(webDist));
  app.get(/^(?!\/api|\/files).*/, (_req, res) => res.sendFile(path.join(webDist, "index.html")));
}

// Errors from middleware (uploads, bad JSON) come back as readable JSON instead of a bare 500 page.
app.use((err: Error & { code?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error("Request error:", err);
  const msg = err.code === "LIMIT_FILE_SIZE" ? "That file is too large for the upload settings."
    : err.code === "ENOSPC" ? "Your disk is full, so the video couldn't be saved."
    : err.message || "Something went wrong on the server";
  if (!res.headersSent) res.status(err.code?.startsWith("LIMIT_") ? 413 : 500).json({ error: msg });
});
// Keep the editor running if one job hits an unexpected error.
process.on("uncaughtException", (e) => console.error("Unexpected error (server kept running):", e));
process.on("unhandledRejection", (e) => console.error("Unexpected rejection (server kept running):", e));

startScheduler();

/** Files imported by an older version: look up when they were filmed and their color format once, and make previews for any the browser can't show. */
void (async () => {
  for (const a of db.media.filter((m) => m.recordedFrom === undefined)) {
    const file = assetPath(a);
    if (!fs.existsSync(file)) continue;
    try {
      const info = await probe(file, a.name);
      const wasHdr = a.hdr;
      a.codec = info.codec; a.pixFmt = info.pixFmt; a.recordedAt = info.recordedAt; a.recordedFrom = info.recordedFrom ?? "file";
      if (info.hdr) a.hdr = info.hdr;
      if (info.sdMatrix) a.sdMatrix = true;
      if (a.srcPath) a.folder = path.basename(path.dirname(a.srcPath));
      save();
      // previews made before HDR was handled look washed out
      if (needsPreview(a, a.srcPath ?? a.name) && (!a.preview || (a.hdr && !wasHdr))) {
        const j = previewJob(a);
        while (j.status === "running") await new Promise((r) => setTimeout(r, 1000));
      }
    } catch (e) { console.warn("preview check", a.name, (e as Error).message); }
  }
  // previews made with an older HDR conversion show other colours than the export
  for (const a of db.media.filter((m) => m.hdr && m.preview && m.hdrLook !== HDR_LOOK)) {
    if (!fs.existsSync(assetPath(a))) continue;
    const j = previewJob(a);
    while (j.status === "running") await new Promise((r) => setTimeout(r, 1000));
  }
})();
const PORT = Number(process.env.PORT ?? 8787);
const server = app.listen(PORT, () => {
  console.log(`Stark Choppa server on http://localhost:${PORT}  (AI: ${aiInfo().mode === "free" ? "free, on this computer" : aiEnabled() ? "Claude, paid" : "off"}, transcription: ${transcriptionEnabled() ? "on" : "off"})`);
});
// Node cuts off requests after 5 minutes by default, which kills big uploads partway through.
server.requestTimeout = 0;
server.timeout = 0;
