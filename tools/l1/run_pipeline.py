"""
阶段 1 流水线：对测试集视频跑切点检测与 L1 镜头组装，落盘独立产物并输出准确率。

用法：
  python run_pipeline.py

产物（均在 tools/l1/output/ 下，不触碰现有 analysis.json / 正式作品）：
  <sourceVideoId>/l1.json   切点 + L1 镜头记录 + 校验结果
  accuracy.json              与人工标注对比的统计结果
"""

from __future__ import annotations

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from cut_detector import detect_cuts
from l1_builder import build_l1_shots
from evaluate import evaluate

HERE = os.path.dirname(os.path.abspath(__file__))
TESTSET = os.path.join(HERE, "testset", "annotations.json")
OUTPUT = os.path.join(HERE, "output")


def main() -> int:
    with open(TESTSET, "r", encoding="utf-8") as f:
        annotations = json.load(f)

    os.makedirs(OUTPUT, exist_ok=True)
    predictions: dict[str, list[dict]] = {}

    for video in annotations["videos"]:
        vid = video["sourceVideoId"]
        path = video["sourceVideoPath"]
        if not os.path.exists(path):
            print(f"[SKIP] {vid}: 文件不存在 {path}")
            continue
        try:
            cuts = detect_cuts(path, vid)
            result = build_l1_shots(path, vid, cuts)
            out_dir = os.path.join(OUTPUT, vid)
            os.makedirs(out_dir, exist_ok=True)
            with open(os.path.join(out_dir, "l1.json"), "w", encoding="utf-8") as f:
                json.dump(result, f, ensure_ascii=False, indent=2)
            predictions[vid] = [
                {"timestamp": c.timestamp, "cutType": c.cutType} for c in cuts
            ]
            print(f"[OK] {vid}: cuts={len(cuts)} shots={len(result['shots'])} "
                  f"issues={result['validationIssues']}")
        except Exception as ex:  # 单条失败不中断整体评估
            print(f"[ERR] {vid}: {type(ex).__name__}: {ex}")

    report = evaluate(predictions, annotations)
    with open(os.path.join(OUTPUT, "accuracy.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)

    print("\n=== 总体指标 ===")
    print(json.dumps(report["overall"], ensure_ascii=False, indent=2))
    print("\n=== 分类别 ===")
    print(json.dumps(report["perType"], ensure_ascii=False, indent=2))
    print("\n=== 时间偏差 ===")
    print(json.dumps(report["bias"], ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
