"""
切点检测准确率评估（阶段 1）。

将算法检测结果与人工标注在时间容差内匹配：
- TP：时间落在容差内且转场类型一致；
- 类型不一致：单列 type_mismatch（既不算 TP 也不算匹配成功）；
- 漏检 FN：未被任何预测匹配的人工切点；
- 误检 FP：未匹配任何人工切点的预测；
- 争议（disputed）标注不纳入 PASS/FAIL 统计。

输出总体与分类别（hard_cut / fade_in / fade_out / dissolve / unknown）指标，
以及时间偏差的平均值与最大值。
"""

from __future__ import annotations

import json
import os
from collections import defaultdict
from typing import Any


def _match(preds: list[dict], labels: list[dict], tolerance: float) -> dict[str, Any]:
    used_pred: set[int] = set()
    tp = 0
    type_mismatch = 0
    biases: list[float] = []
    per_type = defaultdict(lambda: {"tp": 0, "fp": 0, "fn": 0})

    for lab in labels:
        best_j = None
        best_dt = tolerance
        for j, p in enumerate(preds):
            if j in used_pred:
                continue
            dt = abs(p["timestamp"] - lab["timestamp"])
            if dt <= best_dt:
                best_dt = dt
                best_j = j
        if best_j is None:
            per_type[lab["cutType"]]["fn"] += 1
            continue
        used_pred.add(best_j)
        pred = preds[best_j]
        biases.append(round(abs(pred["timestamp"] - lab["timestamp"]), 4))
        if pred["cutType"] == lab["cutType"]:
            tp += 1
            per_type[lab["cutType"]]["tp"] += 1
        else:
            type_mismatch += 1
            per_type[lab["cutType"]]["fn"] += 1

    fp = len(preds) - len(used_pred)
    for j, p in enumerate(preds):
        if j not in used_pred:
            per_type[p["cutType"]]["fp"] += 1

    labeled = len(labels)
    return {
        "labeled": labeled,
        "predicted": len(preds),
        "tp": tp,
        "fn": labeled - tp,
        "fp": fp,
        "typeMismatch": type_mismatch,
        "biases": biases,
        "perType": {k: dict(v) for k, v in per_type.items()},
    }


def _f1(tp: int, fp: int, fn: int) -> dict[str, float]:
    precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
    recall = tp / (tp + fn) if (tp + fn) > 0 else 0.0
    f1 = 2 * precision * recall / (precision + recall) if (precision + recall) > 0 else 0.0
    return {"precision": round(precision, 4), "recall": round(recall, 4), "f1": round(f1, 4)}


def evaluate(predictions: dict[str, list[dict]], annotations: dict[str, Any]) -> dict[str, Any]:
    """predictions: sourceVideoId -> [cut dict]; annotations: 加载的标注 JSON。"""
    tolerance = annotations.get("tolerance", {})
    all_labels = 0
    all_pred = 0
    all_tp = all_fp = all_fn = all_mismatch = 0
    all_biases: list[float] = []
    by_video: dict[str, Any] = {}
    per_type_acc: dict[str, dict[str, int]] = defaultdict(
        lambda: {"tp": 0, "fp": 0, "fn": 0})

    for video in annotations["videos"]:
        vid = video["sourceVideoId"]
        labels = video.get("cuts", [])
        preds = predictions.get(vid, [])
        tol = 0.12
        for c in labels:
            tol = max(tol, c.get("toleranceSec", 0.12))
        res = _match(preds, labels, tol)
        by_video[vid] = res
        all_labels += res["labeled"]
        all_pred += res["predicted"]
        all_tp += res["tp"]
        all_fp += res["fp"]
        all_fn += res["fn"]
        all_mismatch += res["typeMismatch"]
        all_biases += res["biases"]
        for t, v in res["perType"].items():
            for k in ("tp", "fp", "fn"):
                per_type_acc[t][k] += v[k]

    overall = _f1(all_tp, all_fp, all_fn)
    per_type_report: dict[str, Any] = {}
    for t, v in per_type_acc.items():
        per_type_report[t] = {**v, **_f1(v["tp"], v["fp"], v["fn"])}

    biases_summary = {
        "meanBiasSec": round(sum(all_biases) / len(all_biases), 4) if all_biases else None,
        "maxBiasSec": round(max(all_biases), 4) if all_biases else None,
        "sampleCount": len(all_biases),
    }

    return {
        "overall": {
            "labeledCuts": all_labels,
            "predictedCuts": all_pred,
            "tp": all_tp,
            "fn": all_fn,
            "fp": all_fp,
            "typeMismatch": all_mismatch,
            **overall,
        },
        "perType": per_type_report,
        "bias": biases_summary,
        "byVideo": by_video,
    }


if __name__ == "__main__":
    # 简单自检：空预测对空标注
    demo = evaluate({}, {"videos": [], "tolerance": {}})
    print(json.dumps(demo, ensure_ascii=False, indent=2))
