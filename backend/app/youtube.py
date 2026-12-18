"""YouTube (and other yt-dlp supported sites) download helpers."""
from __future__ import annotations

import os
import re
import sys
import uuid
from pathlib import Path
from urllib.parse import urlparse

from .media import MEDIA_DIR, register

URL_RE = re.compile(r"^https?://", re.I)
MAX_DURATION = int(os.environ.get("YTDLP_MAX_DURATION", "3600"))


def validate_url(url: str) -> str:
    url = (url or "").strip()
    if not URL_RE.match(url):
        raise ValueError("URLは http:// または https:// で始まる必要があります")
    host = urlparse(url).hostname or ""
    if host in ("localhost", "127.0.0.1", "0.0.0.0") or host.startswith(("10.", "192.168.", "169.254.")):
        raise ValueError("このURLは利用できません")
    return url


def _base_cmd() -> list:
    # use the yt-dlp module from the current interpreter so venvs work
    return [sys.executable, "-m", "yt_dlp", "--no-playlist", "--no-warnings", "--newline",
            "--match-filter", f"duration <=? {MAX_DURATION}",
            "--socket-timeout", "30", "--retries", "3"]


def download(url: str, kind: str = "video") -> dict:
    import subprocess

    url = validate_url(url)
    tmp_id = uuid.uuid4().hex[:10]
    outtmpl = str(MEDIA_DIR / f"yt_{tmp_id}.%(ext)s")
    cmd = _base_cmd() + ["-o", outtmpl, "--print", "after_move:title=%(title)s", "--no-simulate"]
    if kind == "audio":
        cmd += ["-f", "bestaudio/best", "-x", "--audio-format", "m4a"]
    else:
        cmd += ["-f", "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080][ext=mp4]/bv*[height<=1080]+ba/b",
                "--merge-output-format", "mp4"]
    cmd.append(url)
    cp = subprocess.run(cmd, capture_output=True, text=True, timeout=1800)
    files = sorted(MEDIA_DIR.glob(f"yt_{tmp_id}.*"))
    files = [f for f in files if f.suffix not in (".part", ".ytdl")]
    if cp.returncode != 0 or not files:
        for f in MEDIA_DIR.glob(f"yt_{tmp_id}.*"):
            f.unlink(missing_ok=True)
        err = (cp.stderr or cp.stdout)[-800:]
        raise RuntimeError(f"YouTubeからの取得に失敗しました: {err}")
    title = url
    for line in cp.stdout.splitlines():
        if line.startswith("title="):
            title = line[6:].strip() or url
    src = files[0]
    for f in files[1:]:
        f.unlink(missing_ok=True)
    return register(src, kind, title, source="youtube", extra={"source_url": url})
