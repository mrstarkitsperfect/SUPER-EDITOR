import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Analysis, Range } from "../../shared/types.ts";

export interface RunResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/**
 * ffmpeg / ffprobe executables. Order: FFMPEG_PATH / FFPROBE_PATH from server/.env,
 * then the system install on PATH, then the copies bundled through npm
 * (ffmpeg-static / ffprobe-static), so a fresh Windows machine works without installing ffmpeg.
 */
let FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
let FFPROBE = process.env.FFPROBE_PATH || "ffprobe";

const works = async (cmd: string) => {
  try { return (await run(cmd, ["-version"])).code === 0; } catch { return false; }
};

function bundled(): { ffmpeg?: string; ffprobe?: string } {
  const req = createRequire(import.meta.url);
  const out: { ffmpeg?: string; ffprobe?: string } = {};
  try { out.ffmpeg = req("ffmpeg-static") as string; } catch { /* not installed */ }
  try { out.ffprobe = (req("ffprobe-static") as { path: string }).path; } catch { /* not installed */ }
  return out;
}

/** Path of the ffmpeg in use (yt-dlp needs it to merge downloads when ffmpeg is not on PATH). */
export const ffmpegPath = () => FFMPEG;

const filterLists = new Map<string, string>();
/** Whether the ffmpeg in use was built with a filter (some builds leave out text drawing or HDR conversion). */
export async function hasFilter(name: string, bin = FFMPEG): Promise<boolean> {
  if (!filterLists.has(bin)) filterLists.set(bin, (await run(bin, ["-hide_banner", "-filters"]).catch(() => null))?.stdout.toString() ?? "");
  return new RegExp(`^ \\S+ +${name} `, "m").test(filterLists.get(bin)!);
}
const fullBuild = async (bin: string) => (await hasFilter("ass", bin)) && (await hasFilter("zscale", bin));

/** Picks working ffmpeg/ffprobe binaries. Returns where they came from, or null when none work. */
export async function resolveFfmpeg(): Promise<string | null> {
  const b = bundled();
  if (await works(FFMPEG) && await works(FFPROBE)) {
    // an installed ffmpeg without text drawing or HDR conversion: the bundled one is better
    if (!(await fullBuild(FFMPEG)) && b.ffmpeg && fs.existsSync(b.ffmpeg) && await works(b.ffmpeg) && await fullBuild(b.ffmpeg)) { FFMPEG = b.ffmpeg; return "bundled"; }
    return process.env.FFMPEG_PATH ? "FFMPEG_PATH" : "system";
  }
  if (!(await works(FFMPEG)) && b.ffmpeg && fs.existsSync(b.ffmpeg)) FFMPEG = b.ffmpeg;
  if (!(await works(FFPROBE)) && b.ffprobe && fs.existsSync(b.ffprobe)) FFPROBE = b.ffprobe;
  return (await works(FFMPEG)) && (await works(FFPROBE)) ? "bundled" : null;
}

export function run(cmd: string, args: string[], onStderr?: (line: string) => void, cwd?: string): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const bin = cmd === "ffmpeg" ? FFMPEG : cmd === "ffprobe" ? FFPROBE : cmd;
    const p = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, ...(cwd ? { cwd } : {}) });
    const out: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (d: Buffer) => out.push(d));
    p.stderr.on("data", (d: Buffer) => {
      const s = d.toString();
      err += s;
      if (err.length > 4_000_000) err = err.slice(-2_000_000);
      if (onStderr) s.split(/\r?\n/).forEach((l) => l && onStderr(l));
    });
    p.on("error", (e: NodeJS.ErrnoException) =>
      reject(e.code === "ENOENT" ? new Error(`${cmd} was not found. Install ffmpeg and open a new terminal, or set ${cmd === "ffprobe" ? "FFPROBE_PATH" : "FFMPEG_PATH"} in server/.env to its full path.`) : e));
    p.on("close", (code) => resolve({ code: code ?? 1, stdout: Buffer.concat(out), stderr: err }));
  });
}

/**
 * HDR phone video (HLG or PQ) to normal colour. Run it after scaling down: PQ is slow on 4K.
 * HLG is made to be shown on normal screens as it is, so only its colours are converted. Tone mapping it
 * the way PQ needs turned skin orange, grass red and white blue.
 */
export const HDR_LOOK = 2; // raise it when the conversion below changes, so old previews are made again
export const HDR_TO_SDR = (kind: "hlg" | "pq") => kind === "hlg"
  ? "zscale=tin=bt2020-10:pin=bt2020:min=bt2020nc:rin=tv:t=bt709:m=bt709:p=bt709:r=tv:d=error_diffusion,format=yuv420p"
  : `zscale=tin=smpte2084:pin=bt2020:min=bt2020nc:rin=tv:t=linear:npl=203,format=gbrpf32le,zscale=p=bt709,tonemap=mobius:param=0.7:desat=0:peak=5,zscale=t=bt709:m=bt709:p=bt709:r=tv:d=error_diffusion,format=yuv420p`;

export interface ProbeInfo {
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  hasVideo: boolean;
  codec?: string;
  pixFmt?: string;
  hdr?: "hlg" | "pq";
  sdMatrix?: boolean;
  recordedAt?: number;
  recordedFrom?: "camera" | "name" | "file";
}

/**
 * When a clip was filmed. Phones write it in the file; clips that went through a messaging app often lose it,
 * so the file name is next (IMG_20261218_143022), then the file's own date.
 */
function recordedTime(j: any, file: string, name = path.basename(file)): Pick<ProbeInfo, "recordedAt" | "recordedFrom"> {
  const tags: Record<string, string>[] = [j.format?.tags ?? {}, ...(j.streams ?? []).map((s: any) => s.tags ?? {})];
  const sane = (t: number) => t > Date.UTC(2000, 0, 1) && t < Date.now() + 864e5;
  for (const key of ["com.apple.quicktime.creationdate", "creation_time", "date"]) for (const t of tags) {
    const v = t[key], ms = typeof v === "string" && v.length > 8 ? Date.parse(v) : NaN;
    if (sane(ms)) return { recordedAt: ms / 1000, recordedFrom: "camera" };
  }
  const m = /(20\d\d)[-_.]?([01]\d)[-_.]?([0-3]\d)(?:[-_. T]*(?:at )?([0-2]\d)[-_.:hH]?([0-5]\d)[-_.:mM]?([0-5]\d))?/.exec(name);
  if (m) {
    const [y, mo, d, h, mi, s] = m.slice(1).map((x) => (x == null ? 0 : Number(x)));
    // Google Pixel names are in universal time, the rest in local time
    const ms = /^PXL_/i.test(name) ? Date.UTC(y, mo - 1, d, h, mi, s) : new Date(y, mo - 1, d, h, mi, s).getTime();
    if (sane(ms) && m[4] != null) return { recordedAt: ms / 1000, recordedFrom: "name" };
  }
  try { return { recordedAt: fs.statSync(file).mtimeMs / 1000, recordedFrom: "file" }; } catch { return {}; }
}

export async function probe(file: string, name?: string): Promise<ProbeInfo> {
  const r = await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file]);
  if (r.code !== 0) throw new Error("ffprobe failed: " + r.stderr.slice(-500));
  const j = JSON.parse(r.stdout.toString());
  // cover art in mp3/m4a shows up as a one-frame "video" stream; it isn't footage
  const v = j.streams.find((s: any) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const a = j.streams.find((s: any) => s.codec_type === "audio");
  if (!v && !a) throw new Error("ffprobe failed: no video or audio stream found");
  const duration = Number(j.format.duration ?? v?.duration ?? a?.duration ?? 0);
  const when = recordedTime(j, file, name);
  if (!v) return { duration, width: 0, height: 0, fps: 30, hasAudio: true, hasVideo: false, ...when };
  const codec = String(v.codec_name ?? ""), pixFmt = String(v.pix_fmt ?? "");
  const [n, d] = String(v.avg_frame_rate || v.r_frame_rate || "30/1").split("/").map(Number);
  let width = v.width;
  let height = v.height;
  const rot = Number(v.tags?.rotate ?? v.side_data_list?.find((s: any) => s.rotation != null)?.rotation ?? 0);
  if (Math.abs(rot) === 90 || Math.abs(rot) === 270) [width, height] = [height, width];
  const hdr = v.color_transfer === "arib-std-b67" ? "hlg" as const : v.color_transfer === "smpte2084" ? "pq" as const : undefined;
  const sdMatrix = /smpte170m|bt470bg/.test(String(v.color_space ?? ""));
  return { duration, width, height, fps: d && n ? n / d : 30, hasAudio: !!a, hasVideo: true, codec, pixFmt, ...(hdr ? { hdr } : {}), ...(sdMatrix ? { sdMatrix } : {}), ...when };
}

/**
 * True when a browser likely can't show this video's picture (it would play black in the editor):
 * pro codecs (ProRes, DNxHD, MPEG-2, ...), 10-bit or 4:2:2 colour, HEVC (needs a hardware decoder),
 * or containers Chrome can't open. Exports always use the original file.
 */
export function needsPreview(info: { codec?: string; pixFmt?: string; hasVideo?: boolean }, file: string) {
  if (info.hasVideo === false || !info.codec) return false;
  if (!/^(h264|vp8|vp9|av1)$/.test(info.codec)) return true;
  if (info.pixFmt && !/^yuvj?420p$/.test(info.pixFmt)) return true;
  return /\.(avi|wmv|mts|m2ts|ts|mxf|mpg|mpeg|flv|3gp)$/i.test(file);
}

/** Waveform picture for audio-only files. */
export async function waveformThumb(file: string, out: string): Promise<void> {
  await run("ffmpeg", ["-y", "-v", "error", "-i", file, "-filter_complex", "aformat=channel_layouts=mono,showwavespic=s=320x180:colors=0x7c5cff|0x7c5cff,format=yuvj420p", "-frames:v", "1", "-q:v", "4", out]);
}

/** Mean R/G/B and luma spread of a frame, from a tiny raw RGB grab. */
export async function frameColor(file: string, at: number): Promise<{ r: number; g: number; b: number; sd: number } | null> {
  const r = await run("ffmpeg", ["-v", "error", "-ss", String(Math.max(0, at)), "-i", file, "-frames:v", "1", "-vf", "scale=96:54", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
  const px = r.stdout;
  const count = Math.floor(px.length / 3);
  if (count < 100) return null;
  let R = 0, G = 0, B = 0, L = 0, L2 = 0;
  for (let i = 0; i < count; i++) {
    const rr = px[i * 3], gg = px[i * 3 + 1], bb = px[i * 3 + 2];
    R += rr; G += gg; B += bb;
    const l = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
    L += l; L2 += l * l;
  }
  const mean = L / count;
  return { r: R / count, g: G / count, b: B / count, sd: Math.sqrt(Math.max(0, L2 / count - mean * mean)) };
}

export async function thumbnail(file: string, out: string, at: number, hdr?: "hlg" | "pq"): Promise<void> {
  await run("ffmpeg", ["-y", "-ss", String(Math.max(0, at)), "-i", file, "-frames:v", "1", "-vf", `scale=320:-2${hdr ? "," + HDR_TO_SDR(hdr) : ""}`, "-q:v", "4", out]);
}

export async function frameJpeg(file: string, at: number, width = 512, vf?: string): Promise<Buffer> {
  const r = await run("ffmpeg", [
    "-v", "error", "-ss", String(Math.max(0, at)), "-i", file, "-frames:v", "1",
    "-vf", vf ?? `scale=${width}:-2`, "-q:v", "5", "-f", "image2", "-c:v", "mjpeg", "pipe:1",
  ]);
  return r.stdout;
}

/** Hard-cut timestamps via the scene score filter. */
export async function detectScenes(file: string, threshold = 0.3): Promise<number[]> {
  const r = await run("ffmpeg", [
    "-hide_banner", "-i", file, "-an",
    "-vf", `scale=320:-2,select='gt(scene,${threshold})',showinfo`,
    "-f", "null", "-",
  ]);
  const times: number[] = [];
  for (const m of r.stderr.matchAll(/pts_time:([0-9.]+)/g)) times.push(Number(m[1]));
  // de-duplicate cuts closer than 0.25s (flashes)
  return times.filter((t, i) => i === 0 || t - times[i - 1] > 0.25);
}

export async function detectSilences(file: string, noiseDb = -32, minDur = 0.35): Promise<Range[]> {
  const r = await run("ffmpeg", ["-hide_banner", "-i", file, "-vn", "-af", `silencedetect=noise=${noiseDb}dB:d=${minDur}`, "-f", "null", "-"]);
  const out: Range[] = [];
  let start: number | null = null;
  for (const line of r.stderr.split("\n")) {
    const s = line.match(/silence_start: (-?[0-9.]+)/);
    const e = line.match(/silence_end: ([0-9.]+)/);
    if (s) start = Math.max(0, Number(s[1]));
    if (e && start != null) {
      out.push({ start, end: Number(e[1]) });
      start = null;
    }
  }
  return out;
}

export async function loudness(file: string): Promise<number | null> {
  const r = await run("ffmpeg", ["-hide_banner", "-i", file, "-vn", "-af", "ebur128", "-f", "null", "-"]);
  const m = [...r.stderr.matchAll(/I:\s+(-?[0-9.]+) LUFS/g)].pop();
  return m ? Number(m[1]) : null;
}

/** Mono PCM at `rate` Hz as Float32. */
export async function pcm(file: string, rate: number, maxSeconds?: number): Promise<Float32Array> {
  const args = ["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(rate)];
  if (maxSeconds) args.push("-t", String(maxSeconds));
  args.push("-f", "f32le", "pipe:1");
  const r = await run("ffmpeg", args);
  const buf = r.stdout;
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}

/** Mono PCM at `rate` Hz for [start, start + dur) seconds (fast seek). */
export async function pcmRange(file: string, rate: number, start: number, dur: number, filter?: string): Promise<Float32Array> {
  const args = ["-v", "error", "-ss", String(Math.max(0, start)), "-i", file, "-vn", "-t", String(dur), "-ac", "1", "-ar", String(rate)];
  if (filter) args.push("-af", filter);
  args.push("-f", "f32le", "pipe:1");
  const r = await run("ffmpeg", args);
  const buf = Buffer.from(r.stdout);
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}

/** Recording start from the file's timecode (or creation time), in seconds since midnight / epoch. */
export async function startStamp(file: string): Promise<{ timecode?: number; created?: number; device?: string }> {
  const r = await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file]);
  if (r.code !== 0) return {};
  const j = JSON.parse(r.stdout.toString());
  const tags: Record<string, string>[] = [j.format?.tags ?? {}, ...(j.streams ?? []).map((s: any) => s.tags ?? {})];
  const v = (j.streams ?? []).find((s: any) => s.codec_type === "video");
  const [n, d] = String(v?.avg_frame_rate || v?.r_frame_rate || "30/1").split("/").map(Number);
  const fps = d ? n / d : 30;
  const out: { timecode?: number; created?: number; device?: string } = {};
  // what recorded it: make/model tags when the camera writes them, else encoder + picture format
  const tag = (...keys: string[]) => { for (const t of tags) for (const k of keys) { const v = t[k] ?? t[k.toLowerCase()]; if (typeof v === "string" && v.trim()) return v.trim(); } return ""; };
  const model = [tag("com.apple.quicktime.make", "make"), tag("com.apple.quicktime.model", "model")].filter(Boolean).join(" ");
  const enc = tag("encoder", "handler_name", "major_brand");
  const a = (j.streams ?? []).find((s: any) => s.codec_type === "audio");
  out.device = [model || enc, v ? `${v.codec_name} ${v.width}x${v.height}@${Math.round(fps)}` : `audio ${a?.codec_name ?? ""} ${a?.sample_rate ?? ""}/${a?.channels ?? ""}`].join(" | ");
  for (const t of tags) {
    const tc = t.timecode ?? t.TIMECODE;
    const m = typeof tc === "string" && tc.match(/^(\d+):(\d+):(\d+)[:;.](\d+)$/);
    if (m && out.timecode == null) out.timecode = +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / Math.round(fps || 30);
    const c = t.creation_time ?? t.date;
    if (c && out.created == null && !Number.isNaN(Date.parse(c))) out.created = Date.parse(c) / 1000;
  }
  return out;
}

/** RMS envelope with `perSecond` samples per second. */
export async function envelope(file: string, perSecond = 10, maxSeconds?: number): Promise<number[]> {
  const rate = 8000;
  const samples = await pcm(file, rate, maxSeconds);
  const hop = Math.floor(rate / perSecond);
  const env: number[] = [];
  for (let i = 0; i + hop <= samples.length; i += hop) {
    let s = 0;
    for (let j = i; j < i + hop; j++) s += samples[j] * samples[j];
    env.push(Math.sqrt(s / hop));
  }
  return env;
}

/**
 * Mean-square energy per `hop` samples of mono audio at `rate` Hz, streamed so an hour-long file
 * never sits in memory. `filter` is an optional ffmpeg audio filter run first.
 */
export function energyFrames(file: string, rate: number, hop: number, filter?: string, stats?: { clipped: number; samples: number }): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const args = ["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(rate)];
    if (filter) args.push("-af", filter);
    args.push("-f", "f32le", "pipe:1");
    const p = spawn(FFMPEG, args, { stdio: ["ignore", "pipe", "pipe"] });
    const frames: number[] = [];
    let acc = 0, n = 0;
    let carry = Buffer.alloc(0);
    p.stdout.on("data", (d: Buffer) => {
      const buf = carry.length ? Buffer.concat([carry, d]) : d;
      const whole = buf.length - (buf.length % 4);
      for (let i = 0; i < whole; i += 4) {
        const v = buf.readFloatLE(i);
        acc += v * v;
        if (stats) { stats.samples++; if (v > 0.97 || v < -0.97) stats.clipped++; }
        if (++n === hop) { frames.push(acc / hop); acc = 0; n = 0; }
      }
      carry = Buffer.from(buf.subarray(whole));
    });
    p.stderr.on("data", () => {});
    p.on("error", reject);
    p.on("close", () => resolve(Float32Array.from(frames)));
  });
}

/** Voice-band noise floor, speech level and clipping for the first `seconds` of a file. */
export async function measureLevels(file: string, seconds = 900): Promise<{ floorDb: number; speechDb: number; clipping: number }> {
  const stats = { clipped: 0, samples: 0 };
  const e = await energyFrames(file, 16000, 320, `atrim=end=${seconds},highpass=f=90,lowpass=f=5000`, stats);
  const s = adaptiveSilences(e.map((x) => 10 * Math.log10(x + 1e-12)), 50);
  return { floorDb: Math.round(s.floor * 10) / 10, speechDb: Math.round(s.speech * 10) / 10, clipping: stats.samples ? stats.clipped / stats.samples : 0 };
}

/** Loudness of each side of a file's first audio stream (dBFS RMS), from up to `seconds` of it. */
export async function channelLevels(file: string, seconds = 600): Promise<{ channels: number; left: number; right: number }> {
  const r = await run("ffmpeg", ["-hide_banner", "-nostats", "-t", String(seconds), "-i", file, "-map", "0:a:0", "-vn", "-af", "astats=measure_perchannel=RMS_level+Peak_level:measure_overall=none", "-f", "null", "-"]);
  const err = r.stderr.toString();
  const rms: number[] = [];
  for (const line of err.split(/\r?\n/)) {
    const m = line.match(/RMS level dB:\s*(-?inf|-?[\d.]+)/i);
    if (m) rms.push(/inf/i.test(m[1]) ? -120 : Math.max(-120, Number(m[1])));
  }
  if (!rms.length) throw new Error("Couldn't measure the audio channels");
  const round = (x: number) => Math.round(x * 10) / 10;
  return { channels: rms.length, left: round(rms[0]), right: round(rms[1] ?? rms[0]) };
}

const pct = (sorted: Float32Array | number[], q: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))] : 0;

/**
 * Pauses, measured against this recording's own noise floor rather than a fixed level, so a noisy room
 * still shows its pauses and a quiet mic doesn't turn soft speech into "silence".
 * `db` is per-frame level in dBFS, `fps` frames per second.
 */
export function adaptiveSilences(db: Float32Array, fps: number, minDur = 0.35): { silences: Range[]; threshold: number; floor: number; speech: number } {
  const sorted = Float32Array.from(db).sort();
  const floor = pct(sorted, 0.1);
  // typical speech level: median of what's clearly above the floor
  const above = sorted.filter((v) => v > floor + 10);
  const speech = above.length > sorted.length * 0.05 ? pct(above, 0.5) : pct(sorted, 0.7);
  let threshold = Math.min(floor + 9, speech - 12);
  threshold = Math.max(floor + 4, Math.max(-70, Math.min(-22, threshold)));
  const out: Range[] = [];
  // hangover: a quiet stretch must stay quiet (brief clicks under 60 ms don't end it)
  const hang = Math.round(0.06 * fps);
  let start = -1, loud = 0;
  for (let i = 0; i <= db.length; i++) {
    const quiet = i < db.length && db[i] < threshold;
    if (quiet) { if (start < 0) start = i; loud = 0; continue; }
    if (start >= 0 && i < db.length && ++loud <= hang) continue;
    if (start >= 0) {
      const end = i < db.length ? i - (loud - 1) : i - loud;
      if ((end - start) / fps >= minDur) out.push({ start: Math.round((start / fps) * 1000) / 1000, end: Math.round((end / fps) * 1000) / 1000 });
      start = -1; loud = 0;
    }
  }
  return { silences: out, threshold, floor, speech };
}

export async function colorStats(file: string, duration: number): Promise<{ brightness: number; saturation: number; warmth: number }> {
  // sample ~40 frames spread across the clip
  const fps = Math.min(2, 40 / Math.max(1, duration));
  const r = await run("ffmpeg", [
    "-hide_banner", "-i", file, "-an",
    "-vf", `fps=${fps.toFixed(4)},scale=160:-2,signalstats,metadata=print`,
    "-f", "null", "-",
  ]);
  const avg = (key: string) => {
    const vals = [...r.stderr.matchAll(new RegExp(`lavfi\\.signalstats\\.${key}=([0-9.]+)`, "g"))].map((m) => Number(m[1]));
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  };
  return { brightness: avg("YAVG"), saturation: avg("SATAVG"), warmth: avg("VAVG") - 128 };
}

/** How much the picture moves, from key frames about a second apart (quick even on 4K). 0 = locked off. */
export async function motionLevel(file: string, seconds = 240): Promise<number | null> {
  const w = 64, h = 36, size = w * h;
  const r = await run("ffmpeg", ["-v", "error", "-skip_frame", "nokey", "-t", String(seconds), "-i", file, "-an", "-vf", `scale=${w}:${h}:flags=area,format=gray`, "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"]);
  const n = Math.floor(r.stdout.length / size);
  if (n < 3) return null;
  const d: number[] = [];
  for (let i = 1; i < n; i++) {
    let s = 0;
    for (let k = 0; k < size; k++) s += Math.abs(r.stdout[i * size + k] - r.stdout[(i - 1) * size + k]);
    d.push(s / size);
  }
  d.sort((a, b) => a - b);
  return Math.round(d[Math.floor(d.length / 2)] * 100) / 100;
}

export async function analyze(file: string, duration: number, hasAudio: boolean, onProgress?: (p: number, msg: string) => void, hasVideo = true): Promise<Analysis> {
  let scenes: number[] = [];
  let color = { brightness: 0, saturation: 0, warmth: 0 };
  let motion: number | null = null;
  if (hasVideo) {
    onProgress?.(0.05, "Detecting cuts");
    scenes = await detectScenes(file);
    onProgress?.(0.4, "Measuring color");
    color = await colorStats(file, duration);
    motion = await motionLevel(file);
  }
  let silences: Range[] = [];
  let loud: number | null = null;
  let env: number[] = [];
  let audioLevels: Analysis["audio"];
  if (hasAudio) {
    onProgress?.(0.6, "Listening for pauses");
    // one pass over the voice band: 20 ms frames give both the pauses and the energy curve
    const FPS = 50;
    const stats = { clipped: 0, samples: 0 };
    const frames = await energyFrames(file, 16000, 16000 / FPS, "highpass=f=90,lowpass=f=5000", stats);
    const db = frames.map((e) => 10 * Math.log10(e + 1e-12));
    const sil = adaptiveSilences(db, FPS);
    silences = sil.silences;
    audioLevels = { floorDb: Math.round(sil.floor * 10) / 10, speechDb: Math.round(sil.speech * 10) / 10, clipping: stats.samples ? Math.round((stats.clipped / stats.samples) * 1e6) / 1e6 : 0 };
    onProgress?.(0.8, "Measuring loudness");
    loud = await loudness(file);
    // 10 per second RMS, scaled to the loud end of normal speech (one bang doesn't flatten the rest)
    const raw: number[] = [];
    for (let i = 0; i + 5 <= frames.length; i += 5) raw.push(Math.sqrt((frames[i] + frames[i + 1] + frames[i + 2] + frames[i + 3] + frames[i + 4]) / 5));
    const top = Math.max(1e-6, pct([...raw].sort((a, b) => a - b), 0.99));
    env = raw.map((v) => Math.round(Math.min(1, v / top) * 1000) / 1000);
  }
  return { duration, scenes, silences, loudness: loud, envelope: env, ...(audioLevels ? { audio: audioLevels } : {}), ...(motion != null ? { motion } : {}), ...color };
}
