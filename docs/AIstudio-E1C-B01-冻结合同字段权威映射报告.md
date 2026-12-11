# E1-C · B-01 冻结合同字段权威映射（只读裁定报告）

日期：2026-12-11（v2）｜性质：只读，不是 Amendment；不改代码/测试/四份合同/剧库，不执行 Git 写，不启动 B-03。
核查对象：`docs/stage4-e1c/` 全部 34 份文档；对照实现：`server/director/{publish,ownership,kernel}.ts`。

> v2 修订：对 v1 的引用逐条回原文复核（见 §0.2），据此**收窄**了 `inputSha256` 的冲突判定（原判"三义互斥"，实为**两个载体同名**，其中指针侧的语义是可确定的），并补齐 `snapshotRef` 等值链。其余结论未变。

---

## 0.1 文档身份与效力链

效力链原文（`E1C-12 v5:3`）：**内容效力 Amd07 > Amd06 > Amd05 > Amd04 > Amd03 > Amd02 > Amd01**；图 `E1C-12 v5` 自身高于 v4…v1。

| 编号 | 文件 | 依据 |
| - | - | - |
| Amd01 | `E1C-08-最终评审与决策冻结.md` | `E1C-12 v1:3`「本图 > E1C-11（Amd02）> E1C-08（Amd01）」 |
| Amd02 | `E1C-11-Amendment-02-最终安全修订.md` | 文件自名 |
| Amd03 | `E1C-13-Amendment-03-持久化与事务收尾.md` | 文件自名 |
| Amd04 | `E1C-14-Amendment-04-版本分配与崩溃恢复收口.md` | 文件自名 |
| Amd05 | `E1C-15-Amendment-05-发布基准序号与临时文件生命周期.md` | 文件自名 |
| Amd06 | `E1C-16-Amendment-06-临时分配文件身份与隔离边界收尾.md` | 文件自名 |
| Amd07 | `E1C-17-Amendment-07-残缺分配身份与提交后恢复边界.md` | 文件自名 |
| 图 | `E1C-12-状态机与发布协议最终图-v5.md` | 引用名 E1C-12 v5 |
| 计划/矩阵 | `E1C-09 v6`、`E1C-10 v6` | 不在 Amd 链内 |

取权威的规则：按 Amd07→Amd01 逐层读，取"最后一次明文定义"；后修订未覆盖的字段保留前值；后修订显式替代的按替代处理。

## 0.2 复核记录（本轮逐条回读，非转述）

| 引用位置 | 实读结果 |
| - | - |
| `Amd05:63-86` | `§1.2 PublishIntent 类型（Amd05 版，冻结）` 完整字段块，含 `kind: 'extraction' \| 'merged'`（:79）、`workModelRef?: string // 仅 kind=merged：文件名（不含目录）`（:80） |
| `Amd05:93-99` | `baseSeq` 必填、哨兵 0；`seq ≥ baseSeq+1`（非 `==`）；`overtaken` 与 `superseded` 分义 |
| `Amd03:100` | 指针权威表：`seq, publishEpoch, runId, kind, snapshotRef, workModelRef?, inputSha256` |
| `Amd03:119` | 规则 5：`pointer.publishEpoch ≤ run.json.epoch`；`pointer.inputSha256` 必须等于快照实际 SHA |
| `Amd03:157/167` | `coverageIdentity = sha256(runId‖planHash‖inputSha256)`；`inputSha256`（analysis.json）变化 → 整 run stale |
| `Amd02:85-87` | 候选 payload 十六字段（见 §1.3） |
| `Amd02:98-102` | V4：`publishEpoch ≤ run.epoch`；`kind=merged` 时断言 `pointer.kind='extraction'` 且 `pointer.snapshotRef.sha256 == inputSha256`；V5：`snapshotSha256 == epoch 目录内快照文件实际 SHA` |
| `E1C-12 v1:133/138/155` | 指针 `{seq, publishEpoch, runId, kind, snapshotRef}`；`publishEpoch > run.epoch → inconsistent_pointer`；merged 指针 `inputSha=快照 sha, mergeRunId` |
| `E1C-12 v5:206-207/246-249` | 不可变 12 字段 + 可变 3 字段；读路径按 `publishEpoch` 三段 + `kind` 两分支 |
| `E1C-01 v1.1:84/101/118` | 快照 `epochs/<epoch>/snapshot.json`；指针 `{seq:7, epoch:2, runId, snapshotRef}`；`pointer.epoch` 必须等于 `run.json.epoch` |
| `Amd06:282/287-296` | 不可变清单同一 12 字段；§4.3 五禁止（不重算 seq、不重分配版本号、沿用 `intent.workModelRef/Sha`） |
| `Amd07:220-222/352-356/372` | J3–J9 判定表；恢复重跑 V1–V6 的条件；不可变清单复述 |
| `Amd04:88-92` | R5/R6：`pointer.workModelRef` 指向且 SHA 匹配 → live |
| `E1C-09 v6:58-62` | `PublishIntent` 含 `hostId, pid, pidStartTime`；`AllocIntent` 为 `alloc/v2` |

---

## 1. 最终字段权威表

记号：`必须`／`可选`／`条件必须`（特定 `kind` 下必须）／`未定义`（合同无明文）。

### 1.1 指针 `current_run.json`

| 字段 | 首次定义 | 后续修改 | 最终有效定义 | 冲突 | 可否由现有修订解决 |
| - | - | - | - | - | - |
| `seq` | `E1C-01:101` | `Amd03:100` 授权表 | 发布序号，只增不退；指针存在时 `≥1`（`Amd05:93`） | 无 | 已解决 |
| `publishEpoch` | `E1C-01:101/118`（名 `epoch`，要求 **== `run.json.epoch`**） | `E1C-12 v1:133` 改名 `publishEpoch` 并改 **≤**；`E1C-12 v5:246-249` 三段判定 | `publishEpoch` 拼写以合同为准：`publishEpoch`，`≤ run.json.epoch` | 与 intent `epoch` 是否同值无明文（Amd02 曾并列同放） | 名/比较式已解决；**值等价 → BLOCKED-1** |
| `runId` | `E1C-01:101` | `Amd03:100` | 归属 run | 无 | 已解决 |
| `kind` | `E1C-03:123`（列出未枚举） | `E1C-12 v1:133`；`Amd05:79` 显式枚举 | **仅** `'extraction' \| 'merged'` | 实现写 `'work-model'`（`publish.ts:50/467`） | 已解决（枚举唯一）；实现违规见 §5 |
| `snapshotRef` | `E1C-01:101`（列名，无类型） | `Amd02:99`、`E1C-08 A-09`、`E1C-12 v1:155` 均以 `.sha256` 访问 | **含 `sha256` 的对象**；内部字段集**从未定义** | 无类型定义 | **BLOCKED-2**（内部结构） |
| `snapshotSha` | `Amd02:86`（名 `snapshotSha256`） | `Amd03:65` / `Amd05:75` / `Amd06:282` / `Amd07:372` 统一 `snapshotSha` | 快照文件内容 SHA-256 | 与 `snapshotSha256` 并存；`Amd03:100` 表**未列** | 命名已收敛（C3）；表是否枚举 → BLOCKED-4 |
| `inputSha256` | `E1C-12 v1:155`（`inputSha=快照 sha`） | `Amd02:86/99`（候选字段；V4 断言 `snapshotRef.sha256 == inputSha256`）；`Amd03:100/119`（指针字段，=快照实际 SHA） | **指针载体：= 快照文件内容 SHA**（与 `snapshotSha`、`snapshotRef.sha256` 同值） | 与 `run/coverage` 载体的同名值（=analysis.json，`Amd03:167`）不同义，合同未声明二者必须相等或互不相干 | **载体歧义 → BLOCKED-3**（已收窄：指针侧可确定，跨载体关系未定） |
| `workModelRef` | `Amd03 §4 M5:136`（merged 时 `=v<N>`） | `Amd05:80` 可选 +「文件名（不含目录）」；`Amd06:282`、`Amd07:372` 不可变 | 可选；merged 条件必须；**纯文件名** | `ownership.ts:770-773` 接受 `versions/` 前缀（宽于合同） | 已解决（Amd05 明文） |
| `workModelSha` | `Amd03 §4 M5`（实际文件 SHA） | `Amd06 §4.3-3:294`（恢复沿用不得重算） | 版本文件内容 SHA-256；merged 条件必须 | 实现缺失 | 已解决 |
| `baseSeq` | `Amd02:86` 候选 | `Amd05:113`（候选必等于 intent） | 候选+intent 必须；指针随字节带入 | `Amd03:100` 表未列 | BLOCKED-4 |
| `holderId`/`pid`/`pidStartTime` | `Amd02:85` 候选 | `Amd03:99-103` 权威位置改到 `run.json`/`owner.lock`/`ctrl.lock`/Guard；`Amd05:78` intent 仅 `holderId` | 不进指针（`Amd03:100` 表不含） | 与"候选字节=指针"直接矛盾 | **BLOCKED-4** |
| `gen` | `Amd02:85` 候选 | `Amd03:105`「gen 不属于 Guard，只属 ctrl.lock 临界区」 | 只在锁文件 | Amd02 候选含 gen | **可由 Amd03 §3 解决**：gen 不进指针/intent |
| `mergeRunId` | `E1C-12 v1:155`（merged 指针带） | `Amd02:87` 可选；`Amd03 §4:147` 改用 `superseded/supersededBy`，未声明删除 | 未再出现在任何冻结结构 | 现役性无裁定 | **BLOCKED-5** |
| `schema` | 无 | 无 | **合同从未定义指针 schema**（全库无 `pointer/v1`） | 实现自造（`publish.ts:31/363`） | **BLOCKED-6** |
| `createdAt` | `Amd02:85` 候选 | `Amd03` 表未列 | 随候选带入 | 同 BLOCKED-4 | 并入 BLOCKED-4 |

### 1.2 `PublishIntent`（`publish/intents/<seq>.json`，`Amd05:115`）

权威：`Amd05 §1.2:68-86`（"Amd05 版，冻结"）——`schema:'publish-intent/v1'`、`seq`（`=max(S3 时 publishSeq, baseSeq)+1`）、`baseSeq`（必填，哨兵 0）、`candidatePath`、`candidateSha`、`snapshotSha`、`runId`、`epoch`（"创建该 intent 的所有者 epoch"）、`holderId`、`kind`（两值）、`workModelRef?`、`workModelSha?`、`state`（`pending|committed|lost_candidate|overtaken`）、`pointerSha?`（committed 必写）、`createdAt`、`updatedAt`。

| 字段 | 结论 |
| - | - |
| `epoch` | = 创建者 epoch，`≤ run.epoch`（`Amd05` 全文未再改）；与指针 `publishEpoch` 关系无明文 → BLOCKED-1 |
| `holderId` | 必须（Amd05 冻结版）；`E1C-09 v6:59` 另含 `hostId/pid/pidStartTime` → **BLOCKED-7**（字段集不一致） |
| `state` | 四值，`overtaken` 取代 `superseded`（Amd05:97） |
| 不可变 | `Amd06:282` = `Amd07:372`：`seq/baseSeq/candidatePath/candidateSha/snapshotSha/runId/epoch/holderId/kind/workModelRef/workModelSha/createdAt`；可变仅 `state/pointerSha/updatedAt` |

### 1.3 候选 `publish/candidates/...`

- 命名：`<baseSeq+1>.<runId>.e<epoch>[.<attempt>].json`（`Amd05:72/114`，"文件名编码基准，不编码最终序号"）。
- 内容（`Amd02:85-87` 十六字段）：`runId, epoch, holderId, pid, pidStartTime, gen, baseSeq, publishEpoch, kind, snapshotRef, snapshotSha256, workModelRef?, mergeRunId?, inputSha256, createdAt`。
- 校验：`payload.baseSeq == intent.baseSeq`（`Amd05:113`）；文件名以 `<baseSeq+1>.` 开头（`:114`）；`candidateSha256` 重算一致、`snapshotSha256 == 快照实际 SHA`（`Amd02:101`）。

---

## 2. 冲突与修订解决依据

| 编号 | 冲突 | 依据 | 状态 |
| - | - | - | - |
| C1 | 指针 `epoch`（`== run.epoch`）vs `publishEpoch`（`≤ run.epoch`） | `E1C-12 v1:133/138`、`v5:246-249`、`Amd03:119` | 已解决：名 `publishEpoch`，关系改 `≤` |
| C2 | 指针 `publishEpoch` vs intent `epoch` 是否同值 | `Amd05:77`（intent epoch=创建者 epoch）；`Amd02:85-86` 二者并列；无断言 | **BLOCKED-1** |
| C3 | `snapshotSha256` vs `snapshotSha` | `Amd02:86`→`Amd03:65`→`Amd05:75`→`Amd06:282`→`Amd07:372` 同位置同名化 | 已解决 |
| C4 | 四 SHA 名的关系（Q3） | `Amd02:99`（`snapshotRef.sha256 == inputSha256`）＋`Amd02:101`（`snapshotSha256 == 快照实际 SHA`）＋`Amd03:119`（`pointer.inputSha256 == 快照实际 SHA`）＋`E1C-12 v1:155`（`inputSha=快照 sha`） | **已解决（extraction 链）**：`snapshotRef.sha256 = inputSha256 = snapshotSha = sha256(快照字节)`；merged 时 `snapshotRef` 指**源 extraction 快照**，其 sha 即 merged 的 `inputSha256` |
| C5 | `inputSha256` 语义（Q4） | 指针载体＝快照 SHA（上）；`run/coverage` 载体＝analysis.json（`Amd03:157/167`、`v5:24`） | **收窄为 BLOCKED-3**：指针侧可确定，跨载体等式无明文；不得让实现自行"统一" |
| C6 | 指针字段集：`Amd03:100` 表 vs 候选必然带入的 `baseSeq/snapshotSha/createdAt/holderId/pid/gen` | 指针=candidate 字节（Amd07 §2.5 以 `pointer SHA == candidateSha` 作提交证据） | **BLOCKED-4** |
| C7 | `kind` 枚举 | `Amd05:79` | 已解决：`extraction`\|`merged`；`work-model` 非法 |
| C8 | `workModelRef` 形态 | `Amd05:80` | 已解决：纯文件名 |
| C9 | `gen` 位置 | `Amd03:105` | 已解决：不进 Guard/指针 |
| C10 | `mergeRunId` 现役性 | `Amd02:87` vs `Amd03 §4:147` | **BLOCKED-5** |
| C11 | 指针 `schema` | 全库无定义 | **BLOCKED-6** |
| C12 | intent 字段集：`Amd05:68-86` vs `E1C-09 v6:58-62` | 前者在效力链内、后者是计划 | **BLOCKED-7** |
| C13 | 快照路径 | `E1C-01:48/84`（data plane）+`Amd03:45` 表 vs 实现 `publish/<seq>.snapshot.json` | **BLOCKED-8** |

---

## 3. S1–S5 数据结构映射

| 阶段 | 对象 | 合同 | 实现（行号） | 关系 |
| - | - | - | - | - |
| S1 | 快照 | `runs/<runId>/epochs/<epoch>/snapshot.json`，`file fsync + dir fsync`，锁外（`Amd03:45`、`E1C-01:84`） | `snapshotPath(root, seq)`→`publish/<seq>.snapshot.json`（`:183/350`），`writeAtomic`（`:200`）；内容 `{schema:'snapshot/v1', seq, baseSeq, runId, epoch, inputSha256, payload, createdAt}`（`:340-346`） | **路径偏离 BLOCKED-8**；快照内容结构合同未定义（非冻结对象） |
| S2 | 候选 | 命名 `<baseSeq+1>.<runId>.e<epoch>[.<attempt>].json`；payload=Amd02 十六字段；`fsync(file)→rename→fsync(dir)` | `candidateNameFor`（`:160`）；payload=`PointerDoc`（`:362-370`）；`writeAtomic`（`:376` 段） | **候选 = 未来指针，零转换** |
| S3 | intent | `Amd05 §1.2`；`seq=max(Q0,B)+1`；写后 `fsync→rename→fsync(dir)` | `computeSeq`（`:308`，S1 前算）；写 intent（`:455-472`） | 见下字段表 |
| S4 | 序号 | `run.json.publishSeq=seq` | `writeRunStateAtomic`（`:484` 段） | 一致 |
| S5 | 指针 | `rename(candidate→current_run.json)+fsync(pointer dir)`＝唯一提交点 | `commitCandidateToPointer`（`:254-276`）用 `<seq>.commit.tmp` **副本**提交，不消耗候选 | **字节同一**（Amd07 §2.5 亦以 `pointer SHA == candidateSha` 作判据） |

字段级继承/复制/转换（合同推导）：

| 字段 | S2 候选 | S3 intent | S5 指针 | 规则 |
| - | - | - | - | - |
| `seq` | 有（Amd02） | 有（重算） | 随字节 | intent 与候选须一致 |
| `baseSeq` | 必须 | 必须 | 随字节 | 必须相等（`Amd05:113`） |
| `candidatePath/Sha` | 由外部计算 | **复制** | 不出现 | intent 引用候选 |
| `snapshotSha256`→`snapshotSha` | 有 | **改名复制** | 随字节 | 同值 |
| `snapshotRef` | 对象 | **降维**为 `snapshotSha` | 保留对象 | 唯一的转换点 |
| `epoch`/`publishEpoch` | 并存 | `epoch` | `publishEpoch` | **无转换规则 → BLOCKED-1** |
| `kind` | 有 | 有 | 随字节 | 三处同值 |
| `workModelRef/Sha` | merged 必有 | 复制（不可变） | 随字节 | 恢复只读 |
| `inputSha256` | 有（=快照 SHA） | **不进入 intent**（`Amd05:68-86` 无此字段） | 随字节 | 载体切换，无法则 → BLOCKED-3 |
| `state/pointerSha/updatedAt` | 无 | intent 独有 | 无 | S6 回写 |
| `holderId/pid/pidStartTime/gen` | 有 | 仅 `holderId`（Amd05） | 表未列 | **无继承规则 → BLOCKED-4/7** |

---

## 4. 历史兼容规则（只读口径）

1. **缺字段≠损坏**：仅当合同写明"必须"且该字段参与当前判定时才影响结论；否则缺失＝"不可判定"，不是 `INTENT_CORRUPT`/`CANDIDATE_CORRUPT`。
2. **不推断发布类型**：`kind` 缺失不得默认 `extraction`；依赖 `kind` 的语义停手。
3. **不推断版本身份**：`workModelRef/Sha` 缺失即身份不可证 → R4–R6 零动作（现行 `ownership.ts:767`）。
4. **不改写历史**：不补字段、不重排键序、不动字节（会断 `pointerSha` 链与审计）。
5. **旧 intent 字段集两种**：`E1C-09 v6` 的 `hostId/pid/pidStartTime` 与之并存过，读取按"存在即接受"，不可变校验只对合同列出的 12 字段生效；多出字段不构成损坏。
6. **候选**：`snapshotSha256`/`snapshotSha` 两种写法按等值；命名按 `<baseSeq+1>.` 判定；不得因 `seq ≠ baseSeq+1` 判错。
7. **`epoch` 缺省**：无 `publishEpoch` 的指针按"代次不可判"，不得据此判 `inconsistent_pointer`。
8. **legacy**：`pointer` 不存在＝legacy（`E1C-12 v5:249`、`Amd02 A-12`：无指纹标 `freshness:'unknown'`，不得判 `fresh`）。

---

## 5. 当前代码差异（逐点行号）

| # | 位置 | 实现事实 | 合同 | 判定 |
| - | - | - | - | - |
| D1 | `publish.ts:31, 60, 363` | `POINTER_SCHEMA='pointer/v1'` | 无定义 | 合同外字段（BLOCKED-6） |
| D2 | `publish.ts:60-66` | 指针 `{schema,seq,epoch,runId,baseSeq,snapshotRef:string,snapshotSha}` | `{seq,publishEpoch,runId,kind,snapshotRef:object,workModelRef?,inputSha256}` | 名不符 + 缺 `kind/inputSha256/workModelRef(Sha)` + `snapshotRef` 类型不符 |
| D3 | `publish.ts:50, 467` | `kind:'work-model'` | `extraction`\|`merged` | 违规（C7） |
| D4 | `publish.ts:38-50` / `:455-472` | intent 含 `hostId`（`:47/464`）、`pid/pidStartTime`，`kind='work-model'` | Amd05 §1.2 | 超集 + 枚举错（BLOCKED-7） |
| D5 | `publish.ts:183, 350` | 快照 `publish/<seq>.snapshot.json` | `runs/<runId>/epochs/<epoch>/snapshot.json` | 路径偏离（BLOCKED-8） |
| D6 | `publish.ts:346` | 快照内容 `inputSha256 = options.inputSha256`（调用方传入） | 合同未定义快照内部结构；指针侧 `inputSha256` 应=快照 SHA | 语义错位（BLOCKED-3 的实际风险点） |
| D7 | `publish.ts:278-289` | `readPointer` 只 `JSON.parse` + 计 SHA | `Amd03 §3`/`Amd05:222` 读路径校验（`publishEpoch` 三段 + `kind` 分支） | 未实现 |
| D8 | `publish.ts:425, 685` | 只用 `pointer.doc.seq` | 还需 `publishEpoch ≤ run.epoch`、`kind` 分支 | 同 D7 |
| D9 | `ownership.ts:770-773` | 接受 `versions/` 前缀 ref | `Amd05:80` 纯文件名 | 宽于合同 |
| D10 | `ownership.ts:855-864` | `probePublishState` 读 `seq/schema/workModelRef/workModelSha`，不校验 epoch/kind | 同上 | 同 D7 |
| D11 | `kernel.ts:421-422, 427-430` | `mergeImplemented:false`；只写非版本化 `work-model.json`（tmp→rename，无 fsync） | `Amd03 §4 M1–M6` 版本物化 | 生产端缺失（已知） |

已对齐：`seq`、`baseSeq`、`runId`、`candidatePath/Sha`、`snapshotSha`（命名）、`state`、`pointerSha`、`createdAt/updatedAt`、候选命名"不承载最终序号"、S5 提交点与 fsync 序列、`computeSeq` 的 `max(Q0,B)+1`、`.commit.tmp` 副本提交（使 `pointer SHA == candidateSha` 成立）。

---

## 6. 仍无法由冻结合同解决的问题（BLOCKED）

| 编号 | 问题 | 为何无法解决 |
| - | - | - |
| BLOCKED-1 | `publishEpoch` ↔ `epoch` 值关系 | 无条文断言相等；Amd02 曾并列同放，说明"不同值"亦合法；`≤ run.epoch` 只分别约束二者与 run.epoch |
| BLOCKED-2 | `snapshotRef` 内部字段集/类型 | 仅 `.sha256` 一处访问证据；`{ref,sha256}` 与 `{runId,epoch,path,sha256}` 均可满足现有条文 |
| BLOCKED-3 | `inputSha256` 跨载体关系 | 指针侧＝快照 SHA 已可确定（C4）；但 `run/coverage` 侧同名＝analysis.json，合同未声明二者相等、也未声明是两个不同字段；实现已把"运行输入"塞进快照内容 `inputSha256`（`publish.ts:346`），正好踩在缺口上 |
| BLOCKED-4 | `Amd03:100` 表是"最小必需集"还是"完整枚举" | 指针=candidate 字节，候选必含 `baseSeq/snapshotSha/createdAt` 及可选的 `holderId/pid/gen`，字节同一即必然出现在指针里，表却未列 |
| BLOCKED-5 | `mergeRunId` 现役性 | 仅 `E1C-12 v1:155` 与 `Amd02:87`；Amd03 起以 `superseded/supersededBy` 表同义，未声明删除 |
| BLOCKED-6 | 指针 `schema` | 合同从未定义；实现已写入 `pointer/v1` 并成为历史数据 |
| BLOCKED-7 | intent 字段集 `Amd05` vs `E1C-09 v6` | 两者都是冻结件；缺"计划文档能否扩冻结类型"的裁定 |
| BLOCKED-8 | 快照落盘路径 | 三处合同均为 `runs/<runId>/epochs/<epoch>/snapshot.json`；后修订未改；实现为 `publish/<seq>.snapshot.json`，改动会牵动 `snapshotRef` 语义与历史数据 |

裁定前不得由实现自行择一解释；尤其：不得用 `seq` 推身份、不得以 `snapshotRef/Sha` 代 `workModelRef/Sha`、不得把缺字段当损坏、不得为对齐枚举而改写历史 intent 的 `kind`。

---

## 7. 本轮边界

只读核查与撰写；未改代码/测试/四份合同/剧库；未跑测试；未执行 Git 写；未启动 B-03；未覆盖既有证据。HEAD 仍 `e3fbc08`，工作区 19 条，剧库 0 命中，合同 SHA 未变。本文件为唯一新增。
