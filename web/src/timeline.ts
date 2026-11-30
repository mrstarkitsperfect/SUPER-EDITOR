// Client-side timeline helpers (mirror of the server engine where the UI needs it).
import type {
  AngleClip, ClipItem, ColorFix, MediaAsset, MulticamAngle, MulticamGroup, TextItem, Timeline, TimelineItem, Track,
} from '../../shared/types'

export interface Sources { media: MediaAsset[]; multicams: MulticamGroup[] }

export const uid = (p = 'it') => `${p}_${Math.random().toString(36).slice(2, 10)}`
const round = (x: number) => Math.round(x * 1000) / 1000

export function duration(tl: Timeline) {
  let d = 0
  for (const t of tl.tracks) for (const it of t.items) d = Math.max(d, it.start + it.duration)
  return d
}

export function fmt(t: number, frames = true) {
  const s = Math.max(0, t)
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  const f = Math.floor((s % 1) * 30)
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}${frames ? ':' + String(f).padStart(2, '0') : ''}`
}

export function trackOf(tl: Timeline, itemId: string): Track | undefined {
  return tl.tracks.find((t) => t.items.some((i) => i.id === itemId))
}

export function findItem(tl: Timeline, itemId: string): TimelineItem | undefined {
  for (const t of tl.tracks) for (const i of t.items) if (i.id === itemId) return i
}

export function itemAt(track: Track, t: number): TimelineItem | undefined {
  return track.items.find((i) => t >= i.start && t < i.start + i.duration)
}

export function ensureTrack(tl: Timeline, id: string): Track {
  const kind = id[0] === 'V' ? 'video' : 'audio'
  const n = Number(id.slice(1))
  for (let i = 1; i <= n; i++) {
    const key = `${id[0]}${i}`
    if (!tl.tracks.find((t) => t.id === key)) tl.tracks.push({ id: key, kind, muted: false, hidden: false, items: [] })
  }
  tl.tracks.sort((a, b) => (a.kind === 'video' ? 0 : 100) + Number(a.id.slice(1)) - ((b.kind === 'video' ? 0 : 100) + Number(b.id.slice(1))))
  return tl.tracks.find((t) => t.id === id)!
}

export function ripple(track: Track) {
  let t = 0
  for (const it of [...track.items].sort((a, b) => a.start - b.start)) {
    it.start = round(t)
    t += it.duration
  }
  track.items.sort((a, b) => a.start - b.start)
}

export function splitAt(tl: Timeline, trackId: string, time: number): string | null {
  const t = tl.tracks.find((x) => x.id === trackId)
  if (!t) return null
  const idx = t.items.findIndex((i) => time > i.start + 0.03 && time < i.start + i.duration - 0.03)
  if (idx < 0) return null
  const it = t.items[idx]
  const offset = time - it.start
  const left = { ...it, duration: round(offset) } as TimelineItem
  const right = { ...it, id: uid(), start: round(time), duration: round(it.duration - offset) } as TimelineItem
  if (right.type === 'clip') right.srcIn = round((it as ClipItem).srcIn + offset)
  t.items.splice(idx, 1, left, right)
  return right.id
}

export function deleteItems(tl: Timeline, ids: Set<string>) {
  for (const t of tl.tracks) {
    const before = t.items.length
    t.items = t.items.filter((i) => !ids.has(i.id))
    if (t.id === 'V1' && t.items.length !== before) ripple(t)
  }
}

/** Resolve a clip at timeline time t to the picture: (asset, time inside file, camera color fix). */
/** Every file of a multicam angle (a camera can hold several: split files, or restarted later). */
export const angleClips = (a: MulticamAngle): AngleClip[] => [{ assetId: a.assetId, offset: a.offset }, ...(a.more ?? [])]
export const flatClips = (g: MulticamGroup) => g.angles.flatMap((a, angle) => angleClips(a).map((c) => ({ ...c, angle })))

/** What the editor plays: the light preview copy when the browser can't show the original. */
export const playUrl = (a?: MediaAsset) => a?.preview ?? a?.url

/** The file of angle `a` rolling at group time t, with the time inside it. */
export function clipAt(a: MulticamAngle | undefined, t: number, media: MediaAsset[]): { asset: MediaAsset; time: number; offset: number } | null {
  if (!a) return null
  for (const c of angleClips(a)) {
    const asset = media.find((m) => m.id === c.assetId)
    if (asset && t >= c.offset - 0.02 && t < c.offset + asset.duration) return { asset, time: Math.max(0, t - c.offset), offset: c.offset }
  }
  return null
}

const isCam = (m?: MediaAsset) => !!m && m.hasVideo !== false

/** The main camera: set by the user, else the camera that covers the most of the shoot. */
export function mainAngleOf(g: MulticamGroup, media: MediaAsset[]): number {
  if (typeof g.mainAngle === 'number' && g.angles[g.mainAngle]) return g.mainAngle
  let best = 0, bv = -1
  g.angles.forEach((a, i) => {
    if (!isCam(media.find((m) => m.id === a.assetId))) return
    const c = angleClips(a).reduce((s, x) => s + (media.find((m) => m.id === x.assetId)?.duration ?? 0), 0)
    if (c > bv) { bv = c; best = i }
  })
  return best
}

export function resolveClip(clip: ClipItem, t: number, src: Sources): { asset: MediaAsset; time: number; color?: ColorFix } | null {
  const srcT = clip.srcIn + (t - clip.start)
  if (clip.assetId) {
    const asset = src.media.find((m) => m.id === clip.assetId)
    return asset ? { asset, time: srcT } : null
  }
  const g = src.multicams.find((m) => m.id === clip.multicamId)
  if (!g) return null
  // the chosen camera if it's rolling, else the main camera, else any camera that is
  const main = mainAngleOf(g, src.media)
  for (const i of [clip.angle ?? main, main, ...g.angles.keys()]) {
    const at = clipAt(g.angles[i], srcT, src.media)
    if (at && isCam(at.asset)) return { asset: at.asset, time: at.time, color: g.angles[i].color }
  }
  return null
}

/** Where the clip's sound comes from at timeline time t (the group's main-audio angle when one is set). */
export function resolveAudio(clip: ClipItem, t: number, src: Sources): { asset: MediaAsset; time: number } | null {
  const srcT = clip.srcIn + (t - clip.start)
  if (clip.assetId) {
    const asset = src.media.find((m) => m.id === clip.assetId)
    return asset ? { asset, time: srcT } : null
  }
  const g = src.multicams.find((m) => m.id === clip.multicamId)
  if (!g) return null
  const order = typeof g.mainAudio === 'number' && g.angles[g.mainAudio] ? [g.mainAudio] : []
  order.push(clip.angle ?? mainAngleOf(g, src.media), ...(g.audioScores ?? []).map((x) => x.angle), ...g.angles.keys())
  for (const i of order) {
    const at = clipAt(g.angles[i], srcT, src.media)
    if (at?.asset.hasAudio) return { asset: at.asset, time: at.time }
  }
  return null
}

/** Value shown by a counter text at time t. */
export function counterText(it: TextItem, t: number) {
  if (!it.counter) return it.text
  const { from, to, easing } = it.counter
  const span = Math.max(0.1, it.duration - 0.6)
  const p = Math.max(0, Math.min(1, (t - it.start) / span))
  const v =
    easing === 'exponential' ? (Math.pow(Math.abs(to - from) + 1, p) - 1) * (Math.sign(to - from) || 1) + from
      : easing === 'ease-out' ? (1 - Math.pow(1 - p, 3)) * (to - from) + from
        : p * (to - from) + from
  const n = String(Math.round(v))
  return it.text.includes('{n}') ? it.text.replaceAll('{n}', n) : `${it.text} ${n}`
}

export const aspectRatio = (a: Timeline['aspect']) => (a === '9:16' ? 9 / 16 : a === '1:1' ? 1 : a === '4:5' ? 4 / 5 : 16 / 9)
