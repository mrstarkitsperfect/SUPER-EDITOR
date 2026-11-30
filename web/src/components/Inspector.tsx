import type { EffectKind, MulticamGroup, Position, TextAnim, Timeline, TimelineItem } from '../../../shared/types'
import type { SfxInfo } from '../api'
import { findItem } from '../timeline'

interface Props {
  timeline: Timeline
  selected: string[]
  multicams: MulticamGroup[]
  sfx: SfxInfo[]
  onChange: (fn: (d: Timeline) => void, commit?: boolean) => void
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

export function Inspector({ timeline, selected, multicams, sfx, onChange }: Props) {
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
        <p className="hint">Select an item on the timeline to edit it. Shortcuts: Space play, S split, Del delete, 1–9 switch multicam angle, ⌘Z undo.</p>
      </aside>
    )
  }

  return (
    <aside className="inspector">
      <h3>{item.type === 'clip' ? 'Clip' : item.type === 'text' ? (item.counter ? 'Counter' : 'Text') : item.type === 'flash' ? 'Flash' : item.type === 'effect' ? 'Effect' : 'Sound effect'}</h3>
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
                {multicams.find((g) => g.id === item.multicamId)?.angles.map((a, i) => (
                  <button key={i} className={(item.angle ?? 0) === i ? 'on' : ''} onClick={() => edit((it) => { if (it.type === 'clip') it.angle = i })}>{a.label}</button>
                ))}
              </div>
            </label>
          )}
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
