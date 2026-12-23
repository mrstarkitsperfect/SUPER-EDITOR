// Disk space: link media in place instead of copying, see what the project folder holds,
// clear the cache, delete old exports, shrink imported footage to lightweight copies.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FsEntry, MediaAsset, StorageReport } from "../../shared/types.ts";
import { HDR_LOOK, HDR_TO_SDR, probe, run } from "./ffmpeg.ts";
import { PHOTO_EXT } from "./photo.ts";
import { DATA_DIR, DIRS, assetPath, db, fileFromUrl, urlFor } from "./store.ts";

export const MEDIA_EXT = /\.(mp4|mov|m4v|mkv|webm|avi|wmv|mts|m2ts|mxf|mpg|mpeg|3gp|flv|ts|wav|mp3|m4a|aac|flac|ogg|opus|wma|aif|aiff)$/i;

function dirSize(dir: string): number {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    try { total += e.isDirectory() ? dirSize(p) : fs.statSync(p).size; } catch { /* vanished */ }
  }
  return total;
}
const size = (f: string) => { try { return fs.statSync(f).size; } catch { return 0; } };

async function freeSpace(dir: string): Promise<number | null> {
  try { const s = await fs.promises.statfs(dir); return s.bavail * s.bsize; } catch { return null; }
}

export async function storageReport(): Promise<StorageReport> {
  const linkedAssets = db.media.filter((m) => m.srcPath);
  const exportFiles = fs.readdirSync(DIRS.exports).filter((f) => f.endsWith(".mp4")).map((f) => {
    const p = path.join(DIRS.exports, f);
    const st = fs.statSync(p);
    return { name: f, url: urlFor(p), bytes: st.size, createdAt: st.mtimeMs };
  }).sort((a, b) => b.createdAt - a.createdAt);
  return {
    dataDir: DATA_DIR,
    imported: dirSize(DIRS.media),
    exports: exportFiles.reduce((s, f) => s + f.bytes, 0),
    cache: dirSize(DIRS.tmp) + dirSize(DIRS.refs) + dirSize(DIRS.render),
    thumbs: dirSize(DIRS.thumbs) + dirSize(DIRS.previews),
    linked: linkedAssets.reduce((s, m) => s + size(m.srcPath!), 0),
    linkedMissing: linkedAssets.filter((m) => !fs.existsSync(m.srcPath!)).length,
    free: await freeSpace(DATA_DIR),
    exportFiles,
    shrinkable: db.media.filter((m) => !m.srcPath && !m.shrunk && m.hasVideo !== false)
      .map((m) => ({ id: m.id, name: m.name, bytes: size(assetPath(m)) }))
      .filter((x) => x.bytes > 50e6)
      .sort((a, b) => b.bytes - a.bytes),
    settings: db.storage,
  };
}

/**
 * Temp files from renders and transcription, and leftover reference downloads. Returns bytes freed.
 * `keepRender` leaves the last export's pieces, which make the next export of the same edit quick.
 */
export function clearCache(keepRender = false): number {
  let freed = 0;
  for (const dir of [DIRS.tmp, DIRS.refs, ...(keepRender ? [] : [DIRS.render])]) {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      // leave anything touched in the last 2 minutes: a render or download may be using it
      try { if (Date.now() - fs.statSync(p).mtimeMs < 120_000) continue; freed += fs.statSync(p).isDirectory() ? dirSize(p) : size(p); fs.rmSync(p, { recursive: true, force: true }); } catch { /* in use */ }
    }
  }
  // thumbnails of media that's gone
  const keep = new Set(db.media.map((m) => path.basename(m.thumb)));
  for (const f of fs.readdirSync(DIRS.thumbs)) if (!keep.has(f)) { freed += size(path.join(DIRS.thumbs, f)); fs.rmSync(path.join(DIRS.thumbs, f), { force: true }); }
  return freed;
}

export function deleteExport(name: string) {
  const p = path.join(DIRS.exports, path.basename(name));
  if (!p.startsWith(DIRS.exports) || !fs.existsSync(p)) throw new Error("No such export");
  const b = size(p);
  fs.rmSync(p, { force: true });
  return b;
}

/**
 * Replaces an imported file with a lightweight copy (720p H.264, CRF 26, AAC 160k): typically 5–15× smaller.
 * The project keeps working (same length, same sync); exports use the lighter footage until the original is relinked.
 */
export async function shrinkAsset(a: MediaAsset, onProgress?: (p: number, m: string) => void) {
  if (a.srcPath) throw new Error(`${a.name} is linked from your drive, so it doesn't use project space`);
  const src = fileFromUrl(a.url);
  const from = size(src);
  const tmp = path.join(DIRS.tmp, `${path.basename(src, path.extname(src))}.shrink.mp4`);
  const scale = (a.height > 720 ? `scale=-2:720` : "null") + (a.hdr ? "," + HDR_TO_SDR(a.hdr) : "");
  const r = await run("ffmpeg", [
    "-y", "-v", "error", "-stats", "-i", src, "-map", "0:v:0", "-map", "0:a?",
    "-vf", scale, "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", tmp,
  ], (line) => {
    const m = line.match(/time=(\d+):(\d+):([\d.]+)/);
    if (m && a.duration) onProgress?.(Math.min(0.99, (+m[1] * 3600 + +m[2] * 60 + +m[3]) / a.duration), `Shrinking ${a.name}`);
  });
  if (r.code !== 0) { fs.rmSync(tmp, { force: true }); throw new Error(`Couldn't shrink ${a.name}: ${r.stderr.slice(-300)}`); }
  const info = await probe(tmp);
  if (Math.abs(info.duration - a.duration) > 0.5) { fs.rmSync(tmp, { force: true }); throw new Error(`Shrunk copy of ${a.name} came out a different length; kept the original`); }
  const to = size(tmp);
  if (to >= from * 0.9) { fs.rmSync(tmp, { force: true }); return 0; }
  const dest = src.replace(/\.[^.]+$/, ".lite.mp4");
  fs.rmSync(src, { force: true });
  fs.renameSync(tmp, dest);
  a.url = urlFor(dest);
  a.width = info.width; a.height = info.height;
  delete a.hdr; // the light copy was converted to normal colour
  a.shrunk = { fromBytes: from, toBytes: to, at: Date.now() };
  return from - to;
}

/**
 * Makes the light H.264 copy the editor plays for files the browser can't decode (ProRes, 10-bit, HEVC, MXF...).
 * Same length and timing as the original, a keyframe every second so scrubbing is quick. Exports still use the original.
 */
export async function makePreview(a: MediaAsset, onProgress?: (p: number, m: string) => void) {
  const src = assetPath(a);
  if (!fs.existsSync(src)) throw new Error(a.srcPath ? `${a.name} isn't at ${a.srcPath} any more. Reconnect the drive or relink it.` : `${a.name} is missing from the project folder`);
  const out = path.join(DIRS.previews, `${a.id}.mp4`);
  const tmp = path.join(DIRS.tmp, `${a.id}.preview.mp4`);
  const gop = String(Math.max(1, Math.round(a.fps || 30)));
  const make = (hw: string[]) => run("ffmpeg", [
    "-y", "-v", "error", "-stats", ...hw, "-i", src, "-map", "0:v:0", "-map", "0:a:0?",
    "-vf", `scale=-2:'min(720,ih)'${a.hdr ? "," + HDR_TO_SDR(a.hdr) : ""},format=yuv420p`, "-fpsmax", "30", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-c:v", "libx264", "-preset", "veryfast", "-crf", "27",
    "-g", gop, "-keyint_min", gop, "-sc_threshold", "0",
    "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-movflags", "+faststart", tmp,
  ], (line) => {
    const m = line.match(/time=(\d+):(\d+):([\d.]+)/);
    if (m && a.duration) onProgress?.(Math.min(0.99, (+m[1] * 3600 + +m[2] * 60 + +m[3]) / a.duration), `Making a playable preview of ${a.name}`);
  });
  // the graphics card reads 4K phone video much faster; if it can't, the processor does it
  let r = await make(["-hwaccel", "auto"]);
  if (r.code !== 0) r = await make([]);
  if (r.code !== 0) { fs.rmSync(tmp, { force: true }); throw new Error(`Couldn't make a preview of ${a.name}: ${r.stderr.slice(-300)}`); }
  fs.renameSync(tmp, out);
  if (a.hdr) a.hdrLook = HDR_LOOK;
  a.preview = `${urlFor(out)}?v=${Date.now().toString(36)}`;
  return a.preview;
}

/**
 * Turns a clip that was filmed sideways, clockwise by 90, 180 or 270 degrees. Only the "which way is up" note in the file changes,
 * so it takes a second and loses no quality. A linked original is never touched: the turned clip is a copy inside the project.
 */
export async function turnVideo(a: MediaAsset, clockwise: number) {
  const by = ((Math.round(clockwise / 90) * 90) % 360 + 360) % 360;
  if (!by) return a;
  if (a.hasVideo === false) throw new Error(`${a.name} has no picture`);
  const src = assetPath(a);
  const j = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream_side_data=rotation:stream_tags=rotate", "-of", "json", src]);
  const s = (JSON.parse(j.stdout.toString() || "{}").streams ?? [])[0];
  const now = Number(s?.side_data_list?.find((x: { rotation?: number }) => x.rotation != null)?.rotation ?? 0); // counts the other way round
  const ext = /^\.(mov|m4v)$/i.test(path.extname(src)) ? path.extname(src) : ".mp4";
  const dest = path.join(DIRS.media, `${a.id}-turned-${Date.now().toString(36)}${ext}`);
  const r = await run("ffmpeg", ["-y", "-v", "error", "-display_rotation:v:0", String(((now - by) % 360 + 540) % 360 - 180), "-i", src, "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", "-movflags", "+faststart", dest]);
  if (r.code !== 0) { fs.rmSync(dest, { force: true }); throw new Error(`Couldn't turn ${a.name}: ${r.stderr.slice(-300)}`); }
  if (!a.srcPath) fs.rmSync(src, { force: true });
  delete a.srcPath;
  a.url = urlFor(dest);
  a.turned = ((a.turned ?? 0) + by) % 360 || undefined;
  const info = await probe(dest);
  a.width = info.width; a.height = info.height;
  if (a.preview) { delete a.preview; await makePreview(a); }
  return a;
}

/** Point an asset at its full-quality original on disk again (after shrinking or a moved drive). */
export async function relink(a: MediaAsset, file: string) {
  if (!fs.existsSync(file)) throw new Error("That file doesn't exist");
  const info = await probe(file);
  if (Math.abs(info.duration - a.duration) > 1) throw new Error(`That file is ${info.duration.toFixed(1)}s long but ${a.name} is ${a.duration.toFixed(1)}s. Pick the same recording.`);
  if (!a.srcPath && a.shrunk) fs.rmSync(fileFromUrl(a.url), { force: true });
  a.srcPath = path.resolve(file);
  a.url = `/files/ext/${a.id}`;
  a.width = info.width; a.height = info.height;
  if (info.hdr) a.hdr = info.hdr; else delete a.hdr;
  if (info.sdMatrix) a.sdMatrix = true; else delete a.sdMatrix;
  delete a.shrunk;
}

/** Moves imported files to a folder (another drive) and links them there, freeing the project drive. */
export async function moveOriginals(ids: string[], folder: string, onProgress?: (p: number, m: string) => void) {
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error("Pick a folder that exists");
  let freed = 0;
  const list = db.media.filter((m) => ids.includes(m.id) && !m.srcPath);
  for (const [i, a] of list.entries()) {
    onProgress?.(i / list.length, `Moving ${a.name}`);
    const src = fileFromUrl(a.url);
    let dest = path.join(folder, a.name.replace(/[\\/:*?"<>|]/g, "_"));
    if (!path.extname(dest)) dest += path.extname(src);
    for (let k = 2; fs.existsSync(dest); k++) dest = dest.replace(/( \(\d+\))?(\.[^.]+)$/, ` (${k})$2`);
    const b = size(src);
    try { fs.renameSync(src, dest); } catch { await fs.promises.copyFile(src, dest); if (size(dest) !== b) throw new Error(`Copy of ${a.name} is incomplete`); fs.rmSync(src, { force: true }); }
    a.srcPath = dest;
    a.url = `/files/ext/${a.id}`;
    freed += b;
  }
  return freed;
}

/** Every video and audio file in a folder and the folders inside it. */
export function mediaUnder(dir: string, limit = 2000): string[] {
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    let list: fs.Dirent[];
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      if (out.length >= limit || /^[.$]/.test(e.name) || /^(node_modules|__MACOSX)$/.test(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 6 && path.resolve(p) !== DATA_DIR) walk(p, depth + 1); }
      else if (MEDIA_EXT.test(e.name) || PHOTO_EXT.test(e.name)) out.push(p);
    }
  };
  walk(path.resolve(dir), 0);
  return out;
}

/** Folders and media files at `dir`, or the drives / home shortcuts when no dir is given. */
export function listDir(dir?: string): { path: string | null; parent: string | null; entries: FsEntry[] } {
  if (!dir) {
    const roots: FsEntry[] = [];
    const home = os.homedir();
    for (const n of ["Videos", "Movies", "Desktop", "Downloads", "Documents"]) {
      const p = path.join(home, n);
      if (fs.existsSync(p)) roots.push({ name: n, path: p, dir: true });
    }
    roots.push({ name: "Home", path: home, dir: true });
    if (process.platform === "win32") {
      for (const l of "CDEFGHIJKLMNOPQRSTUVWXYZ") if (fs.existsSync(`${l}:\\`)) roots.push({ name: `${l}: drive`, path: `${l}:\\`, dir: true });
    } else {
      roots.push({ name: "Computer", path: "/", dir: true });
      for (const base of ["/Volumes", "/media", "/mnt"]) if (fs.existsSync(base)) for (const v of fs.readdirSync(base)) roots.push({ name: v, path: path.join(base, v), dir: true });
    }
    return { path: null, parent: null, entries: roots };
  }
  const abs = path.resolve(dir);
  const entries: FsEntry[] = [];
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    if (e.name.startsWith(".") || e.name.startsWith("$")) continue;
    const p = path.join(abs, e.name);
    if (e.isDirectory()) entries.push({ name: e.name, path: p, dir: true });
    else if (MEDIA_EXT.test(e.name) || PHOTO_EXT.test(e.name)) entries.push({ name: e.name, path: p, dir: false, media: true, bytes: size(p) });
  }
  entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.dir ? -1 : 1));
  const parent = path.dirname(abs);
  return { path: abs, parent: parent === abs ? null : parent, entries };
}
