import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { creditsPreviewBlob, getLayout } from './api'
import type { Aspect, CreditLine, CreditsStyle, Cut, Layout, MediaItem } from './types'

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

export default function Preview({ videos, cuts, credits, style, aspect, resolution, duration, bgm, bgmStart, bgmVolume }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const videoEls = useRef<Map<string, HTMLVideoElement>>(new Map())
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [layout, setLayout] = useState<Layout | null>(null)
  const [backdrop, setBackdrop] = useState<HTMLImageElement | null>(null)
  const [frame, setFrame] = useState<HTMLImageElement | null>(null)
  const [roll, setRoll] = useState<HTMLImageElement | null>(null)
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
    Promise.all([
      getLayout(aspect, resolution),
      loadImage(`/api/assets/backdrop?${q}`),
      loadImage(`/api/assets/frame?${q}`),
    ]).then(([l, b, f]) => {
      if (cancelled) return
      setLayout(l)
      setBackdrop(b)
      setFrame(f)
    })
    return () => {
      cancelled = true
    }
  }, [aspect, resolution])

  // staff roll image (debounced)
  useEffect(() => {
    let cancelled = false
    const h = setTimeout(() => {
      creditsPreviewBlob(credits, style, aspect, resolution)
        .then((blob) => loadImage(URL.createObjectURL(blob)))
        .then((img) => {
          if (!cancelled) setRoll(img)
        })
        .catch(() => undefined)
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(h)
    }
  }, [credits, style, aspect, resolution])

  // video elements
  useEffect(() => {
    const map = videoEls.current
    for (const v of videos) {
      if (!map.has(v.id)) {
        const el = document.createElement('video')
        el.src = v.url
        el.muted = true
        el.playsInline = true
        el.preload = 'auto'
        el.crossOrigin = 'anonymous'
        map.set(v.id, el)
      }
    }
    for (const id of Array.from(map.keys())) {
      if (!videos.find((v) => v.id === id)) {
        map.get(id)?.removeAttribute('src')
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
  }, [layout, backdrop, frame, roll, locate, videoMap, style.scroll_mode, style.scroll_speed, total])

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
}
