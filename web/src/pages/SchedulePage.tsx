import { useEffect, useMemo, useState } from 'react'
import type { ScheduledPost, SocialAccount } from '../../../shared/types'
import { api } from '../api'

interface Props {
  accounts: SocialAccount[]
  posts: ScheduledPost[]
  platforms: Record<SocialAccount['platform'], boolean>
  onChanged: () => void
  notify: (msg: string, kind?: 'error' | 'ok') => void
}

const PLATFORMS: { id: SocialAccount['platform']; label: string; color: string }[] = [
  { id: 'youtube', label: 'YouTube', color: '#ff4d4d' },
  { id: 'tiktok', label: 'TikTok', color: '#25f4ee' },
  { id: 'instagram', label: 'Instagram', color: '#e1306c' },
  { id: 'x', label: 'X', color: '#e7e9ea' },
  { id: 'facebook', label: 'Facebook', color: '#4d8dff' },
]
const pl = (id: string) => PLATFORMS.find((p) => p.id === id)!

const toLocalInput = (ms: number) => {
  const d = new Date(ms)
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset())
  return d.toISOString().slice(0, 16)
}

export function SchedulePage({ accounts, posts, platforms, onChanged, notify }: Props) {
  const [platform, setPlatform] = useState<SocialAccount['platform']>('tiktok')
  const [handle, setHandle] = useState('')
  const [exports, setExports] = useState<{ name: string; url: string }[]>([])
  const [draft, setDraft] = useState({ title: '', caption: '', hashtags: '', videoUrl: '', accountIds: [] as string[], when: toLocalInput(Date.now() + 3600_000) })
  const [weekStart, setWeekStart] = useState(() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - d.getDay()); return d.getTime() })

  useEffect(() => { void api.exports().then(setExports) }, [posts])

  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => weekStart + i * 86400_000), [weekStart])
  const sorted = [...posts].sort((a, b) => a.scheduledAt - b.scheduledAt)

  const addAccount = async () => {
    if (!handle.trim()) return
    try { await api.addAccount(platform, handle); setHandle(''); onChanged() } catch (e) { notify((e as Error).message, 'error') }
  }
  const schedule = async (status: 'scheduled' | 'draft') => {
    if (!draft.accountIds.length) return notify('Pick at least one account', 'error')
    await api.createPost({
      title: draft.title, caption: draft.caption, hashtags: draft.hashtags.split(/[\s,]+/).filter(Boolean).map((h) => h.replace(/^#/, '')),
      videoUrl: draft.videoUrl || undefined, accountIds: draft.accountIds, scheduledAt: new Date(draft.when).getTime(), status,
    })
    notify(status === 'draft' ? 'Draft saved' : 'Post scheduled', 'ok')
    setDraft((d) => ({ ...d, title: '', caption: '', hashtags: '' }))
    onChanged()
  }

  return (
    <div className="page schedule">
      <section className="card accounts">
        <h2>Accounts</h2>
        <div className="acct-list">
          {accounts.map((a) => (
            <div key={a.id} className="acct" style={{ ['--c' as string]: pl(a.platform).color }}>
              <span className="dot" />
              <strong>{pl(a.platform).label}</strong>
              <span>@{a.handle.replace(/^@/, '')}</span>
              <span className={`badge ${a.mode === 'api' ? 'ok' : ''}`}>{a.mode === 'api' ? 'Auto-post' : 'Reminder'}</span>
              <button className="small ghost" onClick={async () => { await api.deleteAccount(a.id); onChanged() }}>✕</button>
            </div>
          ))}
          {!accounts.length && <p className="muted">Add the accounts you post to.</p>}
        </div>
        <div className="row">
          <select value={platform} onChange={(e) => setPlatform(e.target.value as SocialAccount['platform'])}>{PLATFORMS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
          <input placeholder="@handle" value={handle} onChange={(e) => setHandle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void addAccount()} />
          <button className="primary" onClick={addAccount}>Add</button>
        </div>
        <p className="hint">
          {platforms.youtube ? 'YouTube auto-posting is on.' : 'YouTube can auto-post once you add your Google API credentials to the server (see README).'} TikTok and Instagram auto-posting need an approved developer app; until then Stark Choppa reminds you when it's time and has the video and caption ready to paste.
        </p>
      </section>

      <section className="card compose">
        <h2>New post</h2>
        <label className="field"><span>Video</span>
          <select value={draft.videoUrl} onChange={(e) => setDraft({ ...draft, videoUrl: e.target.value })}>
            <option value="">Pick an export…</option>
            {exports.map((x) => <option key={x.url} value={x.url}>{x.name}</option>)}
          </select>
        </label>
        <label className="field"><span>Title</span><input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
        <label className="field"><span>Caption</span><textarea rows={3} value={draft.caption} onChange={(e) => setDraft({ ...draft, caption: e.target.value })} /></label>
        <label className="field"><span>Hashtags</span><input placeholder="#edit #tips" value={draft.hashtags} onChange={(e) => setDraft({ ...draft, hashtags: e.target.value })} /></label>
        <div className="field"><span>Post to</span>
          <div className="row wrap">
            {accounts.map((a) => (
              <label key={a.id} className={`pill ${draft.accountIds.includes(a.id) ? 'on' : ''}`} style={{ ['--c' as string]: pl(a.platform).color }}>
                <input type="checkbox" hidden checked={draft.accountIds.includes(a.id)} onChange={(e) => setDraft({ ...draft, accountIds: e.target.checked ? [...draft.accountIds, a.id] : draft.accountIds.filter((x) => x !== a.id) })} />
                {pl(a.platform).label} @{a.handle.replace(/^@/, '')}
              </label>
            ))}
            {!accounts.length && <span className="muted">Add an account first.</span>}
          </div>
        </div>
        <label className="field"><span>When</span><input type="datetime-local" value={draft.when} onChange={(e) => setDraft({ ...draft, when: e.target.value })} /></label>
        <div className="row">
          <button className="primary" onClick={() => void schedule('scheduled')}>Schedule</button>
          <button className="ghost" onClick={() => void schedule('draft')}>Save draft</button>
        </div>
      </section>

      <section className="card calendar">
        <div className="presets-head">
          <h2>Calendar</h2>
          <div className="row">
            <button className="small ghost" onClick={() => setWeekStart(weekStart - 7 * 86400_000)}>‹</button>
            <span>{new Date(weekStart).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – {new Date(weekStart + 6 * 86400_000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
            <button className="small ghost" onClick={() => setWeekStart(weekStart + 7 * 86400_000)}>›</button>
          </div>
        </div>
        <div className="week">
          {days.map((d) => (
            <div key={d} className={`day ${new Date(d).toDateString() === new Date().toDateString() ? 'today' : ''}`}>
              <div className="day-head">{new Date(d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })}</div>
              {sorted.filter((p) => p.scheduledAt >= d && p.scheduledAt < d + 86400_000).map((p) => (
                <div key={p.id} className={`event ${p.status}`} title={p.caption}>
                  <span>{new Date(p.scheduledAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span>
                  <strong>{p.title || p.caption.slice(0, 30) || 'Untitled'}</strong>
                </div>
              ))}
            </div>
          ))}
        </div>
      </section>

      <section className="card queue">
        <h2>Queue</h2>
        {!sorted.length && <p className="muted">Nothing scheduled yet.</p>}
        {sorted.map((p) => (
          <article key={p.id} className={`post ${p.status}`}>
            <div className="post-main">
              <div className="row"><span className={`status ${p.status}`}>{p.status}</span><strong>{p.title || 'Untitled'}</strong><span className="muted">{new Date(p.scheduledAt).toLocaleString()}</span></div>
              <p>{p.caption} {p.hashtags.map((h) => `#${h}`).join(' ')}</p>
              <div className="row wrap">{p.accountIds.map((id) => { const a = accounts.find((x) => x.id === id); return a ? <span key={id} className="pill on" style={{ ['--c' as string]: pl(a.platform).color }}>{pl(a.platform).label}</span> : null })}</div>
              {p.log.length > 1 && <details><summary>Activity</summary><ul className="log">{p.log.map((l, i) => <li key={i}>{l}</li>)}</ul></details>}
            </div>
            <div className="col">
              {p.videoUrl && <a className="button small" href={p.videoUrl} download>Download</a>}
              <button className="small" onClick={() => { void navigator.clipboard.writeText([p.caption, p.hashtags.map((h) => '#' + h).join(' ')].filter(Boolean).join('\n\n')); notify('Caption copied', 'ok') }}>Copy caption</button>
              {p.status !== 'posted' && <button className="small primary" onClick={async () => { await api.publishPost(p.id); onChanged() }}>Post now</button>}
              {p.status === 'ready' && <button className="small ghost" onClick={async () => { await api.updatePost(p.id, { status: 'posted' }); onChanged() }}>Mark posted</button>}
              {p.status === 'draft' && <button className="small ghost" onClick={async () => { await api.updatePost(p.id, { status: 'scheduled' }); onChanged() }}>Schedule</button>}
              <button className="small ghost" onClick={async () => { await api.deletePost(p.id); onChanged() }}>Delete</button>
            </div>
          </article>
        ))}
      </section>
    </div>
  )
}
