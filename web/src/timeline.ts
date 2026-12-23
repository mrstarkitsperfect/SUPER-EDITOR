// Client-side timeline helpers (mirror of the server engine where the UI needs it).
import { pictureAt, skipInto, speedOf } from '../../shared/frame'
import type {
  AngleClip, ClipItem, ColorFix, ColorGrade, MediaAsset, MulticamAngle, MulticamGroup, TextItem, Timeline, TimelineItem, Track,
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
  if (right.type === 'clip') skipInto(right, offset)
  t.items.splice(idx, 1, left, right)
  return right.id
}

/**
 * Runs a change to the main cut and moves titles, effects and sounds along with the shots they sit on.
 * Something whose shot is gone goes to where the cut closed up. Long music stays put, shortened if the edit got shorter.
 */
export function keepOverlays<R>(tl: Timeline, change: () => R): R {
  const v1 = tl.tracks.find((t) => t.id === 'V1')
  if (!v1) return change()
  const old = v1.items.map((i) => ({ ...i })).sort((a, b) => a.start - b.start)
  const oldEnd = old.length ? old[old.length - 1].start + old[old.length - 1].duration : 0
  const was = new Map(tl.tracks.filter((t) => t !== v1).flatMap((t) => t.items.map((i) => [i.id, i.start] as const)))
  const r = change()
  const now = [...v1.items].sort((a, b) => a.start - b.start)
  const newEnd = now.length ? now[now.length - 1].start + now[now.length - 1].duration : 0
  const same = (a: TimelineItem, b: TimelineItem) => a.type === 'clip' && b.type === 'clip' && a.assetId === b.assetId && a.multicamId === b.multicamId
  /** Where the moment that used to be at time t is now. */
  const moved = (t: number): number => {
    const k = old.findIndex((c) => t >= c.start - 0.001 && t < c.start + c.duration)
    if (k < 0) return t >= oldEnd ? newEnd + (t - oldEnd) : t
    const c = old[k] as ClipItem, src = pictureAt(c, t)
    const holds = now.filter((n): n is ClipItem => same(n, c) && src >= (n as ClipItem).srcIn - 0.02 && src < (n as ClipItem).srcIn + n.duration * speedOf(n as ClipItem))
    const hit = holds.find((n) => n.id === c.id) ?? holds[0]
    if (hit) return hit.start + (src - hit.srcIn) / speedOf(hit)
    for (const next of old.slice(k + 1)) { const n = now.find((x) => x.id === next.id); if (n) return n.start }
    return Math.max(0, newEnd - 0.5)
  }
  for (const t of tl.tracks) {
    if (t === v1) continue
    for (const i of t.items) {
      const s = was.get(i.id)
      if (s == null || Math.abs(s - i.start) > 0.0005) continue // new, or placed by the change itself
      if (i.type === 'audio') { if (newEnd < oldEnd && s + i.duration <= oldEnd + 0.1 && s + i.duration > newEnd && newEnd - s > 0.5) i.duration = round(newEnd - s); continue }
      i.start = round(Math.max(0, moved(s)))
    }
    t.items.sort((a, b) => a.start - b.start)
  }
  return r
}

export function deleteItems(tl: Timeline, ids: Set<string>) {
  keepOverlays(tl, () => {
    for (const t of tl.tracks) {
      const before = t.items.length
      t.items = t.items.filter((i) => !ids.has(i.id))
      if (t.id === 'V1' && t.items.length !== before) ripple(t)
    }
  })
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
  const srcT = pictureAt(clip, t)
  if (clip.assetId) {
    const asset = src.media.find((m) => m.id === clip.assetId)
    return asset ? { asset, time: srcT, color: fixFor(undefined, asset.id, clip.grade) ?? undefined } : null
  }
  const g = src.multicams.find((m) => m.id === clip.multicamId)
  if (!g) return null
  // the chosen camera if it's rolling, else the main camera, else any camera that is
  const main = mainAngleOf(g, src.media)
  for (const i of [clip.angle ?? main, main, ...g.angles.keys()]) {
    const at = clipAt(g.angles[i], srcT, src.media)
    if (at && isCam(at.asset)) return { asset: at.asset, time: at.time, color: fixFor(g, at.asset.id, clip.grade) ?? undefined }
  }
  return null
}

/** Where the clip's sound comes from at timeline time t (the group's main-audio angle when one is set). */
export function resolveAudio(clip: ClipItem, t: number, src: Sources): { asset: MediaAsset; time: number } | null {
  const srcT = clip.srcIn + (t - clip.start)
  if (clip.sound) {
    const asset = src.media.find((m) => m.id === clip.sound!.assetId)
    return asset ? { asset, time: srcT + clip.sound.offset } : null
  }
  if (speedOf(clip) !== 1) return null // slowed or sped up: the picture's own sound is off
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

export const NEUTRAL_GRADE: ColorGrade = { exposure: 0, contrast: 1, saturation: 1, temp: 0, tint: 0 }
export const isNeutral = (x?: ColorGrade) => !x || (Math.abs(x.exposure) < 0.005 && Math.abs(x.contrast - 1) < 0.005 && Math.abs(x.saturation - 1) < 0.005 && Math.abs(x.temp) < 0.005 && Math.abs(x.tint) < 0.005)

/** Hand adjustments on top of a color fix. */
function addGrade(f: ColorFix, x: ColorGrade) {
  const gain = Math.pow(2, x.exposure)
  f.r *= gain * (1 + 0.15 * x.temp)
  f.g *= gain * (1 - 0.12 * x.tint)
  f.b *= gain * (1 - 0.15 * x.temp)
  f.contrast *= x.contrast
  f.saturation = (f.saturation ?? 1) * x.saturation
}

/** One file's full color: its camera's match, then the camera's adjustments, the file's own, then the clip's. Null when untouched. */
export function fixFor(g: MulticamGroup | undefined, assetId: string, clipGrade?: ColorGrade): ColorFix | null {
  const a = g?.angles.find((x) => angleClips(x).some((c) => c.assetId === assetId))
  const grades = [a?.grade, g?.fileGrade?.[assetId], clipGrade].filter((x): x is ColorGrade => !isNeutral(x))
  if (!a?.color && !grades.length) return null
  const f: ColorFix = { saturation: 1, ...(a?.color ?? { r: 1, g: 1, b: 1, contrast: 1, brightness: 0 }) }
  for (const x of grades) addGrade(f, x)
  return f
}

/**
 * Words spoken in a multicam group, in group time. They come from the sound source first (the main-audio angle,
 * then the preferred camera, then the main camera, then the rest), and every file adds only the stretch no
 * earlier source covered, so split files and later restarts all count and nothing is doubled.
 */
export function groupWords(g: MulticamGroup, media: MediaAsset[], prefer?: number) {
  const order = [...new Set([g.mainAudio, prefer, mainAngleOf(g, media), ...g.angles.keys()])].filter((i): i is number => typeof i === 'number' && !!g.angles[i]);
  const covered: [number, number][] = [];
  const out: { text: string; start: number; end: number }[] = [];
  for (const i of order) {
    const add: [number, number][] = [];
    for (const c of angleClips(g.angles[i])) {
      const a = media.find((m) => m.id === c.assetId);
      if (!a?.transcript?.words.length) continue;
      for (const w of a.transcript.words) {
        const s = w.start + c.offset;
        if (covered.some(([x, y]) => s >= x && s < y)) continue;
        out.push({ text: w.text, start: Math.round(s * 1000) / 1000, end: Math.round((w.end + c.offset) * 1000) / 1000 });
      }
      add.push([c.offset, c.offset + a.duration]);
    }
    covered.push(...add);
  }
  return out.sort((x, y) => x.start - y.start);
}

/** Words spoken in the edit as it is now, in timeline time (mirror of the server's timelineWords). */
export function timelineWords(tl: Timeline, src: Sources) {
  const words: { text: string; start: number; end: number }[] = []
  const v1 = tl.tracks.find((t) => t.id === 'V1')
  for (const it of v1?.items ?? []) {
    if (it.type !== 'clip' || (speedOf(it) !== 1 && !it.sound)) continue
    const g = it.multicamId ? src.multicams.find((m) => m.id === it.multicamId) : undefined
    const off = it.sound?.offset ?? 0
    const list = it.sound ? src.media.find((m) => m.id === it.sound!.assetId)?.transcript?.words ?? [] : it.assetId ? src.media.find((m) => m.id === it.assetId)?.transcript?.words ?? [] : g ? groupWords(g, src.media, it.angle) : []
    const a = it.srcIn + off, b = a + it.duration
    for (const w of list) if (w.start >= a - 0.05 && w.start < b) words.push({ text: w.text, start: it.start + (w.start - a), end: it.start + Math.min(w.end, b) - a })
  }
  return words.sort((x, y) => x.start - y.start)
}

/** Caption lines built from the edit as it is now, so they always line up with the sound you hear. */
export function captionCues(tl: Timeline, src: Sources) {
  const words = timelineWords(tl, src)
  const cues: { start: number; end: number; text: string }[] = []
  const maxWords = tl.captions.style === 'bold-pop' || tl.captions.style === 'karaoke' ? 3 : 7
  let cur: typeof words = []
  const flush = () => { if (cur.length) cues.push({ start: cur[0].start, end: cur[cur.length - 1].end, text: cur.map((w) => w.text).join(' ').trim() }); cur = [] }
  for (const w of words) {
    if (cur.length && (cur.length >= maxWords || w.start - cur[cur.length - 1].end > 0.6 || /[.!?]$/.test(cur[cur.length - 1].text))) flush()
    cur.push(w)
  }
  flush()
  return cues
}
