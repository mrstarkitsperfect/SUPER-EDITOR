import { useRef, useState } from 'react'
import type { ClipSuggestion, MediaAsset } from '../../../shared/types'
import { api, waitJob } from '../api'
import { fmt } from '../timeline'

interface Props {
  media: MediaAsset[]
  aiOn: boolean
  onOpen: (clip: ClipSuggestion, vertical: boolean) => void
  onMake: (assetId: string, clips: ClipSuggestion[], prompt?: string) => void
  notify: (msg: string, kind?: 'error' | 'ok') => void
}

export function ClipsPage({ media, aiOn, onOpen, onMake, notify }: Props) {
  const [assetId, setAssetId] = useState(media[0]?.id ?? '')
  const [minLen, setMinLen] = useState(15)
  const [maxLen, setMaxLen] = useState(45)
  const [count, setCount] = useState(5)
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [clips, setClips] = useState<ClipSuggestion[]>([])
  const [usedAI, setUsedAI] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  const asset = media.find((m) => m.id === assetId)

  const run = async () => {
    if (!assetId) return
    setBusy('Starting')
    try {
      const { jobId } = await api.clips({ assetId, minLen, maxLen, count, prompt: prompt || undefined })
      const r = await waitJob<{ clips: ClipSuggestion[]; usedAI: boolean }>(jobId, (_p, m) => setBusy(m))
      setClips(r.clips)
      setUsedAI(r.usedAI)
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }

  const preview = (c: ClipSuggestion) => {
    const v = videoRef.current
    if (!v) return
    v.currentTime = c.start
    void v.play()
    const stop = () => { if (v.currentTime >= c.end) { v.pause(); v.removeEventListener('timeupdate', stop) } }
    v.addEventListener('timeupdate', stop)
  }

  return (
    <div className="page clips">
      <section className="card">
        <h2>Auto clips</h2>
        <p className="muted">Find the strongest moments in a long video and turn them into shorts. {aiOn ? 'With a transcript, the AI picks clips that open on a hook and end on a payoff.' : 'Scored by audio energy, speech density and visual change.'}</p>
        <div className="three">
          <label className="field"><span>Source video</span>
            <select value={assetId} onChange={(e) => setAssetId(e.target.value)}>
              {!media.length && <option value="">Import footage first</option>}
              {media.map((m) => <option key={m.id} value={m.id}>{m.name} ({fmt(m.duration, false)})</option>)}
            </select>
          </label>
          <label className="field"><span>Length (s)</span>
            <div className="row"><input type="number" value={minLen} onChange={(e) => setMinLen(Number(e.target.value))} /> to <input type="number" value={maxLen} onChange={(e) => setMaxLen(Number(e.target.value))} /></div>
          </label>
          <label className="field"><span>How many</span><input type="number" min={1} max={20} value={count} onChange={(e) => setCount(Number(e.target.value))} /></label>
        </div>
        <label className="field"><span>What are you looking for? (optional)</span><input placeholder="e.g. funny moments, money advice, hot takes" value={prompt} onChange={(e) => setPrompt(e.target.value)} /></label>
        <button className="primary" disabled={!assetId || !!busy} onClick={run}>{busy ?? 'Find clips'}</button>
        {asset && !asset.transcript && aiOn && <p className="hint">Transcribe this video from the media bin for smarter, transcript-aware picks.</p>}
      </section>
      {asset && <video ref={videoRef} className="clip-player" src={asset.preview ?? asset.url} controls />}
      {clips.length > 0 && (
        <section className="clip-list">
          <h3>{clips.length} clips {usedAI && <span className="badge">AI</span>}</h3>
          <button className="primary" disabled={!asset?.transcript} onClick={() => onMake(assetId, clips, prompt || undefined)}>Finish all {clips.length} as shorts</button>
          <p className="hint">Cut tight, captioned, and each acted out with an idea of its own from what is said. {asset?.transcript ? '' : 'Transcribe the video first.'}</p>
          {clips.map((c) => (
            <article key={c.id} className="clip-card">
              <div className="score" style={{ ['--s' as string]: c.score }}>{c.score}</div>
              <div className="clip-body">
                <strong>{c.title}</strong>
                <span className="muted">{fmt(c.start, false)} – {fmt(c.end, false)} · {Math.round(c.end - c.start)}s</span>
                <p>{c.reason}</p>
              </div>
              <div className="col">
                <button className="small" onClick={() => preview(c)}>▶ Preview</button>
                <button className="small primary" disabled={!asset?.transcript} onClick={() => onMake(assetId, [c], prompt || undefined)}>Finish this one</button>
                <button className="small ghost" onClick={() => onOpen(c, true)}>Edit as 9:16</button>
                <button className="small ghost" onClick={() => onOpen(c, false)}>Edit as is</button>
              </div>
            </article>
          ))}
        </section>
      )}
    </div>
  )
}
