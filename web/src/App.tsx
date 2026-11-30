import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClipItem, ClipSuggestion, EditResult, MulticamGroup, Region, Timeline } from '../../shared/types'
import { api, isMediaFile, isVideoLink, waitJob, type AppState } from './api'
import { AutoEdit, type AutoEditOptions } from './components/AutoEdit'
import { Activity, type Upload } from './components/Activity'
import { StylePanel } from './components/StylePanel'
import type { BinTab } from './components/MediaBin'
import { Inspector } from './components/Inspector'
import { MediaBin } from './components/MediaBin'
import { MulticamStrip } from './components/MulticamStrip'
import { Preview } from './components/Preview'
import { PromptBox } from './components/PromptBox'
import { TimelineView } from './components/TimelineView'
import { ClipsPage } from './pages/ClipsPage'
import { SchedulePage } from './pages/SchedulePage'
import { StylesPage } from './pages/StylesPage'
import { deleteItems, duration, ensureTrack, itemAt, splitAt, uid } from './timeline'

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
  const [progress, setProgress] = useState<Record<string, string>>({})
  const [promptBusy, setPromptBusy] = useState<string | null>(null)
  const [promptResult, setPromptResult] = useState<EditResult | null>(null)
  const [exporting, setExporting] = useState<string | null>(null)
  const [exported, setExported] = useState<{ url: string; name: string } | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [uploads, setUploads] = useState<Upload[]>([])
  const [activityOpen, setActivityOpen] = useState(false)
  const [running, setRunning] = useState(0)
  const active = uploads.filter((u) => u.stage === 'Uploading' || u.stage === 'Reading video')
  const uploading = active.length ? { label: active.length > 1 ? `${active.length} videos` : active[0].label, pct: Math.round(active.reduce((s, u) => s + u.pct, 0) / active.length), stage: active.every((u) => u.stage === 'Reading video') ? 'Reading video' : 'Uploading' } : null
  const [drawing, setDrawing] = useState(false)
  const [regions, setRegions] = useState<Region[]>([])
  const [history, setHistory] = useState<{ prompt: string; explanation: string[] }[]>([])
  const [binTab, setBinTab] = useState<BinTab>('media')
  const [copiedStyleId, setCopiedStyleId] = useState<string | null>(null)
  const [incomingRef, setIncomingRef] = useState<{ url?: string; file?: File; n: number } | null>(null)
  const [autoOpen, setAutoOpen] = useState<{ presetId?: string } | null>(null)
  const [helpOpen, setHelpOpen] = useState(false)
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

  // keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tab !== 'edit' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.key === ' ') { e.preventDefault(); setPlaying((p) => !p) }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo() }
      else if (e.key === 's' || e.key === 'S') {
        change((d) => {
          const tracks = selected.length ? d.tracks.filter((t) => t.items.some((i) => selected.includes(i.id))).map((t) => t.id) : ['V1']
          tracks.forEach((tid) => splitAt(d, tid, playhead))
        })
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected.length) {
        change((d) => deleteItems(d, new Set(selected)))
        setSelected([])
      } else if (/^[1-9]$/.test(e.key) && mcGroup && Number(e.key) <= mcGroup.angles.length && state?.media.find((m) => m.id === mcGroup.angles[Number(e.key) - 1].assetId)?.hasVideo !== false) {
        switchAngle(Number(e.key) - 1)
      } else if (e.key === 'ArrowLeft') setPlayhead((t) => Math.max(0, t - (e.shiftKey ? 1 : 1 / 30)))
      else if (e.key === 'ArrowRight') setPlayhead((t) => t + (e.shiftKey ? 1 : 1 / 30))
      else if (e.key === 'Home') setPlayhead(0)
      else if ((e.key === 'a' || e.key === 'A') && !e.metaKey && !e.ctrlKey) { e.preventDefault(); setAutoOpen({}) }
      else if (e.key === '?') setHelpOpen((h) => !h)
      else if (e.key === 'Escape') { setHelpOpen(false); setAutoOpen(null); setSelected([]) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tab, selected, playhead, change, undo, redo, mcGroup, switchAngle, state?.media])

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
        for (const { asset, jobId } of res) {
          setProgress((p) => ({ ...p, [asset.id]: 'analyzing' }))
          waitJob(jobId, (_p, m) => setProgress((p) => ({ ...p, [asset.id]: m.toLowerCase() })))
            .then(() => refresh())
            .catch((e) => notify(`${asset.name}: ${(e as Error).message}`, 'error'))
            .finally(() => setProgress((p) => { const n = { ...p }; delete n[asset.id]; return n }))
        }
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

  const updateMulticam = async (id: string, patch: Partial<MulticamGroup>) => {
    // show it right away, then save
    setState((st) => st && { ...st, multicams: st.multicams.map((g) => (g.id === id ? { ...g, ...patch } : g)) })
    try { await api.updateMulticam(id, patch) } catch (e) { notify((e as Error).message, 'error'); void refresh() }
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
      setPromptResult(r)
      setPlayhead(0)
      setSelected([])
      setHistory((h) => [...h.slice(-5), { prompt: o.prompt ?? 'Auto edit', explanation: r.explanation }])
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setPromptBusy(null)
    }
  }

  const runPrompt = async (prompt: string, presetId?: string) => {
    if (!tl) return
    if (timelineEmpty && state?.media.length) {
      const looksLikeAuto = /^auto edit/i.test(prompt)
      await runAutoEdit({ presetId, maxDuration: null, captions: !!state.capabilities.transcription && /caption|subtitle|tiktok|reels|shorts/i.test(prompt), prompt: looksLikeAuto ? undefined : prompt })
      return
    }
    setPromptBusy('Sending')
    setPromptResult(null)
    try {
      const { jobId } = await api.prompt({ prompt, timeline: tl, presetId, selectedItemIds: selected, playhead, regions, history })
      const r = await waitJob<EditResult>(jobId, (_p, m) => setPromptBusy(m))
      replaceTimeline(r.timeline)
      setPromptResult(r)
      setHistory((h) => [...h.slice(-5), { prompt, explanation: r.explanation }])
      setRegions([])
      setDrawing(false)
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setPromptBusy(null)
    }
  }

  const applyPreset = async (presetId: string) => {
    setTab('edit')
    if (timelineEmpty) await runAutoEdit({ presetId, maxDuration: null, captions: !!state?.capabilities.transcription })
    else await runPrompt('Apply this preset to the whole timeline', presetId)
  }

  const copyStyle = (presetId: string) => {
    setCopiedStyleId(presetId)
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
    else if (copiedStyleId) { e.preventDefault(); pasteStyle() }
  }
  useEffect(() => {
    const on = (e: ClipboardEvent) => pasteRef.current(e)
    window.addEventListener('paste', on)
    return () => window.removeEventListener('paste', on)
  }, [])

  const createMulticam = async (ids: string[]) => {
    notify('Syncing angles by audio…')
    try {
      const { jobId } = await api.createMulticam(ids)
      await waitJob(jobId)
      await refresh()
      notify('Multicam ready. Add it to the timeline, then press 1–9 while playing to cut between angles.', 'ok')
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

  const doExport = async () => {
    if (!tl) return
    setExporting('Starting')
    setActivityOpen(true)
    setExported(null)
    try {
      const { jobId } = await api.exportVideo(tl)
      const r = await waitJob<{ url: string; name: string }>(jobId, (_p, m) => setExporting(m))
      setExported(r)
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
        <div className="top-right">
          <span className={`status-dot ${state.capabilities.ai ? 'on' : ''}`} title={state.capabilities.ai ? 'Claude is connected' : 'Set ANTHROPIC_API_KEY on the server to enable AI'}>{state.capabilities.ai ? 'AI on' : 'AI off'}</span>
          <button className={`ghost activity-btn ${running + active.length ? 'busy' : ''}`} onClick={() => setActivityOpen((o) => !o)} title="Imports, analysis and exports">
            {running + active.length ? <span className="spinner" /> : null}Activity{running + active.length ? ` (${running + active.length})` : ''}
          </button>
          <button className="ghost" onClick={() => setHelpOpen(true)} title="Keyboard shortcuts (?)">?</button>
          <button className="ghost" onClick={() => setAutoOpen({})} disabled={!state.media.length} title="Build the whole edit in one click (A)">⚡ Auto edit</button>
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
          <button className="primary" onClick={doExport} disabled={!!exporting || !duration(tl)}>{exporting ?? 'Export'}</button>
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
            onDeleteMulticam={async (id) => { await api.deleteMulticam(id); await refresh() }}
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
              <AutoEdit media={state.media} multicams={state.multicams} presets={state.presets} busy={promptBusy} transcriptionOn={state.capabilities.transcription} onRun={(o) => void runAutoEdit(o)} />
            ) : <Preview timeline={tl} sources={sources} sfx={state.sfx} playhead={playhead} playing={playing} onTime={setPlayhead} onPlayingChange={setPlaying} drawing={drawing} regions={regions} onRegions={setRegions} />}
            {!timelineEmpty && <div className="transport">
              <button className="icon" onClick={() => setPlayhead(0)} title="Go to start">⏮</button>
              <button className="play" onClick={() => setPlaying((p) => !p)} title="Play/pause (Space)">{playing ? '❚❚' : '▶'}</button>
              <span className="muted">{tl.aspect}{tl.appliedPresetId ? ` · ${state.presets.find((p) => p.id === tl.appliedPresetId)?.name ?? ''}` : ''}</span>
            </div>}
            {mcGroup && clipUnder && <MulticamStrip group={mcGroup} clip={clipUnder} playhead={playhead} playing={playing} media={state.media} onSwitch={switchAngle} />}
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
              onSubmit={runPrompt}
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
          <Inspector timeline={tl} selected={selected} multicams={state.multicams} media={state.media} sfx={state.sfx} onChange={change} onUpdateMulticam={(id, p) => void updateMulticam(id, p)} onMatchColors={(id, r) => void matchColors(id, r)} />
          <TimelineView
            timeline={tl}
            sources={sources}
            playhead={playhead}
            selected={selected}
            onSeek={(t) => { setPlaying(false); setPlayhead(t) }}
            onSelect={setSelected}
            onChange={change}
            onDropMedia={dropOnTimeline}
          />
        </main>
      )}
      {tab === 'clips' && <ClipsPage media={state.media} aiOn={state.capabilities.ai} onOpen={openClip} notify={notify} />}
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

      {autoOpen && (
        <AutoEdit modal media={state.media} multicams={state.multicams} presets={state.presets} busy={promptBusy} transcriptionOn={state.capabilities.transcription} initialPresetId={autoOpen.presetId} onRun={(o) => void runAutoEdit(o)} onClose={() => setAutoOpen(null)} />
      )}
      {helpOpen && (
        <div className="modal" onClick={() => setHelpOpen(false)}>
          <div className="modal-card shortcuts" onClick={(e) => e.stopPropagation()}>
            <h3>Shortcuts</h3>
            <dl>
              {([
                ['A', 'Auto edit everything'], ['/', 'Type a prompt'], ['M', 'Talk a prompt'], ['Space', 'Play / pause'],
                ['S', 'Split at the playhead'], ['Del', 'Delete selection'], ['1–9', 'Switch multicam angle'], ['← →', 'Step a frame (Shift: 1s)'],
                ['Ctrl+Z / Ctrl+Shift+Z', 'Undo / redo'], ['Ctrl+V', 'Paste a video, a link (learns its style), or a copied style'], ['Esc', 'Deselect / close'], ['?', 'This list'],
              ] as const).map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}
            </dl>
            <p className="hint">Drop videos anywhere to import. Right-click a suggestion to edit it before running.</p>
          </div>
        </div>
      )}
      <Activity uploads={uploads} open={activityOpen} onClose={() => setActivityOpen(false)} onDismissUpload={(id) => setUploads((l) => l.filter((u) => u.id !== id))} onRunning={setRunning} />
      <div className="toasts">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`} title="Click to dismiss" onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}>{t.msg}</div>)}</div>
    </div>
  )
}
