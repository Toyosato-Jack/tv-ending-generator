"""FastAPI application for 番組のエンディングジェネレータ."""
from __future__ import annotations

import json
import os
import shutil
import threading
import time
import traceback
import uuid
from pathlib import Path
from typing import Dict, Optional

from pydantic import BaseModel
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from . import auto_cut as ac
from . import media, renderer, youtube
from .graphics import (VARIETY_PRESET, credits_to_text, find_font, layout, parse_credits_text,
                        render_background_with_frame, render_credits)
from .media import JOBS_DIR, MEDIA_DIR
from .models import (AutoCutRequest, CreditsImageRequest, RenderRequest, YoutubeRequest)

app = FastAPI(title="番組のエンディングジェネレータ", version="1.0.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

VIDEO_EXT = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".mpg", ".mpeg", ".wmv", ".ts", ".3gp"}
AUDIO_EXT = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".flac", ".opus", ".wma", ".mp4", ".webm"}
MAX_UPLOAD = int(os.environ.get("MAX_UPLOAD_MB", "2048")) * 1024 * 1024

JOBS: Dict[str, dict] = {}
_jobs_lock = threading.Lock()


def _job_update(jid: str, **kw) -> None:
    with _jobs_lock:
        JOBS.setdefault(jid, {}).update(kw)
        try:
            (JOBS_DIR / jid / "status.json").write_text(json.dumps(JOBS[jid], ensure_ascii=False), "utf-8")
        except Exception:
            pass


@app.get("/api/health")
def health():
    font_ok = True
    try:
        find_font()
    except Exception:
        font_ok = False
    return {"ok": True, "ffmpeg": shutil.which("ffmpeg") is not None,
            "ffprobe": shutil.which("ffprobe") is not None,
            "japanese_font": font_ok, "llm_available": bool(os.environ.get("OPENAI_API_KEY"))}


async def _save_upload(file: UploadFile, allowed: set) -> Path:
    ext = Path(file.filename or "").suffix.lower()
    if ext not in allowed:
        raise HTTPException(400, f"対応していない形式です: {ext or '(拡張子なし)'}")
    dest = MEDIA_DIR / f"up_{uuid.uuid4().hex[:10]}{ext}"
    size = 0
    with dest.open("wb") as f:
        while chunk := await file.read(1024 * 1024):
            size += len(chunk)
            if size > MAX_UPLOAD:
                f.close()
                dest.unlink(missing_ok=True)
                raise HTTPException(413, "ファイルが大きすぎます")
            f.write(chunk)
    return dest


@app.post("/api/media/upload")
async def upload_video(file: UploadFile = File(...)):
    dest = await _save_upload(file, VIDEO_EXT)
    try:
        return media.register(dest, "video", file.filename or dest.name)
    except Exception as e:
        dest.unlink(missing_ok=True)
        raise HTTPException(400, f"動画を読み込めませんでした: {e}")


@app.post("/api/bgm/upload")
async def upload_bgm(file: UploadFile = File(...)):
    dest = await _save_upload(file, AUDIO_EXT)
    try:
        return media.register(dest, "audio", file.filename or dest.name)
    except Exception as e:
        dest.unlink(missing_ok=True)
        raise HTTPException(400, f"音声を読み込めませんでした: {e}")


def _yt(req: YoutubeRequest, kind: str):
    try:
        return youtube.download(req.url, kind)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(502, str(e))


@app.post("/api/media/youtube")
def youtube_video(req: YoutubeRequest):
    return _yt(req, "video")


@app.post("/api/bgm/youtube")
def youtube_bgm(req: YoutubeRequest):
    return _yt(req, "audio")


@app.get("/api/media")
def list_media():
    return media.list_all()


@app.get("/api/media/{mid}/file")
def media_file(mid: str):
    m = media.get(mid)
    if not m or not Path(m["path"]).exists():
        raise HTTPException(404, "not found")
    return FileResponse(m["path"])


@app.get("/api/media/{mid}/thumb")
def media_thumb(mid: str):
    p = MEDIA_DIR / f"{mid}.jpg"
    if not p.exists():
        raise HTTPException(404, "not found")
    return FileResponse(p, media_type="image/jpeg")


@app.delete("/api/media/{mid}")
def delete_media(mid: str):
    return {"deleted": media.delete(mid)}


@app.post("/api/autocut")
def autocut(req: AutoCutRequest):
    videos = []
    for vid in req.video_ids:
        m = media.get(vid)
        if not m or m["kind"] != "video":
            raise HTTPException(404, f"動画が見つかりません: {vid}")
        videos.append(m)
    if not videos:
        raise HTTPException(400, "動画を1本以上追加してください")
    bgm_path = None
    target = req.target_duration
    if req.bgm_id:
        b = media.get(req.bgm_id)
        if not b:
            raise HTTPException(404, "BGMが見つかりません")
        bgm_path = b["path"]
        if target is None:
            target = max(3.0, b["duration"] - req.bgm_start)
    if target is None:
        target = 30.0
    try:
        return ac.auto_cut(videos, float(target), req.pacing, bgm_path, req.bgm_start, req.use_llm, req.seed)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.get("/api/credits/preset")
def credits_preset():
    lines = parse_credits_text(VARIETY_PRESET)
    return {"text": VARIETY_PRESET, "lines": [l.model_dump() for l in lines]}


class ParseText(BaseModel):
    text: str = ""


@app.post("/api/credits/parse")
def credits_parse(body: ParseText):
    lines = parse_credits_text(body.text)
    return {"lines": [l.model_dump() for l in lines]}


@app.post("/api/credits/to-text")
def credits_totext(body: CreditsImageRequest):
    return {"text": credits_to_text(body.credits)}


@app.post("/api/credits/preview")
def credits_preview(body: CreditsImageRequest):
    import io
    img = render_credits(body.credits, body.style, body.aspect, body.resolution)
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return Response(buf.getvalue(), media_type="image/png")


@app.get("/api/assets/frame")
def frame_asset(aspect: str = "16:9", resolution: int = 1080):
    """Transparent PNG of the golden porthole frame + collar (for browser preview)."""
    if aspect not in ("16:9", "4:3"):
        raise HTTPException(400, "aspect must be 16:9 or 4:3")
    key = ("frame", aspect, resolution)
    if key not in _bg_cache:
        import io
        from .graphics import render_frame_overlay
        buf = io.BytesIO()
        render_frame_overlay(aspect, 720 if resolution == 720 else 1080).save(buf, "PNG")
        _bg_cache[key] = buf.getvalue()
    return Response(_bg_cache[key], media_type="image/png", headers={"Cache-Control": "max-age=3600"})


@app.get("/api/assets/backdrop")
def backdrop_asset(aspect: str = "16:9", resolution: int = 1080):
    """Studio backdrop without the frame (for browser preview)."""
    if aspect not in ("16:9", "4:3"):
        raise HTTPException(400, "aspect must be 16:9 or 4:3")
    key = ("backdrop", aspect, resolution)
    if key not in _bg_cache:
        import io
        from .graphics import render_background
        buf = io.BytesIO()
        render_background(aspect, 720 if resolution == 720 else 1080).save(buf, "PNG")
        _bg_cache[key] = buf.getvalue()
    return Response(_bg_cache[key], media_type="image/png", headers={"Cache-Control": "max-age=3600"})


@app.get("/api/layout")
def get_layout(aspect: str = "16:9", resolution: int = 1080):
    if aspect not in ("16:9", "4:3"):
        raise HTTPException(400, "aspect must be 16:9 or 4:3")
    return layout(aspect, 720 if resolution == 720 else 1080)


_bg_cache: Dict[tuple, bytes] = {}


@app.get("/api/assets/background")
def background_asset(aspect: str = "16:9", resolution: int = 1080):
    """Background + golden porthole frame overlay (transparent outside is not needed; includes frame)."""
    key = (aspect, resolution)
    if aspect not in ("16:9", "4:3"):
        raise HTTPException(400, "aspect must be 16:9 or 4:3")
    if key not in _bg_cache:
        import io
        img = render_background_with_frame(aspect, 720 if resolution == 720 else 1080)
        buf = io.BytesIO()
        img.save(buf, "PNG")
        _bg_cache[key] = buf.getvalue()
    return Response(_bg_cache[key], media_type="image/png", headers={"Cache-Control": "max-age=3600"})


def _render_worker(jid: str, req: RenderRequest) -> None:
    wd = JOBS_DIR / jid

    def prog(p: float, msg: str) -> None:
        _job_update(jid, progress=round(p, 4), message=msg)

    try:
        _job_update(jid, status="running", progress=0.01, message="開始")
        res = renderer.render(req, wd, prog)
        name = "ending.mp4"
        _job_update(jid, status="done", progress=1.0, message="完了", result=res,
                    download_url=f"/api/jobs/{jid}/download", finished_at=time.time())
    except Exception as e:
        traceback.print_exc()
        _job_update(jid, status="error", message=str(e), finished_at=time.time())


@app.post("/api/render")
def start_render(req: RenderRequest):
    if not req.cuts:
        raise HTTPException(400, "カットがありません。先に自動カット構成を実行してください")
    for c in req.cuts:
        if not media.get(c.video_id):
            raise HTTPException(404, f"動画が見つかりません: {c.video_id}")
    if req.bgm.bgm_id and not media.get(req.bgm.bgm_id):
        raise HTTPException(404, "BGMが見つかりません")
    jid = uuid.uuid4().hex[:12]
    (JOBS_DIR / jid).mkdir(parents=True, exist_ok=True)
    _job_update(jid, id=jid, status="queued", progress=0.0, message="待機中", created_at=time.time())
    threading.Thread(target=_render_worker, args=(jid, req), daemon=True).start()
    return {"job_id": jid, "status_url": f"/api/jobs/{jid}"}


def _get_job(jid: str) -> Optional[dict]:
    with _jobs_lock:
        if jid in JOBS:
            return dict(JOBS[jid])
    p = JOBS_DIR / jid / "status.json"
    if p.exists():
        return json.loads(p.read_text("utf-8"))
    return None


@app.get("/api/jobs/{jid}")
def job_status(jid: str):
    j = _get_job(jid)
    if not j:
        raise HTTPException(404, "job not found")
    return j


@app.get("/api/jobs/{jid}/download")
def job_download(jid: str):
    p = JOBS_DIR / jid / "ending.mp4"
    j = _get_job(jid)
    if not j or j.get("status") != "done" or not p.exists():
        raise HTTPException(404, "出力がまだありません")
    return FileResponse(p, media_type="video/mp4", filename="ending.mp4")


@app.get("/api/jobs/{jid}/frame")
def job_frame(jid: str, t: float = 1.0):
    p = JOBS_DIR / jid / "ending.mp4"
    if not p.exists():
        raise HTTPException(404, "出力がまだありません")
    dest = JOBS_DIR / jid / f"frame_{t:.2f}.png"
    renderer.extract_frame(p, t, dest)
    return FileResponse(dest, media_type="image/png")


# Serve built frontend if present
_dist = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if _dist.exists():
    app.mount("/", StaticFiles(directory=str(_dist), html=True), name="frontend")
