// The dressed-up kinds of on-screen text (name tags, family names, chapter titles, memes), described once so the
// live preview and the export draw the same thing. The words stay plain text with line breaks: each line has a job.
import { clipFit } from "./frame.ts";
import type { ClipItem, MediaAsset, Region, TextItem, TextLook, Timeline } from "./types.ts";

export const TEXT_LOOKS: { id: TextLook; name: string; lines: string }[] = [
  { id: "name-tag", name: "Name tag", lines: "Line 1: the name. Line 2: who they are, or a joke." },
  { id: "family", name: "Family name", lines: "Line 1: small word (THE). Line 2: the name. Line 3: their tagline." },
  { id: "chapter", name: "Chapter title", lines: "Line 1: small line (Saturday). Line 2: the title. Line 3: what is about to happen." },
  { id: "glam", name: "Glamour", lines: "Two lines: the name, then who they are. Three lines: a scene title, with a small line above and a sentence below." },
  { id: "meme", name: "Meme text", lines: "Big white letters with a black edge." },
];

interface Font { ass: string; css: string; /** Line height in ems, the same in both renderers. */ line: number; /** Average letter width in ems, capitals and small letters. */ up: number; low: number }
const BEBAS: Font = { ass: "Bebas Neue", css: "'Bebas Neue'", line: 1.2, up: 0.4, low: 0.4 };
const ANTON: Font = { ass: "Anton", css: "Anton", line: 1.505, up: 0.47, low: 0.42 };
const SERIF: Font = { ass: "Choppa Serif Black", css: "'Choppa Serif Black'", line: 1.333, up: 0.79, low: 0.53 };
const ITALIC: Font = { ass: "Choppa Serif Italic", css: "'Choppa Serif Italic'", line: 1.333, up: 0.7, low: 0.46 };
const INTER: Font = { ass: "Inter SemiBold", css: "Inter", line: 1.21, up: 0.7, low: 0.56 };

/** One block of lines in one style, sizes in pixels of the finished frame. */
export interface TextPart {
  lines: string[]; font: Font; px: number; color: string;
  /** A solid plate behind the words. */
  plate?: string;
  /** Room around the words on a plate. */
  pad: number;
  /** Thickness of the black edge, and how far letters are spread. */
  edge: number; spread: number;
  /** Space above this part. */
  gap: number;
  /** A soft dark glow behind the letters, so they read over a busy picture. */
  halo?: boolean;
}

const RED = "#c1121f", GOLD = "#f4d58d", CHAMPAGNE = "#f3dfc1", WHITE = "#ffffff";

const letters = (s: string, f: Font) => { let w = 0; for (const c of s) w += c === " " ? 0.25 : /[A-Z0-9&@#%]/.test(c) ? f.up : f.low; return w; };
const width = (s: string, f: Font, px: number, spread: number) => letters(s, f) * px + s.length * spread;
/** Breaks lines that are too wide, keeping the ones already there. */
function fold(lines: string[], f: Font, px: number, spread: number, max: number): string[] {
  const at = (l: string, room: number) => l.split(/\s+/).filter(Boolean).reduce<string[]>((o, w) => {
    const last = o[o.length - 1];
    if (last !== undefined && width(`${last} ${w}`, f, px, spread) <= room) o[o.length - 1] = `${last} ${w}`; else o.push(w);
    return o;
  }, []);
  return lines.flatMap((l) => {
    let best = at(l, max);
    // lines of about the same length: narrower for as long as it takes no extra line, so no single word is left over
    for (let room = max * 0.96; best.length > 1 && room > max * 0.4; room *= 0.96) { const t = at(l, room); if (t.length > best.length) break; best = t; }
    return best;
  });
}
/** The biggest size, up to `px`, at which the longest word still fits. */
const fitted = (lines: string[], f: Font, px: number, spread: number, max: number) => {
  const longest = Math.max(1, ...lines.flatMap((l) => l.split(/\s+/)).map((w) => width(w, f, 1, spread / px)));
  return Math.min(px, max / longest);
};

/** The parts of a dressed-up text, top to bottom, for an area `w` pixels wide. */
export function textParts(it: Pick<TextItem, "text" | "look" | "size" | "color">, w: number, H: number): TextPart[] {
  const px = (H * it.size) / 100, max = w * 0.88;
  const rows = it.text.split("\n").map((l) => l.trim()).filter(Boolean);
  if (!rows.length) return [];
  const part = (lines: string[], font: Font, size: number, color: string, x: Partial<TextPart> = {}, oneSize = false): TextPart => {
    const spread = (x.spread ?? 0) * size, pad = x.plate ? size * 0.24 : 0;
    const s = oneSize ? fitted(lines, font, size, spread, max - pad * 2) : size;
    return { lines: fold(lines, font, s, (x.spread ?? 0) * s, max - pad * 2), font, px: s, color, pad, edge: (x.edge ?? 0) * s, gap: (x.gap ?? 0) * s, ...(x.plate ? { plate: x.plate } : {}), spread: (x.spread ?? 0) * s, ...(x.halo ? { halo: true } : {}) };
  };
  if (it.look === "name-tag") {
    const [name, ...under] = rows;
    return [
      part([name.toUpperCase()], BEBAS, px * 1.5, WHITE, { plate: RED, spread: 0.03 }, true),
      ...(under.length ? [part(under, INTER, px * 0.72, "#15151a", { plate: WHITE })] : []),
    ];
  }
  if (it.look === "family") {
    // "THE / RIVERAS / tagline", or just the name, or name and tagline
    const small = rows.length > 1 && rows[0].length <= 4 ? rows.shift()! : "";
    const [name, ...under] = rows;
    return [
      ...(small ? [part([small.toUpperCase()], ITALIC, px * 0.52, WHITE, { edge: 0.04, spread: 0.18, halo: true })] : []),
      ...(name ? [part([name.toUpperCase()], SERIF, px * 1.25, GOLD, { edge: 0.025, spread: 0.03, gap: small ? -0.12 : 0, halo: true }, true)] : []),
      ...(under.length ? [part(under, ITALIC, px * 0.56, WHITE, { edge: 0.06, gap: 0.06, halo: true })] : []),
    ];
  }
  if (it.look === "chapter") {
    const small = rows.length > 2 ? rows.shift()! : "";
    const [head, ...under] = rows;
    return [
      ...(small ? [part([small.toUpperCase()], BEBAS, px * 0.72, WHITE, { plate: RED, spread: 0.12 })] : []),
      part([head.toUpperCase()], ANTON, px * 1.75, WHITE, { edge: 0.03, spread: 0.01, halo: true }, head.length < 12),
      ...(under.length ? [part(under, INTER, px * 0.72, WHITE, { edge: 0.07, gap: 0.1, halo: true })] : []),
    ];
  }
  if (it.look === "glam") {
    // no plates: thin spaced capitals and a soft serif, the way glossy celebrity shows do it
    const small = rows.length > 2 ? rows.shift()! : "";
    const [head, ...under] = rows;
    if (!small) return [
      part([head.toUpperCase()], INTER, px * 1.15, WHITE, { spread: 0.2, edge: 0.03, halo: true }, true),
      ...(under.length ? [part(under, ITALIC, px * 0.88, CHAMPAGNE, { edge: 0.04, gap: 0.02, halo: true })] : []),
    ];
    return [
      part([small.toUpperCase()], INTER, px * 0.66, CHAMPAGNE, { spread: 0.26, edge: 0.04, halo: true }),
      part([head], SERIF, px * 1.6, WHITE, { edge: 0.02, halo: true }),
      part(under, ITALIC, px * 0.82, WHITE, { edge: 0.05, gap: 0.08, halo: true }),
    ];
  }
  return [part(rows.map((r) => r.toUpperCase()), ANTON, px, it.color || WHITE, { edge: 0.09 })];
}

export const partHeight = (p: TextPart) => p.gap + p.pad * 2 + p.lines.length * p.px * p.font.line;

// ---------- where the picture is ----------

const FULL: Region = { x: 0, y: 0, w: 1, h: 1 };

/** The part of the frame one shot fills. A clip shown whole over a blurred copy fills only the middle. */
export function pictureArea(c: Pick<ClipItem, "fit" | "zoom">, a: Pick<MediaAsset, "width" | "height"> | undefined, frameRatio: number): Region {
  if (!a?.width || !a.height || clipFit(c, a, frameRatio) !== "blur") return FULL;
  const r = a.width / a.height, z = c.zoom || 1;
  const w = Math.min(1, (r > frameRatio ? 1 : r / frameRatio) * z), h = Math.min(1, (r > frameRatio ? frameRatio / r : 1) * z);
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

/** The part of the frame that is real picture for as long as a text is up, so words land on the video and never on the blurred edges. */
export function textArea(it: Pick<TextItem, "start" | "duration">, tl: Timeline, assetOf: (c: ClipItem) => Pick<MediaAsset, "width" | "height"> | undefined, frameRatio: number): Region {
  let a = FULL;
  for (const c of tl.tracks.find((t) => t.id === "V1")?.items ?? []) {
    if (c.type !== "clip" || c.start > it.start + it.duration - 0.15 || c.start + c.duration < it.start + 0.15) continue;
    const b = pictureArea(c, assetOf(c), frameRatio);
    const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
    a = { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y };
  }
  return a.w > 0.15 && a.h > 0.15 ? a : FULL;
}
