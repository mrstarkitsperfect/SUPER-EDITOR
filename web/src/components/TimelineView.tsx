import { useEffect, useMemo, useRef, useState } from 'react'
import type { ClipItem, Timeline, TimelineItem, Track } from '../../../shared/types'
import { duration, fmt, resolveAudio, resolveClip, ripple, splitAt, type Sources } from '../timeline'
import { moveInV1 } from '../edit'
import { skipInto, speedOf } from '../../../shared/frame'
import { Icon } from './Icon'

export type Tool = 'select' | 'blade'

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
  tool: Tool
  onTool: (t: Tool) => void
  snap: boolean
  onSnap: (on: boolean) => void
  /** Right-click: what was under the mouse, and where. */
  onMenu: (m: { x: number; y: number; time: number; trackId: string; itemId?: string }) => void
  /** Toolbar commands handled by the editor (same as the shortcuts). */
  onCommand: (c: 'split' | 'delete' | 'copy' | 'cut' | 'paste' | 'duplicate' | 'close-gaps') => void
  canPaste: boolean
}

const HEADER_W = 92
const ROW_H: Record<Track['kind'], number> = { video: 34, audio: 40 }

function clipLabel(it: ClipItem, src: Sources) {
  if (it.assetId) return src.media.find((m) => m.id === it.assetId)?.name ?? 'Missing media'
  const g = src.multicams.find((m) => m.id === it.multicamId)
  return `${g?.name ?? 'Multicam'} · ${g?.angles[it.angle ?? 0]?.label ?? 'Cam'}`
}
function clipThumb(it: ClipItem, src: Sources) {
  return resolveClip(it, it.start, src)?.asset.thumb
}

function Waveform({ it, src, width }: { it: Pick<ClipItem, 'assetId' | 'multicamId' | 'angle' | 'srcIn' | 'duration' | 'sound' | 'speed'>; src: Sources; width: number }) {
  const path = useMemo(() => {
    if (width < 4) return ''
    // multicam: whichever file the sound comes from at each moment
    const probe = { ...it, start: 0, type: 'clip', id: '', zoom: 1, volume: 1 } as ClipItem
    const n = Math.max(2, Math.min(400, Math.floor(width / 2)))
    let d = ''
    for (let i = 0; i < n; i++) {
      const r = resolveAudio(probe, (i / n) * it.duration, src)
      const env = r?.asset.analysis?.envelope
      const v = env?.length ? env[Math.max(0, Math.min(env.length - 1, Math.floor(r!.time * 10)))] ?? 0 : 0
      const x = (i / n) * width
      d += `M${x.toFixed(1)} ${(20 - v * 17).toFixed(1)}V${(20 + v * 17).toFixed(1)}`
    }
    return d
  }, [it, src, width])
  return <svg className="wave" width={width} height={40}><path d={path} /></svg>
}

export function TimelineView({ timeline, sources, playhead, selected, onSeek, onSelect, onChange, onDropMedia, tool, onTool, snap, onSnap, onMenu, onCommand, canPaste }: Props) {
  const [pps, setPps] = useState(40) // pixels per second
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [insertAt, setInsertAt] = useState<number | null>(null)
  const [snapLine, setSnapLine] = useState<number | null>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  // keep V1 (the main cut) in view: start scrolled to the bottom of the video tracks
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [timeline.tracks.length])
  const total = Math.max(30, duration(timeline) + 10)
  const width = total * pps
  // zoom range: from "whole edit fits with room to spare" (even a 3-hour podcast) up to frame level
  const fitPps = () => ((scrollRef.current?.clientWidth ?? 1000) - HEADER_W - 40) / Math.max(1, duration(timeline))
  const minPps = Math.max(0.01, Math.min(2, fitPps() * 0.5))
  const MAX_PPS = 300
  const clampPps = (p: number) => Math.max(minPps, Math.min(MAX_PPS, p))
  const clampRef = useRef(clampPps)
  clampRef.current = clampPps
  // slider is logarithmic so the far-out end is as usable as the close-up end
  const toSlider = (p: number) => Math.round((Math.log(p / minPps) / Math.log(MAX_PPS / minPps)) * 1000)
  const fromSlider = (v: number) => minPps * Math.pow(MAX_PPS / minPps, v / 1000)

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

  // keep the playhead on screen: turn the page when it runs off, or when something jumps to it
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const x = playhead * pps, view = el.clientWidth - HEADER_W
    if (x < el.scrollLeft || x > el.scrollLeft + view - 8) el.scrollLeft = Math.max(0, x - view * 0.15)
  }, [playhead]) // eslint-disable-line react-hooks/exhaustive-deps

  // zoom: Ctrl + wheel, + / -, Shift+Z to fit
  const fit = () => setPps(clampPps(fitPps()))
  const fitRef = useRef(fit)
  fitRef.current = fit
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      setPps((p) => clampRef.current(p * (e.deltaY < 0 ? 1.15 : 1 / 1.15)))
    }
    const key = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if ((e.key === '=' || e.key === '+') && !e.ctrlKey && !e.metaKey) setPps((p) => clampRef.current(p * 1.25))
      else if (e.key === '-' && !e.ctrlKey && !e.metaKey) setPps((p) => clampRef.current(p / 1.25))
      else if (e.key === 'Z' && e.shiftKey && !e.ctrlKey && !e.metaKey) fitRef.current()
    }
    el.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('keydown', key)
    return () => { el.removeEventListener('wheel', wheel); window.removeEventListener('keydown', key) }
  }, [])

  /** Snap a time to the playhead or any item edge within ~8px (not the items being moved). */
  const snapTo = (t: number, skip: Set<string>) => {
    if (!snap) return { t, hit: null as number | null }
    const pts = [playhead, 0]
    for (const tr of timeline.tracks) for (const i of tr.items) if (!skip.has(i.id)) pts.push(i.start, i.start + i.duration)
    let best: number | null = null
    for (const p of pts) if (Math.abs(p - t) * pps < 8 && (best == null || Math.abs(p - t) < Math.abs(best - t))) best = p
    return { t: best ?? t, hit: best }
  }

  /** Click or drag on empty timeline: click = move the playhead and clear the selection, drag = box-select. */
  const startBox = (e: React.MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    const inner = innerRef.current!.getBoundingClientRect()
    const x0 = e.clientX - inner.left, y0 = e.clientY - inner.top
    const add = e.shiftKey || e.ctrlKey || e.metaKey
    const base = add ? selected : []
    let dragging = false
    const move = (ev: MouseEvent) => {
      const r = innerRef.current!.getBoundingClientRect()
      const x1 = ev.clientX - r.left, y1 = ev.clientY - r.top
      if (!dragging && Math.abs(x1 - x0) < 4 && Math.abs(y1 - y0) < 4) return
      dragging = true
      setBox({ x0, y0, x1, y1 })
      const L = Math.min(x0, x1) + r.left, R = Math.max(x0, x1) + r.left, T = Math.min(y0, y1) + r.top, B = Math.max(y0, y1) + r.top
      const hit = new Set(base)
      innerRef.current!.querySelectorAll<HTMLElement>('[data-item]').forEach((el) => {
        const b = el.getBoundingClientRect()
        if (b.right > L && b.left < R && b.bottom > T && b.top < B) hit.add(el.dataset.item!)
      })
      onSelect([...hit])
    }
    const up = (ev: MouseEvent) => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up)
      setBox(null)
      if (!dragging) { if (!add) onSelect([]); onSeek(timeFromEvent(ev)) }
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  const startDrag = (e: React.MouseEvent, track: Track, it: TimelineItem, mode: 'move' | 'trim-end' | 'trim-start') => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    if (tool === 'blade' && mode === 'move') {
      // blade: split this item where you clicked (on V1 the sound goes with it)
      const t = snapTo(timeFromEvent(e), new Set()).t
      onChange((d) => { splitAt(d, track.id === 'A1' ? 'V1' : track.id, t) })
      return
    }
    const toggle = e.ctrlKey || e.metaKey
    if (e.shiftKey || toggle) { onSelect(selected.includes(it.id) ? selected.filter((s) => s !== it.id) : [...selected, it.id]); return }
    // keep a multi-selection when grabbing one of its items, so they move together
    const group = selected.includes(it.id) ? selected : [it.id]
    if (!selected.includes(it.id)) onSelect([it.id])
    const x0 = e.clientX
    const y0 = e.clientY
    const orig = { start: it.start, duration: it.duration, srcIn: it.type === 'clip' || it.type === 'audio' ? it.srcIn : 0, sound: it.type === 'clip' ? it.sound : undefined }
    const starts = new Map(timeline.tracks.flatMap((t) => t.items.filter((i) => group.includes(i.id)).map((i) => [i.id, i.start] as const)))
    const groupStart = Math.min(...starts.values())
    const skip = new Set(group)
    let committed = false
    const srcLen = it.type === 'clip' || it.type === 'audio'
      ? (it.assetId ? sources.media.find((m) => m.id === it.assetId)?.duration : sources.multicams.find((m) => m.id === (it as ClipItem).multicamId)?.duration) ?? Infinity
      : Infinity
    const onMain = track.id === 'V1' || track.id === 'A1'
    const move = (ev: MouseEvent) => {
      let dt = (ev.clientX - x0) / pps
      if (!committed && Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - y0) < 3) return
      if (mode === 'move' && onMain) {
        // main cut: drag to reorder, drop between clips
        setInsertAt(Math.max(0, timeFromEvent(ev)))
        committed = true
        return
      }
      if (mode === 'move') {
        const s1 = snapTo(groupStart + dt, skip), s2 = snapTo(groupStart + dt + (it.start - groupStart) + it.duration, skip)
        if (s1.hit != null) { dt = s1.t - groupStart; setSnapLine(s1.hit) } else if (s2.hit != null) { dt = s2.t - (it.start - groupStart) - it.duration - groupStart; setSnapLine(s2.hit) } else setSnapLine(null)
      } else {
        const edge = mode === 'trim-end' ? orig.start + orig.duration + dt : orig.start + dt
        const sn = snapTo(edge, skip)
        if (sn.hit != null) { dt = sn.t - (mode === 'trim-end' ? orig.start + orig.duration : orig.start); setSnapLine(sn.hit) } else setSnapLine(null)
      }
      onChange((d) => {
        const tr = d.tracks.find((t) => t.items.some((i) => i.id === it.id))
        const item = tr?.items.find((i) => i.id === it.id)
        if (!tr || !item) return
        if (mode === 'move') {
          const minStart = Math.min(...starts.values())
          const shift = Math.max(-minStart, dt)
          for (const t of d.tracks) for (const i of t.items) if (starts.has(i.id) && t.id !== 'V1') i.start = Math.round((starts.get(i.id)! + shift) * 1000) / 1000
          // vertical move between tracks of the same kind (single item)
          if (group.length === 1) {
            const rowIdx = rows.findIndex((r) => r.id === tr.id) + Math.round((ev.clientY - y0) / ROW_H[tr.kind])
            const target = rows[rowIdx]
            if (target && target.kind === tr.kind && target.id !== 'V1' && target.id !== 'A1' && target.id !== tr.id && item.type !== 'clip') {
              tr.items = tr.items.filter((i) => i.id !== it.id)
              d.tracks.find((t) => t.id === target.id)!.items.push(item)
            }
          }
        } else if (mode === 'trim-end') {
          let nd = Math.max(0.1, orig.duration + dt)
          if (item.type === 'clip' || item.type === 'audio') nd = Math.min(nd, (srcLen - item.srcIn) / (item.type === 'clip' ? speedOf(item) : 1))
          item.duration = Math.round(nd * 1000) / 1000
          if (tr.id === 'V1') ripple(tr)
        } else if (item.type === 'clip' || item.type === 'audio') {
          const v = item.type === 'clip' ? speedOf(item) : 1
          const shift = Math.max(-orig.srcIn / v, Math.min(orig.duration - 0.1, dt))
          item.srcIn = orig.srcIn
          if (item.type === 'clip') { if (orig.sound) item.sound = { ...orig.sound }; skipInto(item, shift) }
          else item.srcIn = Math.round((orig.srcIn + shift) * 1000) / 1000
          item.duration = Math.round((orig.duration - shift) * 1000) / 1000
          if (tr.id === 'V1') ripple(tr)
          else item.start = orig.start + shift
        } else {
          const shift = Math.max(-orig.start, Math.min(orig.duration - 0.1, dt))
          item.start = Math.round((orig.start + shift) * 1000) / 1000
          item.duration = Math.round((orig.duration - shift) * 1000) / 1000
        }
      }, !committed)
      committed = true
    }
    const up = (ev: MouseEvent) => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up)
      setSnapLine(null)
      if (mode === 'move' && onMain && committed) {
        setInsertAt(null)
        const at = timeFromEvent(ev)
        onChange((d) => moveInV1(d, group.filter((g) => d.tracks.find((t) => t.id === 'V1')?.items.some((i) => i.id === g)), at))
      }
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  const menu = (e: React.MouseEvent, trackId: string, itemId?: string) => {
    e.preventDefault()
    e.stopPropagation()
    if (itemId && !selected.includes(itemId)) onSelect([itemId])
    onMenu({ x: e.clientX, y: e.clientY, time: timeFromEvent(e), trackId, itemId })
  }

  // where a reordered main-cut clip would land
  const insertX = useMemo(() => {
    if (insertAt == null || !v1) return null
    let t = 0
    for (const i of v1.items) { if (t + i.duration / 2 > insertAt) return t; t += i.duration }
    return t
  }, [insertAt, v1])

  const ticks = []
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].find((x) => x * pps >= 70) ?? 3600
  for (let s = 0; s <= total; s += step) ticks.push(s)

  return (
    <div className="timeline">
      <div className="tl-toolbar">
        <span className="timecode">{fmt(playhead)}</span>
        <div className="tl-tools">
          <div className="seg small tool-seg">
            <button className={tool === 'select' ? 'on' : ''} title="Select tool (V): click to select, drag on empty space to box-select, drag clips to move or reorder" onClick={() => onTool('select')}><Icon name="select" /></button>
            <button className={tool === 'blade' ? 'on' : ''} title="Blade tool (B): click a clip to cut it there" onClick={() => onTool('blade')}><Icon name="blade" /></button>
          </div>
          <span className="tl-sep" />
          <button className="ghost tbtn" title="Split at playhead (S)" onClick={() => onCommand('split')}><Icon name="split" /><span>Split</span></button>
          <button className="ghost tbtn" title="Cut (X or Ctrl+X)" disabled={!selected.length} onClick={() => onCommand('cut')}><Icon name="cut" /><span>Cut</span></button>
          <button className="ghost tbtn" title="Copy (Ctrl+C)" disabled={!selected.length} onClick={() => onCommand('copy')}><Icon name="copy" /><span>Copy</span></button>
          <button className="ghost tbtn" title="Paste at the playhead (Ctrl+V)" disabled={!canPaste} onClick={() => onCommand('paste')}><Icon name="paste" /><span>Paste</span></button>
          <button className="ghost tbtn" title="Duplicate (Ctrl+D)" disabled={!selected.length} onClick={() => onCommand('duplicate')}><Icon name="duplicate" /><span>Duplicate</span></button>
          <button className="ghost tbtn" title="Delete (Del). Shift+Del closes the gap" disabled={!selected.length} onClick={() => onCommand('delete')}><Icon name="trash" /><span>Delete</span></button>
          <span className="tl-sep" />
          <button className="ghost tbtn" title="Close the empty space between items" onClick={() => onCommand('close-gaps')}><Icon name="gaps" /><span>Close gaps</span></button>
          <button className={`ghost tbtn ${snap ? 'on' : ''}`} title="Snapping (N): items stick to the playhead and other edges" onClick={() => onSnap(!snap)}><Icon name="magnet" /><span>Snap</span></button>
          <button className="ghost tbtn" title="Add a video track" onClick={() => onChange((d) => { const n = d.tracks.filter((t) => t.kind === 'video').length + 1; d.tracks.push({ id: `V${n}`, kind: 'video', muted: false, hidden: false, items: [] }) })}><Icon name="add-video" /><span>Track</span></button>
          <button className="ghost tbtn" title="Add an audio track" onClick={() => onChange((d) => { const n = d.tracks.filter((t) => t.kind === 'audio').length + 1; d.tracks.push({ id: `A${n}`, kind: 'audio', muted: false, hidden: false, items: [] }) })}><Icon name="add-audio" /><span>Audio</span></button>
        </div>
        <button className="ghost tbtn" title="Fit the whole edit (Shift+Z)" onClick={fit}><Icon name="fit" /><span>Fit</span></button>
        <label className="zoom">
          <span>Zoom</span>
          <input type="range" min={0} max={1000} value={toSlider(pps)} onChange={(e) => setPps(fromSlider(Number(e.target.value)))} />
        </label>
      </div>
      <div className="tl-scroll" ref={scrollRef}>
        <div className={`tl-inner tool-${tool}`} ref={innerRef} style={{ width: width + HEADER_W }}>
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
              onMouseDown={(e) => { if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('tl-lane')) startBox(e) }}
              onContextMenu={(e) => menu(e, tr.id)}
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
                  <div key={`a-${it.id}`} data-item={it.id} className={`tl-item audio-link ${selected.includes(it.id) ? 'sel' : ''}`} style={{ left: it.start * pps, width: it.duration * pps }} onMouseDown={(e) => startDrag(e, tr, it, 'move')} onContextMenu={(e) => menu(e, 'V1', it.id)}>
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
                    <div key={it.id} data-item={it.id} className={`tl-item ${it.type} ${sel ? 'sel' : ''}`} style={style} onMouseDown={(e) => startDrag(e, tr, it, 'move')} onContextMenu={(e) => menu(e, tr.id, it.id)} title={it.type === 'text' ? it.text : undefined}>
                      {it.type === 'clip' && <span className="tl-label">{it.zoom > 1.01 ? '🔍 ' : ''}{clipLabel(it, sources)}</span>}
                      {it.type === 'text' && <span className="tl-label">{it.counter ? '# ' : 'T '}{it.text}</span>}
                      {it.type === 'flash' && <span className="tl-label">Flash</span>}
                      {it.type === 'effect' && <span className="tl-label">fx {it.effect}{it.regions.length > 1 ? ` ×${it.regions.length}` : ''}</span>}
                      {it.type === 'sfx' && <span className="tl-label">♪ {it.sound}{it.volume > 1.2 ? ' (loud)' : ''}</span>}
                      {it.type === 'audio' && <><Waveform it={it} src={sources} width={it.duration * pps} /><span className="tl-label">♫ {sources.media.find((m) => m.id === it.assetId)?.name ?? 'Audio'}{it.duck ? ' · ducks' : ''}</span></>}
                      <div className="handle start" onMouseDown={(e) => startDrag(e, tr, it, 'trim-start')} />
                      <div className="handle end" onMouseDown={(e) => startDrag(e, tr, it, 'trim-end')} />
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
          <div className="playhead" style={{ left: HEADER_W + playhead * pps }} />
          {snapLine != null && <div className="snap-line" style={{ left: HEADER_W + snapLine * pps }} />}
          {insertX != null && <div className="insert-line" style={{ left: HEADER_W + insertX * pps }} />}
          {box && <div className="marquee" style={{ left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) }} />}
        </div>
      </div>
    </div>
  )
}
