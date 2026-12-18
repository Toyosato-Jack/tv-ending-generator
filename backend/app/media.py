"""Media library: uploaded / downloaded files stored under DATA_DIR/media."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import uuid
from pathlib import Path
from typing import Dict, Optional

DATA_DIR = Path(os.environ.get("DATA_DIR", Path(__file__).resolve().parents[1] / "data"))
MEDIA_DIR = DATA_DIR / "media"
JOBS_DIR = DATA_DIR / "jobs"
for d in (MEDIA_DIR, JOBS_DIR):
    d.mkdir(parents=True, exist_ok=True)

_lock = threading.Lock()
_INDEX = MEDIA_DIR / "index.json"


def run(cmd, **kw) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, **kw)


def probe(path: str | Path) -> dict:
    cp = run([
        "ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path),
    ])
    if cp.returncode != 0:
        raise ValueError(f"ffprobe failed: {cp.stderr[-500:]}")
    info = json.loads(cp.stdout)
    v = next((s for s in info.get("streams", []) if s.get("codec_type") == "video"
              and not s.get("disposition", {}).get("attached_pic")), None)
    a = next((s for s in info.get("streams", []) if s.get("codec_type") == "audio"), None)
    dur = float(info.get("format", {}).get("duration") or 0)
    fps = 0.0
    if v and v.get("avg_frame_rate") and v["avg_frame_rate"] != "0/0":
        n, d = v["avg_frame_rate"].split("/")
        fps = float(n) / float(d) if float(d) else 0.0
    return {
        "duration": dur,
        "has_video": v is not None,
        "has_audio": a is not None,
        "width": int(v.get("width", 0)) if v else 0,
        "height": int(v.get("height", 0)) if v else 0,
        "fps": fps,
        "video_codec": v.get("codec_name") if v else None,
        "audio_codec": a.get("codec_name") if a else None,
    }


def _load_index() -> Dict[str, dict]:
    if _INDEX.exists():
        try:
            return json.loads(_INDEX.read_text("utf-8"))
        except Exception:
            return {}
    return {}


def _save_index(idx: Dict[str, dict]) -> None:
    tmp = _INDEX.with_suffix(".tmp")
    tmp.write_text(json.dumps(idx, ensure_ascii=False, indent=1), "utf-8")
    tmp.replace(_INDEX)


def safe_name(name: str) -> str:
    name = os.path.basename(name or "file")
    return re.sub(r"[^\w.\-() \u3000-\u9fff]", "_", name)[:120] or "file"


def register(path: Path, kind: str, original_name: str, source: str = "upload",
             extra: Optional[dict] = None) -> dict:
    meta = probe(path)
    if kind == "video" and not meta["has_video"]:
        raise ValueError("動画ストリームが見つかりません")
    if kind == "audio" and not meta["has_audio"]:
        raise ValueError("音声ストリームが見つかりません")
    mid = uuid.uuid4().hex[:12]
    dest = MEDIA_DIR / f"{mid}{path.suffix.lower() or '.bin'}"
    if path.resolve() != dest.resolve():
        shutil.move(str(path), dest)
    item = {
        "id": mid,
        "kind": kind,
        "name": original_name,
        "source": source,
        "path": str(dest),
        "url": f"/api/media/{mid}/file",
        **meta,
        **(extra or {}),
    }
    if kind == "video":
        thumb = MEDIA_DIR / f"{mid}.jpg"
        t = min(max(meta["duration"] * 0.2, 0), 5)
        run(["ffmpeg", "-y", "-v", "error", "-ss", f"{t:.2f}", "-i", str(dest), "-frames:v", "1",
             "-vf", "scale=320:-2", str(thumb)])
        if thumb.exists():
            item["thumbnail"] = f"/api/media/{mid}/thumb"
    with _lock:
        idx = _load_index()
        idx[mid] = item
        _save_index(idx)
    return item


def get(mid: str) -> Optional[dict]:
    return _load_index().get(mid)


def list_all() -> list:
    return list(_load_index().values())


def delete(mid: str) -> bool:
    with _lock:
        idx = _load_index()
        item = idx.pop(mid, None)
        if not item:
            return False
        _save_index(idx)
    for p in (Path(item["path"]), MEDIA_DIR / f"{mid}.jpg"):
        try:
            p.unlink()
        except FileNotFoundError:
            pass
    return True
