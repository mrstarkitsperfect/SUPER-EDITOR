import { useMemo, useRef, useState } from 'react'
import type { MediaAsset, MulticamGroup, SyncMethod } from '../../../shared/types'
import { api, waitJob, type ClipEdit, type GroupChange } from '../api'
import { angleClips, fmt, mainAngleOf } from '../timeline'
import { SYNC_METHODS } from './MediaBin'

interface Props {
  group: MulticamGroup
  media: MediaAsset[]
  onApply: (r: GroupChange) => void
  onUpdate: (patch: Partial<MulticamGroup>) => void
  onResync: (method: SyncMethod, thorough: boolean) => void
  notify: (msg: string, kind?: 'ok' | 'error' | 'info') => void
  onClose: () => void
}

const FRAME = 1 / 30
const isCam = (m?: MediaAsset) => !!m && m.hasVideo !== false
const conf = (c: number) => (c >= 0.7 ? 'good' : c >= 0.4 ? 'ok' : 'bad')

/** Every camera as a lane with its files on the group's timeline: move files between cameras, nudge, remove, add more. */
export function MulticamEditor({ group: g, media, onApply, onUpdate, onResync, notify, onClose }: Props) {
  const [sel, setSel] = useState<string | null>(null)
  const [drag, setDrag] = useState<{ id: string; dx: number } | null>(null)
  const [adding, setAdding] = useState(false)
  const [pick, setPick] = useState<string[]>([])
  const [method, setMethod] = useState<SyncMethod>(g.syncMethod ?? 'audio')
  const [busy, setBusy] = useState<string | null>(null)
  const laneRef = useRef<HTMLDivElement>(null)
  const main = mainAngleOf(g, media)
  const files = useMemo(() => g.angles.flatMap((a, angle) => angleClips(a).map((c) => ({ ...c, angle, asset: media.find((m) => m.id === c.assetId) }))), [g, media])
  const end = Math.max(g.duration, ...files.map((f) => f.offset + (f.asset?.duration ?? 0)), 1)
  const pct = (t: number) => `${(t / end) * 100}%`
  const selected = files.find((f) => f.assetId === sel)
  const outside = media.filter((m) => !files.some((f) => f.assetId === m.id))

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

        <div className="mce-ruler" style={{ marginLeft: 150 }}>
          {ticks.map((t) => <span key={t} style={{ left: pct(t) }}>{fmt(t, false)}</span>)}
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
                <div className="mce-track" ref={i === 0 ? laneRef : undefined}>
                  {files.filter((f) => f.angle === i).map((f) => {
                    const c = g.clipConfidence?.[f.assetId] ?? g.syncConfidence[i] ?? 1
                    const off = f.offset + (drag?.id === f.assetId ? drag.dx : 0)
                    return (
                      <div key={f.assetId} className={`mce-clip ${conf(c)} ${sel === f.assetId ? 'on' : ''} ${cam ? '' : 'audio'}`}
                        style={{ left: pct(off), width: pct(f.asset?.duration ?? 0) }}
                        title={`${f.asset?.name} · starts ${fmt(off, false)} · sync ${Math.round(c * 100)}%`}
                        onPointerDown={(e) => onDown(e, f.assetId)}>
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
        ) : <p className="hint">Click a file to nudge it, move it to another camera, or take it out. Drag a file sideways to slide it in time. Click a number to make that the main camera.</p>}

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
