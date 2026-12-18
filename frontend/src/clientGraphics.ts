// Client-side equivalents of backend/app/graphics.py (layout, credits parsing and staff-roll drawing)
// used in browser standalone mode (GitHub Pages).
import type { Aspect, CreditLine, CreditsStyle, Layout } from './types'

export function outputSize(aspect: Aspect, resolution: number): [number, number] {
  const h = Math.floor(resolution)
  let w = Math.round(h * (aspect === '16:9' ? 16 / 9 : 4 / 3))
  w += w % 2
  return [w, h + (h % 2)]
}

export function clientLayout(aspect: Aspect, resolution: number): Layout {
  const [W, H] = outputSize(aspect, resolution)
  let cx: number, cy: number, d: number, rollL: number, rollR: number
  if (aspect === '16:9') {
    cx = 0.315 * W; cy = 0.52 * H; d = 0.64 * H; rollL = 0.575 * W; rollR = 0.965 * W
  } else {
    cx = 0.285 * W; cy = 0.52 * H; d = 0.53 * H; rollL = 0.565 * W; rollR = 0.97 * W
  }
  const r = d / 2
  return {
    width: W, height: H,
    cx: Math.round(cx), cy: Math.round(cy), radius: Math.round(r), diameter: Math.round(r) * 2,
    video_x: Math.round(cx) - Math.round(r), video_y: Math.round(cy) - Math.round(r),
    roll_left: Math.round(rollL), roll_right: Math.round(rollR),
  }
}

export const VARIETY_PRESET = `[おだいばZ会]

〈出演〉 岡村 隆史
　　　　矢部 浩之
　　　　加藤 浩次
　　　　濱口 優
　　　　有野 晋哉
　　　　山本 圭壱
　　　　鈴木 紗理奈

----------------

[企画・構成]
　　　高須 光聖

[ディレクター]
　　　片岡 飛鳥
　　　星野 淳一郎

[プロデューサー]
　　　吉田 正樹

----------------

ご視聴ありがとうございました
`

const SECTION_RE = /^[[［【](.+?)[\]］】]\s*$/
const ROLE_RE = /^[〈＜<《](.+?)[〉＞>》]\s*(.*)$/
const DIV_RE = /^\s*([-─―ー=＝]{3,}|---|\*\*\*)\s*$/

const line = (kind: CreditLine['kind'], extra: Partial<CreditLine> = {}): CreditLine => ({
  kind, text: '', role: '', names: [], ...extra,
})

function afterSection(lines: CreditLine[]): boolean {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].kind === 'spacer') continue
    return lines[i].kind === 'section' || lines[i].kind === 'names'
  }
  return false
}

const isIndented = (s: string) => s.startsWith(' ') || s.startsWith('\u3000') || s.startsWith('\t')

export function parseCreditsText(text: string): CreditLine[] {
  const lines: CreditLine[] = []
  for (const raw of (text || '').replace(/\r\n/g, '\n').split('\n')) {
    const s = raw.replace(/\s+$/u, '')
    const stripped = s.trim()
    if (!stripped) {
      lines.push(line('spacer'))
      continue
    }
    if (DIV_RE.test(stripped)) {
      lines.push(line('divider'))
      continue
    }
    let m = SECTION_RE.exec(stripped)
    if (m) {
      lines.push(line('section', { text: m[1].trim() }))
      continue
    }
    m = ROLE_RE.exec(stripped)
    if (m) {
      let names = m[2].trim() ? m[2].trim().split(/[\s\u3000]+/).filter(Boolean) : []
      if (names.length === 2) names = [names.join(' ')]
      lines.push(line('role', { role: m[1].trim(), names }))
      continue
    }
    const last = lines[lines.length - 1]
    if (last && (last.kind === 'role' || last.kind === 'names') && isIndented(s)) {
      last.names.push(stripped)
      continue
    }
    if (isIndented(s) && lines.length && afterSection(lines)) {
      if (last && last.kind === 'names') last.names.push(stripped)
      else lines.push(line('names', { names: [stripped] }))
      continue
    }
    lines.push(line('text', { text: stripped }))
  }
  while (lines.length && lines[0].kind === 'spacer') lines.shift()
  while (lines.length && lines[lines.length - 1].kind === 'spacer') lines.pop()
  return lines
}

export function creditsToText(lines: CreditLine[]): string {
  const out: string[] = []
  for (const ln of lines) {
    if (ln.kind === 'section') out.push(`[${ln.text}]`)
    else if (ln.kind === 'role') {
      const names = ln.names.length ? ln.names : ['']
      out.push(`〈${ln.role}〉 ${names[0]}`.replace(/\s+$/u, ''))
      for (const n of names.slice(1)) out.push('\u3000\u3000\u3000\u3000' + n)
    } else if (ln.kind === 'names') {
      for (const n of ln.names) out.push('\u3000\u3000' + n)
    } else if (ln.kind === 'divider') out.push('------------')
    else if (ln.kind === 'spacer') out.push('')
    else out.push(ln.text)
  }
  return out.join('\n')
}

function hexColor(s: string, def: string): string {
  const t = (s || '').trim()
  return /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(t) ? (t.startsWith('#') ? t : '#' + t) : def
}

const FONT_STACKS: Record<CreditsStyle['font'], string> = {
  gothic: '"Noto Sans JP", "Noto Sans CJK JP", "Hiragino Kaku Gothic ProN", "Hiragino Sans", "Yu Gothic", YuGothic, Meiryo, sans-serif',
  mincho: '"Noto Serif JP", "Noto Serif CJK JP", "Hiragino Mincho ProN", "Yu Mincho", YuMincho, serif',
  dot: '"DotGothic16", "Noto Sans JP", "Noto Sans CJK JP", "Hiragino Kaku Gothic ProN", monospace',
}

type Row = { kind: string; payload: unknown; h: number }

/** Draw the staff roll onto a tall transparent canvas (same layout rules as the server renderer). */
export function renderCreditsCanvas(lines: CreditLine[], style: CreditsStyle, aspect: Aspect, resolution: number): HTMLCanvasElement {
  const L = clientLayout(aspect, resolution)
  const H = L.height
  const scale = H / 1080
  const W = L.roll_right - L.roll_left
  const fs = Math.max(8, Math.round(style.font_size * scale))
  const stack = FONT_STACKS[style.font] ?? FONT_STACKS.gothic
  const font = `bold ${fs}px ${stack}`
  const secFont = `bold ${Math.trunc(fs * 1.05)}px ${stack}`
  const stroke = Math.max(2, Math.round(fs * 0.11))
  const fill = hexColor(style.text_color, '#ffffff')
  const outline = hexColor(style.outline_color, '#0a1230')
  const secFill = hexColor(style.section_color, '#ffe08a')
  const divCol = hexColor(style.divider_color, '#e8c060')

  const measure = document.createElement('canvas').getContext('2d')!
  const lineH = Math.trunc(fs * 1.55)
  const rows: Row[] = []
  for (const ln of lines) {
    if (ln.kind === 'spacer') rows.push({ kind: 'spacer', payload: null, h: Math.trunc(lineH * 0.6) })
    else if (ln.kind === 'divider') rows.push({ kind: 'divider', payload: null, h: Math.trunc(lineH * 0.9) })
    else if (ln.kind === 'section') rows.push({ kind: 'section', payload: `[${ln.text}]`, h: Math.trunc(lineH * 1.15) })
    else if (ln.kind === 'role') {
      const names = ln.names.length ? ln.names : ['']
      rows.push({ kind: 'role', payload: [ln.role, names[0]], h: lineH })
      for (const n of names.slice(1)) rows.push({ kind: 'name', payload: n, h: lineH })
    } else if (ln.kind === 'names') {
      for (const n of ln.names) rows.push({ kind: 'names', payload: n, h: lineH })
    } else rows.push({ kind: 'text', payload: ln.text, h: lineH })
  }
  const pad = Math.trunc(fs * 0.6)
  const totalH = pad * 2 + rows.reduce((a, r) => a + r.h, 0) + fs

  const mk = () => {
    const c = document.createElement('canvas')
    c.width = W
    c.height = Math.max(totalH, 10)
    return c
  }
  const img = mk()
  const shadow = mk()
  const d = img.getContext('2d')!
  const sd = shadow.getContext('2d')!

  const roleX = Math.trunc(W * 0.04)
  let maxRoleW = 0
  measure.font = font
  for (const r of rows) {
    if (r.kind === 'role') {
      const [role] = r.payload as [string, string]
      maxRoleW = Math.max(maxRoleW, measure.measureText(`〈${role}〉`).width)
    }
  }
  let nameX = maxRoleW ? roleX + Math.trunc(maxRoleW) + Math.trunc(fs * 0.9) : Math.trunc(W * 0.2)
  nameX = Math.min(nameX, Math.trunc(W * 0.6))

  const drawText = (x: number, y: number, text: string, fnt: string, color: string, align: CanvasTextAlign) => {
    const off = Math.max(2, Math.trunc(fs * 0.08))
    for (const [ctx, dx, col, extra] of [[sd, off, 'rgba(0,0,0,0.745)', 0], [d, 0, color, 0]] as const) {
      ctx.font = fnt
      ctx.textAlign = align
      ctx.textBaseline = 'middle'
      ctx.lineJoin = 'round'
      ctx.lineWidth = stroke * 2
      ctx.strokeStyle = ctx === sd ? 'rgba(0,0,0,0.745)' : outline
      ctx.strokeText(text, x + dx, y + dx)
      ctx.fillStyle = col
      ctx.fillText(text, x + dx, y + dx)
      void extra
    }
  }

  let y = pad
  for (const r of rows) {
    const cy = y + r.h / 2
    if (r.kind === 'divider') {
      const x0 = Math.trunc(W * 0.06)
      const x1 = Math.trunc(W * 0.94)
      const lw = Math.max(2, Math.trunc(fs * 0.06))
      const off = Math.max(2, Math.trunc(fs * 0.06))
      sd.strokeStyle = 'rgba(0,0,0,0.67)'
      sd.lineWidth = lw + 2
      sd.beginPath(); sd.moveTo(x0 + off, cy + off); sd.lineTo(x1 + off, cy + off); sd.stroke()
      d.strokeStyle = divCol
      d.lineWidth = lw
      d.beginPath(); d.moveTo(x0, cy); d.lineTo(x1, cy); d.stroke()
    } else if (r.kind === 'section') drawText(roleX, cy, r.payload as string, secFont, secFill, 'left')
    else if (r.kind === 'role') {
      const [role, first] = r.payload as [string, string]
      drawText(roleX, cy, `〈${role}〉`, font, fill, 'left')
      if (first) drawText(nameX, cy, first, font, fill, 'left')
    } else if (r.kind === 'name') drawText(nameX, cy, r.payload as string, font, fill, 'left')
    else if (r.kind === 'names') drawText(W * 0.92, cy, r.payload as string, font, fill, 'right')
    else if (r.kind === 'text') drawText(W / 2, cy, r.payload as string, font, fill, 'center')
    y += r.h
  }

  const out = mk()
  const od = out.getContext('2d')!
  od.filter = `blur(${Math.max(1, fs * 0.06)}px)`
  od.drawImage(shadow, 0, 0)
  od.filter = 'none'
  od.drawImage(img, 0, 0)
  return out
}

export function assetUrl(name: string): string {
  return `${import.meta.env.BASE_URL}assets/${name}`
}
