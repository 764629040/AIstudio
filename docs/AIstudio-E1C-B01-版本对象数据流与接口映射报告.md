# E1-C・B-01 版本对象数据流与接口映射报告（只读裁定）

日期：2026-12-11

性质：只读契约追踪与接口映射，**不是 Amendment**，不修改四份冻结合同、不修改代码与测试、不启动 B-03。

依据：只读 `docs/stage4-e1c/` 冻结文档、`server/director/*.ts` 源码、以及 `/tmp/e1c-b01-baseline-20261211/publish-cases/base-from-pointer/` 下真实落盘文件。



***

## 0. 结论摘要



1. 版本对象 `versions/work-model.v<N>.json` 的物化责任在**归并阶段**（Amd03 §4 M1–M6），当前 E1-C 代码库**没有任何实现**：`kernel.ts:421-422` 明确 `mergeImplemented:false`，`kernel.ts:427-430` 只写非版本化的 `work-model.json`，且无 `versions/` 目录写入点。

2. 因此 `markVersionOrphans` 的输入对象在真实数据链上**不存在**；它的安全阻断是正确的，但它不是 "链已接通"。

3. 实现侧指针字段与冻结合同存在**多处硬缺口**（`kind`、`inputSha256`、`workModelRef/workModelSha` 全缺；`snapshotRef` 类型不同；`publishEpoch` 被 `epoch` 顶替），而 `S3 intent` 的 `kind='work-model'` 也不是合同枚举值。

4. 本轮不授权修改 S5；先裁定下面的字段语义与兼容规则，再动发布入口。



***

## 1. 归并阶段最终由哪个模块物化 `work-model.v<N>.json`

### 合同要求（唯一权威顺序）

Amd03 §4「归并版本事务顺序」：



```
M1 锁外计算归并，输入必须等于 pointer.snapshotRef（kind=extraction）
M2 持 ctrl.lock：V1/V2/V3 通过；分配 N：
     N = max(现有 v*.json, versions/.alloc/*.intent 的最大编号) + 1
     写 versions/.alloc/v<N>.intent {runId, inputSha, baseSeq}  (O_EXCL)
M3 锁外写 work-model.v<N>.tmp → fsync(file) → rename v<N>.json → fsync(versions dir)
M4 重取 ctrl.lock：复核 guard、pointer.seq == baseSeq、inputSha 未变
     若变化 → 标记 v<N> 为 orphan（v<N>.orphan.json），放弃发布，不消耗指针 seq
M5 走 §2.2 的 S3–S7，kind=merged，workModelRef=v<N>，workModelSha=实际文件 SHA
M6 blocked：不分配 N、不写版本文件、不写 intent，只写 merge/diagnostic.json
```

责任划分（据此可确定）：**归并 / 物化模块**负责 M1–M3（计算 + 写版本文件 + 双 fsync + 交付真实 SHA）；**发布入口**负责 M5（接收 `workModelRef/Sha`，V1–V6 校验，S3 固定身份，S5 提交）；**恢复路径**负责 R4–R6（按指针身份判 live/orphan）。

### 代码现状（缺口证据）



| 位置                                               | 事实                                                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `server/director/kernel.ts:421-422`              | `mergeImplemented: false`，注释写明 "跨片归并属 E1-C，本轮未实现；此处只保存逐片原始结论"                                                            |
| `server/director/kernel.ts:427-430`              | 产物写入 `<artifactDir>/work-model.json`（`tmp → rename`），**无 file fsync、无 dir fsync、非&#x20;**`versions/`**、不分配 N、不计算对外 SHA** |
| 全库 `grep 'work-model.v' server/**/*.ts`          | 仅有 `ownership.ts` 的 R4–R6 读取与注释，**零写入点**                                                                                 |
| `server/director/ownership.ts:310`、`Amd06 WM-01` | `work-model.v*.tmp` 被明确排除在 max 与判定之外 → 说明合同预期 "版本文件由他处写入，sweep 不处理"                                                      |

**裁定输入**：物化模块目前不存在；R4–R6 的输入只能来自未来 B-03 / 归并实现或测试构造。



***

## 2. 版本文件是否不可变，写入与 SHA 验证时机

合同侧的硬约束（可直接引用）：



| 约束                                                      | 出处                                                                               |
| ------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 版本文件必须 file fsync + dir fsync，且**在指针提交之前**              | Amd03 §2.1 表（`versions/work-model.v<N>.json`：" 是 / 是（versions 目录） / 指针提交**之前**"） |
| 指针是**唯一可见性开关**，版本先落盘、后提交                                | Amd03 §4 结论句                                                                     |
| N 只增、不复用；孤儿版本永不被指针引用、永不删除                               | Amd03 §4 规则；Amd04 §3.2 R6                                                        |
| 身份字段进入 intent 后不可变（`workModelRef/workModelSha` 在不可变清单内） | Amd06 §4.2；Amd07 §4 同款                                                           |
| 恢复不得重新分配版本号，必须沿用 `intent.workModelRef/workModelSha`     | Amd06 §4.3 第 3 条                                                                 |

代码现状：R4–R6 只**读**版本文件（`ownership.ts:752-762` 逐个 `JSON.parse` + 全文件 SHA），写的是旁路 `<N>.orphan.json`（`ownership.ts:790-800`），从不删除或改写版本本体 —— 这部分与 "不可变 / 保留" 一致；但 "写入时机 + 双 fsync + SHA 登记" 这一半没有任何实现，属于物化模块的空缺，不是 R4–R6 的问题。

**SHA 验证时机（合同口径，供未来实现对齐）**：



1. 物化完成时计算一次（M3 结束）→ 作为 `workModelSha` 交付；

2. 发布入口在 S3 之前复核：文件存在 + SHA 相等（不等即拒，不进入 S3）；

3. S5 前锁内复核 `workModelRef` 仍指向同一文件、SHA 未变（Amd07 §2 复核项）；

4. 恢复期每次扫描重新按需计算（R5/R6 判 live）—— 即当前 `ownership.ts:775-776` 的做法。



***

## 3. 发布入口如何接收版本身份

### 现状

`publish.ts:316-326`：



```
PublishOptions = { root, run, guard, identity, baseSeq, inputSha256, payload, faults?, hooks? }
```



* **没有** `workModelRef / workModelSha`，也没有 `kind` 入参；

* `publish.ts:467` 将 `kind` 硬编码为 `'work-model'`；

* `inputSha256` 只用于 S1 快照内记录与 V? 校验，与 "版本文件身份" 无关。

### 建议接口（设计，不实现）

发布入口接收**已物化的版本身份**，并在 S3 之前完成五项验证（顺序即失败顺序）：



1. `exists`：`versions/<ref>` 存在；

2. `resolves`：`ref` 唯一解析到 `versions/` 内单个文件，文件名严格 `work-model.v<N>.json`；

3. `shaMatches`：`sha256(file) === workModelSha`；

4. `bindsCurrentMerge`：该版本由本次归并产生（Amd03 M2 的 `.alloc/v<N>.intent` 记录 `{runId, inputSha, baseSeq}` 必须与当前事务一致）；

5. `freeze`：写入 S3 intent 后不可变（Amd06 §4.2），恢复只读不重算。

禁止项（与既有裁定一致）：不得由 `seq` 拼出 `work-model.v<seq>.json`；不得用 `snapshotRef/Sha` 顶替；不得在 S5 补写身份（身份必须在 S3 已固定）。



***

## 4. 指针字段逐项差异（四份冻结合同 vs 实现）

真实指针样例（`publish-cases/base-from-pointer/current_run.json`）：



```
{"schema":"pointer/v1","seq":5,"epoch":1,"runId":"run-pub","baseSeq":4,
 "snapshotRef":"publish/5.snapshot.json","snapshotSha":"a05db9ca…","createdAt":"2026-12-11T05:57:17.488Z"}
```



| 字段                              | 合同侧                                              | 代价 / 语义               | 实现侧               | 状态                                                  |
| ------------------------------- | ------------------------------------------------ | --------------------- | ----------------- | --------------------------------------------------- |
| `seq`                           | Amd03 §3 表                                       | 发布序号                  | 有                 | 一致                                                  |
| `publishEpoch`                  | Amd03 §3 表（必需）                                   | 指针代次，规则 `≤ run.epoch` | **无**，写的是 `epoch` | **命名 + 语义缺口**，`epoch === publishEpoch` 未被证明         |
| `runId`                         | Amd03 §3 表                                       | 归属 run                | 有                 | 一致                                                  |
| `kind`                          | Amd03 §3 表（必需，`extraction`/`merged`）             | 发布类型，决定快照 / 版本语义      | **无**             | **硬缺口**                                             |
| `snapshotRef`                   | Amd03 §3 表；Amd02 §2 `pointer.snapshotRef.sha256` | 输入快照**对象**（含 sha256）  | 字符串路径             | **类型缺口**（合同按对象访问 `.sha256`）                         |
| `snapshotSha256`                | Amd02 §2 候选 payload                              | 快照文件 SHA              | 写作 `snapshotSha`  | 命名差，值语义一致                                           |
| `inputSha256`                   | Amd03 §3 表（必需）；规则 "必须等于快照实际 SHA"                 | 输入内容摘要                | **无**             | **硬缺口 + 语义待裁**（Amd02 又把它当 "归并输入哈希"，与 "快照 SHA" 存在两义） |
| `workModelRef`                  | Amd03 表可选；Amd03 §4 M5 对 `kind=merged` 必填         | 版本文件名                 | **无**             | **缺口**（当前实现无版本对象，属 "无源" 而非 "漏写"）                    |
| `workModelSha`                  | Amd06 §4.2 身份证明                                  | 版本文件 SHA              | **无**             | 同上                                                  |
| `baseSeq`                       | Amd02 §2 候选 payload；Amd05 §1.3                   | 事务基准                  | 有                 | 一致                                                  |
| `holderId/pid/pidStartTime/gen` | Amd02 §2 候选 payload                              | 归属凭据                  | **无**             | 待裁（Amd03 指针表未列，Amd02 列为候选字段）                        |
| `mergeRunId?`                   | Amd02 §2 可选                                      | 归并来源                  | 无                 | 未实现的可选字段                                            |
| `createdAt`                     | Amd02 §2                                         | 创建时刻                  | 有                 | 一致                                                  |
| `schema`                        | **合同未定义**                                        | —                     | `pointer/v1`      | 实现自造字段，需在裁定中确认合法性                                   |

`intent` 侧对照（Amd03 §2.2 S3 结构 vs `publish.ts:453-478`）：



* 合同：`{seq, candidatePath, candidateSha, snapshotSha, runId, epoch, kind, workModelRef?, state:'pending'}`；

* 实现：以上字段都有（`epoch`、`snapshotSha` 与 Amd03/05/06/07 命名一致），**唯独缺&#x20;**`workModelRef?`，且 `kind` 取了合同外的值 `'work-model'`。

**命名分裂需注意**：Amd02 用 `publishEpoch`/`snapshotSha256`，Amd03 起 intent 用 `epoch`/`snapshotSha`，但 Amd03 的**指针表**仍写 `publishEpoch`。这不是实现单方面偏差，而是修订之间的命名不一致，必须由你裁定统一口径后才可动 S5。



***

## 5. 历史指针兼容读取规则（建议冻结口径）

定义（只读规则，不改代码）：



1. **可读判定**：`JSON.parse` 成功、`schema === 'pointer/v1'`、`seq` 为非负整数 → 可读；其余字段**缺失不等于损坏**。

2. **缺&#x20;**`kind`：视为 legacy 指针，恢复只走 `P/B/S/Q` 与 SHA 链判定，不推断发布类型；R4–R6 一律 `BLOCKED`，零动作。

3. **缺&#x20;**`inputSha256`**&#x20;/&#x20;**`workModelRef`**&#x20;/&#x20;**`workModelSha`：同上，视为 "身份不可证"，不得据此标记 orphan，不得据此判 live。

4. **禁止补写**：不得给旧指针补字段、不得改写旧指针任何字节（否则破坏 `pointerSha` 链与历史审计）。

5. **新旧共存**：新指针含 `kind` 与身份字段时按合同判定；扫描到新旧混合的 intent 链时，链证明仍以 `pointerSha` 为锚（现行 `chainProven` 已如此）。

6. **不得把缺失当 "extraction"**：`kind` 缺失不能默认成 `extraction`，否则等于替历史指针做类型推断。



***

## 6. 普通快照发布与 merged 版本发布的区分



| 维度    | extraction（快照发布）              | merged（版本发布）                                                                       |
| ----- | ----------------------------- | ---------------------------------------------------------------------------------- |
| 输入    | 本次处理的输入内容（S1 快照）              | 归并结果（M1 计算）                                                                        |
| 前置条件  | 指针可不存在（首发布）                   | Amd02 V4：`pointer.kind='extraction'` 且 `pointer.snapshotRef.sha256 == inputSha256` |
| 版本号   | 不分配 N                         | M2 分配 N（`max(v*.json, .alloc/*.intent)+1`）                                         |
| 产物    | `publish/<seq>.snapshot.json` | `versions/work-model.v<N>.json`（双 fsync，先于指针）                                      |
| 指针身份  | `snapshotRef + snapshotSha`   | 追加 `workModelRef + workModelSha`                                                   |
| R4–R6 | **不适用**（无版本对象）                | 适用（判 live /orphan）                                                                 |
| 提交点   | S5 rename + fsync(dir)        | 同（`kind=merged`，其余不变）                                                              |

**当前实现的错位**：`kind='work-model'` 既不是 `extraction` 也不是 `merged`；它只写快照引用，却被 R4–R6 当作 "可能引用版本" 的对象来判 —— 这就是 "两条链没接上" 的准确表述。

矩阵含义澄清：76 项里 OR-01/OR-03 等通过，是因为测试**自行构造**了 `versions/work-model.v<N>.json`；它们证明判定逻辑正确，不证明 merged 链在生产上闭合。



***

## 7. 需你裁定的开放项（未裁定前不动代码）



1. 指针字段统一口径：`publishEpoch` vs `epoch`、`snapshotRef` 对象 vs 字符串、`snapshotSha256` vs `snapshotSha`。

2. `inputSha256` 的语义：Amd02 的 "归并输入哈希" 与 Amd03 规则 5 的 "等于快照实际 SHA" 是否同一值。

3. `kind` 枚举是否就是 `extraction` / `merged`，`work-model` 是否作废。

4. `holderId/pid/gen/mergeRunId` 是否属于指针必需字段（Amd02 与 Amd03 表不一致）。

5. 物化模块归属：归并器（B-03）内实现 M1–M3，还是先做独立 `materializeVersion` 由发布入口调用。

6. 旧指针兼容规则是否采纳第 5 节六条。



***

## 8. 本轮动作边界（自证）



* 未修改任何 `.ts`、未修改任何合同 md、未新增 Amendment、未跑测试、未写正式剧库。

* 未执行任何 Git 写操作。

* 本报告为唯一新增文件。