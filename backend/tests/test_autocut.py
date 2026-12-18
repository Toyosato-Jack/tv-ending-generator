from app import auto_cut


def test_scene_detection(media_items):
    vids, _ = media_items
    scenes = auto_cut.detect_scenes(vids[1]["path"])
    assert len(scenes) >= 1 and abs(scenes[0] - 4.0) < 0.2  # v2 switches source at 4s


def test_autocut_multiple_videos(media_items):
    vids, bgm = media_items
    res = auto_cut.auto_cut(vids, 14.0, "standard", bgm["path"], 0.0, True, seed=3)
    cuts = res["cuts"]
    assert len(cuts) >= 3
    assert abs(res["total_duration"] - 14.0) < 0.2
    by_id = {v["id"]: v for v in vids}
    for c in cuts:
        assert c["video_id"] in by_id
        assert c["start"] >= 0 and c["duration"] > 0.2
        assert c["start"] + c["duration"] <= by_id[c["video_id"]]["duration"] + 0.01
    assert len({c["video_id"] for c in cuts}) >= 2  # combines highlights across videos
    for a, b in zip(cuts, cuts[1:]):
        assert a["video_id"] != b["video_id"] or len(vids) == 1
    assert res["method"] == "algorithm"
    assert res["bpm"] is not None


def test_pacing_presets(media_items):
    vids, _ = media_items
    fast = auto_cut.auto_cut(vids, 20.0, "fast", seed=1)
    slow = auto_cut.auto_cut(vids, 20.0, "emotional", seed=1)
    assert len(fast["cuts"]) > len(slow["cuts"])
    for r in (fast, slow):
        assert abs(r["total_duration"] - 20.0) < 0.3


def test_single_short_video_loops_sources(media_items):
    vids, _ = media_items
    res = auto_cut.auto_cut(vids[:1], 30.0, "standard", seed=2)
    assert abs(res["total_duration"] - 30.0) < 0.5
