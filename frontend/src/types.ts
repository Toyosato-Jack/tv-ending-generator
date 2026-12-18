export type Pacing = 'fast' | 'standard' | 'emotional'
export type Aspect = '16:9' | '4:3'

export interface MediaItem {
  id: string
  kind: 'video' | 'audio'
  name: string
  source: string
  url: string
  duration: number
  has_video: boolean
  has_audio: boolean
  width: number
  height: number
  thumbnail?: string
  source_url?: string
}

export interface Cut {
  video_id: string
  start: number
  duration: number
}

export type CreditKind = 'section' | 'role' | 'names' | 'text' | 'divider' | 'spacer'

export interface CreditLine {
  kind: CreditKind
  text: string
  role: string
  names: string[]
}

export interface CreditsStyle {
  font_size: number
  text_color: string
  outline_color: string
  section_color: string
  divider_color: string
  scroll_mode: 'fit' | 'speed'
  scroll_speed: number
  font: 'gothic' | 'mincho' | 'dot'
}

export interface BgmSettings {
  bgm_id: string | null
  start: number
  volume: number
  fade_in: number
  fade_out: number
}

export interface RenderSettings {
  aspect: Aspect
  resolution: 720 | 1080
  fps: number
  duration: number | null
  crossfade: number
  keep_source_audio: boolean
  source_audio_volume: number
  title: string
}

export interface Layout {
  width: number
  height: number
  cx: number
  cy: number
  radius: number
  diameter: number
  video_x: number
  video_y: number
  roll_left: number
  roll_right: number
}

export interface AutoCutResult {
  cuts: Cut[]
  total_duration: number
  target_duration: number
  pacing: Pacing
  method: string
  bpm: number | null
  analysis: { video_id: string; duration: number; scene_changes: number[]; avg_motion: number }[]
}

export interface JobStatus {
  id: string
  status: 'queued' | 'running' | 'done' | 'error'
  progress: number
  message: string
  download_url?: string
  result?: { duration: number; width: number; height: number }
}
