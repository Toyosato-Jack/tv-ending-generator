import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest

_TMP = tempfile.mkdtemp(prefix="teg-test-")
os.environ["DATA_DIR"] = _TMP


def ff(*args):
    subprocess.run(["ffmpeg", "-y", "-v", "error", *args], check=True)


@pytest.fixture(scope="session")
def sample_dir():
    d = Path(tempfile.mkdtemp(prefix="teg-samples-"))
    ff("-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=12", "-f", "lavfi", "-i",
       "sine=frequency=440:duration=12", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
       str(d / "v1.mp4"))
    ff("-f", "lavfi", "-i", "smptebars=size=640x480:rate=30:duration=4", "-f", "lavfi", "-i",
       "mandelbrot=size=640x480:rate=30", "-f", "lavfi", "-i", "rgbtestsrc=size=640x480:rate=30:duration=4",
       "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0,format=yuv420p[v]", "-map", "[v]", "-t", "12",
       "-c:v", "libx264", str(d / "v2.mp4"))
    ff("-f", "lavfi", "-i", "life=size=640x360:rate=30:ratio=0.1:death_color=blue:life_color=yellow,hue=H=2*PI*t:s=2",
       "-t", "10", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(d / "v3.mp4"))
    ff("-f", "lavfi", "-i", "aevalsrc='0.6*sin(2*PI*220*t)*gt(sin(2*PI*2*t)\\,0.8)':s=44100:d=14", "-c:a",
       "libmp3lame", str(d / "bgm.mp3"))
    ff("-f", "lavfi", "-i", "sine=frequency=330:duration=6", str(d / "bgm.wav"))
    yield d
    shutil.rmtree(d, ignore_errors=True)


@pytest.fixture(scope="session")
def media_items(sample_dir):
    from app import media
    vids = []
    for n in ("v1.mp4", "v2.mp4", "v3.mp4"):
        p = media.MEDIA_DIR / f"fixture_{n}"
        shutil.copy(sample_dir / n, p)
        vids.append(media.register(p, "video", n))
    p = media.MEDIA_DIR / "fixture_bgm.mp3"
    shutil.copy(sample_dir / "bgm.mp3", p)
    bgm = media.register(p, "audio", "bgm.mp3")
    return vids, bgm
