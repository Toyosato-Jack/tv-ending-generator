import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { creditsPreviewBlob, getLayout } from './api'
import type { Aspect, CreditLine, CreditsStyle, Cut, Layout, MediaItem } from './types'
import { assetUrl, clientLayout, renderCreditsCanvas } from './clientGraphics'

export interface PreviewHandle {
  /** Record the preview playback (canvas + BGM) to WebM in real time. */
  record: (onProgress?: (p: number) => void) => Promise<Blob>
  canRecord: () => boolean
}

export function recordingSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function'
  )
}

function pickMime(): string | undefined {
  const cands = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']
  for (const c of cands) {
    try {
      if (MediaRecorder.isTypeSupported(c)) return c
    } catch {
      /* ignore */
    }
  }
  return undefined
}

/** Built-in demo animation shown inside the porthole when no cut is available. */
function drawDemo(ctx: CanvasRenderingContext2D, L: Layout, t: number) {
  const { cx, cy, radius: R } = L
  const g = ctx.createRadialGradient(cx, cy, R * 0.1, cx, cy, R)
  const hue = (t * 25) % 360
  g.addColorStop(0, `hsl(${(hue + 40) % 360}, 90%, 60%)`)
  g.addColorStop(0.6, `hsl(${(hue + 220) % 360}, 70%, 35%)`)
  g.addColorStop(1, '#070b1e')
  ctx.fillStyle = g
  ctx.fillRect(cx - R, cy - R, R * 2, R * 2)
  // rotating light rays
  ctx.save()
  ctx.translate(cx, cy)
  ctx.rotate(t * 0.35)
  for (let i = 0; i < 12; i++) {
    ctx.rotate((Math.PI * 2) / 12)
    ctx.fillStyle = i % 2 ? 'rgba(255, 220, 120, 0.16)' : 'rgba(255, 255, 255, 0.08)'
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.arc(0, 0, R * 1.5, -0.13, 0.13)
    ctx.closePath()
    ctx.fill()
  }
  ctx.restore()
  // orbiting glowing orbs
  for (let i = 0; i < 7; i++) {
    const a = t * (0.6 + i * 0.13) + (i * Math.PI * 2) / 7
    const rr = R * (0.35 + 0.25 * Math.sin(t * 0.7 + i))
    const x = cx + Math.cos(a) * rr
    const y = cy + Math.sin(a * 1.3) * rr
    const size = R * (0.06 + 0.04 * Math.sin(t * 2 + i))
    const og = ctx.createRadialGradient(x, y, 0, x, y, size * 2.2)
    og.addColorStop(0, 'rgba(255,255,255,0.95)')
    og.addColorStop(0.4, `hsla(${(hue + i * 50) % 360}, 95%, 65%, 0.8)`)
    og.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = og
    ctx.beginPath()
    ctx.arc(x, y, size * 2.2, 0, Math.PI * 2)
    ctx.fill()
  }
  // caption
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const fs = Math.round(R * 0.17)
  ctx.font = `bold ${fs}px "Noto Sans JP", "Hiragino Kaku Gothic ProN", "Yu Gothic", sans-serif`
  ctx.lineJoin = 'round'
  ctx.lineWidth = fs * 0.22
  ctx.strokeStyle = '#0a1230'
  ctx.strokeText('デモ映像', cx, cy - fs * 0.4)
  ctx.fillStyle = '#ffffff'
  ctx.fillText('デモ映像', cx, cy - fs * 0.4)
  const fs2 = Math.round(R * 0.085)
  ctx.font = `bold ${fs2}px "Noto Sans JP", "Hiragino Kaku Gothic ProN", "Yu Gothic", sans-serif`
  ctx.lineWidth = fs2 * 0.25
  ctx.strokeText('動画を追加すると切り替わります', cx, cy + fs * 0.75)
  ctx.fillStyle = '#ffe08a'
  ctx.fillText('動画を追加すると切り替わります', cx, cy + fs * 0.75)
}

interface Props {
  videos: MediaItem[]
  cuts: Cut[]
  credits: CreditLine[]
  style: CreditsStyle
  aspect: Aspect
  resolution: 720 | 1080
  duration: number | null
  bgm: MediaItem | null
  bgmStart: number
  bgmVolume: number
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = src
  })
}

interface ExtraProps {
  standalone: boolean
}

const Preview = forwardRef<PreviewHandle, Props & ExtraProps>(function Preview(
  { videos, cuts, credits, style, aspect, resolution, duration, bgm, bgmStart, bgmVolume, standalone }, ref) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const videoEls = useRef<Map<string, HTMLVideoElement>>(new Map())
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [layout, setLayout] = useState<Layout | null>(null)
  const [backdrop, setBackdrop] = useState<HTMLImageElement | null>(null)
  const [frame, setFrame] = useState<HTMLImageElement | null>(null)
  const [roll, setRoll] = useState<HTMLImageElement | HTMLCanvasElement | null>(null)
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const timeRef = useRef(0)

  const videoMap = useMemo(() => new Map(videos.map((v) => [v.id, v])), [videos])

  const cutsLen = useMemo(() => cuts.reduce((a, c) => a + c.duration, 0), [cuts])
  const total = useMemo(() => {
    if (duration && duration > 0) return duration
    if (bgm) return Math.max(1, bgm.duration - bgmStart)
    return cutsLen > 0 ? cutsLen : 30
  }, [duration, bgm, bgmStart, cutsLen])

  // layout + assets
  useEffect(() => {
    let cancelled = false
    const q = `aspect=${encodeURIComponent(aspect)}&resolution=${resolution}`
    const tag = aspect === '16:9' ? '169' : '43'
    const local = () =>
      Promise.all([loadImage(assetUrl(`backdrop-${tag}.webp`)), loadImage(assetUrl(`frame-${tag}.webp`))]).then(
        ([b, f]) => [clientLayout(aspect, resolution), b, f] as [Layout, HTMLImageElement, HTMLImageElement],
      )
    const remote = () =>
      Promise.all([getLayout(aspect, resolution), loadImage(`/api/assets/backdrop?${q}`), loadImage(`/api/assets/frame?${q}`)])
    ;(standalone ? local() : remote().catch(local)).then(([l, b, f]) => {
      if (cancelled) return
      setLayout(l)
      setBackdrop(b)
      setFrame(f)
    })
    return () => {
      cancelled = true
    }
  }, [aspect, resolution, standalone])

  // staff roll image (debounced)
  useEffect(() => {
    let cancelled = false
    const h = setTimeout(() => {
      const localRoll = () => {
        if (!cancelled) setRoll(renderCreditsCanvas(credits, style, aspect, resolution))
      }
      if (standalone) {
        localRoll()
        return
      }
      creditsPreviewBlob(credits, style, aspect, resolution)
        .then((blob) => loadImage(URL.createObjectURL(blob)))
        .then((img) => {
          if (!cancelled) setRoll(img)
        })
        .catch(localRoll)
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(h)
    }
  }, [credits, style, aspect, resolution, standalone])

  // video elements
  useEffect(() => {
    const map = videoEls.current
    for (const v of videos) {
      if (!map.has(v.id)) {
        const el = document.createElement('video')
        el.src = v.url
        el.muted = true
        el.playsInline = true
        el.setAttribute('playsinline', '')
        el.setAttribute('webkit-playsinline', '')
        el.preload = 'auto'
        el.muted = true
        el.className = 'hidden-media'
        document.body.appendChild(el)
        map.set(v.id, el)
      }
    }
    for (const id of Array.from(map.keys())) {
      if (!videos.find((v) => v.id === id)) {
        const el = map.get(id)
        el?.pause()
        el?.removeAttribute('src')
        el?.remove()
        map.delete(id)
      }
    }
  }, [videos])

  // bgm element
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current = null
    }
    if (bgm) {
      const a = new Audio(bgm.url)
      a.preload = 'auto'
      audioRef.current = a
    }
    return () => {
      audioRef.current?.pause()
    }
  }, [bgm])

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = Math.max(0, Math.min(1, bgmVolume))
  }, [bgmVolume])

  const locate = useCallback(
    (t: number): { cut: Cut; offset: number } | null => {
      if (cuts.length === 0 || cutsLen <= 0) return null
      let tt = t % cutsLen
      for (const c of cuts) {
        if (tt < c.duration) return { cut: c, offset: tt }
        tt -= c.duration
      }
      const last = cuts[cuts.length - 1]
      return { cut: last, offset: last.duration }
    },
    [cuts, cutsLen],
  )

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas || !layout) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const { width: W, height: H } = layout
    if (canvas.width !== W) canvas.width = W
    if (canvas.height !== H) canvas.height = H
    const t = timeRef.current
    if (backdrop) ctx.drawImage(backdrop, 0, 0, W, H)
    else {
      ctx.fillStyle = '#070b16'
      ctx.fillRect(0, 0, W, H)
    }

    const loc = locate(t)
    ctx.save()
    ctx.beginPath()
    ctx.arc(layout.cx, layout.cy, layout.radius, 0, Math.PI * 2)
    ctx.clip()
    ctx.fillStyle = '#000'
    ctx.fillRect(layout.video_x, layout.video_y, layout.diameter, layout.diameter)
    if (loc) {
      const el = videoEls.current.get(loc.cut.video_id)
      const meta = videoMap.get(loc.cut.video_id)
      if (el && meta && el.readyState >= 2) {
        const vw = el.videoWidth || meta.width
        const vh = el.videoHeight || meta.height
        const D = layout.diameter
        const s = Math.max(D / vw, D / vh)
        const dw = vw * s
        const dh = vh * s
        try {
          ctx.drawImage(el, layout.cx - dw / 2, layout.cy - dh / 2, dw, dh)
        } catch {
          /* not ready */
        }
      }
    } else if (videos.length === 0 || cuts.length === 0) {
      drawDemo(ctx, layout, t)
    } else {
      ctx.fillStyle = '#8a8fa8'
      ctx.font = `${Math.round(H * 0.03)}px sans-serif`
      ctx.textAlign = 'center'
      ctx.fillText('動画を追加してカット構成を作成', layout.cx, layout.cy)
    }
    ctx.restore()

    if (frame) ctx.drawImage(frame, 0, 0, W, H)

    if (roll) {
      let y: number
      if (style.scroll_mode === 'speed') {
        y = H - style.scroll_speed * (H / 1080) * t
      } else {
        y = H - (H + roll.height) * (t / total)
      }
      ctx.drawImage(roll, layout.roll_left, y)
    }
  }, [layout, backdrop, frame, roll, locate, videoMap, style.scroll_mode, style.scroll_speed, total, videos.length, cuts.length])

  // sync video playback to timeline
  const syncVideos = useCallback(
    (t: number, isPlaying: boolean) => {
      const loc = locate(t)
      const activeId = loc?.cut.video_id
      for (const [id, el] of videoEls.current) {
        if (id !== activeId && !el.paused) el.pause()
      }
      if (!loc) return
      const el = videoEls.current.get(activeId!)
      if (!el) return
      const target = loc.cut.start + loc.offset
      if (Math.abs(el.currentTime - target) > (isPlaying ? 0.3 : 0.04)) {
        try {
          el.currentTime = target
        } catch {
          /* ignore */
        }
      }
      if (isPlaying && el.paused) el.play().catch(() => undefined)
      if (!isPlaying && !el.paused) el.pause()
    },
    [locate],
  )

  useEffect(() => {
    let raf = 0
    let last = performance.now()
    const tick = (now: number) => {
      const dt = (now - last) / 1000
      last = now
      if (playing) {
        let nt = timeRef.current + dt
        if (nt >= total) {
          nt = total
          setPlaying(false)
          audioRef.current?.pause()
        }
        timeRef.current = nt
        setTime(nt)
      }
      syncVideos(timeRef.current, playing)
      draw()
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, total, draw, syncVideos])

  const seek = (t: number) => {
    timeRef.current = t
    setTime(t)
    if (audioRef.current) audioRef.current.currentTime = bgmStart + t
  }

  const toggle = () => {
    if (playing) {
      setPlaying(false)
      audioRef.current?.pause()
    } else {
      if (timeRef.current >= total - 0.05) seek(0)
      if (audioRef.current) {
        audioRef.current.currentTime = bgmStart + timeRef.current
        audioRef.current.play().catch(() => undefined)
      }
      setPlaying(true)
    }
  }


  useEffect(() => {
    ctl.current = { seek, toggle, total, playing }
  })
  const ctl = useRef<{ seek: (t: number) => void; toggle: () => void; total: number; playing: boolean }>({
    seek, toggle, total, playing,
  })

  useImperativeHandle(ref, () => ({
    canRecord: () => recordingSupported(),
    record: async (onProgress) => {
      const canvas = canvasRef.current
      if (!canvas || !recordingSupported()) throw new Error('このブラウザは録画に対応していません')
      const stream = canvas.captureStream(30)
      let actx: AudioContext | null = null
      const audioEl = audioRef.current
      if (audioEl && bgm) {
        try {
          const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
          actx = new AC()
          const srcNode = actx.createMediaElementSource(audioEl)
          const dest = actx.createMediaStreamDestination()
          const gain = actx.createGain()
          gain.gain.value = 1
          srcNode.connect(gain)
          gain.connect(dest)
          gain.connect(actx.destination)
          dest.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr))
          await actx.resume().catch(() => undefined)
        } catch {
          actx = null
        }
      }
      const mime = pickMime()
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 8_000_000 } : undefined)
      const chunks: Blob[] = []
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size) chunks.push(e.data)
      }
      const finished = new Promise<Blob>((resolve) => {
        rec.onstop = () => resolve(new Blob(chunks, { type: rec.mimeType || 'video/webm' }))
      })
      ctl.current.seek(0)
      await new Promise((r) => setTimeout(r, 150))
      rec.start(500)
      if (!ctl.current.playing) ctl.current.toggle()
      const totalT = ctl.current.total
      await new Promise<void>((resolve) => {
        const iv = window.setInterval(() => {
          const t = timeRef.current
          onProgress?.(Math.min(1, t / totalT))
          if (t >= totalT - 0.02) {
            window.clearInterval(iv)
            resolve()
          }
        }, 100)
      })
      await new Promise((r) => setTimeout(r, 200))
      rec.stop()
      const blob = await finished
      stream.getTracks().forEach((tr) => tr.stop())
      onProgress?.(1)
      return blob
    },
  }))

  const fmt = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`

  return (
    <div className="preview">
      <canvas ref={canvasRef} className="preview-canvas" />
      <div className="preview-controls">
        <button className="btn primary" onClick={toggle}>
          {playing ? '❚❚ 一時停止' : '▶ プレビュー再生'}
        </button>
        <input
          type="range"
          min={0}
          max={total}
          step={0.05}
          value={Math.min(time, total)}
          onChange={(e) => seek(parseFloat(e.target.value))}
        />
        <span className="timecode">
          {fmt(time)} / {fmt(total)}
        </span>
      </div>
    </div>
  )
})

export default Preview
