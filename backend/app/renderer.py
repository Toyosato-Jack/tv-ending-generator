"""Server-side MP4 rendering with ffmpeg + Pillow assets."""
from __future__ import annotations

import os
import shutil
import subprocess
import threading
from pathlib import Path
from typing import Callable, Dict, List, Optional

from .graphics import (layout, render_background, render_circle_mask, render_credits,
                       render_frame_overlay)
from .media import get as get_media
from .models import Cut, RenderRequest

Progress = Callable[[float, str], None]


class RenderError(RuntimeError):
    pass


def _run(cmd: List[str], cwd: Optional[str] = None) -> None:
    cp = subprocess.run(cmd, capture_output=True, text=True, cwd=cwd)
    if cp.returncode != 0:
        raise RenderError("ffmpeg failed: " + " ".join(cmd[:12]) + "\n" + cp.stderr[-1500:])


def resolve_cuts(req: RenderRequest) -> List[dict]:
    cuts = []
    for c in req.cuts:
        m = get_media(c.video_id)
        if not m:
            raise RenderError(f"動画が見つかりません: {c.video_id}")
        dur = m["duration"]
        start = max(0.0, min(c.start, max(0.0, dur - 0.1)))
        d = min(c.duration, max(0.1, dur - start))
        cuts.append({"path": m["path"], "start": start, "duration": d, "video_id": c.video_id,
                     "has_audio": m.get("has_audio", False)})
    if not cuts:
        raise RenderError("カットがありません")
    return cuts


def timeline_duration(cuts: List[dict], crossfade: float) -> float:
    total = sum(c["duration"] for c in cuts)
    if crossfade > 0 and len(cuts) > 1:
        total -= crossfade * (len(cuts) - 1)
    return total


def render(req: RenderRequest, workdir: Path, progress: Optional[Progress] = None) -> dict:
    progress = progress or (lambda p, m: None)
    workdir = Path(workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    st = req.settings
    L = layout(st.aspect, st.resolution)
    W, H, D = L["width"], L["height"], L["diameter"]
    fps = st.fps
    cf = st.crossfade

    cuts = resolve_cuts(req)
    if cf > 0:
        cf = min([cf] + [c["duration"] / 2 for c in cuts])
        if len(cuts) < 2:
            cf = 0.0
    video_len = timeline_duration(cuts, cf)

    bgm = None
    if req.bgm.bgm_id:
        bgm = get_media(req.bgm.bgm_id)
        if not bgm:
            raise RenderError("BGMが見つかりません")

    total = st.duration
    if total is None:
        total = video_len
        if bgm:
            bgm_len = max(0.0, bgm["duration"] - req.bgm.start)
            if bgm_len > 0:
                total = bgm_len
    total = float(max(1.0, total))
    progress(0.03, "素材を準備中")

    # ---- assets
    bg_path = workdir / "bg.png"
    frame_path = workdir / "frame.png"
    mask_path = workdir / "mask.png"
    roll_path = workdir / "roll.png"
    render_background(st.aspect, st.resolution).save(bg_path)
    render_frame_overlay(st.aspect, st.resolution).save(frame_path)
    render_circle_mask(D).save(mask_path)
    roll = render_credits(req.credits, req.credits_style, st.aspect, st.resolution)
    roll.save(roll_path)
    roll_h = roll.height
    progress(0.08, "背景・フレーム・スタッフロールを描画しました")

    # ---- build circular-window video sequence (loop cuts if shorter than total)
    seq: List[dict] = []
    acc = 0.0
    guard = 0
    while acc < total - 1e-3 and guard < 500:
        guard += 1
        for c in cuts:
            seq.append(c)
            acc += c["duration"] - (cf if len(seq) > 1 else 0)
            if acc >= total - 1e-3:
                break

    inputs: List[str] = []
    filters: List[str] = []
    file_idx: Dict[str, int] = {}
    n_inputs = 0
    for c in seq:
        if c["path"] not in file_idx:
            file_idx[c["path"]] = n_inputs
            n_inputs += 1
            inputs += ["-i", c["path"]]
    seg_input = [file_idx[c["path"]] for c in seq]
    for i, c in enumerate(seq):
        e = c["start"] + c["duration"]
        filters.append(
            f"[{seg_input[i]}:v]trim=start={c['start']:.3f}:end={e:.3f},setpts=PTS-STARTPTS,"
            f"scale={D}:{D}:force_original_aspect_ratio=increase,crop={D}:{D},setsar=1,"
            f"fps={fps},format=yuv420p[v{i}]"
        )
    n = len(seq)
    if n == 1:
        filters.append("[v0]null[seq]")
    elif cf > 0:
        prev = "v0"
        offset = seq[0]["duration"] - cf
        for i in range(1, n):
            out = f"x{i}"
            filters.append(f"[{prev}][v{i}]xfade=transition=fade:duration={cf:.3f}:offset={offset:.3f}[{out}]")
            prev = out
            offset += seq[i]["duration"] - cf
        filters.append(f"[{prev}]null[seq]")
    else:
        filters.append("".join(f"[v{i}]" for i in range(n)) + f"concat=n={n}:v=1:a=0[seq]")

    idx_bg, idx_mask, idx_frame, idx_roll = n_inputs, n_inputs + 1, n_inputs + 2, n_inputs + 3
    inputs += ["-loop", "1", "-framerate", str(fps), "-i", str(bg_path)]
    inputs += ["-loop", "1", "-framerate", str(fps), "-i", str(mask_path)]
    inputs += ["-loop", "1", "-framerate", str(fps), "-i", str(frame_path)]
    inputs += ["-loop", "1", "-framerate", str(fps), "-i", str(roll_path)]

    filters.append(f"[seq]tpad=stop_mode=clone:stop_duration=5,trim=duration={total:.3f},format=rgba[seqf]")
    filters.append(f"[{idx_mask}:v]format=gray,scale={D}:{D}[m]")
    filters.append("[seqf][m]alphamerge[circ]")
    filters.append(f"[{idx_bg}:v]format=rgba[bg]")
    filters.append(f"[bg][circ]overlay={L['video_x']}:{L['video_y']}:shortest=0[s1]")
    filters.append(f"[s1][{idx_frame}:v]overlay=0:0[s2]")

    cs = req.credits_style
    if cs.scroll_mode == "speed":
        speed = cs.scroll_speed * (H / 1080)
        y_expr = f"{H}-{speed:.3f}*t"
    else:
        # start with the roll just below the bottom, end with it fully above the top
        y_expr = f"{H}-({H}+{roll_h})*t/{total:.3f}"
    filters.append(f"[s2][{idx_roll}:v]overlay=x={L['roll_left']}:y='{y_expr}':shortest=0,format=yuv420p[vout]")

    # ---- audio
    a_inputs_start = n_inputs + 4
    audio_labels = []
    next_idx = a_inputs_start
    if bgm:
        inputs += ["-ss", f"{req.bgm.start:.3f}", "-i", bgm["path"]]
        fo = min(req.bgm.fade_out, total)
        af = [f"atrim=duration={total:.3f}", "asetpts=PTS-STARTPTS",
              "aformat=sample_rates=44100:channel_layouts=stereo", f"volume={req.bgm.volume:.3f}"]
        if req.bgm.fade_in > 0:
            af.append(f"afade=t=in:st=0:d={req.bgm.fade_in:.3f}")
        if fo > 0:
            af.append(f"afade=t=out:st={max(0, total - fo):.3f}:d={fo:.3f}")
        af.append(f"apad=whole_dur={total:.3f}")
        filters.append(f"[{next_idx}:a]" + ",".join(af) + "[bgm]")
        audio_labels.append("[bgm]")
        next_idx += 1
    if st.keep_source_audio:
        # concatenate source audio of the sequence (hard cuts; crossfades approximated)
        parts = []
        for i, c in enumerate(seq):
            if c["has_audio"]:
                filters.append(f"[{seg_input[i]}:a]atrim=start={c['start']:.3f}:end={c['start'] + c['duration']:.3f},asetpts=PTS-STARTPTS,"
                               f"aformat=sample_rates=44100:channel_layouts=stereo[a{i}]")
            else:
                filters.append(f"anullsrc=r=44100:cl=stereo,atrim=duration={c['duration']:.3f}[a{i}]")
            parts.append(f"[a{i}]")
        filters.append("".join(parts) + f"concat=n={n}:v=0:a=1,atrim=duration={total:.3f},"
                       f"apad=whole_dur={total:.3f},volume={st.source_audio_volume:.3f}[srca]")
        audio_labels.append("[srca]")
    if not audio_labels:
        filters.append(f"anullsrc=r=44100:cl=stereo,atrim=duration={total:.3f}[sil]")
        audio_labels.append("[sil]")
    if len(audio_labels) == 1:
        filters.append(f"{audio_labels[0]}anull[aout]")
    else:
        filters.append("".join(audio_labels) + f"amix=inputs={len(audio_labels)}:duration=longest:normalize=0[aout]")

    out_path = workdir / "ending.mp4"
    fg_path = workdir / "filter.txt"
    fg_path.write_text(";\n".join(filters), "utf-8")
    cmd = ["ffmpeg", "-y", "-v", "error", "-nostats", "-progress", "pipe:1"] + inputs + [
        "-filter_complex_script", str(fg_path),
        "-map", "[vout]", "-map", "[aout]",
        "-t", f"{total:.3f}",
        "-c:v", "libx264", "-preset", os.environ.get("X264_PRESET", "medium"), "-crf", "19",
        "-pix_fmt", "yuv420p", "-r", str(fps),
        "-c:a", "aac", "-b:a", "192k", "-ar", "44100",
        "-movflags", "+faststart", str(out_path),
    ]
    progress(0.1, "動画をレンダリング中")
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    err_chunks: List[str] = []
    t = threading.Thread(target=lambda: err_chunks.append(proc.stderr.read()))
    t.start()
    assert proc.stdout is not None
    for line in proc.stdout:
        if line.startswith("out_time_ms="):
            try:
                done = int(line.split("=")[1]) / 1e6
                progress(0.1 + 0.88 * min(1.0, done / total), "動画をレンダリング中")
            except ValueError:
                pass
    proc.wait()
    t.join()
    if proc.returncode != 0 or not out_path.exists():
        raise RenderError("レンダリングに失敗しました: " + "".join(err_chunks)[-1500:])
    progress(1.0, "完了")
    return {"output": str(out_path), "duration": total, "width": W, "height": H,
            "segments": len(seq), "roll_height": roll_h}


def extract_frame(video: str | Path, t: float, dest: str | Path) -> None:
    _run(["ffmpeg", "-y", "-v", "error", "-ss", f"{t:.3f}", "-i", str(video), "-frames:v", "1", str(dest)])
