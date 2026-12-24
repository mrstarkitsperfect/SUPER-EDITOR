import { AudioMeter, masterBus } from './AudioMeter'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { captionSize, captionText, lightColour } from '../../../shared/captions'
import type { AudioItem, AudioSettings, CaptionCue, ClipItem, ColorFix, EffectItem, MediaAsset, Position, Region, TextItem, Timeline } from '../../../shared/types'
import { UNDER_NAME, clipFit, speedOf, textEdges } from '../../../shared/frame'
import { textArea, textParts } from '../../../shared/textlook'
import type { SfxInfo } from '../api'
import { aspectRatio, captionCues, counterText, duration, flatClips, itemAt, playUrl, resolveAudio, resolveClip, type Sources } from '../timeline'

interface Props {
  timeline: Timeline
  sources: Sources
  sfx: SfxInfo[]
  playhead: number
  playing: boolean
  onTime: (t: number) => void
  onPlayingChange: (p: boolean) => void
  /** Region tool: when on, drag on the frame to draw boxes. */
  drawing: boolean
  regions: Region[]
  onRegions: (r: Region[]) => void
  /** A file's picture can't be shown by the browser (or the file is gone). */
  onUnplayable?: (assetId: string) => void
  /** A text on the picture was clicked; twice means the user wants to retype it. */
  onPickText?: (id: string, type: boolean) => void
}

const ANIM = 0.35
const clamp01 = (x: number) => Math.max(0, Math.min(1, x))
const easeOut = (x: number) => 1 - Math.pow(1 - x, 3)
const easeBack = (x: number) => 1 + 2.7 * Math.pow(x - 1, 3) + 1.7 * Math.pow(x - 1, 2)

export function colorFilter(c: Timeline['color']) {
  const warm = Math.max(0, c.warmth)
  const cool = Math.max(0, -c.warmth)
  return `brightness(${(1 + c.brightness * 2).toFixed(3)}) contrast(${c.contrast.toFixed(3)}) saturate(${c.saturation.toFixed(3)}) sepia(${(warm * 0.35).toFixed(3)}) hue-rotate(${(cool * 18).toFixed(1)}deg)`
}

/** SVG filter matching the export's camera color match (channel gains, then contrast around mid grey). */
export function ColorFixDefs({ fixes, prefix = 'cf' }: { fixes: [string, ColorFix][]; prefix?: string }) {
  if (!fixes.length) return null
  return (
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden>
      <defs>
        {fixes.map(([id, f]) => (
          <filter key={id} id={`${prefix}-${id}`} colorInterpolationFilters="sRGB">
            <feComponentTransfer>
              <feFuncR type="linear" slope={f.r * f.contrast} intercept={0.5 * (1 - f.contrast) + f.brightness} />
              <feFuncG type="linear" slope={f.g * f.contrast} intercept={0.5 * (1 - f.contrast) + f.brightness} />
              <feFuncB type="linear" slope={f.b * f.contrast} intercept={0.5 * (1 - f.contrast) + f.brightness} />
            </feComponentTransfer>
            {Math.abs((f.saturation ?? 1) - 1) > 0.005 && <feColorMatrix type="saturate" values={String(Math.max(0, f.saturation ?? 1))} />}
          </filter>
        ))}
      </defs>
    </svg>
  )
}

/** Per-element WebAudio route: channel fix (fill left/right, mono, swap), level and a gentle compressor. */
interface Route { ll: GainNode; lr: GainNode; rl: GainNode; rr: GainNode; gain: GainNode; comp: DynamicsCompressorNode }
function makeRoute(ctx: AudioContext, el: HTMLMediaElement): Route {
  const src = ctx.createMediaElementSource(el)
  const up = ctx.createGain()
  up.channelCount = 2; up.channelCountMode = 'explicit'; up.channelInterpretation = 'speakers' // mono files play on both sides
  const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2)
  const g = () => ctx.createGain()
  const r: Route = { ll: g(), lr: g(), rl: g(), rr: g(), gain: g(), comp: ctx.createDynamicsCompressor() }
  src.connect(up).connect(split)
  split.connect(r.ll, 0); r.ll.connect(merge, 0, 0)
  split.connect(r.lr, 0); r.lr.connect(merge, 0, 1)
  split.connect(r.rl, 1); r.rl.connect(merge, 0, 0)
  split.connect(r.rr, 1); r.rr.connect(merge, 0, 1)
  merge.connect(r.comp).connect(r.gain).connect(masterBus(ctx))
  return r
}
function setRoute(r: Route, a: AudioSettings | undefined, gain: number) {
  const ch = a?.channels ?? 'stereo'
  const m = ch === 'left' ? [1, 1, 0, 0] : ch === 'right' ? [0, 0, 1, 1] : ch === 'mono' ? [0.5, 0.5, 0.5, 0.5] : ch === 'swap' ? [0, 1, 1, 0] : [1, 0, 0, 1]
  r.ll.gain.value = m[0]; r.lr.gain.value = m[1]; r.rl.gain.value = m[2]; r.rr.gain.value = m[3]
  const squeeze = !!(a?.normalize || a?.voice)
  r.comp.threshold.value = squeeze ? -26 : 0
  r.comp.ratio.value = squeeze ? 3 : 1
  r.comp.knee.value = 10
  r.gain.gain.value = gain * Math.pow(10, (a?.gainDb ?? 0) / 20) * (squeeze ? 1.5 : 1)
}

/** Where a text hangs: inside the part of the frame that is real picture (`a`), the same as the export. */
function placement(p: Position, ratio: number, a: Region): React.CSSProperties {
  const [v, h] = p === 'center' ? ['center', 'center'] : p.split('-')
  const s: React.CSSProperties = { position: 'absolute' }, edge = textEdges(ratio)
  const left = a.x + a.w * 0.06, right = 1 - a.x - a.w * 0.94, top = Math.max(edge.top, a.y + a.h * 0.05), bottom = Math.min(edge.bottom, a.y + a.h * 0.95)
  if (h === 'left') { s.left = `${left * 100}%`; s.maxWidth = `${a.w * 88}%` }
  else if (h === 'right') { s.right = `${right * 100}%`; s.maxWidth = `${a.w * 88}%`; s.textAlign = 'right' }
  else { s.left = `${left * 100}%`; s.right = `${right * 100}%`; s.maxWidth = '100%'; s.textAlign = 'center' }
  if (v === 'top') s.top = `${top * 100}%`
  else if (v === 'bottom') s.bottom = `${(1 - bottom) * 100}%`
  else { s.top = `${(a.y + a.h / 2) * 100}%` }
  return s
}

/** Name tags, family names, chapter titles and memes, from the same description the export draws. */
function LookText({ it, w, h }: { it: TextItem; w: number; h: number }) {
  const side = it.position.split('-')[1] ?? 'center'
  return (
    <span style={{ display: 'flex', flexDirection: 'column', alignItems: side === 'left' ? 'flex-start' : side === 'right' ? 'flex-end' : 'center' }}>
      {textParts(it, w, h).map((p, i) => (
        <span key={i} style={{
          display: 'block', whiteSpace: 'pre', marginTop: p.gap, padding: p.pad, background: p.plate, color: p.color, textAlign: side as 'left',
          fontFamily: p.font.css, fontSize: p.px, lineHeight: p.font.line, fontWeight: p.font.css === 'Inter' ? 600 : 400, letterSpacing: p.spread,
          ...(p.plate ? { textShadow: 'none' } : { WebkitTextStroke: `${p.edge * 2}px rgba(0,0,0,.85)`, paintOrder: 'stroke fill', textShadow: `${p.px / 22}px ${p.px / 22}px ${p.px / 40}px rgba(0,0,0,.6)${p.halo ? `, 0 0 ${p.px * 0.35}px rgba(0,0,0,.55), 0 0 ${p.px * 0.35}px rgba(0,0,0,.45)` : ''}` }),
        }}>{p.lines.join('\n')}</span>
      ))}
    </span>
  )
}

function TextOverlay({ it, t, frameH, frameW, area, onPick }: { it: TextItem; t: number; frameH: number; frameW: number; area: Region; onPick?: (type: boolean) => void }) {
  const look = it.look && !it.counter ? it.look : undefined
  const pin = clamp01((t - it.start) / ANIM)
  const pout = clamp01((t - (it.start + it.duration - ANIM)) / ANIM)
  let ty = 0, tx = 0, scale = 1, opacity = 1
  const travel = frameH * 0.6
  if (look === 'name-tag') { if (it.animIn !== 'none') { tx -= (1 - pin) * frameW * 0.12; opacity *= pin } if (it.animOut !== 'none') opacity *= 1 - pout }
  else if (look) { if (it.animIn !== 'none') opacity *= pin; if (it.animOut !== 'none') opacity *= 1 - pout; if (look === 'meme' && it.animIn !== 'none') scale *= 1.15 - 0.15 * clamp01(pin * 2) }
  else {
  if (it.animIn === 'drop-down') ty -= (1 - easeOut(pin)) * travel
  if (it.animIn === 'slide-left') tx += (1 - easeOut(pin)) * frameW
  if (it.animIn === 'fade') opacity *= pin
  if (it.animIn === 'pop') { scale *= 0.3 + 0.7 * easeBack(pin); opacity *= clamp01(pin * 3) }
  if (it.animOut === 'slide-up') ty -= easeOut(pout) * travel
  if (it.animOut === 'fade') opacity *= 1 - pout
  if (it.animOut === 'pop') { scale *= 1 - 0.7 * pout; opacity *= 1 - pout }
  if (it.animOut === 'slide-left') tx -= easeOut(pout) * frameW
  }
  const base = placement(it.position, frameW / Math.max(1, frameH), area)
  const centerY = it.position.startsWith('center') ? ' translateY(-50%)' : ''
  return (
    <div
      className={it.note ? 'overlay-text overlay-note' : 'overlay-text'}
      title={onPick ? 'Click to select, double-click to retype' : undefined}
      onClick={() => onPick?.(false)}
      onDoubleClick={() => onPick?.(true)}
      style={{
        ...base,
        ...(onPick ? { pointerEvents: 'auto', cursor: 'text' } : {}),
        fontSize: (frameH * it.size) / 100,
        color: it.color,
        fontWeight: it.bold ? 900 : 600,
        opacity,
        transform: `translate(${tx}px, ${ty}px)${centerY} scale(${scale})`,
        transformOrigin: 'center',
      }}
    >
      {look ? <LookText it={it} w={frameW * area.w} h={frameH} /> : it.layout === 'stacked' && it.counter && it.text.replace('{n}', '').trim() ? (
        <span className="stacked">
          <small>{it.text.replace('{n}', '').trim()}</small>
          <span>{counterText({ ...it, text: '{n}' }, t)}</span>
        </span>
      ) : it.layout === 'name' && it.text.includes('\n') ? (
        <>{it.text.split('\n')[0]}<div style={{ fontSize: `${UNDER_NAME}em`, fontWeight: 600 }}>{it.text.split('\n').slice(1).join('\n')}</div></>
      ) : counterText(it, t)}
    </div>
  )
}

function EffectOverlay({ fx, t }: { fx: EffectItem; t: number }) {
  if (fx.effect === 'shake') return null
  const regions = fx.regions.length ? fx.regions : [{ x: 0, y: 0, w: 1, h: 1 }]
  const slot = fx.sequential ? fx.duration / regions.length : fx.duration
  return (
    <>
      {regions.map((r, i) => {
        const s0 = fx.start + (fx.sequential ? i * slot : 0)
        if (t < s0 || t >= s0 + slot) return null
        const p = (t - s0) / slot
        const box: React.CSSProperties = { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }
        if (fx.effect === 'light-sweep') {
          return (
            <div key={i} className="fx-box sweep" style={box}>
              <div className="fx-shine" style={{ left: `${-60 + 220 * p}%`, opacity: 0.55 + fx.intensity * 0.45 }} />
            </div>
          )
        }
        if (fx.effect === 'glow') {
          const pulse = 0.6 + 0.4 * Math.sin(p * Math.PI * 4)
          return <div key={i} className="fx-box glow" style={{ ...box, borderColor: fx.color, boxShadow: `0 0 ${18 * pulse}px ${6 * pulse}px ${fx.color}`, opacity: 0.5 + fx.intensity * 0.5 }} />
        }
        return <div key={i} className="fx-box spot" style={{ ...box, boxShadow: `0 0 0 9999px rgba(0,0,0,${0.45 + fx.intensity * 0.35})` }} />
      })}
    </>
  )
}

function RegionLayer({ regions, drawing, onRegions }: { regions: Region[]; drawing: boolean; onRegions: (r: Region[]) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState<Region | null>(null)
  const down = (e: React.MouseEvent) => {
    if (!drawing || !ref.current) return
    e.preventDefault()
    const rect = ref.current.getBoundingClientRect()
    const x0 = (e.clientX - rect.left) / rect.width, y0 = (e.clientY - rect.top) / rect.height
    const move = (ev: MouseEvent) => {
      const x1 = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)), y1 = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height))
      setDraft({ x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) })
    }
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      setDraft((d) => { if (d && d.w > 0.02 && d.h > 0.02) onRegions([...regions, { ...d, label: `Box ${regions.length + 1}` }]); return null })
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  if (!drawing && !regions.length) return null
  return (
    <div ref={ref} className={`region-layer ${drawing ? 'drawing' : ''}`} onMouseDown={down}>
      {[...regions, ...(draft ? [draft] : [])].map((r, i) => (
        <div key={i} className="region" style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }}>
          <span>{i + 1}</span>
        </div>
      ))}
    </div>
  )
}

export function Preview({ timeline, sources, sfx, playhead, playing, onTime, onPlayingChange, drawing, regions, onRegions, onUnplayable, onPickText }: Props) {
  const frameRef = useRef<HTMLDivElement>(null)
  const videos = useRef(new Map<string, HTMLVideoElement>())
  const [frame, setFrame] = useState({ w: 640, h: 360 })
  const total = duration(timeline)
  const v1 = timeline.tracks.find((t) => t.id === 'V1')
  const a1 = timeline.tracks.find((t) => t.id === 'A1')

  const audioItems = useMemo(() => timeline.tracks.filter((t) => t.kind === 'audio' && !t.muted).flatMap((t) => t.items.filter((i): i is AudioItem => i.type === 'audio')), [timeline])
  // only the files playing now or in the next few seconds are open: a movie can use hundreds, and a browser can't hold them all
  const slot = Math.floor(playhead / 2) * 2
  const usedAssets = useMemo(() => {
    const ids = new Set<string>()
    const near = (i: { start: number; duration: number }) => i.start < slot + 10 && i.start + i.duration > slot - 1
    for (const it of v1?.items ?? []) {
      if (it.type !== 'clip' || !near(it)) continue
      if (it.sound) ids.add(it.sound.assetId)
      if (it.assetId) ids.add(it.assetId)
      else { const g = sources.multicams.find((x) => x.id === it.multicamId); if (g) flatClips(g).forEach((c) => ids.add(c.assetId)) }
      if (ids.size > 14) break
    }
    for (const it of audioItems) if (near(it)) ids.add(it.assetId)
    return sources.media.filter((m) => ids.has(m.id))
  }, [v1, sources, audioItems, slot])
  // captions are rebuilt from the edit as it is now, so cuts, moves and angle changes never leave them behind
  const cues = useMemo(() => (timeline.captions.style === 'none' ? [] : captionCues(timeline, sources)), [timeline, sources])
  const backRef = useRef<HTMLCanvasElement>(null)

  // fit the frame inside the stage keeping the timeline aspect
  useLayoutEffect(() => {
    const el = frameRef.current?.parentElement
    if (!el) return
    const ro = new ResizeObserver(() => {
      const r = aspectRatio(timeline.aspect)
      const W = el.clientWidth - 46, H = el.clientHeight
      const w = Math.min(W, H * r)
      setFrame({ w, h: w / r })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [timeline.aspect])

  const clip = v1 ? (itemAt(v1, playhead) as ClipItem | undefined) : undefined
  const resolved = clip?.type === 'clip' ? resolveClip(clip, playhead, sources) : null
  const blurFit = clip?.type === 'clip' && !!resolved && clipFit(clip, resolved.asset, aspectRatio(timeline.aspect)) === 'blur'
  const colorFixes: [string, ColorFix][] = resolved?.color ? [['now', resolved.color]] : []
  const heard = clip?.type === 'clip' ? resolveAudio(clip, playhead, sources) : null

  // the picture on screen: the last one that was really ready, so a slow file never shows as black
  const front = useRef<{ id: string; style: React.CSSProperties } | null>(null)
  const hold = useRef<{ clip: string; since: number; over?: boolean } | null>(null)
  const [, redraw] = useState(0)

  const shaking = timeline.tracks.some((t) => t.kind === 'video' && !t.hidden && t.items.some((i) => i.type === 'effect' && i.effect === 'shake' && playhead >= i.start && playhead < i.start + i.duration))
  const shake = shaking ? `translate(${(Math.sin(playhead * 47) * frame.w * 0.015).toFixed(1)}px, ${(Math.cos(playhead * 39) * frame.h * 0.015).toFixed(1)}px) ` : ''
  const pictureStyle: React.CSSProperties = {
    opacity: 1,
    transform: `${shake}scale(${(clip?.zoom ?? 1) * (1 + (clip?.push ?? 0) * clamp01((playhead - (clip?.start ?? 0)) / (clip?.duration || 1))) * (shaking ? 1.04 : 1)})`,
    filter: `${resolved?.color ? 'url(#cf-now) ' : ''}${colorFilter(timeline.color)}`,
    objectFit: blurFit ? 'contain' : 'cover',
  }

  // ---- playback clock ----
  const clock = useRef({ startWall: 0, startT: 0 })
  const audioCtx = useRef<AudioContext | null>(null)
  const getCtx = useCallback(() => audioCtx.current, [])
  const buffers = useRef(new Map<string, AudioBuffer>())
  const scheduled = useRef<AudioBufferSourceNode[]>([])

  useEffect(() => {
    if (!playing) return
    clock.current = { startWall: performance.now(), startT: playhead >= total - 0.05 ? 0 : playhead }
    // schedule sound effects
    void (async () => {
      const ctx = (audioCtx.current ??= new AudioContext())
      await ctx.resume()
      const now = ctx.currentTime
      for (const tr of timeline.tracks) {
        if (tr.kind !== 'audio' || tr.muted) continue
        for (const it of tr.items) {
          if (it.type !== 'sfx' || it.start < clock.current.startT - 0.01) continue
          let buf = buffers.current.get(it.sound)
          if (!buf) {
            const info = sfx.find((s) => s.id === it.sound)
            if (!info) continue
            buf = await ctx.decodeAudioData(await (await fetch(info.url)).arrayBuffer())
            buffers.current.set(it.sound, buf)
          }
          const src = ctx.createBufferSource()
          const gain = ctx.createGain()
          gain.gain.value = it.volume
          src.buffer = buf
          src.connect(gain).connect(masterBus(ctx))
          src.start(now + (it.start - clock.current.startT) - (performance.now() - clock.current.startWall) / 1000)
          scheduled.current.push(src)
        }
      }
    })()
    let raf = 0, last = clock.current.startT
    const tick = () => {
      // the next picture is still loading: wait for it instead of playing on over nothing
      if (hold.current && !hold.current.over) { clock.current.startWall = performance.now() - (last - clock.current.startT) * 1000; redraw((n) => n + 1); raf = requestAnimationFrame(tick); return }
      const t = last = clock.current.startT + (performance.now() - clock.current.startWall) / 1000
      if (t >= total) {
        onTime(total)
        onPlayingChange(false)
        return
      }
      onTime(t)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      scheduled.current.forEach((s) => { try { s.stop() } catch { /* already stopped */ } })
      scheduled.current = []
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing])

  // keep every media element in step with the clock: the picture, the dialogue source and any music
  const routes = useRef(new Map<HTMLMediaElement, Route>())
  useEffect(() => {
    const ctx = audioCtx.current
    const mainAsset = heard && heard.time >= 0 && heard.time <= heard.asset.duration ? heard.asset : null
    // is anyone talking right now? (lowers ducking music)
    const env = mainAsset?.analysis?.envelope
    const talking = !!env?.length && (env[Math.floor(heard!.time * 10)] ?? 0) > 0.12
    const lead = resolved && resolved.time >= 0 ? videos.current.get(resolved.asset.id) : undefined
    const ready = !lead || (lead.readyState >= 2 && !lead.seeking && Math.abs(lead.currentTime - resolved!.time) < 0.5)
    if (!lead) front.current = null
    else if (ready) front.current = { id: resolved!.asset.id, style: pictureStyle }
    if (ready || !playing || lead?.error) hold.current = null
    else if (hold.current?.clip !== clip?.id) hold.current = { clip: clip!.id, since: performance.now() }
    // a file that takes this long isn't coming: move on
    if (hold.current && performance.now() - hold.current.since > 6000) hold.current.over = true
    const held = !!hold.current && !hold.current.over
    if (ctx && playing && (held ? ctx.state === 'running' : ctx.state === 'suspended')) void (held ? ctx.suspend() : ctx.resume())
    for (const [aid, v] of videos.current) {
      const pic = resolved?.asset.id === aid && resolved.time >= 0
      const dlg = mainAsset?.id === aid
      const music = audioItems.find((it) => it.assetId === aid && playhead >= it.start && playhead < it.start + it.duration)
      const target = pic ? resolved!.time : dlg ? heard!.time : music ? music.srcIn + (playhead - music.start) : null
      if (target == null) {
        if (!v.paused) v.pause()
        // wait on the first frame of its next shot, so the cut to it is instant
        const next = v1?.items.find((i) => i.type === 'clip' && i.start > playhead && i.start < playhead + 6 && (i.assetId === aid || i.sound?.assetId === aid))
        if (next?.type === 'clip') { const at = next.assetId === aid ? next.srcIn : next.srcIn + next.sound!.offset; if (Math.abs(v.currentTime - at) > 0.05 && !v.seeking) v.currentTime = at }
        continue
      }
      // picture and sound from the same file share one element; a separate main audio gets its own
      let level = 0
      if (dlg && !a1?.muted) level = Math.min(4, clip?.volume ?? 1) * (clip?.fadeOut ? clamp01((clip.start + clip.duration - playhead) / clip.fadeOut) : 1)
      else if (music && !dlg && !pic) {
        const into = playhead - music.start, left = music.start + music.duration - playhead
        const fade = Math.min(1, music.fadeIn > 0 ? into / music.fadeIn : 1, music.fadeOut > 0 ? left / music.fadeOut : 1)
        level = music.volume * Math.max(0, fade) * (music.duck && talking ? 0.3 : 1)
      }
      if (ctx && !routes.current.has(v)) { try { routes.current.set(v, makeRoute(ctx, v)) } catch { /* already routed */ } }
      const route = routes.current.get(v)
      if (route) { v.muted = level === 0; v.volume = 1; setRoute(route, dlg ? timeline.audio : undefined, level) }
      else { v.muted = level === 0; v.volume = Math.min(1, level) }
      const drift = Math.abs(v.currentTime - target)
      const rate = pic && clip ? speedOf(clip) : 1
      if (v.playbackRate !== rate) v.playbackRate = rate
      if (playing && !held) {
        if (drift > 0.25) v.currentTime = target
        if (v.paused) void v.play().catch(() => {})
      } else {
        if (!v.paused) v.pause()
        if (drift > 0.02) v.currentTime = target
      }
      // upright video in a wide frame: a soft copy fills the sides
      if (pic && blurFit && backRef.current && v.videoWidth) {
        const c = backRef.current, g = c.getContext('2d')
        const s = Math.max(c.width / v.videoWidth, c.height / v.videoHeight)
        g?.drawImage(v, (c.width - v.videoWidth * s) / 2, (c.height - v.videoHeight * s) / 2, v.videoWidth * s, v.videoHeight * s)
      }
    }
  })

  const overlays = timeline.tracks
    .filter((t) => t.kind === 'video' && t.id !== 'V1' && !t.hidden)
    .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
    .flatMap((t) => t.items.filter((i) => playhead >= i.start && playhead < i.start + i.duration))
  const cue = timeline.captions.style !== 'none' ? cues.find((c) => playhead >= c.start && playhead < c.end) : undefined

  return (
    <div className="stage">
      <AudioMeter ctx={getCtx} playing={playing} />
      <div ref={frameRef} className="frame" style={{ width: frame.w, height: frame.h }}>
        <ColorFixDefs fixes={colorFixes} />
        {blurFit && <canvas ref={backRef} width={96} height={Math.round(96 / aspectRatio(timeline.aspect))} className="frame-back" style={{ filter: `blur(${Math.round(frame.w / 45)}px) brightness(.8) ${resolved?.color ? 'url(#cf-now) ' : ''}${colorFilter(timeline.color)}` }} />}
        {usedAssets.map((a: MediaAsset) => a.hasVideo === false ? (
          <audio key={a.id} ref={(el) => { if (el) videos.current.set(a.id, el as unknown as HTMLVideoElement); else videos.current.delete(a.id) }} src={playUrl(a)} preload="auto" />
        ) : (
          <video
            key={a.id}
            ref={(el) => { if (el) videos.current.set(a.id, el); else videos.current.delete(a.id) }}
            src={playUrl(a)}
            preload="auto"
            playsInline
            onError={() => onUnplayable?.(a.id)}
            onLoadedMetadata={(e) => { if (!e.currentTarget.videoWidth) onUnplayable?.(a.id) }}
            className="frame-video"
            onSeeked={() => { if (!playing) redraw((n) => n + 1) }}
            onLoadedData={() => { if (!playing) redraw((n) => n + 1) }}
            style={resolved && resolved.time >= 0 && (front.current?.id ?? resolved.asset.id) === a.id ? (resolved.asset.id === a.id ? pictureStyle : front.current!.style) : { opacity: 0 }}
          />
        ))}
        {clip && (clip.fadeIn || clip.fadeOut) ? <div className="overlay-flash" style={{ background: '#000', opacity: 1 - Math.min(clip.fadeIn ? clamp01((playhead - clip.start) / clip.fadeIn) : 1, clip.fadeOut ? clamp01((clip.start + clip.duration - playhead) / clip.fadeOut) : 1) }} /> : null}
        {!clip && <div className="frame-empty">{v1?.items.length ? '' : 'Drop your videos anywhere to start'}</div>}
        {overlays.map((it) =>
          it.type === 'text' ? <TextOverlay key={it.id} it={it} t={playhead} frameH={frame.h} frameW={frame.w} onPick={onPickText && !drawing ? (type) => onPickText(it.id, type) : undefined}
            area={textArea(it, timeline, (c) => resolveClip(c, c.start, sources)?.asset, aspectRatio(timeline.aspect))} />
            : it.type === 'effect' ? <EffectOverlay key={it.id} fx={it} t={playhead} />
            : it.type === 'flash' ? <div key={it.id} className="overlay-flash" style={{ background: it.color, opacity: 0.92 * (1 - clamp01((playhead - it.start) / it.duration)) }} />
              : null,
        )}
        <RegionLayer regions={regions} drawing={drawing} onRegions={onRegions} />
        {cue && timeline.captions.look && timeline.captions.style !== 'subtle' ? <DressedCaption cue={cue} captions={timeline.captions} t={playhead} w={frame.w} h={frame.h} /> : cue && (
          <div className={`caption caption-${timeline.captions.style} caption-${timeline.captions.position}`} style={{ fontSize: timeline.captions.style === 'subtle' ? Math.min(frame.h * 0.042, frame.w * 0.055) : Math.min(frame.h * 0.065, frame.w * 0.105) }}>
            {timeline.captions.style === 'subtle' ? cue.text : cue.text.toUpperCase()}
          </div>
        )}
      </div>
    </div>
  )
}

/** Big captions with the spoken word marked, sized and placed like the export (see server/src/ass.ts). */
function DressedCaption({ cue, captions, t, w, h }: { cue: CaptionCue; captions: Timeline['captions']; t: number; w: number; h: number }) {
  const look = captions.look!, size = captionSize(look, w, h), accent = captions.accent || '#ff5a1f', px = size.px
  const words = cue.words?.length ? cue.words : [{ text: cue.text, start: cue.start, end: cue.end }]
  let on = 0
  words.forEach((x, k) => { if (t >= x.start) on = k })
  return (
    <div className="caption-dressed" style={{ top: size.y[captions.position] * h, fontSize: px, fontFamily: look === 'one' ? 'Anton' : 'Inter', fontWeight: look === 'one' ? 400 : look === 'soft' ? 600 : 800, WebkitTextStroke: look === 'soft' ? undefined : `${px * 0.14}px #101010`, textShadow: look === 'soft' ? `0 ${px * 0.05}px ${px * 0.12}px rgba(0,0,0,.8)` : undefined }}>
      <span style={look === 'plate' ? { background: '#101014', padding: `${px * 0.2}px ${px * 0.24}px` } : undefined}>
        {words.map((x, k) => (
          <span key={k}>{k > 0 && ' '}<span style={k !== on ? undefined : look === 'box' ? { background: accent, boxShadow: `0 0 0 ${px * 0.12}px ${accent}`, color: lightColour(accent) ? '#101014' : '#fff', ...(lightColour(accent) ? { WebkitTextStroke: '0' } : {}) } : look === 'accent' || look === 'plate' || look === 'one' ? { color: accent } : undefined}>{captionText(captions, x.text)}</span></span>
        ))}
      </span>
    </div>
  )
}
