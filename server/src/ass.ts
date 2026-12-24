// On-screen text and captions as one subtitle script (ASS), drawn by libass in a single pass.
// One pass costs the same for ten captions or ten thousand, and it wraps long lines by itself.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CaptionLook, Position, Region, TextItem, Timeline } from "../../shared/types.ts";
import { captionSize, captionText, lightColour } from "../../shared/captions.ts";
import { UNDER_NAME, textEdges } from "../../shared/frame.ts";
import { partHeight, textParts } from "../../shared/textlook.ts";

/** Fonts shipped with the editor (the preview loads the same files, so export and preview match). */
export const FONTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/public/fonts");
/** libass sizes a font by its full line height; CSS and drawtext use the em size. */
const EM = 1.21;
const ANIM = 0.35;

const stamp = (t: number) => {
  const cs = Math.max(0, Math.round(t * 100));
  const p = (x: number, w = 2) => String(x).padStart(w, "0");
  return `${Math.floor(cs / 360000)}:${p(Math.floor(cs / 6000) % 60)}:${p(Math.floor(cs / 100) % 60)}.${p(cs % 100)}`;
};
/** #rrggbb -> &HBBGGRR& */
const colour = (hex: string) => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex) ?? /^#?()()()/.exec("")!;
  return m[1] ? `&H${m[3]}${m[2]}${m[1]}&`.toUpperCase() : "&HFFFFFF&";
};
/** Braces and backslashes are commands in ASS: show them as look-alikes instead. */
const clean = (s: string) => s.replace(/\\/g, "\u29F5").replace(/\{/g, "(").replace(/\}/g, ")").replace(/\r?\n/g, "\\N");

/** Where a text hangs: inside the part of the frame that is real picture, clear of its edges. */
function anchor(p: Position, W: number, H: number, a: Region) {
  const edge = textEdges(W / H), top = Math.max(edge.top, a.y + a.h * 0.05), bottom = Math.min(edge.bottom, a.y + a.h * 0.95);
  const [v, h] = p === "center" ? ["center", "center"] : p.split("-");
  const col = h === "left" ? 0 : h === "right" ? 2 : 1;
  return {
    an: (v === "top" ? 7 : v === "bottom" ? 1 : 4) + col,
    x: Math.round(W * (h === "left" ? a.x + a.w * 0.06 : h === "right" ? a.x + a.w * 0.94 : a.x + a.w / 2)),
    y: Math.round(v === "top" ? H * top : v === "bottom" ? H * bottom : H * (a.y + a.h / 2)),
  };
}

export function counterValue(c: NonNullable<TextItem["counter"]>, duration: number, into: number) {
  const span = Math.max(0.1, duration - 0.6);
  const p = Math.max(0, Math.min(1, into / span));
  const { from, to, easing } = c;
  const v = easing === "exponential" ? (Math.pow(Math.abs(to - from) + 1, p) - 1) * (Math.sign(to - from) || 1) + from
    : easing === "ease-out" ? (1 - Math.pow(1 - p, 3)) * (to - from) + from
      : p * (to - from) + from;
  return String(Math.round(v));
}

/** Name tags, family names, chapter titles and memes: every part is its own line of the script, stacked from the anchor. */
function lookEvents(it: TextItem, W: number, H: number, layer: number, a: Region): string[] {
  const parts = textParts(it, a.w * W, H), { an, x, y } = anchor(it.position, W, H, a);
  const tall = parts.reduce((s, p) => s + partHeight(p), 0), col = (an - 1) % 3;
  let top = an >= 7 ? y : an >= 4 ? y - tall / 2 : y - tall;
  const s = it.start, e = it.start + it.duration, d = Math.min(ANIM, it.duration / 2) * 1000;
  const glow: string[] = [];
  const lines = parts.map((p, i) => {
    const h = partHeight(p), px = Math.round(p.px * p.font.line), ty = Math.round(top + p.gap + p.pad);
    top += h;
    // plates touch the anchor with their edge, not with the words
    const tx = Math.round(x + (col === 0 ? p.pad : col === 2 ? -p.pad : 0));
    const slide = it.look === "name-tag" && it.animIn !== "none" ? `\\move(${tx - Math.round(W * 0.12)},${ty},${tx},${ty},0,${Math.round(d)})` : `\\pos(${tx},${ty})`;
    const pop = it.look === "meme" && it.animIn !== "none" ? `\\fscx115\\fscy115\\t(0,${Math.round(d * 0.5)},\\fscx100\\fscy100)` : "";
    const fade = `\\fad(${it.animIn === "none" ? 0 : Math.round(d * 0.7)},${it.animOut === "none" ? 0 : Math.round(d * 0.7)})`;
    const box = p.plate ? `\\3c${colour(p.plate)}\\3a&H00&\\bord${p.pad.toFixed(1)}\\shad0` : `\\3c&H000000&\\3a&H30&\\bord${p.edge.toFixed(1)}\\blur${(p.px / 90).toFixed(1)}\\4a&H60&\\shad${(p.px / 22).toFixed(1)}`;
    if (p.halo) glow.push(`Dialogue: ${layer * 10},${stamp(s)},${stamp(e)},Text,,0,0,0,,{\\q2\\an${7 + col}${slide}${fade}\\fn${p.font.ass}\\b0\\fs${px}\\fsp${p.spread.toFixed(1)}\\1a&HFF&\\4a&HFF&\\3c&H000000&\\3a&H78&\\bord${(p.px * 0.22).toFixed(1)}\\blur${(p.px * 0.16).toFixed(1)}\\shad0}${p.lines.map(clean).join("\\N")}`);
    return `Dialogue: ${layer * 10 + 1 + i},${stamp(s)},${stamp(e)},${p.plate ? "Plate" : "Text"},,0,0,0,,{\\q2\\an${7 + col}${slide}${fade}\\fn${p.font.ass}\\b0\\fs${px}\\fsp${p.spread.toFixed(1)}\\1c${colour(p.color)}${box}${pop}}${p.lines.map(clean).join("\\N")}`;
  });
  return [...glow, ...lines];
}

function textEvents(it: TextItem, W: number, H: number, layer: number, area: Region): string[] {
  if (it.look && !it.counter) return lookEvents(it, W, H, layer, area);

  const s = it.start, e = it.start + it.duration;
  const px = Math.round((H * it.size) / 100);
  const { an, x, y } = anchor(it.position, W, H, area);
  const inEnd = Math.min(s + ANIM, s + it.duration / 2), outStart = Math.max(e - ANIM, s + it.duration / 2);
  const off = an >= 7 ? -px * 2.4 : -(y + px * 2.4); // far enough up to leave the frame
  const style = (size: number) => `\\fs${Math.round(size * EM)}\\bord${Math.max(1.5, size / 16).toFixed(1)}\\shad${(size / 24).toFixed(1)}`;
  const base = `\\an${an}\\1c${colour(it.color)}${it.bold ? "" : "\\fnInter SemiBold\\b0"}${style(px)}`;

  const body = (t: number) => {
    if (!it.counter && it.layout === "name" && it.text.includes("\n")) {
      const [name, ...under] = it.text.split("\n");
      return `${clean(name)}\\N{\\fnInter SemiBold\\b0${style(px * UNDER_NAME)}}${clean(under.join("\n"))}`;
    }
    if (!it.counter) return clean(it.text);
    const n = counterValue(it.counter, it.duration, t - s);
    const label = it.text.replace("{n}", "").trim();
    if (it.layout === "stacked" && label) return `{${style(px * 0.36)}}${clean(label)}\\N{${style(px)}}${n}`;
    return clean(it.text.includes("{n}") ? it.text.replaceAll("{n}", n) : `${it.text} ${n}`.trim());
  };
  const side = { l: Math.round(W * (area.x + area.w * 0.06)), r: Math.round(W * (1 - area.x - area.w * 0.94)) };
  const line = (a: number, b: number, tags: string, text: string) => (b - a < 0.005 ? "" : `Dialogue: ${layer * 10},${stamp(a)},${stamp(b)},Text,,${side.l},${side.r},0,,{${base}${tags}}${text}`);
  const pos = `\\pos(${x},${y})`;
  const ms = (a: number, b: number) => Math.round((b - a) * 1000);

  // motion for one stretch [a,b): the entrance, the hold, or the exit
  const motion = (a: number, b: number): string => {
    if (b <= inEnd + 0.001) {
      const d = ms(s, inEnd);
      if (it.animIn === "drop-down") return `\\move(${x},${Math.round(y + off)},${x},${y},0,${d})`;
      if (it.animIn === "slide-left") return `\\move(${x + W},${y},${x},${y},0,${d})`;
      if (it.animIn === "slide-up") return `\\move(${x},${y + Math.round(H * 0.5)},${x},${y},0,${d})`;
      if (it.animIn === "fade") return `${pos}\\fad(${d},0)`;
      if (it.animIn === "pop") return `${pos}\\fad(${Math.round(d / 3)},0)\\fscx30\\fscy30\\t(0,${Math.round(d * 0.7)},\\fscx108\\fscy108)\\t(${Math.round(d * 0.7)},${d},\\fscx100\\fscy100)`;
      return pos;
    }
    if (a >= outStart - 0.001) {
      const d = ms(outStart, e);
      if (it.animOut === "slide-up" || it.animOut === "drop-down") return `\\move(${x},${y},${x},${Math.round(y + off)},0,${d})`;
      if (it.animOut === "slide-left") return `\\move(${x},${y},${x - W},${y},0,${d})`;
      if (it.animOut === "fade") return `${pos}\\fad(0,${d})`;
      if (it.animOut === "pop") return `${pos}\\fad(0,${d})\\t(0,${d},\\fscx30\\fscy30)`;
      return pos;
    }
    return pos;
  };

  const out: string[] = [];
  if (!it.counter) {
    for (const [a, b] of [[s, inEnd], [inEnd, outStart], [outStart, e]]) out.push(line(a, b, motion(a, b), body(a)));
    return out.filter(Boolean);
  }
  // counters: one event per number shown. The in/out moves play while the number holds.
  out.push(line(s, inEnd, motion(s, inEnd), body(s)));
  let from = inEnd, shown = body(inEnd);
  for (let t = inEnd; t < outStart; t += 1 / 30) {
    const now = body(t);
    if (now === shown) continue;
    out.push(line(from, t, pos, shown));
    from = t; shown = now;
  }
  out.push(line(from, outStart, pos, shown), line(outStart, e, motion(outStart, e), body(e)));
  return out.filter(Boolean);
}

/** Big captions with the spoken word marked. Every word is its own event, so the mark follows the voice. */
function dressedCaptions(tl: Timeline, W: number, H: number, look: CaptionLook): string[] {
  const { position } = tl.captions, s = captionSize(look, W, H), px = s.px, y = Math.round(H * s.y[position]), accent = tl.captions.accent || "#ff5a1f", out: string[] = [];
  const at = `\\an5\\pos(${Math.round(W / 2)},${y})\\fs${Math.round(px * EM)}\\fn${look === "one" ? "Anton" : look === "soft" ? "Inter SemiBold" : "Inter ExtraBold"}`;
  const shown = (t: string) => clean(captionText(tl.captions, t));
  for (const c of tl.captionCues ?? []) {
    const words = c.words?.length ? c.words : [{ text: c.text, start: c.start, end: c.end }], ev = (layer: number, a: number, b: number, body: string) => { if (b - a > 0.005) out.push(`Dialogue: ${layer},${stamp(a)},${stamp(b)},${body}`); };
    const whole = words.map((w) => shown(w.text)).join(" ");
    if (look === "plate") ev(499, c.start, c.end, `Plate,,0,0,0,,{${at}\\1a&HFF&\\3c&H141010&\\bord${(px * 0.24).toFixed(1)}\\shad0}${whole}`);
    words.forEach((w, k) => {
      const a = k ? w.start : c.start, b = k + 1 < words.length ? words[k + 1].start : c.end;
      if (look === "box") ev(499, a, b, `Plate,,0,0,0,,{${at}\\1a&HFF&\\3c${colour(accent)}\\bord${(px * 0.17).toFixed(1)}\\shad0}${words.map((v, j) => `{\\3a&H${j === k ? "00" : "FF"}&}${shown(v.text)}`).join(" ")}`);
      const lit = look === "accent" || look === "plate" || look === "one", tone = look === "box" && lightColour(accent);
      ev(500, a, b, `Text,,0,0,0,,{${at}\\1c&HFFFFFF&\\bord${look === "soft" ? 0 : (px * 0.07).toFixed(1)}\\shad${look === "soft" ? (px * 0.05).toFixed(1) : 0}${look === "one" ? "\\fscx70\\fscy70\\t(0,90,\\fscx100\\fscy100)" : ""}}${words.map((v, j) => `{\\1c${j === k && lit ? colour(accent) : j === k && tone ? "&H141010&\\bord0" : `&HFFFFFF&${tone ? `\\bord${(px * 0.07).toFixed(1)}` : ""}`}}${shown(v.text)}`).join(" ")}`);
    });
  }
  return out;
}

function captionEvents(tl: Timeline, W: number, H: number): string[] {
  const { style, position } = tl.captions;
  if (style === "none" || !tl.captionCues?.length) return [];
  const big = style !== "subtle", look = tl.captions.look;
  if (big && look) return dressedCaptions(tl, W, H, look);
  // vertical video is narrow: keep big captions to a size that fits a few words
  const px = Math.round(big ? Math.min(H * 0.065, W * 0.105) : Math.min(H * 0.042, W * 0.055));
  const an = position === "bottom" ? 2 : 8;
  const y = Math.round(position === "top" ? H * 0.12 : position === "center" ? H * 0.58 : H * 0.92);
  const tags = `\\an${an}\\pos(${Math.round(W / 2)},${y})\\fs${Math.round(px * EM)}\\1c${big ? "&H4DE1FF&" : "&HFFFFFF&"}\\bord${(px / (big ? 12 : 18)).toFixed(1)}\\shad0${big ? "" : "\\fnInter SemiBold\\b0"}`;
  return tl.captionCues.filter((c) => c.end > c.start).map((c) => `Dialogue: 500,${stamp(c.start)},${stamp(c.end)},Text,,0,0,0,,{${tags}}${clean(big ? c.text.toUpperCase() : c.text)}`);
}

/** The whole script for the text items and captions that show in [from, to), or null when there are none. */
export function buildAss(tl: Timeline, W: number, H: number, from: number, to: number, areaOf: (i: TextItem) => Region = () => ({ x: 0, y: 0, w: 1, h: 1 })): string | null {
  const shows = (x: { start: number }, end: number) => x.start < to && end > from;
  const texts = tl.tracks
    .filter((t) => t.kind === "video" && t.id !== "V1" && !t.hidden)
    .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
    .flatMap((t) => t.items.filter((i): i is TextItem => i.type === "text" && !i.note && shows(i, i.start + i.duration)).map((i) => ({ i, layer: Number(t.id.slice(1)) })));
  const cues = tl.captionCues?.filter((c) => shows(c, c.end)) ?? [];
  const events = [...texts.flatMap(({ i, layer }) => textEvents(i, W, H, layer, areaOf(i))), ...captionEvents({ ...tl, captionCues: cues }, W, H)];
  if (!events.length) return null;
  const m = Math.round(W * 0.06);
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 0
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Text,Inter ExtraBold,60,&H00FFFFFF,&H00FFFFFF,&H26000000,&H80000000,0,0,0,0,100,100,0,0,1,3,2,5,${m},${m},0,1
Style: Plate,Inter ExtraBold,60,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,3,8,0,7,${m},${m},0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join("\n")}
`;
}

export const fontsAvailable = () => fs.existsSync(path.join(FONTS_DIR, "Inter-ExtraBold.ttf"));
