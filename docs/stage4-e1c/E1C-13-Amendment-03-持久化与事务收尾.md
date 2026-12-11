# E1-C Amendment 03：持久化、锁职责与事务收尾

> 效力：
>
> **Amd03 > Amd02 > Amd01 > v1.1 > v1**
>
> 。只补边界，不改已认可的安全方向。
> 本轮仅写文档：0 行代码、0 次 AI 调用、0 次作品写入、0 次 git 写操作。历史文件全部保留。

## 0. 本文件解决的四件事



| # | 问题             | 处理                                                              |
| - | -------------- | --------------------------------------------------------------- |
| 1 | T-06 与死亡接管规则冲突 | T-06 拆成 a/b/c/d 四种情形，"epoch 不变" 只在 "同一持有者重复 resume" 成立          |
| 2 | 持久化边界不完整       | 定义 fsync 清单、写序、intent 记录与断电后收敛规则                                |
| 3 | 锁与权威职责不清       | 冻结 ctrl.lock/owner.lock/run.json/ Guard 四级职责，并修正 Guard 误含 `gen` |
| 4 | 归并版本事务顺序不清     | 冻结 "版本文件先落盘、指针最后提交"，N 分配单调、孤儿不可见                                |
| 5 | coverage 单调性越界 | 单调性限定在同一 `runId + planHash + inputSha256` 内                     |

## 1. T-06 修正（替代 E1C-10 v2 的 T-06）

原 T-06 写 "resume 时 epoch 不变（无接管）"，与 A-01 (R2) 冲突：原持有者若已死，resume 必须走接管，epoch 必然 +1；若原持有者还活着，resume 根本不允许接管。



| 用例                    | 输入                                               | 操作                            | 预期                                                          | 不变量                                                       |
| --------------------- | ------------------------------------------------ | ----------------------------- | ----------------------------------------------------------- | --------------------------------------------------------- |
| T-06a resume（原持有者已死）  | `R1{status:interrupted, epoch:2, pid:1001 已消失}`  | `POST /extract {resume:true}` | 同一 `runId=R1`；死亡证明通过 → 接管 `epoch=3`；续跑缺失片                   | 不新建 run 目录；已成功片 `requestBodySha256` 不变；`prevEpochs=[1,2]` |
| T-06b resume（原持有者存活）  | `R1{status:running, epoch:2, pid:1001 存活}`，心跳可过期 | 同上                            | `409 OWNERSHIP_HELD`（或 `PUBLISH_BUSY`）；**不接管**、`epoch=2` 不变 | `run.json`/ 指针 SHA 不变；不创建 `epochs/3/`；不产生 AI 调用           |
| T-06c 持有者自身重复 resume  | 当前进程即 owner，guard 有效                             | 再次 resume                     | 幂等：沿用同一 guard，不取权、不增 epoch；只补未完成片                           | 账本只追加缺失片；`publishSeq` 不变直到发布                              |
| T-06d resume 已完成的 run | `R1{status:completed}`                           | resume                        | `409 RUN_ALREADY_COMPLETED`；不重跑、不重发                         | 版本与指针不变                                                   |

补充口径：`resume` 永远指 " 同一 `runId`"；新 Run 被 409 拒绝**不等于**复用旧结果（S-03 语义不变）。

## 2. 持久化边界（fsync 与崩溃收敛）

### 2.1 需要 fsync 的位置



| 对象                                              | 文件 fsync      | 目录 fsync         | 时点                   |
| ----------------------------------------------- | ------------- | ---------------- | -------------------- |
| 快照 `epochs/<e>/snapshot.json`                   | 是             | 是（epoch 目录）      | 取 ctrl.lock **之前**完成 |
| 候选 `publish/candidates/<seq>.<runId>.e<e>.json` | 是             | 是（candidates 目录） | 取锁之前完成               |
| `publish/intents/<seq>.json`                    | 是             | 是（intents 目录）    | 锁内、指针 rename **之前**  |
| `run.json`（epoch/publishSeq 变更）                 | 是             | 是（run 目录）        | 锁内                   |
| `current_run.json`                              | —（rename 即内容） | 是（指针目录）          | 锁内、rename 之后         |
| `versions/work-model.v<N>.json`                 | 是             | 是（versions 目录）   | 指针提交**之前**           |
| `merge/diagnostic.json`（blocked）                | 是             | 是                | 不参与提交                |

规则：**任何 "读者可能看到" 的文件，都必须先 file fsync、再 rename、再 dir fsync**；临时文件统一 `.tmp` 后缀，rename 后不留 `.tmp`。

### 2.2 发布提交顺序（intent 作为恢复锚点）



```
锁外：
  S1 快照落盘 + fsync(file, dir)
  S2 候选落盘 + fsync(file) → rename 到候选位 → fsync(candidates dir)
锁内（V1–V6 见 Amd02 §2）：
  S3 写 publish/intents/<seq>.json {seq, candidatePath, candidateSha,
        snapshotSha, runId, epoch, kind, workModelRef?, state:'pending'}
     → fsync(file, dir)                      ← 提交意图，先于指针
  S4 run.json.publishSeq = seq（tmp→fsync→rename→fsync dir）  ← 序号先烧掉，杜绝重用
  S5 rename(candidate → current_run.json) → fsync(指针目录)   ← 唯一可见性开关
  S6 重写 intent state:'committed' + 实际 pointerSha → fsync
  S7 释放 ctrl.lock
```

崩溃收敛（启动或下次取权时，持 ctrl.lock 执行）：



| 崩溃点                           | 断电后状态                               | 收敛动作                                                                   |
| ----------------------------- | ----------------------------------- | ---------------------------------------------------------------------- |
| S3 前                          | 指针旧、无 intent、`publishSeq` 未变        | 无；下次发布重新取 seq                                                          |
| S3–S4                         | intent pending，`publishSeq` 旧       | 若候选与快照 SHA 均有效且 `pointer.seq == seq-1` → 补做 S4–S6（同 seq）               |
| S4–S5                         | intent pending，`publishSeq=seq`，指针旧 | 补做 S5–S6；seq 已烧，不回退                                                    |
| S5–S6（rename 已发生，dir 未 fsync） | 指针可能新也可能旧                           | 新：校验 pointerSha 与 intent 一致 → 标 committed；旧：按上一行补 rename               |
| S6 后                          | intent committed                    | 无事                                                                     |
| dir fsync 报 EIO/ENOSPC        | 指针新旧不确定                             | 返回 `PUBLISH_DURABILITY_UNKNOWN`；不写 committed；下次取权按上表收敛；读侧仍 fail-closed |
| S5 后断电，指针目录项丢失                | 指针旧、候选已被 rename 移走                  | 无法补提交：intent 标 `lost_candidate`，seq 作废不重用，下次发布 seq+1；不阻塞读              |

关键点：**run.json.publishSeq 在指针 rename 前持久化**，所以序号只会跳号、不会重用；intent 是唯一恢复锚点，候选文件保留到 committed 之后才可清理。

### 2.3 接管写序

`run.json` 的 epoch 变更同样走 tmp→fsync→rename→fsync (dir)。若 dir fsync 前崩溃，重启后 run.json 可能仍是旧 epoch：则本次接管作废，新持有者未获权，下一请求重新按死亡证明判定；不会出现 "run.json 说 B、B 却没心跳" 以外的新状态（该状态已由 Amd02 覆盖）。

## 3. 锁与权威职责冻结



| 对象                 | 是否权威        | 内容                                                                                                               | 谁能写                  | 读方如何使用                            |
| ------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------- | -------------------- | --------------------------------- |
| `run.json`         | **唯一所有权权威** | `runId, epoch, holderId, pid, pidStartTime, host, status, heartbeatAt, publishSeq, coverageIdentity, prevEpochs` | 仅 ctrl.lock 内        | 判所有权、判接管、取 seq；冲突时以它为准            |
| `current_run.json` | **唯一发布权威**  | `seq, publishEpoch, runId, kind, snapshotRef, workModelRef?, inputSha256`                                        | 仅 ctrl.lock 内 rename | 三入口读数据的唯一入口                       |
| `owner.lock`       | 否（提示）       | `holderId, pid, pidStartTime, epoch, gen, heartbeatAt`                                                           | 持权者（心跳）              | 只用于诊断 / 心跳定位；**永不覆盖 run.json 结论** |
| `ctrl.lock`        | 否（互斥令牌）     | `gen, holderId, pid, pidStartTime, host, acquiredAt`                                                             | 取锁者                  | 只证 "临界区有人在"；不承载状态、不做租约            |
| `Guard`            | 否（调用凭据）     | `{runId, epoch, holderId, pid, pidStartTime}`                                                                    | 取权时复制                | 每次权威写前与 run.json 全等校验             |

**修正 Amd02 的 Guard 定义**：`gen` 不属于 Guard。`gen` 是 ctrl.lock 的临界区代次，仅在单次临界区内与 `lockGen` 比对（V2），不进入所有权凭据。

不变量（新增 / 明确）：



1. `run.json.epoch` 只增不减，且只在 ctrl.lock 内变更并 fsync。

2. `current_run.json.seq` 只增不减；`run.json.publishSeq` 在指针 rename 前已持久化为同值。

3. `owner.lock` 与 `run.json` 冲突时，`run.json` 胜，冲突写审计，读方不得采用 owner.lock。

4. 任何权威写在 Guard 校验失败时不得落盘，且不得改动指针任何一个字节。

5. `pointer.publishEpoch ≤ run.json.epoch`；`pointer.inputSha256` 必须等于快照实际 SHA。

## 4. 归并版本事务顺序

**顺序结论：版本文件先落盘并 fsync（文件 + 目录），指针最后提交；指针是唯一可见性开关；版本号只增不重用。**



```
M1 锁外计算归并，输入必须等于 pointer.snapshotRef（kind=extraction）
M2 持 ctrl.lock：V1/V2/V3 通过；分配 N：
     N = max(现有 v*.json, versions/.alloc/*.intent 的最大编号) + 1
     写 versions/.alloc/v<N>.intent {runId, inputSha, baseSeq}  (O_EXCL)
     释放锁
M3 锁外写 work-model.v<N>.tmp → fsync(file) → rename v<N>.json → fsync(versions dir)
M4 重取 ctrl.lock：复核 guard、pointer.seq == baseSeq、inputSha 未变
     若变化 → 标记 v<N> 为 orphan（v<N>.orphan.json），放弃发布，不消耗指针 seq
M5 走 §2.2 的 S3–S7，kind=merged，workModelRef=v<N>，workModelSha=实际文件 SHA
M6 blocked：不分配 N、不写版本文件、不写 intent，只写 merge/diagnostic.json
```

规则：



* 孤儿版本永不被指针引用，读者永不看见；N 不复用，宁可跳号。

* 并发两次归并：N 由 `.alloc` 的 `O_EXCL` 串行分配，只有一个能通过 M4 的 baseSeq 复核。

* 指针切到新 run 的 extraction 后，旧 merge 版本转 `superseded`（只读，带 `supersededBy`），文件不删。

## 5. coverageStatus 单调性的作用域

**单调只在同一身份内成立**：



```
coverageIdentity = sha256(runId ‖ planHash ‖ inputSha256)
planHash = sha256(canonical([{chunkId, clipId, shotIds}...]) 按计划顺序)
```



* 同一 identity：`none → partial → complete` 只增不减；每次写前断言 `旧 ≤ 新`。

* `planHash` 变化（增删片、改 shotIds、改顺序）→ `409 PLAN_CHANGED_REQUIRES_NEW_RUN`，不静默重置、不继承旧 coverage。

* `inputSha256`（analysis.json）变化 → 该 run 整体 `stale`，必须新 run；旧快照只读。

* 新 run 的 `coverageStatus` 从 `none` 起算，**永不继承**任何旧值。

* `degradedClips` 不影响单调，只作为附注；`complete` 与降级替换可共存（Amd02 §4）。

## 6. 新增崩溃恢复与数据安全测试



| ID    | 输入                     | 操作                          | 预期                                        | 不变量                           |
| ----- | ---------------------- | --------------------------- | ----------------------------------------- | ----------------------------- |
| CR-01 | 正常指针 seq=6             | 在 S3 前 kill                 | 指针不变；`publishSeq=6`；无 intent              | 再次发布用 seq=7                   |
| CR-02 | 候选 + 快照有效              | 在 S3–S4 间 kill，重启取权         | 补提交 seq=7；指针新                             | 只一次 rename；seq 不回退            |
| CR-03 | `publishSeq` 已写 7      | 在 S4–S5 间 kill              | 补 rename；seq=7                            | 不重用 7；无第二次 intent             |
| CR-04 | rename 已发生、dir 未 fsync | 模拟断电（丢弃未落盘目录项）              | 指针旧或新；收敛后同一内容                             | 指针始终可解析、SHA 与 intent 一致       |
| CR-05 | intent pending、指针已新    | kill 后重启                    | 标 committed；不重复发布                         | 无双 committed                  |
| CR-06 | 接管写 run.json           | 在 rename 后 dir fsync 前 kill | 重启后 epoch = 旧 或 新，二者之一                    | 不出现双 owner；下一请求按死亡证明重判        |
| CR-07 | 指针目录 fsync 注入 EIO      | publish                     | `PUBLISH_DURABILITY_UNKNOWN`；不写 committed | 指针要么旧、要么完整新，绝无半截              |
| CR-08 | 归并 v3 已落盘、指针未提交        | kill                        | v3 成 orphan，不被引用                          | N=3 不复用；下次用 4                 |
| CR-09 | 两进程同时归并                | 并发                          | N 串行；仅一个过 M4 并发布                          | 无双 v3                         |
| CR-10 | blocked 归并             | 执行                          | 无 N、无 intent、无指针变更                        | `mergeVersion=null`；指针 SHA 不变 |



| ID    | 数据安全断言                                            |
| ----- | ------------------------------------------------- |
| DS-10 | fsync 只发生在临时 / 新目录，正式作品目录零写入                      |
| DS-11 | 指针位置任何时刻都是完整 JSON（半截文件只能出现在 `.tmp`）               |
| DS-12 | 断电模拟后指针可解析、快照 SHA 可校验、seq 单调                      |
| DS-13 | 两份真实账本与 legacy `work-model.json` 的 sha/mtime 全程不变 |

## 7. 对前序文档的修订映射



| 前序条款                     | 本文件处理                                           |
| ------------------------ | ----------------------------------------------- |
| E1C-10 v2 T-06           | 由 §1 的 T-06a–d 替代                               |
| Amd02 §1.2 Guard 含 `gen` | 由 §3 修正：gen 仅属 ctrl.lock                        |
| Amd02 §2 发布伪代码           | 补 §2.2 的 S1–S7、intent 与 fsync 顺序                |
| Amd01 §1.2 P3–P6         | 由 §2.2 替代（PUBLISHED 语义并入 intent 的 committed 状态） |
| Amd01/Amd02 归并发布         | 由 §4 的 M1–M6 替代                                 |
| Amd01 §3 coverage 矩阵     | 补 §5 的身份作用域，矩阵本身不变                              |

## 8. 状态



* `CONTRACT REVIEW: PASS`（自评；待你终审签字）

* `DECISION FREEZE: PASS`（S-01/S-02/S-03 不变）

* `IMPLEMENTATION PLAN: PASS`（B-01→B-03→B-04→B-05→B-02 不变，T-01 在 B-04 后）

* `CODE IMPLEMENTATION: NOT STARTED`；B-01 未获批准

只读核验：本轮 0 代码改动、0 AI 调用；`e1b_run_ledger.json` / `e1b_failed_chunks.json` / `CH_02.raw.txt` sha 未变；`current_run.json`、`runs/` 仍不存在。停在此，等你终审。