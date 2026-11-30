import { useEffect, useRef, useState } from 'react'
import type { ClipItem, MediaAsset, MulticamGroup } from '../../../shared/types'
import { angleClips, clipAt, fixFor, mainAngleOf, playUrl } from '../timeline'

interface Props {
  group: MulticamGroup
  clip: ClipItem
  playhead: number
  playing: boolean
  media: MediaAsset[]
  onSwitch: (angle: number) => void
  onUnplayable?: (assetId: string) => void
  /** strip: small tiles under the viewer. grid: DaVinci-style source viewer with every angle large. */
  layout?: 'strip' | 'grid'
}

/** Columns for n tiles: 2x2 up to 4, 3x3 up to 9. */
export const gridCols = (n: number) => (n <= 1 ? 1 : n <= 4 ? 2 : 3)

/** Keeps a muted video in step with a target time: plays along while playing, seeks when paused. */
export function follow(v: HTMLVideoElement | null, time: number | null, playing: boolean) {
  if (!v) return
  if (time == null) { if (!v.paused) v.pause(); return }
  const drift = Math.abs(v.currentTime - time)
  if (playing) {
    if (drift > 0.3) v.currentTime = time
    if (v.paused) void v.play().catch(() => {})
  } else {
    if (!v.paused) v.pause()
    if (drift > 0.04) v.currentTime = time
  }
}

/** Every angle in sync with the playhead; click (or press 1-9) to cut to it. */
export function MulticamStrip({ group, clip, playhead, playing, media, onSwitch, onUnplayable, layout = 'strip' }: Props) {
  const refs = useRef<(HTMLVideoElement | null)[]>([])
  const boxRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const groupTime = clip.srcIn + (playhead - clip.start)
  const n = group.angles.length
  const cols = gridCols(n)
  const rows = Math.ceil(n / cols)

  useEffect(() => {
    group.angles.forEach((a, i) => {
      const at = clipAt(a, groupTime, media)
      follow(refs.current[i], at ? at.time : null, playing)
    })
  }, [groupTime, playing, group, media])

  // grid: fit cols x rows of 16:9 tiles inside the space we have
  useEffect(() => {
    if (layout !== 'grid') return
    const el = boxRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const W = el.clientWidth, H = el.clientHeight
      const r = (cols * 16) / (rows * 9)
      const w = Math.min(W, H * r)
      setSize({ w, h: w / r })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [layout, cols, rows])

  const main = mainAngleOf(group, media)
  const tiles = group.angles.map((a, i) => {
    const asset = media.find((m) => m.id === a.assetId)
    const sound = typeof group.mainAudio === 'number' ? group.mainAudio === i : (clip.angle ?? 0) === i
    const name = layout === 'grid' ? `Angle ${i + 1}${a.label && a.label !== `Cam ${i + 1}` ? ` · ${a.label}` : ''}` : `${i + 1} · ${a.label}`
    if (asset?.hasVideo === false) {
      return <div key={i} className={`mc-angle mc-audio ${sound ? 'sound' : ''}`} title={sound ? 'The sound for this edit comes from here' : 'Audio-only track'}>{asset.thumb && <img src={asset.thumb} alt="" />}<span>🎙 {name}{sound ? ' · sound' : ''}</span></div>
    }
    // the file of this camera that's rolling now (a camera can hold several), else its nearest one
    const at = clipAt(a, groupTime, media)
    const near = at?.asset ?? media.find((m) => m.id === angleClips(a).reduce((b, c) => (Math.abs(c.offset - groupTime) < Math.abs(b.offset - groupTime) ? c : b)).assetId)
    const live = !!at
    return (
      <button key={i} className={`mc-angle ${(clip.angle ?? 0) === i ? 'on' : ''}`} onClick={() => onSwitch(i)} title={`Cut to ${a.label} (${i + 1})${live ? '' : ' · not rolling here'}${main === i ? ' · main camera' : ''}`}>
        <video ref={(el) => { refs.current[i] = el }} src={playUrl(near)} muted preload="auto" playsInline style={{ opacity: live ? 1 : 0.25, filter: near && fixFor(group, near.id) ? `url(#cf-${near.id})` : undefined }}
          onError={() => near && onUnplayable?.(near.id)} onLoadedMetadata={(e) => { if (near && !e.currentTarget.videoWidth) onUnplayable?.(near.id) }} />
        {!live && layout === 'grid' && <em className="mc-off">Not rolling here</em>}
        <span>{name}{main === i ? ' ★' : ''}{sound && typeof group.mainAudio === 'number' ? ' 🔊' : ''}{group.wideAngle === i ? ' · wide' : ''}</span>
      </button>
    )
  })

  if (layout === 'grid') {
    return (
      <div ref={boxRef} className="mc-grid-box">
        <div className="mc-grid" style={{ width: size.w, height: size.h, gridTemplateColumns: `repeat(${cols}, 1fr)`, gridTemplateRows: `repeat(${rows}, 1fr)` }}>{tiles}</div>
      </div>
    )
  }
  return (
    <div className="mc-strip" style={{ '--n': n } as React.CSSProperties}>
      <span className="mc-title">{group.name}</span>
      {tiles}
    </div>
  )
}
