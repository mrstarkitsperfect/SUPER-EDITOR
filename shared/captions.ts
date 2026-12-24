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
