import { useEffect, useMemo, useRef, useState } from 'react'
import type { ClipItem, Timeline, TimelineItem, Track } from '../../../shared/types'
import { duration, fmt, ripple, type Sources } from '../timeline'

interface Props {
  timeline: Timeline
  sources: Sources
  playhead: number
  selected: string[]
  onSeek: (t: number) => void
  onSelect: (ids: string[]) => void
  /** Mutate a draft of the timeline. `commit` = push an undo step first. */
  onChange: (fn: (draft: Timeline) => void, commit?: boolean) => void
  onDropMedia: (data: { assetId?: string; multicamId?: string; sfx?: string }, trackId: string, time: number) => void
}

const HEADER_W = 92
const ROW_H: Record<Track['kind'], number> = { video: 34, audio: 40 }

function clipLabel(it: ClipItem, src: Sources) {
  if (it.assetId) return src.media.find((m) => m.id === it.assetId)?.name ?? 'Missing media'
  const g = src.multicams.find((m) => m.id === it.multicamId)
  return `${g?.name ?? 'Multicam'} · ${g?.angles[it.angle ?? 0]?.label ?? 'Cam'}`
}
function clipThumb(it: ClipItem, src: Sources) {
  const aid = it.assetId ?? src.multicams.find((m) => m.id === it.multicamId)?.angles[it.angle ?? 0]?.assetId
  return src.media.find((m) => m.id === aid)?.thumb
}

function Waveform({ it, src, width }: { it: Pick<ClipItem, 'assetId' | 'multicamId' | 'angle' | 'srcIn' | 'duration'>; src: Sources; width: number }) {
  const path = useMemo(() => {
    const g = it.multicamId ? src.multicams.find((m) => m.id === it.multicamId) : undefined
    // the sound comes from the group's main-audio angle when one is picked
    const ang = g?.angles[typeof g.mainAudio === 'number' ? g.mainAudio : (it.angle ?? 0)]
    const asset = src.media.find((m) => m.id === (it.assetId ?? ang?.assetId))
    const env = asset?.analysis?.envelope
    if (!env?.length || width < 4) return ''
    const shift = ang?.offset ?? 0
    const n = Math.max(2, Math.min(400, Math.floor(width / 2)))
    let d = ''
    for (let i = 0; i < n; i++) {
      const t = it.srcIn - shift + (i / n) * it.duration
      const v = env[Math.max(0, Math.min(env.length - 1, Math.floor(t * 10)))] ?? 0
      const x = (i / n) * width
      d += `M${x.toFixed(1)} ${(20 - v * 17).toFixed(1)}V${(20 + v * 17).toFixed(1)}`
    }
    return d
  }, [it, src, width])
  return <svg className="wave" width={width} height={40}><path d={path} /></svg>
}

export function TimelineView({ timeline, sources, playhead, selected, onSeek, onSelect, onChange, onDropMedia }: Props) {
  const [pps, setPps] = useState(40) // pixels per second
  const scrollRef = useRef<HTMLDivElement>(null)
  // keep V1 (the main cut) in view: start scrolled to the bottom of the video tracks
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [timeline.tracks.length])
  const total = Math.max(30, duration(timeline) + 10)
  const width = total * pps

  const rows = useMemo(() => {
    const vids = timeline.tracks.filter((t) => t.kind === 'video').sort((a, b) => Number(b.id.slice(1)) - Number(a.id.slice(1)))
    const auds = timeline.tracks.filter((t) => t.kind === 'audio').sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
    return [...vids, ...auds]
  }, [timeline.tracks])

  const v1 = timeline.tracks.find((t) => t.id === 'V1')

  const timeFromEvent = (e: { clientX: number }) => {
    const el = scrollRef.current!
    const r = el.getBoundingClientRect()
    return Math.max(0, (e.clientX - r.left + el.scrollLeft - HEADER_W) / pps)
  }

  const scrub = (e: React.MouseEvent) => {
    e.preventDefault()
    onSeek(timeFromEvent(e))
    const move = (ev: MouseEvent) => onSeek(timeFromEvent(ev))
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  const startDrag = (e: React.MouseEvent, track: Track, it: TimelineItem, mode: 'move' | 'trim-end' | 'trim-start') => {
    e.stopPropagation()
    e.preventDefault()
    const multi = e.shiftKey || e.metaKey
    onSelect(multi ? (selected.includes(it.id) ? selected.filter((s) => s !== it.id) : [...selected, it.id]) : [it.id])
    if (multi) return
    if (mode === 'move' && track.id === 'V1') return // main cut is ripple-locked; reorder by trimming / splitting
    const x0 = e.clientX
    const y0 = e.clientY
    const orig = { start: it.start, duration: it.duration, srcIn: it.type === 'clip' || it.type === 'audio' ? it.srcIn : 0 }
    let committed = false
    const srcLen = it.type === 'clip' || it.type === 'audio'
      ? (it.assetId ? sources.media.find((m) => m.id === it.assetId)?.duration : sources.multicams.find((m) => m.id === (it as ClipItem).multicamId)?.duration) ?? Infinity
      : Infinity
    const move = (ev: MouseEvent) => {
      const dt = (ev.clientX - x0) / pps
      if (!committed && Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - y0) < 3) return
      onChange((d) => {
        const tr = d.tracks.find((t) => t.items.some((i) => i.id === it.id))
        const item = tr?.items.find((i) => i.id === it.id)
        if (!tr || !item) return
        if (mode === 'move') {
          item.start = Math.max(0, Math.round((orig.start + dt) * 100) / 100)
          // vertical move between tracks of the same kind
          const rowIdx = rows.findIndex((r) => r.id === tr.id) + Math.round((ev.clientY - y0) / ROW_H[tr.kind])
          const target = rows[rowIdx]
          if (target && target.kind === tr.kind && target.id !== 'V1' && target.id !== tr.id && (item.type !== 'clip')) {
            tr.items = tr.items.filter((i) => i.id !== it.id)
            d.tracks.find((t) => t.id === target.id)!.items.push(item)
          }
        } else if (mode === 'trim-end') {
          let nd = Math.max(0.1, orig.duration + dt)
          if (item.type === 'clip' || item.type === 'audio') nd = Math.min(nd, srcLen - item.srcIn)
          item.duration = Math.round(nd * 1000) / 1000
          if (tr.id === 'V1') ripple(tr)
        } else if (item.type === 'clip' || item.type === 'audio') {
          const shift = Math.max(-orig.srcIn, Math.min(orig.duration - 0.1, dt))
          item.srcIn = Math.round((orig.srcIn + shift) * 1000) / 1000
          item.duration = Math.round((orig.duration - shift) * 1000) / 1000
          if (tr.id === 'V1') ripple(tr)
          else item.start = orig.start + shift
        }
      }, !committed)
      committed = true
    }
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  const ticks = []
  const step = pps > 80 ? 1 : pps > 30 ? 2 : pps > 12 ? 5 : 10
  for (let s = 0; s <= total; s += step) ticks.push(s)

  return (
    <div className="timeline">
      <div className="tl-toolbar">
        <span className="timecode">{fmt(playhead)}</span>
        <div className="tl-tools">
          <button className="ghost" title="Split at playhead (S)" onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 's' }))}>✂ Split</button>
          <button className="ghost" title="Delete selected (Del)" disabled={!selected.length} onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }))}>Delete</button>
          <button className="ghost" title="Add a video track" onClick={() => onChange((d) => { const n = d.tracks.filter((t) => t.kind === 'video').length + 1; d.tracks.push({ id: `V${n}`, kind: 'video', muted: false, hidden: false, items: [] }) })}>+ V</button>
          <button className="ghost" title="Add an audio track" onClick={() => onChange((d) => { const n = d.tracks.filter((t) => t.kind === 'audio').length + 1; d.tracks.push({ id: `A${n}`, kind: 'audio', muted: false, hidden: false, items: [] }) })}>+ A</button>
        </div>
        <label className="zoom">
          <span>Zoom</span>
          <input type="range" min={6} max={200} value={pps} onChange={(e) => setPps(Number(e.target.value))} />
        </label>
      </div>
      <div className="tl-scroll" ref={scrollRef}>
        <div className="tl-inner" style={{ width: width + HEADER_W }}>
          <div className="tl-ruler" onMouseDown={scrub} style={{ paddingLeft: HEADER_W }}>
            {ticks.map((s) => (
              <span key={s} className="tick" style={{ left: HEADER_W + s * pps }}>{fmt(s, false)}</span>
            ))}
          </div>
          {rows.map((tr) => (
            <div
              key={tr.id}
              className={`tl-row ${tr.kind}`}
              style={{ height: ROW_H[tr.kind] }}
              onMouseDown={(e) => { if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('tl-lane')) { onSelect([]); scrub(e) } }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                const raw = e.dataTransfer.getData('application/x-stylecut')
                if (raw) onDropMedia(JSON.parse(raw), tr.id, timeFromEvent(e))
              }}
            >
              <div className="tl-head" style={{ width: HEADER_W }}>
                <span className={`track-id ${tr.kind}`}>{tr.id}</span>
                {tr.kind === 'video' ? (
                  <button className={`icon ${tr.hidden ? 'off' : ''}`} title={tr.hidden ? 'Show track' : 'Hide track'} onClick={() => onChange((d) => { const t = d.tracks.find((x) => x.id === tr.id)!; t.hidden = !t.hidden })}>👁</button>
                ) : (
                  <button className={`icon ${tr.muted ? 'off' : ''}`} title={tr.muted ? 'Unmute' : 'Mute'} onClick={() => onChange((d) => { const t = d.tracks.find((x) => x.id === tr.id)!; t.muted = !t.muted })}>M</button>
                )}
              </div>
              <div className="tl-lane">
                {/* A1 mirrors the main cut's audio */}
                {tr.id === 'A1' && v1?.items.map((it) => it.type === 'clip' && (
                  <div key={`a-${it.id}`} className={`tl-item audio-link ${selected.includes(it.id) ? 'sel' : ''}`} style={{ left: it.start * pps, width: it.duration * pps }} onMouseDown={(e) => startDrag(e, v1, it, 'move')}>
                    <Waveform it={it} src={sources} width={it.duration * pps} />
                  </div>
                ))}
                {tr.items.map((it) => {
                  const sel = selected.includes(it.id)
                  const style: React.CSSProperties = { left: it.start * pps, width: Math.max(3, it.duration * pps) }
                  if (it.type === 'clip') {
                    const th = clipThumb(it, sources)
                    style.backgroundImage = th ? `url(${th})` : undefined
                  }
                  return (
                    <div key={it.id} className={`tl-item ${it.type} ${sel ? 'sel' : ''}`} style={style} onMouseDown={(e) => startDrag(e, tr, it, 'move')} title={it.type === 'text' ? it.text : undefined}>
                      {it.type === 'clip' && <span className="tl-label">{it.zoom > 1.01 ? '🔍 ' : ''}{clipLabel(it, sources)}</span>}
                      {it.type === 'text' && <span className="tl-label">{it.counter ? '# ' : 'T '}{it.text}</span>}
                      {it.type === 'flash' && <span className="tl-label">Flash</span>}
                      {it.type === 'effect' && <span className="tl-label">fx {it.effect}{it.regions.length > 1 ? ` ×${it.regions.length}` : ''}</span>}
                      {it.type === 'sfx' && <span className="tl-label">♪ {it.sound}{it.volume > 1.2 ? ' (loud)' : ''}</span>}
                      {it.type === 'audio' && <><Waveform it={it} src={sources} width={it.duration * pps} /><span className="tl-label">♫ {sources.media.find((m) => m.id === it.assetId)?.name ?? 'Audio'}{it.duck ? ' · ducks' : ''}</span></>}
                      {(it.type === 'clip' || it.type === 'audio') && <div className="handle start" onMouseDown={(e) => startDrag(e, tr, it, 'trim-start')} />}
                      <div className="handle end" onMouseDown={(e) => startDrag(e, tr, it, 'trim-end')} />
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
          <div className="playhead" style={{ left: HEADER_W + playhead * pps }} />
        </div>
      </div>
    </div>
  )
}
