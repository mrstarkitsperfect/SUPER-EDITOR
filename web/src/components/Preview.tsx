import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ClipItem, Position, TextItem, Timeline } from '../../../shared/types'
import type { SfxInfo } from '../api'
import { aspectRatio, counterText, duration, itemAt, resolveClip, type Sources } from '../timeline'

interface Props {
  timeline: Timeline
  sources: Sources
  sfx: SfxInfo[]
  playhead: number
  playing: boolean
  onTime: (t: number) => void
  onPlayingChange: (p: boolean) => void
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

function placement(p: Position): React.CSSProperties {
  const [v, h] = p === 'center' ? ['center', 'center'] : p.split('-')
  const s: React.CSSProperties = { position: 'absolute' }
  if (h === 'left') s.left = '6%'
  else if (h === 'right') s.right = '6%'
  else { s.left = 0; s.right = 0; s.textAlign = 'center' }
  if (v === 'top') s.top = '7%'
  else if (v === 'bottom') s.bottom = '10%'
  else { s.top = '50%' }
  return s
}

function TextOverlay({ it, t, frameH, frameW }: { it: TextItem; t: number; frameH: number; frameW: number }) {
  const pin = clamp01((t - it.start) / ANIM)
  const pout = clamp01((t - (it.start + it.duration - ANIM)) / ANIM)
  let ty = 0, tx = 0, scale = 1, opacity = 1
  const travel = frameH * 0.6
  if (it.animIn === 'drop-down') ty -= (1 - easeOut(pin)) * travel
  if (it.animIn === 'slide-left') tx += (1 - easeOut(pin)) * frameW
  if (it.animIn === 'fade') opacity *= pin
  if (it.animIn === 'pop') { scale *= 0.3 + 0.7 * easeBack(pin); opacity *= clamp01(pin * 3) }
  if (it.animOut === 'slide-up') ty -= easeOut(pout) * travel
  if (it.animOut === 'fade') opacity *= 1 - pout
  if (it.animOut === 'pop') { scale *= 1 - 0.7 * pout; opacity *= 1 - pout }
  if (it.animOut === 'slide-left') tx -= easeOut(pout) * frameW
  const base = placement(it.position)
  const centerY = base.top === '50%' ? ' translateY(-50%)' : ''
  return (
    <div
      className="overlay-text"
      style={{
        ...base,
        fontSize: (frameH * it.size) / 100,
        color: it.color,
        fontWeight: it.bold ? 900 : 600,
        opacity,
        transform: `translate(${tx}px, ${ty}px)${centerY} scale(${scale})`,
        transformOrigin: 'center',
      }}
    >
      {counterText(it, t)}
    </div>
  )
}

export function Preview({ timeline, sources, sfx, playhead, playing, onTime, onPlayingChange }: Props) {
  const frameRef = useRef<HTMLDivElement>(null)
  const videos = useRef(new Map<string, HTMLVideoElement>())
  const [frame, setFrame] = useState({ w: 640, h: 360 })
  const total = duration(timeline)
  const v1 = timeline.tracks.find((t) => t.id === 'V1')
  const a1 = timeline.tracks.find((t) => t.id === 'A1')

  const usedAssets = useMemo(() => {
    const ids = new Set<string>()
    for (const it of v1?.items ?? []) {
      if (it.type !== 'clip') continue
      if (it.assetId) ids.add(it.assetId)
      else sources.multicams.find((g) => g.id === it.multicamId)?.angles.forEach((a) => ids.add(a.assetId))
    }
    return sources.media.filter((m) => ids.has(m.id))
  }, [v1, sources])

  // fit the frame inside the stage keeping the timeline aspect
  useLayoutEffect(() => {
    const el = frameRef.current?.parentElement
    if (!el) return
    const ro = new ResizeObserver(() => {
      const r = aspectRatio(timeline.aspect)
      const W = el.clientWidth, H = el.clientHeight
      const w = Math.min(W, H * r)
      setFrame({ w, h: w / r })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [timeline.aspect])

  const clip = v1 ? (itemAt(v1, playhead) as ClipItem | undefined) : undefined
  const resolved = clip?.type === 'clip' ? resolveClip(clip, playhead, sources) : null

  // ---- playback clock ----
  const clock = useRef({ startWall: 0, startT: 0 })
  const audioCtx = useRef<AudioContext | null>(null)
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
          src.connect(gain).connect(ctx.destination)
          src.start(now + (it.start - clock.current.startT) - (performance.now() - clock.current.startWall) / 1000)
          scheduled.current.push(src)
        }
      }
    })()
    let raf = 0
    const tick = () => {
      const t = clock.current.startT + (performance.now() - clock.current.startWall) / 1000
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

  // keep the active <video> in step with the clock
  useEffect(() => {
    for (const [aid, v] of videos.current) {
      const active = resolved?.asset.id === aid && resolved.time >= 0
      if (!active) { if (!v.paused) v.pause(); continue }
      v.muted = !!a1?.muted
      v.volume = Math.min(1, clip?.volume ?? 1)
      const drift = Math.abs(v.currentTime - resolved!.time)
      if (playing) {
        if (drift > 0.25) v.currentTime = resolved!.time
        if (v.paused) void v.play().catch(() => {})
      } else {
        if (!v.paused) v.pause()
        if (drift > 0.02) v.currentTime = resolved!.time
      }
    }
  })

  const zoom = clip?.zoom ?? 1
  const overlays = timeline.tracks
    .filter((t) => t.kind === 'video' && t.id !== 'V1' && !t.hidden)
    .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
    .flatMap((t) => t.items.filter((i) => playhead >= i.start && playhead < i.start + i.duration))
  const cue = timeline.captions.style !== 'none' ? timeline.captionCues?.find((c) => playhead >= c.start && playhead < c.end) : undefined

  return (
    <div className="stage">
      <div ref={frameRef} className="frame" style={{ width: frame.w, height: frame.h }}>
        {usedAssets.map((a) => (
          <video
            key={a.id}
            ref={(el) => { if (el) videos.current.set(a.id, el); else videos.current.delete(a.id) }}
            src={a.url}
            preload="auto"
            playsInline
            className="frame-video"
            style={{
              opacity: resolved?.asset.id === a.id && resolved.time >= 0 ? 1 : 0,
              transform: `scale(${zoom})`,
              filter: colorFilter(timeline.color),
            }}
          />
        ))}
        {!clip && <div className="frame-empty">{v1?.items.length ? '' : 'Add clips from the media bin to start'}</div>}
        {overlays.map((it) =>
          it.type === 'text' ? <TextOverlay key={it.id} it={it} t={playhead} frameH={frame.h} frameW={frame.w} />
            : it.type === 'flash' ? <div key={it.id} className="overlay-flash" style={{ background: it.color, opacity: 0.92 * (1 - clamp01((playhead - it.start) / it.duration) * 0.6) }} />
              : null,
        )}
        {cue && (
          <div className={`caption caption-${timeline.captions.style} caption-${timeline.captions.position}`} style={{ fontSize: frame.h * (timeline.captions.style === 'subtle' ? 0.042 : 0.065) }}>
            {timeline.captions.style === 'subtle' ? cue.text : cue.text.toUpperCase()}
          </div>
        )}
      </div>
    </div>
  )
}
