import { useEffect, useMemo, useRef, useState } from 'react'
import type { ColorGrade, MediaAsset, MulticamGroup, SyncMethod } from '../../../shared/types'
import { api, waitJob, type ClipEdit, type GroupChange } from '../api'
import { NEUTRAL_GRADE, angleClips, fixFor, fmt, isNeutral, mainAngleOf, playUrl } from '../timeline'
import { ColorFixDefs } from './Preview'
import { follow, gridCols } from './MulticamStrip'
import { SYNC_METHODS } from './MediaBin'

interface Props {
  group: MulticamGroup
  media: MediaAsset[]
  onApply: (r: GroupChange) => void
  onUpdate: (patch: Partial<MulticamGroup>) => void
  onResync: (method: SyncMethod, thorough: boolean) => void
  /** Auto color match every camera to this one. */
  onMatch: (ref: number) => void
  notify: (msg: string, kind?: 'ok' | 'error' | 'info') => void
  onClose: () => void
}

const FRAME = 1 / 30
const isCam = (m?: MediaAsset) => !!m && m.hasVideo !== false
const conf = (c: number) => (c >= 0.7 ? 'good' : c >= 0.4 ? 'ok' : 'bad')

/** The file's sound as a little waveform (from its analysis envelope), so lining files up by eye is easy. */
function Wave({ env }: { env?: number[] }) {
  const pts = useMemo(() => {
    if (!env?.length) return ''
    const n = Math.min(400, env.length), step = env.length / n
    let d = ''
    for (let i = 0; i < n; i++) {
      let m = 0
      for (let k = Math.floor(i * step); k < Math.floor((i + 1) * step); k++) m = Math.max(m, env[k] ?? 0)
      d += `M${i} ${10 - m * 9}V${10 + m * 9}`
    }
    return { d, n }
  }, [env])
  if (!pts) return null
  return <svg className="mce-wave" viewBox={`0 0 ${pts.n} 20`} preserveAspectRatio="none"><path d={pts.d} /></svg>
}

/** Every camera as a lane with its files on the group's timeline: move files between cameras, nudge, remove, add more. */
const SLIDERS: { k: keyof ColorGrade; label: string; min: number; max: number; step: number; show: (v: number) => string }[] = [
  { k: 'exposure', label: 'Exposure', min: -1.5, max: 1.5, step: 0.05, show: (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)}` },
  { k: 'contrast', label: 'Contrast', min: 0.5, max: 1.5, step: 0.01, show: (v) => v.toFixed(2) },
  { k: 'saturation', label: 'Saturation', min: 0, max: 2, step: 0.01, show: (v) => v.toFixed(2) },
  { k: 'temp', label: 'Temperature', min: -1, max: 1, step: 0.02, show: (v) => (Math.abs(v) < 0.01 ? '0' : v > 0 ? `warm ${v.toFixed(2)}` : `cool ${(-v).toFixed(2)}`) },
  { k: 'tint', label: 'Tint', min: -1, max: 1, step: 0.02, show: (v) => (Math.abs(v) < 0.01 ? '0' : v > 0 ? `magenta ${v.toFixed(2)}` : `green ${(-v).toFixed(2)}`) },
]

export function MulticamEditor({ group: saved, media, onApply, onUpdate, onResync, onMatch, notify, onClose }: Props) {
  // color edits show live while a slider moves and save when it's let go
  const [live, setLive] = useState<{ angle?: number; assetId?: string; grade: ColorGrade } | null>(null)
  const [colorFor, setColorFor] = useState<'camera' | 'file'>('camera')
  const [compare, setCompare] = useState(false)
  const g: MulticamGroup = useMemo(() => {
    if (!live) return saved
    if (live.assetId) return { ...saved, fileGrade: { ...saved.fileGrade, [live.assetId]: live.grade } }
    return { ...saved, angles: saved.angles.map((a, i) => (i === live.angle ? { ...a, grade: live.grade } : a)) }
  }, [saved, live])
  const [sel, setSel] = useState<string | null>(null)
  const [drag, setDrag] = useState<{ id: string; dx: number } | null>(null)
  const [adding, setAdding] = useState(false)
  const [pick, setPick] = useState<string[]>([])
  const [method, setMethod] = useState<SyncMethod>(g.syncMethod ?? 'audio')
  const [busy, setBusy] = useState<string | null>(null)
  const laneRef = useRef<HTMLDivElement>(null)
  const rulerRef = useRef<HTMLDivElement>(null)
  // viewer: a playhead on the group's timeline and every camera at that moment
  const [t, setT] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [listen, setListen] = useState<number>(() => (typeof g.mainAudio === 'number' ? g.mainAudio : mainAngleOf(g, media)))
  const media$ = useRef<(HTMLMediaElement | null)[]>([])
  const main = mainAngleOf(g, media)
  const files = useMemo(() => g.angles.flatMap((a, angle) => angleClips(a).map((c) => ({ ...c, angle, asset: media.find((m) => m.id === c.assetId) }))), [g, media])
  const end = Math.max(g.duration, ...files.map((f) => f.offset + (f.asset?.duration ?? 0)), 1)
  const pct = (t: number) => `${(t / end) * 100}%`
  const selected = files.find((f) => f.assetId === sel)
  const outside = media.filter((m) => !files.some((f) => f.assetId === m.id))

  const offOf = (f: { assetId: string; offset: number }) => f.offset + (drag?.id === f.assetId ? drag.dx : 0)
  /** Per camera: the file rolling at viewer time t (with the time inside it), else its nearest file. */
  const view = g.angles.map((_, i) => {
    const mine = files.filter((f) => f.angle === i)
    const live = mine.find((f) => t >= offOf(f) - 0.02 && t < offOf(f) + (f.asset?.duration ?? 0))
    const near = live ?? mine.reduce<typeof mine[number] | undefined>((b, f) => (!b || Math.abs(offOf(f) - t) < Math.abs(offOf(b) - t) ? f : b), undefined)
    return { file: near, time: live ? Math.max(0, t - offOf(live)) : null }
  })
  useEffect(() => {
    view.forEach((v, i) => {
      const el = media$.current[i]
      if (!el) return
      el.muted = i !== listen
      follow(el as HTMLVideoElement, v.time, playing)
    })
  })
  // clock while playing
  useEffect(() => {
    if (!playing) return
    const t0 = performance.now(), from = t
    let raf = 0
    const tick = () => {
      const nt = from + (performance.now() - t0) / 1000
      if (nt >= end) { setT(end); setPlaying(false); return }
      setT(nt)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing])
  useEffect(() => () => media$.current.forEach((el) => el?.pause()), [])
  const seekFrom = (e: React.PointerEvent | React.MouseEvent, el: HTMLElement | null) => {
    const r = el?.getBoundingClientRect()
    if (r) setT(Math.max(0, Math.min(end, ((e.clientX - r.left) / r.width) * end)))
  }
  const scrub = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    const el = e.currentTarget
    setPlaying(false); seekFrom(e, el)
    el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => { const r = el.getBoundingClientRect(); setT(Math.max(0, Math.min(end, ((ev.clientX - r.left) / r.width) * end))) }
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up) }
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up)
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
      if (e.key === ' ') { e.preventDefault(); setPlaying((p) => !p) }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); setPlaying(false); setT((x) => Math.max(0, x - (e.shiftKey ? 1 : FRAME))) }
      else if (e.key === 'ArrowRight') { e.preventDefault(); setPlaying(false); setT((x) => Math.min(end, x + (e.shiftKey ? 1 : FRAME))) }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [end])
  const cols = gridCols(g.angles.length), rows = Math.ceil(g.angles.length / cols)
  const fixes = useMemo(() => files.flatMap((f) => { const x = fixFor(g, f.assetId); return x ? [[f.assetId, x] as [string, NonNullable<typeof x>]] : [] }), [files, g])

  // color panel target: the selected file (or the main camera's first file), its whole camera or just that file
  const ctarget = selected && isCam(selected.asset) ? selected : files.find((f) => f.angle === main && isCam(f.asset)) ?? files.find((f) => isCam(f.asset))
  const cAngle = ctarget?.angle
  const cGrade: ColorGrade = ctarget ? (colorFor === 'file' ? g.fileGrade?.[ctarget.assetId] : g.angles[ctarget.angle]?.grade) ?? NEUTRAL_GRADE : NEUTRAL_GRADE
  const setGrade = (grade: ColorGrade) => {
    if (!ctarget) return
    setLive(colorFor === 'file' ? { assetId: ctarget.assetId, grade } : { angle: ctarget.angle, grade })
  }
  const saveGrade = (grade: ColorGrade) => {
    if (!ctarget) return
    const clean = isNeutral(grade) ? undefined : grade
    if (colorFor === 'file') {
      const fg = { ...saved.fileGrade }
      if (clean) fg[ctarget.assetId] = clean; else delete fg[ctarget.assetId]
      onUpdate({ fileGrade: fg })
    } else onUpdate({ angles: saved.angles.map((a, i) => (i === ctarget.angle ? { ...a, grade: clean } : a)) })
    setLive(null)
  }
  const copyToAll = () => {
    if (cAngle == null) return
    const grade = g.angles[cAngle]?.grade
    onUpdate({ angles: saved.angles.map((a) => (isCam(media.find((m) => m.id === a.assetId)) ? { ...a, grade } : a)) })
    notify(`Copied ${g.angles[cAngle]?.label}'s color to every camera`, 'ok')
  }

  const edit = async (edits: ClipEdit[], label: string) => {
    setBusy(label)
    try { onApply(await api.editMulticamClips(g.id, edits)) } catch (e) { notify((e as Error).message, 'error') } finally { setBusy(null) }
  }
  const nudge = (assetId: string, by: number) => {
    const f = files.find((x) => x.assetId === assetId)
    if (f) void edit([{ op: 'offset', assetId, offset: Math.round((f.offset + by) * 10000) / 10000 }], 'Moving')
  }
  const add = async () => {
    setBusy('Syncing new clips')
    try {
      const { jobId } = await api.addToMulticam(g.id, pick, method)
      const r = await waitJob<GroupChange>(jobId, (_p, m) => setBusy(m))
      onApply(r)
      setPick([]); setAdding(false)
      notify(r.group.syncNotes?.length ? `Added. ${r.group.syncNotes.join(' ')}` : 'Added and synced', 'ok')
    } catch (e) { notify((e as Error).message, 'error') } finally { setBusy(null) }
  }

  // drag a file left/right on its lane to slide it in time
  const onDown = (e: React.PointerEvent, assetId: string) => {
    if (e.button !== 0) return
    setSel(assetId)
    const x0 = e.clientX
    const w = laneRef.current?.getBoundingClientRect().width ?? 1
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    let dx = 0
    const move = (ev: PointerEvent) => { dx = ((ev.clientX - x0) / w) * end; setDrag({ id: assetId, dx }) }
    const up = () => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up)
      setDrag(null)
      const snapped = Math.round(dx / FRAME) * FRAME
      if (Math.abs(snapped) >= FRAME) nudge(assetId, snapped)
    }
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up)
  }

  const ticks = useMemo(() => {
    const step = [10, 30, 60, 120, 300, 600, 900, 1800, 3600].find((s) => end / s <= 12) ?? 3600
    return Array.from({ length: Math.floor(end / step) + 1 }, (_, i) => i * step)
  }, [end])

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-card mc-editor" onClick={(e) => e.stopPropagation()}>
        <div className="mce-head">
          <input className="mce-name" defaultValue={g.name} onBlur={(e) => e.target.value.trim() && e.target.value !== g.name && onUpdate({ name: e.target.value.trim() })} />
          <span className="muted">{g.angles.filter((a) => isCam(media.find((m) => m.id === a.assetId))).length} cameras · {files.length} files · {fmt(g.duration, false)}</span>
          <button className="ghost" onClick={onClose}>Done</button>
        </div>

        <div className="mce-settings">
          <label className="field">
            <span>Main camera</span>
            <select value={main} onChange={(e) => onUpdate({ mainAngle: Number(e.target.value) })}>
              {g.angles.map((a, i) => isCam(media.find((m) => m.id === a.assetId)) && <option key={i} value={i}>{a.label}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Sound for the whole edit</span>
            <div className="row">
              <select value={typeof g.mainAudio === 'number' ? g.mainAudio : -1} onChange={(e) => { const v = Number(e.target.value); onUpdate({ mainAudio: v < 0 ? null : v }) }}>
                <option value={-1}>Follow the camera</option>
                {g.angles.map((a, i) => <option key={i} value={i}>{a.label}</option>)}
              </select>
              <button className="small" disabled={!!busy} onClick={() => void api.bestAudio(g.id).then((grp) => { onApply({ group: grp, shift: 0 }); notify(`Best audio: ${grp.angles[grp.mainAudio ?? 0]?.label}`, 'ok') }).catch((e: Error) => notify(e.message, 'error'))}>Pick best</button>
            </div>
          </label>
          {!!g.audioScores?.length && (
            <div className="mce-scores">
              {g.audioScores.map((s, k) => (
                <span key={s.angle} className={k === 0 ? 'top' : ''} title={`Speech ${s.levelDb ?? '?'} dBFS, ${s.snrDb ?? '?'} dB above the room noise`}>
                  {k === 0 ? '★ ' : ''}{g.angles[s.angle]?.label}: {s.note}
                </span>
              ))}
            </div>
          )}
        </div>

        <ColorFixDefs fixes={fixes} prefix="cfe" />
        <div className="mce-viewer">
          <div className="mce-grid" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)`, width: `min(100%, calc(34vh * ${(cols * 16) / (rows * 9)}))` }}>
            {g.angles.map((a, i) => {
              const v = view[i], asset = v.file?.asset
              const cam = isCam(media.find((m) => m.id === a.assetId))
              return (
                <div key={i} className={'mce-tile' + (v.file && v.file.assetId === sel ? ' on' : '') + (listen === i ? ' listen' : '')} onClick={() => v.file && setSel(v.file.assetId)}>
                  {cam ? <video ref={(el) => { media$.current[i] = el }} src={playUrl(asset)} preload="auto" playsInline style={{ opacity: v.time == null ? 0.2 : 1, filter: !compare && asset && fixes.some(([id]) => id === asset.id) ? `url(#cfe-${asset.id})` : undefined }} />
                    : <><audio ref={(el) => { media$.current[i] = el }} src={playUrl(asset)} preload="auto" />{asset?.thumb && <img src={asset.thumb} alt="" style={{ opacity: v.time == null ? 0.2 : 1 }} />}</>}
                  {v.time == null && <em>Not rolling</em>}
                  <span>{i + 1} · {a.label}{v.time != null && asset ? ` · ${asset.name} ${fmt(v.time, false)}` : ''}</span>
                  <button className={'mce-ear' + (listen === i ? ' on' : '')} title="Listen to this one" onClick={(e) => { e.stopPropagation(); setListen(i) }}>🔊</button>
                </div>
              )
            })}
          </div>
          <div className="mce-transport">
            <button className="tiny" title="Back one frame (←)" onClick={() => { setPlaying(false); setT((x) => Math.max(0, x - FRAME)) }}>◂</button>
            <button className="play small" title="Play / pause (Space)" onClick={() => setPlaying((p) => !p)}>{playing ? '❚❚' : '▶'}</button>
            <button className="tiny" title="Forward one frame (→)" onClick={() => { setPlaying(false); setT((x) => Math.min(end, x + FRAME)) }}>▸</button>
            <code>{fmt(t, true)}</code>
            {selected && <button className="tiny ghost" onClick={() => { setPlaying(false); setT(selected.offset) }}>Go to start of {selected.asset?.name}</button>}
            <span className="muted">Click the ruler or an empty spot on a lane to move the playhead. Drag a file and watch it line up.</span>
          </div>
        </div>

        {ctarget && (
          <div className="mce-color">
            <div className="row between">
              <label className="row"><strong>Color</strong>
                <select value={ctarget.assetId} onChange={(e) => { setSel(e.target.value); setLive(null) }} title="Which camera or file to color">
                  {files.filter((f) => isCam(f.asset)).map((f) => <option key={f.assetId} value={f.assetId}>{g.angles[f.angle]?.label} · {f.asset?.name}</option>)}
                </select>
              </label>
              <div className="seg">
                <button className={colorFor === 'camera' ? 'on' : ''} onClick={() => { setColorFor('camera'); setLive(null) }}>{g.angles[ctarget.angle]?.label} (all its files)</button>
                <button className={colorFor === 'file' ? 'on' : ''} onClick={() => { setColorFor('file'); setLive(null) }}>Only {ctarget.asset?.name}</button>
              </div>
            </div>
            <div className="mce-sliders">
              {SLIDERS.map((s) => (
                <label key={s.k} className="mce-slider" onDoubleClick={() => saveGrade({ ...cGrade, [s.k]: NEUTRAL_GRADE[s.k] })} title="Double-click to reset">
                  <span>{s.label}</span>
                  <input type="range" min={s.min} max={s.max} step={s.step} value={cGrade[s.k]}
                    onChange={(e) => setGrade({ ...cGrade, [s.k]: Number(e.target.value) })}
                    onPointerUp={() => saveGrade(cGrade)} onKeyUp={() => saveGrade(cGrade)} />
                  <em>{s.show(cGrade[s.k])}</em>
                </label>
              ))}
            </div>
            <div className="row wrap">
              <button className="small ghost" onPointerDown={() => setCompare(true)} onPointerUp={() => setCompare(false)} onPointerLeave={() => setCompare(false)} title="Hold to see the original">Hold to compare</button>
              <button className="small ghost" disabled={isNeutral(cGrade)} onClick={() => saveGrade(NEUTRAL_GRADE)}>Reset</button>
              {colorFor === 'camera' && <button className="small ghost" disabled={isNeutral(cGrade)} onClick={copyToAll}>Copy to all cameras</button>}
              <button className="small ghost" onClick={() => onMatch(ctarget.angle)} title="Measure every camera and match its colors to this one (your adjustments stay on top)">Auto-match other cameras to this one</button>
              {g.angles[ctarget.angle]?.color && <span className="muted">Auto-matched{g.colorRef === ctarget.angle ? ' (reference)' : ''}</span>}
            </div>
          </div>
        )}

        <div className="mce-ruler" ref={rulerRef} style={{ marginLeft: 150 }} onPointerDown={scrub}>
          {ticks.map((x) => <span key={x} style={{ left: pct(x) }}>{fmt(x, false)}</span>)}
          <i className="mce-ph" style={{ left: pct(t) }} />
        </div>
        <div className="mce-lanes">
          {g.angles.map((a, i) => {
            const cam = isCam(media.find((m) => m.id === a.assetId))
            return (
              <div key={i} className="mce-lane">
                <div className="mce-lane-head">
                  <button className={'mce-star' + (main === i ? ' on' : '')} disabled={!cam} title={cam ? 'Make this the main camera' : 'Audio only'} onClick={() => onUpdate({ mainAngle: i })}>{cam ? (i < 9 ? i + 1 : '·') : '🎙'}</button>
                  <input defaultValue={a.label} key={a.label} onBlur={(e) => e.target.value.trim() && e.target.value !== a.label && onUpdate({ angles: g.angles.map((x, k) => (k === i ? { ...x, label: e.target.value.trim() } : x)) })} />
                  {typeof g.mainAudio === 'number' && g.mainAudio === i && <span title="Sound for the whole edit">🔊</span>}
                </div>
                <div className="mce-track" ref={i === 0 ? laneRef : undefined} onPointerDown={(e) => { if (e.target === e.currentTarget) scrub(e) }}>
                  <i className="mce-ph" style={{ left: pct(t) }} />
                  {files.filter((f) => f.angle === i).map((f) => {
                    const c = g.clipConfidence?.[f.assetId] ?? g.syncConfidence[i] ?? 1
                    const off = f.offset + (drag?.id === f.assetId ? drag.dx : 0)
                    return (
                      <div key={f.assetId} className={`mce-clip ${conf(c)} ${sel === f.assetId ? 'on' : ''} ${cam ? '' : 'audio'}`}
                        style={{ left: pct(off), width: pct(f.asset?.duration ?? 0) }}
                        title={`${f.asset?.name} · starts ${fmt(off, false)} · sync ${Math.round(c * 100)}%`}
                        onPointerDown={(e) => onDown(e, f.assetId)}>
                        <Wave env={f.asset?.analysis?.envelope} />
                        <span>{f.asset?.name}</span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>

        {selected ? (
          <div className="mce-detail">
            <strong title={selected.asset?.name}>{selected.asset?.name}</strong>
            <span className="muted">starts at</span>
            <div className="angle-ctl">
              <button className="tiny" onClick={() => nudge(selected.assetId, -1)}>−1s</button>
              <button className="tiny" onClick={() => nudge(selected.assetId, -FRAME)}>−1f</button>
              <input type="number" step={0.001} key={selected.offset} defaultValue={selected.offset.toFixed(3)} onBlur={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && Math.abs(v - selected.offset) > 0.0005) void edit([{ op: 'offset', assetId: selected.assetId, offset: v }], 'Moving') }} />
              <button className="tiny" onClick={() => nudge(selected.assetId, FRAME)}>+1f</button>
              <button className="tiny" onClick={() => nudge(selected.assetId, 1)}>+1s</button>
            </div>
            <label className="row">
              <span className="muted">Camera</span>
              <select value={selected.angle} onChange={(e) => void edit([{ op: 'move', assetId: selected.assetId, to: e.target.value === 'new' ? 'new' : Number(e.target.value) }], 'Moving')}>
                {g.angles.map((a, i) => <option key={i} value={i}>{a.label}</option>)}
                <option value="new">New camera</option>
              </select>
            </label>
            <button className="small ghost" onClick={() => { if (window.confirm(`Take ${selected.asset?.name} out of this multicam? The file stays in your media bin.`)) { void edit([{ op: 'remove', assetId: selected.assetId }], 'Removing'); setSel(null) } }}>Remove from multicam</button>
          </div>
        ) : <p className="hint">Click a file to nudge it, move it to another camera, color it, or take it out. Drag a file sideways to slide it in time. Click a number to make that the main camera.</p>}

        {adding && (
          <div className="mce-add">
            <strong>Add clips</strong>
            {outside.length ? (
              <div className="export-list">
                {outside.map((m) => (
                  <label key={m.id} className="check row between">
                    <span><input type="checkbox" checked={pick.includes(m.id)} onChange={() => setPick((s) => (s.includes(m.id) ? s.filter((x) => x !== m.id) : [...s, m.id]))} /> {m.name}</span>
                    <span className="muted">{m.hasVideo === false ? 'audio' : `${m.width}×${m.height}`} · {fmt(m.duration, false)}</span>
                  </label>
                ))}
              </div>
            ) : <p className="hint">Everything in the media bin is already in this multicam. Import or link more files first.</p>}
            <div className="row">
              <select value={method} onChange={(e) => setMethod(e.target.value as SyncMethod)}>{SYNC_METHODS.map((m) => <option key={m.id} value={m.id}>Sync by: {m.label}</option>)}</select>
              <button className="primary small" disabled={!pick.length || !!busy} onClick={() => void add()}>Add and sync {pick.length || ''}</button>
            </div>
            <p className="hint">Each new file is synced against what's already here, then joins its own camera (split files and restarts are recognized) or becomes a new one.</p>
          </div>
        )}

        {!!g.syncNotes?.length && <ul className="sync-notes">{g.syncNotes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
        <div className="mce-foot">
          {busy && <span className="muted"><span className="spinner" />{busy}</span>}
          <button className="ghost" onClick={() => setAdding((x) => !x)}>{adding ? 'Close add' : '+ Add clips'}</button>
          <select value={method} onChange={(e) => setMethod(e.target.value as SyncMethod)}>{SYNC_METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select>
          <button className="ghost" disabled={!!busy} onClick={() => onResync(method, false)}>Re-sync all</button>
          <button className="primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  )
}
