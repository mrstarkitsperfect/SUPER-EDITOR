import { useEffect, useRef, useState } from 'react'
import type { Preset } from '../../../shared/types'
import { api, isVideoFile, isVideoLink, waitJob } from '../api'
import { Breakdown } from './Breakdown'

interface Props {
  presets: Preset[]
  aiOn: boolean
  copiedId: string | null
  /** A link or file pasted/dropped elsewhere that should be learned right away. */
  incoming: { url?: string; file?: File; n: number } | null
  onApply: (presetId: string) => void
  onCopy: (presetId: string) => void
  onAutoEdit: (presetId: string) => void
  onChanged: () => Promise<void> | void
  notify: (msg: string, kind?: 'error' | 'ok' | 'info') => void
}

const TYPES = ['podcast', 'vlog', 'gaming', 'tutorial', 'talking-head short', 'product ad', 'music video', 'sports', 'comedy skit']

/** Reference videos in the editor: learn a style from a link or file, then apply, copy/paste, or keep it as a preset. */
export function StylePanel({ presets, aiOn, copiedId, incoming, onApply, onCopy, onAutoEdit, onChanged, notify }: Props) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [fresh, setFresh] = useState<Preset | null>(null)
  const [over, setOver] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const learn = async (src: { url?: string; file?: File }) => {
    if (busy) return
    setBusy('Starting')
    try {
      const { jobId } = await api.learnStyle(src, (f) => setBusy(f < 1 ? `Uploading ${Math.round(f * 100)}%` : 'Reading video'))
      const preset = await waitJob<Preset>(jobId, (_p, m) => setBusy(m))
      await onChanged()
      setFresh(preset)
      setUrl('')
      notify(`Learned the style of "${preset.name}"`, 'ok')
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }

  useEffect(() => {
    if (incoming && (incoming.url || incoming.file)) void learn(incoming)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incoming?.n])

  const saveFresh = async () => {
    if (!fresh) return
    await api.updatePreset(fresh.id, { name: fresh.name, videoType: fresh.videoType, creator: fresh.creator })
    await onChanged()
    notify(`Saved "${fresh.name}" as a preset`, 'ok')
    setFresh(null)
  }
  const discardFresh = async () => {
    if (!fresh) return
    await api.deletePreset(fresh.id)
    await onChanged()
    setFresh(null)
  }

  const sorted = [...presets].filter((p) => p.id !== fresh?.id && p.source.kind !== 'builtin').sort((a, b) => b.createdAt - a.createdAt)
  const trending = presets.filter((p) => p.source.kind === 'builtin')

  return (
    <div className="style-panel">
      <div
        className={`ref-drop ${over ? 'over' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true) }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault(); e.stopPropagation(); setOver(false)
          const f = [...e.dataTransfer.files].find(isVideoFile)
          const text = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')
          if (f) void learn({ file: f })
          else if (isVideoLink(text)) void learn({ url: text.trim() })
        }}
      >
        <strong>Copy a style from any video</strong>
        <span>Paste a TikTok / YouTube / Instagram link, or drop a video here</span>
        <form className="ref-row" onSubmit={(e) => { e.preventDefault(); if (isVideoLink(url)) void learn({ url: url.trim() }) }}>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" disabled={!!busy} />
          <button className="primary" disabled={!!busy || !isVideoLink(url)}>Learn</button>
        </form>
        <button className="small ghost" onClick={() => fileRef.current?.click()} disabled={!!busy}>or choose a file…</button>
        <input ref={fileRef} type="file" accept="video/*,.mov,.mkv" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void learn({ file: f }); e.target.value = '' }} />
        {busy && <div className="ref-busy"><span className="spinner" />{busy}</div>}
        {!aiOn && !busy && <p className="hint">Without the Claude key, styles are measured (cut pace, pauses, zooms, color, format) but not described.</p>}
      </div>

      {fresh && (
        <div className="style-card fresh">
          <div className="sc-top">
            {fresh.thumb && <img src={fresh.thumb} alt="" />}
            <div>
              <span className="badge">New style</span>
              <p className="sc-summary">{fresh.profile.summary}</p>
            </div>
          </div>
          {fresh.breakdown && <details className="sc-details"><summary>What it does &amp; why</summary><Breakdown b={fresh.breakdown} compact /></details>}
          <div className="sc-actions">
            <button className="primary" onClick={() => onAutoEdit(fresh.id)} title="Build the whole edit from your footage in this style">⚡ Auto edit with it</button>
            <button onClick={() => onApply(fresh.id)} title="Apply to the current timeline">Apply</button>
            <button onClick={() => onCopy(fresh.id)} title="Copy, then Ctrl+V on the editor to paste">Copy style</button>
          </div>
          <label className="field"><span>Name</span><input value={fresh.name} onChange={(e) => setFresh({ ...fresh, name: e.target.value })} /></label>
          <div className="two">
            <label className="field"><span>Type</span>
              <input list="vtypes" value={fresh.videoType} onChange={(e) => setFresh({ ...fresh, videoType: e.target.value })} />
            </label>
            <label className="field"><span>Creator</span><input value={fresh.creator} onChange={(e) => setFresh({ ...fresh, creator: e.target.value })} /></label>
          </div>
          <datalist id="vtypes">{TYPES.map((t) => <option key={t} value={t} />)}</datalist>
          <div className="sc-actions">
            <button className="primary" onClick={() => void saveFresh()}>Save as preset</button>
            <button className="ghost" onClick={() => void discardFresh()}>Discard</button>
          </div>
        </div>
      )}

      {sorted.length > 0 && <h4 className="sp-title">Your styles</h4>}
      {sorted.map((p) => (
        <div key={p.id} className={`style-card ${copiedId === p.id ? 'copied' : ''}`}>
          <div className="sc-top">
            {p.thumb && <img src={p.thumb} alt="" />}
            <div>
              <strong>{p.name}</strong>
              <span className="muted">{p.videoType} · {p.creator}</span>
            </div>
          </div>
          <div className="sc-actions">
            <button className="small" onClick={() => onAutoEdit(p.id)} title="Build the whole edit in this style">⚡ Auto edit</button>
            <button className="small" onClick={() => onApply(p.id)} title="Apply to the current timeline">Apply</button>
            <button className="small ghost" onClick={() => onCopy(p.id)} title="Copy, then Ctrl+V on the editor to paste">{copiedId === p.id ? 'Copied ✓' : 'Copy'}</button>
          </div>
        </div>
      ))}
      {!sorted.length && !fresh && <p className="hint">Learned styles show up here. Fine-tune them on the Styles page.</p>}
      <h4 className="sp-title">Trending styles</h4>
      <p className="hint">Named after the creator best known for each look. For reference only, not affiliated.</p>
      {trending.map((p) => (
        <div key={p.id} className={`style-card ${copiedId === p.id ? 'copied' : ''}`} title={p.breakdown?.why}>
          <div className="sc-top"><div><strong>{p.name}</strong><span className="muted">{p.profile.aspect} · {p.profile.mode === 'podcast' ? 'full length' : `${p.profile.avgShotLength}s/cut`}</span></div></div>
          {p.about && <p className="sc-about">{p.about}</p>}
          <div className="sc-actions">
            <button className="small" onClick={() => onAutoEdit(p.id)}>⚡ Auto edit</button>
            <button className="small" onClick={() => onApply(p.id)}>Apply</button>
            <button className="small ghost" onClick={() => onCopy(p.id)}>{copiedId === p.id ? 'Copied ✓' : 'Copy'}</button>
          </div>
        </div>
      ))}
    </div>
  )
}
