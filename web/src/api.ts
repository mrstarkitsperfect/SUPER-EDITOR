import type {
  ClipKind, ClipSuggestion, EditResult, Job, Learnings, MediaAsset, MulticamGroup, Preset, Region, ScheduledPost, SocialAccount, StorageReport, StorageSettings, FsEntry, SyncMethod, Recognized, Timeline, VideoGuess,
} from '../../shared/types'

export interface SfxInfo { id: string; label: string; duration: number; url: string; about?: string }

export interface AppState {
  media: MediaAsset[]
  presets: Preset[]
  multicams: MulticamGroup[]
  timeline: Timeline
  accounts: SocialAccount[]
  posts: ScheduledPost[]
  sfx: SfxInfo[]
  learnings: Learnings
  /** Several finished edits of the same footage, and which one is on the timeline. */
  cuts: { id: string; name: string; seconds: number }[]
  cutId: string | null
  storage: StorageSettings
  capabilities: { ai: boolean; aiInfo: AIInfo; transcription: boolean; platforms: Record<SocialAccount['platform'], boolean> }
}

export interface AIInfo { mode: 'free' | 'claude'; model: string | null; hasKey: boolean; /** Why it can't be used right now, and what to do. */ problem: string | null }

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method }
  if (body instanceof FormData) init.body = body
  else if (body !== undefined) {
    init.body = JSON.stringify(body)
    init.headers = { 'content-type': 'application/json' }
  }
  const res = await fetch(url, init)
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((j as { error?: string }).error ?? `Request failed (${res.status})`)
  return j as T
}

/**
 * In development the page is served by Vite on :5173 and proxies /api to the server on :8787.
 * Big uploads go straight to the server instead: the dev proxy can drop multi-GB requests,
 * which shows up as a bare "Request failed (500)".
 */
const DIRECT = import.meta.env.DEV ? `${location.protocol}//${location.hostname}:${import.meta.env.VITE_API_PORT ?? 8787}` : ''

function sendOnce<T>(url: string, body: FormData, onProgress?: (f: number) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url)
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total) }
    xhr.upload.onload = () => onProgress?.(1)
    xhr.onerror = () => reject(Object.assign(new Error("Upload failed: can't reach the Stark Choppa server. Is `npm run dev` still running?"), { network: true }))
    xhr.onload = () => {
      let j: unknown = {}
      try { j = JSON.parse(xhr.responseText) } catch { /* not json */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(j as T)
      else reject(new Error((j as { error?: string }).error ?? `Upload failed (${xhr.status}). Check the window running npm run dev for the reason.`))
    }
    xhr.send(body)
  })
}

async function sendWithProgress<T>(path: string, body: FormData, onProgress?: (f: number) => void): Promise<T> {
  if (!DIRECT) return sendOnce<T>(path, body, onProgress)
  try {
    return await sendOnce<T>(DIRECT + path, body, onProgress)
  } catch (e) {
    // e.g. a firewall blocks :8787 from the browser: fall back to the proxy
    if ((e as { network?: boolean }).network) return sendOnce<T>(path, body, onProgress)
    throw e
  }
}

/** One video, one per activity in the footage, or both. */
export type Split = 'one' | 'series' | 'activities' | 'both'
export interface MemeInfo { id: string; name: string; when: string; thumb: string }
export type EditMode = 'auto' | VideoGuess['mode']

export const api = {
  jobs: () => req<Job[]>('GET', '/api/jobs'),
  state: () => req<AppState>('GET', '/api/state'),
  upload: (files: File[], onProgress?: (fraction: number) => void) => {
    const fd = new FormData()
    files.forEach((f) => fd.append('files', f))
    return sendWithProgress<{ asset: MediaAsset; jobId: string }[]>('/api/media', fd, onProgress)
  },
  deleteMedia: (id: string) => req('DELETE', `/api/media/${id}`),
  turn: (id: string) => req<MediaAsset>('POST', `/api/media/${id}/turn`, { degrees: 90 }),
  makePreview: (id: string) => req<{ jobId: string; asset: MediaAsset }>('POST', `/api/media/${id}/preview`, {}),
  transcribe: (id: string) => req<{ jobId: string }>('POST', `/api/media/${id}/transcribe`),
  learnStyle: (fields: { url?: string; file?: File; name?: string; videoType?: string; creator?: string }, onProgress?: (f: number) => void) => {
    const fd = new FormData()
    for (const [k, v] of Object.entries(fields)) if (v) fd.append(k, v as string | Blob)
    return fields.file ? sendWithProgress<{ jobId: string }>('/api/references', fd, onProgress) : req<{ jobId: string }>('POST', '/api/references', fd)
  },
  updatePreset: (id: string, patch: Partial<Preset>) => req<Preset>('PUT', `/api/presets/${id}`, patch),
  duplicatePreset: (id: string) => req<Preset>('POST', `/api/presets/${id}/duplicate`),
  deletePreset: (id: string) => req('DELETE', `/api/presets/${id}`),
  createMulticam: (assetIds: string[], opts: { name?: string; method?: SyncMethod; thorough?: boolean } = {}) => req<{ jobId: string }>('POST', '/api/multicam', { assetIds, ...opts }),
  resyncMulticam: (id: string, method: SyncMethod, thorough = false) => req<{ jobId: string }>('POST', `/api/multicam/${id}/resync`, { method, thorough }),
  editMulticamClips: (id: string, edits: ClipEdit[]) => req<{ group: MulticamGroup; remap: number[]; shift: number }>('POST', `/api/multicam/${id}/clips`, { edits }),
  addToMulticam: (id: string, assetIds: string[], method: SyncMethod) => req<{ jobId: string }>('POST', `/api/multicam/${id}/add`, { assetIds, method }),
  bestAudio: (id: string) => req<MulticamGroup>('POST', `/api/multicam/${id}/best-audio`),
  updateMulticam: (id: string, patch: Partial<MulticamGroup>) => req<MulticamGroup>('PUT', `/api/multicam/${id}`, patch),
  matchColors: (id: string, ref?: number) => req<{ jobId: string }>('POST', `/api/multicam/${id}/color-match`, { ref }),
  deleteMulticam: (id: string) => req('DELETE', `/api/multicam/${id}`),
  /** The edit without the footage, as a file to open elsewhere. */
  saveEdit: (timeline: Timeline) => req<object>('POST', '/api/edit/save', { timeline }),
  openEdit: (file: unknown) => req<{ timeline: Timeline; missing: string[] }>('POST', '/api/edit/open', file),
  saveTimeline: (tl: Timeline) => req('PUT', '/api/timeline', tl),
  append: (timeline: Timeline, src: { assetId?: string; multicamId?: string }) => req<Timeline>('POST', '/api/timeline/append', { timeline, ...src }),
  audioCheck: (timeline: Timeline) => req<AudioCheck>('POST', '/api/audio/check', { timeline }),
  captions: (timeline: Timeline) => req<Timeline>('POST', '/api/timeline/captions', { timeline }),
  prompt: (body: { prompt: string; timeline: Timeline; presetId?: string; selectedItemIds: string[]; playhead: number; regions?: Region[]; history?: { prompt: string; explanation: string[] }[] }) => req<{ jobId: string }>('POST', '/api/prompt', body),
  autoEdit: (body: { assetIds?: string[]; presetId?: string; aspect?: Timeline['aspect']; captions?: boolean; maxDuration?: number | null; prompt?: string; mode?: EditMode; tightenSilence?: boolean; title?: string; cast?: string; split?: Split }) => req<{ jobId: string }>('POST', '/api/autoedit', body),
  /** Another of the finished edits of this footage; the current one is kept as it is. */
  openCut: (cutId: string, timeline: Timeline) => req<{ timeline: Timeline }>('POST', '/api/cuts/open', { cutId, timeline }),
  memes: () => req<MemeInfo[]>('GET', '/api/memes'),
  insertMeme: (body: { meme: string; timeline: Timeline; at: number; cutaway?: boolean; text?: string }) => req<{ timeline: Timeline }>('POST', '/api/memes/insert', body),
  setAI: (mode: AIInfo['mode']) => req<AIInfo>('POST', '/api/ai', { mode }),
  approve: (timeline: Timeline, prompts: string[], title?: string) => req<Learnings>('POST', '/api/learn/approve', { timeline, prompts, title }),
  setMemory: (change: { memory?: string[]; told?: string[] }) => req<Learnings>('PUT', '/api/learn/memory', change),
  recognize: () => req<Recognized>('GET', '/api/recognize'),
  /** Acts out what is said in one part, thinks of something else, or puts the plain shots back. */
  scene: (body: { timeline: Timeline; start: number; end: number; wish?: string; plain?: boolean }) => req<{ jobId: string }>('POST', '/api/scene', body),
  /** Finishes the found clips as shorts, each with its own idea. */
  makeClips: (body: { assetId: string; clips: ClipSuggestion[]; prompt?: string }) => req<{ jobId: string }>('POST', '/api/clips/make', body),
  exportAll: (timeline: Timeline) => req<{ jobId: string }>('POST', '/api/export/all', { timeline }),
  clips: (body: { assetId: string; minLen: number; maxLen: number; count: number; prompt?: string }) => req<{ jobId: string }>('POST', '/api/clips', body),
  exportVideo: (timeline: Timeline, height = 1080) => req<{ jobId: string }>('POST', '/api/export', { timeline, height }),
  exports: () => req<{ name: string; url: string }[]>('GET', '/api/exports'),
  addAccount: (platform: SocialAccount['platform'], handle: string) => req<SocialAccount>('POST', '/api/accounts', { platform, handle }),
  deleteAccount: (id: string) => req('DELETE', `/api/accounts/${id}`),
  createPost: (p: Partial<ScheduledPost>) => req<ScheduledPost>('POST', '/api/posts', p),
  updatePost: (id: string, p: Partial<ScheduledPost>) => req<ScheduledPost>('PUT', `/api/posts/${id}`, p),
  publishPost: (id: string) => req<ScheduledPost>('POST', `/api/posts/${id}/publish`),
  deletePost: (id: string) => req('DELETE', `/api/posts/${id}`),
  job: <T>(id: string) => req<Job<T>>('GET', `/api/jobs/${id}`),
  analyzeAll: () => req<{ jobId: string }>('POST', '/api/media/analyze-all'),
  // storage
  browse: (path?: string) => req<{ path: string | null; parent: string | null; entries: FsEntry[] }>('GET', `/api/fs${path ? `?path=${encodeURIComponent(path)}` : ''}`),
  linkMedia: (paths: string[]) => req<{ jobId: string }>('POST', '/api/media/link', { paths }),
  setStory: (id: string, kind: ClipKind | null, people?: string[]) => req<MediaAsset>('PUT', `/api/media/${id}/story`, { kind, people }),
  relink: (id: string, path: string) => req<MediaAsset>('POST', `/api/media/${id}/relink`, { path }),
  storage: () => req<StorageReport>('GET', '/api/storage'),
  storageSettings: (s: Partial<StorageSettings>) => req<StorageSettings>('PUT', '/api/storage/settings', s),
  clearCache: () => req<{ freed: number }>('POST', '/api/storage/clear-cache'),
  deleteExport: (name: string) => req<{ freed: number }>('DELETE', `/api/exports/${encodeURIComponent(name)}`),
  shrink: (ids: string[]) => req<{ jobId: string }>('POST', '/api/storage/shrink', { ids }),
  moveMedia: (ids: string[], folder: string) => req<{ jobId: string }>('POST', '/api/storage/move', { ids, folder }),
}

/** A change to the files of a multicam (see the multicam editor). */
export type ClipEdit =
  | { op: 'move'; assetId: string; to: number | 'new' }
  | { op: 'remove'; assetId: string }
  | { op: 'offset'; assetId: string; offset: number }

/** Result of a multicam change: group time moved by `shift`; `remap` maps old angle indexes to new (-1 = gone). */
export interface GroupChange { group: MulticamGroup; shift: number; remap?: number[] }

export async function waitJob<T>(id: string, onProgress?: (p: number, msg: string) => void): Promise<T> {
  for (;;) {
    const j = await api.job<T>(id)
    onProgress?.(j.progress, j.message)
    if (j.status === 'done') return j.result as T
    if (j.status === 'error') throw new Error(j.error ?? 'Job failed')
    await new Promise((r) => setTimeout(r, 700))
  }
}

export type { ClipSuggestion, EditResult }

const VIDEO_EXT = /\.(mp4|mov|m4v|mkv|webm|avi|mts|m2ts|mpg|mpeg|wmv|3gp|flv|ts|hevc|mxf)$/i
/** Browsers on Windows often give .mov/.mkv/.mts files an empty type, so check the extension too. */
export const isVideoFile = (f: File) => f.type.startsWith('video/') || VIDEO_EXT.test(f.name)

const AUDIO_EXT = /\.(wav|mp3|m4a|aac|flac|ogg|opus|aif|aiff|wma)$/i
export const isAudioFile = (f: File) => f.type.startsWith('audio/') || AUDIO_EXT.test(f.name)
/** Anything we can import: footage, or audio (music, a recorder track, a mic). */
export const isMediaFile = (f: File) => isVideoFile(f) || isAudioFile(f)

/** True for a pasted link that looks like a video page we can learn a style from. */
export const isVideoLink = (s: string) => /^https?:\/\/\S+$/i.test(s.trim())

/** Which side of the edit's sound has the voice, and the channel fix to suggest. */
export interface AudioCheck { suggest: 'stereo' | 'left' | 'right' | null; left?: number; right?: number; note: string; files?: { name: string; channels: number; left: number; right: number }[] }
