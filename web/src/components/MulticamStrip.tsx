import { useEffect, useRef } from 'react'
import type { ClipItem, MediaAsset, MulticamGroup } from '../../../shared/types'
import { angleClips, clipAt, mainAngleOf, playUrl } from '../timeline'

interface Props {
  group: MulticamGroup
  clip: ClipItem
  playhead: number
  playing: boolean
  media: MediaAsset[]
  onSwitch: (angle: number) => void
  onUnplayable?: (assetId: string) => void
}

/** DaVinci-style angle viewer: every angle in sync with the playhead; click (or press 1-9) to cut to it. */
export function MulticamStrip({ group, clip, playhead, playing, media, onSwitch, onUnplayable }: Props) {
  const refs = useRef<(HTMLVideoElement | null)[]>([])
  const groupTime = clip.srcIn + (playhead - clip.start)
  const last = useRef(0)

  useEffect(() => {
    const now = performance.now()
    if (playing && now - last.current < 250) return // seek a few times a second while playing
    last.current = now
    group.angles.forEach((a, i) => {
      const v = refs.current[i]
      const at = clipAt(a, groupTime, media)
      if (!v || !at) return
      if (Math.abs(v.currentTime - at.time) > 0.05) v.currentTime = at.time
    })
  }, [groupTime, playing, group, media])
  const main = mainAngleOf(group, media)

  return (
    <div className="mc-strip" style={{ '--n': group.angles.length } as React.CSSProperties}>
      <span className="mc-title">{group.name}</span>
      {group.angles.map((a, i) => {
        const asset = media.find((m) => m.id === a.assetId)
        const sound = typeof group.mainAudio === 'number' ? group.mainAudio === i : (clip.angle ?? 0) === i
        if (asset?.hasVideo === false) {
          return <div key={i} className={`mc-angle mc-audio ${sound ? 'sound' : ''}`} title={sound ? 'The sound for this edit comes from here' : 'Audio-only track'}>{asset.thumb && <img src={asset.thumb} alt="" />}<span>🎙 {a.label}{sound ? ' · sound' : ''}</span></div>
        }
        // the file of this camera that's rolling now (a camera can hold several), else its nearest one
        const at = clipAt(a, groupTime, media)
        const near = at?.asset ?? media.find((m) => m.id === angleClips(a).reduce((b, c) => (Math.abs(c.offset - groupTime) < Math.abs(b.offset - groupTime) ? c : b)).assetId)
        const live = !!at
        return (
          <button key={i} className={`mc-angle ${(clip.angle ?? 0) === i ? 'on' : ''}`} onClick={() => onSwitch(i)} title={`Cut to ${a.label} (${i + 1})${live ? '' : ' · not rolling here'}${main === i ? ' · main camera' : ''}`}>
            <video ref={(el) => { refs.current[i] = el }} src={playUrl(near)} muted preload="auto" playsInline onError={() => near && onUnplayable?.(near.id)} onLoadedMetadata={(e) => { if (near && !e.currentTarget.videoWidth) onUnplayable?.(near.id) }} style={{ opacity: live ? 1 : 0.25 }} />
            <span>{i + 1} · {a.label}{main === i ? ' ★' : ''}{sound && typeof group.mainAudio === 'number' ? ' 🔊' : ''}{group.wideAngle === i ? ' · wide' : ''}</span>
          </button>
        )
      })}
    </div>
  )
}
