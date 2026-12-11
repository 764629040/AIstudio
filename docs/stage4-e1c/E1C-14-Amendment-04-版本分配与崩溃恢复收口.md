# E1-C Amendment 04：版本分配持久化与崩溃恢复收口

> 效力：
>
> **Amd04 > Amd03 > Amd02 > Amd01 > v1.1 > v1**
>
> 。只补边界，不改 S-01/S-02/S-03，不改实施顺序。
> 本轮仅写文档：0 代码、0 AI 调用、0 作品写入、0 git 写操作。历史文件全部保留。

## 1. 版本号分配持久化

### 1.1 分配步骤（持 ctrl.lock）



```
A1 N = max(所有可见 versions/.alloc/v*.intent, 所有可见 versions/work-model.v*.json,
           pointer.workModelRef 的 N) + 1
A2 写 versions/.alloc/v<N>.intent.tmp
     content {schema:'alloc/v1', N, runId, inputSha256, baseSeq, pid, holderId, createdAt}
A3 fsync(file)
A4 rename(v<N>.intent.tmp → v<N>.intent)        ← 可见，但尚不确认
A5 fsync(versions/.alloc 目录)
A6 两项 fsync 均成功 → 该编号为"已确认分配"，允许释放 ctrl.lock
```



* A3/A4/A5 任一失败：返回 `ALLOCATION_DURABILITY_UNKNOWN`，**不得声称 N 已安全分配**；释放锁（不得长期占用），N 按下文规则处理。

* 确认后的 N 写入 `intent.confirmedAt` 仅在成功后一次原子更新（tmp→fsync→rename→fsync dir），失败不影响 "已确认" 事实（确认由两次 fsync 成功定义，不由字段定义）。

### 1.2 编号不重用的证明与边界



* 分配器始终取 "所有可见编号的最大值 +1"，且已确认的分配文件**永久保留、不删除、不改名**，所以已确认 N 不可能再次被选中：后续分配只会更大。这是单调 append-only 的直接结论。

* 未确认但崩溃后仍可见的 N：同样进入 max，不会被重用。

* **唯一可能重用的情形**：A3–A5 失败后进程崩溃，且文件系统把该 intent 完全丢弃（任何进程都从未观察到过 N）。此时 N 可被再次分配。该情形下 N 从未被指针引用、从未进入发布事务，且本契约规定**任何消费者不得把裸 N 当作版本身份**—— 指针用 `workModelRef`（文件名 + SHA）定位，所以重用不产生 "同号不同内容被消费"。

* 结论口径：**已确认编号永久不重用（可证明）；未确认且无痕的编号可能被重用（不可避免），但不可被消费方当作身份。**

## 2. intent 状态原子更新

### 2.1 状态机



```
pending ──s5 指针已新且 SHA 匹配──▶ committed
pending ──指针仍旧且候选已丢失──▶ lost_candidate
pending ──恢复完成 rename──▶ committed（先补提交，再改状态）
```

### 2.2 写序与失败规则



* 所有状态更新：写 `<seq>.json.tmp` → `fsync(file)` → `rename` 覆盖 `<seq>.json` → `fsync(intents 目录)`。**禁止 truncate / 原地写唯一恢复锚点。**

* `committed` 更新失败：指针已是新值 → 返回 `STATE_UPDATE_UNKNOWN`，读路径不受影响；下次取权按指针与 SHA 复核后重试标 committed。

* `lost_candidate` 更新失败：intent 保持 pending；恢复时重新判定（指针旧 + 候选缺失）再标；期间不得发布该 seq。

* 任何状态更新失败都不得删除 intent，也不得改动指针。

## 3. 孤儿版本崩溃恢复

### 3.1 触发与前置

只在**已取得所有权**（死亡证明成立、epoch 已递增）且持 ctrl.lock 时执行；活着的持有者不会被扫描，因此不会误判 "仍在执行" 的事务。

### 3.2 扫描顺序（固定）



```
R1 读 pointer（解析 + 校验文件 SHA 与 payload 自洽）
R2 列出 publish/intents/*.json，按 seq 升序处理 pending
R3 对每个 pending:
     a) pointer.seq == seq 且 pointerSha 匹配 → 标 committed
     b) pointer.seq == seq-1 且候选存在、candidateSha 匹配、snapshot SHA 有效
        → 补做 S4–S6（同 seq），成功后标 committed
     c) pointer.seq == seq-1 且候选缺失 → 标 lost_candidate，保留旧指针，seq 废弃
     d) 其他（pointer 更旧/更新）→ 标 lost_candidate，审计
R4 列出 versions/work-model.v*.json 与 .alloc/v*.intent
R5 版本判活:
     - pointer.workModelRef 指向它且 SHA 匹配 → live，跳过
     - 仍有可恢复 pending 发布事务（R3 尚未处理完）→ 先恢复，不标 orphan
R6 仅对"未被引用、无有效待完成事务"的版本标 orphan:
     写 <N>.orphan.json.tmp → fsync → rename → fsync(versions 目录)
     不删除版本文件、不复用 N
```

### 3.3 判定边界



* `.alloc` 存在、版本已落盘、但**从未写过 publish intent**：属 "M3 后 M4 前崩溃" 的废弃尝试，标 orphan（owner 已死，不可能是进行中）。

* 有 pending 发布 intent 且候选有效：属 "等待恢复的有效事务"，先恢复，严禁标 orphan。

* 指针已指向该版本：永不标 orphan。

* 标 orphan 本身失败：保留 pending 状态与文件，下次重试；不得删除。

## 4. CR-04 修正（替代 Amd03 的 CR-04）



| 断电后状态              | 恢复动作                            | 结果                               |
| ------------------ | ------------------------------- | -------------------------------- |
| 指针已是新值且 SHA 正确     | 确认提交，标 committed                | 新指针生效；seq 不回退；不重复 rename         |
| 指针仍旧、候选仍有效且 SHA 匹配 | 用**同一候选**补 rename（同 seq）        | 指针变为新值；内容与候选逐字节一致                |
| 指针仍旧、候选已丢失         | 标 lost\_candidate；保留旧指针；废弃该 seq | 读旧数据；下次发布用新 seq；**不再要求恢复成同一新内容** |

## 5. 补充约束

### 5.1 T-06b 固定返回

`409 OWNERSHIP_HELD`，不再写 "或 PUBLISH\_BUSY"。`PUBLISH_BUSY` 只用于 "持锁 / 发布临界区被占"。

### 5.2 原子 rename 的文件系统边界



* 候选目录与指针目录必须在**同一文件系统**（比较 `st_dev`），且挂载类型非网络盘。

* 不满足 → `ATOMIC_RENAME_UNSUPPORTED`，拒绝发布；**禁止 copy+delete 降级**。

* 版本文件与指针可不同目录，但指针只引用 "文件名 + SHA"，读取时必须校验 SHA，不依赖 rename 跨目录。

### 5.3 coverageIdentity 规范化编码（冻结）



```
planHash = sha256hex(
  "plan/v1\n" +
  join(每个分片按计划顺序: chunkId + "|" + clipId + "|" + join(shotIds, ","), "\n") + "\n"
)
shotIds 规则：按 S 后数字升序；chunkId 原样；clipId 原样

coverageIdentity = sha256hex(
  "cov/v1\n" +
  "runId=" + runId + "\n" +
  "planHash=" + planHash + "\n" +
  "inputSha256=" + inputSha256 + "\n"
)
```

编码：UTF-8、无 BOM、LF 换行、无尾随空格、哈希为 64 位小写十六进制。字段顺序固定，不得增删。

基准向量（用真实 E1-B 账本计算，`VERIFIED`）：



```
plan/v1
CH_01|CLIP_01|S01,S02,S03
CH_02.1|CLIP_02|S04
CH_02.2|CLIP_02|S05
CH_02.3|CLIP_02|S06
CH_02.4|CLIP_02|S07
CH_03|CLIP_03|S08,S09,S10
CH_04|CLIP_04|S11
CH_05|CLIP_05|S12,S13

planHash          = 784ea072fe9596b1a4e4a67ca6798bd511215004d2513e3e9ca34a7fb7b1ee2d
runId             = e1b-1796918100026
inputSha256       = 527776d5a740463fc5ab714b55ac2d3820ebb5b94b4c9d429ad57834980beeba
coverageIdentity  = 448dc29ca761a8adad963bdbc9e7db1302d4e870896b57953699d29230e43eaf
```

跨实现（TS/Python）必须产出同一向量；不一致即视为编码未冻结。

## 6. 测试增量（13 项，本轮均未执行）



| ID     | 输入                                             | 操作               | 预期                                     | 不变量                     |
| ------ | ---------------------------------------------- | ---------------- | -------------------------------------- | ----------------------- |
| AL-01  | `.alloc` 写 tmp 后注入 file fsync EIO              | 分配               | `ALLOCATION_DURABILITY_UNKNOWN`；不宣称已分配 | 指针 / 版本无变化；锁已释放         |
| AL-02  | file fsync 成功，注入 `.alloc` dir fsync EIO        | 分配               | 同上；若 intent 可见，下次 N 跳过它                | N 不被当作已确认；无发布           |
| AL-03  | 分配确认后立即断电，重启                                   | 取权扫描             | 同一 N 不再分配；版本若存在则按 §3 判活 / 孤儿           | max 单调；已确认文件仍在          |
| IN-01  | intent committed 更新中 kill（tmp 已写、rename 前 / 后） | 重启恢复             | 指针新值 + SHA 匹配 → 重标 committed           | 指针不变；不重复发布；无双 committed |
| IN-02  | intent lost\_candidate 更新中 kill                | 重启恢复             | 仍按 "指针旧 + 候选缺失" 重判并标                   | 旧指针可读；seq 废弃不回退         |
| OR-01  | M3 完成（v3 落盘）、M4 前崩溃；alloc 存在、无 publish intent  | 恢复扫描             | v3 标 orphan；N=3 不复用                    | 指针未变；orphan 标记原子且 fsync |
| OR-02  | pending 发布 intent + 候选有效 + pointer 旧           | 恢复扫描             | 先补提交，标 committed；**不**标 orphan         | 指针变新；版本 live；seq 同      |
| OR-03  | 版本存在、无引用、无事务                                   | 恢复扫描             | 标 orphan；文件保留                          | 不删除；不改变指针               |
| CR-04a | 指针新、SHA 正确                                     | 恢复               | 确认提交                                   | seq 不回退                 |
| CR-04b | 指针旧、候选有效                                       | 恢复               | 同 seq 补 rename，内容一致                    | 一次 rename；SHA 一致        |
| CR-04c | 指针旧、候选丢失                                       | 恢复               | `lost_candidate`；旧指针保留；seq 废弃          | 读旧数据；下次新 seq            |
| FS-01  | 候选与指针 `st_dev` 不同                              | 发布               | `ATOMIC_RENAME_UNSUPPORTED`            | 无 copy+delete；指针不变      |
| CV-01  | 上述基准向量                                         | TS 与 Python 各算一次 | 两个 planHash /coverageIdentity 完全一致     | 字节级相等                   |

## 7. 对前序文档的修订映射



| 前序                        | 本文件处理                                   |
| ------------------------- | --------------------------------------- |
| Amd03 §4 M2 分配            | 由 §1 的 A1–A6 替代（补 file/dir fsync 与失败语义） |
| Amd03 §2.2 S6 标 committed | 由 §2 原子更新规则替代                           |
| Amd03 §4 孤儿               | 由 §3 扫描顺序与判定替代                          |
| Amd03 §6 CR-04            | 由 §4 三结果替代                              |
| Amd03 §1 T-06b            | 固定 `409 OWNERSHIP_HELD`                 |
| Amd03 §5 coverageIdentity | 由 §5.3 编码与基准向量冻结                        |

## 8. 只读核验



| 项   | 结果                                                                                                       |
| --- | -------------------------------------------------------------------------------------------------------- |
| 代码  | 0 行改动；`server/director/kernel.ts` mtime 仍 2026-12-11 00:55:20                                            |
| 账本  | `e1b_run_ledger.json` sha `9ed3e650…`、`e1b_failed_chunks.json` sha `741b8899…`、`CH_02.raw.txt` 65536B，未变 |
| 作品  | 未读写；`current_run.json`、`runs/` 仍不存在                                                                      |
| AI  | 0 次；未触碰 18766                                                                                            |
| Git | 0 次写操作；仅新增 docs                                                                                          |

## 9. 状态



* `CONTRACT REVIEW: PASS`（自评，待终审）

* `DECISION FREEZE: PASS`

* `IMPLEMENTATION PLAN: PASS`

* `CODE IMPLEMENTATION: NOT STARTED`；B-01 未批准

停在此，等待终审签字。