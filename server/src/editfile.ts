// An edit on its own, without the footage: a small file that opens in another copy of the project.
// Clips are found again by their id, and when that is new (the footage was linked again), by file name and length.
import type { MediaAsset, Timeline } from "../../shared/types.ts";
import { memeAsset } from "./memes.ts";
import { soundtrack } from "./sfx.ts";
import { turnVideo } from "./storage.ts";
import { db, save } from "./store.ts";

interface Used { id: string; name: string; duration: number; turned?: number; builtIn?: boolean }
export interface EditFile { app: "stark-choppa"; kind: "edit"; timeline: Timeline; files: Used[]; /** More finished edits of the same footage. `timeline` is one of them. */ cuts?: { name: string; timeline: Timeline }[] }

/** Every file an edit uses, pictures and sound. */
function idsIn(tl: Timeline): Set<string> {
  const ids = new Set<string>();
  for (const it of tl.tracks.flatMap((t) => t.items)) {
    if ((it.type === "clip" || it.type === "audio") && it.assetId) ids.add(it.assetId);
    if (it.type === "clip" && it.sound) ids.add(it.sound.assetId);
  }
  return ids;
}

export function saveEdit(tl: Timeline, cuts: { name: string; timeline: Timeline }[] = []): EditFile {
  const ids = new Set([tl, ...cuts.map((c) => c.timeline)].flatMap((t) => [...idsIn(t)]));
  return { app: "stark-choppa", kind: "edit", timeline: tl, ...(cuts.length ? { cuts: cuts.map(({ name, timeline }) => ({ name, timeline })) } : {}), files: db.media.filter((m) => ids.has(m.id)).map((m) => ({ id: m.id, name: m.name, duration: m.duration, ...(m.turned ? { turned: m.turned } : {}), ...(m.builtIn ? { builtIn: true } : {}) })) };
}

/** "IMG_0459-1.MP4" and "img_0459.mp4" are the same recording saved twice. */
const plain = (n: string) => n.toLowerCase().replace(/\.[^.]+$/, "").replace(/(-\d| \(\d+\))$/, "");

export async function openEdit(e: EditFile): Promise<{ timeline: Timeline; cuts: { name: string; timeline: Timeline }[]; missing: string[] }> {
  if (e?.app !== "stark-choppa" || e.kind !== "edit" || !Array.isArray(e.timeline?.tracks) || !Array.isArray(e.files)) throw new Error("That isn't a Stark Choppa edit file");
  const to = new Map<string, MediaAsset>(), missing: string[] = [];
  for (const f of e.files) {
    const near = (m: MediaAsset) => m.name === f.name || (plain(m.name) === plain(f.name) && Math.abs(m.duration - f.duration) < 0.3);
    const a = (f.builtIn ? await (f.id.startsWith("meme_") ? memeAsset(f.id.slice(5)).catch(() => null) : soundtrack(f.id.replace(/^music_/, ""))) : null) ?? db.media.find((m) => m.id === f.id) ?? db.media.find((m) => m.name === f.name && Math.abs(m.duration - f.duration) < 0.3) ?? db.media.find(near);
    if (!a) { missing.push(f.name); continue; }
    if ((f.turned ?? 0) !== (a.turned ?? 0)) await turnVideo(a, (f.turned ?? 0) - (a.turned ?? 0));
    to.set(f.id, a);
  }
  const here = (from: Timeline) => {
    const timeline = structuredClone(from);
    for (const t of timeline.tracks) t.items = t.items.filter((it) => {
      if ((it.type !== "clip" && it.type !== "audio") || !it.assetId) return true;
      const a = to.get(it.assetId);
      if (!a) return false;
      it.assetId = a.id;
      if (it.type === "clip" && it.sound) { const s = to.get(it.sound.assetId); if (s) it.sound.assetId = s.id; else delete it.sound; }
      return true;
    });
    return timeline;
  };
  const cuts = (Array.isArray(e.cuts) ? e.cuts : []).filter((c) => Array.isArray(c?.timeline?.tracks)).map((c) => ({ name: String(c.name).slice(0, 80), timeline: here(c.timeline) }));
  const timeline = here(e.timeline);
  save();
  return { timeline, cuts, missing };
}
