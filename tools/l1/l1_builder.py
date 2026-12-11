"""
由切点记录组装独立的 L1 原始镜头层（阶段 1）。

约束：
- 时间/帧号全部对齐原视频时间轴；每条镜头可追溯 sourceVideoId。
- 不丢失短镜头；区间不重叠、不留未经解释的空缺；首尾正确处理。
- 不确定的边界保留 pending_review；L1 不被 AI 语义分析覆盖。
- 与现有 CLIP 的关联留空（linkedClipIds=[]），阶段 1 不猜测对应关系。
"""

from __future__ import annotations

from typing import Any

from l1_schema import ShotRecord, CutRecord, validate_shots
from cut_detector import video_probe


def build_l1_shots(video_path: str, source_video_id: str,
                   cuts: list[CutRecord]) -> dict[str, Any]:
    """根据有序切点生成 L1 镜头记录，并做一致性校验。"""
    probe = video_probe(video_path)
    fps = probe["fps"] or 0.0
    frame_count = probe["frameCount"]
    duration = probe["duration"]

    ordered = sorted(cuts, key=lambda c: c.timestamp)
    # 边界帧：0 → 各切点帧 → 末帧
    boundary_frames: list[int] = [0]
    cut_by_frame: dict[int, CutRecord] = {}
    for c in ordered:
        f = int(round(c.timestamp * fps)) if fps > 0 else 0
        f = max(0, min(f, frame_count))
        boundary_frames.append(f)
        cut_by_frame[f] = c
    boundary_frames.append(frame_count)
    boundary_frames = sorted(set(boundary_frames))

    shots: list[ShotRecord] = []
    # 半开闭帧区间：镜头覆盖 [start_f, end_f)，sourceEndFrame 为 inclusive 末帧 = end_f-1
    for i in range(len(boundary_frames) - 1):
        start_f = boundary_frames[i]
        end_f = boundary_frames[i + 1]
        if end_f <= start_f:
            continue
        start_t = round(start_f / fps, 4) if fps > 0 else 0.0
        end_t = round(end_f / fps, 4) if fps > 0 else duration
        end_t = min(end_t, duration)
        inclusive_end = end_f - 1

        start_cut = cut_by_frame.get(start_f)
        end_cut = cut_by_frame.get(end_f)
        bound = end_cut or start_cut
        cut_type = (bound.cutType if bound else "unknown")
        transition = (bound.transitionType if bound else "unknown")
        method = (bound.detectionMethod if bound else "edge")
        confidence = (bound.detectionConfidence if bound else 0.4)
        evidence = {
            "sourceFrame": video_path,
            "startFrame": start_f,
            "endFrameExclusive": end_f,
            "endFrameInclusive": inclusive_end,
            "boundingCutIds": [c.cutId for c in (start_cut, end_cut) if c],
        }
        review = "pending_review" if (bound and bound.reviewStatus == "pending_review") else "auto"

        shots.append(ShotRecord(
            shotId=f"L1_{source_video_id}_{i + 1:03d}",
            sourceVideoId=source_video_id,
            startTime=start_t,
            endTime=end_t,
            duration=round(end_t - start_t, 4),
            sourceStartFrame=start_f,
            sourceEndFrame=inclusive_end,
            startCutId=start_cut.cutId if start_cut else None,
            endCutId=end_cut.cutId if end_cut else None,
            cutType=cut_type,
            transitionType=transition,
            detectionMethod=method,
            detectionConfidence=confidence,
            detectionEvidence=evidence,
            reviewStatus=review,
        ))

    issues = validate_shots(shots, duration)
    return {
        "sourceVideoId": source_video_id,
        "sourceVideoPath": video_path,
        "probe": {"fps": fps, "frameCount": frame_count, "duration": duration},
        "cuts": [c.to_dict() for c in ordered],
        "shots": [s.to_dict() for s in shots],
        "validationIssues": issues,
        "layer": "L1_raw_shots",
        "schemaVersion": "1.0",
        "linkedClipIds": [],
    }
