import { useState, type ReactNode } from 'react'
import type { ClipKind, MediaAsset, MulticamGroup, SyncMethod } from '../../../shared/types'
import type { SfxInfo } from '../api'
import { fmt } from '../timeline'

interface Props {
  media: MediaAsset[]
  multicams: MulticamGroup[]
  sfx: SfxInfo[]
  progress: Record<string, string>
  uploading: { label: string; pct: number; stage: string } | null
  transcriptionOn: boolean
  onUpload: (files: File[]) => void
  onAppend: (src: { assetId?: string; multicamId?: string }) => void
  onDelete: (id: string) => void
  onTranscribe: (id: string) => void
  onCreateMulticam: (ids: string[], opts: { method: SyncMethod; thorough: boolean }) => void
  onLink: () => void
  linkFirst: boolean
  onAnalyzeAll: () => void
  onRelink: (id: string) => void
  onTurn: (id: string) => void
  /** Say what a clip is (null = work it out again). */
  onKind: (id: string, kind: ClipKind | null) => void
  onDeleteMulticam: (id: string) => void
  onEditMulticam: (id: string) => void
  onAddToMulticam: (id: string, assetIds: string[], method: SyncMethod) => void
  tab: BinTab
  onTab: (t: BinTab) => void
  stylePanel: ReactNode
}

export const SYNC_METHODS: { id: SyncMethod; label: string; hint: string }[] = [
  { id: 'audio', label: 'Match the sound', hint: 'Best for most shoots. Every angle needs some audio, even a scratch mic.' },
  { id: 'clap', label: 'Clap or slate', hint: 'Someone clapped on camera in the first 3 minutes.' },
  { id: 'timecode', label: 'Timecode / camera clocks', hint: 'Cameras share timecode or have synced clocks. Sound fine-tunes it.' },
  { id: 'start', label: 'Started together', hint: 'All angles were started at the same moment. Nudge by hand after.' },
]

export type BinTab = 'media' | 'styles' | 'sfx'

const drag = (data: object) => (e: React.DragEvent) => e.dataTransfer.setData('application/x-stylecut', JSON.stringify(data))

export function MediaBin(p: Props) {
  const [picked, setPicked] = useState<string[]>([])
  const [method, setMethod] = useState<SyncMethod>('audio')
  const [thorough, setThorough] = useState(false)
  const [addTo, setAddTo] = useState('')
  const tab = p.tab
  const setTab = p.onTab
  const toggle = (id: string) => setPicked((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))

  return (
    <aside
      className="bin"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { if (!e.dataTransfer.files.length) return; e.preventDefault(); p.onUpload([...e.dataTransfer.files]) }}
    >
      <div className="seg">
        <button className={tab === 'media' ? 'on' : ''} onClick={() => setTab('media')}>Media</button>
        <button className={tab === 'styles' ? 'on' : ''} onClick={() => setTab('styles')}>Styles</button>
        <button className={tab === 'sfx' ? 'on' : ''} onClick={() => setTab('sfx')}>Sounds</button>
      </div>
      {tab === 'media' ? (
        <>
          {p.linkFirst && (
            <button className="upload link-first" onClick={p.onLink} title="Use files where they are on your drives. Nothing is copied.">
              <strong>Link from disk</strong>
              <span>Pick a whole folder or single files. Nothing is copied, so no space is used.</span>
            </button>
          )}
          <label className={'upload' + (p.linkFirst ? ' secondary' : '')}>
            <input type="file" accept="video/*,audio/*,image/jpeg,image/png,image/webp,.mov,.mkv,.mts,.m2ts,.avi,.wmv,.wav,.mp3,.m4a,.flac" multiple hidden onChange={(e) => { p.onUpload([...(e.target.files ?? [])]); e.target.value = '' }} />
            <strong>{p.linkFirst ? 'Or copy into the project' : 'Import footage or audio'}</strong>
            <span>Drop files here or click. Copies use space on the project drive.</span>
          </label>
          {!p.linkFirst && <button className="small ghost block" onClick={p.onLink}>Link from disk (no copy)</button>}
          {p.uploading && (
            <div className="uploading">
              <div className="uploading-row"><span className="uploading-name">{p.uploading.label}</span><span>{p.uploading.stage === 'Uploading' ? `${p.uploading.pct}%` : p.uploading.stage + '…'}</span></div>
              <div className="bar"><div style={{ width: `${p.uploading.stage === 'Uploading' ? p.uploading.pct : 100}%` }} className={p.uploading.stage === 'Uploading' ? '' : 'pulse'} /></div>
            </div>
          )}
          {picked.length >= 2 && (
            <div className="mc-create">
              <label className="field">
                <span>Sync by</span>
                <select value={method} onChange={(e) => setMethod(e.target.value as SyncMethod)}>
                  {SYNC_METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </label>
              <p className="hint">{SYNC_METHODS.find((m) => m.id === method)?.hint}</p>
              {method === 'audio' && (
                <label className="check"><input type="checkbox" checked={thorough} onChange={(e) => setThorough(e.target.checked)} /> Thorough (listens to up to 2 hours; slower)</label>
              )}
              <button className="primary block" onClick={() => { p.onCreateMulticam(picked, { method, thorough }); setPicked([]) }}>
                Make multicam from {picked.length} clips
              </button>
              <p className="hint">Several files from one camera (split files, or it was stopped and restarted) are recognized and kept on the same angle. Up to 9 cameras.</p>
            </div>
          )}
          {picked.length >= 1 && p.multicams.length > 0 && (
            <div className="row mc-addto">
              <select value={addTo || p.multicams[0].id} onChange={(e) => setAddTo(e.target.value)}>
                {p.multicams.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
              <button className="small" onClick={() => { p.onAddToMulticam(addTo || p.multicams[0].id, picked, method); setPicked([]) }}>Add {picked.length} to multicam</button>
            </div>
          )}
          {p.multicams.map((g) => (
            <div key={g.id} className="asset multicam" draggable onDragStart={drag({ multicamId: g.id })}>
              <div className={'mc-grid' + (g.angles.length > 4 ? ' nine' : '')}>{g.angles.slice(0, 9).map((a) => <img key={a.assetId} src={p.media.find((m) => m.id === a.assetId)?.thumb} alt="" />)}</div>
              <div className="asset-meta">
                <strong>{g.name}</strong>
                <span>{g.angles.length} angles{g.angles.some((a) => a.more?.length) ? ` · ${g.angles.reduce((s, a) => s + 1 + (a.more?.length ?? 0), 0)} files` : ''} · {fmt(g.duration, false)} · sync {Math.round(Math.min(...g.syncConfidence) * 100)}%</span>
                <div className="row">
                  <button className="small" onClick={() => p.onAppend({ multicamId: g.id })}>Add to timeline</button>
                  <button className="small" onClick={() => p.onEditMulticam(g.id)} title="Cameras, files, main camera, sound">Edit</button>
                  <button className="small ghost" onClick={() => p.onDeleteMulticam(g.id)}>Remove</button>
                </div>
              </div>
            </div>
          ))}
          {[...p.media].sort((a, b) => (a.recordedAt ?? a.createdAt / 1000) - (b.recordedAt ?? b.createdAt / 1000)).map((m) => (
            <div key={m.id} className={`asset ${picked.includes(m.id) ? 'picked' : ''}`} draggable onDragStart={drag({ assetId: m.id })}>
              <div className="thumb" onClick={() => toggle(m.id)} title="Select for multicam">
                <img src={m.thumb} alt="" />
                <span className="dur">{fmt(m.duration, false)}</span>
                <input type="checkbox" checked={picked.includes(m.id)} readOnly />
              </div>
              <div className="asset-meta">
                <strong title={m.name}>{m.name}</strong>
                <span>
                  {m.photo ? 'Photo' : m.hasVideo === false ? '♫ Audio' : `${m.width}×${m.height}`}
                  {p.progress[m.id] ? ` · ${p.progress[m.id]}` : !m.analysis ? ' · in line to be studied' : m.analysis ? ` · ${m.analysis.silences.length} pauses` : ''}
                  {m.transcript ? ' · transcript' : ''}
                </span>
                {m.recordedAt && m.recordedFrom !== 'file' && <span title="When it was filmed">{new Date(m.recordedAt * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}{m.folder ? ` · ${m.folder}` : ''}</span>}
                {m.hasVideo !== false && m.analysis && (
                  <select className={`asset-kind ${m.story?.kind ?? ''}`} value={m.story?.kind ?? ''} title={m.story?.summary || 'What this clip is. Story edits use it; change it if it is wrong.'} onChange={(e) => p.onKind(m.id, (e.target.value || null) as ClipKind | null)}>
                    <option value="">{m.story ? 'Work it out again' : 'Auto'}</option>
                    <option value="confessional">Confessional{m.story?.kind === 'confessional' && m.story.people[0] ? `: ${m.story.people[0]}` : ''}</option>
                    <option value="scene">Scene</option><option value="visual">Just visuals</option><option value="unusable">Don't use</option>
                  </select>
                )}
                {m.srcPath && <span className="tag" title={m.srcPath}>Linked from disk</span>}
                {m.shrunk && <span className="tag warn" title="This is a lighter 720p copy. Relink the original for full-quality exports.">Light copy</span>}
                <div className="row">
                  <button className="small" onClick={() => p.onAppend({ assetId: m.id })} title={m.hasVideo === false ? 'Put it on an audio track (music bed, lowered under speech)' : 'Add to the end of the timeline'}>{m.hasVideo === false ? 'Add as music' : 'Add'}</button>
                  {p.transcriptionOn && !m.transcript && m.hasAudio && <button className="small ghost" onClick={() => p.onTranscribe(m.id)}>Transcribe</button>}
                  {m.hasVideo !== false && !m.photo && <button className="small ghost" onClick={() => p.onTurn(m.id)} title="Filmed sideways? Turn it a quarter to the right. Your file on disk stays as it is.">Turn</button>}
                  {(m.shrunk || m.srcPath) && <button className="small ghost" onClick={() => p.onRelink(m.id)} title="Point this clip at the full-quality file on your drive">Relink</button>}
                  <button className="small ghost" onClick={() => p.onDelete(m.id)} title={m.srcPath ? 'Remove from the project (your file is not deleted)' : 'Remove and delete the copy'}>✕</button>
                </div>
              </div>
            </div>
          ))}
          {p.media.length > 0 && <button className="small ghost block" onClick={p.onAnalyzeAll} title="Run the improved pause, loudness and cut detection on everything in the bin">Re-analyze all media</button>}
          {!p.media.length && <p className="hint">Tip: select two or more clips of the same moment to build a multicam. Angles sync automatically by audio. Include a separate recorder or mic track and it becomes the sound for the whole edit.</p>}
        </>
      ) : tab === 'styles' ? (
        p.stylePanel
      ) : (
        <div className="sfx-list">
          <p className="hint">Drag a sound onto an audio track, or ask for it in the prompt. Point at a name to see when it works.</p>
          {p.sfx.map((s) => (
            <div key={s.id} className="sfx" draggable onDragStart={drag({ sfx: s.id })}>
              <button className="icon" onClick={() => void new Audio(s.url).play()}>▶</button>
              <span title={s.about}>{s.label}</span>
              <span className="muted">{s.duration.toFixed(1)}s</span>
            </div>
          ))}
        </div>
      )}
    </aside>
  )
}
