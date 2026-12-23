import { useEffect, useState } from 'react'
import { api, type MemeInfo } from '../api'

/** Pick a meme, add words if you like, and put it in: full screen, or over the picture while the talking goes on. */
export function Memes({ at, busy, onInsert, onClose }: { at: string; busy: boolean; onInsert: (meme: string, cutaway: boolean, text: string) => void; onClose: () => void }) {
  const [list, setList] = useState<MemeInfo[] | null>(null)
  const [find, setFind] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const [top, setTop] = useState('')
  const [bottom, setBottom] = useState('')
  useEffect(() => { void api.memes().then(setList).catch(() => setList([])) }, [])
  const words = find.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = (list ?? []).filter((m) => words.every((w) => `${m.name} ${m.when}`.toLowerCase().includes(w)))
  const text = top.trim() ? `${top.trim()}\n${bottom.trim()}` : bottom.trim()
  return (
    <div className="modal" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal-card memes" onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}>
        <div className="memes-head">
          <h3>Memes</h3>
          <input autoFocus value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search by name or feeling: confused, cooking, petty" />
          <button className="icon" onClick={onClose} title="Close (Esc)">✕</button>
        </div>
        <div className="meme-grid">
          {!list && <p className="muted">Loading…</p>}
          {shown.map((m) => (
            <button key={m.id} className={picked === m.id ? 'on' : ''} onClick={() => setPicked(m.id)} title={m.when}>
              <img src={m.thumb} alt="" loading="lazy" /><span>{m.name}</span>
            </button>
          ))}
          {list && !shown.length && <p className="muted">Nothing matches.</p>}
        </div>
        <div className="memes-foot">
          <input value={top} onChange={(e) => setTop(e.target.value)} placeholder="Top words (optional)" />
          <input value={bottom} onChange={(e) => setBottom(e.target.value)} placeholder="Bottom words (optional)" />
          <button className="primary" disabled={!picked || busy} onClick={() => picked && onInsert(picked, true, text)} title="Shows the meme while the sound of the video keeps going">Over the talking</button>
          <button className="primary" disabled={!picked || busy} onClick={() => picked && onInsert(picked, false, text)} title="Drops the meme in between, full screen">Full screen</button>
        </div>
        <p className="hint">Goes in at the playhead ({at}). Your own: put clips or pictures in a folder called "memes" and link it. The well-known ones are stills from films, shows and photos that belong to their makers.</p>
      </div>
    </div>
  )
}
