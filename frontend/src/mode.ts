// Runtime mode: backend (local / Docker, FastAPI) vs standalone (GitHub Pages / static hosting).
import { useEffect, useState } from 'react'

export type AppMode = 'detecting' | 'backend' | 'standalone'

const forced = String(import.meta.env.VITE_STATIC_MODE ?? '').toLowerCase() === 'true'

export async function detectMode(): Promise<AppMode> {
  if (forced) return 'standalone'
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 4000)
    const res = await fetch(`${import.meta.env.BASE_URL}api/health`, { signal: ctrl.signal, cache: 'no-store' })
    clearTimeout(timer)
    if (res.ok) {
      const j = await res.json().catch(() => null)
      if (j && j.ok) return 'backend'
    }
  } catch {
    /* no backend */
  }
  return 'standalone'
}

export function useAppMode(): AppMode {
  const [mode, setMode] = useState<AppMode>(forced ? 'standalone' : 'detecting')
  useEffect(() => {
    if (forced) return
    let alive = true
    detectMode().then((m) => {
      if (alive) setMode(m)
    })
    return () => {
      alive = false
    }
  }, [])
  return mode
}
