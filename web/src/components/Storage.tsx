import { useCallback, useEffect, useState } from 'react'
import type { FsEntry, StorageReport } from '../../../shared/types'
import { api, waitJob } from '../api'
import { Icon } from './Icon'

export const bytes = (b: number) =>
  b >= 1e12 ? `${(b / 1e12).toFixed(2)} TB` : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(0, Math.round(b / 1e3))} KB`

/** Browse this computer's drives and pick media files (or a folder). Nothing is uploaded. */
export function FileBrowser({ mode, title, onPick, onClose }: { mode: 'files' | 'folder'; title: string; onPick: (paths: string[]) => void; onClose: () => void }) {
  const [dir, setDir] = useState<{ path: string | null; parent: string | null; entries: FsEntry[] } | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [err, setErr] = useState<string | null>(null)
  const open = useCallback(async (p?: string) => {
    try { setDir(await api.browse(p)); setErr(null); return true } catch (e) { setErr((e as Error).message); return false }
  }, [])
  useEffect(() => {
    let last: string | undefined
    try { last = localStorage.getItem('choppa.lastFolder') ?? undefined } catch { /* private mode */ }
    void open(last).then((ok) => { if (!ok && last) void open() })
  }, [open])
  useEffect(() => {
    if (dir?.path) try { localStorage.setItem('choppa.lastFolder', dir.path) } catch { /* private mode */ }
  }, [dir?.path])
  const files = dir?.entries.filter((e) => !e.dir) ?? []
  const toggle = (p: string) => setPicked((s) => (s.includes(p) ? s.filter((x) => x !== p) : [...s, p]))
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-card file-browser" onClick={(e) => e.stopPropagation()}>
        <h3>{title}</h3>
        <div className="fb-path">
          <button className="small" onClick={() => void open(dir?.parent ?? undefined)} disabled={!dir?.path}>↑ Up</button>
          <button className="small ghost" onClick={() => void open()}>Drives</button>
          <code title={dir?.path ?? ''}>{dir?.path ?? 'This computer'}</code>
        </div>
        {err && <p className="error-text">{err}</p>}
        <div className="fb-list">
          {dir?.entries.map((e) => (
            <button key={e.path} className={'fb-row' + (picked.includes(e.path) ? ' on' : '')} onDoubleClick={() => e.dir && void open(e.path)} onClick={() => (e.dir ? void open(e.path) : toggle(e.path))}>
              <span className="fb-icon">{e.dir ? '📁' : /\.(wav|mp3|m4a|aac|flac|ogg|opus|wma|aif|aiff)$/i.test(e.name) ? '🎵' : '🎬'}</span>
              <span className="fb-name">{e.name}</span>
              {!e.dir && <span className="muted">{bytes(e.bytes ?? 0)}</span>}
            </button>
          ))}
          {dir && !dir.entries.length && <p className="hint">No folders or media files here.</p>}
        </div>
        <div className="fb-foot">
          {mode === 'files' ? (
            <>
              {files.length > 1 && <button className="small ghost" onClick={() => setPicked((s) => (files.every((f) => s.includes(f.path)) ? s.filter((x) => !files.some((f) => f.path === x)) : [...new Set([...s, ...files.map((f) => f.path)])]))}>Select all here</button>}
              <span className="muted">{picked.length ? `${picked.length} picked` : 'Pick files, or take the whole folder'}</span>
              <button className="ghost" onClick={onClose}>Cancel</button>
              {dir?.path && !picked.length && !/^([A-Z]:)?[\\/]?$/i.test(dir.path) && dir.entries.length > 0 && <button className="primary" onClick={() => onPick([dir.path!])} title="Every video and song in this folder and the folders inside it">Use this whole folder</button>}
              {picked.length > 0 && <button className="primary" onClick={() => onPick(picked)}>Use in place</button>}
            </>
          ) : (
            <>
              <span className="muted">Open the folder you want, then choose it.</span>
              <button className="ghost" onClick={onClose}>Cancel</button>
              <button className="primary" disabled={!dir?.path} onClick={() => dir?.path && onPick([dir.path])}>Use this folder</button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/** What the project folder holds and ways to free space without losing the project. */
export function StoragePanel({ onClose, onChanged, notify }: { onClose: () => void; onChanged: () => void; notify: (m: string, k?: 'ok' | 'error' | 'info') => void }) {
  const [r, setR] = useState<StorageReport | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [pick, setPick] = useState<string[]>([])
  const [moveOpen, setMoveOpen] = useState(false)
  const load = useCallback(async () => { try { setR(await api.storage()) } catch (e) { notify((e as Error).message, 'error') } }, [notify])
  useEffect(() => { void load() }, [load])

  const act = async (label: string, fn: () => Promise<string>) => {
    setBusy(label)
    try { notify(await fn(), 'ok'); onChanged() } catch (e) { notify((e as Error).message, 'error') } finally { setBusy(null); void load() }
  }
  if (!r) return <div className="modal" onClick={onClose}><div className="modal-card storage" onClick={(e) => e.stopPropagation()}><p>Measuring…</p></div></div>
  const total = r.imported + r.exports + r.cache + r.thumbs
  const bar = [
    { k: 'Imported footage', v: r.imported, c: 'var(--video)' },
    { k: 'Exports', v: r.exports, c: 'var(--accent)' },
    { k: 'Cache', v: r.cache, c: 'var(--sfx)' },
    { k: 'Thumbnails & previews', v: r.thumbs, c: 'var(--muted)' },
  ]
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-card storage" onClick={(e) => e.stopPropagation()}>
        <div className="storage-head">
          <h3><Icon name="storage" size={18} /> Storage</h3>
          <span className="muted">{bytes(total)} in the project folder{r.free != null ? ` · ${bytes(r.free)} free on that drive` : ''}</span>
        </div>
        <div className="usage-bar">{bar.map((b) => <i key={b.k} style={{ flexGrow: Math.max(b.v, total * 0.004), background: b.c }} title={`${b.k}: ${bytes(b.v)}`} />)}</div>
        <div className="usage-legend">{bar.map((b) => <span key={b.k}><i style={{ background: b.c }} />{b.k} <strong>{bytes(b.v)}</strong></span>)}</div>
        {r.linked > 0 && <p className="hint">Plus {bytes(r.linked)} of footage used in place from your drives (not copied).{r.linkedMissing ? ` ${r.linkedMissing} linked file(s) can't be found: reconnect the drive.` : ''}</p>}

        <section>
          <h4>Stop copying footage</h4>
          <p className="hint">Use <strong>Link from disk</strong> in the media bin. Files stay where they are and the project just points at them, so importing a 50 GB shoot uses no extra space. Keep the drive plugged in while editing and exporting.</p>
          <label className="check"><input type="checkbox" checked={r.settings.linkByDefault} onChange={(e) => void api.storageSettings({ linkByDefault: e.target.checked }).then(load)} /> Make "Link from disk" the main import button</label>
        </section>

        <section>
          <h4>Cache</h4>
          <div className="row between">
            <span className="hint">Temporary render files and leftover downloads: {bytes(r.cache)}. Safe to clear any time.</span>
            <button className="small" disabled={!!busy || r.cache === 0} onClick={() => void act('cache', async () => `Freed ${bytes((await api.clearCache()).freed)}`)}>Clear cache</button>
          </div>
          <label className="check"><input type="checkbox" checked={r.settings.clearCacheAfterExport} onChange={(e) => void api.storageSettings({ clearCacheAfterExport: e.target.checked }).then(load)} /> Clear the cache after every export</label>
        </section>

        <section>
          <h4>Exports ({r.exportFiles.length})</h4>
          {r.exportFiles.length ? (
            <div className="export-list">
              {r.exportFiles.slice(0, 30).map((f) => (
                <div key={f.name} className="row between">
                  <a href={f.url} download={f.name} title="Download">{f.name.replace(/^stark-choppa-/, '').replace(/\.mp4$/, '')}</a>
                  <span className="muted">{bytes(f.bytes)}</span>
                  <button className="small ghost" disabled={!!busy} onClick={() => void act('export', async () => `Deleted, freed ${bytes((await api.deleteExport(f.name)).freed)}`)}>Delete</button>
                </div>
              ))}
            </div>
          ) : <p className="hint">No exports yet.</p>}
          {r.exportFiles.length > 1 && (
            <button className="small ghost" disabled={!!busy} onClick={() => void act('exports', async () => {
              let freed = 0
              for (const f of r.exportFiles.slice(1)) freed += (await api.deleteExport(f.name)).freed
              return `Kept the newest export, freed ${bytes(freed)}`
            })}>Delete all but the newest</button>
          )}
        </section>

        <section>
          <h4>Free space but keep the project</h4>
          {r.shrinkable.length ? (
            <>
              <p className="hint">Pick imported footage, then either move it to another drive (it stays full quality and linked) or shrink it to a light 720p copy (5 to 15 times smaller; the project keeps working, exports use the lighter copy until you relink the original).</p>
              <div className="export-list">
                {r.shrinkable.map((m) => (
                  <label key={m.id} className="check row between">
                    <span><input type="checkbox" checked={pick.includes(m.id)} onChange={() => setPick((s) => (s.includes(m.id) ? s.filter((x) => x !== m.id) : [...s, m.id]))} /> {m.name}</span>
                    <span className="muted">{bytes(m.bytes)}</span>
                  </label>
                ))}
              </div>
              <div className="row">
                <button className="small ghost" onClick={() => setPick((s) => (s.length === r.shrinkable.length ? [] : r.shrinkable.map((m) => m.id)))}>{pick.length === r.shrinkable.length ? 'Pick none' : 'Pick all'}</button>
                <button className="small" disabled={!pick.length || !!busy} onClick={() => setMoveOpen(true)}>Move to another drive…</button>
                <button className="small" disabled={!pick.length || !!busy} onClick={() => {
                  if (!window.confirm(`Shrink ${pick.length} file(s)? The originals in the project folder are replaced by lighter copies. Keep a backup of your camera files if you want full-quality exports later.`)) return
                  void act('shrink', async () => { const { jobId } = await api.shrink(pick); const res = await waitJob<{ freed: number }>(jobId, (_p, m) => setBusy(m)); setPick([]); return `Shrunk. Freed ${bytes(res.freed)}` })
                }}>Shrink</button>
              </div>
            </>
          ) : <p className="hint">Nothing big left to shrink: your footage is linked or already light.</p>}
        </section>
        {busy && <p className="muted"><span className="spinner" /> {busy === 'cache' ? 'Clearing…' : busy}</p>}
        <div className="row end"><button className="primary" onClick={onClose}>Done</button></div>
      </div>
      {moveOpen && (
        <FileBrowser mode="folder" title="Move footage to…" onClose={() => setMoveOpen(false)} onPick={([folder]) => {
          setMoveOpen(false)
          void act('move', async () => { const { jobId } = await api.moveMedia(pick, folder); const res = await waitJob<{ freed: number }>(jobId, (_p, m) => setBusy(m)); setPick([]); return `Moved and linked. Freed ${bytes(res.freed)} on the project drive` })
        }} />
      )}
    </div>
  )
}
