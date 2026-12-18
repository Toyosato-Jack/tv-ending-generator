// Client-side media loading (object URLs + HTML5 metadata) and auto-cut composition for standalone mode.
import type { Cut, MediaItem, Pacing } from './types'

let counter = 0
const uid = () => `local-${Date.now().toString(36)}-${(counter++).toString(36)}`

function loadMeta(url: string, kind: 'video' | 'audio'): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const el = document.createElement(kind === 'video' ? 'video' : 'audio') as HTMLVideoElement
    el.preload = 'metadata'
    el.muted = true
    el.playsInline = true
    el.setAttribute('playsinline', '')
    const done = (d: number) => {
      cleanup()
      resolve({ duration: d, width: el.videoWidth || 0, height: el.videoHeight || 0 })
    }
    const fail = () => {
      cleanup()
      reject(new Error('このファイルはブラウザで再生できません（形式が非対応の可能性があります）'))
    }
    const cleanup = () => {
      el.onloadedmetadata = null
      el.ondurationchange = null
      el.onerror = null
    }
    el.onloadedmetadata = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) done(el.duration)
      else {
        // some files (MediaRecorder output etc.) report Infinity; seek to the end to get the duration
        el.ondurationchange = () => {
          if (Number.isFinite(el.duration)) done(el.duration)
        }
        try {
          el.currentTime = 1e7
        } catch {
          fail()
        }
      }
    }
    el.onerror = fail
    el.src = url
  })
}

function makeThumb(url: string, duration: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    const v = document.createElement('video')
    v.preload = 'auto'
    v.muted = true
    v.playsInline = true
    v.setAttribute('playsinline', '')
    const finish = (s?: string) => {
      v.removeAttribute('src')
      resolve(s)
    }
    const timer = setTimeout(() => finish(undefined), 8000)
    v.onloadeddata = () => {
      try {
        v.currentTime = Math.min(Math.max(duration * 0.2, 0), 5)
      } catch {
        /* ignore */
      }
    }
    v.onseeked = () => {
      clearTimeout(timer)
      try {
        const c = document.createElement('canvas')
        c.width = 320
        c.height = Math.max(1, Math.round((320 * (v.videoHeight || 180)) / (v.videoWidth || 320)))
        c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height)
        finish(c.toDataURL('image/jpeg', 0.7))
      } catch {
        finish(undefined)
      }
    }
    v.onerror = () => {
      clearTimeout(timer)
      finish(undefined)
    }
    v.src = url
  })
}

export async function loadLocalFile(file: File, kind: 'video' | 'audio'): Promise<MediaItem> {
  const url = URL.createObjectURL(file)
  try {
    const meta = await loadMeta(url, kind)
    const thumbnail = kind === 'video' ? await makeThumb(url, meta.duration) : undefined
    return {
      id: uid(),
      kind,
      name: file.name,
      source: 'local',
      url,
      duration: meta.duration,
      has_video: kind === 'video',
      has_audio: kind === 'audio',
      width: meta.width,
      height: meta.height,
      thumbnail,
    }
  } catch (e) {
    URL.revokeObjectURL(url)
    throw e
  }
}

export function releaseLocal(m: MediaItem | null) {
  if (m && m.url.startsWith('blob:')) URL.revokeObjectURL(m.url)
}

// ---------------------------------------------------------------- analysis
interface Analysis {
  video_id: string
  duration: number
  times: number[]
  motion: number[]
  brightness: number[]
  scenes: number[]
}

const PACING: Record<Pacing, [number, number, number]> = {
  fast: [0.8, 2.0, 1.4],
  standard: [1.8, 3.8, 2.7],
  emotional: [3.5, 6.5, 4.8],
}
const FPS = 2
const AW = 64
const AH = 36

function seek(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      v.removeEventListener('seeked', finish)
      resolve()
    }
    v.addEventListener('seeked', finish)
    setTimeout(finish, 1500)
    try {
      v.currentTime = t
    } catch {
      finish()
    }
  })
}

async function analyzeVideo(m: MediaItem, onProgress?: (f: number) => void): Promise<Analysis> {
  const v = document.createElement('video')
  v.preload = 'auto'
  v.muted = true
  v.playsInline = true
  v.setAttribute('playsinline', '')
  v.src = m.url
  await new Promise<void>((resolve) => {
    v.onloadeddata = () => resolve()
    v.onerror = () => resolve()
    setTimeout(resolve, 8000)
  })
  const c = document.createElement('canvas')
  c.width = AW
  c.height = AH
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  const duration = m.duration
  const n = Math.max(1, Math.min(240, Math.floor(duration * FPS)))
  const frames: Float32Array[] = []
  const times: number[] = []
  for (let i = 0; i < n; i++) {
    const t = Math.min(duration - 0.05, (i * duration) / n)
    await seek(v, Math.max(0, t))
    try {
      ctx.drawImage(v, 0, 0, AW, AH)
      const px = ctx.getImageData(0, 0, AW, AH).data
      const g = new Float32Array(AW * AH)
      for (let k = 0; k < AW * AH; k++) g[k] = (0.299 * px[k * 4] + 0.587 * px[k * 4 + 1] + 0.114 * px[k * 4 + 2]) / 255
      frames.push(g)
      times.push(Math.max(0, t))
    } catch {
      /* tainted or not ready */
    }
    onProgress?.((i + 1) / n)
  }
  v.removeAttribute('src')
  const motion: number[] = []
  const brightness: number[] = []
  const diffs: number[] = []
  for (let i = 0; i < frames.length; i++) {
    let b = 0
    for (let k = 0; k < frames[i].length; k++) b += frames[i][k]
    brightness.push(b / frames[i].length)
    if (i === 0) {
      motion.push(0)
      diffs.push(0)
    } else {
      let dsum = 0
      for (let k = 0; k < frames[i].length; k++) dsum += Math.abs(frames[i][k] - frames[i - 1][k])
      const dv = dsum / frames[i].length
      motion.push(dv)
      diffs.push(dv)
    }
  }
  if (motion.length > 1) motion[0] = motion[1]
  const scenes: number[] = []
  for (let i = 1; i < diffs.length; i++) if (diffs[i] > 0.22) scenes.push(Math.round(times[i] * 1000) / 1000)
  if (!times.length) {
    times.push(0)
    motion.push(0)
    brightness.push(0.5)
  }
  return { video_id: m.id, duration, times, motion, brightness, scenes }
}

function scoreWindow(a: Analysis, start: number, dur: number): number {
  let ms = 0, bs = 0, cnt = 0
  for (let i = 0; i < a.times.length; i++) {
    if (a.times[i] >= start && a.times[i] < start + dur) {
      ms += a.motion[i]
      bs += a.brightness[i]
      cnt++
    }
  }
  if (!cnt) return 0
  const motion = ms / cnt
  const bright = bs / cnt
  const darkPenalty = bright < 0.06 ? 0.6 : 0
  const sceneBonus = a.scenes.some((s) => s >= start && s < start + dur) ? 0.15 : 0
  const edgePen = start < 0.5 || start + dur > a.duration - 0.3 ? 0.15 : 0
  return motion + 0.25 * Math.min(bright, 0.6) + sceneBonus - darkPenalty - edgePen
}

interface Cand { video_id: string; start: number; duration: number; score: number }

function candidates(a: Analysis, cutLen: number): Cand[] {
  const step = Math.max(0.5, cutLen / 2)
  const maxStart = Math.max(0, a.duration - cutLen)
  const starts = new Set<number>()
  for (let s = 0; s <= maxStart + 1e-6; s += step) starts.add(Math.round(s * 1000) / 1000)
  for (const sc of a.scenes) if (sc <= maxStart) starts.add(sc)
  const out: Cand[] = []
  for (const st of Array.from(starts).sort((x, y) => x - y)) {
    const d = Math.min(cutLen, a.duration - st)
    if (d < Math.min(0.5, a.duration)) continue
    out.push({ video_id: a.video_id, start: st, duration: Math.round(d * 1000) / 1000, score: scoreWindow(a, st, d) })
  }
  if (!out.length) out.push({ video_id: a.video_id, start: 0, duration: Math.round(a.duration * 1000) / 1000, score: 0 })
  return out
}

function mulberry32(seed: number) {
  let t = seed >>> 0
  return () => {
    t += 0x6d2b79f5
    let r = Math.imul(t ^ (t >>> 15), 1 | t)
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r)
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}

const r3 = (x: number) => Math.round(x * 1000) / 1000

function compose(analyses: Analysis[], target: number, pacing: Pacing, seed: number): Cut[] {
  const rand = mulberry32(seed)
  const [mn, mx, avg] = PACING[pacing] ?? PACING.standard
  const pools = new Map(analyses.map((a) => [a.video_id, candidates(a, avg)]))
  const used = new Map<string, [number, number][]>(analyses.map((a) => [a.video_id, []]))
  const order = analyses.map((a) => a.video_id)
  const durOf = (id: string) => analyses.find((a) => a.video_id === id)!.duration
  const cuts: Cut[] = []
  let t = 0
  let k = 0
  let lastVid: string | null = null
  let guard = 0
  while (t < target - 0.05 && guard < 2000) {
    guard++
    const remaining = target - t
    let clen = mx > mn ? mn + rand() * (mx - mn) : avg
    if (remaining < clen + mn * 0.6) clen = remaining
    clen = Math.max(0.4, Math.min(clen, remaining))
    let vids = [...order.slice(k % order.length), ...order.slice(0, k % order.length)]
    if (order.length > 1 && vids[0] === lastVid) vids = [...vids.slice(1), vids[0]]
    let chosen: Cand | null = null
    for (const vid of vids) {
      const avail = pools.get(vid)!.filter((c) => {
        if (c.duration < clen - 0.05 && c.duration < remaining - 0.05 && durOf(vid) >= clen) return false
        return !used.get(vid)!.some(([u0, u1]) => !(c.start + clen <= u0 + 0.2 || c.start >= u1 - 0.2))
      })
      if (avail.length) {
        avail.sort((a, b) => b.score - a.score)
        const top = avail.slice(0, Math.max(1, Math.floor(avail.length / 4)))
        chosen = top[Math.floor(rand() * top.length)]
        break
      }
    }
    if (!chosen) {
      for (const vid of vids) {
        const pool = pools.get(vid)!
        if (pool.length) {
          chosen = pool.reduce((best, c) => (c.score > best.score ? c : best), pool[0])
          break
        }
      }
    }
    if (!chosen) break
    const vid = chosen.video_id
    const srcDur = durOf(vid)
    let d = Math.min(clen, srcDur - chosen.start)
    if (remaining - d < 0.3) d = Math.min(d, remaining)
    if (d <= 0.2) break
    cuts.push({ video_id: vid, start: r3(chosen.start), duration: r3(d) })
    used.get(vid)!.push([chosen.start, chosen.start + d])
    lastVid = vid
    t += d
    k++
  }
  const total = cuts.reduce((a, c) => a + c.duration, 0)
  if (cuts.length && total > target && Math.abs(total - target) > 0.01) {
    cuts[cuts.length - 1].duration = r3(Math.max(0.3, cuts[cuts.length - 1].duration - (total - target)))
  }
  return cuts
}

export async function clientAutoCut(
  videos: MediaItem[],
  target: number,
  pacing: Pacing,
  seed = Math.floor(Math.random() * 1e9),
  onProgress?: (msg: string) => void,
): Promise<{ cuts: Cut[]; total_duration: number; target_duration: number; scenes: number }> {
  const analyses: Analysis[] = []
  for (let i = 0; i < videos.length; i++) {
    onProgress?.(`動画を解析中… (${i + 1}/${videos.length})`)
    analyses.push(await analyzeVideo(videos[i]))
  }
  const usable = analyses.filter((a) => a.duration > 0.3)
  if (!usable.length) throw new Error('解析できる動画がありません')
  const cuts = compose(usable, target, pacing, seed)
  return {
    cuts,
    total_duration: cuts.reduce((a, c) => a + c.duration, 0),
    target_duration: target,
    scenes: usable.reduce((a, x) => a + x.scenes.length, 0),
  }
}
