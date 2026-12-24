// Caption styles and how words are grouped, the same for the live preview and the export.
import type { CaptionCue, CaptionLook, StyleProfile } from "./types.ts";

export const CAPTION_LOOKS: { id: CaptionLook; name: string }[] = [
  { id: "box", name: "Box on the spoken word" }, { id: "accent", name: "Spoken word in colour" }, { id: "white", name: "White capitals" },
  { id: "plate", name: "Black label" }, { id: "one", name: "One word at a time" }, { id: "soft", name: "White, soft shadow" },
];
/** Words shown together. */
export const captionWords = (c: StyleProfile["captions"]) => (c.style === "subtle" ? 7 : c.look === "one" ? 1 : c.look === "soft" || c.look === "plate" ? 4 : 3);
/** Small letters or capitals. */
export const captionText = (c: StyleProfile["captions"], s: string) => (c.style === "subtle" || c.look === "soft" || c.look === "plate" || c.look === "box" ? s : s.toUpperCase());

/** Groups words into captions: a few at a time, a new one after a pause or a full stop. */
export function groupWords(words: { text: string; start: number; end: number }[], c: StyleProfile["captions"]): CaptionCue[] {
  const cues: CaptionCue[] = [], most = captionWords(c);
  let cur: typeof words = [];
  const flush = () => { if (cur.length) cues.push({ start: cur[0].start, end: cur[cur.length - 1].end, text: cur.map((w) => w.text).join(" ").trim(), words: cur }); cur = []; };
  for (const w of words) {
    if (cur.length && (cur.length >= most || w.start - cur[cur.length - 1].end > 0.6 || /[.!?]$/.test(cur[cur.length - 1].text))) flush();
    cur.push(w);
  }
  flush();
  return cues;
}

/** Where dressed captions sit and how big they are: height of the middle as a share of the frame. Low enough to leave the face free, high enough for the buttons of social apps. */
export const captionSize = (look: CaptionLook, W: number, H: number) => ({
  px: look === "one" ? Math.min(H * 0.1, W * 0.17) : Math.min(H * 0.058, W * 0.072),
  y: { top: 0.14, center: 0.6, bottom: W < H ? 0.78 : 0.88 },
});
export const lightColour = (hex: string) => { const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); return v[0] * 0.3 + v[1] * 0.59 + v[2] * 0.11 > 165; };
