import { useState } from 'react'
import type { AudioSettings, EffectKind, MediaAsset, MulticamGroup, Position, SyncMethod, TextAnim, Timeline, TimelineItem } from '../../../shared/types'
import type { SfxInfo } from '../api'
import { findItem } from '../timeline'
import { SYNC_METHODS } from './MediaBin'

interface Props {
  timeline: Timeline
  selected: string[]
  multicams: MulticamGroup[]
  sfx: SfxInfo[]
  media: MediaAsset[]
  onChange: (fn: (d: Timeline) => void, commit?: boolean) => void
  onUpdateMulticam: (id: string, patch: Partial<MulticamGroup>) => void
  onMatchColors: (id: string, ref: number) => void
  onResync: (id: string, method: SyncMethod, thorough: boolean) => void
}

const DEFAULT_AUDIO: AudioSettings = { channels: 'stereo', gainDb: 0, normalize: false, denoise: false, voice: false }

const CHANNELS: { v: AudioSettings['channels']; label: string; hint: string }[] = [
  { v: 'stereo', label: 'Normal', hint: 'Left and right as recorded' },
  { v: 'right', label: 'Fill left with right', hint: 'The mic is only on the right side: copy it to both ears' },
  { v: 'left', label: 'Fill right with left', hint: 'The mic is only on the left side: copy it to both ears' },
  { v: 'mono', label: 'Mono', hint: 'Mix both sides together (two mics, one on each side)' },
  { v: 'swap', label: 'Swap L/R', hint: 'Left and right are the wrong way round' },
]

/** Fixes for the dialogue audio of the whole edit. */
function AudioPanel({ timeline, onChange }: { timeline: Timeline; onChange: Props['onChange'] }) {
  const a = { ...DEFAULT_AUDIO, ...timeline.audio }
  const set = (patch: Partial<AudioSettings>) => onChange((d) => { d.audio = { ...DEFAULT_AUDIO, ...d.audio, ...patch } })
  return (
    <div className="audio-panel">
      <h4>Audio</h4>
      <div className="chan-grid">
        {CHANNELS.map((c) => <button key={c.v} className={a.channels === c.v ? 'on' : ''} title={c.hint} onClick={() => set({ channels: c.v })}>{c.label}</button>)}
      </div>
      <label className="field slider">
        <span>Level <em>{a.gainDb > 0 ? '+' : ''}{a.gainDb.toFixed(0)} dB</em></span>
        <input type="range" min={-20} max={20} step={1} value={a.gainDb} onChange={(e) => set({ gainDb: Number(e.target.value) })} onDoubleClick={() => set({ gainDb: 0 })} />
      </label>
      <div className="toggles">
        <button className={a.normalize ? 'on' : ''} onClick={() => set({ normalize: !a.normalize })} title="Even out loud and quiet parts to podcast loudness (-16 LUFS)">Even out volume</button>
        <button className={a.voice ? 'on' : ''} onClick={() => set({ voice: !a.voice })} title="Cut low rumble and gently compress so voices sound clearer">Clear voice</button>
        <button className={a.denoise ? 'on' : ''} onClick={() => set({ denoise: !a.denoise })} title="Reduce steady hiss, hum and fan noise">Reduce noise</button>
      </div>
    </div>
  )
}

/** Multicam sound source, wide shot and color matching. */
/** Sync method, re-sync and per-angle nudging. */
function SyncPanel({ g, onUpdate, onResync }: { g: MulticamGroup; onUpdate: Props['onUpdateMulticam']; onResync: Props['onResync'] }) {
  const [method, setMethod] = useState<SyncMethod>(g.syncMethod ?? 'audio')
  const [thorough, setThorough] = useState(false)
  const nudge = (i: number, by: number) => {
    const angles = g.angles.map((a, k) => (k === i ? { ...a, offset: Math.round((a.offset + by) * 10000) / 10000 } : a))
    onUpdate(g.id, { angles })
  }
  const setOffset = (i: number, v: number) => Number.isFinite(v) && nudge(i, v - g.angles[i].offset)
  return (
    <div className="sync-panel">
      <div className="field">
        <span>Sync by</span>
        <div className="row">
          <select value={method} onChange={(e) => setMethod(e.target.value as SyncMethod)}>
            {SYNC_METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
          <button className="small" onClick={() => onResync(g.id, method, thorough)} title={SYNC_METHODS.find((m) => m.id === method)?.hint}>Re-sync</button>
        </div>
        {method === 'audio' && <label className="check"><input type="checkbox" checked={thorough} onChange={(e) => setThorough(e.target.checked)} /> Thorough (up to 2 hours of audio)</label>}
      </div>
      <div className="angle-offsets">
        {g.angles.map((a, i) => {
          const c = g.syncConfidence[i] ?? 0
          return (
            <div key={i} className="angle-row">
              <span className="angle-name" title={`Sync confidence ${Math.round(c * 100)}%`}>
                <i className={'dot ' + (c >= 0.7 ? 'good' : c >= 0.4 ? 'ok' : 'bad')} />{a.label}<em>{Math.round(c * 100)}%</em>
              </span>
              <div className="angle-ctl">
                <button className="tiny" onClick={() => nudge(i, -1)} title="1 second earlier">−1s</button>
                <button className="tiny" onClick={() => nudge(i, -1 / 30)} title="1 frame earlier">−1f</button>
                <input type="number" step={0.001} value={a.offset.toFixed(3)} onChange={(e) => setOffset(i, Number(e.target.value))} title="Where this angle starts in the group (seconds)" />
                <button className="tiny" onClick={() => nudge(i, 1 / 30)} title="1 frame later">+1f</button>
                <button className="tiny" onClick={() => nudge(i, 1)} title="1 second later">+1s</button>
              </div>
            </div>
          )
        })}
      </div>
      {!!g.syncNotes?.length && <ul className="sync-notes">{g.syncNotes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
      <p className="hint">Green dot: locked in. Yellow or red: check that angle and nudge it, or try another sync method.</p>
    </div>
  )
}

function MulticamPanel({ g, media, onUpdate, onMatch, onResync }: { g: MulticamGroup; media: MediaAsset[]; onUpdate: Props['onUpdateMulticam']; onMatch: Props['onMatchColors']; onResync: Props['onResync'] }) {
  const isCam = (i: number) => media.find((m) => m.id === g.angles[i]?.assetId)?.hasVideo !== false
  const main = typeof g.mainAudio === 'number' ? g.mainAudio : -1
  return (
    <div className="mc-panel">
      <SyncPanel key={g.id} g={g} onUpdate={onUpdate} onResync={onResync} />
      <label className="field">
        <span>Sound from</span>
        <select value={main} onChange={(e) => { const v = Number(e.target.value); onUpdate(g.id, { mainAudio: v < 0 ? null : v }) }}>
          <option value={-1}>Follow the camera</option>
          {g.angles.map((a, i) => <option key={i} value={i}>{a.label}{isCam(i) ? '' : ' (audio only)'} for the whole edit</option>)}
        </select>
      </label>
      <p className="hint">Pick the camera or recorder with the cleanest sound. Using one source stops the audio jumping at every camera cut.</p>
      <label className="field">
        <span>Wide shot</span>
        <select value={typeof g.wideAngle === 'number' ? g.wideAngle : -1} onChange={(e) => { const v = Number(e.target.value); onUpdate(g.id, { wideAngle: v < 0 ? null : v }) }}>
          <option value={-1}>None</option>
          {g.angles.map((a, i) => isCam(i) && <option key={i} value={i}>{a.label}</option>)}
        </select>
      </label>
      <div className="field">
        <span>Match colors to</span>
        <div className="row">
          <select value={g.colorRef ?? 0} onChange={(e) => onMatch(g.id, Number(e.target.value))}>
            {g.angles.map((a, i) => isCam(i) && <option key={i} value={i}>{a.label}</option>)}
          </select>
          <button className="small" onClick={() => onMatch(g.id, g.colorRef ?? 0)} title="Measure every camera and correct white balance, exposure and contrast to match">Match colors</button>
        </div>
        <span className="muted small-note">{g.angles.some((a) => a.color) ? 'Cameras are color matched.' : 'Not matched yet.'}</span>
      </div>
    </div>
  )
}

const POS: Position[] = ['top-left', 'top-center', 'top-right', 'center-left', 'center', 'center-right', 'bottom-left', 'bottom-center', 'bottom-right']
const ANIMS: TextAnim[] = ['none', 'fade', 'drop-down', 'slide-up', 'pop', 'slide-left']

function Num({ label, value, step = 0.1, min, max, onChange }: { label: string; value: number; step?: number; min?: number; max?: number; onChange: (v: number) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input type="number" value={Number(value.toFixed(3))} step={step} min={min} max={max} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  )
}
function Slider({ label, value, min, max, step, onChange }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void }) {
  return (
    <label className="field slider">
      <span>{label} <em>{value.toFixed(2)}</em></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  )
}

export function Inspector({ timeline, selected, multicams, sfx, media, onChange, onUpdateMulticam, onMatchColors, onResync }: Props) {
  const item = selected.length === 1 ? findItem(timeline, selected[0]) : undefined
  const edit = (fn: (it: TimelineItem) => void) =>
    onChange((d) => { const it = findItem(d, item!.id); if (it) fn(it) })

  if (!item) {
    const set = (fn: (d: Timeline) => void) => onChange(fn)
    return (
      <aside className="inspector">
        <h3>Project</h3>
        <label className="field">
          <span>Aspect</span>
          <div className="seg small">
            {(['16:9', '9:16', '1:1', '4:5'] as const).map((a) => (
              <button key={a} className={timeline.aspect === a ? 'on' : ''} onClick={() => set((d) => { d.aspect = a })}>{a}</button>
            ))}
          </div>
        </label>
        <h4>Color</h4>
        <Slider label="Brightness" value={timeline.color.brightness} min={-0.2} max={0.2} step={0.01} onChange={(v) => set((d) => { d.color.brightness = v })} />
        <Slider label="Contrast" value={timeline.color.contrast} min={0.7} max={1.5} step={0.01} onChange={(v) => set((d) => { d.color.contrast = v })} />
        <Slider label="Saturation" value={timeline.color.saturation} min={0} max={2} step={0.01} onChange={(v) => set((d) => { d.color.saturation = v })} />
        <Slider label="Warmth" value={timeline.color.warmth} min={-1} max={1} step={0.05} onChange={(v) => set((d) => { d.color.warmth = v })} />
        <h4>Captions</h4>
        <label className="field">
          <span>Style</span>
          <select value={timeline.captions.style} onChange={(e) => set((d) => { d.captions.style = e.target.value as Timeline['captions']['style'] })}>
            <option value="none">Off</option><option value="subtle">Subtle</option><option value="bold-pop">Bold pop</option><option value="karaoke">Karaoke</option>
          </select>
        </label>
        <label className="field">
          <span>Position</span>
          <select value={timeline.captions.position} onChange={(e) => set((d) => { d.captions.position = e.target.value as Timeline['captions']['position'] })}>
            <option value="top">Top</option><option value="center">Center</option><option value="bottom">Bottom</option>
          </select>
        </label>
        {timeline.captions.style !== 'none' && !timeline.captionCues?.length && <p className="hint">Captions need a transcript. Transcribe clips from the media bin.</p>}
        <AudioPanel timeline={timeline} onChange={onChange} />
        <p className="hint">Select an item on the timeline to edit it. Shortcuts: Space play, S split, Del delete, 1–9 switch multicam angle, ⌘Z undo.</p>
      </aside>
    )
  }

  return (
    <aside className="inspector">
      <h3>{item.type === 'clip' ? 'Clip' : item.type === 'text' ? (item.counter ? 'Counter' : 'Text') : item.type === 'flash' ? 'Flash' : item.type === 'effect' ? 'Effect' : item.type === 'audio' ? 'Audio' : 'Sound effect'}</h3>
      <div className="two">
        <Num label="Start" value={item.start} onChange={(v) => edit((it) => { it.start = Math.max(0, v) })} />
        <Num label="Length" value={item.duration} min={0.1} onChange={(v) => edit((it) => { it.duration = Math.max(0.1, v) })} />
      </div>
      {item.type === 'clip' && (
        <>
          <Slider label="Zoom" value={item.zoom} min={1} max={2} step={0.01} onChange={(v) => edit((it) => { if (it.type === 'clip') it.zoom = v })} />
          <Slider label="Volume" value={item.volume} min={0} max={2} step={0.05} onChange={(v) => edit((it) => { if (it.type === 'clip') it.volume = v })} />
          {item.multicamId && (
            <label className="field">
              <span>Angle</span>
              <div className="seg small">
                {multicams.find((g) => g.id === item.multicamId)?.angles.map((a, i) => media.find((m) => m.id === a.assetId)?.hasVideo !== false && (
                  <button key={i} className={(item.angle ?? 0) === i ? 'on' : ''} onClick={() => edit((it) => { if (it.type === 'clip') it.angle = i })}>{a.label}</button>
                ))}
              </div>
            </label>
          )}
          {item.multicamId && (() => { const g = multicams.find((x) => x.id === item.multicamId); return g ? <MulticamPanel g={g} media={media} onUpdate={onUpdateMulticam} onMatch={onMatchColors} onResync={onResync} /> : null })()}
          <AudioPanel timeline={timeline} onChange={onChange} />
        </>
      )}
      {item.type === 'audio' && (
        <>
          <p className="muted">{media.find((m) => m.id === item.assetId)?.name}</p>
          <Slider label="Volume" value={item.volume} min={0} max={2} step={0.05} onChange={(v) => edit((it) => { if (it.type === 'audio') it.volume = v })} />
          <div className="two">
            <Num label="Fade in (s)" value={item.fadeIn} min={0} step={0.5} onChange={(v) => edit((it) => { if (it.type === 'audio') it.fadeIn = Math.max(0, v) })} />
            <Num label="Fade out (s)" value={item.fadeOut} min={0} step={0.5} onChange={(v) => edit((it) => { if (it.type === 'audio') it.fadeOut = Math.max(0, v) })} />
          </div>
          <label className="field check">
            <input type="checkbox" checked={item.duck} onChange={(e) => edit((it) => { if (it.type === 'audio') it.duck = e.target.checked })} />
            <span>Lower it automatically while people talk</span>
          </label>
        </>
      )}
      {item.type === 'text' && (
        <>
          <label className="field"><span>Text {item.counter && <em>use {'{n}'} for the number</em>}</span>
            <input value={item.text} onChange={(e) => edit((it) => { if (it.type === 'text') it.text = e.target.value })} />
          </label>
          <label className="field"><span>Position</span>
            <div className="pos-grid">
              {POS.map((p) => <button key={p} className={item.position === p ? 'on' : ''} title={p} onClick={() => edit((it) => { if (it.type === 'text') it.position = p })} />)}
            </div>
          </label>
          <div className="two">
            <Num label="Size %" value={item.size} step={0.5} min={2} max={30} onChange={(v) => edit((it) => { if (it.type === 'text') it.size = v })} />
            <label className="field"><span>Color</span><input type="color" value={item.color} onChange={(e) => edit((it) => { if (it.type === 'text') it.color = e.target.value })} /></label>
          </div>
          <div className="two">
            <label className="field"><span>In</span>
              <select value={item.animIn} onChange={(e) => edit((it) => { if (it.type === 'text') it.animIn = e.target.value as TextAnim })}>{ANIMS.map((a) => <option key={a}>{a}</option>)}</select>
            </label>
            <label className="field"><span>Out</span>
              <select value={item.animOut} onChange={(e) => edit((it) => { if (it.type === 'text') it.animOut = e.target.value as TextAnim })}>{ANIMS.map((a) => <option key={a}>{a}</option>)}</select>
            </label>
          </div>
          <label className="field check">
            <input type="checkbox" checked={!!item.counter} onChange={(e) => edit((it) => { if (it.type === 'text') it.counter = e.target.checked ? { from: 0, to: 100, easing: 'linear' } : undefined })} />
            <span>Animated counter</span>
          </label>
          {item.counter && (
            <label className="field check">
              <input type="checkbox" checked={item.layout === 'stacked'} onChange={(e) => edit((it) => { if (it.type === 'text') it.layout = e.target.checked ? 'stacked' : 'inline' })} />
              <span>Small label above the number</span>
            </label>
          )}
          {item.counter && (
            <div className="three">
              <Num label="From" value={item.counter.from} step={1} onChange={(v) => edit((it) => { if (it.type === 'text' && it.counter) it.counter.from = v })} />
              <Num label="To" value={item.counter.to} step={1} onChange={(v) => edit((it) => { if (it.type === 'text' && it.counter) it.counter.to = v })} />
              <label className="field"><span>Easing</span>
                <select value={item.counter.easing} onChange={(e) => edit((it) => { if (it.type === 'text' && it.counter) it.counter.easing = e.target.value as 'linear' })}>
                  <option value="linear">Linear</option><option value="exponential">Exponential</option><option value="ease-out">Ease out</option>
                </select>
              </label>
            </div>
          )}
        </>
      )}
      {item.type === 'effect' && (
        <>
          <label className="field"><span>Effect</span>
            <select value={item.effect} onChange={(e) => edit((it) => { if (it.type === 'effect') it.effect = e.target.value as EffectKind })}>
              <option value="light-sweep">Light sweep</option><option value="glow">Glow outline</option><option value="spotlight">Spotlight</option><option value="shake">Camera shake</option>
            </select>
          </label>
          <Slider label="Intensity" value={item.intensity} min={0} max={1} step={0.05} onChange={(v) => edit((it) => { if (it.type === 'effect') it.intensity = v })} />
          {item.effect !== 'shake' && (
            <>
              <label className="field"><span>Color</span><input type="color" value={item.color} onChange={(e) => edit((it) => { if (it.type === 'effect') it.color = e.target.value })} /></label>
              <label className="field check">
                <input type="checkbox" checked={item.sequential} onChange={(e) => edit((it) => { if (it.type === 'effect') it.sequential = e.target.checked })} />
                <span>One region after another</span>
              </label>
              <p className="hint">{item.regions.length ? `${item.regions.length} region${item.regions.length > 1 ? 's' : ''}: ${item.regions.map((r, i) => r.label || `Box ${i + 1}`).join(', ')}` : 'Whole frame. Draw boxes with the region tool and ask again to target objects.'}</p>
            </>
          )}
        </>
      )}
      {item.type === 'flash' && (
        <label className="field"><span>Color</span><input type="color" value={item.color} onChange={(e) => edit((it) => { if (it.type === 'flash') it.color = e.target.value })} /></label>
      )}
      {item.type === 'sfx' && (
        <>
          <label className="field"><span>Sound</span>
            <select value={item.sound} onChange={(e) => edit((it) => { if (it.type === 'sfx') { it.sound = e.target.value; it.duration = sfx.find((s) => s.id === e.target.value)?.duration ?? it.duration } })}>
              {sfx.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </label>
          <Slider label="Volume" value={item.volume} min={0} max={2} step={0.05} onChange={(v) => edit((it) => { if (it.type === 'sfx') it.volume = v })} />
        </>
      )}
    </aside>
  )
}
