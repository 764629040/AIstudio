# E1-C Amendment 02：最终安全修订

> 效力顺序：
>
> **本文件 > Amendment 01 > v1.1 > v1**
>
> 。v1、v1.1、Amendment 01 原文按要求保留不改；凡本文件判定 "废止" 的条款，以本文件为准。
> 本轮只写文档：0 行代码、0 次 AI 调用、0 次作品目录写入、0 次 git 写操作。所有结论均基于只读核对。

## 0. 本次修订解决的根因

Amendment 01 的 A-01 仍留了一条时间后门：`锁龄 ≥30s` 可以参与 "判死"。这等于把 "时间到了" 当成 "进程死了"，在 SIGSTOP、机器休眠、GC 暂停、磁盘 I/O 卡顿时会误杀活着的持有者。Amendment 02 直接删掉这条：**只有能证明进程已死亡才允许自动接管；证明不了就保持锁，返回&#x20;**`PUBLISH_BUSY`。发布侧同时补全锁内六项校验，使 "旧持有者 / 孤儿进程 / 缺陷代码" 三条路径都无法写权威。

## 1. A-01 (R2) 所有权恢复安全（替代 Amendment 01 A-01 第 1 条）

### 1.1 自动接管的唯一前提：死亡证明

判定顺序固定，任一步失败即拒绝接管：



| 检查               | 通过条件                                      | 失败处理                                         |
| ---------------- | ----------------------------------------- | -------------------------------------------- |
| host             | 与 `run.json.host` 完全一致                    | 拒绝：`CROSS_HOST_UNSUPPORTED`（本契约只承诺单机）        |
| pid 存在性          | `kill(pid,0)` 返回 ESRCH，或 `ps` 状态为 `Z`（僵尸） | 视为已死亡，进入下一步                                  |
| pidStartTime     | 记录值可读且**不相等**                             | 视为 "PID 已重用、原进程已死"，可接管                       |
| pidStartTime 可读性 | 必须能读到记录进程的启动时间                            | 读不到 → **禁止自动接管**，返回 `OWNERSHIP_UNVERIFIABLE` |
| holderId         | `run.json.holderId` 与锁内容一致                | 不一致 → `BLOCKED_CORRUPT_STATE`                |
| 锁龄 / 心跳          | **不作为死亡证据**，只用于快速回答 `RUN_IN_PROGRESS`     | 心跳过期但进程活着 → 不接管                              |



* `pidStartTime` 无法可靠获取（权限、平台、容器 PID 命名空间）时：**永不自动回收**。这不是 "再等久一点"，是 "没有证据就不动"。

* 锁龄 30s、120s、心跳 90s 都只能触发 "去检查进程"，不能单独构成接管理由。

* 进程活着但卡死（SIGSTOP / 休眠 / GC / IO）：保持锁，其他请求得 `PUBLISH_BUSY`；运维需人工 `kill -9`（见 A-11），不得由程序猜。

* 僵尸进程：状态 `Z` 视为已死，可接管（其锁与 epoch 由接管者按 R0–R6 处理）。

### 1.2 覆盖范围

所有权校验必须同时覆盖四类权威写入：



1. `run.json` 的 epoch /owner/status /publishSeq；

2. `current_run.json` 的指针更新；

3. `work-model.v<N>.json` 的归并版本落盘与登记；

4. 归并 `PUBLISHED.json` 与 `mergeStatus` 写入。

四者共用同一 guard：`{runId, epoch, holderId, pid, pidStartTime, gen}`。缺任一项即拒绝。

### 1.3 失去所有权之后



* 旧持有者的任何权威写必须失败，返回 `OWNERSHIP_LOST`；**不得改动现有指针**（指针 SHA、seq、epoch 三项前后必须完全一致）。

* 数据面（自己 epoch 目录）仍可写，但永远不会被新持有者读取；只有显式 `reuseFromEpoch`（带 provenance）才能进入新快照。

* 孤儿进程（旧持有者派生的 worker 继承 guard 但 pid 不同）在发布时因 `pid≠holderId 绑定 pid` 被拒，不能借 "父进程的 epoch" 发布。

### 1.4 部署边界（A-10）



* 只承诺**单机、本地文件系统**（APFS /ext4 /xfs 等支持原子 rename 与 `O_EXCL`）。

* NFS、SMB、网络盘、跨机共享目录：不承诺。检测到网络挂载即 `UNSUPPORTED_FS`，拒绝取权。

* 容器：要求与写入方同一 PID 命名空间且 host 标识一致；否则按 `CROSS_HOST_UNSUPPORTED` 拒绝。

## 2. A-03 (R2) 发布侧 fencing（伪代码与时序）

**原则：锁外的准备不产生权威；锁内的六项校验全部通过才允许唯一一次 rename；任一失败，指针原样不动。**



```
prepare (无锁):
  1. 生成候选 payload {runId, epoch, holderId, pid, pidStartTime, gen,
                       baseSeq, publishEpoch, kind, snapshotRef, snapshotSha256,
                       workModelRef?, mergeRunId?, inputSha256, createdAt}
  2. 写 publish/candidates/<baseSeq+1>.<runId>.e<epoch>.json.tmp
  3. fsync + rename 到同目录候选位；记录 candidateSha256
  4. 若候选或快照 SHA 计算失败 → 直接失败，不进入锁

publish (持 ctrl.lock):
  V1 重读 run.json → 断言 epoch/holderId/pid/pidStartTime 与 guard 全等；
     断言 status ∈ {owned, running, completed}
  V2 重读 owner.lock → 断言 gen 与自身锁代次相等（锁未被替换过）
  V3 重读 current_run.json → 断言 seq == baseSeq（未被他人推进），
     且 runId 一致；若 baseSeq 为空（首次发布）断言指针不存在
  V4 校验 publishEpoch ≤ run.json.epoch；kind=merged 时另断言
     pointer.kind='extraction' 且 pointer.snapshotRef.sha256 == inputSha256
  V5 校验候选：文件存在、candidateSha256 重算一致、payload 内 runId/epoch 与 V1 一致、
     snapshotSha256 与 epoch 目录内快照文件实际 SHA 一致
  V6 校验版本号（kind=merged）：N = 现有 v* 最大值 +1，且未存在同 N 文件
  全部通过 → rename(candidate → current_run.json)   ← 唯一提交点
  写 PUBLISHED.json（回执；失败不回滚指针）
  释放 ctrl.lock

任一 V1–V6 失败:
  指针不动；候选保留为证据；返回
  OWNERSHIP_LOST / LOCK_GEN_MISMATCH / PUBLISH_STALE_SEQ /
  CANDIDATE_CORRUPT / MERGE_PRECONDITION_FAILED
```

补充规则：



* rename 是无条件覆盖，所以 "检查后提交" 的窗口必须被锁覆盖；锁的排他性由 A-01 (R2) 的死亡证明保证，不靠时间。

* 读者侧的 epoch /sha/seq 校验只是**最后一道 fail-closed**，不能当作写侧 fencing 的替代。

* 发布失败后，`current_run.json` 的 SHA 必须与失败前逐字节一致（测试强制断言）。

* `kind=merged` 且 `mergeStatus=blocked` 时：不进入 publish，只写 `merge/diagnostic.json`，`mergeVersion=null`，不消耗 N。

## 3. A-05 (R2) 历史复用来源证明

`resumed:true` 只是 "这条记录是复制来的" 这一事实标记，**不构成有效复用**。有效复用必须能重建来源链：



```
reuseChain = {
  sourceRunId, sourceEpoch, sourceChunkId,
  sourceRequestBodySha256,          // 原始请求体 SHA
  sourceOutputSha256,               // 分片 JSON 的 SHA
  sourceRecordPath                  // 源账本内的 JSON Pointer
}
```

校验规则：



| 情况                                                 | 处理                                                        |
| -------------------------------------------------- | --------------------------------------------------------- |
| 四项来源字段齐全且两个 SHA 与源文件逐字节一致                          | 记 `reused`，事实只计一次，provenance 指向源                          |
| `resumed:true` 但缺 `sourceRunId/Epoch/ChunkId`      | `provenance_gap`，`contributesFacts=false`                 |
| 缺 `sourceRequestBodySha256` 或 `sourceOutputSha256` | `provenance_gap`，不得补造字段、不得假定复用成功                          |
| SHA 与源文件不符                                         | `provenance_gap` + `evidence_gap`，该条证据不得进入 "完整 WorkModel" |
| 源 run/epoch 目录已不存在                                 | `provenance_gap`，来源标记 `missing`                           |

约束：



* 不生成虚假 reuse，不补造来源字段，不把 "resumed" 翻译成 "已验证"。

* 受影响镜头进 `unverifiedFields` + OQ `provenance_gap`；`coverageStatus` 不得为 `complete`。

* 只有 sha 全链一致时，才允许 `coverageStatus=complete` 且该片段作为事实参与归并。

## 4. 状态与示例复核（逐项）



| # | 检查项                                 | 结论       | 依据 / 裁定                                                                                  |
| - | ----------------------------------- | -------- | ---------------------------------------------------------------------------------------- |
| 1 | CH\_02 四子片仍属一个逻辑 CLIP               | 通过       | 示例 `logicalClips` 恰 1 条，`parts` 4 条；真实账本 `degradedFrom=CH_02` 四条齐全                       |
| 2 | 降级补齐后 `coverageStatus` 可 `complete` | 通过（需改词表） | 覆盖按 "镜头是否有结论" 定义；降级替换记 `degradedClips=1`；逻辑片段状态改 `degraded_substituted`，不再用 `partial` 混淆 |
| 3 | 父片失败历史必须保留                          | 通过       | `parentAttempts` 独立于 `chunks`；`e1b_failed_chunks.json` 只读，sha `741b8899…`                |
| 4 | 子片失败形成 gap，不使归一化崩溃                  | 通过       | 归一化只对源文件不可读 /sha 不符失败；子片失败产 `gaps{code:'chunk_failed'}`，`coverageStatus=partial`         |
| 5 | 缺来源 SHA 不得假定复用成功                    | 通过（新增）   | 见 §3；缺任一 SHA 即 `provenance_gap`                                                          |
| 6 | legacy 缺指纹标 `freshness unknown`     | 通过（新增）   | `A-12`：无 `inputSha256`/`analysisSha` 时返回 `freshness:'unknown'`，不得判 `fresh`               |
| 7 | 接管后旧发布可读但不得称最新                      | 通过       | `published_superseded_owner`，`ownerChanged:true`，`latestMerge:false`                     |
| 8 | blocked 不分配版本号、不发布指针                | 通过       | `mergeVersion=null`；只写 `merge/diagnostic.json`；指针 SHA 不变                                 |

### 4.1 CH\_02 归一化示例（修订后片段）



```
{
  "runStatus": "completed",
  "coverageStatus": "complete",
  "degradedClips": 1,
  "parentAttempts": [{ "chunkId": "CH_02", "status": "FAILED", "attempts": 3,
    "requestBodySha256": "f71280bb…", "contributesFacts": false,
    "sourceRef": { "file": "e1b_failed_chunks.json", "recordPath": "/failedChunks/0" } }],
  "logicalClips": [{
    "clipId": "CLIP_02", "shotIds": ["S04","S05","S06","S07"],
    "status": "degraded_substituted",
    "parts": [ {"chunkId":"CH_02.1","status":"succeeded"}, {"chunkId":"CH_02.2","status":"succeeded"},
               {"chunkId":"CH_02.3","status":"succeeded"}, {"chunkId":"CH_02.4","status":"succeeded"} ],
    "parentFailure": "CH_02", "factsSource": "children_only", "gaps": []
  }],
  "chunks": [ {"chunkId":"CH_02.1","status":"SUCCEEDED","skipReason":null,"reuse":null},
              {"chunkId":"CH_02.2","status":"SUCCEEDED","skipReason":null,"reuse":null},
              {"chunkId":"CH_02.3","status":"SUCCEEDED","skipReason":null,"reuse":null},
              {"chunkId":"CH_02.4","status":"SUCCEEDED","skipReason":null,"reuse":null} ]
}
```

### 4.2 复用两形态（修订后）



```
// 可验证复用
{ "chunkId":"CH_01","status":"SKIPPED","skipReason":"reused",
  "reuse": { "sourceRunId":"e1b-1796918100026","sourceEpoch":1,"sourceChunkId":"CH_01",
             "sourceRequestBodySha256":"54af9ca7…","sourceOutputSha256":"<measured>",
             "sourceRecordPath":"/chunks/0" }, "contributesFacts":true }

// 来源不足：不得算复用
{ "chunkId":"CH_05","status":"SUCCEEDED","resumed":true,"reuse":null,
  "provenanceGap": { "code":"provenance_gap","missing":["sourceRequestBodySha256"],
                     "detail":"历史记录仅有 resumed 标记" }, "contributesFacts":false }
```

## 5. S-03 并发测试语义拆分



| 场景                    | 期望                                                        | 禁止的解释          |
| --------------------- | --------------------------------------------------------- | -------------- |
| 新 Run 与已有 Run 并发（同作品） | 409 `RUN_IN_PROGRESS`，不创建新 run 目录，不递增 epoch               | 不得当作 "自动复用旧结果" |
| 同一 Run 显式 resume      | 允许，按状态机恢复：`owned/running/interrupted` → 续跑；仅接管时 `epoch+1` | 不得新建 runId     |
| 同一 Run 重复发布           | 幂等：`seq==baseSeq` 且 `inputSha256` 相同 → 返回既有版本，不再 rename   | 不得分配新 seq      |
| 两个不同 Run 并存           | 不可能共享所有权；后到者 409                                          | 不得出现两个 owner   |

## 6. 数据安全与合规核验（本轮）



| 项   | 结果                                                                                                        |
| --- | --------------------------------------------------------------------------------------------------------- |
| 代码  | 未改一行；`server/director/*`、`skills/*`、`tools/*` mtime 早于本轮                                                  |
| 账本  | `e1b_run_ledger.json` sha `9ed3e650…`、`e1b_failed_chunks.json` sha `741b8899…`、`CH_02.raw.txt` 65536B，均未变 |
| 作品  | 未读写任何作品目录；Kernel 产物 `current_run.json`、`runs/` 仍不存在                                                       |
| AI  | 0 次调用；未触碰 18766 网关与通道配置                                                                                   |
| Git | 无 add/commit/push/reset/clean/checkout；仅新增 docs 文件                                                        |
| 文档  | v1、v1.1、Amendment 01 原文未覆盖；新增 E1C-11/12 与 E1C-09/10 的 v2 版本                                               |

## 7. 结论



* 合同（v1.1 + Amd01 + Amd02）在书面上已消除 "时间判死" 与 "发布无锁内六项校验" 两条 P0 路径；剩余为部署边界与运维处置（A-10/A-11），已显式声明。

* `CONTRACT REVIEW: PASS`（以本文件 §1–§5 生效为前提；v1.1 中含已废止表述，阅读时以本文件为准）。

* `DECISION FREEZE: PASS`（S-01/S-02/S-03 继续有效，S-03 拆分测试语义）。

* `IMPLEMENTATION PLAN: PASS`（见 E1C-09 v2）。

* `CODE IMPLEMENTATION: NOT STARTED`。

**停止**：不启动 B-01，不写归并代码，等待用户批准。