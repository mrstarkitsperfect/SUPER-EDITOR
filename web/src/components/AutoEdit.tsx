import { flatClips } from '../timeline'
import { useState } from 'react'
import type { Aspect, MediaAsset, MulticamGroup, Preset } from '../../../shared/types'

export interface AutoEditOptions {
  presetId?: string
  aspect?: Aspect
  maxDuration: number | null
  captions: boolean
  prompt?: string
  mode?: 'auto' | 'podcast' | 'standard'
  tightenSilence?: boolean
}

interface Props {
  media: MediaAsset[]
  multicams: MulticamGroup[]
  presets: Preset[]
  busy: string | null
  transcriptionOn: boolean
  /** Shown as a dialog over the editor instead of inside the empty preview. */
  modal?: boolean
  initialPresetId?: string
  onRun: (o: AutoEditOptions) => void
  onClose?: () => void
}

const FORMATS: { label: string; hint: string; aspect?: Aspect }[] = [
  { label: 'Style default', hint: 'Use the format of the style' },
  { label: 'YouTube', hint: '16:9', aspect: '16:9' },
  { label: 'TikTok / Reels', hint: '9:16', aspect: '9:16' },
  { label: 'Square', hint: '1:1', aspect: '1:1' },
]
const LENGTHS: { label: string; value: number | null }[] = [
  { label: 'Full', value: null }, { label: '30s', value: 30 }, { label: '60s', value: 60 }, { label: '90s', value: 90 }, { label: '3 min', value: 180 },
]

/** One-click edit: pick a style, a format and a length, and the whole timeline is built for you. */
export function AutoEdit({ media, multicams, presets, busy, transcriptionOn, modal, initialPresetId, onRun, onClose }: Props) {
  const [presetId, setPresetId] = useState(initialPresetId ?? '')
  const [format, setFormat] = useState(0)
  const [len, setLen] = useState(0)
  const [captions, setCaptions] = useState(transcriptionOn)
  const [extras, setExtras] = useState('')
  const [mode, setMode] = useState<'auto' | 'podcast' | 'standard'>('auto')
  const [tighten, setTighten] = useState(false)
  // what goes on the timeline: each multicam once, plus loose videos (audio files are music, not footage)
  const inGroup = new Set(multicams.flatMap((g) => flatClips(g).map((c) => c.assetId)))
  const loose = media.filter((m) => m.hasVideo !== false && !inGroup.has(m.id))
  const total = multicams.reduce((s, g) => s + g.duration, 0) + loose.reduce((s, m) => s + m.duration, 0)
  const pieces = multicams.length + loose.length
  const sorted = [...presets].sort((a, b) => b.createdAt - a.createdAt)

  const run = () => onRun({
    presetId: presetId || undefined,
    aspect: FORMATS[format].aspect,
    maxDuration: LENGTHS[len].value,
    captions,
    prompt: extras.trim() || undefined,
    mode,
    tightenSilence: mode === 'podcast' ? tighten : undefined,
  })
  const preset = presets.find((p) => p.id === presetId)
  const podcastLikely = mode === 'podcast' || preset?.profile.mode === 'podcast' || (mode === 'auto' && !presetId && LENGTHS[len].value == null && (multicams.length > 0 || total > 15 * 60))

  const body = (
    <div className={`autoedit ${modal ? 'modal-card' : ''}`} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) run(); if (e.key === 'Escape') onClose?.() }}>
      <div className="autoedit-head">
        <div>
          <h3>Auto edit</h3>
          <p className="muted">{multicams.length ? `${multicams.length} multicam${multicams.length > 1 ? 's' : ''}${loose.length ? ` + ${loose.length} clip${loose.length > 1 ? 's' : ''}` : ''}` : `${loose.length} clip${loose.length === 1 ? '' : 's'}`} · {total >= 120 ? `${Math.round(total / 60)} min` : `${Math.round(total)}s`} of footage. {podcastLikely ? 'Keeps the whole conversation, trims the dead start and end, cuts cameras to whoever is talking.' : 'Cuts pauses, tightens shots, applies the style.'}</p>
        </div>
        <div className="ae-go">
          <button className="primary big" onClick={run} disabled={!!busy || !pieces} title="Ctrl+Enter">{busy ?? '⚡ Auto edit'}</button>
          {onClose && <button className="icon" onClick={onClose} title="Close (Esc)">✕</button>}
        </div>
      </div>

      <div className="ae-row">
        <span className="ae-label">Kind</span>
        <div className="seg small">
          <button className={mode === 'auto' ? 'on' : ''} onClick={() => setMode('auto')} title="Multicam or long footage gets the podcast edit, everything else the punchy edit">Auto</button>
          <button className={mode === 'podcast' ? 'on' : ''} onClick={() => setMode('podcast')} title="Full-length conversation: nothing cut from the middle">Full podcast</button>
          <button className={mode === 'standard' ? 'on' : ''} onClick={() => setMode('standard')} title="Short, tight edit: pauses removed, punch-ins">Short &amp; punchy</button>
        </div>
      </div>
      {podcastLikely && (
        <label className="ae-row check">
          <span className="ae-label">Silences</span>
          <input type="checkbox" checked={tighten} onChange={(e) => setTighten(e.target.checked)} />
          <span className="muted">Shorten 4s+ dead air mid-show (off = nothing cut)</span>
        </label>
      )}

      <div className="ae-row">
        <span className="ae-label">Style</span>
        <div className="ae-styles">
          <button className={!presetId ? 'on' : ''} onClick={() => setPresetId('')}><strong>Clean &amp; punchy</strong><span>Built-in</span></button>
          {sorted.map((p) => (
            <button key={p.id} className={presetId === p.id ? 'on' : ''} onClick={() => setPresetId(p.id)} title={p.about ?? p.profile.summary}>
              {p.thumb && <img src={p.thumb} alt="" />}
              <strong>{p.name}</strong><span>{p.videoType} · {p.creator}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="ae-row">
        <span className="ae-label">Format</span>
        <div className="seg small">{FORMATS.map((f, i) => <button key={f.label} className={format === i ? 'on' : ''} onClick={() => setFormat(i)} title={f.hint}>{f.label}</button>)}</div>
      </div>

      <div className="ae-row">
        <span className="ae-label">Length</span>
        <div className="seg small">{LENGTHS.map((l, i) => <button key={l.label} className={len === i ? 'on' : ''} onClick={() => setLen(i)}>{l.label}</button>)}</div>
      </div>

      <label className="ae-row check">
        <span className="ae-label">Captions</span>
        <input type="checkbox" checked={captions} onChange={(e) => setCaptions(e.target.checked)} />
        <span className="muted">{transcriptionOn ? 'Bold captions from your speech' : 'Needs transcription (ElevenLabs key)'}</span>
      </label>

      <label className="ae-row">
        <span className="ae-label">Extras</span>
        <input className="ae-extras" value={extras} onChange={(e) => setExtras(e.target.value)} placeholder='Optional, e.g. "ding and flash on every tip number"' />
      </label>

      <p className="hint">Replaces the current timeline. Undo with Ctrl+Z.</p>
    </div>
  )
  return modal ? <div className="modal" onClick={(e) => { if (e.target === e.currentTarget) onClose?.() }}>{body}</div> : body
}
