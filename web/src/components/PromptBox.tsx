import { useRef, useState } from 'react'
import type { Preset } from '../../../shared/types'

interface Props {
  presets: Preset[]
  selectedCount: number
  busy: string | null
  aiOn: boolean
  result: { explanation: string[]; usedAI: boolean } | null
  onSubmit: (prompt: string, presetId?: string) => void
  onAttach: (files: File[]) => void
  drawing: boolean
  regionCount: number
  onToggleDraw: () => void
  onClearRegions: () => void
}

const EXAMPLES = [
  'Remove the pauses and make it punchy with punch-in zooms',
  'Vertical for TikTok with bold captions, under 60 seconds',
  'Top left, drop down "#1", "#2"... every time I mention the tip number, slide up at the end of that clip, put them on V6, ding on each',
  'Add a counter from day 0 to 100, exponential, top center, flash white at 100 with a louder ding',
  'Add a light sweep across these 4 gems one by one, starting from the bottom one',
]

export function PromptBox({ presets, selectedCount, busy, aiOn, result, onSubmit, onAttach, drawing, regionCount, onToggleDraw, onClearRegions }: Props) {
  const [text, setText] = useState('')
  const [presetId, setPresetId] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const submit = () => {
    if (!text.trim() || busy) return
    onSubmit(text.trim(), presetId || undefined)
  }
  return (
    <div className="prompt">
      {result && (
        <div className="prompt-result">
          <div className="prompt-result-head">{result.usedAI ? 'Claude made these changes' : 'Applied with built-in rules'}</div>
          <ul>{result.explanation.map((l, i) => <li key={i}>{l}</li>)}</ul>
        </div>
      )}
      <div className="prompt-box">
        <textarea
          value={text}
          placeholder="Describe your editing idea..."
          rows={2}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit() } }}
        />
        <div className="prompt-bar">
          <button className="icon" title="Add footage" onClick={() => fileRef.current?.click()}>📎</button>
          <button className={`icon region-btn ${drawing ? 'on' : ''}`} title="Draw boxes on the preview to point at things (e.g. which objects get a light sweep)" onClick={onToggleDraw}>
            <svg viewBox="0 0 20 20" width="16" height="16"><path d="M5 2v13h13M2 5h13v13" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg>
          </button>
          {regionCount > 0 && <button className="chip" onClick={onClearRegions} title="Clear boxes">{regionCount} box{regionCount > 1 ? 'es' : ''} ✕</button>}
          <input ref={fileRef} type="file" accept="video/*" multiple hidden onChange={(e) => { onAttach([...(e.target.files ?? [])]); e.target.value = '' }} />
          <select className="chip" value={presetId} onChange={(e) => setPresetId(e.target.value)} title="Style preset to use">
            <option value="">No preset</option>
            {presets.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.creator}</option>)}
          </select>
          <span className={`chip ${selectedCount ? '' : 'muted'}`}>{selectedCount ? `${selectedCount} clip${selectedCount > 1 ? 's' : ''} selected` : 'No clips selected'}</span>
          {!aiOn && <span className="chip warn" title="Set ANTHROPIC_API_KEY on the server for full natural-language editing">Rules mode</span>}
          <span className="spacer" />
          {busy && <span className="busy">{busy}</span>}
          <button className="send" disabled={!text.trim() || !!busy} onClick={submit} title="Send">↑</button>
        </div>
      </div>
      {!text && !result && (
        <div className="examples">
          {EXAMPLES.map((e) => <button key={e} className="example" onClick={() => setText(e)}>{e}</button>)}
        </div>
      )}
    </div>
  )
}
