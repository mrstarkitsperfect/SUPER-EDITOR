// Keeps titles, effects and sounds on the shots they belong to when the main cut changes. Used by the editor and by the planner.
import { pictureAt, speedOf } from "./frame.ts";
import type { ClipItem, Timeline, TimelineItem } from "./types.ts";

const round = (x: number) => Math.round(x * 1000) / 1000;

const ends = (shots: TimelineItem[]) => (shots.length ? shots[shots.length - 1].start + shots[shots.length - 1].duration : 0);

/** Where the moment that used to be at time t is, after the main cut went from `old` to `now` (both in order). */
export function timeMap(old: TimelineItem[], now: TimelineItem[]) {
  const oldEnd = ends(old), newEnd = ends(now);
  const same = (a: TimelineItem, b: TimelineItem) => a.type === "clip" && b.type === "clip" && a.assetId === b.assetId && a.multicamId === b.multicamId;
  return (t: number): number => {
    const k = old.findIndex((c) => t >= c.start - 0.001 && t < c.start + c.duration);
    if (k < 0) {
      if (t >= oldEnd) return newEnd + (t - oldEnd);
      // words on black between two shots: they stay in front of the shot that follows
      const next = old.find((c) => c.start > t), at = next && now.find((n) => n.id === next.id);
      return at ? Math.max(0, at.start - (next.start - t)) : t;
    }
    const c = old[k] as ClipItem, src = pictureAt(c, t);
    const holds = now.filter((n): n is ClipItem => same(n, c) && src >= (n as ClipItem).srcIn - 0.02 && src < (n as ClipItem).srcIn + n.duration * speedOf(n as ClipItem));
    const hit = holds.find((n) => n.id === c.id) ?? holds[0];
    if (hit) return hit.start + (src - hit.srcIn) / speedOf(hit);
    for (const next of old.slice(k + 1)) { const n = now.find((x) => x.id === next.id); if (n) return n.start; }
    return Math.max(0, newEnd - 0.5);
  };
}

/**
 * Runs a change to the main cut and moves titles, effects and sounds along with the shots they sit on.
 * Something whose shot is gone goes to where the cut closed up. Music stays under the scene it was laid for.
 * Black pauses in the cut are kept.
 * Music from the very start stays put, shortened if the edit got shorter.
 */
export function keepOverlays<R>(tl: Timeline, change: () => R, o: { laidOut?: boolean } = {}): R {
  const v1 = tl.tracks.find((t) => t.id === "V1");
  if (!v1) return change();
  const old = v1.items.map((i) => ({ ...i })).sort((a, b) => a.start - b.start);
  const oldEnd = ends(old);
  const was = new Map(tl.tracks.filter((t) => t !== v1).flatMap((t) => t.items.map((i) => [i.id, i.start] as const)));
  const r = change();
  const now = [...v1.items].sort((a, b) => a.start - b.start);
  // closing up the cut also closed the black pauses that cards of text sit on: open them again
  const gap = (l: TimelineItem[], i: number) => l[i].start - (i ? l[i - 1].start + l[i - 1].duration : 0);
  const pauses = new Map(old.map((c, i) => [c.id, gap(old, i)] as const).filter(([, g]) => g > 0.05));
  if (!o.laidOut && pauses.size && now.every((_, i) => gap(now, i) < 0.05)) {
    let t = 0;
    for (const n of now) { t += pauses.get(n.id) ?? 0; n.start = round(t); t += n.duration; }
  }
  const newEnd = ends(now);
  const moved = timeMap(old, now);
  /** Where the shots that played over a piece of music are now. One that was sent somewhere else doesn't drag the music along. */
  const stretch = (a: number, b: number): { start: number; end: number } | null => {
    const under = old.filter((c) => c.start + c.duration > a + 0.05 && c.start < b - 0.05);
    const at = under.map((c) => now.findIndex((n) => n.id === c.id)).filter((x) => x >= 0).sort((x, y) => x - y);
    if (!at.length) return null;
    let best: number[] = [], run: number[] = [];
    for (const x of at) { run = run.length && x - run[run.length - 1] <= 2 ? [...run, x] : [x]; if (run.length > best.length) best = run; }
    const first = now[best[0]], last = now[best[best.length - 1]];
    // it may have come in partway through its first shot, and run on past its last
    const into = first.id === under[0].id ? Math.min(first.duration, Math.max(0, a - under[0].start)) : 0;
    const short = last.id === under[under.length - 1].id ? under[under.length - 1].start + under[under.length - 1].duration - b : 0;
    return { start: first.start + into, end: last.start + last.duration - short };
  };
  for (const t of tl.tracks) {
    if (t === v1) continue;
    for (const i of t.items) {
      const s = was.get(i.id);
      if (s == null || Math.abs(s - i.start) > 0.0005) continue; // new, or placed by the change itself
      if (i.type === "audio") {
        const under = s > 0.5 ? stretch(s, s + i.duration) : null;
        if (under) { i.start = round(under.start); i.duration = round(Math.min(i.duration, Math.max(0.5, under.end - under.start))); }
        else if (newEnd < oldEnd && s + i.duration <= oldEnd + 0.1 && s + i.duration > newEnd && newEnd - s > 0.5) i.duration = round(newEnd - s);
        continue;
      }
      i.start = round(Math.max(0, moved(s)));
    }
    t.items.sort((a, b) => a.start - b.start);
  }
  return r;
}
