"""Pillow rendering of the studio background, golden porthole frame and staff roll."""
from __future__ import annotations

import math
import os
import re
from pathlib import Path
from typing import List, Optional, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from .models import CreditLine, CreditsStyle

FONT_DIR = Path(__file__).resolve().parent.parent / "fonts"

_FONT_CANDIDATES = {
    "gothic": [
        (str(FONT_DIR / "NotoSansCJKjp-Bold.otf"), 0),
        ("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 0),
        ("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", 0),
        ("/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc", 0),
        ("/usr/share/fonts/noto-cjk/NotoSansCJK-Bold.ttc", 0),
        ("/System/Library/Fonts/ヒラギノ角ゴシック W6.ttc", 0),
        ("C:/Windows/Fonts/YuGothB.ttc", 0),
        ("C:/Windows/Fonts/meiryob.ttc", 0),
    ],
    "mincho": [
        (str(FONT_DIR / "NotoSerifCJKjp-Bold.otf"), 0),
        ("/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc", 0),
        ("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 0),
    ],
    "dot": [
        (str(FONT_DIR / "DotGothic16-Regular.ttf"), 0),
        ("/usr/share/fonts/truetype/dotgothic16/DotGothic16-Regular.ttf", 0),
        ("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 0),
    ],
}


def find_font(kind: str = "gothic") -> Tuple[str, int]:
    env = os.environ.get("JP_FONT_PATH")
    cands = ([(env, 0)] if env else []) + _FONT_CANDIDATES.get(kind, []) + _FONT_CANDIDATES["gothic"]
    for path, idx in cands:
        if path and os.path.exists(path):
            try:
                ImageFont.truetype(path, 20, index=idx)
                return path, idx
            except Exception:
                continue
    raise RuntimeError("日本語フォントが見つかりません。Noto Sans CJK をインストールするか JP_FONT_PATH を設定してください。")


def load_font(size: int, kind: str = "gothic") -> ImageFont.FreeTypeFont:
    path, idx = find_font(kind)
    return ImageFont.truetype(path, max(6, int(size)), index=idx)


def hex_rgb(s: str, default=(255, 255, 255)) -> Tuple[int, int, int]:
    s = (s or "").strip().lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    try:
        return tuple(int(s[i:i + 2], 16) for i in (0, 2, 4))  # type: ignore
    except Exception:
        return default


# ---------------------------------------------------------------- layout
def output_size(aspect: str, resolution: int) -> Tuple[int, int]:
    h = int(resolution)
    w = int(round(h * (16 / 9 if aspect == "16:9" else 4 / 3)))
    return w + (w % 2), h + (h % 2)


def layout(aspect: str, resolution: int) -> dict:
    W, H = output_size(aspect, resolution)
    if aspect == "16:9":
        cx, cy, d = 0.315 * W, 0.52 * H, 0.64 * H
        roll_l, roll_r = 0.575 * W, 0.965 * W
    else:
        cx, cy, d = 0.285 * W, 0.52 * H, 0.53 * H
        roll_l, roll_r = 0.565 * W, 0.97 * W
    r = d / 2
    return {
        "width": W, "height": H,
        "cx": int(round(cx)), "cy": int(round(cy)), "radius": int(round(r)),
        "diameter": int(round(r)) * 2,
        "video_x": int(round(cx)) - int(round(r)), "video_y": int(round(cy)) - int(round(r)),
        "roll_left": int(round(roll_l)), "roll_right": int(round(roll_r)),
    }


# ---------------------------------------------------------------- background & frame
def _radial(W, H, cx, cy, radius, color, strength):
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    dist = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2) / radius
    a = np.clip(1 - dist, 0, 1) ** 2 * strength
    return a[..., None] * np.array(color, dtype=np.float32)


def render_background(aspect: str, resolution: int) -> Image.Image:
    """Dark navy-black metallic studio backdrop with subtle reflections."""
    L = layout(aspect, resolution)
    W, H = L["width"], L["height"]
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    xn, yn = xx / W, yy / H
    base = np.zeros((H, W, 3), dtype=np.float32)
    top = np.array([10, 14, 30], dtype=np.float32)
    bot = np.array([3, 5, 12], dtype=np.float32)
    base += top * (1 - yn[..., None]) + bot * yn[..., None]
    # cool studio lights
    base += _radial(W, H, W * 0.18, H * 0.05, W * 0.55, (40, 60, 120), 0.9)
    base += _radial(W, H, W * 0.85, H * 0.15, W * 0.45, (30, 45, 95), 0.8)
    base += _radial(W, H, W * 0.55, H * 1.05, W * 0.6, (25, 35, 70), 0.7)
    # brushed metal diagonal streaks
    rng = np.random.default_rng(7)
    noise = rng.normal(0, 1, (H, W)).astype(np.float32)
    streak = Image.fromarray(((noise * 30) + 128).clip(0, 255).astype(np.uint8))
    streak = streak.filter(ImageFilter.GaussianBlur(radius=max(1, W / 900)))
    streak = streak.resize((W // 6, H), Image.BILINEAR).resize((W, H), Image.BICUBIC)
    st = (np.asarray(streak).astype(np.float32) - 128) / 128
    base += st[..., None] * np.array([10, 12, 18], dtype=np.float32)
    # diagonal sheen bands
    diag = np.sin((xn * 1.3 + yn * 0.9) * math.pi * 3.0) ** 8
    base += diag[..., None] * np.array([14, 18, 30], dtype=np.float32)
    # floor reflection line
    floor = np.exp(-((yn - 0.9) ** 2) / 0.002)
    base += floor[..., None] * np.array([18, 22, 38], dtype=np.float32)
    # vignette
    vx = (xn - 0.5) * 2
    vy = (yn - 0.5) * 2
    vig = np.clip(1 - 0.45 * (vx ** 2 + vy ** 2) ** 1.2, 0.25, 1)
    base *= vig[..., None]
    img = Image.fromarray(base.clip(0, 255).astype(np.uint8), "RGB").convert("RGBA")
    return img


def _ring_mask(size, cx, cy, r_out, r_in, ss=3):
    m = Image.new("L", (size[0] * ss, size[1] * ss), 0)
    d = ImageDraw.Draw(m)
    d.ellipse([(cx - r_out) * ss, (cy - r_out) * ss, (cx + r_out) * ss, (cy + r_out) * ss], fill=255)
    d.ellipse([(cx - r_in) * ss, (cy - r_in) * ss, (cx + r_in) * ss, (cy + r_in) * ss], fill=0)
    return m.resize(size, Image.LANCZOS)


def _circle_mask(size, cx, cy, r, ss=3):
    m = Image.new("L", (size[0] * ss, size[1] * ss), 0)
    ImageDraw.Draw(m).ellipse([(cx - r) * ss, (cy - r) * ss, (cx + r) * ss, (cy + r) * ss], fill=255)
    return m.resize(size, Image.LANCZOS)


def render_frame_overlay(aspect: str, resolution: int) -> Image.Image:
    """Transparent overlay: dark metallic collar + glowing golden porthole ring."""
    L = layout(aspect, resolution)
    W, H = L["width"], L["height"]
    cx, cy, R = L["cx"], L["cy"], L["radius"]
    size = (W, H)
    out = Image.new("RGBA", size, (0, 0, 0, 0))

    ring_w = R * 0.085
    r_in = R
    r_out = R + ring_w

    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    dx, dy = xx - cx, yy - cy
    dist = np.sqrt(dx ** 2 + dy ** 2)
    ang = np.arctan2(dy, dx)

    # ---- outer amber glow
    glow = np.clip(1 - np.abs(dist - (r_out + ring_w * 0.3)) / (ring_w * 3.2), 0, 1) ** 1.6
    glow_layer = np.zeros((H, W, 4), dtype=np.float32)
    glow_layer[..., 0] = 255
    glow_layer[..., 1] = 170
    glow_layer[..., 2] = 40
    glow_layer[..., 3] = glow * 150
    gimg = Image.fromarray(glow_layer.astype(np.uint8), "RGBA").filter(ImageFilter.GaussianBlur(R * 0.02))
    out.alpha_composite(gimg)

    # ---- dark metallic bezel / collar outside the gold ring
    bez_out = r_out + ring_w * 1.15
    collar = _ring_mask(size, cx, cy, bez_out, r_out - 1)
    t = np.clip((dist - r_out) / max(1, bez_out - r_out), 0, 1)
    shade = 38 + 40 * np.cos(ang + 2.3) ** 2 - 25 * t
    shade += 18 * np.sin(ang * 2 + 0.6)
    col = np.zeros((H, W, 4), dtype=np.float32)
    col[..., 0] = shade * 0.95 + 6
    col[..., 1] = shade * 0.9 + 6
    col[..., 2] = shade * 0.85 + 10
    col[..., 3] = np.asarray(collar)
    out.alpha_composite(Image.fromarray(col.clip(0, 255).astype(np.uint8), "RGBA"))
    # collar outer edge highlight
    edge = _ring_mask(size, cx, cy, bez_out + max(1, R * 0.006), bez_out - max(1, R * 0.004))
    e = Image.new("RGBA", size, (120, 120, 135, 0))
    e.putalpha(edge.point(lambda v: int(v * 0.55)))
    out.alpha_composite(e)

    # drop shadow of bezel onto background
    shadow = _ring_mask(size, cx + R * 0.01, cy + R * 0.025, bez_out + R * 0.05, bez_out - R * 0.01)
    shadow = shadow.filter(ImageFilter.GaussianBlur(R * 0.03))
    sh = Image.new("RGBA", size, (0, 0, 0, 0))
    sh.putalpha(shadow.point(lambda v: int(v * 0.6)))
    out2 = Image.new("RGBA", size, (0, 0, 0, 0))
    out2.alpha_composite(sh)
    out2.alpha_composite(out)
    out = out2

    # ---- golden ring with bevel lighting
    ring = _ring_mask(size, cx, cy, r_out, r_in)
    u = np.clip((dist - r_in) / max(1e-3, ring_w), 0, 1)  # 0 inner edge .. 1 outer edge
    # bevel profile: bright ridge slightly outside middle
    profile = np.clip(np.sin(np.clip(u, 0, 1) * math.pi), 0, 1) ** 0.7
    light = 0.55 + 0.45 * np.cos(ang + 2.35)  # lit from upper-left
    light2 = 0.5 + 0.5 * np.cos(ang - 0.8)
    lum = 0.35 + 0.65 * profile
    lum = lum * (0.55 + 0.55 * light) + 0.12 * light2 * (1 - profile)
    # inner and outer lips darker
    lum *= np.where((u < 0.08) | (u > 0.93), 0.55, 1.0)
    gold = np.zeros((H, W, 4), dtype=np.float32)
    gold[..., 0] = 255 * np.clip(lum * 1.05, 0, 1)
    gold[..., 1] = 205 * np.clip(lum * 1.0, 0, 1) + 20
    gold[..., 2] = 70 * np.clip(lum * 0.9, 0, 1) + 5
    # specular highlight streak
    spec = np.clip(np.cos(ang + 2.35), 0, 1) ** 6 * np.exp(-((u - 0.45) ** 2) / 0.03)
    gold[..., 0] += spec * 60
    gold[..., 1] += spec * 80
    gold[..., 2] += spec * 90
    gold[..., 3] = np.asarray(ring)
    out.alpha_composite(Image.fromarray(gold.clip(0, 255).astype(np.uint8), "RGBA"))

    # ---- inner amber glow bleeding into the video + dark inner lip
    inner_glow = np.clip(1 - (R - dist) / (R * 0.07), 0, 1) * (dist <= R)
    ig = np.zeros((H, W, 4), dtype=np.float32)
    ig[..., 0], ig[..., 1], ig[..., 2] = 255, 180, 60
    ig[..., 3] = inner_glow ** 2 * 120
    out.alpha_composite(Image.fromarray(ig.astype(np.uint8), "RGBA"))
    lip = _ring_mask(size, cx, cy, r_in + max(1, R * 0.004), r_in - max(1.5, R * 0.012))
    li = Image.new("RGBA", size, (60, 35, 5, 0))
    li.putalpha(lip.point(lambda v: int(v * 0.8)))
    out.alpha_composite(li)
    return out


def render_circle_mask(diameter: int) -> Image.Image:
    return _circle_mask((diameter, diameter), diameter / 2, diameter / 2, diameter / 2 - 0.5)


def render_background_with_frame(aspect: str, resolution: int) -> Image.Image:
    bg = render_background(aspect, resolution)
    bg.alpha_composite(render_frame_overlay(aspect, resolution))
    return bg


# ---------------------------------------------------------------- staff roll
_SECTION_RE = re.compile(r"^[\[［【](.+?)[\]］】]\s*$")
_ROLE_RE = re.compile(r"^[〈＜<《](.+?)[〉＞>》]\s*(.*)$")
_DIV_RE = re.compile(r"^\s*([-─―ー=＝]{3,}|---|\*\*\*)\s*$")


def _after_section(lines: List[CreditLine]) -> bool:
    """True if the nearest preceding non-spacer line is a section title or a names block."""
    for ln in reversed(lines):
        if ln.kind == "spacer":
            continue
        return ln.kind in ("section", "names")
    return False


def parse_credits_text(text: str) -> List[CreditLine]:
    """Parse raw text credits into structured lines.

    [section] / ［section］  -> section title
    〈role〉 name            -> role + name (following indented lines = more names)
    ------------            -> divider
    (blank)                 -> spacer
    other                   -> plain text line
    """
    lines: List[CreditLine] = []
    for raw in (text or "").replace("\r\n", "\n").split("\n"):
        s = raw.rstrip()
        stripped = s.strip()
        if not stripped:
            lines.append(CreditLine(kind="spacer"))
            continue
        if _DIV_RE.match(stripped):
            lines.append(CreditLine(kind="divider"))
            continue
        m = _SECTION_RE.match(stripped)
        if m:
            lines.append(CreditLine(kind="section", text=m.group(1).strip()))
            continue
        m = _ROLE_RE.match(stripped)
        if m:
            names = [n for n in re.split(r"[\s\u3000]+", m.group(2).strip()) if n] if m.group(2).strip() else []
            # names separated by spaces: join pairs like "岡村 隆史" -> keep as one if exactly 2 tokens
            if len(names) == 2:
                names = [" ".join(names)]
            lines.append(CreditLine(kind="role", role=m.group(1).strip(), names=names))
            continue
        if (lines and lines[-1].kind in ("role", "names") and s.startswith((" ", "\u3000", "\t"))
                and not _ROLE_RE.match(stripped)):
            lines[-1].names.append(stripped)
            continue
        if s.startswith((" ", "\u3000", "\t")) and lines and _after_section(lines):
            if lines[-1].kind == "names":
                lines[-1].names.append(stripped)
            else:
                lines.append(CreditLine(kind="names", names=[stripped]))
            continue
        lines.append(CreditLine(kind="text", text=stripped))
    # trim leading/trailing spacers
    while lines and lines[0].kind == "spacer":
        lines.pop(0)
    while lines and lines[-1].kind == "spacer":
        lines.pop()
    return lines


def credits_to_text(lines: List[CreditLine]) -> str:
    out = []
    for ln in lines:
        if ln.kind == "section":
            out.append(f"[{ln.text}]")
        elif ln.kind == "role":
            names = ln.names or [""]
            out.append(f"〈{ln.role}〉 {names[0]}".rstrip())
            for n in names[1:]:
                out.append("\u3000\u3000\u3000\u3000" + n)
        elif ln.kind == "names":
            for n in ln.names:
                out.append("\u3000\u3000" + n)
        elif ln.kind == "divider":
            out.append("------------")
        elif ln.kind == "spacer":
            out.append("")
        else:
            out.append(ln.text)
    return "\n".join(out)


VARIETY_PRESET = """[おだいばZ会]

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
"""


def _text_w(draw: ImageDraw.ImageDraw, text: str, font) -> float:
    return draw.textlength(text, font=font)


def render_credits(lines: List[CreditLine], style: CreditsStyle, aspect: str, resolution: int) -> Image.Image:
    """Render the staff roll as a tall transparent RGBA image (width = roll column width)."""
    L = layout(aspect, resolution)
    H = L["height"]
    scale = H / 1080
    W = L["roll_right"] - L["roll_left"]
    fs = max(8, int(round(style.font_size * scale)))
    font = load_font(fs, style.font)
    sec_font = load_font(int(fs * 1.05), style.font)
    stroke = max(2, int(round(fs * 0.11)))
    fill = hex_rgb(style.text_color) + (255,)
    outline = hex_rgb(style.outline_color, (10, 18, 48)) + (255,)
    sec_fill = hex_rgb(style.section_color, (255, 224, 138)) + (255,)
    div_col = hex_rgb(style.divider_color, (232, 192, 96)) + (255,)

    tmp = Image.new("RGBA", (10, 10))
    md = ImageDraw.Draw(tmp)

    line_h = int(fs * 1.55)
    rows = []  # (kind, payload, height)
    for ln in lines:
        if ln.kind == "spacer":
            rows.append(("spacer", None, int(line_h * 0.6)))
        elif ln.kind == "divider":
            rows.append(("divider", None, int(line_h * 0.9)))
        elif ln.kind == "section":
            rows.append(("section", f"[{ln.text}]", int(line_h * 1.15)))
        elif ln.kind == "role":
            names = ln.names or [""]
            rows.append(("role", (ln.role, names[0]), line_h))
            for n in names[1:]:
                rows.append(("name", n, line_h))
        elif ln.kind == "names":
            for n in ln.names:
                rows.append(("names", n, line_h))
        else:
            rows.append(("text", ln.text, line_h))

    pad = int(fs * 0.6)
    total_h = pad * 2 + sum(r[2] for r in rows) + int(fs)
    img = Image.new("RGBA", (W, max(total_h, 10)), (0, 0, 0, 0))
    shadow = Image.new("RGBA", img.size, (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    d = ImageDraw.Draw(img)

    # column positions: role column on the left, names aligned
    role_x = int(W * 0.04)
    max_role_w = 0
    for kind, payload, _ in rows:
        if kind == "role":
            max_role_w = max(max_role_w, _text_w(md, f"〈{payload[0]}〉", font))
    name_x = role_x + int(max_role_w) + int(fs * 0.9) if max_role_w else int(W * 0.2)
    name_x = min(name_x, int(W * 0.6))

    def draw_text(x, y, text, fnt, color, anchor="la"):
        off = max(2, int(fs * 0.08))
        sd.text((x + off, y + off), text, font=fnt, fill=(0, 0, 0, 190), anchor=anchor,
                stroke_width=stroke, stroke_fill=(0, 0, 0, 190))
        d.text((x, y), text, font=fnt, fill=color, anchor=anchor, stroke_width=stroke, stroke_fill=outline)

    y = pad
    for kind, payload, h in rows:
        cy = y + h / 2
        if kind == "divider":
            x0, x1 = int(W * 0.06), int(W * 0.94)
            lw = max(2, int(fs * 0.06))
            off = max(2, int(fs * 0.06))
            sd.line([(x0 + off, cy + off), (x1 + off, cy + off)], fill=(0, 0, 0, 170), width=lw + 2)
            d.line([(x0, cy), (x1, cy)], fill=div_col, width=lw)
            # subtle glow
        elif kind == "section":
            draw_text(role_x, cy, payload, sec_font, sec_fill, anchor="lm")
        elif kind == "role":
            role, first = payload
            draw_text(role_x, cy, f"〈{role}〉", font, fill, anchor="lm")
            if first:
                draw_text(name_x, cy, first, font, fill, anchor="lm")
        elif kind == "name":
            draw_text(name_x, cy, payload, font, fill, anchor="lm")
        elif kind == "names":
            draw_text(W * 0.92, cy, payload, font, fill, anchor="rm")
        elif kind == "text":
            draw_text(W / 2, cy, payload, font, fill, anchor="mm")
        y += h

    shadow = shadow.filter(ImageFilter.GaussianBlur(max(1, fs * 0.06)))
    out = Image.new("RGBA", img.size, (0, 0, 0, 0))
    out.alpha_composite(shadow)
    out.alpha_composite(img)
    return out
