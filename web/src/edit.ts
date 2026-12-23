// Timeline editing commands behind the shortcuts, toolbar and right-click menu.
// Each one mutates a draft timeline (the caller pushes the undo step).
import type { ClipItem, Range, Timeline, TimelineItem, Track } from '../../shared/types'
import { angleClips, deleteItems, ensureTrack, keepOverlays, mainAngleOf, ripple, splitAt, uid, type Sources } from './timeline'
import { skipInto, speedOf } from '../../shared/frame'

const round = (x: number) => Math.round(x * 1000) / 1000
export const FRAME = 1 / 30

export interface Clipboard { items: { trackId: string; item: TimelineItem }[] }

const isV1 = (t: Track) => t.id === 'V1'
const end = (i: TimelineItem) => i.start + i.duration

export function allIds(tl: Timeline) {
  return tl.tracks.flatMap((t) => t.items.map((i) => i.id))
}

export function copyItems(tl: Timeline, ids: string[]): Clipboard | null {
  const items = tl.tracks.flatMap((t) => t.items.filter((i) => ids.includes(i.id)).map((i) => ({ trackId: t.id, item: structuredClone(i) })))
  return items.length ? { items } : null
}

/** First track of this kind, starting at `from`, with nothing in [a, b). Creates one if needed. */
function freeTrack(tl: Timeline, from: string, a: number, b: number, skip: Set<string>): Track {
  const kind = from[0]
  for (let n = Math.max(kind === 'A' ? 2 : 2, Number(from.slice(1))); n <= 12; n++) {
    const t = ensureTrack(tl, `${kind}${n}`)
    if (!t.items.some((i) => !skip.has(i.id) && i.start < b - 0.001 && end(i) > a + 0.001)) return t
  }
  return ensureTrack(tl, `${kind}12`)
}

/**
 * Pastes at `at`. Main-cut clips are inserted into V1 at that point (everything after slides right);
 * overlays, text and sounds keep their spacing and land on their own track, or the next free one.
 */
export function pasteItems(tl: Timeline, cb: Clipboard, at: number): string[] {
  const t0 = Math.min(...cb.items.map((x) => x.item.start))
  const newIds: string[] = []
  const v1Clips = cb.items.filter((x) => x.trackId === 'V1').sort((a, b) => a.item.start - b.item.start)
  if (v1Clips.length) {
    const v1 = ensureTrack(tl, 'V1')
    splitAt(tl, 'V1', at)
    const idx = v1.items.filter((i) => i.start < at - 0.01).length
    const fresh = v1Clips.map((x) => ({ ...structuredClone(x.item), id: uid() }))
    keepOverlays(tl, () => { v1.items.splice(idx, 0, ...fresh); rippleInOrder(v1) })
    newIds.push(...fresh.map((f) => f.id))
  }
  const placed = new Set<string>()
  for (const x of cb.items.filter((y) => y.trackId !== 'V1')) {
    const item = { ...structuredClone(x.item), id: uid(), start: round(Math.max(0, at + x.item.start - t0)) }
    const from = x.trackId === 'A1' ? 'A2' : x.trackId
    const tr = freeTrack(tl, from, item.start, end(item), placed)
    tr.items.push(item)
    tr.items.sort((a, b) => a.start - b.start)
    placed.add(item.id)
    newIds.push(item.id)
  }
  return newIds
}

/** Back to back in the order they are listed (a fresh clip still carries the start time it was copied from). */
function rippleInOrder(t: Track) { let c = 0; for (const i of t.items) { i.start = round(c); c += i.duration } }

/** Duplicate: paste a copy right after the selection. */
export function duplicateItems(tl: Timeline, ids: string[]): string[] {
  const cb = copyItems(tl, ids)
  if (!cb) return []
  const after = Math.max(...cb.items.map((x) => end(x.item)))
  return pasteItems(tl, cb, after)
}

/** Delete and close the gap on every track the items were on. */
export function rippleDelete(tl: Timeline, ids: string[]) {
  for (const t of tl.tracks) {
    const gone = t.items.filter((i) => ids.includes(i.id)).sort((a, b) => b.start - a.start)
    if (!gone.length || isV1(t)) continue
    for (const g of gone) {
      t.items = t.items.filter((i) => i.id !== g.id)
      for (const i of t.items) if (i.start >= end(g) - 0.001) i.start = round(i.start - g.duration)
    }
  }
  deleteItems(tl, new Set(ids)) // V1 always ripples
}

/** Remove empty space between items on the selected tracks (or every overlay track). */
export function closeGaps(tl: Timeline, trackIds?: string[]) {
  for (const t of tl.tracks) {
    if (trackIds && !trackIds.includes(t.id)) continue
    if (isV1(t)) { ripple(t); continue }
    let cursor = 0
    for (const i of [...t.items].sort((a, b) => a.start - b.start)) { i.start = round(Math.min(i.start, cursor)); cursor = end(i) }
  }
}

/** Every cut / item edge on the timeline, sorted. */
export function editPoints(tl: Timeline): number[] {
  const s = new Set<number>([0])
  for (const t of tl.tracks) for (const i of t.items) { s.add(round(i.start)); s.add(round(end(i))) }
  return [...s].sort((a, b) => a - b)
}

/**
 * Q / W: trim the start (or end) of the selected items, or the main-cut clip under the playhead,
 * to the playhead. V1 closes up; overlays just get shorter.
 */
export function trimToPlayhead(tl: Timeline, ids: string[], at: number, side: 'start' | 'end'): boolean {
  return keepOverlays(tl, () => trim(tl, ids, at, side))
}
function trim(tl: Timeline, ids: string[], at: number, side: 'start' | 'end'): boolean {
  let did = false
  const v1 = tl.tracks.find(isV1)
  const targets = ids.length ? ids : (v1?.items.filter((i) => at > i.start && at < end(i)).map((i) => i.id) ?? [])
  for (const t of tl.tracks) {
    for (const i of t.items) {
      if (!targets.includes(i.id) || at <= i.start + 0.03 || at >= end(i) - 0.03) continue
      if (side === 'start') {
        const cut = at - i.start
        if (i.type === 'clip') skipInto(i, cut)
        else if (i.type === 'audio') i.srcIn = round(i.srcIn + cut)
        i.duration = round(i.duration - cut)
        if (!isV1(t)) i.start = round(at)
      } else i.duration = round(at - i.start)
      did = true
    }
    if (isV1(t)) ripple(t)
  }
  return did
}

/** Move overlay items by dt seconds (the main cut stays locked). */
export function nudge(tl: Timeline, ids: string[], dt: number) {
  for (const t of tl.tracks) {
    if (isV1(t)) continue
    for (const i of t.items) if (ids.includes(i.id)) i.start = round(Math.max(0, i.start + dt))
  }
}

/** Split everything selected (or every track) at the playhead. Returns the new right-hand pieces. */
export function splitSelected(tl: Timeline, ids: string[], at: number): string[] {
  const tracks = ids.length ? tl.tracks.filter((t) => t.items.some((i) => ids.includes(i.id) && at > i.start && at < end(i))) : tl.tracks
  return tracks.map((t) => splitAt(tl, t.id, at)).filter((x): x is string => !!x)
}

/** Reorder V1: move the given clips so they start at the cut nearest `at`. */
export function moveInV1(tl: Timeline, ids: string[], at: number) {
  const v1 = ensureTrack(tl, 'V1')
  const moving = v1.items.filter((i) => ids.includes(i.id))
  if (!moving.length) return
  const rest = v1.items.filter((i) => !ids.includes(i.id))
  // insertion index: before the first remaining clip whose middle is after `at`
  let t = 0, idx = rest.length
  for (let k = 0; k < rest.length; k++) { if (t + rest[k].duration / 2 > at) { idx = k; break } t += rest[k].duration }
  rest.splice(idx, 0, ...moving)
  keepOverlays(tl, () => { v1.items = rest; rippleInOrder(v1) })
}

/** Pauses inside a main-cut clip, from the import analysis (for multicam: the sound source angle). */
function clipSilences(clip: ClipItem, src: Sources): Range[] {
  if (clip.assetId) return src.media.find((m) => m.id === clip.assetId)?.analysis?.silences ?? []
  const g = src.multicams.find((m) => m.id === clip.multicamId)
  if (!g) return []
  const ang = g.angles[typeof g.mainAudio === 'number' ? g.mainAudio : mainAngleOf(g, src.media)] ?? g.angles[0]
  // every file of the sound source, each at its place in the group
  return angleClips(ang).flatMap((c) => (src.media.find((m) => m.id === c.assetId)?.analysis?.silences ?? []).map((s) => ({ start: s.start + c.offset, end: s.end + c.offset })))
}

/** Cut pauses longer than `min` seconds out of the selected main-cut clips only. Returns seconds removed. */
export function removePauses(tl: Timeline, ids: string[], src: Sources, min = 0.5, pad = 0.1): number {
  const v1 = tl.tracks.find(isV1)
  if (!v1) return 0
  let removed = 0
  const out: TimelineItem[] = []
  for (const it of v1.items) {
    if (it.type !== 'clip' || !ids.includes(it.id) || speedOf(it) !== 1) { out.push(it); continue }
    const a = it.srcIn, b = it.srcIn + it.duration
    let cursor = a
    const keep: Range[] = []
    for (const s of clipSilences(it, src)) {
      if (s.end <= a || s.start >= b || s.end - s.start < min) continue
      const ca = Math.max(a, s.start + pad), cbb = Math.min(b, s.end - pad)
      if (cbb - ca < 0.15) continue
      if (ca - cursor > 0.15) keep.push({ start: cursor, end: ca })
      cursor = cbb
    }
    if (b - cursor > 0.15) keep.push({ start: cursor, end: b })
    if (!keep.length) { out.push(it); continue }
    removed += it.duration - keep.reduce((s, k) => s + k.end - k.start, 0)
    keep.forEach((k, n) => out.push({ ...it, id: n === 0 ? it.id : uid(), srcIn: round(k.start), duration: round(k.end - k.start) }))
  }
  keepOverlays(tl, () => { v1.items = out; rippleInOrder(v1) })
  return removed
}
