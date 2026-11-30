// Export the timeline to MP4 with one ffmpeg filter graph.
import fs from "node:fs";
import path from "node:path";
import type { Aspect, AudioItem, AudioSettings, ClipItem, ColorFix, EffectItem, FlashItem, Position, SfxItem, TextItem, Timeline } from "../../shared/types.ts";
import { type Ctx, fileBoundaries, mainTrack, resolveAudio, resolveSource, timelineDuration } from "./engine.ts";
import { angleClips } from "./angles.ts";
import { run } from "./ffmpeg.ts";
import { sfxPath } from "./sfx.ts";
import { assetPath, DIRS, id } from "./store.ts";

const FONT_CANDIDATES = [
  process.env.STYLECUT_FONT ?? "",
  "/usr/share/fonts/opentype/inter/Inter-Bold.otf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
  "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
  "/Library/Fonts/Arial Bold.ttf",
  "C:/Windows/Fonts/arialbd.ttf",
];
const FONT = FONT_CANDIDATES.find((f) => f && fs.existsSync(f));

export function frameSize(aspect: Aspect, base = 1080): [number, number] {
  switch (aspect) {
    case "9:16": return [base, Math.round((base * 16) / 9 / 2) * 2];
    case "1:1": return [base, base];
    case "4:5": return [base, Math.round((base * 5) / 4 / 2) * 2];
    default: return [Math.round((base * 16) / 9 / 2) * 2, base];
  }
}

const esc = (s: string) => s.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
const n = (x: number) => x.toFixed(3);

function posExpr(p: Position): { x: string; y: string } {
  const [v, h] = p === "center" ? ["center", "center"] : p.split("-");
  const x = h === "left" ? "w*0.06" : h === "right" ? "w-tw-w*0.06" : "(w-tw)/2";
  const y = v === "top" ? "h*0.07" : v === "bottom" ? "h-th-h*0.1" : "(h-th)/2";
  return { x, y };
}

const ANIM = 0.35;

function textFilter(it: TextItem, H: number, tmpFiles: string[]): string {
  if (!FONT) return "";
  if (it.layout === "stacked" && it.counter && it.text.replace("{n}", "").trim()) {
    // small label on top, big number underneath (e.g. DAY / 44)
    const label = it.text.replace("{n}", "").trim();
    const big = Math.round((H * it.size) / 100);
    return [
      textFilterOne({ ...it, counter: undefined, text: label, size: it.size * 0.36 }, H, tmpFiles, 0),
      textFilterOne({ ...it, text: "{n}" }, H, tmpFiles, Math.round(big * 0.42)),
    ].join(",");
  }
  return textFilterOne(it, H, tmpFiles, 0);
}

function textFilterOne(it: TextItem, H: number, tmpFiles: string[], yOffset: number): string {
  if (!FONT) return "";
  const s = it.start, e = it.start + it.duration;
  const pe = posExpr(it.position);
  const x = pe.x;
  const y = yOffset ? `(${pe.y})+${yOffset}` : pe.y;
  const pin = `min(1,(t-${n(s)})/${ANIM})`;
  const pout = `max(0,(t-${n(e - ANIM)})/${ANIM})`;
  let yExpr = y, xExpr = x, alpha = "1";
  if (it.animIn === "drop-down") yExpr = `(${y})-(1-${pin})*((${y})+th)`;
  if (it.animIn === "slide-left") xExpr = `(${x})+(1-${pin})*(w-(${x}))`;
  if (it.animIn === "fade" || it.animIn === "pop") alpha = pin;
  if (it.animOut === "slide-up") yExpr = `(${yExpr})-${pout}*((${y})+th)`;
  if (it.animOut === "fade" || it.animOut === "pop") alpha = `(${alpha})*(1-${pout})`;

  let textOpt: string;
  if (it.counter) {
    const { from, to, easing } = it.counter;
    const span = Math.max(0.1, it.duration - 0.6);
    const p = `clip((t-${n(s)})/${n(span)}\\,0\\,1)`;
    const f =
      easing === "exponential" ? `(pow(${Math.abs(to - from) + 1}\\,${p})-1)*${Math.sign(to - from) || 1}+${from}`
        : easing === "ease-out" ? `(1-pow(1-${p}\\,3))*${to - from}+${from}`
          : `${p}*${to - from}+${from}`;
    const parts = it.text.replace(/[%\\]/g, "").split("{n}");
    const value = `%{eif\\:${f}\\:d}`;
    textOpt = `text='${parts.map(esc).join(value)}${parts.length === 1 && it.text.trim() ? " " + value : parts.length === 1 ? value : ""}':expansion=normal`;
  } else {
    const file = path.join(DIRS.tmp, `${id("txt")}.txt`);
    fs.writeFileSync(file, it.text);
    tmpFiles.push(file);
    textOpt = `textfile='${esc(file)}':expansion=none`;
  }
  const size = Math.round((H * it.size) / 100);
  return `drawtext=fontfile='${esc(FONT)}':${textOpt}:fontsize=${size}:fontcolor=${it.color.replace("#", "0x")}:borderw=${Math.max(2, Math.round(size / 14))}:bordercolor=black@0.85:shadowx=0:shadowy=${Math.round(size / 18)}:shadowcolor=black@0.5:x='${xExpr}':y='${yExpr}':alpha='${alpha}':enable='between(t,${n(s)},${n(e)})'`;
}

function captionFilters(tl: Timeline, H: number, tmpFiles: string[]): string[] {
  if (!FONT || tl.captions.style === "none" || !tl.captionCues?.length) return [];
  const big = tl.captions.style === "bold-pop" || tl.captions.style === "karaoke";
  const size = Math.round(H * (big ? 0.065 : 0.042));
  const y = tl.captions.position === "top" ? "h*0.12" : tl.captions.position === "center" ? "(h-th)/2+h*0.12" : "h-th-h*0.08";
  return tl.captionCues.map((c) => {
    const file = path.join(DIRS.tmp, `${id("cap")}.txt`);
    fs.writeFileSync(file, big ? c.text.toUpperCase() : c.text);
    tmpFiles.push(file);
    return `drawtext=fontfile='${esc(FONT)}':textfile='${esc(file)}':expansion=none:fontsize=${size}:fontcolor=${big ? "0xFFE14D" : "white"}:borderw=${big ? Math.round(size / 9) : 3}:bordercolor=black:x='(w-tw)/2':y='${y}':enable='between(t,${n(c.start)},${n(c.end)})'`;
  });
}

/** Camera color match: channel gains, then contrast around mid grey. */
export function colorFixFilter(f: ColorFix): string {
  return `colorchannelmixer=rr=${f.r.toFixed(3)}:gg=${f.g.toFixed(3)}:bb=${f.b.toFixed(3)},eq=contrast=${f.contrast.toFixed(3)}:brightness=${f.brightness.toFixed(3)}`;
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
  if (a.normalize) f.push("loudnorm=I=-16:TP=-1.5:LRA=11", "aresample=48000");
  return f.join(",");
}

export async function renderTimeline(tl: Timeline, ctx: Ctx, opts: { height?: number; range?: [number, number] }, onProgress?: (p: number, m: string) => void): Promise<string> {
  const [W, H] = frameSize(tl.aspect, opts.height ?? 1080);
  const FPS = 30;
  const tmpFiles: string[] = [];
  const args: string[] = ["-y", "-hide_banner"];
  const filters: string[] = [];
  const segV: string[] = [];
  let input = 0;

  const v1 = mainTrack(tl);
  // a multicam clip that crosses the point where a camera's file ends (or another starts) renders as pieces,
  // so each piece reads from the right file
  const clips = v1.items.filter((i): i is ClipItem => i.type === "clip").sort((a, b) => a.start - b.start).flatMap((c) => {
    const cuts = fileBoundaries(c, c.srcIn, c.srcIn + c.duration, ctx);
    if (!cuts.length) return [c];
    const edges = [c.srcIn, ...cuts, c.srcIn + c.duration];
    return edges.slice(0, -1).map((e, k) => ({ ...c, srcIn: e, start: c.start + (e - c.srcIn), duration: edges[k + 1] - e }));
  });
  const total = timelineDuration(tl);
  let cursor = 0;
  const gap = (d: number) => {
    const k = segV.length;
    filters.push(`color=c=black:s=${W}x${H}:r=${FPS}:d=${n(d)},format=yuv420p,setsar=1[gv${k}]`);
    segV.push(`[gv${k}]`);
  };

  // Video: one input per clip. Sound is laid out separately so a fixed main-audio source
  // (a recorder track, one good mic) plays as one continuous piece across camera cuts.
  type ASeg = { asset: import("../../shared/types.ts").MediaAsset | null; time: number; dur: number; volume: number; start: number };
  const aSegs: ASeg[] = [];
  const pushA = (seg: ASeg) => {
    const p = aSegs[aSegs.length - 1];
    if (p && p.asset && seg.asset && p.asset.id === seg.asset.id && p.volume === seg.volume &&
      Math.abs(p.start + p.dur - seg.start) < 0.02 && Math.abs(p.time + p.dur - seg.time) < 0.02) { p.dur += seg.dur; return; }
    if (p && !p.asset && !seg.asset) { p.dur += seg.dur; return; }
    aSegs.push(seg);
  };
  const gapA = (d: number, at: number) => pushA({ asset: null, time: 0, dur: d, volume: 1, start: at });

  for (const c of clips) {
    if (c.start - cursor > 0.04) { gap(c.start - cursor); gapA(c.start - cursor, cursor); }
    const r = resolveSource(c, c.srcIn, ctx);
    const ra = resolveAudio(c, c.srcIn, ctx);
    if (ra && ra.asset.hasAudio) pushA({ asset: ra.asset, time: ra.time, dur: c.duration, volume: c.volume ?? 1, start: c.start });
    else gapA(c.duration, c.start);
    if (!r) { gap(c.duration); cursor = c.start + c.duration; continue; }
    const k = segV.length;
    const startInFile = Math.max(0, r.time);
    const lead = Math.max(0, -r.time); // multicam angle that hasn't started yet
    args.push("-ss", n(startInFile), "-t", n(c.duration), "-i", assetPath(r.asset));
    const z = Math.max(1, c.zoom || 1);
    const zw = Math.round((W * z) / 2) * 2, zh = Math.round((H * z) / 2) * 2;
    const g = c.multicamId ? ctx.multicams.find((m) => m.id === c.multicamId) : undefined;
    const fix = g?.angles.find((a) => angleClips(a).some((x) => x.assetId === r.asset.id))?.color;
    filters.push(
      `[${input}:v]scale=${zw}:${zh}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${FPS},setsar=1` +
      (fix ? `,${colorFixFilter(fix)}` : "") + ",format=yuv420p" +
      (lead > 0 ? `,tpad=start_duration=${n(lead)}:color=black` : "") +
      `,trim=0:${n(c.duration)},setpts=PTS-STARTPTS[v${k}]`,
    );
    segV.push(`[v${k}]`);
    input++;
    cursor = c.start + c.duration;
  }
  if (total - cursor > 0.04) { gap(total - cursor); gapA(total - cursor, cursor); }
  if (!segV.length) throw new Error("The timeline is empty");

  aSegs.forEach((sg, i) => {
    if (!sg.asset) { filters.push(`anullsrc=r=48000:cl=stereo,atrim=0:${n(sg.dur)}[ma${i}]`); return; }
    const startInFile = Math.max(0, sg.time);
    const lead = Math.max(0, -sg.time);
    args.push("-ss", n(startInFile), "-t", n(sg.dur), "-i", assetPath(sg.asset));
    filters.push(`[${input}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${sg.volume}` + (lead > 0 ? `,adelay=${Math.round(lead * 1000)}:all=1` : "") + `,apad,atrim=0:${n(sg.dur)},asetpts=PTS-STARTPTS[ma${i}]`);
    input++;
  });

  filters.push(`${segV.join("")}concat=n=${segV.length}:v=1:a=0[base]`);
  filters.push(`${aSegs.map((_, i) => `[ma${i}]`).join("")}concat=n=${aSegs.length}:v=0:a=1[mainRaw]`);
  const fixes = audioChain(tl.audio);
  filters.push(`[mainRaw]${fixes || "anull"}[mainA]`);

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
      const col = fx.color.replace("#", "0x");
      if (fx.effect === "light-sweep") {
        const I = (0.55 + fx.intensity * 0.45).toFixed(2);
        // a diagonal shine whose centre travels left to right across the box during its slot
        filters.push(
          `color=c=white:s=${rw}x${rh}:r=30:d=${n(slot)},format=rgba,` +
          `geq=r='255':g='255':b='255':a='255*${I}*exp(-pow((X-0.45*Y-(-0.6*W+2.2*W*T/${n(slot)}))/(W*0.09+4),2))',` +
          `setpts=PTS+${n(s0)}/TB[sw${k}]`,
        );
        chain += `[g${k}];[g${k}][sw${k}]overlay=x=${rx}:y=${ry}:eof_action=pass:${en}`;
        k++;
      } else if (fx.effect === "glow") {
        const th = Math.max(3, Math.round(Math.min(W, H) * 0.008));
        chain += `,drawbox=x=${rx - th}:y=${ry - th}:w=${rw + 2 * th}:h=${rh + 2 * th}:color=${col}@${(0.5 + fx.intensity * 0.45).toFixed(2)}:t=${th}:${en}`;
        chain += `,drawbox=x=${rx - 3 * th}:y=${ry - 3 * th}:w=${rw + 6 * th}:h=${rh + 6 * th}:color=${col}@0.25:t=${th}:${en}`;
      } else if (fx.effect === "spotlight") {
        const a = (0.45 + fx.intensity * 0.35).toFixed(2);
        chain += `,drawbox=x=0:y=0:w=${W}:h=${ry}:color=black@${a}:t=fill:${en}`;
        chain += `,drawbox=x=0:y=${ry + rh}:w=${W}:h=${Math.max(0, H - ry - rh)}:color=black@${a}:t=fill:${en}`;
        chain += `,drawbox=x=0:y=${ry}:w=${rx}:h=${rh}:color=black@${a}:t=fill:${en}`;
        chain += `,drawbox=x=${rx + rw}:y=${ry}:w=${Math.max(0, W - rx - rw)}:h=${rh}:color=black@${a}:t=fill:${en}`;
      }
    });
  }

  // overlays from V2+ (lower tracks first so higher tracks draw on top)
  for (const t of videoTracks) {
    for (const it of t.items) {
      if (it.type === "text") { const f = textFilter(it, H, tmpFiles); if (f) chain += "," + f; }
      if (it.type === "flash") {
        const f = it as FlashItem;
        const mid = f.start + f.duration / 2;
        chain += `,drawbox=x=0:y=0:w=iw:h=ih:color=${f.color.replace("#", "0x")}@0.92:t=fill:enable='between(t,${n(f.start)},${n(f.start + f.duration)})'`;
        void mid;
      }
    }
  }
  for (const cf of captionFilters(tl, H, tmpFiles)) chain += "," + cf;
  chain += "[vout]";
  filters.push(chain);

  // audio: dialogue + imported audio (music beds duck under the dialogue) + sfx
  const a1 = tl.tracks.find((t) => t.id === "A1");
  const audioTracks = tl.tracks.filter((t) => t.kind === "audio" && !t.muted);
  const sfx = audioTracks.flatMap((t) => t.items.filter((i): i is SfxItem => i.type === "sfx"));
  const files = audioTracks.flatMap((t) => t.items.filter((i): i is AudioItem => i.type === "audio"));
  const mixIns: string[] = [];
  const ducked: string[] = [];
  for (const f of files) {
    const asset = ctx.media.find((m) => m.id === f.assetId);
    if (!asset?.hasAudio) continue;
    args.push("-ss", n(Math.max(0, f.srcIn)), "-t", n(f.duration), "-i", assetPath(asset));
    const fi = Math.min(f.fadeIn || 0, f.duration / 2), fo = Math.min(f.fadeOut || 0, f.duration / 2);
    filters.push(
      `[${input}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${f.volume ?? 1}` +
      (fi > 0.01 ? `,afade=t=in:st=0:d=${n(fi)}` : "") + (fo > 0.01 ? `,afade=t=out:st=${n(f.duration - fo)}:d=${n(fo)}` : "") +
      `,adelay=${Math.round(f.start * 1000)}:all=1[f${input}]`,
    );
    (f.duck && !a1?.muted ? ducked : mixIns).push(`[f${input}]`);
    input++;
  }
  if (a1?.muted) filters.push(`[mainA]anullsink`);
  else if (ducked.length) {
    // music drops ~12 dB while anyone talks and comes back up in the gaps
    filters.push(`[mainA]asplit=2[dlg][key]`);
    filters.push(`${ducked.join("")}amix=inputs=${ducked.length}:normalize=0:duration=longest,apad,atrim=0:${n(total)}[bed]`);
    filters.push(`[bed][key]sidechaincompress=threshold=0.02:ratio=6:attack=30:release=600:makeup=1[bedduck]`);
    mixIns.unshift("[dlg]", "[bedduck]");
  } else mixIns.unshift("[mainA]");
  for (const s of sfx) {
    args.push("-i", sfxPath(s.sound));
    const ms = Math.round(s.start * 1000);
    filters.push(`[${input}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${s.volume},adelay=${ms}:all=1[s${input}]`);
    mixIns.push(`[s${input}]`);
    input++;
  }
  if (mixIns.length) {
    filters.push(`${mixIns.join("")}amix=inputs=${mixIns.length}:normalize=0:duration=longest,apad,atrim=0:${n(total)},alimiter=limit=0.95[aout]`);
  } else {
    filters.push(`anullsrc=r=48000:cl=stereo,atrim=0:${n(total)}[aout]`);
  }

  const script = path.join(DIRS.tmp, `${id("fg")}.txt`);
  fs.writeFileSync(script, filters.join(";\n"));
  tmpFiles.push(script);
  const out = path.join(DIRS.exports, `stark-choppa-${new Date().toISOString().replace(/[:.]/g, "-")}.mp4`);
  args.push("-filter_complex_script", script, "-map", "[vout]", "-map", "[aout]");
  if (opts.range) args.push("-ss", n(opts.range[0]), "-to", n(opts.range[1]));
  args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-t", n(total), out);

  const r = await run("ffmpeg", args, (line) => {
    const m = line.match(/time=(\d+):(\d+):([\d.]+)/);
    if (m && total) {
      const t = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
      onProgress?.(Math.min(0.99, t / total), `Rendering ${Math.round((t / total) * 100)}%`);
    }
  });
  for (const f of tmpFiles) fs.rmSync(f, { force: true });
  if (r.code !== 0) throw new Error("Render failed: " + r.stderr.slice(-1200));
  return out;
}
