import { useState, type ReactNode } from 'react'
import type { MediaAsset, MulticamGroup } from '../../../shared/types'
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
  onCreateMulticam: (ids: string[]) => void
  onDeleteMulticam: (id: string) => void
  tab: BinTab
  onTab: (t: BinTab) => void
  stylePanel: ReactNode
}

export type BinTab = 'media' | 'styles' | 'sfx'

const drag = (data: object) => (e: React.DragEvent) => e.dataTransfer.setData('application/x-stylecut', JSON.stringify(data))

export function MediaBin(p: Props) {
  const [picked, setPicked] = useState<string[]>([])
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
          <label className="upload">
            <input type="file" accept="video/*,audio/*,.mov,.mkv,.mts,.m2ts,.avi,.wmv,.wav,.mp3,.m4a,.flac" multiple hidden onChange={(e) => { p.onUpload([...(e.target.files ?? [])]); e.target.value = '' }} />
            <strong>Import footage or audio</strong>
            <span>Drop videos, music or recorder tracks here, or click</span>
          </label>
          {p.uploading && (
            <div className="uploading">
              <div className="uploading-row"><span className="uploading-name">{p.uploading.label}</span><span>{p.uploading.stage === 'Uploading' ? `${p.uploading.pct}%` : p.uploading.stage + '…'}</span></div>
              <div className="bar"><div style={{ width: `${p.uploading.stage === 'Uploading' ? p.uploading.pct : 100}%` }} className={p.uploading.stage === 'Uploading' ? '' : 'pulse'} /></div>
            </div>
          )}
          {picked.length >= 2 && (
            <button className="primary block" onClick={() => { p.onCreateMulticam(picked); setPicked([]) }}>
              Make multicam from {picked.length} angles
            </button>
          )}
          {p.multicams.map((g) => (
            <div key={g.id} className="asset multicam" draggable onDragStart={drag({ multicamId: g.id })}>
              <div className="mc-grid">{g.angles.slice(0, 4).map((a) => <img key={a.assetId} src={p.media.find((m) => m.id === a.assetId)?.thumb} alt="" />)}</div>
              <div className="asset-meta">
                <strong>{g.name}</strong>
                <span>{g.angles.length} angles · {fmt(g.duration, false)} · sync {Math.round(Math.min(...g.syncConfidence.slice(1)) * 100)}%</span>
                <div className="row">
                  <button className="small" onClick={() => p.onAppend({ multicamId: g.id })}>Add to timeline</button>
                  <button className="small ghost" onClick={() => p.onDeleteMulticam(g.id)}>Remove</button>
                </div>
              </div>
            </div>
          ))}
          {p.media.map((m) => (
            <div key={m.id} className={`asset ${picked.includes(m.id) ? 'picked' : ''}`} draggable onDragStart={drag({ assetId: m.id })}>
              <div className="thumb" onClick={() => toggle(m.id)} title="Select for multicam">
                <img src={m.thumb} alt="" />
                <span className="dur">{fmt(m.duration, false)}</span>
                <input type="checkbox" checked={picked.includes(m.id)} readOnly />
              </div>
              <div className="asset-meta">
                <strong title={m.name}>{m.name}</strong>
                <span>
                  {m.hasVideo === false ? '♫ Audio' : `${m.width}×${m.height}`}
                  {p.progress[m.id] ? ` · ${p.progress[m.id]}` : m.analysis ? ` · ${m.analysis.silences.length} pauses` : ''}
                  {m.transcript ? ' · transcript' : ''}
                </span>
                <div className="row">
                  <button className="small" onClick={() => p.onAppend({ assetId: m.id })} title={m.hasVideo === false ? 'Put it on an audio track (music bed, lowered under speech)' : 'Add to the end of the timeline'}>{m.hasVideo === false ? 'Add as music' : 'Add'}</button>
                  {p.transcriptionOn && !m.transcript && m.hasAudio && <button className="small ghost" onClick={() => p.onTranscribe(m.id)}>Transcribe</button>}
                  <button className="small ghost" onClick={() => p.onDelete(m.id)}>✕</button>
                </div>
              </div>
            </div>
          ))}
          {!p.media.length && <p className="hint">Tip: select two or more clips of the same moment to build a multicam. Angles sync automatically by audio. Include a separate recorder or mic track and it becomes the sound for the whole edit.</p>}
        </>
      ) : tab === 'styles' ? (
        p.stylePanel
      ) : (
        <div className="sfx-list">
          <p className="hint">Drag a sound onto an audio track, or ask for it in the prompt.</p>
          {p.sfx.map((s) => (
            <div key={s.id} className="sfx" draggable onDragStart={drag({ sfx: s.id })}>
              <button className="icon" onClick={() => void new Audio(s.url).play()}>▶</button>
              <span>{s.label}</span>
              <span className="muted">{s.duration.toFixed(1)}s</span>
            </div>
          ))}
        </div>
      )}
    </aside>
  )
}
