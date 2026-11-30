import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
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

/** Picks working ffmpeg/ffprobe binaries. Returns where they came from, or null when none work. */
export async function resolveFfmpeg(): Promise<string | null> {
  if (await works(FFMPEG) && await works(FFPROBE)) return process.env.FFMPEG_PATH ? "FFMPEG_PATH" : "system";
  const b = bundled();
  if (!(await works(FFMPEG)) && b.ffmpeg && fs.existsSync(b.ffmpeg)) FFMPEG = b.ffmpeg;
  if (!(await works(FFPROBE)) && b.ffprobe && fs.existsSync(b.ffprobe)) FFPROBE = b.ffprobe;
  return (await works(FFMPEG)) && (await works(FFPROBE)) ? "bundled" : null;
}

export function run(cmd: string, args: string[], onStderr?: (line: string) => void): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const bin = cmd === "ffmpeg" ? FFMPEG : cmd === "ffprobe" ? FFPROBE : cmd;
    const p = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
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

export interface ProbeInfo {
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  hasVideo: boolean;
}

export async function probe(file: string): Promise<ProbeInfo> {
  const r = await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file]);
  if (r.code !== 0) throw new Error("ffprobe failed: " + r.stderr.slice(-500));
  const j = JSON.parse(r.stdout.toString());
  // cover art in mp3/m4a shows up as a one-frame "video" stream; it isn't footage
  const v = j.streams.find((s: any) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const a = j.streams.find((s: any) => s.codec_type === "audio");
  if (!v && !a) throw new Error("ffprobe failed: no video or audio stream found");
  const duration = Number(j.format.duration ?? v?.duration ?? a?.duration ?? 0);
  if (!v) return { duration, width: 0, height: 0, fps: 30, hasAudio: true, hasVideo: false };
  const [n, d] = String(v.avg_frame_rate || v.r_frame_rate || "30/1").split("/").map(Number);
  let width = v.width;
  let height = v.height;
  const rot = Number(v.tags?.rotate ?? v.side_data_list?.find((s: any) => s.rotation != null)?.rotation ?? 0);
  if (Math.abs(rot) === 90 || Math.abs(rot) === 270) [width, height] = [height, width];
  return { duration, width, height, fps: d ? n / d : 30, hasAudio: !!a, hasVideo: true };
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

export async function thumbnail(file: string, out: string, at: number): Promise<void> {
  await run("ffmpeg", ["-y", "-ss", String(Math.max(0, at)), "-i", file, "-frames:v", "1", "-vf", "scale=320:-2", "-q:v", "4", out]);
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

export async function analyze(file: string, duration: number, hasAudio: boolean, onProgress?: (p: number, msg: string) => void, hasVideo = true): Promise<Analysis> {
  let scenes: number[] = [];
  let color = { brightness: 0, saturation: 0, warmth: 0 };
  if (hasVideo) {
    onProgress?.(0.05, "Detecting cuts");
    scenes = await detectScenes(file);
    onProgress?.(0.4, "Measuring color");
    color = await colorStats(file, duration);
  }
  let silences: Range[] = [];
  let loud: number | null = null;
  let env: number[] = [];
  if (hasAudio) {
    onProgress?.(0.6, "Finding pauses");
    silences = await detectSilences(file);
    onProgress?.(0.75, "Measuring loudness");
    loud = await loudness(file);
    onProgress?.(0.85, "Reading audio energy");
    const raw = await envelope(file, 10);
    const max = Math.max(1e-6, ...raw);
    env = raw.map((v) => Math.round((v / max) * 1000) / 1000);
  }
  return { duration, scenes, silences, loudness: loud, envelope: env, ...color };
}
