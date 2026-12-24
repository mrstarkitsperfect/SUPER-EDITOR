import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClipItem, ClipSuggestion, EditResult, ExportResult, MulticamGroup, Region, SyncMethod, Timeline } from '../../shared/types'
import { api, isMediaFile, isVideoLink, waitJob, type AppState, type GroupChange } from './api'
import { MulticamEditor } from './components/MulticamEditor'
import { Memes } from './components/Memes'
import { AutoEdit, type AutoEditOptions } from './components/AutoEdit'
import { Activity, type Upload } from './components/Activity'
import { StylePanel } from './components/StylePanel'
import type { BinTab } from './components/MediaBin'
import { Inspector } from './components/Inspector'
import { MediaBin } from './components/MediaBin'
import { MulticamStrip } from './components/MulticamStrip'
import { Preview } from './components/Preview'
import { PromptBox } from './components/PromptBox'
import { TalkLive, type TalkLine } from './components/TalkLive'
import { findSaid, understand } from './talk'
import { bytes, FileBrowser, StoragePanel } from './components/Storage'
import { Icon } from './components/Icon'
import { TimelineView, type Tool } from './components/TimelineView'
import { ContextMenu, type MenuEntry } from './components/ContextMenu'
import { allIds, closeGaps, copyItems, duplicateItems, editPoints, FRAME, nudge, pasteItems, removePauses, rippleDelete, splitSelected, trimToPlayhead, type Clipboard } from './edit'
import { ClipsPage } from './pages/ClipsPage'
import { SchedulePage } from './pages/SchedulePage'
import { StylesPage } from './pages/StylesPage'
import { deleteItems, duration, ensureTrack, findItem, fmt, itemAt, mainAngleOf, splitAt, timelineWords, uid } from './timeline'

type Tab = 'edit' | 'clips' | 'styles' | 'schedule'
interface Toast { id: number; msg: string; kind: 'error' | 'ok' | 'info' }

export default function App() {
  const [state, setState] = useState<AppState | null>(null)
  const [tab, setTab] = useState<Tab>('edit')
  const [tl, setTl] = useState<Timeline | null>(null)
  const [past, setPast] = useState<Timeline[]>([])
  const [future, setFuture] = useState<Timeline[]>([])
  const [playhead, setPlayhead] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  /** A click on words in the picture selects them; a double click puts the cursor in their text box. */
  const pickText = (id: string, type: boolean) => {
    setSelected([id])
    if (type) { setPlaying(false); setTimeout(() => { const el = document.getElementById('text-words') as HTMLTextAreaElement | null; el?.focus(); el?.select() }, 60) }
  }
  const [progress, setProgress] = useState<Record<string, string>>({})
  const [promptBusy, setPromptBusy] = useState<string | null>(null)
  const [promptResult, setPromptResult] = useState<EditResult | null>(null)
  const [exporting, setExporting] = useState<string | null>(null)
  const [exported, setExported] = useState<ExportResult | null>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [uploads, setUploads] = useState<Upload[]>([])
  const [activityOpen, setActivityOpen] = useState(false)
  const [running, setRunning] = useState(0)
  const lastRunning = useRef(0)
  const active = uploads.filter((u) => u.stage === 'Uploading' || u.stage === 'Reading video')
  const uploading = active.length ? { label: active.length > 1 ? `${active.length} videos` : active[0].label, pct: Math.round(active.reduce((s, u) => s + u.pct, 0) / active.length), stage: active.every((u) => u.stage === 'Reading video') ? 'Reading video' : 'Uploading' } : null
  const [drawing, setDrawing] = useState(false)
  const [regions, setRegions] = useState<Region[]>([])
  const [history, setHistory] = useState<{ prompt: string; explanation: string[] }[]>([])
  const [binTab, setBinTab] = useState<BinTab>('media')
  const [copiedStyleId, setCopiedStyleId] = useState<string | null>(null)
  const [incomingRef, setIncomingRef] = useState<{ url?: string; file?: File; n: number } | null>(null)
  const [memesOpen, setMemesOpen] = useState(false)
  const [memeBusy, setMemeBusy] = useState(false)
  const [autoOpen, setAutoOpen] = useState<{ presetId?: string } | null>(null)
  const [helpOpen, setHelpOpen] = useState(false)
  const [linkOpen, setLinkOpen] = useState(false)
  const [storageOpen, setStorageOpen] = useState(false)
  const editFile = useRef<HTMLInputElement>(null)
  const [relinkId, setRelinkId] = useState<string | null>(null)
  const [mcEditId, setMcEditId] = useState<string | null>(null)
  // DaVinci-style multicam view: every angle large on the left, the program on the right
  const [mcView, setMcViewRaw] = useState(() => { try { return localStorage.getItem('choppa.mcView') !== '0' } catch { return true } })
  const setMcView = (v: boolean) => { setMcViewRaw(v); try { localStorage.setItem('choppa.mcView', v ? '1' : '0') } catch { /* private mode */ } }
  const [approved, setApproved] = useState<string | null>(null)
  const readyPosts = useRef<Set<string> | null>(null)

  const notify = useCallback((msg: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t, { id, msg, kind }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 15000 : 3500)
  }, [])

  const refresh = useCallback(async () => {
    const s = await api.state()
    setState(s)
    setTl((cur) => cur ?? s.timeline)
    // tell the user when a scheduled post is ready to go out
    const ready = new Set(s.posts.filter((p) => p.status === 'ready').map((p) => p.id))
    if (readyPosts.current) {
      for (const p of s.posts) {
        if (ready.has(p.id) && !readyPosts.current.has(p.id)) {
          notify(`Time to post "${p.title || 'your video'}". Open Schedule to download it and copy the caption.`, 'ok')
          if ('Notification' in window && Notification.permission === 'granted') new Notification('Stark Choppa: time to post', { body: p.title || p.caption })
        }
      }
    }
    readyPosts.current = ready
  }, [notify])

  // when background work (analysis, previews) finishes, pick up its results
  const onRunning = useCallback((n: number) => {
    if (n < lastRunning.current) void refresh().catch(() => {})
    lastRunning.current = n
    setRunning(n)
  }, [refresh])

  const pickAI = useCallback(async (mode: 'free' | 'claude') => {
    try {
      const i = await api.setAI(mode)
      notify(i.problem ?? (mode === 'claude' ? 'Claude does the thinking now, billed to your Claude key. Switch back to Free AI any time.' : 'The free AI on this computer does the thinking now. Nothing is billed.'), i.problem ? 'error' : 'ok')
      await refresh()
    } catch (e) { notify((e as Error).message, 'error') }
  }, [notify, refresh])
  useEffect(() => {
    void refresh().catch((e) => notify(`Can't reach the Stark Choppa server: ${(e as Error).message}`, 'error'))
    const iv = setInterval(() => void refresh().catch(() => {}), 30_000)
    return () => clearInterval(iv)
  }, [refresh, notify])

  // persist timeline edits (debounced)
  useEffect(() => {
    if (!tl) return
    const t = setTimeout(() => void api.saveTimeline(tl).catch(() => {}), 600)
    return () => clearTimeout(t)
  }, [tl])

  const change = useCallback((fn: (d: Timeline) => void, commit = true) => {
    setTl((cur) => {
      if (!cur) return cur
      const draft = structuredClone(cur)
      fn(draft)
      if (commit) {
        setPast((p) => [...p.slice(-80), cur])
        setFuture([])
      }
      return draft
    })
  }, [])

  const replaceTimeline = useCallback((next: Timeline) => {
    setTl((cur) => {
      if (cur) setPast((p) => [...p.slice(-80), cur])
      setFuture([])
      return next
    })
  }, [])

  const undo = useCallback(() => {
    setPast((p) => {
      if (!p.length) return p
      setTl((cur) => { if (cur) setFuture((f) => [cur, ...f]); return p[p.length - 1] })
      return p.slice(0, -1)
    })
  }, [])
  const redo = useCallback(() => {
    setFuture((f) => {
      if (!f.length) return f
      setTl((cur) => { if (cur) setPast((p) => [...p, cur]); return f[0] })
      return f.slice(1)
    })
  }, [])

  const sources = { media: state?.media ?? [], multicams: state?.multicams ?? [] }
  const v1 = tl?.tracks.find((t) => t.id === 'V1')
  const clipUnder = v1 ? (itemAt(v1, playhead) as ClipItem | undefined) : undefined
  const mcGroup = clipUnder?.multicamId ? sources.multicams.find((g) => g.id === clipUnder.multicamId) : undefined

  const switchAngle = useCallback((angle: number) => {
    if (!clipUnder?.multicamId) return
    change((d) => {
      const v = d.tracks.find((t) => t.id === 'V1')!
      const cur = itemAt(v, playhead)
      if (!cur || cur.type !== 'clip') return
      // cut at the playhead and switch everything after it (until the next cut) to the new angle
      const rightId = playhead - cur.start > 0.1 ? splitAt(d, 'V1', playhead) : cur.id
      const right = v.items.find((i) => i.id === rightId)
      if (right?.type === 'clip') right.angle = angle
    })
  }, [clipUnder, playhead, change])

  // ---------- timeline editing (shortcuts, toolbar, right-click) ----------
  const [tool, setTool] = useState<Tool>('select')
  const [snap, setSnap] = useState(true)
  const [menu, setMenu] = useState<{ x: number; y: number; time: number; trackId: string; itemId?: string } | null>(null)
  const clipboard = useRef<Clipboard | null>(null)
  const [canPaste, setCanPaste] = useState(false)
  /** Which copy is newer, so Ctrl+V pastes what you copied last. */
  const lastCopy = useRef<'clips' | 'style' | null>(null)

  /** Run an edit on a copy of the timeline and keep the result (one undo step). */
  const editNow = <R,>(fn: (d: Timeline) => R): R | undefined => {
    if (!tl) return undefined
    const draft = structuredClone(tl)
    const r = fn(draft)
    replaceTimeline(draft)
    return r
  }
  const copySel = (ids = selected) => {
    if (!tl || !ids.length) return false
    const cb = copyItems(tl, ids)
    if (!cb) return false
    clipboard.current = cb
    lastCopy.current = 'clips'
    setCanPaste(true)
    return true
  }
  const pasteAt = (at = playhead) => {
    if (!clipboard.current) return
    const ids = editNow((d) => pasteItems(d, clipboard.current!, at))
    if (ids) setSelected(ids)
  }
  const command = (c: 'split' | 'delete' | 'ripple-delete' | 'copy' | 'cut' | 'paste' | 'duplicate' | 'close-gaps', at = playhead, ids = selected) => {
    if (!tl) return
    if (c === 'split') editNow((d) => splitSelected(d, ids, at))
    else if (c === 'copy') { if (copySel(ids)) notify(`Copied ${ids.length} item${ids.length > 1 ? 's' : ''}. Ctrl+V pastes at the playhead.`, 'info') }
    else if (c === 'cut') { if (copySel(ids)) { editNow((d) => deleteItems(d, new Set(ids))); setSelected([]) } }
    else if (c === 'paste') pasteAt(at)
    else if (c === 'duplicate') { const n = editNow((d) => duplicateItems(d, ids)); if (n?.length) setSelected(n) }
    else if (c === 'delete') { editNow((d) => deleteItems(d, new Set(ids))); setSelected([]) }
    else if (c === 'ripple-delete') { editNow((d) => rippleDelete(d, ids)); setSelected([]) }
    else if (c === 'close-gaps') editNow((d) => closeGaps(d, ids.length ? d.tracks.filter((t) => t.items.some((i) => ids.includes(i.id))).map((t) => t.id) : undefined))
  }

  /** Right-click menu: the standard edits, plus Stark Choppa's own tools for what you clicked. */
  const menuEntries = (m: { time: number; trackId: string; itemId?: string }): MenuEntry[] => {
    if (!tl) return []
    const ids = m.itemId ? (selected.includes(m.itemId) ? selected : [m.itemId]) : []
    const item = m.itemId ? findItem(tl, m.itemId) : undefined
    const n = ids.length
    const out: MenuEntry[] = []
    if (n) {
      out.push(
        { label: 'Split here', hint: 'S', onClick: () => command('split', m.time, ids) },
        { label: n > 1 ? `Cut ${n} items` : 'Cut', hint: 'X', onClick: () => command('cut', m.time, ids) },
        { label: n > 1 ? `Copy ${n} items` : 'Copy', hint: 'Ctrl+C', onClick: () => command('copy', m.time, ids) },
        { label: 'Paste here', hint: 'Ctrl+V', disabled: !canPaste, onClick: () => pasteAt(m.time) },
        { label: 'Duplicate', hint: 'Ctrl+D', onClick: () => command('duplicate', m.time, ids) },
        { label: 'Delete', hint: 'Del', onClick: () => command('delete', m.time, ids) },
        { label: 'Delete and close the gap', hint: 'Shift+Del', onClick: () => command('ripple-delete', m.time, ids) },
      )
    } else {
      out.push(
        { label: 'Paste here', hint: 'Ctrl+V', disabled: !canPaste, onClick: () => pasteAt(m.time) },
        { label: 'Select all', hint: 'Ctrl+A', onClick: () => setSelected(allIds(tl)) },
        { label: `Close gaps on ${m.trackId}`, onClick: () => editNow((d) => closeGaps(d, [m.trackId])) },
      )
      if (m.trackId.startsWith('V') && m.trackId !== 'V1') {
        out.push(
          { label: 'Add text here', onClick: () => { const id = uid(); editNow((d) => { ensureTrack(d, m.trackId).items.push({ id, type: 'text', start: Math.round(m.time * 100) / 100, duration: 2.5, text: 'Your text', position: 'top-center', size: 9, color: '#ffffff', bold: true, animIn: 'drop-down', animOut: 'slide-up' }) }); setSelected([id]) } },
          { label: 'Add a white flash here', onClick: () => editNow((d) => { ensureTrack(d, m.trackId).items.push({ id: uid(), type: 'flash', start: Math.round(m.time * 100) / 100, duration: 0.25, color: '#ffffff' }) }) },
        )
      }
    }
    const clips = ids.map((id) => findItem(tl, id)).filter((i): i is ClipItem => i?.type === 'clip')
    if (clips.length) {
      out.push({ kind: 'heading', label: 'Stark Choppa tools' })
      out.push({ label: 'Remove pauses in this clip', hint: 'local', onClick: () => {
        const cut = editNow((d) => removePauses(d, clips.map((c) => c.id), sources))
        notify(cut ? `Removed ${cut.toFixed(1)}s of pauses` : 'No pauses longer than 0.5s in that clip', cut ? 'ok' : 'info')
      } })
      const zoomed = clips.every((c) => c.zoom > 1.01)
      out.push({ label: zoomed ? 'Reset zoom' : 'Punch in (1.15×)', onClick: () => editNow((d) => { for (const c of clips) { const x = findItem(d, c.id); if (x?.type === 'clip') x.zoom = zoomed ? 1 : 1.15 } }) })
      const muted = clips.every((c) => c.volume === 0)
      out.push({ label: muted ? 'Unmute' : 'Mute', onClick: () => editNow((d) => { for (const c of clips) { const x = findItem(d, c.id); if (x?.type === 'clip') x.volume = muted ? 1 : 0 } }) })
      const g = clips[0].multicamId ? sources.multicams.find((x) => x.id === clips[0].multicamId) : undefined
      if (g) {
        g.angles.forEach((a, i) => {
          if (state?.media.find((mm) => mm.id === a.assetId)?.hasVideo === false) return
          out.push({ label: `Switch to ${a.label}`, hint: String(i + 1), disabled: clips.every((c) => (c.angle ?? 0) === i), onClick: () => editNow((d) => { for (const c of clips) { const x = findItem(d, c.id); if (x?.type === 'clip') x.angle = i } }) })
        })
      }
    }
    if (n) {
      const ai = (label: string, prompt: string) => ({ label, onClick: () => void runPrompt(prompt, undefined, ids) })
      out.push({ kind: 'heading', label: state?.capabilities.ai ? 'Ask for anything' : 'Quick adds' })
      if (item?.type === 'text') out.push(ai('Drop in, slide out', 'Make this drop down in and slide up out'), ai('Flash + ding at the end', 'Flash white and add a louder ding when this ends'))
      else out.push(
        ai('Bold title on top', 'Add a bold title at the top of this clip that drops down in'),
        ai('Ding + flash at the end', 'Add a ding and a white flash at the end of this clip'),
        ai('Shake on the hit', 'Add a quick camera shake in the middle of this clip'),
      )
      out.push({ label: 'Describe something else…', hint: '/', onClick: () => (document.querySelector('.prompt textarea') as HTMLTextAreaElement | null)?.focus() })
    }
    return out
  }

  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {})
  keyRef.current = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName
    if (e.key === 'Escape' && talking) setTalking(false)
    if (tab !== 'edit' || mcEditId || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement)?.isContentEditable) return
    const mod = e.metaKey || e.ctrlKey
    const k = e.key.toLowerCase()
    const done = () => e.preventDefault()
    if (e.key === ' ') { done(); setPlaying((p) => !p) }
    else if (mod && k === 'z') { done(); if (e.shiftKey) redo(); else undo() }
    else if (mod && k === 'y') { done(); redo() }
    else if (mod && k === 'a') { done(); if (tl) setSelected(allIds(tl)) }
    else if (mod && k === 'c') { if (selected.length) { done(); command('copy') } }
    else if (mod && k === 'x') { if (selected.length) { done(); command('cut') } }
    else if (mod && k === 'd') { done(); command('duplicate') }
    else if (mod && k === 'k') { done(); command('split') }
    else if (mod) return // leave Ctrl+V to the paste handler, and browser shortcuts alone
    else if (k === 'x') { if (selected.length) command('cut') }
    else if (k === 's') command('split')
    else if (e.key === 'Delete' || e.key === 'Backspace') { if (selected.length) { done(); command(e.shiftKey ? 'ripple-delete' : 'delete') } }
    else if (k === 'q' || k === 'w') { editNow((d) => trimToPlayhead(d, selected, playhead, k === 'q' ? 'start' : 'end')) }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      done()
      if (!tl) return
      const pts = editPoints(tl)
      const next = e.key === 'ArrowDown' ? pts.find((p) => p > playhead + 0.01) : [...pts].reverse().find((p) => p < playhead - 0.01)
      if (next != null) { setPlaying(false); setPlayhead(next) }
    }
    else if (e.key === ',' || e.key === '.') { if (selected.length) editNow((d) => nudge(d, selected, (e.key === ',' ? -1 : 1) * FRAME * (e.shiftKey ? 10 : 1))) }
    else if (k === 'j') { setPlaying(false); setPlayhead((t) => Math.max(0, t - 2)) }
    else if (k === 'k') setPlaying(false)
    else if (k === 'l') setPlaying(true)
    else if (k === 'v') setTool('select')
    else if (k === 'b' || k === 'c') setTool((t) => (t === 'blade' ? 'select' : 'blade'))
    else if (k === 'n') { setSnap((v) => { notify(v ? 'Snapping off' : 'Snapping on', 'info'); return !v }) }
    else if (/^[1-9]$/.test(e.key) && mcGroup && Number(e.key) <= mcGroup.angles.length && state?.media.find((m) => m.id === mcGroup.angles[Number(e.key) - 1].assetId)?.hasVideo !== false) switchAngle(Number(e.key) - 1)
    else if (e.key === 'ArrowLeft') setPlayhead((t) => Math.max(0, t - (e.shiftKey ? 1 : FRAME)))
    else if (e.key === 'ArrowRight') setPlayhead((t) => t + (e.shiftKey ? 1 : FRAME))
    else if (e.key === 'Home') setPlayhead(0)
    else if (e.key === 'End') { if (tl) setPlayhead(duration(tl)) }
    else if (k === 'a') { done(); setAutoOpen({}) }
    else if (e.key === '?') setHelpOpen((h) => !h)
    else if (e.key === 'Escape') { setHelpOpen(false); setAutoOpen(null); setSelected([]); setTool('select'); setMenu(null) }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyRef.current(e)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Dropping files anywhere imports them, instead of the browser opening the video in a new tab.
  const uploadRef = useRef<(f: File[]) => void>(() => {})
  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files')
    const over = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault() }
    const drop = (e: DragEvent) => {
      if (!hasFiles(e) || e.defaultPrevented) return
      e.preventDefault()
      uploadRef.current([...(e.dataTransfer?.files ?? [])])
    }
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => { window.removeEventListener('dragover', over); window.removeEventListener('drop', drop) }
  }, [])

  // ---------- actions ----------
  const upload = async (all: File[]) => {
    const files = all.filter(isMediaFile)
    const skipped = all.length - files.length
    if (skipped) notify(`Skipped ${skipped} file${skipped > 1 ? 's' : ''} that ${skipped > 1 ? "aren't video or audio" : "isn't video or audio"}`, 'error')
    if (!files.length) return
    setActivityOpen(true)
    // one request per file: each gets its own progress, and one bad file doesn't sink the rest
    await Promise.all(files.map(async (file) => {
      const uid = `${Date.now()}-${Math.random()}`
      const set = (patch: Partial<Upload>) => setUploads((list) => list.map((u) => (u.id === uid ? { ...u, ...patch } : u)))
      setUploads((list) => [...list, { id: uid, label: file.name, size: file.size, pct: 0, stage: 'Uploading', startedAt: Date.now() }])
      try {
        const res = await api.upload([file], (f) => set({ pct: Math.round(f * 100), stage: f >= 1 ? 'Reading video' : 'Uploading' }))
        set({ stage: 'Done', pct: 100 })
        await refresh()
        trackAnalysis(res)
      } catch (e) {
        set({ stage: 'Failed', error: (e as Error).message })
        notify((e as Error).message.startsWith(file.name) ? (e as Error).message : `${file.name}: ${(e as Error).message}`, 'error')
      }
    }))
  }

  uploadRef.current = upload

  const append = async (src: { assetId?: string; multicamId?: string }) => {
    if (!tl) return
    replaceTimeline(await api.append(tl, src))
  }

  const dropOnTimeline = (data: { assetId?: string; multicamId?: string; sfx?: string }, trackId: string, time: number) => {
    if (data.sfx) {
      const info = state?.sfx.find((s) => s.id === data.sfx)
      change((d) => {
        const tr = trackId.startsWith('A') && trackId !== 'A1' ? ensureTrack(d, trackId) : ensureTrack(d, 'A2')
        tr.items.push({ id: uid(), type: 'sfx', start: Math.round(time * 100) / 100, duration: info?.duration ?? 1, sound: data.sfx!, volume: 1 })
      })
    } else if (data.assetId && state?.media.find((m) => m.id === data.assetId)?.hasVideo === false) {
      // audio files (music, voice-over) go on an audio track where they were dropped
      const asset = state.media.find((m) => m.id === data.assetId)!
      change((d) => {
        const tr = trackId.startsWith('A') && trackId !== 'A1' ? ensureTrack(d, trackId) : ensureTrack(d, 'A2')
        tr.items.push({ id: uid(), type: 'audio', assetId: asset.id, start: Math.round(time * 100) / 100, duration: asset.duration, srcIn: 0, volume: 0.6, fadeIn: 1, fadeOut: 2, duck: true })
      })
    } else void append(data)
  }

  // a file that plays black in the browser (ProRes, 10-bit, HEVC...) gets a light preview copy; exports keep the original
  const previewAsked = useRef(new Set<string>())
  const fixUnplayable = useCallback((id: string) => {
    if (previewAsked.current.has(id)) return
    previewAsked.current.add(id)
    void (async () => {
      const a = (await api.state()).media.find((m) => m.id === id)
      if (!a) return
      try {
        const { jobId } = await api.makePreview(id)
        if (!jobId) { await refresh(); return }
        notify(`${a.name} can't play in the browser, so it shows black. Making a light preview copy to edit with; exports still use the full-quality original.`, 'info')
        await waitJob(jobId)
        await refresh()
        notify(`${a.name} is ready to view`, 'ok')
      } catch (e) { notify((e as Error).message, 'error') }
    })()
  }, [refresh, notify])

  const updateMulticam = async (id: string, patch: Partial<MulticamGroup>) => {
    // show it right away, then save
    setState((st) => st && { ...st, multicams: st.multicams.map((g) => (g.id === id ? { ...g, ...patch } : g)) })
    try {
      const g = await api.updateMulticam(id, patch)
      setState((st) => st && { ...st, multicams: st.multicams.map((x) => (x.id === id ? g : x)) })
    } catch (e) { notify((e as Error).message, 'error'); void refresh() }
  }
  const matchColors = async (id: string, ref: number) => {
    try {
      const { jobId } = await api.matchColors(id, ref)
      await waitJob(jobId)
      await refresh()
      notify('Cameras color matched', 'ok')
    } catch (e) { notify((e as Error).message, 'error') }
  }

  const timelineEmpty = !tl || tl.tracks.every((t) => !t.items.length)

  const runAutoEdit = async (o: AutoEditOptions) => {
    setAutoOpen(null)
    setTab('edit')
    setPromptBusy('Starting')
    setPromptResult(null)
    try {
      const { jobId } = await api.autoEdit(o)
      const r = await waitJob<EditResult>(jobId, (_p, m) => setPromptBusy(m))
      replaceTimeline(r.timeline)
      await refresh() // a series brings several videos to switch between
      setPromptResult(r)
      setPlayhead(0)
      setSelected([])
      setHistory((h) => [...h.slice(-5), { prompt: o.prompt ?? 'Auto edit', explanation: r.explanation }])
      return r.explanation[0] ?? 'Done'
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setPromptBusy(null)
    }
  }

  const runPrompt = async (prompt: string, presetId?: string, ids: string[] = selected) => {
    if (!tl) return
    if (timelineEmpty && state?.media.length) {
      const looksLikeAuto = /^auto edit/i.test(prompt)
      return runAutoEdit({ presetId, maxDuration: null, captions: !!state.capabilities.transcription && /caption|subtitle|tiktok|reels|shorts/i.test(prompt), prompt: looksLikeAuto ? undefined : prompt })
    }
    setPromptBusy('Sending')
    setPromptResult(null)
    try {
      const { jobId } = await api.prompt({ prompt, timeline: tl, presetId, selectedItemIds: ids, playhead, regions, history })
      const r = await waitJob<EditResult>(jobId, (_p, m) => setPromptBusy(m))
      await refresh() // a request can bring new files with it: memes, songs, scenes
      replaceTimeline(r.timeline)
      setPromptResult(r)
      setHistory((h) => [...h.slice(-5), { prompt, explanation: r.explanation }])
      setRegions([])
      setDrawing(false)
      return r.explanation[0] ?? 'Done'
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setPromptBusy(null)
    }
  }

  /** Acts out what is said in a clip, tries another idea, or takes the scene off again. */
  const scene = async (start: number, end: number, o: { wish?: string; plain?: boolean } = {}) => {
    if (!tl) return
    setPromptBusy(o.plain ? 'Putting the plain shots back' : 'Coming up with an idea')
    try {
      const { jobId } = await api.scene({ timeline: tl, start, end, ...o })
      const r = await waitJob<EditResult>(jobId, (_p, m) => setPromptBusy(m))
      await refresh()
      replaceTimeline(r.timeline)
      setPromptResult(r)
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setPromptBusy(null)
    }
  }

  /** Found clips, finished one by one as shorts. */
  const makeClips = async (assetId: string, clips: ClipSuggestion[], prompt?: string) => {
    setTab('edit')
    setPromptBusy('Starting')
    try {
      const { jobId } = await api.makeClips({ assetId, clips, prompt })
      const r = await waitJob<EditResult>(jobId, (_p, m) => setPromptBusy(m))
      await refresh()
      replaceTimeline(r.timeline)
      setPlayhead(0)
      setPromptResult(r)
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setPromptBusy(null)
    }
  }

  // ---------- talk to edit ----------
  const [talking, setTalking] = useState(false)
  const [talkLines, setTalkLines] = useState<TalkLine[]>([])
  const talkId = useRef(0)
  /** Said while something else is running: done in order once it finishes, so nothing gets overwritten. */
  const talkQueue = useRef<{ raw: string; id: number }[]>([])
  const talkConfirm = useRef<{ text: string; run: () => void } | null>(null)
  const talkBusy = useRef(false)
  const line = (id: number, heard: string, reply: string, st: TalkLine['state'] = 'done') =>
    setTalkLines((l) => (l.some((x) => x.id === id) ? l.map((x) => (x.id === id ? { ...x, reply, state: st } : x)) : [...l.slice(-20), { id, heard, reply, state: st }]))

  const onSay = (raw: string, again?: number) => {
    if (!tl || !state) return
    const c = understand(raw, playing)
    if (!c) return
    const id = again ?? ++talkId.current
    const tell = (reply: string, st?: TalkLine['state']) => line(id, raw, reply, st)
    const held = talkConfirm.current
    if (held && c.do === 'yes') { talkConfirm.current = null; tell('Okay, doing it'); held.run(); return }
    if (held && (c.do === 'no' || c.do === 'cancel')) { talkConfirm.current = null; tell('Left as it was'); return }
    if (c.do === 'yes' || c.do === 'no') return
    talkConfirm.current = null

    // moving around always works, even while an edit is being made
    const go = (t: number, reply: string) => { setPlaying(false); setPlayhead(Math.max(0, Math.min(duration(tl), t))); tell(reply) }
    if (c.do === 'pause') { setPlaying(false); tell('Paused'); return }
    if (c.do === 'play') { setPlaying(true); tell('Playing'); return }
    if (c.do === 'sleep') { setTalking(false); return }
    if (c.do === 'goto') { go(c.at, `At ${fmt(c.at, false)}`); return }
    if (c.do === 'end') { go(duration(tl), 'At the end'); return }
    if (c.do === 'move') { go(playhead + c.by, `${c.by > 0 ? 'Forward' : 'Back'} ${Math.abs(c.by)} seconds`); return }
    if (c.do === 'cut') {
      const cuts = (v1?.items ?? []).map((i) => i.start).sort((a, b) => a - b)
      const t = c.dir > 0 ? cuts.find((x) => x > playhead + 0.02) : [...cuts].reverse().find((x) => x < playhead - 0.02)
      if (t == null) tell(c.dir > 0 ? 'This is the last one' : 'This is the first one', 'miss'); else go(t, c.dir > 0 ? 'Next cut' : 'Previous cut')
      return
    }
    if (c.do === 'find') {
      const t = findSaid(timelineWords(tl, sources), c.words, playhead)
      if (t == null) tell(`Couldn't find "${c.words}" in this edit`, 'miss'); else go(t - 0.1, `Found it at ${fmt(t, false)}`)
      return
    }
    if (c.do === 'cancel') { const n = talkQueue.current.length; talkQueue.current.forEach((q) => line(q.id, q.raw, 'Dropped', 'miss')); talkQueue.current = []; tell(n ? 'Dropped what was waiting' : promptBusy ? 'This one is already running. Say "undo" when it lands' : 'Nothing was waiting'); return }

    if (promptBusy || talkBusy.current) { talkQueue.current.push({ raw, id }); tell('Next, after this one', 'working'); return }
    if (c.do === 'undo') { undo(); tell('Undone'); return }
    if (c.do === 'redo') { redo(); tell('Redone'); return }
    if (c.do === 'ask') {
      const run = () => { talkBusy.current = true; tell('Working on it', 'working'); void runPrompt(c.text).then((r) => { talkBusy.current = false; tell(r ?? "That didn't work", r ? 'done' : 'miss') }) }
      if (c.big && !timelineEmpty) { talkConfirm.current = { text: c.text, run }; tell('That changes the whole edit. Say yes or no', 'ask') } else run()
      return
    }
    // "this" is what's selected, or the shot on screen
    const ids = selected.length ? selected : clipUnder ? [clipUnder.id] : []
    if (c.do === 'title') {
      const nid = uid()
      editNow((d) => { ensureTrack(d, 'V2').items.push({ id: nid, type: 'text', start: Math.round(playhead * 100) / 100, duration: 3, text: c.text, position: 'center', size: 9, color: '#ffffff', bold: true, animIn: 'fade', animOut: 'fade' }) })
      setSelected([nid]); tell(`Added "${c.text}"`); return
    }
    if (!ids.length) { tell('Nothing is selected and there is no shot here', 'miss'); return }
    if (c.do === 'split') {
      const inside = ids.some((i) => { const it = findItem(tl, i); return it && playhead > it.start + 0.03 && playhead < it.start + it.duration - 0.03 })
      if (inside) { command('split', playhead, ids); tell('Cut') } else tell("There's already a cut here", 'miss')
    } else if (c.do === 'delete') {
      const run = () => { command('delete', playhead, ids); tell(ids.length > 1 ? `Deleted ${ids.length} items` : 'Deleted. Say undo to bring it back') }
      if (ids.length > 3) { talkConfirm.current = { text: raw, run }; tell(`Delete ${ids.length} items? Say yes or no`, 'ask') } else run()
    } else if (c.do === 'trim') tell(editNow((d) => trimToPlayhead(d, ids, playhead, c.side)) ? (c.side === 'start' ? 'Starts here now' : 'Ends here now') : "Couldn't trim here", undefined)
    else if (c.do === 'pauses') { const n = editNow((d) => removePauses(d, ids, sources)); tell(n ? `Took out ${n} pause${n > 1 ? 's' : ''}` : 'No pauses long enough to cut', n ? 'done' : 'miss') }
    else if (c.do === 'duplicate') { command('duplicate', playhead, ids); tell('Duplicated') }
    else {
      const what = c.do
      editNow((d) => { for (const i of ids) { const it = findItem(d, i); if (!it) continue
        if (what === 'zoom' && it.type === 'clip') it.zoom = Math.round(Math.max(1, Math.min(3, (it.zoom ?? 1) + c.by)) * 100) / 100
        if ((it.type === 'clip' || it.type === 'audio' || it.type === 'sfx') && what !== 'zoom') it.volume = what === 'mute' ? 0 : Math.round(Math.max(0.05, Math.min(it.type === 'clip' ? 4 : 2, (it.volume ?? 1) * c.by)) * 100) / 100
      } })
      tell(what === 'mute' ? 'Muted' : what === 'zoom' ? (c.by > 0 ? 'Closer' : 'Wider') : c.by > 1 ? 'Louder' : 'Quieter')
    }
  }
  // what was said during a long edit runs now, one after another
  useEffect(() => {
    if (promptBusy || talkBusy.current || !talkQueue.current.length) return
    const t = setTimeout(() => { if (talkBusy.current) return; const q = talkQueue.current.shift(); if (q) onSay(q.raw, q.id) }, 60)
    return () => clearTimeout(t)
  })

  const saveEditFile = async () => {
    if (!tl) return
    try {
      const url = URL.createObjectURL(new Blob([JSON.stringify(await api.saveEdit(tl))], { type: 'application/json' }))
      const a = Object.assign(document.createElement('a'), { href: url, download: `${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.edit.json` })
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
    } catch (e) { notify((e as Error).message, 'error') }
  }
  const openCut = async (cutId: string) => {
    if (!tl) return
    try {
      const r = await api.openCut(cutId, tl)
      // another video: its own undo history starts here
      setTl(r.timeline); setPast([]); setFuture([]); setSelected([]); setPlaying(false); setPlayhead(0)
      await refresh()
    } catch (e) { notify((e as Error).message, 'error') }
  }
  const insertMeme = async (meme: string, cutaway: boolean, text: string) => {
    if (!tl) return
    setMemeBusy(true)
    try { replaceTimeline((await api.insertMeme({ meme, timeline: tl, at: playhead, cutaway, text })).timeline); await refresh(); setMemesOpen(false) }
    catch (e) { notify((e as Error).message, 'error') } finally { setMemeBusy(false) }
  }
  const openEditFile = async (f: File) => {
    try {
      const r = await api.openEdit(JSON.parse(await f.text()))
      replaceTimeline(r.timeline)
      await refresh()
      notify(r.missing.length ? `Opened, but ${r.missing.length} file${r.missing.length === 1 ? ' is' : 's are'} not in the media bin: ${r.missing.slice(0, 4).join(', ')}${r.missing.length > 4 ? '…' : ''}. Link them, then open the edit again.` : 'Edit opened. Undo brings the old one back.', r.missing.length ? 'error' : 'ok')
    } catch (e) { notify(e instanceof SyntaxError ? "That file isn't an edit file" : (e as Error).message, 'error') }
  }

  const applyPreset = async (presetId: string) => {
    setTab('edit')
    if (timelineEmpty) await runAutoEdit({ presetId, maxDuration: null, captions: !!state?.capabilities.transcription })
    else await runPrompt('Apply this preset to the whole timeline', presetId)
  }

  const copyStyle = (presetId: string) => {
    setCopiedStyleId(presetId)
    lastCopy.current = 'style'
    const p = state?.presets.find((x) => x.id === presetId)
    notify(`Copied "${p?.name ?? 'style'}". Press Ctrl+V on the editor (or the Paste chip) to apply it.`, 'ok')
  }
  const pasteStyle = () => { if (copiedStyleId) void applyPreset(copiedStyleId) }

  // Ctrl+V anywhere on the editor: video files import, a link learns its style, otherwise paste the copied style.
  const pasteRef = useRef<(e: ClipboardEvent) => void>(() => {})
  pasteRef.current = (e: ClipboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tab !== 'edit') return
    const files = [...(e.clipboardData?.files ?? [])].filter(isMediaFile)
    const text = e.clipboardData?.getData('text') ?? ''
    if (files.length) { e.preventDefault(); void upload(files) }
    else if (isVideoLink(text)) { e.preventDefault(); setBinTab('styles'); setIncomingRef((r) => ({ url: text.trim(), n: (r?.n ?? 0) + 1 })); notify('Learning the style from that link…') }
    else if (lastCopy.current === 'clips' && clipboard.current) { e.preventDefault(); pasteAt() }
    else if (copiedStyleId) { e.preventDefault(); pasteStyle() }
  }
  useEffect(() => {
    const on = (e: ClipboardEvent) => pasteRef.current(e)
    window.addEventListener('paste', on)
    return () => window.removeEventListener('paste', on)
  }, [])

  /** Show analysis progress on new bin items until their jobs finish. */
  const trackAnalysis = (res: { asset: { id: string; name: string }; jobId: string }[]) => {
    for (const { asset, jobId } of res) {
      if (!jobId) continue
      setProgress((p) => ({ ...p, [asset.id]: 'analyzing' }))
      waitJob(jobId, (_p, m) => setProgress((p) => ({ ...p, [asset.id]: m.toLowerCase() })))
        .then(() => refresh())
        .catch((e) => notify(`${asset.name}: ${(e as Error).message}`, 'error'))
        .finally(() => setProgress((p) => { const n = { ...p }; delete n[asset.id]; return n }))
    }
  }
  const linkFiles = async (paths: string[]) => {
    setLinkOpen(false)
    notify('Linking…')
    try {
      const { jobId } = await api.linkMedia(paths)
      let seen = 0
      const r = await waitJob<{ added: string[]; failed: { name: string; why: string }[]; total: number }>(jobId, (p) => { if (p - seen > 0.1) { seen = p; void refresh() } })
      await refresh()
      const n = r.added.length, old = r.total - n - r.failed.length
      notify(`Linked ${n} file${n === 1 ? '' : 's'} in place${old ? ` (${old} already here)` : ''}. Studying them in the background; Activity shows how far along it is.`, 'ok')
      if (r.failed.length) notify(`${r.failed.length} file${r.failed.length > 1 ? 's' : ''} couldn't be used: ${r.failed.slice(0, 5).map((f) => `${f.name} (${f.why})`).join('; ')}${r.failed.length > 5 ? '…' : ''}`, 'error')
    } catch (e) { notify((e as Error).message, 'error') }
  }
  const analyzeAll = async () => {
    notify('Re-analyzing all media…')
    try { const { jobId } = await api.analyzeAll(); await waitJob(jobId); await refresh(); notify('Analysis updated for every file', 'ok') } catch (e) { notify((e as Error).message, 'error') }
  }

  const createMulticam = async (ids: string[], opts: { method: SyncMethod; thorough: boolean }) => {
    notify('Syncing angles…')
    try {
      const { jobId } = await api.createMulticam(ids, opts)
      const g = await waitJob<MulticamGroup>(jobId).catch((e: Error) => { throw e })
      await refresh()
      const warn = g?.syncNotes?.filter((n) => !n.startsWith('All angles')) ?? []
      notify(warn.length ? `Multicam ready. ${warn.join(' ')}` : 'Multicam ready. Add it to the timeline, then press 1–9 while playing to cut between angles.', warn.length ? 'info' : 'ok')
    } catch (e) { notify((e as Error).message, 'error') }
  }
  /** A multicam's files moved or its cameras changed: keep timeline clips on the same moment and camera. */
  const applyGroupChange = (r: GroupChange) => {
    const id = r.group.id
    setState((st) => st && { ...st, multicams: st.multicams.map((x) => (x.id === id ? r.group : x)) })
    const remapped = r.remap?.some((v, i) => v !== i)
    if (Math.abs(r.shift) < 0.0005 && !remapped) return
    const main = mainAngleOf(r.group, state?.media ?? [])
    editNow((d) => {
      for (const t of d.tracks) for (const it of t.items) {
        if (it.type !== 'clip' || it.multicamId !== id) continue
        it.srcIn = Math.max(0, Math.round((it.srcIn - r.shift) * 1000) / 1000)
        if (r.remap && typeof it.angle === 'number') { const n = r.remap[it.angle]; it.angle = n >= 0 ? n : main }
      }
    })
  }
  const resyncMulticam = async (id: string, method: SyncMethod, thorough: boolean) => {
    notify('Re-syncing angles…')
    try {
      const { jobId } = await api.resyncMulticam(id, method, thorough)
      applyGroupChange(await waitJob<GroupChange>(jobId))
      notify('Angles re-synced', 'ok')
    } catch (e) { notify((e as Error).message, 'error') }
  }
  const addToMulticam = async (id: string, ids: string[], method: SyncMethod) => {
    notify('Syncing the new clips into the multicam…')
    try {
      const { jobId } = await api.addToMulticam(id, ids, method)
      const r = await waitJob<GroupChange>(jobId)
      applyGroupChange(r)
      notify(r.group.syncNotes?.length ? `Added. ${r.group.syncNotes.join(' ')}` : 'Added and synced', 'ok')
    } catch (e) { notify((e as Error).message, 'error') }
  }

  const openClip = (c: ClipSuggestion, vertical: boolean) => {
    if (!tl) return
    const next = structuredClone(tl)
    next.tracks.forEach((t) => { t.items = [] })
    ensureTrack(next, 'V1').items.push({ id: uid(), type: 'clip', start: 0, duration: c.end - c.start, srcIn: c.start, zoom: 1, volume: 1, assetId: c.assetId, multicamId: c.multicamId })
    if (vertical) { next.aspect = '9:16'; next.captions = { style: 'bold-pop', position: 'center' } }
    next.captionCues = []
    replaceTimeline(next)
    setPlayhead(0)
    setTab('edit')
    void api.captions(next).then((withCues) => setTl(withCues)).catch(() => {})
    notify(`Opened "${c.title}". Use the prompt box to style it.`, 'ok')
  }

  const doExport = async (all = false) => {
    if (!tl) return
    setExporting('Starting')
    setActivityOpen(true)
    setExported(null)
    try {
      const { jobId } = await (all ? api.exportAll(tl) : api.exportVideo(tl))
      const r = await waitJob<ExportResult>(jobId, (_p, m) => setExporting(m))
      setExported(r)
      setExportOpen(true)
      notify('Export finished', 'ok')
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setExporting(null)
    }
  }

  if (!state || !tl) {
    return <div className="loading"><div className="logo big">Stark Choppa</div><p>Connecting to the server…</p></div>
  }
  const ownMedia = state.media.filter((m) => !m.builtIn) // not the songs and memes the editor fetched

  return (
    <div className="app">
      <header className="topbar">
        <div className="logo">
          <svg viewBox="0 0 32 32" width="22" height="22"><path d="M5 23 L12 9 L17 18 L21 12 L27 23" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
          Stark Choppa
        </div>
        <nav className="tabs">
          {(['edit', 'clips', 'styles', 'schedule'] as Tab[]).map((t) => (
            <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
              {t === 'edit' ? 'Edit' : t === 'clips' ? 'Auto clips' : t === 'styles' ? 'Styles' : 'Schedule'}
            </button>
          ))}
        </nav>
        {state.cuts?.length > 1 && (
          <select className="cut-pick" value={state.cutId ?? ''} onChange={(e) => void openCut(e.target.value)} title="Your finished videos of this footage. Changes to each one are kept">
            {state.cuts.map((c) => <option key={c.id} value={c.id}>{c.name} · {Math.floor(c.seconds / 60)}:{String(Math.round(c.seconds % 60)).padStart(2, '0')}</option>)}
          </select>
        )}
        <div className="top-right">
          <span className={`status-dot ${state.capabilities.ai ? 'on' : ''}`} title={state.capabilities.aiInfo.problem ?? (state.capabilities.aiInfo.mode === 'free' ? `Free AI on this computer (${state.capabilities.aiInfo.model}). Costs nothing` : 'Claude does the thinking and is billed to your Claude key')}>
            {state.capabilities.aiInfo.hasKey ? (
              <select className="ai-pick" value={state.capabilities.aiInfo.mode} aria-label="Which AI does the thinking" onChange={(e) => void pickAI(e.target.value as 'free' | 'claude')}>
                <option value="free">Free AI</option>
                <option value="claude">Claude (paid)</option>
              </select>
            ) : state.capabilities.ai ? 'Free AI' : 'AI off'}
          </span>
          <button className={`ghost activity-btn ${running + active.length ? 'busy' : ''}`} onClick={() => setActivityOpen((o) => !o)} title="Imports, analysis and exports">
            {running + active.length ? <span className="spinner" /> : null}Activity{running + active.length ? ` (${running + active.length})` : ''}
          </button>
          <button className="ghost icon-only" onClick={() => setStorageOpen(true)} title="Storage: free up disk space"><Icon name="storage" /></button>
          <button className="ghost" onClick={() => setHelpOpen(true)} title="Keyboard shortcuts (?)">?</button>
          <button className="ghost" onClick={() => setAutoOpen({})} disabled={!state.media.length} title="Build the whole edit in one click (A)">⚡ Auto edit</button>
          <button className="ghost" onClick={() => setMemesOpen(true)} disabled={!duration(tl)} title="Drop in a meme, or show one while people keep talking">Memes</button>
          <button className="ghost" onClick={() => editFile.current?.click()} title="Open an edit file (.edit.json) made with this footage">Open edit</button>
          <button className="ghost" onClick={() => void saveEditFile()} disabled={!duration(tl)} title="Save this edit as a small file, without the footage: a backup, or to open on another computer">Save edit</button>
          <input ref={editFile} type="file" accept=".json" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void openEditFile(f) }} />
          <button className="ghost" onClick={undo} disabled={!past.length} title="Undo (⌘Z)">↶</button>
          <button className="ghost" onClick={redo} disabled={!future.length} title="Redo (⇧⌘Z)">↷</button>
          {exported && <a className="button ghost" href={exported.url} download={exported.name}>Download</a>}
          {exported && (
            <button className="ghost" title="I like this edit: learn from it" disabled={approved === exported.url} onClick={async () => {
              try {
                const L = await api.approve(tl, history.map((h) => h.prompt), exported.name.replace(/\.[^.]+$/, ''))
                setApproved(exported.url)
                await refresh()
                notify(`Learned from this edit (${L.approvedCount} approved so far). "My style" preset updated.`, 'ok')
              } catch (e) { notify((e as Error).message, 'error') }
            }}>{approved === exported.url ? 'Learned ✓' : '👍 Approve'}</button>
          )}
          <button className="primary" onClick={() => void doExport()} disabled={!!exporting || !duration(tl)}>{exporting ?? 'Export'}</button>
          {state.cuts?.length > 1 && <button className="ghost" onClick={() => void doExport(true)} disabled={!!exporting} title="Export every finished video, one after the other">Export all {state.cuts.length}</button>}
        </div>
      </header>

      {tab === 'edit' && (
        <main className="editor">
          <MediaBin
            media={state.media}
            multicams={state.multicams}
            sfx={state.sfx}
            progress={progress}
            uploading={uploading}
            transcriptionOn={state.capabilities.transcription}
            onUpload={upload}
            onAppend={append}
            onDelete={async (id) => { await api.deleteMedia(id); setTl(null); await refresh() }}
            onTranscribe={async (id) => {
              setProgress((p) => ({ ...p, [id]: 'transcribing' }))
              try { const { jobId } = await api.transcribe(id); await waitJob(jobId); await refresh(); if (tl) setTl(await api.captions(tl)) } catch (e) { notify((e as Error).message, 'error') }
              setProgress((p) => { const n = { ...p }; delete n[id]; return n })
            }}
            onCreateMulticam={createMulticam}
            onLink={() => setLinkOpen(true)}
            linkFirst={state.storage?.linkByDefault ?? true}
            onAnalyzeAll={() => void analyzeAll()}
            onRelink={(id) => setRelinkId(id)}
            onTurn={(id) => void api.turn(id).then(() => { notify('Turned to the right', 'ok'); void refresh() }).catch((e: Error) => notify(e.message, 'error'))}
            onKind={(id, kind) => void api.setStory(id, kind).then((a) => setState((st) => st && { ...st, media: st.media.map((m) => (m.id === id ? a : m)) })).catch((e: Error) => notify(e.message, 'error'))}
            onDeleteMulticam={async (id) => { await api.deleteMulticam(id); await refresh() }}
            onEditMulticam={setMcEditId}
            onAddToMulticam={(id, ids, m) => void addToMulticam(id, ids, m)}
            tab={binTab}
            onTab={setBinTab}
            stylePanel={
              <StylePanel
                presets={state.presets}
                aiOn={state.capabilities.ai}
                copiedId={copiedStyleId}
                incoming={incomingRef}
                onApply={(id) => void applyPreset(id)}
                onCopy={copyStyle}
                onAutoEdit={(id) => setAutoOpen({ presetId: id })}
                onChanged={refresh}
                notify={notify}
              />
            }
          />
          <section className="center">
            {timelineEmpty && state.media.length > 0 ? (
              <AutoEdit media={ownMedia} multicams={state.multicams} presets={state.presets} busy={promptBusy} transcriptionOn={state.capabilities.transcription} onRun={(o) => void runAutoEdit(o)} />
            ) : mcView && mcGroup && clipUnder ? (
              <div className="mc-view">
                <div className="mc-src">
                  <div className="mc-view-head"><span>{mcGroup.name}</span><span className="muted">Source · click an angle or press 1-{Math.min(9, mcGroup.angles.length)} to cut</span></div>
                  <MulticamStrip layout="grid" group={mcGroup} clip={clipUnder} playhead={playhead} playing={playing} media={state.media} onSwitch={switchAngle} onUnplayable={fixUnplayable} />
                </div>
                <div className="mc-prog">
                  <div className="mc-view-head"><span>Program</span><span className="muted">{mcGroup.angles[clipUnder.angle ?? 0]?.label}</span></div>
                  <Preview timeline={tl} sources={sources} sfx={state.sfx} playhead={playhead} playing={playing} onTime={setPlayhead} onPlayingChange={setPlaying} drawing={drawing} regions={regions} onRegions={setRegions} onUnplayable={fixUnplayable} onPickText={pickText} />
                </div>
              </div>
            ) : <Preview timeline={tl} sources={sources} sfx={state.sfx} playhead={playhead} playing={playing} onTime={setPlayhead} onPlayingChange={setPlaying} drawing={drawing} regions={regions} onRegions={setRegions} onUnplayable={fixUnplayable} onPickText={pickText} />}
            {!timelineEmpty && <div className="transport">
              <button className="icon" onClick={() => setPlayhead(0)} title="Go to start">⏮</button>
              <button className="play" onClick={() => setPlaying((p) => !p)} title="Play/pause (Space)">{playing ? '❚❚' : '▶'}</button>
              {mcGroup && <button className={'small ghost' + (mcView ? ' on' : '')} onClick={() => setMcView(!mcView)} title="Show every angle large next to the program, like DaVinci's multicam viewer">{mcView ? 'Single viewer' : 'Multicam view'}</button>}
              <span className="muted">{tl.aspect}{tl.appliedPresetId ? ` · ${state.presets.find((p) => p.id === tl.appliedPresetId)?.name ?? ''}` : ''}</span>
            </div>}
            {mcGroup && clipUnder && !mcView && <MulticamStrip group={mcGroup} clip={clipUnder} playhead={playhead} playing={playing} media={state.media} onSwitch={switchAngle} onUnplayable={fixUnplayable} />}
            <PromptBox
              presets={state.presets}
              busy={promptBusy}
              aiOn={state.capabilities.ai}
              result={promptResult}
              ctx={{
                hasMedia: state.media.length > 0,
                timelineEmpty,
                selectedKinds: selected.map((id) => tl.tracks.flatMap((t) => t.items).find((i) => i.id === id)?.type ?? '').filter(Boolean),
                regionCount: regions.length,
                hasHistory: history.length > 0,
                hasTranscript: state.media.some((m) => m.transcript),
                copiedStyle: state.presets.find((p) => p.id === copiedStyleId) ?? null,
              }}
              onSubmit={(p, id) => void runPrompt(p, id)}
              live={talking}
              onLive={() => setTalking((t) => !t)}
              onAttach={upload}
              onAction={(a) => {
                if (a === 'autoedit') void runAutoEdit({ maxDuration: null, captions: state.capabilities.transcription })
                else if (a === 'undo') undo()
                else pasteStyle()
              }}
              drawing={drawing}
              onToggleDraw={() => { setPlaying(false); setDrawing((d) => !d) }}
              onClearRegions={() => setRegions([])}
            />
          </section>
          <Inspector timeline={tl} selected={selected} multicams={state.multicams} media={state.media} sfx={state.sfx} onChange={change} onUpdateMulticam={(id, p) => void updateMulticam(id, p)} onMatchColors={(id, r) => void matchColors(id, r)} onResync={(id, m, t) => void resyncMulticam(id, m, t)} onEditMulticam={setMcEditId} onScene={(a, b, o) => void scene(a, b, o)} busy={!!promptBusy} />
          <TimelineView
            timeline={tl}
            sources={sources}
            playhead={playhead}
            selected={selected}
            onSeek={(t) => { setPlaying(false); setPlayhead(t) }}
            onSelect={setSelected}
            onChange={change}
            onDropMedia={dropOnTimeline}
            tool={tool}
            onTool={setTool}
            snap={snap}
            onSnap={setSnap}
            onMenu={setMenu}
            onCommand={(c) => command(c)}
            canPaste={canPaste}
          />
          {menu && <ContextMenu x={menu.x} y={menu.y} entries={menuEntries(menu)} onClose={() => setMenu(null)} />}
        </main>
      )}
      {tab === 'clips' && <ClipsPage media={state.media} aiOn={state.capabilities.ai} onOpen={openClip} onMake={(id, c, p) => void makeClips(id, c, p)} notify={notify} />}
      {tab === 'styles' && <StylesPage presets={state.presets} learnings={state.learnings} aiOn={state.capabilities.ai} onChanged={refresh} onApply={applyPreset} notify={notify} />}
      {tab === 'schedule' && (
        <SchedulePage
          accounts={state.accounts}
          posts={state.posts}
          platforms={state.capabilities.platforms}
          onChanged={() => { if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission(); void refresh() }}
          notify={notify}
        />
      )}

      {memesOpen && <Memes at={`${Math.floor(playhead / 60)}:${String(Math.floor(playhead % 60)).padStart(2, '0')}`} busy={memeBusy} onInsert={(m, c, t) => void insertMeme(m, c, t)} onClose={() => setMemesOpen(false)} />}
      {autoOpen && (
        <AutoEdit modal media={ownMedia} multicams={state.multicams} presets={state.presets} busy={promptBusy} transcriptionOn={state.capabilities.transcription} initialPresetId={autoOpen.presetId} onRun={(o) => void runAutoEdit(o)} onClose={() => setAutoOpen(null)} />
      )}
      {talking && tab === 'edit' && <TalkLive lines={talkLines} playing={playing} onSay={(s) => onSay(s)} onClose={() => setTalking(false)} />}
      {exported && exportOpen && (
        <div className="modal" onClick={() => setExportOpen(false)}>
          <div className="modal-card export-done" onClick={(e) => e.stopPropagation()}>
            <h3>Your video is ready</h3>
            <p className="muted">{fmt(exported.duration, false)} long{exported.bytes ? `, ${bytes(exported.bytes)}` : ''}. Picture and sound were checked from start to end{exported.notes.length ? '; a few things to look at:' : ' and nothing looked off.'}</p>
            {exported.files && <ul>{exported.files.map((f) => <li key={f.url}><a href={f.url} download={f.name}>{f.name}</a></li>)}</ul>}
            {exported.notes.length > 0 && <ul>{exported.notes.map((n, i) => (
              <li key={i} className={n.level}>{n.time != null ? <button className="small" onClick={() => { setExportOpen(false); setTab('edit'); setPlaying(false); setPlayhead(n.time!) }}>{fmt(n.time, false)}</button> : null}<span>{n.text}</span></li>
            ))}</ul>}
            <div className="row end"><button className="ghost" onClick={() => setExportOpen(false)}>Close</button><a className="button primary" href={exported.url} download={exported.name}>Download</a></div>
          </div>
        </div>
      )}
      {helpOpen && (
        <div className="modal" onClick={() => setHelpOpen(false)}>
          <div className="modal-card shortcuts" onClick={(e) => e.stopPropagation()}>
            <h3>Shortcuts</h3>
            <dl>
              {([
                ['Space / K / L', 'Play-pause / pause / play'], ['J', 'Back 2 seconds'], ['← →', 'Step a frame (Shift: 1s)'], ['↑ ↓', 'Jump to the previous / next cut'],
                ['Drag on empty space', 'Box-select several items'], ['Ctrl+A', 'Select everything'], ['Shift/Ctrl+click', 'Add to the selection'],
                ['Ctrl+C / Ctrl+V', 'Copy / paste at the playhead'], ['X or Ctrl+X', 'Cut'], ['Ctrl+D', 'Duplicate'],
                ['S or Ctrl+K', 'Split at the playhead'], ['Del / Shift+Del', 'Delete / delete and close the gap'], ['Q / W', 'Trim the start / end to the playhead'],
                [', / .', 'Nudge a frame (Shift: 10)'], ['V / B', 'Select tool / blade tool'], ['N', 'Snapping on/off'],
                ['+ / − / Shift+Z', 'Zoom in / out / fit (Ctrl+scroll zooms too)'], ['Drag a main-cut clip', 'Reorder it'], ['Right-click', 'Edit menu + quick tools'],
                ['1–9', 'Switch multicam angle'], ['A', 'Auto edit'], ['/  ·  M', 'Type / talk a prompt'], ['Ctrl+Z / Ctrl+Shift+Z', 'Undo / redo'], ['?', 'This list'],
              ] as const).map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}
            </dl>
            <p className="hint">Drop videos anywhere to import. Right-click a suggestion to edit it before running.</p>
          </div>
        </div>
      )}
      {linkOpen && <FileBrowser mode="files" title="Link footage from your drives" onClose={() => setLinkOpen(false)} onPick={(p) => void linkFiles(p)} />}
      {relinkId && <FileBrowser mode="files" title={`Find the original of ${state.media.find((m) => m.id === relinkId)?.name ?? 'this clip'}`} onClose={() => setRelinkId(null)} onPick={(paths) => {
        const id = relinkId
        setRelinkId(null)
        void api.relink(id, paths[0]).then(() => { notify('Relinked to the full-quality original', 'ok'); void refresh() }).catch((e: Error) => notify(e.message, 'error'))
      }} />}
      {mcEditId && (() => {
        const g = state.multicams.find((x) => x.id === mcEditId)
        return g ? <MulticamEditor group={g} media={state.media} onApply={applyGroupChange} onUpdate={(p) => void updateMulticam(g.id, p)} onResync={(m, t) => void resyncMulticam(g.id, m, t)} onMatch={(r) => void matchColors(g.id, r)} notify={notify} onClose={() => setMcEditId(null)} /> : null
      })()}
      {storageOpen && <StoragePanel onClose={() => setStorageOpen(false)} onChanged={() => void refresh()} notify={notify} />}
      <Activity uploads={uploads} open={activityOpen} onClose={() => setActivityOpen(false)} onDismissUpload={(id) => setUploads((l) => l.filter((u) => u.id !== id))} onRunning={onRunning} />
      <div className="toasts">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`} title="Click to dismiss" onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}>{t.msg}</div>)}</div>
    </div>
  )
}
