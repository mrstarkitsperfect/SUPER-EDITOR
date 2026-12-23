// On-screen text and captions as one subtitle script (ASS), drawn by libass in a single pass.
// One pass costs the same for ten captions or ten thousand, and it wraps long lines by itself.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Position, TextItem, Timeline } from "../../shared/types.ts";
import { UNDER_NAME, textEdges } from "../../shared/frame.ts";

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

function anchor(p: Position, W: number, H: number) {
  const edge = textEdges(W / H);
  const [v, h] = p === "center" ? ["center", "center"] : p.split("-");
  const col = h === "left" ? 0 : h === "right" ? 2 : 1;
  return {
    an: (v === "top" ? 7 : v === "bottom" ? 1 : 4) + col,
    x: Math.round(h === "left" ? W * 0.06 : h === "right" ? W * 0.94 : W / 2),
    y: Math.round(v === "top" ? H * edge.top : v === "bottom" ? H * edge.bottom : H / 2),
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

function textEvents(it: TextItem, W: number, H: number, layer: number): string[] {
  const s = it.start, e = it.start + it.duration;
  const px = Math.round((H * it.size) / 100);
  const { an, x, y } = anchor(it.position, W, H);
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
  const line = (a: number, b: number, tags: string, text: string) => (b - a < 0.005 ? "" : `Dialogue: ${layer},${stamp(a)},${stamp(b)},Text,,0,0,0,,{${base}${tags}}${text}`);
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

function captionEvents(tl: Timeline, W: number, H: number): string[] {
  const { style, position } = tl.captions;
  if (style === "none" || !tl.captionCues?.length) return [];
  const big = style !== "subtle";
  // vertical video is narrow: keep big captions to a size that fits a few words
  const px = Math.round(big ? Math.min(H * 0.065, W * 0.105) : Math.min(H * 0.042, W * 0.055));
  const an = position === "bottom" ? 2 : 8;
  const y = Math.round(position === "top" ? H * 0.12 : position === "center" ? H * 0.58 : H * 0.92);
  const tags = `\\an${an}\\pos(${Math.round(W / 2)},${y})\\fs${Math.round(px * EM)}\\1c${big ? "&H4DE1FF&" : "&HFFFFFF&"}\\bord${(px / (big ? 12 : 18)).toFixed(1)}\\shad0${big ? "" : "\\fnInter SemiBold\\b0"}`;
  return tl.captionCues.filter((c) => c.end > c.start).map((c) => `Dialogue: 50,${stamp(c.start)},${stamp(c.end)},Text,,0,0,0,,{${tags}}${clean(big ? c.text.toUpperCase() : c.text)}`);
}

/** The whole script for the text items and captions that show in [from, to), or null when there are none. */
export function buildAss(tl: Timeline, W: number, H: number, from: number, to: number): string | null {
  const shows = (x: { start: number }, end: number) => x.start < to && end > from;
  const texts = tl.tracks
    .filter((t) => t.kind === "video" && t.id !== "V1" && !t.hidden)
    .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
    .flatMap((t) => t.items.filter((i): i is TextItem => i.type === "text" && !i.note && shows(i, i.start + i.duration)).map((i) => ({ i, layer: Number(t.id.slice(1)) })));
  const cues = tl.captionCues?.filter((c) => shows(c, c.end)) ?? [];
  const events = [...texts.flatMap(({ i, layer }) => textEvents(i, W, H, layer)), ...captionEvents({ ...tl, captionCues: cues }, W, H)];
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

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join("\n")}
`;
}

export const fontsAvailable = () => fs.existsSync(path.join(FONTS_DIR, "Inter-ExtraBold.ttf"));
