"""Automatic multi-video cut composition.

Analyses each source video (duration, scene changes, motion & brightness energy),
then picks highlight windows and arranges them into a varied multi-cut timeline.
Optionally asks an LLM (OpenAI-compatible API) to refine the plan when
OPENAI_API_KEY is set; any failure silently falls back to the algorithmic plan.
"""
from __future__ import annotations

import json
import os
import random
import re
import subprocess
import urllib.request
from dataclasses import dataclass, field
from typing import Dict, List, Optional

import numpy as np

from .media import probe, run

PACING = {
    # name: (min_cut, max_cut, avg_cut) in seconds
    "fast": (0.8, 2.0, 1.4),
    "standard": (1.8, 3.8, 2.7),
    "emotional": (3.5, 6.5, 4.8),
}
PACING_LABELS = {"fast": "テンポ速め", "standard": "バラエティ標準", "emotional": "しっとり感動"}

ANALYSIS_FPS = 4
AW, AH = 64, 36


@dataclass
class Analysis:
    video_id: str
    path: str
    duration: float
    times: np.ndarray
    motion: np.ndarray
    brightness: np.ndarray
    scenes: List[float] = field(default_factory=list)

    def score_window(self, start: float, dur: float) -> float:
        m = (self.times >= start) & (self.times < start + dur)
        if not m.any():
            return 0.0
        motion = float(self.motion[m].mean())
        bright = float(self.brightness[m].mean())
        dark_penalty = 0.6 if bright < 0.06 else 0.0
        # very shaky / extremely high motion is ok for variety; reward moderate-high motion
        scene_bonus = 0.15 if any(start <= s < start + dur for s in self.scenes) else 0.0
        # avoid very beginning/end (often black / logos)
        edge_pen = 0.15 if start < 0.5 or start + dur > self.duration - 0.3 else 0.0
        return motion + 0.25 * min(bright, 0.6) + scene_bonus - dark_penalty - edge_pen


def _sample_frames(path: str) -> np.ndarray:
    cp = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", path, "-an", "-vf",
         f"fps={ANALYSIS_FPS},scale={AW}:{AH},format=gray", "-f", "rawvideo", "-"],
        capture_output=True,
    )
    buf = np.frombuffer(cp.stdout, dtype=np.uint8)
    n = len(buf) // (AW * AH)
    if n == 0:
        return np.zeros((0, AH, AW), dtype=np.float32)
    return buf[: n * AW * AH].reshape(n, AH, AW).astype(np.float32) / 255.0


def detect_scenes(path: str, threshold: float = 0.3) -> List[float]:
    cp = run(["ffmpeg", "-v", "info", "-i", path, "-an", "-vf",
              f"scale=160:-2,select='gt(scene,{threshold})',showinfo", "-f", "null", "-"])
    times = [float(t) for t in re.findall(r"pts_time:([0-9.]+)", cp.stderr)]
    return sorted(set(round(t, 3) for t in times))


def analyze(video_id: str, path: str) -> Analysis:
    meta = probe(path)
    frames = _sample_frames(path)
    n = len(frames)
    duration = meta["duration"] or (n / ANALYSIS_FPS)
    if n == 0:
        times = np.zeros(1)
        motion = np.zeros(1)
        bright = np.zeros(1)
    else:
        times = np.arange(n) / ANALYSIS_FPS
        diff = np.zeros(n)
        if n > 1:
            diff[1:] = np.abs(np.diff(frames, axis=0)).mean(axis=(1, 2))
            diff[0] = diff[1]
        motion = diff
        bright = frames.mean(axis=(1, 2))
    scenes = detect_scenes(path) if duration > 1 else []
    return Analysis(video_id, path, float(duration), times, motion, bright, scenes)


def detect_beats(audio_path: str, start: float = 0.0) -> dict:
    """Estimate tempo (BPM) and beat times from an audio file using onset energy."""
    sr = 22050
    cp = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{start:.3f}", "-i", audio_path, "-vn",
                         "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"], capture_output=True)
    x = np.frombuffer(cp.stdout, dtype=np.float32)
    hop = 512
    if len(x) < sr * 2:
        return {"bpm": None, "beats": []}
    nfr = len(x) // hop
    env = np.sqrt((x[: nfr * hop].reshape(nfr, hop) ** 2).mean(axis=1) + 1e-9)
    onset = np.maximum(0, np.diff(np.log(env + 1e-4), prepend=np.log(env[0] + 1e-4)))
    onset = onset - onset.mean()
    fps = sr / hop
    ac = np.correlate(onset, onset, mode="full")[len(onset) - 1:]
    lo, hi = int(fps * 60 / 200), int(fps * 60 / 60)  # 60..200 BPM
    if hi >= len(ac) or hi <= lo:
        return {"bpm": None, "beats": []}
    lag = lo + int(np.argmax(ac[lo:hi]))
    bpm = 60.0 * fps / lag
    # find best phase
    best_phase, best_val = 0, -1e9
    for p in range(lag):
        idx = np.arange(p, len(onset), lag)
        v = onset[idx].sum()
        if v > best_val:
            best_val, best_phase = v, p
    beats = [round(i / fps, 3) for i in np.arange(best_phase, len(onset), lag)]
    return {"bpm": round(float(bpm), 1), "beats": beats, "audio_duration": round(len(x) / sr, 3)}


def _snap_to_beat(t: float, beats: List[float], tol: float = 0.35) -> float:
    if not beats:
        return t
    arr = np.asarray(beats)
    i = int(np.argmin(np.abs(arr - t)))
    return float(arr[i]) if abs(arr[i] - t) <= tol else t


def _candidates(a: Analysis, cut_len: float) -> List[dict]:
    step = max(0.5, cut_len / 2)
    out = []
    max_start = max(0.0, a.duration - cut_len)
    s = 0.0
    starts = set()
    while s <= max_start + 1e-6:
        starts.add(round(s, 3))
        s += step
    for sc in a.scenes:  # scene boundaries make natural cut-in points
        if sc <= max_start:
            starts.add(round(sc, 3))
    for st in sorted(starts):
        d = min(cut_len, a.duration - st)
        if d < min(0.5, a.duration):
            continue
        out.append({"video_id": a.video_id, "start": st, "duration": round(d, 3),
                    "score": a.score_window(st, d)})
    if not out:
        out.append({"video_id": a.video_id, "start": 0.0, "duration": round(a.duration, 3), "score": 0.0})
    return out


def compose(analyses: List[Analysis], target: float, pacing: str = "standard",
            beats: Optional[List[float]] = None, seed: Optional[int] = None) -> List[dict]:
    rng = random.Random(seed)
    mn, mx, avg = PACING.get(pacing, PACING["standard"])
    beats = beats or []
    n_cuts = max(1, int(round(target / avg)))
    pools: Dict[str, List[dict]] = {a.video_id: _candidates(a, avg) for a in analyses}
    used: Dict[str, List[tuple]] = {a.video_id: [] for a in analyses}
    order = [a.video_id for a in analyses]
    cuts: List[dict] = []
    t = 0.0
    k = 0
    last_vid = None
    guard = 0
    while t < target - 0.05 and guard < 2000:
        guard += 1
        remaining = target - t
        # cut length for this slot
        if beats:
            nb = max(1, int(round(avg / max(1e-3, (beats[1] - beats[0]) if len(beats) > 1 else avg))))
            clen = avg
        else:
            clen = rng.uniform(mn, mx) if mx > mn else avg
        if remaining < clen + mn * 0.6:
            clen = remaining
        clen = max(0.4, min(clen, remaining))

        # choose video: round robin with preference for unused, avoid repeats
        vids = order[k % len(order):] + order[: k % len(order)]
        if len(order) > 1 and vids[0] == last_vid:
            vids = vids[1:] + vids[:1]
        chosen = None
        for vid in vids:
            pool = pools[vid]
            avail = []
            for c in pool:
                if c["duration"] < clen - 0.05 and c["duration"] < remaining - 0.05:
                    # candidate shorter than wanted only ok if source is short
                    src_dur = next(a.duration for a in analyses if a.video_id == vid)
                    if src_dur >= clen:
                        continue
                overlap = any(not (c["start"] + clen <= u0 + 0.2 or c["start"] >= u1 - 0.2)
                              for u0, u1 in used[vid])
                if overlap:
                    continue
                avail.append(c)
            if avail:
                avail.sort(key=lambda c: -c["score"])
                top = avail[: max(1, len(avail) // 4)]
                chosen = rng.choice(top)
                break
        if chosen is None:
            # everything used: allow reuse, pick globally best from next video
            for vid in vids:
                if pools[vid]:
                    chosen = max(pools[vid], key=lambda c: c["score"])
                    break
        if chosen is None:
            break
        vid = chosen["video_id"]
        src_dur = next(a.duration for a in analyses if a.video_id == vid)
        d = min(clen, src_dur - chosen["start"])
        d = min(d, remaining) if remaining - d < 0.3 else d
        if d <= 0.2:
            break
        cuts.append({"video_id": vid, "start": round(chosen["start"], 3), "duration": round(d, 3)})
        used[vid].append((chosen["start"], chosen["start"] + d))
        last_vid = vid
        t += d
        k += 1
        if beats:
            snapped = _snap_to_beat(t, beats)
            if snapped > t - d + 0.4 and snapped <= target + 0.01:
                adj = snapped - t
                if adj != 0 and cuts[-1]["start"] + cuts[-1]["duration"] + adj <= src_dur + 1e-3:
                    cuts[-1]["duration"] = round(cuts[-1]["duration"] + adj, 3)
                    t = snapped
    # fix rounding drift
    total = sum(c["duration"] for c in cuts)
    if cuts and abs(total - target) > 0.01 and total > target:
        cuts[-1]["duration"] = round(max(0.3, cuts[-1]["duration"] - (total - target)), 3)
    return cuts


def llm_refine(cuts: List[dict], analyses: List[Analysis], target: float, pacing: str) -> Optional[List[dict]]:
    """Optional LLM-assisted cut planner. Returns None on any problem."""
    key = os.environ.get("OPENAI_API_KEY")
    if not key:
        return None
    base = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    model = os.environ.get("OPENAI_MODEL", "gpt-4o-mini")
    summary = []
    for a in analyses:
        summary.append({
            "video_id": a.video_id,
            "duration": round(a.duration, 2),
            "scene_changes": a.scenes[:60],
            "energy": [round(float(v), 3) for v in
                       np.array_split(a.motion, min(len(a.motion), 20)) for v in [seg.mean()]]
            if len(a.motion) else [],
        })
    prompt = (
        "You are a TV variety-show ending editor. Improve this cut list for a "
        f"{target:.1f}s ending (pacing: {pacing}). Videos: {json.dumps(summary)}. "
        f"Current cuts: {json.dumps(cuts)}. Total duration must equal the target, each cut must be "
        "within its video, vary sources, prefer energetic moments and scene boundaries. "
        "Return JSON only: {\"cuts\":[{\"video_id\":..,\"start\":..,\"duration\":..}]}"
    )
    body = json.dumps({"model": model, "messages": [{"role": "user", "content": prompt}],
                       "response_format": {"type": "json_object"}, "temperature": 0.6}).encode()
    req = urllib.request.Request(f"{base}/chat/completions", data=body, headers={
        "Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = json.loads(resp.read())
        content = data["choices"][0]["message"]["content"]
        plan = json.loads(content)["cuts"]
    except Exception:
        return None
    durs = {a.video_id: a.duration for a in analyses}
    clean = []
    for c in plan:
        try:
            vid, st, d = str(c["video_id"]), float(c["start"]), float(c["duration"])
        except Exception:
            return None
        if vid not in durs or st < 0 or d < 0.3 or st + d > durs[vid] + 0.05:
            return None
        clean.append({"video_id": vid, "start": round(st, 3), "duration": round(min(d, durs[vid] - st), 3)})
    total = sum(c["duration"] for c in clean)
    if not clean or abs(total - target) > max(1.0, target * 0.1):
        return None
    return clean


def auto_cut(videos: List[dict], target: float, pacing: str = "standard", bgm_path: Optional[str] = None,
             bgm_start: float = 0.0, use_llm: bool = True, seed: Optional[int] = None) -> dict:
    analyses = [analyze(v["id"], v["path"]) for v in videos]
    analyses = [a for a in analyses if a.duration > 0.3]
    if not analyses:
        raise ValueError("解析できる動画がありません")
    beat_info = {"bpm": None, "beats": []}
    if bgm_path:
        try:
            beat_info = detect_beats(bgm_path, bgm_start)
        except Exception:
            pass
    cuts = compose(analyses, target, pacing, beat_info.get("beats"), seed)
    method = "algorithm"
    if use_llm and os.environ.get("OPENAI_API_KEY"):
        refined = llm_refine(cuts, analyses, target, pacing)
        if refined:
            cuts, method = refined, "llm"
    return {
        "cuts": cuts,
        "total_duration": round(sum(c["duration"] for c in cuts), 3),
        "target_duration": round(target, 3),
        "pacing": pacing,
        "method": method,
        "bpm": beat_info.get("bpm"),
        "analysis": [
            {"video_id": a.video_id, "duration": round(a.duration, 3), "scene_changes": a.scenes,
             "avg_motion": round(float(a.motion.mean()), 4), "avg_brightness": round(float(a.brightness.mean()), 4)}
            for a in analyses
        ],
    }
