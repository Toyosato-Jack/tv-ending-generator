import time
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

from app import media
from app.graphics import layout
from app.main import app
from app.media import probe

client = TestClient(app)


def test_health():
    r = client.get("/api/health")
    assert r.status_code == 200 and r.json()["ffmpeg"] and r.json()["japanese_font"]


def test_upload_and_reject(sample_dir):
    with open(sample_dir / "bgm.wav", "rb") as f:
        r = client.post("/api/bgm/upload", files={"file": ("bgm.wav", f, "audio/wav")})
    assert r.status_code == 200 and r.json()["kind"] == "audio"
    r = client.post("/api/media/upload", files={"file": ("x.txt", b"hello", "text/plain")})
    assert r.status_code == 400
    r = client.post("/api/media/youtube", json={"url": "ftp://example.com/a"})
    assert r.status_code == 400


def _wait(job_id, timeout=300):
    t0 = time.time()
    while time.time() - t0 < timeout:
        s = client.get(f"/api/jobs/{job_id}").json()
        if s["status"] in ("done", "error"):
            return s
        time.sleep(0.5)
    raise AssertionError("render timeout")


def test_end_to_end_render(media_items, tmp_path):
    vids, bgm = media_items
    r = client.post("/api/autocut", json={"video_ids": [v["id"] for v in vids], "bgm_id": bgm["id"],
                                         "pacing": "standard", "seed": 5})
    assert r.status_code == 200, r.text
    cuts = r.json()["cuts"]
    preset = client.get("/api/credits/preset").json()
    body = {
        "cuts": cuts,
        "credits": preset["lines"],
        "credits_style": {"font_size": 40},
        "bgm": {"bgm_id": bgm["id"], "start": 0, "volume": 0.9, "fade_in": 0.5, "fade_out": 2.0},
        "settings": {"aspect": "16:9", "resolution": 720, "fps": 30},
    }
    r = client.post("/api/render", json=body)
    assert r.status_code == 200, r.text
    jid = r.json()["job_id"]
    s = _wait(jid)
    assert s["status"] == "done", s
    out = media.JOBS_DIR / jid / "ending.mp4"
    info = probe(out)
    assert info["has_video"] and info["has_audio"]
    assert (info["width"], info["height"]) == (1280, 720)
    expected = bgm["duration"]
    assert abs(info["duration"] - expected) < 0.3

    dl = client.get(f"/api/jobs/{jid}/download")
    assert dl.status_code == 200 and dl.headers["content-type"] == "video/mp4"

    # visual checks on frames
    L = layout("16:9", 720)
    frames = []
    for t in (expected * 0.35, expected * 0.65):
        p = tmp_path / f"f{t:.1f}.png"
        from app.renderer import extract_frame
        extract_frame(out, t, p)
        frames.append(np.asarray(Image.open(p).convert("RGB")).astype(int))
    f = frames[0]
    # inside the circle: video content (blue-ish test patterns), not dark background
    cx, cy, R = L["cx"], L["cy"], L["radius"]
    inner = f[cy - R // 2: cy + R // 2, cx - R // 2: cx + R // 2]
    assert inner.mean() > 40
    # golden ring pixel on the right side of the ring
    ring = f[cy, cx + R + int(R * 0.04)]
    assert ring[0] > 140 and ring[1] > 100 and ring[2] < ring[0]
    # staff roll area changes over time (scrolling) and contains bright text pixels
    roll_a = frames[0][:, L["roll_left"]:L["roll_right"]]
    roll_b = frames[1][:, L["roll_left"]:L["roll_right"]]
    assert np.abs(roll_a - roll_b).mean() > 2
    assert (roll_a.mean(axis=2) > 200).sum() > 300

    preview = Path("/workspace/tv-ending-generator-preview.png")
    from app.renderer import extract_frame
    extract_frame(out, expected * 0.5, preview)
    assert preview.exists()


def test_render_43_no_bgm(media_items):
    vids, _ = media_items
    body = {
        "cuts": [{"video_id": vids[0]["id"], "start": 1, "duration": 2},
                 {"video_id": vids[2]["id"], "start": 2, "duration": 2}],
        "credits": [{"kind": "section", "text": "テスト"}],
        "settings": {"aspect": "4:3", "resolution": 720, "duration": 4, "crossfade": 0.3},
        "credits_style": {"scroll_mode": "speed", "scroll_speed": 80},
    }
    r = client.post("/api/render", json=body)
    assert r.status_code == 200, r.text
    s = _wait(r.json()["job_id"])
    assert s["status"] == "done", s
    info = probe(media.JOBS_DIR / r.json()["job_id"] / "ending.mp4")
    assert (info["width"], info["height"]) == (960, 720)
    assert info["has_audio"] and abs(info["duration"] - 4) < 0.2


def test_render_validation():
    assert client.post("/api/render", json={"cuts": []}).status_code == 400
    assert client.post("/api/render", json={"cuts": [{"video_id": "nope", "start": 0, "duration": 1}]}).status_code == 404
