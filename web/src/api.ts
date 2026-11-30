import type {
  ClipSuggestion, EditResult, Job, Learnings, MediaAsset, MulticamGroup, Preset, Region, ScheduledPost, SocialAccount, Timeline,
} from '../../shared/types'

export interface SfxInfo { id: string; label: string; duration: number; url: string }

export interface AppState {
  media: MediaAsset[]
  presets: Preset[]
  multicams: MulticamGroup[]
  timeline: Timeline
  accounts: SocialAccount[]
  posts: ScheduledPost[]
  sfx: SfxInfo[]
  learnings: Learnings
  capabilities: { ai: boolean; transcription: boolean; platforms: Record<SocialAccount['platform'], boolean> }
}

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

export const api = {
  state: () => req<AppState>('GET', '/api/state'),
  upload: (files: File[], onProgress?: (fraction: number) => void) =>
    new Promise<{ asset: MediaAsset; jobId: string }[]>((resolve, reject) => {
      const fd = new FormData()
      files.forEach((f) => fd.append('files', f))
      const xhr = new XMLHttpRequest()
      xhr.open('POST', '/api/media')
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total) }
      xhr.upload.onload = () => onProgress?.(1)
      xhr.onerror = () => reject(new Error("Upload failed: can't reach the Stylecut server. Is `npm run dev` still running?"))
      xhr.onload = () => {
        let j: unknown = {}
        try { j = JSON.parse(xhr.responseText) } catch { /* not json */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve(j as { asset: MediaAsset; jobId: string }[])
        else reject(new Error((j as { error?: string }).error ?? `Upload failed (${xhr.status})`))
      }
      xhr.send(fd)
    }),
  deleteMedia: (id: string) => req('DELETE', `/api/media/${id}`),
  transcribe: (id: string) => req<{ jobId: string }>('POST', `/api/media/${id}/transcribe`),
  learnStyle: (fields: { url?: string; file?: File; name?: string; videoType?: string; creator?: string }) => {
    const fd = new FormData()
    for (const [k, v] of Object.entries(fields)) if (v) fd.append(k, v as string | Blob)
    return req<{ jobId: string }>('POST', '/api/references', fd)
  },
  updatePreset: (id: string, patch: Partial<Preset>) => req<Preset>('PUT', `/api/presets/${id}`, patch),
  duplicatePreset: (id: string) => req<Preset>('POST', `/api/presets/${id}/duplicate`),
  deletePreset: (id: string) => req('DELETE', `/api/presets/${id}`),
  createMulticam: (assetIds: string[], name?: string) => req<{ jobId: string }>('POST', '/api/multicam', { assetIds, name }),
  deleteMulticam: (id: string) => req('DELETE', `/api/multicam/${id}`),
  saveTimeline: (tl: Timeline) => req('PUT', '/api/timeline', tl),
  append: (timeline: Timeline, src: { assetId?: string; multicamId?: string }) => req<Timeline>('POST', '/api/timeline/append', { timeline, ...src }),
  captions: (timeline: Timeline) => req<Timeline>('POST', '/api/timeline/captions', { timeline }),
  prompt: (body: { prompt: string; timeline: Timeline; presetId?: string; selectedItemIds: string[]; playhead: number; regions?: Region[]; history?: { prompt: string; explanation: string[] }[] }) => req<{ jobId: string }>('POST', '/api/prompt', body),
  autoEdit: (body: { assetIds?: string[]; presetId?: string; aspect?: Timeline['aspect']; captions?: boolean; maxDuration?: number | null; prompt?: string }) => req<{ jobId: string }>('POST', '/api/autoedit', body),
  approve: (timeline: Timeline, prompts: string[], title?: string) => req<Learnings>('POST', '/api/learn/approve', { timeline, prompts, title }),
  setMemory: (memory: string[]) => req<Learnings>('PUT', '/api/learn/memory', { memory }),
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
}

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

/** True for a pasted link that looks like a video page we can learn a style from. */
export const isVideoLink = (s: string) => /^https?:\/\/\S+$/i.test(s.trim())
