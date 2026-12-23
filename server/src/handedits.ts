// The edits a person makes by hand (move, trim, split, swap, slow down, replace…), so they can be asked for in words.
// Titles, sounds and music stay with the shots they belong to.
import { skipInto, speedOf } from "../../shared/frame.ts";
import { keepOverlays } from "../../shared/overlays.ts";
import type { AudioItem, ClipItem, Position, TextAnim, TextLook, Timeline, TimelineItem, Track } from "../../shared/types.ts";
import { type Ctx, buildCaptionCues, ensureTrack, mainTrack, resolveAudio, ripple, sourceDuration, splitAt } from "./engine.ts";
import { fixSpelling } from "./learn.ts";
import { levelsNote, matchLevels } from "./levels.ts";
import { MEMES, findMeme, memeAsset } from "./memes.ts";
import { SOUNDTRACKS, songLead, soundtrack } from "./sfx.ts";
import { SONGS } from "./songs.ts";
import { id } from "./store.ts";

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

export const HAND_OPS = ["split", "trim", "cut_range", "move_item", "swap_items", "insert_clip", "replace_clip", "set_clip", "edit_text", "duplicate_item", "add_music", "insert_meme", "fix_spelling", "match_levels"] as const;

/** Every field is optional: an operation reads only the ones it needs. */
export interface HandEdit {
  op: string;
  itemId?: string | null;
  otherId?: string | null;
  start?: number | null;
  end?: number | null;
  before?: boolean | null;
  source?: string | null;
  srcIn?: number | null;
  srcOut?: number | null;
  duration?: number | null;
  speed?: number | null;
  zoom?: number | null;
  volume?: number | null;
  fit?: "fill" | "blur" | null;
  fadeIn?: number | null;
  fadeOut?: number | null;
  color?: { brightness: number; contrast: number; saturation: number; warmth: number } | null;
  text?: string | null;
  position?: string | null;
  size?: number | null;
  textColor?: string | null;
  animIn?: string | null;
  animOut?: string | null;
  look?: string | null;
  cutaway?: boolean | null;
}

const find = (tl: Timeline, iid?: string | null): { track: Track; item: TimelineItem } | null => {
  for (const track of tl.tracks) { const item = track.items.find((i) => i.id === iid); if (item) return { track, item }; }
  return null;
};
/** Seconds of the file left from a clip's in point, in timeline time. */
const room = (c: ClipItem, ctx: Ctx) => Math.max(0.1, (sourceDuration(c, ctx) - c.srcIn) / speedOf(c));

/** A file by id, or by the name someone would say ("IMG 0527", "the drone clip"). */
function source(said: string | null | undefined, ctx: Ctx) {
  if (!said) return undefined;
  const plain = (t: string) => t.toLowerCase().replace(/\.[a-z0-9]{2,4}$/, "").replace(/[^a-z0-9]+/g, "");
  const s = plain(said);
  return ctx.media.find((m) => m.id === said) ?? ctx.media.find((m) => m.name === said) ?? (s ? ctx.media.find((m) => plain(m.name) === s) ?? ctx.media.find((m) => s.length > 2 && plain(m.name).includes(s)) : undefined);
}

/** Cuts from..to out of the main cut and closes the gap. What sits on top of the removed part goes with it. */
export function cutRange(tl: Timeline, from: number, to: number) {
  const v1 = mainTrack(tl);
  const end = v1.items.reduce((e, i) => Math.max(e, i.start + i.duration), 0);
  from = clamp(from, 0, end); to = clamp(to, from, end);
  if (to - from < 0.03) return false;
  for (const t of tl.tracks) if (t !== v1) t.items = t.items.filter((i) => i.type === "audio" || i.start < from - 0.01 || i.start + Math.min(i.duration, 0.3) > to + 0.01);
  keepOverlays(tl, () => {
    const kept: TimelineItem[] = [];
    const back = r3(to - from);
    for (const i of v1.items) {
      const a = i.start, b = i.start + i.duration;
      if (b <= from + 0.001) { kept.push(i); continue; }
      if (a >= to - 0.001) { i.start = r3(a - back); kept.push(i); continue; }
      if (from - a > 0.05) kept.push({ ...i, duration: r3(from - a) });
      if (b - to > 0.05) {
        const tail = { ...i, id: from - a > 0.05 ? id("it") : i.id, start: from, duration: r3(b - to) } as TimelineItem;
        if (tail.type === "clip") skipInto(tail, to - a);
        kept.push(tail);
      }
    }
    v1.items = kept;
  }, { laidOut: true });
  return true;
}

/** Takes items away. Main-cut shots close up, and the titles and sounds on them go too. */
export function removeItems(tl: Timeline, ids: string[]) {
  const gone = new Set(ids), v1 = mainTrack(tl);
  const shots = v1.items.filter((i) => gone.has(i.id));
  for (const t of tl.tracks) if (t !== v1) t.items = t.items.filter((i) => !gone.has(i.id));
  for (const s of [...shots].reverse()) cutRange(tl, s.start, s.start + s.duration);
}

/** Does one edit. Returns what went wrong in plain words, or null when it worked. */
export async function handEdit(tl: Timeline, e: HandEdit, ctx: Ctx): Promise<string | null> {
  const v1 = mainTrack(tl);
  const hit = find(tl, e.itemId);
  const need = "I couldn't find the shot or title you meant.";
  /** The place in the main cut someone means: next to a shot, or at a time. */
  const slot = (): number => {
    const k = v1.items.findIndex((i) => i.id === e.otherId);
    if (k >= 0) return e.before ? k : k + 1;
    if (e.start == null) return v1.items.length;
    const at = v1.items.findIndex((i) => e.start! < i.start + i.duration / 2);
    return at < 0 ? v1.items.length : at;
  };
  switch (e.op) {
    case "split": {
      if (e.start == null) return "Tell me where to split it.";
      const before = tl.tracks.reduce((n, t) => n + t.items.length, 0);
      splitAt(tl, hit?.track.id ?? "V1", e.start);
      return tl.tracks.reduce((n, t) => n + t.items.length, 0) > before ? null : "There is nothing to split there: it is already a cut.";
    }
    case "cut_range":
      return e.start != null && e.end != null && cutRange(tl, e.start, e.end) ? null : "I need a start and an end to cut a part out.";
    case "trim": {
      if (!hit) return need;
      const { item, track } = hit, a = item.start, b = item.start + item.duration;
      const from = e.start ?? a, to = e.end ?? (e.duration != null ? from + e.duration : b);
      if (to - from < 0.05) return "That would leave nothing of it.";
      if (track !== v1) {
        if (item.type === "audio") item.srcIn = Math.max(0, r3(item.srcIn + from - a));
        item.start = r3(Math.max(0, from)); item.duration = r3(to - from);
        return null;
      }
      const c = item as ClipItem;
      keepOverlays(tl, () => {
        // earlier than its start or later than its end: show more of the file, as far as there is any
        const back = Math.min(a - from, c.srcIn / speedOf(c));
        skipInto(c, from >= a ? from - a : -Math.max(0, back));
        c.duration = r3(Math.min(from >= a ? to - from : to - a + Math.max(0, back), room(c, ctx)));
        ripple(v1);
      });
      return null;
    }
    case "move_item": {
      if (!hit) return need;
      if (hit.track !== v1) {
        const to = find(tl, e.otherId)?.item;
        hit.item.start = r3(Math.max(0, e.start ?? (to ? (e.before ? to.start : to.start + to.duration) : hit.item.start)));
        return null;
      }
      if (e.otherId === e.itemId) return "That is the same shot.";
      let k = slot();
      const from = v1.items.indexOf(hit.item);
      keepOverlays(tl, () => { v1.items.splice(from, 1); if (from < k) k--; v1.items.splice(k, 0, hit.item); ripple(v1); });
      return null;
    }
    case "swap_items": {
      const other = find(tl, e.otherId);
      if (!hit || !other) return need;
      if (hit.track !== v1 || other.track !== v1) { [hit.item.start, other.item.start] = [other.item.start, hit.item.start]; return null; }
      const a = v1.items.indexOf(hit.item), b = v1.items.indexOf(other.item);
      keepOverlays(tl, () => { v1.items[a] = other.item; v1.items[b] = hit.item; ripple(v1); });
      return null;
    }
    case "insert_clip": {
      const m = source(e.source, ctx);
      if (!m) return `I couldn't find "${e.source ?? "that clip"}" in your footage.`;
      if (m.hasVideo === false) return addMusic(tl, { ...e, source: m.id }, ctx);
      const srcIn = clamp(e.srcIn ?? 0, 0, Math.max(0, m.duration - 0.2)), speed = e.speed && e.speed > 0 ? clamp(e.speed, 0.1, 4) : 1;
      const long = Math.min((m.duration - srcIn) / speed, e.srcOut != null && e.srcOut > srcIn ? (e.srcOut - srcIn) / speed : e.duration ?? (m.photo ? 3 : 6));
      const clip: ClipItem = { id: id("it"), type: "clip", assetId: m.id, start: 0, duration: r3(long), srcIn: r3(srcIn), zoom: e.zoom ?? 1, volume: e.volume ?? 1, ...(speed !== 1 ? { speed } : {}), ...(e.fit ? { fit: e.fit } : {}) };
      const inside = e.otherId ? undefined : v1.items.find((i) => e.start != null && e.start > i.start + 0.4 && e.start < i.start + i.duration - 0.4);
      keepOverlays(tl, () => {
        if (inside) splitAt(tl, "V1", e.start!);
        v1.items.splice(inside ? v1.items.indexOf(v1.items.find((i) => i.start >= e.start! - 0.01)!) : slot(), 0, clip);
        ripple(v1);
      });
      return null;
    }
    case "replace_clip": {
      const m = source(e.source, ctx);
      if (!hit || hit.item.type !== "clip") return need;
      if (!m || m.hasVideo === false) return `I couldn't find "${e.source ?? "that clip"}" in your footage.`;
      const c = hit.item, srcIn = clamp(e.srcIn ?? 0, 0, Math.max(0, m.duration - 0.2));
      keepOverlays(tl, () => {
        c.assetId = m.id; c.srcIn = r3(srcIn);
        delete c.multicamId; delete c.angle; delete c.fit;
        c.duration = r3(Math.min(e.duration ?? c.duration, room(c, ctx)));
        ripple(v1);
      });
      return null;
    }
    case "set_clip": {
      if (!hit) return need;
      const { item, track } = hit;
      if (item.type === "sfx" || item.type === "audio") {
        if (e.volume != null) item.volume = clamp(e.volume, 0, 2);
        if (item.type === "audio") { if (e.fadeIn != null) item.fadeIn = Math.max(0, e.fadeIn); if (e.fadeOut != null) item.fadeOut = Math.max(0, e.fadeOut); }
        return null;
      }
      if (item.type !== "clip") return "Only shots and sounds have speed, zoom and volume.";
      if (e.zoom != null) item.zoom = clamp(e.zoom, 1, 4);
      if (e.volume != null) item.volume = clamp(e.volume, 0, 2);
      if (e.fit) item.fit = e.fit;
      if (e.fadeIn != null) item.fadeIn = clamp(e.fadeIn, 0, item.duration);
      if (e.fadeOut != null) item.fadeOut = clamp(e.fadeOut, 0, item.duration);
      if (e.color) item.grade = { exposure: e.color.brightness * 3, contrast: e.color.contrast, saturation: e.color.saturation, temp: e.color.warmth, tint: item.grade?.tint ?? 0 };
      if (e.speed != null && e.speed > 0) {
        const next = clamp(e.speed, 0.1, 4), was = speedOf(item);
        // the same moment, played slower or faster
        keepOverlays(tl, () => { item.duration = r3(Math.min((item.duration * was) / next, (sourceDuration(item, ctx) - item.srcIn) / next)); if (next === 1) delete item.speed; else item.speed = next; if (track === v1) ripple(v1); });
      }
      return null;
    }
    case "edit_text": {
      if (!hit || hit.item.type !== "text") return "I couldn't find the text you meant.";
      const t = hit.item;
      if (e.text != null) t.text = e.text;
      if (e.look) { if (e.look === "plain") delete t.look; else t.look = e.look as TextLook; }
      if (e.position) t.position = e.position as Position;
      if (e.size != null) t.size = clamp(e.size, 2, 30);
      if (e.textColor) t.color = e.textColor;
      if (e.animIn) t.animIn = e.animIn as TextAnim;
      if (e.animOut) t.animOut = e.animOut as TextAnim;
      if (e.start != null) t.start = r3(Math.max(0, e.start));
      if (e.duration != null) t.duration = r3(Math.max(0.2, e.duration));
      return null;
    }
    case "duplicate_item": {
      if (!hit) return need;
      const copy = { ...structuredClone(hit.item), id: id("it") } as TimelineItem;
      if (hit.track === v1) keepOverlays(tl, () => { v1.items.splice(v1.items.indexOf(hit.item) + 1, 0, copy); ripple(v1); });
      else { copy.start = r3(e.start ?? hit.item.start + hit.item.duration); hit.track.items.push(copy); }
      return null;
    }
    case "add_music": return addMusic(tl, e, ctx);
    case "insert_meme": return addMeme(tl, e, ctx);
    case "match_levels": { const r = await matchLevels(tl, ctx); return r ? null : levelsNote(r); }
    case "fix_spelling": {
      if (!e.source?.trim() || !e.text?.trim()) return "Tell me the wrong spelling and the right one.";
      const n = fixSpelling(tl, e.source.trim(), e.text.trim());
      if (tl.captions.style !== "none") buildCaptionCues(tl, ctx);
      return n ? null : `"${e.source.trim()}" isn't in this edit or in what people say. New clips will be spelled "${e.text.trim()}".`;
    }
  }
  return `I don't know how to do "${e.op}" yet.`;
}

/** Drops a meme in: full screen between two shots, or over the picture while the sound underneath goes on. */
async function addMeme(tl: Timeline, e: HandEdit, ctx: Ctx): Promise<string | null> {
  const said = e.source ?? "", mid = findMeme(said);
  if (!mid) return `I don't have a meme for "${said}". I have ${MEMES.slice(0, 8).map((m) => m.name).join(", ")} and more, or put your own in a folder called "memes" and link it.`;
  let a;
  try { a = await memeAsset(mid); } catch (x) { return (x as Error).message; }
  if (!a) return "That meme is gone.";
  const v1 = mainTrack(tl), long = clamp(e.duration ?? (e.cutaway ? 2.2 : 1.8), 0.5, Math.max(0.5, a.duration - 0.1));
  const near = v1.items.find((i) => i.id === (e.otherId ?? e.itemId));
  let at = e.start ?? (near ? (e.before ? near.start : near.start + near.duration) : 0);
  const end = v1.items.reduce((x, i) => Math.max(x, i.start + i.duration), 0);
  if (e.cutaway) {
    at = clamp(at, 0, Math.max(0, end - 0.5));
    const until = Math.min(end, at + long);
    // a sliver of the old picture before or after it would look like a mistake
    const snap = (t: number) => v1.items.flatMap((i) => [i.start, i.start + i.duration]).find((x) => Math.abs(x - t) < 0.35) ?? t;
    at = snap(at); const to = Math.max(at + 0.3, snap(until));
    splitAt(tl, "V1", at); splitAt(tl, "V1", to);
    for (const c of v1.items) {
      if (c.type !== "clip" || c.start < at - 0.02 || c.start + c.duration > to + 0.02) continue;
      const heard = speedOf(c) === 1 || c.sound ? resolveAudio(c, c.srcIn, ctx) : null, from = r3(c.start - at);
      if (heard) c.sound = { assetId: heard.asset.id, offset: r3(heard.time - from) }; else { delete c.sound; c.volume = 0; }
      c.assetId = a.id; c.srcIn = from; c.zoom = 1;
      delete c.multicamId; delete c.angle; delete c.speed; delete c.fit; delete c.grade;
    }
  } else {
    const wrong = await handEdit(tl, { op: "insert_clip", source: a.id, start: at, duration: long, ...(near ? { otherId: near.id, before: e.before } : {}) }, ctx);
    if (wrong) return wrong;
    const put = v1.items.filter((i) => i.type === "clip" && i.assetId === a.id).sort((x, y) => Math.abs(x.start - at) - Math.abs(y.start - at))[0];
    at = put.start;
  }
  // "TOP LINE\nBOTTOM LINE", or one line at the bottom
  const lines = (e.text ?? "").split("\n").map((l) => l.trim());
  const [top, bottom] = lines.length > 1 ? [lines[0], lines.slice(1).join(" ")] : ["", lines[0]];
  for (const [text, position] of [[top, "top-center"], [bottom, "bottom-center"]] as const) if (text) {
    let n = 2;
    while (n < 8 && ensureTrack(tl, `V${n}`).items.some((i) => i.start < at + long && i.start + i.duration > at)) n++;
    ensureTrack(tl, `V${n}`).items.push({ id: id("it"), type: "text", text, look: "meme", start: r3(at + 0.05), duration: r3(long - 0.1), position, size: tl.aspect === "9:16" ? 4 : 8, color: "#ffffff", bold: true, animIn: "pop", animOut: "none" });
  }
  return null;
}

async function addMusic(tl: Timeline, e: HandEdit, ctx: Ctx): Promise<string | null> {
  const own = source(e.source, ctx);
  const known = SONGS.find((s) => s.id === e.source) ?? SOUNDTRACKS.find((s) => s.id === e.source);
  const song = own?.hasVideo === false ? own : known ? await soundtrack(known.id) : undefined;
  if (!song && known) return `"${known.name}" couldn't be downloaded. Check the internet connection, or import a song of your own.`;
  if (!song) return `I couldn't find the song "${e.source ?? ""}". Import it first, then ask again.`;
  const end = mainTrack(tl).items.reduce((x, i) => Math.max(x, i.start + i.duration), 0) || song.duration, start = clamp(e.start ?? 0, 0, Math.max(0, end - 0.5));
  const until = Math.min(end, e.end ?? (e.duration != null ? start + e.duration : end));
  const srcIn = clamp(e.srcIn ?? songLead(song.id), 0, Math.max(0, song.duration - 1));
  // songs are mastered at very different levels: bring this one to where music sits under a voice
  const loud = song.analysis?.loudness, quiet = loud != null && loud > -60 ? r3(clamp(10 ** ((-21 - loud) / 20) * 0.85, 0.12, 2.7)) : 0.5;
  let n = 2;
  // a lane where nothing is playing at that time
  while (n < 9 && ensureTrack(tl, `A${n}`).items.some((i) => i.start < until && i.start + i.duration > start)) n++;
  const lane = ensureTrack(tl, `A${n}`);
  // a song shorter than the part it plays under starts over
  for (let at = start, first = true; until - at > 0.5; first = false) {
    const from = first ? srcIn : 0, long = Math.min(until - at, song.duration - from), last = at + long >= until - 0.5;
    const item: AudioItem = { id: id("it"), type: "audio", assetId: song.id, start: r3(at), duration: r3(long), srcIn: r3(from), volume: e.volume ?? quiet, fadeIn: first ? e.fadeIn ?? 1 : 0.05, fadeOut: last ? e.fadeOut ?? 2 : 0.05, duck: true };
    lane.items.push(item);
    at += long;
  }
  return null;
}
