import type {
  Aspect, AutoCutResult, BgmSettings, CreditLine, CreditsStyle, Cut, JobStatus, Layout, MediaItem, Pacing,
  RenderSettings,
} from './types'

async function handle<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`
    try {
      const j = await res.json()
      if (j.detail) msg = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail)
    } catch {
      /* ignore */
    }
    throw new Error(msg)
  }
  return res.json() as Promise<T>
}

export async function uploadMedia(file: File, kind: 'video' | 'audio'): Promise<MediaItem> {
  const fd = new FormData()
  fd.append('file', file)
  return handle(await fetch(kind === 'video' ? '/api/media/upload' : '/api/bgm/upload', { method: 'POST', body: fd }))
}

export async function youtubeMedia(url: string, kind: 'video' | 'audio'): Promise<MediaItem> {
  return handle(
    await fetch(kind === 'video' ? '/api/media/youtube' : '/api/bgm/youtube', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, kind }),
    }),
  )
}

export async function deleteMedia(id: string): Promise<void> {
  await fetch(`/api/media/${id}`, { method: 'DELETE' })
}

export async function autoCut(body: {
  video_ids: string[]
  pacing: Pacing
  target_duration: number | null
  bgm_id: string | null
  bgm_start: number
  seed?: number
}): Promise<AutoCutResult> {
  return handle(
    await fetch('/api/autocut', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

export async function creditsPreset(): Promise<{ text: string; lines: CreditLine[] }> {
  return handle(await fetch('/api/credits/preset'))
}

export async function parseCredits(text: string): Promise<CreditLine[]> {
  const r = await handle<{ lines: CreditLine[] }>(
    await fetch('/api/credits/parse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    }),
  )
  return r.lines
}

export async function creditsToText(credits: CreditLine[]): Promise<string> {
  const r = await handle<{ text: string }>(
    await fetch('/api/credits/to-text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credits }),
    }),
  )
  return r.text
}

export async function getLayout(aspect: Aspect, resolution: number): Promise<Layout> {
  return handle(await fetch(`/api/layout?aspect=${encodeURIComponent(aspect)}&resolution=${resolution}`))
}

export async function creditsPreviewBlob(credits: CreditLine[], style: CreditsStyle, aspect: Aspect, resolution: number) {
  const res = await fetch('/api/credits/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ credits, style, aspect, resolution }),
  })
  if (!res.ok) throw new Error('スタッフロールの描画に失敗しました')
  return res.blob()
}

export async function startRender(body: {
  cuts: Cut[]
  credits: CreditLine[]
  credits_style: CreditsStyle
  bgm: BgmSettings
  settings: RenderSettings
}): Promise<{ job_id: string }> {
  return handle(
    await fetch('/api/render', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

export async function jobStatus(id: string): Promise<JobStatus> {
  return handle(await fetch(`/api/jobs/${id}`))
}

export async function health(): Promise<{ ok: boolean; llm_available: boolean; japanese_font: boolean }> {
  return handle(await fetch('/api/health'))
}
