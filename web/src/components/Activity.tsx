import { useEffect, useState } from 'react'
import type { Job } from '../../../shared/types'
import { api } from '../api'

export interface Upload { id: string; label: string; size: number; pct: number; stage: 'Uploading' | 'Reading video' | 'Done' | 'Failed'; error?: string; startedAt: number }

const KIND: Record<string, string> = {
  analyze: 'Analyzing', transcribe: 'Transcribing', 'learn-style': 'Studying reference', multicam: 'Syncing multicam',
  prompt: 'Prompt', autoedit: 'Auto edit', clips: 'Auto clips', export: 'Export', import: 'Linking', preview: 'Preview', storage: 'Storage',
}
const mb = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(0.1, n / 1e6).toFixed(1)} MB`)
const ago = (t: number) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s` }

/** Everything the editor is doing with your footage: uploads, analysis, studies, exports. */
export function Activity({ uploads, open, onClose, onDismissUpload, onRunning }: {
  uploads: Upload[]
  open: boolean
  onClose: () => void
  onDismissUpload: (id: string) => void
  onRunning: (n: number) => void
}) {
  const [jobs, setJobs] = useState<Job[]>([])
  const [, tick] = useState(0)

  useEffect(() => {
    let alive = true
    const poll = async () => {
      try {
        const j = await api.jobs()
        if (!alive) return
        setJobs(j)
        onRunning(j.filter((x) => x.status === 'running').length)
      } catch { /* server unreachable: shown by the uploads */ }
      tick((n) => n + 1)
    }
    void poll()
    const iv = setInterval(poll, open ? 1000 : 4000)
    return () => { alive = false; clearInterval(iv) }
  }, [open, onRunning])

  if (!open) return null
  return (
    <div className="activity">
      <div className="activity-head">
        <strong>Activity</strong>
        <button className="icon" onClick={onClose} title="Close">✕</button>
      </div>
      <div className="activity-list">
        {uploads.map((u) => (
          <div key={u.id} className={`act ${u.stage === 'Failed' ? 'err' : u.stage === 'Done' ? 'done' : 'run'}`}>
            <div className="act-top">
              <span className="act-kind">Import</span>
              <span className="act-label" title={u.label}>{u.label}</span>
              {(u.stage === 'Done' || u.stage === 'Failed') && <button className="icon tiny" onClick={() => onDismissUpload(u.id)} title="Clear">✕</button>}
            </div>
            <div className="bar"><div className={u.stage === 'Reading video' ? 'pulse' : ''} style={{ width: `${u.stage === 'Uploading' ? u.pct : 100}%` }} /></div>
            <div className="act-msg">
              {u.stage === 'Uploading' ? `Uploading ${u.pct}% of ${mb(u.size)}` : u.stage === 'Reading video' ? 'Reading the video…' : u.stage === 'Done' ? `Imported · ${mb(u.size)}` : u.error}
              <span className="muted"> · {ago(u.startedAt)}</span>
            </div>
          </div>
        ))}
        {jobs.map((j) => (
          <div key={j.id} className={`act ${j.status === 'error' ? 'err' : j.status === 'done' ? 'done' : 'run'}`}>
            <div className="act-top">
              <span className="act-kind">{KIND[j.kind] ?? j.kind}</span>
              <span className="act-label" title={j.label}>{j.label ?? ''}</span>
            </div>
            <div className="bar"><div style={{ width: `${Math.round(j.progress * 100)}%` }} /></div>
            <div className="act-msg">
              {j.status === 'error' ? j.error : j.status === 'done' ? 'Done' : `${j.message} · ${Math.round(j.progress * 100)}%`}
              {j.startedAt && <span className="muted"> · {ago(j.startedAt)}{j.endedAt ? '' : ' running'}</span>}
            </div>
            {j.status === 'error' && <button className="small ghost" onClick={() => void navigator.clipboard?.writeText(`${j.kind} ${j.label ?? ''}: ${j.error}`)}>Copy error</button>}
          </div>
        ))}
        {!uploads.length && !jobs.length && <p className="hint">Nothing running. Imports, analysis, reference studies and exports show up here.</p>}
      </div>
    </div>
  )
}
