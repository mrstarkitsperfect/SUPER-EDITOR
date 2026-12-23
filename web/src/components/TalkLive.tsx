import { useEffect, useRef, useState } from 'react'

interface Rec { lang: string; interimResults: boolean; continuous: boolean; start: () => void; abort: () => void; onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null; onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null }
const W = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec }
const Ctor = W.SpeechRecognition ?? W.webkitSpeechRecognition
export const canTalk = !!Ctor

export interface TalkLine { id: number; heard: string; reply: string; state: 'done' | 'working' | 'ask' | 'miss' }

/** Stays on and listens while you work. What each sentence does is decided by onSay. */
export function TalkLive({ lines, playing, onSay, onClose }: { lines: TalkLine[]; playing: boolean; onSay: (s: string) => void; onClose: () => void }) {
  const [hearing, setHearing] = useState('')
  const [trouble, setTrouble] = useState('')
  const say = useRef(onSay)
  say.current = onSay

  useEffect(() => {
    if (!Ctor) return
    let on = true, quick = 0, timer = 0, rec: Rec | null = null
    const begin = () => {
      if (!on) return
      const began = Date.now()
      const r = (rec = new Ctor())
      r.lang = navigator.language || 'en-US'
      r.interimResults = true
      r.continuous = true
      r.onresult = (e) => {
        if (!on) return
        let part = ''
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const t = e.results[i][0].transcript
          if (e.results[i].isFinal) { if (t.trim()) say.current(t.trim()) } else part += t
        }
        setTrouble('')
        setHearing(part)
      }
      r.onerror = (e) => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { on = false; setTrouble('The browser is blocking the microphone. Click the icon left of the address, allow the microphone, then turn this on again.') }
        else if (e.error === 'audio-capture') { on = false; setTrouble('No microphone found. Plug one in, then turn this on again.') }
        else if (e.error === 'network') setTrouble('Speech recognition needs the internet. Trying again…')
      }
      // browsers end a session after some silence: start the next one, slower if it keeps failing
      r.onend = () => { setHearing(''); if (!on) return; quick = Date.now() - began < 1500 ? quick + 1 : 0; timer = window.setTimeout(begin, Math.min(8000, 150 * 2 ** quick)) }
      try { r.start() } catch { timer = window.setTimeout(begin, 1000) }
    }
    begin()
    return () => { on = false; clearTimeout(timer); rec?.abort() }
  }, [])

  return (
    <div className="talk" role="status">
      <div className="talk-head">
        <span className={`talk-dot ${trouble ? 'off' : ''}`} />
        <b>{trouble ? 'Not listening' : playing ? 'Playing. Say "stop", or start with "Choppa"' : 'Listening'}</b>
        <span className="spacer" />
        <button className="small ghost" onClick={onClose} title='Or say "stop listening"'>Turn off</button>
      </div>
      {trouble && <p className="talk-trouble">{trouble}</p>}
      {lines.slice(-4).map((l) => <div key={l.id} className={`talk-line ${l.state}`}><span>{l.heard}</span><em>{l.reply}</em></div>)}
      {hearing ? <div className="talk-line now"><span>{hearing}</span></div>
        : !lines.length && !trouble && <p className="muted">Try "cut here", "delete this clip", "go to where she says garlic bread", "make it louder", or ask for any edit.</p>}
      <p className="talk-note">Your browser turns speech into text, and may use its maker's servers to do it.</p>
    </div>
  )
}
