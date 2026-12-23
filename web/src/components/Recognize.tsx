import { useEffect, useRef, useState } from 'react'
import type { Recognized, VideoGuess } from '../../../shared/types'
import { api } from '../api'

interface Props {
  /** Changes when the footage does, so it looks again. */
  footage: string
  /** Footage came in while this page was open: a clear answer may start by itself. */
  fresh: boolean
  busy: boolean
  picked: string
  onPick: (g: VideoGuess) => void
  onMake: (g: VideoGuess) => void
}

const WAIT = 20

/** "This looks like a reality show": says what the footage is, and makes it, or offers the few things it could be. */
export function Recognize({ footage, fresh, busy, picked, onPick, onMake }: Props) {
  const [found, setFound] = useState<Recognized | null>(null)
  const [left, setLeft] = useState<number | null>(null)
  const [held, setHeld] = useState(false)
  const make = useRef(onMake)
  useEffect(() => { make.current = onMake }, [onMake])

  useEffect(() => {
    let off = false
    // clips arrive one by one: wait for a quiet moment before looking
    let t = setTimeout(function look() {
      api.recognize().then((r) => { if (off) return; setFound(r); if (r.pending || fresh) t = setTimeout(look, 6000) }).catch(() => { if (!off) setFound(null) })
    }, 1200)
    return () => { off = true; clearTimeout(t) }
  }, [footage, fresh])

  const best = found?.options[0], ready = !found?.pending
  const first = useRef(best)
  useEffect(() => { first.current = best }, [best])
  const counting = !!best && !!found?.clear && ready && fresh && !busy && !held
  useEffect(() => {
    if (!counting) { setLeft(null); return }
    let n = WAIT
    setLeft(n)
    const t = setInterval(() => { n--; setLeft(n); if (n <= 0) { clearInterval(t); setHeld(true); if (first.current) make.current(first.current) } }, 1000)
    return () => clearInterval(t)
  }, [counting])
  // typing or picking something means they have their own idea: don't start over it
  useEffect(() => {
    if (!counting) return
    const stop = (e: Event) => { if (!(e.target as HTMLElement).closest?.('.rec-go')) setHeld(true) }
    window.addEventListener('keydown', stop)
    window.addEventListener('pointerdown', stop)
    return () => { window.removeEventListener('keydown', stop); window.removeEventListener('pointerdown', stop) }
  }, [counting])

  if (!found || !best) return null
  const shape = found.aspect === '9:16' ? ' Filmed upright, so it will be 9:16.' : found.aspect === '16:9' ? ' Filmed wide, so it will be 16:9.' : ''
  return (
    <div className="rec" role="region" aria-label="What this footage looks like">
      <strong>{found.clear ? `This looks like a ${best.name.toLowerCase()}` : found.options.length > 1 ? 'I think this is one of these' : `This could be a ${best.name.toLowerCase()}`}</strong>
      <span className="muted">{ready ? shape.trim() : `First look, while the clips are still being studied.${shape}`}</span>
      <ul>
        {found.options.map((g, i) => (
          <li key={g.mode} className={picked === g.mode ? 'on' : ''}>
            <button className="rec-pick" onClick={() => onPick(g)} title="Pick this, then add your notes below">
              <b>{g.name}</b><span>{g.why}</span>{g.story && <span className="muted">{g.story}</span>}
            </button>
            <button className={`rec-go small ${i === 0 ? 'primary' : ''}`} disabled={busy} onClick={() => { setHeld(true); onMake(g) }}>{i === 0 && left != null ? `Make it (${left})` : 'Make it'}</button>
          </li>
        ))}
      </ul>
      {left != null && <span className="muted">Starting by itself in {left} seconds. Click or type anywhere to hold it.</span>}
    </div>
  )
}
