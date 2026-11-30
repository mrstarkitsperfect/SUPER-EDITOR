import { useEffect, useRef } from 'react'
import type { ClipItem, MediaAsset, MulticamGroup } from '../../../shared/types'

interface Props {
  group: MulticamGroup
  clip: ClipItem
  playhead: number
  playing: boolean
  media: MediaAsset[]
  onSwitch: (angle: number) => void
}

/** DaVinci-style angle viewer: every angle in sync with the playhead; click (or press 1-9) to cut to it. */
export function MulticamStrip({ group, clip, playhead, playing, media, onSwitch }: Props) {
  const refs = useRef<(HTMLVideoElement | null)[]>([])
  const groupTime = clip.srcIn + (playhead - clip.start)
  const last = useRef(0)

  useEffect(() => {
    const now = performance.now()
    if (playing && now - last.current < 250) return // seek a few times a second while playing
    last.current = now
    group.angles.forEach((a, i) => {
      const v = refs.current[i]
      if (!v) return
      const t = groupTime - a.offset
      if (t >= 0 && Math.abs(v.currentTime - t) > 0.05) v.currentTime = t
    })
  }, [groupTime, playing, group])

  return (
    <div className="mc-strip">
      <span className="mc-title">{group.name}</span>
      {group.angles.map((a, i) => {
        const asset = media.find((m) => m.id === a.assetId)
        const sound = typeof group.mainAudio === 'number' ? group.mainAudio === i : (clip.angle ?? 0) === i
        if (asset?.hasVideo === false) {
          return <div key={i} className={`mc-angle mc-audio ${sound ? 'sound' : ''}`} title={sound ? 'The sound for this edit comes from here' : 'Audio-only track'}>{asset.thumb && <img src={asset.thumb} alt="" />}<span>🎙 {a.label}{sound ? ' · sound' : ''}</span></div>
        }
        const live = groupTime - a.offset >= 0 && groupTime - a.offset <= (asset?.duration ?? 0)
        return (
          <button key={i} className={`mc-angle ${(clip.angle ?? 0) === i ? 'on' : ''}`} onClick={() => onSwitch(i)} title={`Cut to ${a.label} (${i + 1})`}>
            <video ref={(el) => { refs.current[i] = el }} src={asset?.url} muted preload="auto" playsInline style={{ opacity: live ? 1 : 0.25 }} />
            <span>{i + 1} · {a.label}{sound && typeof group.mainAudio === 'number' ? ' 🔊' : ''}{group.wideAngle === i ? ' · wide' : ''}</span>
          </button>
        )
      })}
    </div>
  )
}
