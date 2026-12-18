import numpy as np
from PIL import Image

from app import graphics
from app.models import CreditLine, CreditsStyle


def test_parse_preset():
    lines = graphics.parse_credits_text(graphics.VARIETY_PRESET)
    kinds = [l.kind for l in lines]
    assert "section" in kinds and "role" in kinds and "divider" in kinds and "names" in kinds
    role = next(l for l in lines if l.kind == "role")
    assert role.role == "出演"
    assert role.names[0] == "岡村 隆史"
    assert len(role.names) == 7
    directors = [l for l in lines if l.kind == "names"]
    assert ["片岡 飛鳥", "星野 淳一郎"] in [d.names for d in directors]


def test_roundtrip_text():
    lines = graphics.parse_credits_text(graphics.VARIETY_PRESET)
    again = graphics.parse_credits_text(graphics.credits_to_text(lines))
    assert [(l.kind, l.text, l.role, l.names) for l in again] == [(l.kind, l.text, l.role, l.names) for l in lines]


def test_japanese_font_available():
    path, idx = graphics.find_font("gothic")
    assert path


def _ink_bbox(img: Image.Image):
    a = np.asarray(img)[..., 3]
    ys, xs = np.nonzero(a > 40)
    return xs.min(), ys.min(), xs.max(), ys.max()


def test_render_credits_japanese():
    lines = graphics.parse_credits_text(graphics.VARIETY_PRESET)
    img = graphics.render_credits(lines, CreditsStyle(), "16:9", 1080)
    L = graphics.layout("16:9", 1080)
    assert img.mode == "RGBA"
    assert img.width == L["roll_right"] - L["roll_left"]
    assert img.height > 1080 * 0.8  # tall scrolling roll
    alpha = np.asarray(img)[..., 3]
    assert (alpha > 200).sum() > 5000  # plenty of solid text pixels

    # Japanese glyphs must not be tofu: compare with a string of missing glyphs is hard,
    # so check that different kanji produce different bitmaps and that glyph ink exists per line.
    from PIL import ImageDraw
    font = graphics.load_font(60)
    def glyph(ch):
        im = Image.new("L", (90, 90), 0)
        ImageDraw.Draw(im).text((5, 5), ch, font=font, fill=255)
        return np.asarray(im)
    a, b, tofu = glyph("岡"), glyph("村"), glyph("\U0010FFFF")
    assert a.sum() > 0 and not np.array_equal(a, b)
    assert not np.array_equal(a, tofu)


def test_render_credits_empty_and_styles():
    img = graphics.render_credits([], CreditsStyle(), "4:3", 720)
    assert img.width > 0 and img.height > 0
    lines = [CreditLine(kind="role", role="ナレーション", names=["山田", "佐藤"]), CreditLine(kind="divider")]
    img2 = graphics.render_credits(lines, CreditsStyle(font_size=60, text_color="#ffee00"), "4:3", 720)
    assert (np.asarray(img2)[..., 3] > 200).sum() > 500


def test_background_and_frame():
    bg = graphics.render_background("16:9", 720)
    assert bg.size == (1280, 720)
    fr = graphics.render_frame_overlay("16:9", 720)
    L = graphics.layout("16:9", 720)
    a = np.asarray(fr)
    assert a[L["cy"], L["cx"], 3] == 0  # center transparent so video shows
    ring_x = L["cx"] + L["radius"] + int(L["radius"] * 0.04)
    assert a[L["cy"], ring_x, 3] > 200  # golden ring opaque
    r, g, b = a[L["cy"], ring_x, :3]
    assert r > 120 and r > b  # gold/amber colour
    assert graphics.output_size("4:3", 1080) == (1440, 1080)
