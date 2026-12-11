"""
真实视频剪辑切点检测（阶段 1，独立 L1 层）。

技术路线：
- 主检测：PySceneDetect（AdaptiveDetector + ContentDetector 双检测器交叉核对）。
- 证据/备用：OpenCV 逐帧灰度直方图差异、平均亮度、黑帧占比。
- 转场分类：硬切 / 淡入 / 淡出 / 叠化 / 未知。
  - 淡入/淡出：按近黑帧区间判定（进入黑场=淡出，离开黑场=淡入），一个黑区间至多产出两条边界。
  - 叠化：边界处帧间差异在多帧上平缓扩散（非单帧尖峰）。
  - 证据不足时标记 unknown 并置 pending_review，不伪造精确切点。

本模块只做客观剪辑边界检测，不做 AI 语义分段；不读取、不覆盖现有 CLIP 数据。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import cv2
import numpy as np

from scenedetect import open_video, SceneManager, AdaptiveDetector, ContentDetector

from l1_schema import CutRecord, CutType, ReviewStatus

# ---- 阈值（基于 rev_mxc 实测：硬切直方图 Bhattacharyya 峰值 0.23–0.39） ----
HIST_DIFF_PEAK = 0.18          # 单帧直方图差异超过该值视为明显变化
BLACK_LUMA = 20.0              # 近黑帧平均亮度上限
BLACK_RATIO = 0.85             # 近黑帧中暗像素占比下限
DISSOLVE_SPREAD_RATIO = 0.55   # 邻帧差异达到峰值该比例即视为叠化扩散
NEIGHBOR_EPS = 2               # OpenCV 补点与检测器边界的帧偏差容忍


@dataclass
class FrameStat:
    frame: int
    t: float
    luma: float
    blackRatio: float
    histDiff: float


@dataclass
class VideoStats:
    fps: float
    frameCount: int
    duration: float
    stats: list[FrameStat] = field(default_factory=list)


def _decode_stats(video_path: str) -> VideoStats:
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        raise FileNotFoundError(f"无法打开视频: {video_path}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 0.0
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    duration = n / fps if fps > 0 else 0.0
    stats: list[FrameStat] = []
    prev_hist: np.ndarray | None = None
    idx = 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        small = cv2.resize(gray, (64, 36))
        hist = cv2.calcHist([small], [0], None, [16], [0, 256])
        cv2.normalize(hist, hist)
        luma = float(gray.mean())
        dark = float(np.mean(gray < BLACK_LUMA))
        hist_diff = 0.0
        if prev_hist is not None:
            hist_diff = float(cv2.compareHist(prev_hist, hist, cv2.HISTCMP_BHATTACHARYYA))
        stats.append(FrameStat(idx, round(idx / fps, 4) if fps > 0 else 0.0,
                                round(luma, 2), round(dark, 4), round(hist_diff, 4)))
        prev_hist = hist
        idx += 1
    cap.release()
    return VideoStats(fps=round(fps, 4), frameCount=len(stats), duration=round(duration, 4), stats=stats)


def _scenedetect_boundaries(video_path: str) -> dict[int, dict[str, bool]]:
    video = open_video(video_path)
    boundary: dict[int, dict[str, bool]] = {}
    for detector_name, detector in (
        ("adaptive", AdaptiveDetector()),
        ("content", ContentDetector(threshold=27.0)),
    ):
        sm = SceneManager()
        sm.add_detector(detector)
        sm.detect_scenes(video)
        video.reset()
        for start, _end in sm.get_scene_list():
            f = start.frame_num
            boundary.setdefault(f, {"adaptive": False, "content": False})
            boundary[f][detector_name] = True
    return boundary


def _black_runs(stats: list[FrameStat]) -> list[tuple[int, int]]:
    """返回连续近黑帧区间 [(start_frame, end_frame), ...]。"""
    runs: list[tuple[int, int]] = []
    start = None
    for s in stats:
        is_black = s.luma < BLACK_LUMA and s.blackRatio >= BLACK_RATIO
        if is_black and start is None:
            start = s.frame
        if not is_black and start is not None:
            runs.append((start, s.frame - 1))
            start = None
    if start is not None:
        runs.append((start, stats[-1].frame))
    return runs


def _sharp_local_peak(stats: list[FrameStat], f: int) -> bool:
    """该帧是否为孤立单帧尖峰（叠化/渐变沿不算）。"""
    peak = next((s for s in stats if s.frame == f), None)
    if peak is None or peak.histDiff < HIST_DIFF_PEAK:
        return False
    lo = max(0, f - 2)
    hi = min(len(stats), f + 3)
    neighbors = [s.histDiff for s in stats[lo:hi] if s.frame != f]
    return all(d <= peak.histDiff * 0.7 for d in neighbors)


def detect_cuts(video_path: str, source_video_id: str) -> list[CutRecord]:
    """对单条真实视频输出切点记录列表（按时间升序）。"""
    stats = _decode_stats(video_path)
    n = stats.frameCount
    scene = _scenedetect_boundaries(video_path)
    scene.pop(0, None)  # 场景起点不是切点

    black_runs = _black_runs(stats.stats)
    black_frames: set[int] = {f for a, b in black_runs for f in range(a, b + 1)}

    # 1) 近黑区间 → 淡出 / 淡入边界
    fade_cuts: dict[int, tuple[CutType, float, dict[str, Any]]] = {}
    for a, b in black_runs:
        if a > 0:  # 进入黑场：淡出（最后一帧非黑）
            fade_cuts[a - 1] = ("fade_out", 0.7, {"blackRunFrames": b - a + 1, "blackRun": [a, b]})
        if b < n - 1:  # 离开黑场：淡入（首帧非黑）
            fade_cuts[b + 1] = ("fade_in", 0.7, {"blackRunFrames": b - a + 1, "blackRun": [a, b]})

    # 2) 硬切候选：检测器边界，排除落在黑区间内的帧
    candidate: dict[int, dict[str, bool]] = {}
    for f, meta in scene.items():
        if f in black_frames:
            continue
        candidate[f] = meta

    # 已归入淡出/淡入的帧，不再作为硬切候选，避免同帧重复切点
    for f in fade_cuts:
        candidate.pop(f, None)

    # 3) OpenCV 孤立尖峰补点（检测器漏检的明显硬切），避开渐变沿与黑场边界
    for s in stats.stats:
        if s.frame in black_frames:
            continue
        if s.frame in fade_cuts:
            continue
        if any(abs(s.frame - f) <= NEIGHBOR_EPS for f in candidate):
            continue
        if _sharp_local_peak(stats.stats, s.frame):
            candidate[s.frame] = {"adaptive": False, "content": False, "opencv": True}

    cuts: list[CutRecord] = []

    def evidence_for(f: int, meta: dict[str, bool]) -> dict[str, Any]:
        st = next((x for x in stats.stats if x.frame == f), None)
        win = stats.stats[max(0, f - 3):min(n, f + 4)]
        return {
            "frame": f,
            "timestamp": st.t if st else 0.0,
            "histDiff": st.histDiff if st else 0.0,
            "luma": st.luma if st else 0.0,
            "neighborLuma": [round(x.luma, 1) for x in win],
            "detectorAgreement": meta,
        }

    # 淡出/淡入记录
    for f, (ctype, conf, extra) in sorted(fade_cuts.items()):
        meta = scene.get(f, {"adaptive": False, "content": False})
        method = "opencv:black-run" if not (meta["adaptive"] or meta["content"]) else "pyscenedetect+black-run"
        ev = evidence_for(f, meta)
        ev.update(extra)
        cuts.append(CutRecord(
            cutId=f"CUT_{source_video_id}_{len(cuts) + 1:03d}",
            sourceVideoId=source_video_id,
            timestamp=round(f / stats.fps, 4) if stats.fps > 0 else 0.0,
            cutType=ctype, transitionType=ctype,
            detectionMethod=method, detectionConfidence=conf,
            detectionEvidence=ev, reviewStatus="auto",
        ))

    # 硬切 / 叠化 / 未知记录
    for f, meta in sorted(candidate.items()):
        st = next((x for x in stats.stats if x.frame == f), None)
        ev = evidence_for(f, meta)
        both = meta["adaptive"] and meta["content"]
        neighbors_diff = [x.histDiff for x in stats.stats[max(0, f - 2):min(n, f + 3)]]
        spread = sum(1 for d in neighbors_diff if d >= (st.histDiff if st else 0) * DISSOLVE_SPREAD_RATIO)
        gradual = spread >= 3

        if gradual:
            ctype: CutType = "dissolve"
            base = 0.55
        elif both or (st and st.histDiff >= HIST_DIFF_PEAK):
            ctype = "hard_cut"
            base = 0.75
        else:
            ctype = "unknown"
            base = 0.4

        confidence = round(min(0.95, base + (0.15 if both else 0.0)), 3)
        method = "pyscenedetect:AdaptiveDetector+ContentDetector" if both else (
            "pyscenedetect:" + ("AdaptiveDetector" if meta["adaptive"] else "ContentDetector")
            if (meta["adaptive"] or meta["content"]) else "opencv:hist-diff"
        )
        cuts.append(CutRecord(
            cutId=f"CUT_{source_video_id}_{len(cuts) + 1:03d}",
            sourceVideoId=source_video_id,
            timestamp=round(st.t if st else f / stats.fps, 4),
            cutType=ctype, transitionType=ctype,
            detectionMethod=method, detectionConfidence=confidence,
            detectionEvidence=ev,
            reviewStatus="auto" if ctype != "unknown" else "pending_review",
        ))

    cuts.sort(key=lambda c: c.timestamp)
    for i, c in enumerate(cuts, start=1):
        c.cutId = f"CUT_{source_video_id}_{i:03d}"
    return cuts


def video_probe(video_path: str) -> dict[str, Any]:
    stats = _decode_stats(video_path)
    return {"fps": stats.fps, "frameCount": stats.frameCount, "duration": stats.duration, "stats": stats.stats}
