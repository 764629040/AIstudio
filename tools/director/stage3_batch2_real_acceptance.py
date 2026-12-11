#!/usr/bin/env python3
"""第三阶段第二批 · 七项真实创作能力验收驱动脚本。

只通过 AIstudio 真实 HTTP 入口（局部导演 propose/apply、版本恢复）操作，
不做任何直接写库动作；所有读写都发生在独立测试副本条目上。

用法：
  python3 stage3_batch2_real_acceptance.py --item rev_xxx --item-origin rev_yyy --out <dir> [--only T01] [--t01-proposal prop-xxx]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

BASE = "http://127.0.0.1:4000"
ROOT = Path("/Volumes/SD/VSCode/豆包/AI 短剧/.director_reverse_lab")


def http_json(method: str, path: str, body: dict | None = None, timeout: int = 240):
    url = BASE + path
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return {"httpStatus": resp.status, "elapsedSec": round(time.time() - t0, 2), "body": json.loads(raw)}
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8")
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = {"raw": raw}
        return {"httpStatus": err.code, "elapsedSec": round(time.time() - t0, 2), "body": parsed}
    except Exception as err:  # 连接层错误
        return {"httpStatus": 0, "elapsedSec": round(time.time() - t0, 2), "body": {"error": str(err)}}


def read_item(item_id: str) -> dict:
    return json.loads((ROOT / item_id / "analysis.json").read_text("utf-8"))


def shot_key(shot: dict) -> str:
    return shot.get("clipId") or shot.get("shotId") or ""


def prompt_pair(shot: dict) -> dict:
    return {
        "imagePrompt": shot.get("imagePrompt") or "",
        "videoPrompt": shot.get("videoPrompt") or "",
        "copyReadyPrompt": shot.get("copyReadyPrompt") or "",
    }


def fingerprint_set(item: dict) -> dict:
    return {shot_key(s): prompt_pair(s) for s in item["shots"]}


def full_shot_digest(item: dict) -> dict:
    out = {}
    for s in item["shots"]:
        out[shot_key(s)] = hashlib.md5(
            json.dumps(s, ensure_ascii=False, sort_keys=True).encode("utf-8")
        ).hexdigest()
    return out


def version_state(item: dict) -> dict:
    return {
        "count": len(item.get("versions") or []),
        "ids": [v.get("versionId") for v in (item.get("versions") or [])],
        "numbers": [v.get("versionNumber") for v in (item.get("versions") or [])],
        "latest": (item.get("versions") or [{}])[-1].get("versionId") if item.get("versions") else None,
    }


def snapshot_files(item_id: str) -> list[str]:
    snap_dir = ROOT / item_id / "snapshots"
    if not snap_dir.exists():
        return []
    return sorted(p.name for p in snap_dir.iterdir() if p.is_file())


TESTS = {
    "T01": {
        "name": "人物表情修改",
        "shotKey": "CLIP_03",
        "target": "dynamic",
        "requestText": (
            "他低头看手机这段，现在表情太平静了；我要他把手机屏幕上的消息看清楚后，明显被惊到——"
            "眼睛睁大、呼吸一顿那种真实的惊讶，不是夸张的瞪眼。人物长相、发型、服装、站台环境、构图都不要动，也不要改别的镜头。"
        ),
    },
    "T02": {
        "name": "背景修改与人物外观保护",
        "shotKey": "CLIP_01",
        "target": "static",
        "requestText": (
            "把这条街角的背景换成清晨薄雾里的老巷口青石台阶，两边是老墙和一扇半开的木门；"
            "人物必须完全不变：同一个28岁东亚男性、同样的短发、同样的深炭灰羊毛风衣、同样的体态和站位，不要重新设计人物。"
            "只改静态首帧的画面环境，动态提示词一个字都不要动。"
        ),
    },
    "T03": {
        "name": "动作修改与连续性",
        "shotKey": "CLIP_02",
        "target": "dynamic",
        "requestText": (
            "第二镜那个挣脱袖口的动作太粗暴了，我想改成更克制的：他先停住半秒，抬手把她的手从袖口上轻轻拿开，"
            "手指是松开的、不是甩开的，然后才转身往画面左侧迈步。动作要能接上他前一秒还背对夕阳站着，"
            "也要能接上后面他抿着嘴不回头的侧脸。剧情事件不要改，还是他选择离开天台。"
        ),
    },
    "T04": {
        "name": "完整对白保护",
        "shotKey": "CLIP_01",
        "target": "dynamic",
        "requestText": (
            "把这段的开场画面换成雨刚停的街角，地面有积水反光、空气里有水汽；"
            "但那句独白「当时的我，意气风发，听不见任何劝阻。」必须一个字不改、完整保留，"
            "不要因为时长限制删句子或砍半句，也不要给我换别的台词。"
        ),
    },
    "T05": {
        "name": "原有情绪保留",
        "shotKey": "CLIP_05",
        "target": "dynamic",
        "requestText": (
            "把背景的路灯换成街边店铺橱窗透出来的暖光，地面反光也跟着变；"
            "但这个镜头原来那种「终于放下了、很轻的释怀」必须保留住：他呼出白气、双肩下沉、嘴角极轻上扬、"
            "然后转身走开的节奏和分寸都不能变，不要把他改成生气、烦躁或者特别开心的样子。"
        ),
    },
    "T06": {
        "name": "相邻镜头影响分析",
        "shotKey": "CLIP_02",
        "target": "static",
        "requestText": (
            "把天台这一段的光线从午后暖金色夕阳改成阴天灰白平光，夕阳逆光去掉。"
            "我要知道这么改会不会影响前后镜头：哪些必须跟着调整、哪些不用动，请一条条说清楚判断依据。"
            "不要自己动手改别的镜头，也不要改动态提示词。"
        ),
    },
    "T07": {
        "name": "修改后的前后镜头一致性检查",
        "shotKey": "CLIP_02",
        "target": "dynamic",
        "requestText": (
            "这一镜刚按我的要求改过动作（轻轻拿开手再转身走）。现在请你检查它和前后镜头还能不能接上："
            "人物长相、服装和随身物、空间位置、动作起点和落点、情绪状态、光影与时间关系、事件顺序、视觉连续性，"
            "逐项给结论。发现矛盾就明确指出问题和该怎么改，不要为了好看就隐瞒问题，也不要擅自改别的镜头。"
        ),
    },
}


def run_test(test_id: str, item_id: str, out_dir: Path, proposal_id: str | None) -> dict:
    spec = TESTS[test_id]
    rec: dict = {"testId": test_id, "name": spec["name"], "shotKey": spec["shotKey"], "target": spec["target"],
                 "userRequest": spec["requestText"], "itemId": item_id}

    before = read_item(item_id)
    rec["contextBefore"] = {
        "versions": version_state(before),
        "snapshots": snapshot_files(item_id),
        "promptFingerprints": fingerprint_set(before),
        "shotDigests": full_shot_digest(before),
        "targetShotBefore": prompt_pair(next(s for s in before["shots"] if shot_key(s) == spec["shotKey"])),
        "dialogueBefore": next(s for s in before["shots"] if shot_key(s) == spec["shotKey"]).get("dialogue"),
    }

    # 1) 提案
    if proposal_id:
        rec["propose"] = {"httpStatus": 200, "body": {"note": "复用本轮已生成的真实提案", "proposalId": proposal_id}}
        prop = json.loads((ROOT / "_director_proposals" / f"{proposal_id}.json").read_text("utf-8"))
        rec["proposal"] = prop["proposal"]
        rec["proposalRecord"] = {k: prop.get(k) for k in
                                 ("proposalId", "itemId", "shotKey", "target", "status", "originalFingerprint")}
        rec["invokedSkills"] = [{"skillId": "executable:shot-prompt-revision", "status": "SUCCEEDED",
                                 "note": "见同目录 t01_propose.json"}]
        rec["planRationale"] = "见同目录 t01_propose.json"
        current_prompt = rec["contextBefore"]["targetShotBefore"][
            "copyReadyPrompt" if spec["target"] == "dynamic" else "imagePrompt"
        ]
        rec["proposeUnchangedCheck"] = {
            "method": "提案记录里保存的原文与当前作品里的目标提示词逐字一致 → 提案生成时没有写入作品",
            "matches": current_prompt == prop.get("originalPrompt"),
            "versions": version_state(before),
        }
    else:
        res = http_json("POST", f"/api/reverse-lab/items/{item_id}/director/local/propose",
                        {"shotKey": spec["shotKey"], "target": spec["target"], "requestText": spec["requestText"]})
        rec["propose"] = res
        body = res["body"]
        rec["proposal"] = body.get("proposal")
        rec["proposalId"] = body.get("proposalId")
        rec["status"] = body.get("status")
        rec["invokedSkills"] = body.get("invokedSkills")
        rec["planRationale"] = body.get("planRationale")
        rec["blockedReasonText"] = body.get("blockedReasonText")

        after_propose = read_item(item_id)
        rec["proposeWriteCheck"] = {
            "promptsIdentical": fingerprint_set(after_propose) == rec["contextBefore"]["promptFingerprints"],
            "versionsIdentical": version_state(after_propose) == rec["contextBefore"]["versions"],
            "snapshotsIdentical": snapshot_files(item_id) == rec["contextBefore"]["snapshots"],
            "note": "提案只写入 _director_proposals，不动 analysis.json",
        }

    # 2) 用户拒绝路径：此刻不调用 apply，作品应保持原样（上面 proposeWriteCheck 即为拒绝后状态）
    rec["rejectPath"] = {
        "action": "用户选择「放弃，保留原文」，不调用 apply",
        "promptsAfterReject": fingerprint_set(read_item(item_id)),
        "identicalToBefore": fingerprint_set(read_item(item_id)) == rec["contextBefore"]["promptFingerprints"],
    }

    if not rec.get("proposal"):
        rec["result"] = "BLOCKED"
        rec["blockedReason"] = "未生成真实提案，无法继续应用验证"
        return rec

    pid = rec.get("proposalId") or proposal_id
    apply_res = http_json("POST", f"/api/reverse-lab/items/{item_id}/director/local/apply",
                          {"shotKey": spec["shotKey"], "target": spec["target"], "proposalId": pid})
    rec["apply"] = apply_res

    after_apply = read_item(item_id)
    before_fp = rec["contextBefore"]["promptFingerprints"]
    after_fp = fingerprint_set(after_apply)
    changed_shots = [k for k in before_fp if before_fp[k] != after_fp[k]]
    field_changes = {}
    for key in changed_shots:
        for f in ("imagePrompt", "videoPrompt", "copyReadyPrompt"):
            if before_fp[key][f] != after_fp[key][f]:
                field_changes.setdefault(key, []).append(f)
    expected_fields = ["imagePrompt"] if spec["target"] == "static" else ["videoPrompt", "copyReadyPrompt"]

    rec["applyChecks"] = {
        "httpStatus": apply_res["httpStatus"],
        "appliedShotIds": (apply_res["body"].get("appliedShotIds") if apply_res["httpStatus"] == 200 else None),
        "changedShots": changed_shots,
        "fieldChanges": field_changes,
        "expectedChangedFields": expected_fields,
        "onlyTargetShotChanged": changed_shots == [spec["shotKey"]],
        "onlyTargetFieldsChanged": field_changes.get(spec["shotKey"], []) == expected_fields,
        "versionsBefore": rec["contextBefore"]["versions"]["count"],
        "versionsAfter": version_state(after_apply)["count"],
        "snapshotFilesAfter": snapshot_files(item_id),
        "newSnapshotCreated": len(snapshot_files(item_id)) > len(rec["contextBefore"]["snapshots"]),
        "aiModifiedShotIds": after_apply.get("aiModifiedShotIds"),
    }

    # 3) 重复应用必须被拒绝
    dup = http_json("POST", f"/api/reverse-lab/items/{item_id}/director/local/apply",
                    {"shotKey": spec["shotKey"], "target": spec["target"], "proposalId": pid})
    rec["duplicateApply"] = {"httpStatus": dup["httpStatus"], "body": dup["body"]}

    # 4) 恢复到应用前版本
    restore_target = rec["contextBefore"]["versions"]["latest"]
    restore = http_json("POST", f"/api/reverse-lab/items/{item_id}/versions/{restore_target}/restore", {})
    rec["restore"] = {"targetVersionId": restore_target, **restore}
    restored = read_item(item_id)
    rec["restoreCheck"] = {
        "promptsIdenticalToBefore": fingerprint_set(restored) == before_fp,
        "versionsAfterRestore": version_state(restored)["count"],
        "currentPrompts": fingerprint_set(restored),
    }
    rec["result"] = "RECORDED"
    return rec


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--item", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--only", default="")
    ap.add_argument("--t01-proposal", default="")
    args = ap.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    only = [t for t in args.only.split(",") if t]

    for tid, spec in TESTS.items():
        if only and tid not in only:
            continue
        pid = args.t01_proposal if tid == "T01" and args.t01_proposal else None
        print(f"[{tid}] {spec['name']} …", flush=True)
        rec = run_test(tid, args.item, out_dir, pid)
        (out_dir / f"{tid.lower()}_result.json").write_text(
            json.dumps(rec, ensure_ascii=False, indent=2), "utf-8"
        )
        print(f"  -> {rec.get('result')} | apply HTTP {rec.get('apply', {}).get('httpStatus')} "
              f"| 仅目标镜头: {rec.get('applyChecks', {}).get('onlyTargetShotChanged')} "
              f"| 仅目标字段: {rec.get('applyChecks', {}).get('onlyTargetFieldsChanged')} "
              f"| 重复应用: {rec.get('duplicateApply', {}).get('httpStatus')} "
              f"| 恢复一致: {rec.get('restoreCheck', {}).get('promptsIdenticalToBefore')}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
