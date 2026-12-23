import { useEffect, useRef, useState } from 'react'
import type { Preset } from '../../../shared/types'

export interface PromptContext {
  hasMedia: boolean
  timelineEmpty: boolean
  /** Item types of the current selection, e.g. ['clip'] or ['text']. */
  selectedKinds: string[]
  regionCount: number
  hasHistory: boolean
  hasTranscript: boolean
  copiedStyle: Preset | null
}

interface Props {
  presets: Preset[]
  busy: string | null
  aiOn: boolean
  result: { explanation: string[]; usedAI: boolean } | null
  ctx: PromptContext
  onSubmit: (prompt: string, presetId?: string) => void
  onAttach: (files: File[]) => void
  onAction: (a: 'autoedit' | 'undo' | 'paste-style') => void
  /** Talk to edit: stays listening while you work. */
  live: boolean
  onLive: () => void
  drawing: boolean
  onToggleDraw: () => void
  onClearRegions: () => void
}

interface Suggestion { label: string; prompt?: string; action?: 'autoedit' | 'undo' | 'paste-style'; primary?: boolean }

function suggestionsFor(c: PromptContext, presets: Preset[]): { title: string; items: Suggestion[] } {
  if (!c.hasMedia) return { title: 'Start by dropping videos anywhere on the page', items: [] }
  const latest = [...presets].sort((a, b) => b.createdAt - a.createdAt)[0]
  if (c.timelineEmpty) {
    return {
      title: 'Build your first cut',
      items: [
        { label: '⚡ Auto edit everything', action: 'autoedit', primary: true },
        { label: 'Reality show, with the confessionals', prompt: 'Make this a reality show from all the footage, with the confessionals cut in where they talk about what happened' },
        { label: 'Vertical TikTok, under 60s, bold captions', prompt: 'Vertical for TikTok with bold captions, under 60 seconds, punchy with punch-in zooms' },
        { label: 'YouTube: cut the pauses, punch-ins', prompt: 'Remove the pauses and make it punchy with punch-in zooms' },
        { label: 'Podcast: natural, keep the pace', prompt: 'Remove only long pauses, keep it natural and calm, warm color' },
        ...(latest ? [{ label: `In my "${latest.name}" style`, action: 'autoedit' as const }] : []),
      ],
    }
  }
  if (c.regionCount) {
    return {
      title: `For the ${c.regionCount} box${c.regionCount > 1 ? 'es' : ''} you drew`,
      items: [
        { label: 'Light sweep, one by one', prompt: 'Add a light sweep across these one by one, starting from the bottom', primary: true },
        { label: 'Glow outline', prompt: 'Add a glowing outline around these' },
        { label: 'Spotlight', prompt: 'Spotlight these, darken everything else' },
        { label: 'Ding on each', prompt: 'Add a ding sound each time one lights up' },
      ],
    }
  }
  if (c.selectedKinds.includes('text')) {
    return {
      title: 'For the selected text',
      items: [
        { label: 'Drop in, slide out', prompt: 'Make this drop down in and slide up out' },
        { label: 'Make it a 0→100 counter', prompt: 'Turn this into a counter from 0 to 100, exponential' },
        { label: 'Bigger, top center', prompt: 'Move it to top center and make it bigger' },
        { label: 'Flash white + ding at the end', prompt: 'Flash white and add a louder ding when this ends' },
      ],
    }
  }
  if (c.selectedKinds.includes('clip')) {
    return {
      title: 'For the selected clip',
      items: [
        { label: 'Punch in', prompt: 'Punch in on this clip' },
        { label: 'Title on top', prompt: 'Add a bold title at the top of this clip that drops down in' },
        { label: 'Ding + flash at the end', prompt: 'Add a ding and a white flash at the end of this clip' },
        { label: 'Shake on the hit', prompt: 'Add a quick camera shake in the middle of this clip' },
        { label: 'Draw boxes to target things…', prompt: '' },
      ],
    }
  }
  const items: Suggestion[] = []
  if (c.copiedStyle) items.push({ label: `Paste "${c.copiedStyle.name}" style`, action: 'paste-style', primary: true })
  if (c.hasHistory) items.push({ label: 'Make it faster', prompt: 'Make it faster and punchier' }, { label: 'Undo that', action: 'undo' })
  items.push(
    { label: 'Cut pauses + punch-ins', prompt: 'Remove the pauses and make it punchy with punch-in zooms' },
    { label: c.hasTranscript ? 'Bold captions' : 'Captions (transcribe first)', prompt: 'Add bold pop captions' },
    { label: 'Vertical, under 60s', prompt: 'Make it vertical for TikTok, under 60 seconds' },
    { label: 'Day counter 0→100', prompt: 'Add a counter from day 0 to 100, exponential, top center, flash white at 100 with a louder ding' },
    { label: 'Warm cinematic look', prompt: 'Warmer, more cinematic color' },
  )
  if (c.hasTranscript) items.push({ label: '"#1, #2…" on each tip', prompt: 'Top left, drop down "#1", "#2"... every time I mention the tip number, slide up at the end of that clip, ding on each' })
  return { title: c.hasHistory ? 'Next' : 'Try', items: items.slice(0, 7) }
}

type SpeechRec = { lang: string; interimResults: boolean; continuous: boolean; start: () => void; stop: () => void; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null; onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null }
const SpeechCtor = (window as unknown as { SpeechRecognition?: new () => SpeechRec; webkitSpeechRecognition?: new () => SpeechRec }).SpeechRecognition
  ?? (window as unknown as { webkitSpeechRecognition?: new () => SpeechRec }).webkitSpeechRecognition

export function PromptBox({ presets, busy, aiOn, result, ctx, onSubmit, onAttach, onAction, live, onLive, drawing, onToggleDraw, onClearRegions }: Props) {
  const [text, setText] = useState('')
  const [presetId, setPresetId] = useState('')
  const [listening, setListening] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const recRef = useRef<SpeechRec | null>(null)

  const send = (prompt: string) => {
    if (!prompt.trim() || busy) return
    onSubmit(prompt.trim(), presetId || undefined)
    setText('')
  }

  const toggleMic = () => {
    if (!SpeechCtor) return
    if (live) onLive() // one microphone at a time
    if (recRef.current) { recRef.current.stop(); return }
    const rec = new SpeechCtor()
    rec.lang = navigator.language || 'en-US'
    rec.interimResults = true
    rec.continuous = false
    let finalText = ''
    rec.onresult = (e) => {
      let interim = ''
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i]
        if (r.isFinal) finalText = r[0].transcript
        else interim += r[0].transcript
      }
      setText(finalText || interim)
    }
    rec.onend = () => { recRef.current = null; setListening(false); if (finalText.trim()) send(finalText) }
    rec.onerror = () => { recRef.current = null; setListening(false) }
    recRef.current = rec
    setListening(true)
    rec.start()
  }

  const goLive = () => { if (!SpeechCtor) return; recRef.current?.stop(); onLive() }

  // "/" focuses the prompt, "M" talks to it (when not typing somewhere)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === '/') { e.preventDefault(); areaRef.current?.focus() }
      else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); if (e.shiftKey) goLive(); else toggleMic() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const sug = suggestionsFor(ctx, presets)
  const latest = [...presets].sort((a, b) => b.createdAt - a.createdAt)[0]
  const pick = (s: Suggestion) => {
    if (s.prompt === '') { onToggleDraw(); return }
    if (s.action === 'autoedit' && s.label.startsWith('In my') && latest) { onSubmit('Auto edit everything in this style', latest.id); return }
    if (s.action) onAction(s.action)
    else if (s.prompt) send(s.prompt)
  }

  return (
    <div className="prompt">
      {result && (
        <div className="prompt-result">
          <div className="prompt-result-head">{result.usedAI ? 'Claude made these changes' : 'Applied with built-in rules'}</div>
          <ul>{result.explanation.map((l, i) => <li key={i}>{l}</li>)}</ul>
        </div>
      )}
      <div className={`prompt-box ${listening ? 'listening' : ''}`}>
        <textarea
          ref={areaRef}
          value={text}
          placeholder={listening ? 'Listening… say what you want' : ctx.timelineEmpty && ctx.hasMedia ? 'Describe the video you want, e.g. "60 second TikTok, punchy, captions"' : 'Describe your edit…   ( / to type, M to talk )'}
          rows={2}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(text) } if (e.key === 'Escape') areaRef.current?.blur() }}
        />
        <div className="prompt-bar">
          <button className="icon" title="Add footage" onClick={() => fileRef.current?.click()}>📎</button>
          {SpeechCtor && (
            <button className={`icon mic ${listening ? 'on' : ''}`} title="Talk instead of typing (M)" onClick={toggleMic}>
              <svg viewBox="0 0 20 20" width="16" height="16"><rect x="7" y="2" width="6" height="10" rx="3" fill="currentColor" /><path d="M4 9a6 6 0 0 0 12 0M10 15v3" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg>
            </button>
          )}
          {SpeechCtor && <button className={`chip live ${live ? 'on' : ''}`} title="Keep talking while it edits: cut here, delete this, go to where she says… (Shift+M)" onClick={goLive}>{live ? 'Listening' : 'Talk to edit'}</button>}
          <button className={`icon region-btn ${drawing ? 'on' : ''}`} title="Draw boxes on the preview to point at things (e.g. which objects get a light sweep)" onClick={onToggleDraw}>
            <svg viewBox="0 0 20 20" width="16" height="16"><path d="M5 2v13h13M2 5h13v13" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg>
          </button>
          {ctx.regionCount > 0 && <button className="chip" onClick={onClearRegions} title="Clear boxes">{ctx.regionCount} box{ctx.regionCount > 1 ? 'es' : ''} ✕</button>}
          <input ref={fileRef} type="file" accept="video/*,audio/*,.mov,.mkv,.mts,.wav,.mp3,.m4a,.flac" multiple hidden onChange={(e) => { onAttach([...(e.target.files ?? [])]); e.target.value = '' }} />
          <select className="chip" value={presetId} onChange={(e) => setPresetId(e.target.value)} title="Style to use with this prompt">
            <option value="">No style</option>
            {presets.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.creator}</option>)}
          </select>
          {ctx.selectedKinds.length > 0 && <span className="chip">{ctx.selectedKinds.length} selected</span>}
          {!aiOn && <span className="chip warn" title="Set ANTHROPIC_API_KEY on the server for full natural-language editing">Rules mode</span>}
          <span className="spacer" />
          {busy && <span className="busy"><span className="spinner" />{busy}</span>}
          <button className="send" disabled={!text.trim() || !!busy} onClick={() => send(text)} title="Send (Enter)">↑</button>
        </div>
      </div>
      {!text && sug.items.length > 0 && (
        <div className="examples">
          <span className="ex-title">{sug.title}</span>
          {sug.items.map((s) => (
            <button
              key={s.label}
              className={`example ${s.primary ? 'primary-ex' : ''}`}
              disabled={!!busy}
              title={s.prompt ? `${s.prompt}\n(Click to run, right-click to edit first)` : undefined}
              onClick={() => pick(s)}
              onContextMenu={(e) => { if (s.prompt) { e.preventDefault(); setText(s.prompt); areaRef.current?.focus() } }}
            >{s.label}</button>
          ))}
        </div>
      )}
      {!text && !sug.items.length && <div className="examples"><span className="ex-title">{sug.title}</span></div>}
    </div>
  )
}
