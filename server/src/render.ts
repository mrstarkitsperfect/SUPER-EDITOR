// Export the timeline to MP4.
//
// The picture is rendered in short pieces that are then joined without re-encoding, and the sound is mixed in a
// separate pass. That keeps memory flat however long the edit is (one graph with a thousand clips runs out of
// memory), lets a stopped export pick up where it was, and makes a re-export only render what changed.
// Every cut is placed on a whole frame counted from the start of the edit, so sound and picture can't drift apart.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Aspect, AudioItem, AudioSettings, ClipItem, ColorFix, EffectItem, ExportNote, FlashItem, MediaAsset, SfxItem, TextItem, Timeline, TimelineItem } from "../../shared/types.ts";
import { clipFit, pictureAt, skipInto, speedOf } from "../../shared/frame.ts";
import { type Ctx, fileBoundaries, mainTrack, resolveAudio, resolveSource, timelineDuration } from "./engine.ts";
import { textArea } from "../../shared/textlook.ts";
import { fixFor } from "./angles.ts";
import { FONTS_DIR, buildAss, fontsAvailable } from "./ass.ts";
import { HDR_TO_SDR, hasFilter, probe, run } from "./ffmpeg.ts";
import { sfxDuration, sfxPath } from "./sfx.ts";
import { assetPath, DIRS, id } from "./store.ts";

const RATE = 48000;
/** Longest piece rendered in one go, and the most source files one ffmpeg opens. */
const PIECE_SECONDS = 60;
const PIECE_INPUTS = 12;
const AUDIO_INPUTS = 24;

export function frameSize(aspect: Aspect, base = 1080): [number, number] {
  switch (aspect) {
    case "9:16": return [base, Math.round((base * 16) / 9 / 2) * 2];
    case "1:1": return [base, base];
    case "4:5": return [base, Math.round((base * 5) / 4 / 2) * 2];
    default: return [Math.round((base * 16) / 9 / 2) * 2, base];
  }
}

const n = (x: number) => x.toFixed(3);
const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

/** Camera color match: channel gains, then contrast around mid grey. */
export function colorFixFilter(f: ColorFix): string {
  // ffmpeg refuses a gain above 2 (one stop brighter), so a bigger lift is done in two passes
  const passes = Math.max(f.r, f.g, f.b) > 2 ? 2 : 1, gain = (x: number) => Math.pow(Math.max(0, x), 1 / passes).toFixed(3);
  const lift = Array(passes).fill(`colorchannelmixer=rr=${gain(f.r)}:gg=${gain(f.g)}:bb=${gain(f.b)}`).join(",");
  return `${lift},eq=contrast=${f.contrast.toFixed(3)}:brightness=${f.brightness.toFixed(3)}:saturation=${(f.saturation ?? 1).toFixed(3)}`;
}

/** ffmpeg filters for the main-audio fixes (empty string when nothing is on). */
export function audioChain(a?: AudioSettings): string {
  if (!a) return "";
  const f: string[] = [];
  if (a.channels === "left") f.push("pan=stereo|c0=c0|c1=c0");
  else if (a.channels === "right") f.push("pan=stereo|c0=c1|c1=c1");
  else if (a.channels === "mono") f.push("pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1");
  else if (a.channels === "swap") f.push("pan=stereo|c0=c1|c1=c0");
  if (a.denoise) f.push("afftdn=nr=12:nf=-30");
  if (a.voice) f.push("highpass=f=80", "acompressor=threshold=0.1:ratio=3:attack=10:release=250:makeup=1.6");
  if (a.gainDb) f.push(`volume=${a.gainDb.toFixed(1)}dB`);
  if (a.normalize) f.push("loudnorm=I=-16:TP=-1.5:LRA=11", `aresample=${RATE}`);
  return f.join(",");
}

/** Frame rate of the export: 24 or 25 when most of the footage was shot that way, otherwise 30. */
function outputFps(clips: ClipItem[], ctx: Ctx): { expr: string; fps: number } {
  const time = new Map<string, number>();
  let all = 0;
  for (const c of clips) {
    const f = resolveSource(c, c.srcIn, ctx)?.asset.fps ?? 30;
    const key = Math.abs(f - 23.976) < 0.01 ? "24000/1001" : Math.abs(f - 24) < 0.02 ? "24" : Math.abs(f - 25) < 0.05 || Math.abs(f - 50) < 0.1 ? "25" : "30";
    time.set(key, (time.get(key) ?? 0) + c.duration);
    all += c.duration;
  }
  const [best, t] = [...time].sort((a, b) => b[1] - a[1])[0] ?? ["30", 0];
  const expr = t > all * 0.6 ? best : "30";
  const [a, b = 1] = expr.split("/").map(Number);
  return { expr, fps: a / b };
}

/** The part of a timeline between two times, moved to start at 0. */
export function sliceTimeline(tl: Timeline, from: number, to: number): Timeline {
  const cut = (it: TimelineItem): TimelineItem[] => {
    const a = Math.max(from, it.start), b = Math.min(to, it.start + it.duration);
    if (b - a < 0.02) return [];
    const o = { ...it, start: a - from, duration: b - a } as TimelineItem;
    if (o.type === "clip") skipInto(o, a - it.start);
    else if (o.type === "audio") o.srcIn += a - it.start;
    if ((o.type === "clip" || o.type === "audio") && a > it.start) o.fadeIn = 0;
    if ((o.type === "clip" || o.type === "audio") && b < it.start + it.duration) o.fadeOut = 0;
    return [o];
  };
  return {
    ...tl,
    tracks: tl.tracks.map((t) => ({ ...t, items: t.items.flatMap(cut) })),
    captionCues: tl.captionCues?.filter((c) => c.start < to && c.end > from).map((c) => ({ ...c, start: Math.max(0, c.start - from), end: Math.min(to, c.end) - from, ...(c.words ? { words: c.words.map((w) => ({ ...w, start: w.start - from, end: w.end - from })) } : {}) })),
  };
}

// ---------- picture ----------

/** One stretch of picture from one file (or black), on whole frames. */
interface Shot {
  from: number; to: number; // frames, from the start of the edit
  asset?: MediaAsset;
  time: number; // seconds into the file (negative: the camera hadn't started yet)
  clip?: ClipItem;
  fadeIn: number; fadeOut: number;
}

function planShots(tl: Timeline, ctx: Ctx, fps: number, total: number): Shot[] {
  const shots: Shot[] = [];
  let cursor = 0;
  const black = (to: number) => { if (to > cursor) shots.push({ from: cursor, to, time: 0, fadeIn: 0, fadeOut: 0 }); cursor = Math.max(cursor, to); };
  // long shots are split so no single piece is long
  const maxF = Math.round(PIECE_SECONDS * fps);
  const clips = mainTrack(tl).items.filter((i): i is ClipItem => i.type === "clip").sort((a, b) => a.start - b.start);
  for (const c of clips) {
    const endF = Math.round((c.start + c.duration) * fps);
    let at = Math.max(cursor, Math.round(c.start * fps));
    if (endF <= at) continue;
    black(at);
    // a multicam clip can cross the point where a camera's file ends or another starts: each side reads its own file
    const v = speedOf(c);
    const edges = [...fileBoundaries(c, c.srcIn, c.srcIn + c.duration * v, ctx).map((x) => Math.round((c.start + (x - c.srcIn) / v) * fps)).filter((f) => f > at && f < endF), endF];
    const first = at;
    for (const edge of edges) {
      while (at < edge) {
        const to = edge - at > maxF * 1.3 ? at + maxF : edge;
        // look the source up in the middle of the stretch, so a boundary rounded to a frame can't pick the wrong side
        const mid = (at + to) / 2 / fps;
        const r = resolveSource(c, pictureAt(c, mid), ctx);
        shots.push({
          from: at, to, asset: r?.asset, time: r ? r.time - (mid - at / fps) * v : 0, clip: c,
          fadeIn: at === first ? Math.min(c.fadeIn ?? 0, c.duration / 2) : 0,
          fadeOut: to === endF ? Math.min(c.fadeOut ?? 0, c.duration / 2) : 0,
        });
        at = to;
      }
    }
    cursor = endF;
  }
  black(Math.round(total * fps));
  return shots;
}

/** Filters that turn one file's picture into the finished frame for its shot, ending in [out]. */
function shotFilter(s: Shot, input: number, out: string, ctx: Ctx, W: number, H: number, fpsExpr: string, fps: number): string {
  const frames = s.to - s.from;
  const c = s.clip!, a = s.asset!;
  const even = (x: number) => Math.round(x / 2) * 2;
  const lead = Math.max(0, -s.time);
  // older phones record SD-style colour; say so, or reds and greens shift
  const conv = a.sdMatrix && !a.hdr ? ":in_color_matrix=bt601:out_color_matrix=bt709" : "";
  const g = c.multicamId ? ctx.multicams.find((m) => m.id === c.multicamId) : undefined;
  const fix = fixFor(g, a.id, c.grade);
  const z = Math.max(1, c.zoom || 1);
  // a slow push in runs over the whole clip, also when the clip is rendered in several pieces
  const push = Math.max(0, c.push ?? 0);
  const closer = push > 0 ? `*(1+${n(push)}*min(1,max(0,(t+${n(s.from / fps - c.start)})/${n(c.duration)})))` : "";
  const v = speedOf(c);
  // slow motion from a file without enough frames: the ones in between are worked out from how things move.
  // Blending neighbours instead shows two faces at once. It is slow work, so it never works on more than 720p.
  const slow = v < 0.99 && (a.fps || 30) * v < fps * 0.9;
  const pre = `[${input}:v:0]${v !== 1 ? `setpts=(PTS-STARTPTS)/${v.toFixed(4)},` : ""}` +
    (slow ? `scale=w='iw*min(1,min(max(${W}/iw,${H}/ih),720/min(iw,ih)))':h=-2${conv}${a.hdr ? `,${HDR_TO_SDR(a.hdr)}` : ",format=yuv420p"},minterpolate=fps=${fpsExpr}:mi_mode=mci:mc_mode=obmc:me_mode=bilat:me=epzs,` : "") +
    `fps=${fpsExpr}:start_time=0`;
  // shrink first, then convert HDR: the conversion is slow at 4K
  const colour = (a.hdr && !slow ? `,${HDR_TO_SDR(a.hdr)}` : "") + (fix ? `,${colorFixFilter(fix)}` : "") + ",format=yuv420p,setsar=1";
  let pic: string;
  if (clipFit(c, a, W / H) === "blur") {
    const sw = even(W / 8), sh = even(H / 8);
    pic = `${pre},scale=${even(W * z)}:${even(H * z)}:force_original_aspect_ratio=decrease:force_divisible_by=2${slow ? "" : conv}${colour},split[${out}a][${out}b];` +
      `[${out}a]scale=${sw}:${sh}:force_original_aspect_ratio=increase,crop=${sw}:${sh},gblur=sigma=6,eq=brightness=-0.12:saturation=0.85,scale=${W}:${H}:flags=bilinear,setsar=1[${out}c];` +
      `[${out}b]crop=w='min(iw,${W})':h='min(ih,${H})'[${out}d];[${out}c][${out}d]overlay=(W-w)/2:(H-h)/2:shortest=1`;
  } else {
    pic = `${pre},scale=${even(W * z)}:${even(H * z)}:force_original_aspect_ratio=increase${slow ? "" : conv},crop=${W}:${H}${colour}`;
  }
  if (closer) pic += `,scale=w='2*round(${W / 2}${closer})':h='2*round(${H / 2}${closer})':eval=frame,crop=${W}:${H}`;
  const d = frames / fps;
  return pic +
    (lead > 0 ? `,tpad=start_duration=${n(lead)}:color=black` : "") +
    // exactly this many frames: hold the last one if the file comes up short
    `,tpad=stop=-1:stop_mode=clone,trim=end_frame=${frames},setpts=PTS-STARTPTS` +
    (s.fadeIn > 0.02 ? `,fade=t=in:st=0:d=${n(s.fadeIn)}` : "") +
    (s.fadeOut > 0.02 ? `,fade=t=out:st=${n(Math.max(0, d - s.fadeOut))}:d=${n(s.fadeOut)}` : "") +
    `,format=yuv420p,setsar=1[${out}]`;
}

/** Colour, effects, flashes, text and captions over [base]. Item times are already in the piece's own clock. */
function lookFilters(tl: Timeline, W: number, H: number, fpsExpr: string, assFile: string | null): string[] {
  const filters: string[] = [];
  const videoTracks = tl.tracks.filter((t) => t.kind === "video" && t.id !== "V1" && !t.hidden).sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
  const effects = videoTracks.flatMap((t) => t.items.filter((i): i is EffectItem => i.type === "effect"));

  // camera shake: wobble a slightly smaller crop, then scale back up
  const shakes = effects.filter((e) => e.effect === "shake");
  let baseLabel = "[base]";
  if (shakes.length) {
    const A = Math.round(Math.min(W, H) * 0.02);
    const on = shakes.map((e) => `between(t,${n(e.start)},${n(e.start + e.duration)})*${(0.4 + e.intensity * 0.6).toFixed(2)}`).join("+");
    filters.push(`[base]crop=${W - 2 * A}:${H - 2 * A}:'${A}+${A}*sin(t*47)*(${on})':'${A}+${A}*cos(t*39)*(${on})',scale=${W}:${H},setsar=1[shaken]`);
    baseLabel = "[shaken]";
  }

  // grade
  const col = tl.color;
  const warm = Math.max(-1, Math.min(1, col.warmth)) * 0.12;
  let chain = `${baseLabel}eq=brightness=${col.brightness.toFixed(3)}:contrast=${col.contrast.toFixed(3)}:saturation=${col.saturation.toFixed(3)}`;
  if (Math.abs(warm) > 0.001) chain += `,colorbalance=rm=${warm.toFixed(3)}:bm=${(-warm).toFixed(3)}`;

  // region effects: light sweeps (overlays), glows and spotlights (boxes)
  let k = 0;
  for (const fx of effects) {
    if (fx.effect === "shake") continue;
    const regions = fx.regions.length ? fx.regions : [{ x: 0, y: 0, w: 1, h: 1 }];
    const slot = fx.sequential ? fx.duration / regions.length : fx.duration;
    regions.forEach((r, i) => {
      const s0 = fx.start + (fx.sequential ? i * slot : 0);
      const rx = Math.round(r.x * W), ry = Math.round(r.y * H);
      const rw = Math.max(8, Math.round(r.w * W)), rh = Math.max(8, Math.round(r.h * H));
      const en = `enable='between(t,${n(s0)},${n(s0 + slot)})'`;
      const c = fx.color.replace("#", "0x");
      if (fx.effect === "light-sweep") {
        const I = (0.55 + fx.intensity * 0.45).toFixed(2);
        // a diagonal shine whose centre travels left to right across the box during its slot
        filters.push(
          `color=c=white:s=${rw}x${rh}:r=${fpsExpr}:d=${n(slot)},format=rgba,` +
          `geq=r='255':g='255':b='255':a='255*${I}*exp(-pow((X-0.45*Y-(-0.6*W+2.2*W*T/${n(slot)}))/(W*0.09+4),2))',` +
          `setpts=PTS+${n(s0)}/TB[sw${k}]`,
        );
        chain += `[g${k}];[g${k}][sw${k}]overlay=x=${rx}:y=${ry}:eof_action=pass:${en}`;
        k++;
      } else if (fx.effect === "glow") {
        const th = Math.max(3, Math.round(Math.min(W, H) * 0.008));
        chain += `,drawbox=x=${rx - th}:y=${ry - th}:w=${rw + 2 * th}:h=${rh + 2 * th}:color=${c}@${(0.5 + fx.intensity * 0.45).toFixed(2)}:t=${th}:${en}`;
        chain += `,drawbox=x=${rx - 3 * th}:y=${ry - 3 * th}:w=${rw + 6 * th}:h=${rh + 6 * th}:color=${c}@0.25:t=${th}:${en}`;
      } else if (fx.effect === "spotlight") {
        const a = (0.45 + fx.intensity * 0.35).toFixed(2);
        chain += `,drawbox=x=0:y=0:w=${W}:h=${ry}:color=black@${a}:t=fill:${en}`;
        chain += `,drawbox=x=0:y=${ry + rh}:w=${W}:h=${Math.max(0, H - ry - rh)}:color=black@${a}:t=fill:${en}`;
        chain += `,drawbox=x=0:y=${ry}:w=${rx}:h=${rh}:color=black@${a}:t=fill:${en}`;
        chain += `,drawbox=x=${rx + rw}:y=${ry}:w=${Math.max(0, W - rx - rw)}:h=${rh}:color=black@${a}:t=fill:${en}`;
      }
    });
  }
  for (const f of videoTracks.flatMap((t) => t.items.filter((i): i is FlashItem => i.type === "flash"))) {
    // like a camera flash: bright at once, then gone in steps too short to notice
    const steps = Math.max(1, Math.round(f.duration / 0.034));
    for (let i = 0; i < steps; i++) chain += `,drawbox=x=0:y=0:w=iw:h=ih:color=${f.color.replace("#", "0x")}@${(0.92 * (1 - i / steps)).toFixed(2)}:t=fill:enable='gte(t,${n(f.start + (i * f.duration) / steps)})*lt(t,${n(f.start + ((i + 1) * f.duration) / steps)})'`;
  }
  if (assFile) chain += `,ass=filename=${assFile}:fontsdir=fonts`;
  filters.push(chain + "[look]");
  return filters;
}

interface Found { black: [number, number][]; frozen: [number, number][] }

const cacheFile = (key: string, ext: string) => path.join(DIRS.render, `${key}.${ext}`);

/** Long filter graphs go through a file: Windows can't take more than 32k characters on a command line. */
async function graphArgs(graph: string, tmp: string[]): Promise<string[]> {
  if (graph.length < 12000) return ["-filter_complex", graph];
  const f = path.join(DIRS.tmp, `${id("fg")}.txt`);
  fs.writeFileSync(f, graph);
  tmp.push(f);
  const v = Number(/version n?(\d+)/.exec((await run("ffmpeg", ["-version"])).stdout.toString())?.[1] ?? 0);
  return v >= 7 ? ["-/filter_complex", f] : ["-filter_complex_script", f];
}

interface Piece { shots: Shot[]; from: number; to: number }

/** Neighbouring shots grouped into pieces, by length and number of files. */
function groupPieces(shots: Shot[], fps: number): Piece[] {
  const out: Piece[] = [];
  for (const s of shots) {
    const p = out[out.length - 1];
    if (p && (s.to - p.from) / fps <= PIECE_SECONDS && p.shots.filter((x) => x.asset).length < PIECE_INPUTS && p.shots.length < 40) { p.shots.push(s); p.to = s.to; }
    else out.push({ shots: [s], from: s.from, to: s.to });
  }
  return out;
}

const ENCODE = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv"];

async function renderPiece(
  piece: Piece, tl: Timeline, ctx: Ctx, W: number, H: number, f: { expr: string; fps: number }, notes: ExportNote[], onFrame: (frames: number) => void, retry = 0,
): Promise<{ key: string; found: Found }> {
  const { expr, fps } = f;
  const S = piece.from / fps, E = piece.to / fps, frames = piece.to - piece.from;
  // the piece runs on its own clock, so its cached copy stays valid when earlier parts of the edit get longer or shorter.
  // It starts late enough that text which began before this piece keeps its place in its own animation.
  const over = tl.tracks.filter((t) => t.kind === "video" && t.id !== "V1" && !t.hidden).flatMap((t) => t.items).filter((i) => i.start < E && i.start + i.duration > S);
  const cues = (tl.captionCues ?? []).filter((c) => c.start < E && c.end > S);
  const roll = Math.max(0, Math.ceil(S - Math.min(S, ...over.map((i) => i.start), ...cues.map((c) => c.start))));
  const shift = roll - S;
  const ids = new Set(over.map((i) => i.id));
  const local: Timeline = {
    ...tl,
    tracks: tl.tracks.map((t) => ({ ...t, items: t.id === "V1" ? [] : t.items.filter((i) => ids.has(i.id)).map((i) => ({ ...i, start: i.start + shift })) })),
    captionCues: cues.map((c) => ({ ...c, start: c.start + shift, end: c.end + shift, ...(c.words ? { words: c.words.map((w) => ({ ...w, start: w.start + shift, end: w.end + shift })) } : {}) })),
  };
  // words sit on the real picture, which only the whole edit knows (a title can run over several shots)
  const areas = new Map(tl.tracks.flatMap((t) => t.items).filter((i): i is TextItem => i.type === "text" && ids.has(i.id)).map((i) => [i.id, textArea(i, tl, (c) => resolveSource(c, c.srcIn, ctx)?.asset, W / H)]));
  const ass = buildAss(local, W, H, roll, roll + E - S, (i) => areas.get(i.id)!);

  const args: string[] = [], filters: string[] = [], stamps: unknown[] = [];
  let input = 0;
  const labels = piece.shots.map((s, i) => {
    const d = s.to - s.from;
    if (!s.asset) { filters.push(`color=c=black:s=${W}x${H}:r=${expr},trim=end_frame=${d},setpts=PTS-STARTPTS,format=yuv420p,setsar=1[v${i}]`); return `[v${i}]`; }
    const file = assetPath(s.asset);
    args.push("-ss", n(Math.max(0, s.time)), "-t", n((d / fps) * speedOf(s.clip!) + 0.5), "-i", file);
    const st = fs.statSync(file);
    stamps.push([file, st.size, Math.round(st.mtimeMs)]);
    filters.push(shotFilter(s, input++, `v${i}`, ctx, W, H, expr, fps));
    return `[v${i}]`;
  });
  filters.push(`${labels.join("")}concat=n=${labels.length}:v=1:a=0,settb=1/90000,setpts=PTS+${roll}/TB[base]`);
  const look = (assName: string | null) => [
    ...filters, ...lookFilters(local, W, H, expr, assName),
    // the finished picture, plus a tiny copy that is watched for black or stuck frames
    `[look]setpts=PTS-${roll}/TB,format=yuv420p,split[vout][w]`,
    `[w]fps=6,scale=256:-2,blackdetect=d=0.8:pix_th=0.06,freezedetect=n=0.0005:d=3[watch]`,
  ].join(";\n");
  const key = createHash("sha1").update(JSON.stringify([2, args, stamps, look("x"), ass, ENCODE, expr])).digest("hex").slice(0, 24);
  const out = cacheFile(key, "mp4"), info = cacheFile(key, "json");
  if (fs.existsSync(out) && fs.existsSync(info)) {
    try { const found = JSON.parse(fs.readFileSync(info, "utf8")) as Found; onFrame(frames); return { key, found }; } catch { /* half written: render again */ }
  }
  const assName = ass ? `${key}.ass` : null;
  if (ass) fs.writeFileSync(path.join(DIRS.render, assName!), ass);
  const part = cacheFile(key, "part.mp4");
  const tmp: string[] = [];
  const r = await run("ffmpeg", [
    "-y", "-hide_banner", ...args, ...(await graphArgs(look(assName), tmp)),
    "-map", "[vout]", ...ENCODE, "-r", expr, "-video_track_timescale", "90000", part,
    "-map", "[watch]", "-f", "null", "-",
  ], (line) => { const m = /frame=\s*(\d+)/.exec(line); if (m) onFrame(Math.min(frames, Number(m[1]))); }, DIRS.render);
  for (const x of tmp) fs.rmSync(x, { force: true });
  if (ass) fs.rmSync(path.join(DIRS.render, assName!), { force: true });
  const got = r.code === 0 ? await countFrames(part) : 0;
  if (r.code === 0 && got === frames) {
    const found: Found = { black: [], frozen: [] };
    for (const m of r.stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)) found.black.push([Number(m[1]), Number(m[2])]);
    let fz: number | null = null;
    for (const m of r.stderr.matchAll(/freeze_(start|end): ([\d.]+)/g)) {
      if (m[1] === "start") fz = Number(m[2]);
      else if (fz != null) { found.frozen.push([fz, Number(m[2])]); fz = null; }
    }
    if (fz != null) found.frozen.push([fz, frames / fps]);
    fs.writeFileSync(info, JSON.stringify(found));
    fs.renameSync(part, out);
    return { key, found };
  }
  fs.rmSync(part, { force: true });
  if (/No space left|ENOSPC/i.test(r.stderr)) throw new Error("The drive is full, so the export stopped. Free some space and export again: it picks up where it stopped.");
  if (retry === 0) return renderPiece(piece, tl, ctx, W, H, f, notes, onFrame, 1);
  // still failing: find the clip that can't be read, leave it black, and carry on
  if (retry === 1) {
    const bad: Shot[] = [];
    for (const s of piece.shots) {
      if (!s.asset) continue;
      const t = await run("ffmpeg", ["-hide_banner", "-ss", n(Math.max(0, s.time)), "-t", n(((s.to - s.from) / fps) * speedOf(s.clip!) + 0.5), "-i", assetPath(s.asset), "-filter_complex", shotFilter(s, 0, "o", ctx, W, H, expr, fps), "-map", "[o]", "-f", "null", "-"]);
      const c = Number([...t.stderr.matchAll(/frame=\s*(\d+)/g)].pop()?.[1] ?? 0);
      if (t.code !== 0 || c !== s.to - s.from) bad.push(s);
    }
    if (bad.length) {
      for (const s of bad) notes.push({ time: s.from / fps, level: "warn", text: `${s.asset!.name} couldn't be read here, so this shot is black. Check that the file plays, or replace it.` });
      return renderPiece({ ...piece, shots: piece.shots.map((s) => (bad.includes(s) ? { ...s, asset: undefined } : s)) }, tl, ctx, W, H, f, notes, onFrame, 2);
    }
  }
  throw new Error(`The export stopped at ${clock(S)}: ${r.stderr.split("\n").filter((l) => /error|invalid|fail|no such/i.test(l)).slice(-4).join(" ").slice(0, 600) || r.stderr.slice(-600)}`);
}

async function countFrames(file: string): Promise<number> {
  const r = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", file]);
  return Number(r.stdout.toString().trim().replace(/,$/, "")) || 0;
}

// ---------- sound ----------

interface Sound { asset: MediaAsset | null; time: number; from: number; to: number; volume: number; fadeIn: number; fadeOut: number } // from/to in seconds

/** The dialogue as continuous stretches: a fixed sound source (recorder, one good mic) plays through camera cuts in one piece. */
function planDialogue(tl: Timeline, ctx: Ctx, total: number): Sound[] {
  const out: Sound[] = [];
  const push = (s: Sound) => {
    if (s.to - s.from < 1e-4) return;
    const p = out[out.length - 1];
    if (p && !p.asset && !s.asset) { p.to = s.to; return; }
    if (p?.asset && s.asset && p.asset.id === s.asset.id && p.volume === s.volume && !p.fadeOut && !s.fadeIn &&
      Math.abs(p.to - s.from) < 0.02 && Math.abs(p.time + (p.to - p.from) - s.time) < 0.02) { p.to = s.to; p.fadeOut = s.fadeOut; return; }
    out.push(s);
  };
  let cursor = 0;
  const silence = (to: number) => { push({ asset: null, time: 0, from: cursor, to, volume: 1, fadeIn: 0, fadeOut: 0 }); cursor = to; };
  const clips = mainTrack(tl).items.filter((i): i is ClipItem => i.type === "clip").sort((a, b) => a.start - b.start);
  for (const c of clips) {
    const end = c.start + c.duration;
    if (end <= cursor) continue;
    if (c.start > cursor) silence(c.start);
    const edges = [...fileBoundaries(c, c.srcIn, c.srcIn + c.duration, ctx).map((x) => c.start + x - c.srcIn).filter((x) => x > cursor && x < end), end];
    const first = cursor;
    for (const e of edges) {
      const mid = (cursor + e) / 2;
      const r = resolveAudio(c, c.srcIn + (mid - c.start), ctx);
      if (r?.asset.hasAudio && (c.volume ?? 1) > 0) push({ asset: r.asset, time: r.time - (mid - cursor), from: cursor, to: e, volume: c.volume ?? 1, fadeIn: cursor === first ? c.fadeIn ?? 0 : 0, fadeOut: e === end ? c.fadeOut ?? 0 : 0 });
      else push({ asset: null, time: 0, from: cursor, to: e, volume: 1, fadeIn: 0, fadeOut: 0 });
      cursor = e;
    }
  }
  if (cursor < total) silence(total);
  return out;
}

const WAV = ["-c:a", "pcm_f32le", "-ar", String(RATE), "-ac", "2", "-rf64", "auto"];

async function dialogueWav(sounds: Sound[], notes: ExportNote[], tmp: string[], onProgress: (p: number) => void): Promise<string[]> {
  const files: string[] = [];
  for (let b = 0; b < sounds.length; b += AUDIO_INPUTS) {
    const batch = sounds.slice(b, b + AUDIO_INPUTS);
    const build = (skip: Set<Sound>) => {
      const args: string[] = [], filters: string[] = [];
      let input = 0;
      batch.forEach((s, i) => {
        // positions are rounded from the start of the edit, not clip by clip, so they never add up to a drift
        const len = Math.round(s.to * RATE) - Math.round(s.from * RATE);
        if (!s.asset || skip.has(s)) { filters.push(`anullsrc=r=${RATE}:cl=stereo,atrim=end_sample=${len},asetpts=PTS-STARTPTS[a${i}]`); return; }
        const d = len / RATE, lead = Math.max(0, -s.time);
        args.push("-ss", n(Math.max(0, s.time)), "-t", n(d + 0.1), "-i", assetPath(s.asset));
        const fi = Math.max(0.004, Math.min(s.fadeIn, d / 2)), fo = Math.max(0.004, Math.min(s.fadeOut, d / 2));
        filters.push(`[${input++}:a:0]aresample=${RATE}:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo` +
          (s.volume !== 1 ? `,volume=${s.volume.toFixed(3)}` : "") + (lead > 0 ? `,adelay=${Math.round(lead * 1000)}:all=1` : "") +
          `,apad,atrim=end_sample=${len},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=${n(fi)},afade=t=out:st=${n(Math.max(0, d - fo))}:d=${n(fo)}[a${i}]`);
      });
      filters.push(`${batch.map((_, i) => `[a${i}]`).join("")}concat=n=${batch.length}:v=0:a=1[out]`);
      return { args, graph: filters.join(";\n") };
    };
    const file = path.join(DIRS.tmp, `${id("dlg")}.wav`);
    tmp.push(file);
    const go = async (skip: Set<Sound>) => { const { args, graph } = build(skip); return run("ffmpeg", ["-y", "-v", "error", ...args, ...(await graphArgs(graph, tmp)), "-map", "[out]", ...WAV, file]); };
    let r = await go(new Set());
    if (r.code !== 0) {
      if (/No space left/i.test(r.stderr)) throw new Error("The drive is full, so the export stopped. Free some space and export again.");
      const bad = new Set<Sound>();
      for (const s of batch) if (s.asset) {
        const t = await run("ffmpeg", ["-v", "error", "-ss", n(Math.max(0, s.time)), "-t", n(s.to - s.from), "-i", assetPath(s.asset), "-map", "0:a:0", "-f", "null", "-"]);
        if (t.code !== 0) { bad.add(s); notes.push({ time: s.from, level: "warn", text: `The sound of ${s.asset.name} couldn't be read here, so this part is silent.` }); }
      }
      r = await go(bad);
      if (r.code !== 0) throw new Error("Mixing the sound failed: " + r.stderr.slice(-600));
    }
    files.push(file);
    onProgress(Math.min(1, (b + batch.length) / sounds.length));
  }
  return files;
}

/** Sound effects in time order, a couple of dozen per file, so hundreds of them never need hundreds of inputs at once. */
async function sfxWavs(sfx: SfxItem[], tmp: string[]): Promise<{ file: string; at: number }[]> {
  const list = [...sfx].sort((a, b) => a.start - b.start), out: { file: string; at: number }[] = [];
  for (let b = 0; b < list.length; b += AUDIO_INPUTS) {
    const batch = list.slice(b, b + AUDIO_INPUTS), at = batch[0].start;
    const end = Math.max(...batch.map((s) => s.start + sfxDuration(s.sound))) - at;
    const file = path.join(DIRS.tmp, `${id("sfx")}.wav`);
    tmp.push(file);
    const graph = batch.map((s, i) => `[${i}:a]aresample=${RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${s.volume}[t${i}];${delay(`t${i}`, s.start - at, `s${i}`)}`).join(";\n") +
      `;\n${batch.map((_, i) => `[s${i}]`).join("")}amix=inputs=${batch.length}:normalize=0:duration=longest,apad,atrim=0:${n(end)}[out]`;
    const r = await run("ffmpeg", ["-y", "-v", "error", ...batch.flatMap((s) => ["-i", sfxPath(s.sound)]), ...(await graphArgs(graph, tmp)), "-map", "[out]", ...WAV, file]);
    if (r.code !== 0) throw new Error("Mixing the sound effects failed: " + r.stderr.slice(-400));
    out.push({ file, at });
  }
  return out;
}

/** Starts a sound later by putting silence in front (ffmpeg's own delay keeps the whole wait in memory). */
const delay = (from: string, seconds: number, to: string) => seconds < 0.001 ? `[${from}]anull[${to}]`
  : `anullsrc=r=${RATE}:cl=stereo,atrim=0:${n(seconds)},aformat=sample_fmts=fltp:channel_layouts=stereo[${to}q];[${to}q][${from}]concat=n=2:v=0:a=1[${to}]`;

const listLine = (f: string) => `file '${f.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`;

// ---------- export ----------

export interface Rendered { file: string; duration: number; notes: ExportNote[] }

export async function renderTimeline(full: Timeline, ctx: Ctx, opts: { height?: number; range?: [number, number]; name?: string }, onProgress?: (p: number, m: string) => void): Promise<Rendered> {
  const tl = opts.range ? sliceTimeline(full, opts.range[0], opts.range[1]) : full;
  const [W, H] = frameSize(tl.aspect, opts.height ?? 1080);
  const clips = mainTrack(tl).items.filter((i): i is ClipItem => i.type === "clip");
  const f = outputFps(clips, ctx);
  const total = Math.round(timelineDuration(tl) * f.fps) / f.fps;
  if (!(total > 0)) throw new Error("The timeline is empty");
  const notes: ExportNote[] = [];
  const shots = planShots(tl, ctx, f.fps, total);
  const sounds = planDialogue(tl, ctx, total);
  const a1 = tl.tracks.find((t) => t.id === "A1");
  const audioTracks = tl.tracks.filter((t) => t.kind === "audio" && !t.muted);
  const sfx = audioTracks.flatMap((t) => t.items.filter((i): i is SfxItem => i.type === "sfx" && i.start < total));
  const music = audioTracks.flatMap((t) => t.items.filter((i): i is AudioItem => i.type === "audio" && i.start < total)).filter((i) => ctx.media.find((m) => m.id === i.assetId)?.hasAudio);

  // problems worth stopping for, before an hour of rendering
  const used = new Map([...shots.map((s) => s.asset), ...sounds.map((s) => s.asset), ...music.map((i) => ctx.media.find((m) => m.id === i.assetId))].flatMap((a) => (a ? [[a.id, a] as const] : [])));
  const missing = [...used.values()].filter((a) => !fs.existsSync(assetPath(a)));
  if (missing.length) throw new Error(`${missing.length === 1 ? "This file isn't" : "These files aren't"} where ${missing.length === 1 ? "it was" : "they were"}: ${missing.slice(0, 6).map((a) => a.srcPath ?? a.name).join(", ")}${missing.length > 6 ? ` and ${missing.length - 6} more` : ""}. Reconnect the drive or relink, then export again.`);
  const need = total * ((W * H) / (1920 * 1080)) * 1.6e6 + total * 0.8e6;
  try { const s = await fs.promises.statfs(DIRS.exports); const free = s.bavail * s.bsize; if (free < need) throw new Error(`This export needs about ${(need / 1e9).toFixed(1)} GB free while it works, and the drive has ${(free / 1e9).toFixed(1)} GB. Free some space or export at 720p.`); }
  catch (e) { if (/GB free/.test((e as Error).message)) throw e; }

  if (fontsAvailable()) {
    const dir = path.join(DIRS.render, "fonts");
    fs.mkdirSync(dir, { recursive: true });
    for (const x of fs.readdirSync(FONTS_DIR)) if (x.endsWith(".ttf") && !fs.existsSync(path.join(dir, x))) fs.copyFileSync(path.join(FONTS_DIR, x), path.join(dir, x));
  }
  let look = tl;
  const hasText = !!tl.captionCues?.length && tl.captions.style !== "none" || tl.tracks.some((t) => t.items.some((i) => i.type === "text"));
  if (hasText && !(await hasFilter("ass"))) {
    notes.push({ time: null, level: "warn", text: "This ffmpeg can't draw text, so titles and captions are missing. Run npm run setup again to get the bundled one, and remove FFMPEG_PATH from server/.env." });
    look = { ...tl, captionCues: [], tracks: tl.tracks.map((t) => ({ ...t, items: t.items.filter((i) => i.type !== "text") })) };
  }

  // picture
  const pieces = groupPieces(shots, f.fps);
  const totalF = Math.round(total * f.fps);
  const doneF = new Array<number>(pieces.length).fill(0);
  const started = Date.now();
  const tick = () => {
    const d = doneF.reduce((a, b) => a + b, 0), p = d / totalF, el = (Date.now() - started) / 1000;
    const left = p > 0.03 && el > 20 ? (el / p) * (1 - p) : 0;
    onProgress?.(p * 0.9, `Rendering ${Math.round(p * 100)}%${left > 60 ? `, about ${Math.ceil(left / 60)} min left` : ""}`);
  };
  const results = new Array<{ key: string; found: Found }>(pieces.length);
  const cores = os.cpus().length;
  const workers = Math.max(1, Math.min(cores >= 12 ? 3 : cores >= 4 ? 2 : 1, Math.floor(os.freemem() / 2.5e9)));
  let next = 0;
  await Promise.all(Array.from({ length: workers }, async () => {
    while (next < pieces.length) { const i = next++; results[i] = await renderPiece(pieces[i], look, ctx, W, H, f, notes, (x) => { doneF[i] = x; tick(); }).catch((e) => { next = pieces.length; throw e; }); doneF[i] = pieces[i].to - pieces[i].from; tick(); }
  }));

  // sound
  const tmp: string[] = [];
  const out = path.join(DIRS.exports, `${opts.name ?? "stark-choppa"}-${new Date().toISOString().replace(/[:.]/g, "-")}.mp4`);
  try {
    onProgress?.(0.9, "Mixing the sound");
    const dlg = a1?.muted ? [] : await dialogueWav(sounds, notes, tmp, (p) => onProgress?.(0.9 + p * 0.04, "Mixing the sound"));
    const fxFiles = await sfxWavs(sfx, tmp);
    const vlist = path.join(DIRS.tmp, `${id("v")}.txt`);
    tmp.push(vlist);
    // each entry says how long it is, so the joins land on exact frames
    fs.writeFileSync(vlist, "ffconcat version 1.0\n" + results.map((r, i) => `${listLine(cacheFile(r.key, "mp4"))}\nduration ${((pieces[i].to - pieces[i].from) / f.fps).toFixed(6)}`).join("\n"));
    const args = ["-y", "-hide_banner", "-f", "concat", "-safe", "0", "-i", vlist], filters: string[] = [], mix: string[] = [], ducked: string[] = [];
    let input = 1;
    const fixes = audioChain(tl.audio);
    if (dlg.length) {
      const alist = path.join(DIRS.tmp, `${id("a")}.txt`);
      tmp.push(alist);
      fs.writeFileSync(alist, "ffconcat version 1.0\n" + dlg.map(listLine).join("\n"));
      args.push("-f", "concat", "-safe", "0", "-i", alist);
      filters.push(`[${input++}:a]${fixes || "anull"},aformat=sample_fmts=fltp:channel_layouts=stereo[mainA]`);
    }
    for (const m of music) {
      const asset = ctx.media.find((x) => x.id === m.assetId)!;
      args.push("-ss", n(Math.max(0, m.srcIn)), "-t", n(m.duration), "-i", assetPath(asset));
      const fi = Math.min(m.fadeIn || 0, m.duration / 2), fo = Math.min(m.fadeOut || 0, m.duration / 2);
      filters.push(`[${input}:a:0]aresample=${RATE}:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${m.volume ?? 1}` +
        (fi > 0.01 ? `,afade=t=in:st=0:d=${n(fi)}` : "") + (fo > 0.01 ? `,afade=t=out:st=${n(m.duration - fo)}:d=${n(fo)}` : "") + `[m${input}]`, delay(`m${input}`, m.start, `f${input}`));
      (m.duck && dlg.length ? ducked : mix).push(`[f${input++}]`);
    }
    if (dlg.length && ducked.length) {
      // music drops ~12 dB while anyone talks and comes back up in the gaps
      filters.push("[mainA]asplit=2[dlg][key]");
      filters.push(`${ducked.join("")}amix=inputs=${ducked.length}:normalize=0:duration=longest,apad,atrim=0:${n(total)}[bed]`);
      filters.push("[bed][key]sidechaincompress=threshold=0.02:ratio=6:attack=30:release=600:makeup=1[bedduck]");
      mix.unshift("[dlg]", "[bedduck]");
    } else if (dlg.length) mix.unshift("[mainA]");
    for (const s of fxFiles) { args.push("-i", s.file); filters.push(delay(`${input}:a`, s.at, `s${input}`)); mix.push(`[s${input++}]`); }
    filters.push((mix.length ? `${mix.join("")}amix=inputs=${mix.length}:normalize=0:duration=longest,apad,atrim=0:${n(total)},alimiter=limit=0.95:level=0` : `anullsrc=r=${RATE}:cl=stereo,atrim=0:${n(total)}`) + ",asplit[aout][ear]");
    filters.push("[ear]silencedetect=n=-50dB:d=4,ebur128=framelog=quiet[heard]");
    const r = await run("ffmpeg", [
      ...args, ...(await graphArgs(filters.join(";\n"), tmp)),
      "-map", "0:v:0", "-map", "[aout]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-t", n(total), out,
      "-map", "[heard]", "-f", "null", "-",
    ], (line) => {
      const m = line.match(/time=(\d+):(\d+):([\d.]+)/);
      if (m) onProgress?.(0.94 + 0.05 * Math.min(1, (+m[1] * 3600 + +m[2] * 60 + +m[3]) / total), "Joining picture and sound");
    });
    if (r.code !== 0) throw new Error("Joining picture and sound failed: " + r.stderr.slice(-800));

    // check the finished file
    onProgress?.(0.99, "Checking the finished video");
    const info = await probe(out);
    const frames = await countFrames(out);
    if (Math.abs(frames - totalF) > 1 || Math.abs(info.duration - total) > 0.25) throw new Error(`The finished video came out ${clock(info.duration)} long instead of ${clock(total)}. Export again; if it repeats, restart the editor first.`);
    notes.push(...review(r.stderr, results, pieces, shots, sounds, tl, f.fps, total, mix.length > 0));
  } catch (e) {
    fs.rmSync(out, { force: true });
    throw e;
  } finally { for (const x of tmp) fs.rmSync(x, { force: true }); }

  // keep only this export's pieces, for a quick re-export
  const keep = new Set(results.map((r) => r.key));
  for (const x of fs.readdirSync(DIRS.render)) if (x !== "fonts" && !keep.has(x.split(".")[0])) fs.rmSync(path.join(DIRS.render, x), { force: true });
  return { file: out, duration: total, notes: notes.sort((a, b) => (a.time ?? -1) - (b.time ?? -1)) };
}

/** What a person would want to know before sending this video to someone. */
function review(log: string, results: { found: Found }[], pieces: Piece[], shots: Shot[], sounds: Sound[], tl: Timeline, fps: number, total: number, anySound: boolean): ExportNote[] {
  const out: ExportNote[] = [];
  const texts = tl.tracks.filter((t) => t.kind === "video" && t.id !== "V1" && !t.hidden).flatMap((t) => t.items);
  const planned = shots.filter((s) => !s.asset).map((s) => [s.from / fps, s.to / fps] as [number, number]);
  for (const [a, b] of planned) {
    if (b - a < 0.3 || texts.some((x) => x.start < b && x.start + x.duration > a)) continue;
    if (b >= total - 0.05) out.push({ time: a, level: "warn", text: `The picture ends here, but something else runs ${(b - a).toFixed(1)}s longer over black.` });
    else out.push({ time: a, level: "warn", text: `Empty gap: ${(b - a).toFixed(1)}s of black.` });
  }
  const inGap = (a: number, b: number) => planned.some(([x, y]) => a < y + 0.3 && b > x - 0.3);
  results.forEach((r, i) => {
    const at = pieces[i].from / fps;
    for (const [a, b] of r.found.black) if (b - a >= 1 && !inGap(at + a, at + b)) out.push({ time: at + a, level: "warn", text: `The picture is black for ${(b - a).toFixed(1)}s.` });
    for (const [a, b] of r.found.frozen) if (!inGap(at + a, at + b) && !r.found.black.some(([x, y]) => a < y && b > x)) out.push({ time: at + a, level: "info", text: `The picture doesn't move for ${(b - a).toFixed(1)}s.` });
  });
  if (!anySound) { out.push({ time: null, level: "warn", text: "This video has no sound." }); return out; }
  let q: number | null = null;
  const quiet: [number, number][] = [];
  for (const m of log.matchAll(/silence_(start|end): (-?[\d.]+)/g)) { if (m[1] === "start") q = Math.max(0, Number(m[2])); else if (q != null) { quiet.push([q, Number(m[2])]); q = null; } }
  if (q != null) quiet.push([q, total]);
  if (quiet.length === 1 && quiet[0][1] - quiet[0][0] > total * 0.95) out.push({ time: null, level: "warn", text: "The whole video is silent." });
  else for (const [a, b] of quiet) out.push({ time: a, level: sounds.some((s) => s.asset && s.from < b - 1 && s.to > a + 1) ? "info" : "warn", text: `No sound for ${(b - a).toFixed(0)}s.` });
  const I = Number([...log.matchAll(/I:\s+(-?[\d.]+) LUFS/g)].pop()?.[1] ?? NaN);
  if (Number.isFinite(I) && I < -23 && I > -69) out.push({ time: null, level: "warn", text: `The sound is quiet overall (${I.toFixed(0)} LUFS; online video is usually around -14 to -16). Turn on "Even out volume" in the audio settings.` });
  return out;
}
