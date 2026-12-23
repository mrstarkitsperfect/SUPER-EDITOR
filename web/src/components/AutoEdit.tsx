import { flatClips } from '../timeline'
import { useEffect, useRef, useState } from 'react'
import type { Aspect, MediaAsset, MulticamGroup, Preset } from '../../../shared/types'
import type { EditMode, Split } from '../api'
import { Recognize } from './Recognize'

export interface AutoEditOptions {
  presetId?: string
  aspect?: Aspect
  maxDuration: number | null
  captions: boolean
  prompt?: string
  mode?: EditMode
  tightenSilence?: boolean
  title?: string
  cast?: string
  split?: Split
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
  { label: 'Match footage', hint: 'Upright clips make a 9:16 video, wide clips make 16:9' },
  { label: 'Widescreen', hint: '16:9, YouTube and TV', aspect: '16:9' },
  { label: 'TikTok / Reels', hint: '9:16', aspect: '9:16' },
  { label: 'Square', hint: '1:1', aspect: '1:1' },
]
const LENGTHS: { label: string; value: number | null }[] = [
  { label: 'Full', value: null }, { label: '30s', value: 30 }, { label: '60s', value: 60 }, { label: '90s', value: 90 }, { label: '3 min', value: 180 },
]

const STORY_LENGTHS: { label: string; value: number | null }[] = [
  { label: 'Best fit', value: null }, { label: '60s or less', value: 60 }, { label: '3 min or less', value: 180 }, { label: '5 min', value: 300 }, { label: '10 min', value: 600 }, { label: '20 min', value: 1200 }, { label: '30 min', value: 1800 }, { label: '45 min', value: 2700 },
]
const SPLITS: { id: Split | null; label: string; hint: string }[] = [
  { id: null, label: 'Best fit', hint: 'Footage filmed upright becomes a few short episodes for social media, or one short video when there is little of it. Wide footage becomes one video' },
  { id: 'one', label: 'One video', hint: 'Everything in one video, a section for each thing you did' },
  { id: 'series', label: 'Short series', hint: 'Usually 3 or 4 episodes, 3 minutes or less each, with small moments folded into bigger ones. Write a number in the story if you want another' },
  { id: 'activities', label: 'One per activity', hint: 'A separate video for every single thing you did. Can be a lot of videos' },
  { id: 'both', label: 'Both', hint: 'The one with everything, and a short series. Switch between them at the top' },
]
const STORIES: { id: EditMode; label: string; what: string; notes: string }[] = [
  { id: 'reality', label: 'Reality show', what: 'Finds the confessionals, builds scenes in the order they happened, and cuts to what people said about each moment. Families or people first, title, name tags, day and place cards, music under talking.', notes: 'What happened, who fell out with who, the funny parts. Example: "Girls trip to a lake house. Bri fell in the water, somebody ate Maya\'s cake. Funny, a little messy."' },
  { id: 'documentary', label: 'Documentary', what: 'Interviews carry the story, footage plays over them, slower and calmer.', notes: 'What it is about and what the viewer should come away with.' },
  { id: 'vlog', label: 'Travel vlog', what: 'Place by place, short shots, someone talking to camera leads the way.', notes: 'Where you went and the best moments.' },
  { id: 'recap', label: 'Event recap', what: 'The feeling of a day in a few minutes: the best pictures in order, carried by music, with a real voice now and then.', notes: 'What the event was and who matters most.' },
  { id: 'scripted', label: 'Skit / film', what: 'Takes and angles of written scenes: picks the best take of each line and puts the scenes in story order. Works best with your Claude key set.', notes: 'The story or the script, scene by scene.' },
]

/** One-click edit: pick a style, a format and a length, and the whole timeline is built for you. */
export function AutoEdit({ media, multicams, presets, busy, transcriptionOn, modal, initialPresetId, onRun, onClose }: Props) {
  const [presetId, setPresetId] = useState(initialPresetId ?? '')
  const [format, setFormat] = useState(0)
  const [len, setLen] = useState(0)
  const [captions, setCaptions] = useState(transcriptionOn)
  const [extras, setExtras] = useState('')
  const [mode, setMode] = useState<EditMode>('auto')
  const [storyLen, setStoryLen] = useState(0)
  const [split, setSplit] = useState<Split | null>(null)
  const [title, setTitle] = useState('')
  const [cast, setCast] = useState('')
  const [notes, setNotes] = useState('')
  const story = STORIES.find((s) => s.id === mode)
  const [tighten, setTighten] = useState(false)
  // what goes on the timeline: each multicam once, plus loose videos (audio files are music, not footage)
  const inGroup = new Set(multicams.flatMap((g) => flatClips(g).map((c) => c.assetId)))
  const loose = media.filter((m) => m.hasVideo !== false && !inGroup.has(m.id))
  const total = multicams.reduce((s, g) => s + g.duration, 0) + loose.reduce((s, m) => s + m.duration, 0)
  const pieces = multicams.length + loose.length
  const sorted = [...presets].sort((a, b) => b.createdAt - a.createdAt)

  const unready = loose.filter((m) => !m.analysis).length, unheard = loose.filter((m) => m.analysis && m.hasAudio && !m.transcript && (m.analysis.loudness ?? -99) > -60).length
  const songs = media.filter((m) => m.hasVideo === false).length

  // footage that came in while this was open may start by itself once it is clear what it is
  const [fresh, setFresh] = useState(false)
  const had = useRef(media.length)
  useEffect(() => { if (media.length > had.current) setFresh(true); had.current = media.length }, [media.length])

  const run = () => story ? onRun({
    mode, maxDuration: STORY_LENGTHS[storyLen].value, captions, aspect: FORMATS[format].aspect,
    prompt: notes.trim() || undefined, title: title.trim() || undefined, cast: cast.trim() || undefined, split: split ?? undefined,
  }) : onRun({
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
          <p className="muted">{multicams.length ? `${multicams.length} multicam${multicams.length > 1 ? 's' : ''}${loose.length ? ` + ${loose.length} clip${loose.length > 1 ? 's' : ''}` : ''}` : `${loose.length} clip${loose.length === 1 ? '' : 's'}`} · {total >= 120 ? `${Math.round(total / 60)} min` : `${Math.round(total)}s`} of footage. {story ? story.what : mode === 'auto' && !presetId && LENGTHS[len].value == null ? 'Looks at what you filmed and makes the video it was meant to be.' : podcastLikely ? 'Keeps the whole conversation, trims the dead start and end, cuts cameras to whoever is talking.' : 'Cuts pauses, tightens shots, applies the style.'}</p>
        </div>
        <div className="ae-go">
          <button className="primary big" onClick={run} disabled={!!busy || !pieces} title="Ctrl+Enter">{busy ?? '⚡ Auto edit'}</button>
          {onClose && <button className="icon" onClick={onClose} title="Close (Esc)">✕</button>}
        </div>
      </div>

      {pieces > 0 && <Recognize
        footage={`${media.length}:${multicams.length}`} fresh={fresh && !modal} busy={!!busy} picked={mode}
        onPick={(g) => { setMode(g.mode); if (g.mode !== 'standard') setCaptions(false) }}
        onMake={(g) => onRun({ mode: g.mode, maxDuration: null, captions: g.mode === 'standard' && transcriptionOn, prompt: notes.trim() || undefined, title: title.trim() || undefined, cast: cast.trim() || undefined })}
      />}

      <div className="ae-row">
        <span className="ae-label">Kind</span>
        <div className="seg small">
          <button className={mode === 'auto' ? 'on' : ''} onClick={() => setMode('auto')} title="Looks at the footage and makes what it was filmed for">Auto</button>
          <button className={mode === 'podcast' ? 'on' : ''} onClick={() => setMode('podcast')} title="Full-length conversation: nothing cut from the middle">Full podcast</button>
          {STORIES.map((s) => <button key={s.id} className={mode === s.id ? 'on' : ''} onClick={() => { setMode(s.id); setCaptions(false) }} title={s.what}>{s.label}</button>)}
          <button className={mode === 'standard' ? 'on' : ''} onClick={() => setMode('standard')} title="Short, tight edit: pauses removed, punch-ins">Short &amp; punchy</button>
        </div>
      </div>
      {story && (
        <>
          <label className="ae-row top"><span className="ae-label">The story</span><textarea className="ae-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={story.notes} /></label>
          <label className="ae-row"><span className="ae-label">People</span><input className="ae-extras" value={cast} onChange={(e) => setCast(e.target.value)} placeholder='Optional, e.g. "Maya: planned the trip. Tasha: the cook. Bri: chaos"' /></label>
          <label className="ae-row"><span className="ae-label">Title</span><input className="ae-extras" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Optional. Left empty, one is written for you" /></label>
          <p className="ae-status">
            {unready ? `Still studying ${unready} of ${loose.length} clips. You can start now; it waits for them. ` : unheard && transcriptionOn ? `Still writing down what is said in ${unheard} clip${unheard > 1 ? 's' : ''}. You can start now; it waits for them. ` : `All ${loose.length} clips are ready. `}
            {songs ? `${songs} music track${songs > 1 ? 's' : ''} will play underneath.` : 'Songs that fit each part are picked for you; link your own and those play instead.'}
          </p>
        </>
      )}
      {!story && podcastLikely && (
        <label className="ae-row check">
          <span className="ae-label">Silences</span>
          <input type="checkbox" checked={tighten} onChange={(e) => setTighten(e.target.checked)} />
          <span className="muted">Shorten 4s+ dead air mid-show (off = nothing cut)</span>
        </label>
      )}

      {!story && <div className="ae-row">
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
      </div>}

      <div className="ae-row">
        <span className="ae-label">Format</span>
        <div className="seg small">{FORMATS.map((f, i) => <button key={f.label} className={format === i ? 'on' : ''} onClick={() => setFormat(i)} title={!i && !story && presetId ? 'The shape of the picked style' : f.hint}>{!i && !story && presetId ? 'Style default' : f.label}</button>)}</div>
      </div>

      <div className="ae-row">
        <span className="ae-label">Length</span>
        <div className="seg small">{story ? STORY_LENGTHS.map((l, i) => <button key={l.label} className={storyLen === i ? 'on' : ''} onClick={() => setStoryLen(i)}>{l.label}</button>) : LENGTHS.map((l, i) => <button key={l.label} className={len === i ? 'on' : ''} onClick={() => setLen(i)}>{l.label}</button>)}</div>
      </div>

      {story && <div className="ae-row">
        <span className="ae-label">Videos</span>
        <div className="seg small">{SPLITS.map((s) => <button key={s.label} className={split === s.id ? 'on' : ''} onClick={() => setSplit(s.id)} title={s.hint}>{s.label}</button>)}</div>
      </div>}

      <label className="ae-row check">
        <span className="ae-label">Captions</span>
        <input type="checkbox" checked={captions} onChange={(e) => setCaptions(e.target.checked)} />
        <span className="muted">{!transcriptionOn ? 'Needs transcripts: run npm run setup again' : story ? 'Plain subtitles at the bottom' : 'Bold captions from your speech'}</span>
      </label>

      {!story && <label className="ae-row">
        <span className="ae-label">Extras</span>
        <input className="ae-extras" value={extras} onChange={(e) => setExtras(e.target.value)} placeholder='Optional, e.g. "ding and flash on every tip number"' />
      </label>}

      <p className="hint">Replaces the current timeline. Undo with Ctrl+Z.</p>
    </div>
  )
  return modal ? <div className="modal" onClick={(e) => { if (e.target === e.currentTarget) onClose?.() }}>{body}</div> : body
}
