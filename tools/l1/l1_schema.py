"""
L1 原始镜头层数据模型与校验（阶段 1）。

本模块只定义 L1 原始镜头 / 切点记录的结构与一致性校验，不做 AI 语义分析，
也不读取或改写现有 CLIP（analysis.json 中的 CLIP 属 AI 语义层，与 L1 是两套概念）。

字段口径：
- 所有时间均为原视频时间轴上的秒；所有帧号均为原视频帧序号（0 基）。
- 每条 L1 记录都必须能追溯到 sourceVideoId。
- 检测不确定时 reviewStatus 保留 pending_review，不得伪造精确切点。
"""

from __future__ import annotations

from dataclasses import dataclass, field, asdict
from typing import Any, Literal

# ---- 枚举 -------------------------------------------------------------------

CutType = Literal["hard_cut", "fade_in", "fade_out", "dissolve", "unknown"]
TransitionType = Literal["hard_cut", "fade_in", "fade_out", "dissolve", "unknown"]
ReviewStatus = Literal["auto", "pending_review", "confirmed", "disputed"]

VALID_CUT_TYPES: tuple[str, ...] = ("hard_cut", "fade_in", "fade_out", "dissolve", "unknown")
VALID_REVIEW: tuple[str, ...] = ("auto", "pending_review", "confirmed", "disputed")


@dataclass
class CutRecord:
    """一个剪辑边界（切点）。"""

    cutId: str
    sourceVideoId: str
    timestamp: float
    cutType: CutType
    transitionType: TransitionType
    detectionMethod: str
    detectionConfidence: float
    detectionEvidence: dict[str, Any] = field(default_factory=dict)
    reviewStatus: ReviewStatus = "auto"

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class ShotRecord:
    """一段独立的原始镜头（L1）。"""

    shotId: str
    sourceVideoId: str
    startTime: float
    endTime: float
    duration: float
    sourceStartFrame: int
    sourceEndFrame: int
    startCutId: str | None
    endCutId: str | None
    cutType: CutType
    transitionType: TransitionType
    detectionMethod: str
    detectionConfidence: float
    detectionEvidence: dict[str, Any] = field(default_factory=dict)
    reviewStatus: ReviewStatus = "auto"
    # 与现有 AI CLIP 的关联留空：阶段 1 不猜测对应关系，待后续层级显式标记。
    linkedClipIds: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def validate_cut(cut: CutRecord) -> list[str]:
    """返回切点记录上的不一致项清单（空 = 通过）。"""
    issues: list[str] = []
    if not cut.cutId:
        issues.append("cutId 为空")
    if not cut.sourceVideoId:
        issues.append("sourceVideoId 为空")
    if cut.timestamp < 0:
        issues.append("timestamp 为负")
    if cut.cutType not in VALID_CUT_TYPES:
        issues.append(f"非法 cutType: {cut.cutType}")
    if cut.transitionType not in VALID_CUT_TYPES:
        issues.append(f"非法 transitionType: {cut.transitionType}")
    if not (0.0 <= cut.detectionConfidence <= 1.0):
        issues.append("detectionConfidence 不在 [0,1]")
    if cut.reviewStatus not in VALID_REVIEW:
        issues.append(f"非法 reviewStatus: {cut.reviewStatus}")
    return issues


def validate_shots(shots: list[ShotRecord], durationSec: float) -> list[str]:
    """校验镜头区间：首尾处理、不重叠、不留未经解释的空缺、短镜头不丢失。"""
    issues: list[str] = []
    if not shots:
        return ["镜头列表为空"]

    prev_end = 0.0
    for idx, s in enumerate(shots):
        if s.endTime <= s.startTime:
            issues.append(f"{s.shotId}: endTime<=startTime")
        if abs(s.duration - (s.endTime - s.startTime)) > 1e-6:
            issues.append(f"{s.shotId}: duration 与起止时间不一致")
        if s.sourceEndFrame < s.sourceStartFrame:
            issues.append(f"{s.shotId}: 结束帧 < 起始帧")
        if idx > 0:
            gap = s.startTime - prev_end
            if gap < -1e-6:
                issues.append(f"{s.shotId}: 与上一镜头时间重叠")
            elif gap > 1e-6:
                issues.append(f"{s.shotId}: 与上一镜头之间存在 {gap:.3f}s 未解释空缺")
        prev_end = s.endTime

    if shots[0].startTime > 1e-6:
        issues.append("开头未覆盖视频起点")
    if abs(shots[-1].endTime - durationSec) > 1e-6:
        issues.append(f"结尾未覆盖视频终点（末镜结束 {shots[-1].endTime:.3f} vs 总时长 {durationSec:.3f}）")
    return issues
