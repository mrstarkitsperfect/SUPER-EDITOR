import { useMemo, useState } from 'react'
import type { Learnings, Preset, StyleProfile } from '../../../shared/types'
import { Breakdown } from '../components/Breakdown'
import { api, waitJob } from '../api'

interface Props {
  presets: Preset[]
  learnings: Learnings
  aiOn: boolean
  onChanged: () => void
  onApply: (presetId: string) => void
  notify: (msg: string, kind?: 'error' | 'ok') => void
}

const TYPES = ['podcast', 'vlog', 'gaming', 'tutorial', 'talking-head short', 'product ad', 'music video', 'sports', 'comedy skit']

function ProfileEditor({ p, onSave }: { p: Preset; onSave: (profile: Partial<StyleProfile>) => void }) {
  const [prof, setProf] = useState(p.profile)
  const set = <K extends keyof StyleProfile>(k: K, v: StyleProfile[K]) => setProf((x) => ({ ...x, [k]: v }))
  return (
    <div className="profile-edit">
      <label className="field slider"><span>Seconds between cuts <em>{prof.avgShotLength.toFixed(1)}</em></span>
        <input type="range" min={0.5} max={12} step={0.1} value={prof.avgShotLength} onChange={(e) => set('avgShotLength', Number(e.target.value))} /></label>
      <label className="field check"><input type="checkbox" checked={prof.silenceTrim.enabled} onChange={(e) => set('silenceTrim', { ...prof.silenceTrim, enabled: e.target.checked })} /><span>Cut pauses longer than</span>
        <input type="number" step={0.05} value={prof.silenceTrim.minSilence} onChange={(e) => set('silenceTrim', { ...prof.silenceTrim, minSilence: Number(e.target.value) })} />s</label>
      <label className="field check"><input type="checkbox" checked={prof.punchIns.enabled} onChange={(e) => set('punchIns', { ...prof.punchIns, enabled: e.target.checked })} /><span>Punch-in</span>
        <input type="number" step={0.05} value={prof.punchIns.scale} onChange={(e) => set('punchIns', { ...prof.punchIns, scale: Number(e.target.value) })} />x every
        <input type="number" step={1} min={1} value={prof.punchIns.everyNShots} onChange={(e) => set('punchIns', { ...prof.punchIns, everyNShots: Number(e.target.value) })} /> shots</label>
      <div className="two">
        <label className="field"><span>Aspect</span>
          <select value={prof.aspect} onChange={(e) => set('aspect', e.target.value as StyleProfile['aspect'])}><option>16:9</option><option>9:16</option><option>1:1</option><option>4:5</option></select></label>
        <label className="field"><span>Captions</span>
          <select value={prof.captions.style} onChange={(e) => set('captions', { ...prof.captions, style: e.target.value as StyleProfile['captions']['style'] })}>
            <option value="none">Off</option><option value="subtle">Subtle</option><option value="bold-pop">Bold pop</option><option value="karaoke">Karaoke</option></select></label>
      </div>
      <div className="two">
        <label className="field slider"><span>Saturation <em>{prof.color.saturation.toFixed(2)}</em></span><input type="range" min={0} max={2} step={0.01} value={prof.color.saturation} onChange={(e) => set('color', { ...prof.color, saturation: Number(e.target.value) })} /></label>
        <label className="field slider"><span>Warmth <em>{prof.color.warmth.toFixed(2)}</em></span><input type="range" min={-1} max={1} step={0.05} value={prof.color.warmth} onChange={(e) => set('color', { ...prof.color, warmth: Number(e.target.value) })} /></label>
      </div>
      <button className="primary" onClick={() => onSave(prof)}>Save preset</button>
    </div>
  )
}

export function StylesPage({ presets, learnings, aiOn, onChanged, onApply, notify }: Props) {
  const [open, setOpen] = useState<string | null>(null)
  const [newRule, setNewRule] = useState('')
  const saveMemory = async (change: { memory?: string[]; told?: string[] }) => { await api.setMemory(change); onChanged() }
  const told = learnings.told ?? []
  const [mode, setMode] = useState<'link' | 'upload'>('link')
  const [url, setUrl] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [name, setName] = useState('')
  const [videoType, setVideoType] = useState('')
  const [creator, setCreator] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [group, setGroup] = useState<'videoType' | 'creator'>('videoType')
  const [editing, setEditing] = useState<string | null>(null)

  const groups = useMemo(() => {
    const m = new Map<string, Preset[]>()
    for (const p of presets.filter((x) => x.source.kind !== 'builtin')) {
      const k = (group === 'videoType' ? p.videoType : p.creator) || 'Other'
      m.set(k, [...(m.get(k) ?? []), p])
    }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [presets, group])

  const learn = async () => {
    if (mode === 'link' ? !url.trim() : !file) return
    setBusy('Starting')
    try {
      const { jobId } = await api.learnStyle({ url: mode === 'link' ? url.trim() : undefined, file: mode === 'upload' ? file! : undefined, name, videoType, creator })
      const preset = await waitJob<Preset>(jobId, (_p, m) => setBusy(m))
      notify(`Learned "${preset.name}" and saved it as a preset`, 'ok')
      setUrl(''); setFile(null); setName('')
      onChanged()
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="page styles">
      <div className="styles-left">
      <section className="card learn">
        <h2>Learn a style</h2>
        <p className="muted">Give Stark Choppa a video whose editing you like. It measures the pacing, pauses, punch-ins, color and framing{aiOn ? ', and the AI studies it shot by shot (hook, captions, text, sounds, effects, and why each one keeps people watching),' : ''} then saves it as a preset you can apply to your own footage.</p>
        <div className="seg">
          <button className={mode === 'link' ? 'on' : ''} onClick={() => setMode('link')}>Paste a link</button>
          <button className={mode === 'upload' ? 'on' : ''} onClick={() => setMode('upload')}>Upload a file</button>
        </div>
        {mode === 'link' ? (
          <input className="big" placeholder="https://youtube.com/watch?v=…  ·  TikTok, Instagram, Vimeo…" value={url} onChange={(e) => setUrl(e.target.value)} />
        ) : (
          <label className="upload">
            <input type="file" accept="video/*" hidden onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <strong>{file ? file.name : 'Choose a reference video'}</strong>
            <span>{file ? `${(file.size / 1e6).toFixed(1)} MB` : 'MP4, MOV, WebM'}</span>
          </label>
        )}
        <div className="three">
          <label className="field"><span>Preset name</span><input placeholder="Auto from title" value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="field"><span>Video type</span><input list="types" placeholder="Auto-detect" value={videoType} onChange={(e) => setVideoType(e.target.value)} /><datalist id="types">{TYPES.map((t) => <option key={t} value={t} />)}</datalist></label>
          <label className="field"><span>Creator</span><input placeholder="Auto from channel" value={creator} onChange={(e) => setCreator(e.target.value)} /></label>
        </div>
        <button className="primary" disabled={!!busy || (mode === 'link' ? !url.trim() : !file)} onClick={learn}>{busy ?? 'Learn this style'}</button>
        <p className="hint">Only use videos you have the rights to analyze. The reference file is deleted after analysis; only the measurements are kept.</p>
      </section>

      <section className="card memory">
        <h2>What Stark Choppa has learned</h2>
        <p className="muted">
          Every reference you study and every export you approve teaches the editor your taste. These rules go into every edit. You can also just say it while editing: "from now on, always…".
          {` ${learnings.examples.filter((e) => e.kind === 'reference').length} references studied · ${learnings.approvedCount} approved edits.`}
        </p>
        {learnings.memory.length + told.length ? (
          <ul className="memory-list">
            {told.map((m, i) => (
              <li key={`t${i}`}><span>{m} <em className="muted">you said so</em></span><button className="small ghost" title="Forget this" onClick={() => void saveMemory({ told: told.filter((_, j) => j !== i) })}>✕</button></li>
            ))}
            {learnings.memory.map((m, i) => (
              <li key={i}><span>{m}</span><button className="small ghost" title="Forget this" onClick={() => void saveMemory({ memory: learnings.memory.filter((_, j) => j !== i) })}>✕</button></li>
            ))}
          </ul>
        ) : <p className="hint">Nothing yet. Study a reference or approve an export (the 👍 next to Download).</p>}
        <form className="ref-row" onSubmit={(e) => { e.preventDefault(); if (newRule.trim()) { void saveMemory({ told: [newRule.trim(), ...told] }); setNewRule('') } }}>
          <input value={newRule} onChange={(e) => setNewRule(e.target.value)} placeholder='Teach it a rule, e.g. "Always put captions in the center"' />
          <button className="small">Add</button>
        </form>
      </section>
      </div>

      <div className="styles-right">
      <section className="presets">
        <div className="presets-head"><h2>Trending styles</h2><span className="muted">Built in. Each is named after the creator best known for the look (for reference only, not affiliated).</span></div>
        <div className="preset-grid">
          {presets.filter((p) => p.source.kind === 'builtin').map((p) => (
            <article key={p.id} className="preset">
              <div className="preset-body">
                <div className="preset-title"><strong>{p.name}</strong><span className="badge">{p.profile.aspect}</span></div>
                <span className="muted">Known from {p.creator} · {p.videoType} · {p.profile.mode === 'podcast' ? 'full length' : `${p.profile.avgShotLength}s/cut`}</span>
                <p>{p.about ?? p.profile.summary}</p>
                <div className="row">
                  <button className="primary small" onClick={() => onApply(p.id)}>Use this style</button>
                  <button className="small ghost" onClick={() => setOpen(open === p.id ? null : p.id)}>{open === p.id ? 'Hide' : 'Why it works'}</button>
                </div>
                {open === p.id && p.breakdown && <Breakdown b={p.breakdown} compact />}
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="presets">
        <div className="presets-head">
          <h2>Your presets</h2>
          <div className="seg small">
            <span className="muted">Group by</span>
            <button className={group === 'videoType' ? 'on' : ''} onClick={() => setGroup('videoType')}>Video type</button>
            <button className={group === 'creator' ? 'on' : ''} onClick={() => setGroup('creator')}>Creator</button>
          </div>
        </div>
        {!presets.filter((x) => x.source.kind !== 'builtin').length && <p className="muted">No presets of your own yet. Learn one from a reference video, or start from a trending style above.</p>}
        {groups.map(([g, list]) => (
          <div key={g} className="preset-group">
            <h3>{g} <span className="muted">{list.length}</span></h3>
            <div className="preset-grid">
              {list.map((p) => (
                <article key={p.id} className="preset">
                  {p.thumb && <img src={p.thumb} alt="" />}
                  <div className="preset-body">
                    <div className="preset-title">
                      <strong>{p.name}</strong>
                      {p.analyzedWithAI && <span className="badge">AI</span>}
                    </div>
                    <span className="muted">{p.creator} · {p.videoType}</span>
                    <p>{p.profile.summary}</p>
                    <div className="stats">
                      <span>{p.profile.avgShotLength}s/cut</span>
                      <span>{p.profile.aspect}</span>
                      <span>{p.profile.energy} energy</span>
                      {p.profile.silenceTrim.enabled && <span>tight pauses</span>}
                      {p.profile.punchIns.enabled && <span>punch-ins {p.profile.punchIns.scale}x</span>}
                      {p.profile.captions.style !== 'none' && <span>{p.profile.captions.style} captions</span>}
                    </div>
                    {p.profile.notes.length > 0 && <ul className="notes">{p.profile.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
                    <div className="row">
                      <button className="primary small" onClick={() => onApply(p.id)}>Apply to timeline</button>
                      {p.breakdown && <button className="small ghost" onClick={() => setOpen(open === p.id ? null : p.id)}>{open === p.id ? 'Hide study' : 'What it does & why'}</button>}
                      <button className="small ghost" onClick={() => setEditing(editing === p.id ? null : p.id)}>Edit</button>
                      <button className="small ghost" onClick={async () => { await api.duplicatePreset(p.id); onChanged() }}>Duplicate</button>
                      <button className="small ghost" onClick={async () => { await api.deletePreset(p.id); onChanged() }}>Delete</button>
                    </div>
                    {open === p.id && p.breakdown && <Breakdown b={p.breakdown} />}
                    {editing === p.id && (
                      <>
                        <div className="three">
                          <label className="field"><span>Name</span><input defaultValue={p.name} onBlur={async (e) => { await api.updatePreset(p.id, { name: e.target.value }); onChanged() }} /></label>
                          <label className="field"><span>Type</span><input defaultValue={p.videoType} onBlur={async (e) => { await api.updatePreset(p.id, { videoType: e.target.value }); onChanged() }} /></label>
                          <label className="field"><span>Creator</span><input defaultValue={p.creator} onBlur={async (e) => { await api.updatePreset(p.id, { creator: e.target.value }); onChanged() }} /></label>
                        </div>
                        <ProfileEditor p={p} onSave={async (profile) => { await api.updatePreset(p.id, { profile: profile as StyleProfile }); notify('Preset saved', 'ok'); onChanged() }} />
                      </>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </div>
        ))}
      </section>
      </div>
    </div>
  )
}
