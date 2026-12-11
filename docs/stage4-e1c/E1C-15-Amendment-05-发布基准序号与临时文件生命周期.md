# E1-C Amendment 05：发布基准序号与临时文件生命周期收尾

> 效力：
> **Amd05 > Amd04 > Amd03 > Amd02 > Amd01 > v1.1 > v1**
> 。只修 Amd04 的三处细节：
>
> `baseSeq`
>
>  判据、
>
> `planHash`
>
>  编码字符集、
>
> `.alloc`
>
>  临时文件生命周期。
> 不改 E1-C 结构，不改 S-01/S-02/S-03，不改 B-01 → B-03 → B-04 → B-05 → B-02 顺序。
> 本轮仅写文档：0 代码、0 AI 调用、0 作品写入、0 git 写操作。Amd01–Amd04 及全部历史文件保留。

## 0. 本文件解决的三件事



| # | 问题                                      | 处理                                                          | 等级 |
| - | --------------------------------------- | ----------------------------------------------------------- | -- |
| 1 | 恢复判据用 `pointer.seq == seq-1`，跳号后误拒 / 误放 | `PublishIntent` 增必填 `baseSeq`；恢复改用 `pointer.seq == baseSeq` | P0 |
| 2 | `planHash` 用 `\|` `,` `\n` 拼接，ID 无字符集约束 | 冻结 ID 字符集与镜头号规范；非法即 `PLAN_ID_ENCODING_INVALID`              | P1 |
| 3 | `v<N>.intent.tmp` 无生命周期定义               | 定义禁则、扫描、隔离、重建与 fsync 边界                                     | P1 |

判定基线：Amd04 的 A1–A6、S1–S6、R1/R2/R4–R6 与 CR-04 三分支保留；R3 的判据由 §1.4 取代，版本判活逻辑不动。本文件只做加法与定点替换，冲突处以本文件为准。

## 1. P0：发布事务必须记录 baseSeq

### 1.1 缺陷复现

Amd04 §3.2 R3 与 E1C-12 v2 §4 使用 `pointer.seq == seq-1` 判断 "本事务是否基于当前指针"：



```
pointer.seq = 6
seq = 7  → 发布失败，候选丢失 → intent 标 lost_candidate，seq 7 废弃（号已烧，不重用）
seq = 8  → 基于 pointer.seq = 6 创建的合法事务（baseSeq = 6）
seq = 8  在 S3 之后、S5 之前崩溃
```

恢复时 `pointer.seq(6) == seq(8) - 1` 不成立（差 2），按 Amd04 规则落到分支 d）"其他 → lost\_candidate，审计"。**这是一次误判**：seq 8 的候选与快照都完好，本可补提交，却被永久废弃；同时该 run 的发布序号被白白消耗，下一次发布只能跳 9。

同一判据还有反向风险：若 seq 相邻但 `baseSeq` 实际不是该值（例如候选 payload 记录的 `baseSeq` 与指针推进历史不符），`seq-1` 恰好相等会**放行一次不该发生的覆盖**。判据必须来自事务自身记录的基准，而不是序号算术。

由此必须先纠正一个前提：`seq`**&#x20;与&#x20;**`baseSeq`**&#x20;不必相邻**。序号在 S4 先被烧掉，事务失败后该号作废但不回收，所以后续事务的 `seq` 会超过 `baseSeq + 1`：



```
seq = max(S3 时刻的 run.json.publishSeq, baseSeq) + 1
gap = seq - baseSeq - 1   ← 已烧毁未发布的号数，≥ 0
```

gap = 0 时两者相邻（`lost_candidate` 从未发生过）；gap > 0 正是 Amd04 §1.2 "已确认编号不重用、序号只跳不退" 的直接结果。任何把 `seq - baseSeq == 1` 当成不变式的实现，都会在第一次 `lost_candidate` 之后永久失配。

### 1.2 PublishIntent 类型（Amd05 版，冻结）



```
PublishIntent {
  schema:        'publish-intent/v1',
  seq:           int,            // = max(S3 时 publishSeq, baseSeq) + 1，恒 ≥ baseSeq + 1
  baseSeq:       int,            // 必填。S3 时刻的 pointer.seq；指针不存在时为 0（哨兵）
  candidatePath: string,         // publish/candidates/<baseSeq+1>.<runId>.e<epoch>[.<attempt>].json
                                 // 文件名编码"基准"而非最终序号（Amd02 §2 的命名不破）
  candidateSha:  string,         // 候选文件 SHA-256，64 位小写十六进制
  snapshotSha:   string,
  runId:         string,
  epoch:         int,            // 创建该 intent 的所有者 epoch
  holderId:      string,
  kind:          'extraction' | 'merged',
  workModelRef?: string,         // 仅 kind=merged：文件名（不含目录）
  workModelSha?: string,
  state:         'pending' | 'committed' | 'lost_candidate' | 'overtaken',
  pointerSha?:   string,         // S6 时指针文件的实际 SHA；committed 必须写
  createdAt:     string,         // ISO-8601
  updatedAt:     string
}
```

新增与收紧：



1. `baseSeq` **必填**，不允许缺省、不允许 `null`。指针不存在（本 run 首次发布）时写 `0`，并以 "指针文件不存在" 为唯一等价事实；`baseSeq=0` 不得与 "指针 seq 恰好为 0" 混用 —— 指针存在时 `pointer.seq ≥ 1`，`intent.seq ≥ 2`。

2. 不变式 `seq ≥ baseSeq + 1`，且 `seq > S3 时读到的 publishSeq`；`seq < baseSeq + 1` 即 `INTENT_CORRUPT`。**不得**把 `seq == baseSeq + 1` 写成不变式 —— 跳号后它必然不成立（见 §1.1）。

3. 新增终态 `overtaken`（被后续发布覆盖）。命名避开 `superseded`—— 后者已被 "旧 merge 版本只读" 占用（Amd01 A-09），两者语义不同，不得共用一词。

4. `committed` 必须带 `pointerSha`；无 `pointerSha` 的 committed 视为未完成，按 1.4 的表重新判定。

### 1.3 S3 的写入规则（唯一取值来源）

Amd04 §2.2 的 S3 扩写为：



```
锁内  V1–V6（Amd02 §2，V3 仍断言 pointer.seq == baseSeq）
      S3' 取 baseSeq = V3 读到的 pointer.seq（同一变量，不二次读取）
          取 Q0 = V1 读到的 run.json.publishSeq（同一变量，不二次读取）
          seq := max(Q0, baseSeq) + 1                      ← 只跳不退；gap ≥ 0
          校验 seq ≥ baseSeq + 1 且 seq > Q0
          校验候选 payload.baseSeq == baseSeq               ← 与 Amd02 §2 prepare 对齐
          校验候选文件名以 "<baseSeq+1>." 开头              ← 文件名编码基准，不编码最终序号
          写 publish/intents/<seq>.json{state:'pending', baseSeq, seq, ...}
          → fsync(file) → rename → fsync(intents 目录)
      S4 run.json.publishSeq = seq → fsync(file+dir)
      S5 rename(candidate → current_run.json) → fsync(pointer dir)
      S6 重写 intent{state:'committed', pointerSha} → fsync(file+dir)
```

三条硬规则：



* **一次读、一处用**。`baseSeq` 只能在 V3 的读指针动作里取一次，`publishSeq` 只能在 V1 的读 run.json 动作里取一次，S3 直接复用。禁止 "V3 读一次、S3 再读一次"—— 两次读之间指针或序号可能被推进，会产生 "校验用旧值、落盘用新值" 的裂缝。

* **候选 payload 与 intent 的 baseSeq 必须相等**。候选由锁外 prepare 生成（Amd02 §2 已含 `baseSeq`），若两者不等，说明候选属于另一次事务或已被改写 → `CANDIDATE_CORRUPT`，不进入 S3。

* **候选名不承载最终序号**。锁外无法预知 gap，名字只编码 `baseSeq+1`（同一基准下的候选唯一）。若该位已被同名文件占用且 SHA 不同，追加 `.<attempt>`（单调计数），`intent.candidatePath` 记录实际路径，校验退化为 "前缀匹配"。禁止覆盖既有候选文件 —— 它可能是上一事务的证据。

### 1.4 恢复判据：以 baseSeq 为准（替换 Amd04 §3.2 R3）

符号：`P = pointer.seq`（指针不存在记 0）、`B = intent.baseSeq`、`S = intent.seq`、`Q = run.json.publishSeq`。



| #  | 条件                                                  | 判定                               | 动作                                                                             | 指针         |
| -- | --------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------ | ---------- |
| 1  | `P == B`，`Q == S-1`，候选有效                            | 可补提交（崩溃在 S3–S4）                  | 重跑 V1–V6（V3 用 `P == B`）→ S4 → S5 → S6                                          | 变新，seq = S |
| 2  | `P == B`，`Q == S`，候选有效                              | 可补提交（崩溃在 S4–S5）                  | 重跑 V1–V6 → S5 → S6                                                             | 变新，seq = S |
| 3  | `P == B`，`Q ∈ {S-1, S}`，候选缺失 / SHA 不符 / 快照无效 / 跨 FS | 候选已不可补                           | 标 `lost_candidate`；旧指针保留；`S` 废弃                                                | 不变         |
| 4  | `P == S`，`Q == S`，指针文件 SHA `== candidateSha`        | 已提交、intent 未更新                   | 只补 S6：标 `committed` 并写 `pointerSha`                                            | 不变         |
| 5  | `P == S`，`Q == S`，指针文件 SHA `≠ candidateSha`         | 状态不一致                            | `RECOVERY_STATE_INCONSISTENT`，中止扫描                                             | 不变         |
| 6  | `P == S`，`Q > S`，SHA 匹配                             | 已提交，后继事务在途                       | 标 `committed`；后继事务按自身 `baseSeq` 单独判定                                           | 不变         |
| 7  | `B < P < S`                                         | 指针落在无法解释的序号上（gap 内无对应事务）         | `RECOVERY_STATE_INCONSISTENT`，中止扫描                                             | 不变         |
| 8  | `P > S`，逐跳链证明成立                                     | 已被后续发布覆盖                         | 标 `overtaken`；候选保留为证据，绝不 rename                                                | 不变         |
| 9  | `P > S`，链证明不成立                                      | 证据不足                             | `RECOVERY_CHAIN_UNPROVEN`，中止扫描                                                 | 不变         |
| 10 | `P == B`，`Q > S`                                    | 同一 baseSeq 下另有非终态且 `seq > S` 的事务 | 更晚 intent 可见 → `RECOVERY_SEQ_CONFLICT`；不可见 → `RECOVERY_STATE_INCONSISTENT`；均中止 | 不变         |
| 11 | `P < B`                                             | 指针回退或串 run                       | `RECOVERY_STATE_INCONSISTENT`，中止扫描                                             | 不变         |
| 12 | `Q < B`                                             | 序号被烧到 baseSeq 之前，逻辑上不可能          | `RECOVERY_STATE_INCONSISTENT`，中止扫描                                             | 不变         |
| 13 | `S < B + 1`，或 intent 不可解析                           | intent 损坏                        | `INTENT_CORRUPT`，中止扫描                                                          | 不变         |

对第 1/2 行的补充：`Q == S-1` 说明 S4 未执行（seq 尚未烧）；`Q == S` 说明 S4 已烧、崩溃落在 S4–S5 之间。两者都允许补提交，补提交后序号不回退，也不重算 `seq`。

对第 3 行的补充：候选不可补时**只**废弃本事务的 `S`，不得把旧指针当候选、不得用下一个号复用 `S` 里的内容、不得删指针。`lost_candidate` 与 `overtaken` 是两个不同的审计口径，不得互写。

对第 4/6 行的补充：这两行是 "事务已经提交但 intent 未更新" 的合法形态。判定必须比对**指针文件的实际 SHA**与 `candidateSha`；只比 `seq` 会把 "别人写了别的候选" 当成自己的提交。

对第 7 行的补充：`B < P < S` 意味着指针指向一个 "本事务 gap 内、却没有任何事务提交过" 的序号。正常历史不会产生该状态（指针只能被某个 `P == B` 的事务推进），出现即证据矛盾，不得推断 "大概是某个中间事务成功了"。

对第 10 行的补充：`P == B` 时指针没动，却出现了比 `S` 更大的已烧序号，意味着**同一 baseSeq 下存在第二个非终态事务**。同一基准只能有一个提交者，所以这不是 "谁先谁赢"，而是状态冲突：必须人工确认哪个候选才是应提交的，不得自动择一。

对第 13 行的补充：`S > B + 1` 是**合法**的（gap > 0），不得报损坏；只有 `S < B + 1` 才是损坏。

### 1.5 `pointer.seq > baseSeq` 的三类处理（不得盲目重放）

条件 `P > B` 出现时，只有三种可能，必须先分类再动作：

**类甲：事务已被后续发布覆盖（正常历史）。**

因为序号可以跳号，后继 publish 的 `baseSeq` 不一定等于 `S`（可能是 `S → 9 → 11`）。链证明必须**逐跳走**，不能只看一步：



```
cur = P
hops = 0
while cur > S:
    K = 满足 K.seq == cur 的 intent
    要求：K 存在；K.state == committed；K.baseSeq < cur；K.baseSeq ≥ S
    cur = K.baseSeq
    hops += 1；hops > 已发布序号总数 → 判环，失败
要求最终 cur == S
要求顶端 intent（seq == P）的 pointerSha == 当前指针文件的实际 SHA
```

成立 → 本事务标 `overtaken`，候选保留，不 rename，不重算，不删除。`Q > P` 时仍按本类判定（更晚的事务还在 S4–S5 窗口，不影响 "本事务已被覆盖" 这一事实）。

一步式判据（`K.baseSeq == S`）只在 gap = 0 时成立，跳号后必然误报 `RECOVERY_CHAIN_UNPROVEN`，把正常历史判成不一致，属于同一类错误的另一种写法。

**类乙：事务已提交但 intent 未更新。**

只适用于 `P == S`（表第 4/5 行）。这一类常被 `P > B` 的表面条件误吞：跳号后 `P > B` 与 `P == S` 可以同时成立（`B` 可能远小于 `S-1`），此时语义是 "本事务已提交、后继尚未产生"，**必须走 SHA 比对**；仅按 `P > B` 判 `overtaken` 会把 "自己刚提交成功" 误标成 "被别人覆盖"，导致 `pointerSha` 永久缺失。

**类丙：状态不一致（证据不足）。**

链证明任一条件缺失 ——K 的 intent 文件丢失、K 的 `baseSeq` 不严格递减、`K.pointerSha` 与指针不符、指针 payload 自身 SHA 不自洽 —— 一律 `RECOVERY_CHAIN_UNPROVEN`，**fail-closed**：不写任何 intent 状态、不动指针一个字节、中止本轮扫描，等待人工确认。

另有一类不属于 "链证明" 却同样落在 `P > B` 内：`B < P < S`。指针指向本事务 gap 中一个没有任何事务提交过的序号，证据本身矛盾（正常历史下指针只由 `P == B` 的事务推进），判 `RECOVERY_STATE_INCONSISTENT`，不得倒推 "大概是某个中间事务成功了"。

禁止事项（对应 "不得直接覆盖指针"）：



* 任何情况下不得把 `P > B` 的事务候选 rename 到指针位；

* 不得为了 "让链闭合" 而重写 `K` 的字段或伪造 `pointerSha`；

* 不得把 `overtaken` 当作 `lost_candidate` 处理（前者有后继证据，后者是候选丢失，审计口径不同）；

* 不得在证据不足时 "先提交再说"—— 一次错误 rename 会覆盖一份合法的更新发布，不可回滚。

### 1.6 恢复写之前的复核清单（每次、逐项，缺一即停）



```
W1 所有权：run.json.status ∈ {owned, running}; holderId/pid/pidStartTime/epoch 与本进程 Guard 全等
W2 临界区：持 ctrl.lock，且 lockGen 与本进程锁代次相等（V2）
W3 死亡证明：前持有者已死且 epoch 已递增（Amd04 §3.1）；无证明不得扫描
W4 指针自洽：pointer 可解析，文件 SHA 与 payload 自洽，pointer.publishEpoch ≤ run.json.epoch
W5 事务自洽：intent.schema 合法、seq ≥ baseSeq + 1、intent.epoch ≤ run.json.epoch
W6 候选自洽：candidatePath 存在、candidateSha 重算一致、候选 payload 的 runId/epoch/baseSeq 与 intent 相等
W7 同 FS：候选目录与指针目录 st_dev 相同、非网络挂载（Amd04 §5.2）
```

`intent.epoch > run.json.epoch` 属 W5 失败（意图来自 "未来"epoch，只可能是 run.json 回退或文件被改写）。`intent.epoch < run.json.epoch` 是合法常态：接管后恢复上一持有者的 pending 事务正是本机制的目的，不得因其 epoch 旧而拒绝。

### 1.7 错误码（恢复路径固定口径）



| 码                             | 触发                         | 指针 | intent          |
| ----------------------------- | -------------------------- | -- | --------------- |
| `RECOVERY_STATE_INCONSISTENT` | 表 5/7/10（不可见）/11/12 行      | 不变 | 保持 pending，不写终态 |
| `RECOVERY_SEQ_CONFLICT`       | 表 10 行（同 baseSeq 双事务，后者可见） | 不变 | 保持 pending      |
| `RECOVERY_CHAIN_UNPROVEN`     | 表 9 行                      | 不变 | 保持 pending      |
| `INTENT_CORRUPT`              | 表 13 行                     | 不变 | 隔离为证据，不修补       |
| `CANDIDATE_CORRUPT`           | 1.3 的两处校验失败                | 不变 | 不写 S3，候选保留      |

任一错误码出现即**中止本轮扫描**（不是跳过该项继续）：后续 intent 的 `baseSeq` 依赖未确定的前序状态，继续处理等于在错误前提上做写操作。

### 1.8 不变量



1. 每个 intent 恰有一个 `baseSeq`，且 `seq ≥ baseSeq + 1` 恒成立；`seq == baseSeq + 1` 只在 gap = 0 时成立，不是不变式。

2. 同一 `baseSeq` 可被多个 intent 引用（前序事务 `lost_candidate` 后重发即如此），但同一 `baseSeq` 下**至多一个** intent 处于非终态，且至多一个可提交；出现第二个已烧号的同基准事务即表 10 行冲突。

3. 指针只能由 `P == B` 的事务推进；`P > B` 的事务永不写指针。

4. 指针推进后 `run.json.publishSeq ≥ pointer.seq`，差值只来自 `lost_candidate` / `overtaken` / 在途事务，且等于可解释的 gap 之和。

5. 任何恢复失败路径下，指针文件 SHA 与失败前逐字节一致。

## 2. P1：planHash 编码无歧义

### 2.1 缺陷

Amd04 §5.3 的编码是 `chunkId + "|" + clipId + "|" + join(shotIds, ",")`，逐行以 `\n` 连接，但**没有约束 ID 里能出现什么字符**。后果：



* `chunkId = "CH_01|CLIP_02"` 与 `chunkId = "CH_01", clipId = "CLIP_02"` 产出同一行；

* `shotIds = ["S01,S02"]` 与 `["S01","S02"]` 无法区分；

* `chunkId` 含 `\n` 可直接注入一整行，等于伪造分片；

* 镜头号若允许 `S1` 与 `S01` 并存，"按数字升序" 出现并列，排序结果随输入顺序漂移，`planHash` 不再由计划唯一决定。

`planHash` 是 `coverageIdentity` 的一半，一旦碰撞，`409 PLAN_CHANGED_REQUIRES_NEW_RUN` 与 `stale` 判定同时失效，coverage 会被跨计划继承 —— 这是身份层的完整性漏洞，不是格式洁癖。

### 2.2 冻结的字符集（最小改动方案）



| 字段        | 规则                                                         | 说明                                                                     |
| --------- | ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| `chunkId` | `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`                        | 1–64 字节；首字符必须是字母或数字；允许 `.` `_` `-`（`CH_02.1` 这类降级子片依赖 `.`）             |
| `clipId`  | `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`                        | 同上                                                                     |
| `shotId`  | `^S(0[1-9]\|[1-9][0-9]{1,3})$`                             | 允许 `S01`–`S09`、`S10`–`S9999`；**禁止** `S1`、`S0`、`S00`、`s01`、`S01a`、`S-1` |
| 整表        | 禁止 `\|`、`,`、空格、`\t`、`\r`、`\n`、U+0000–U+001F、U+007F、非 ASCII | 上述 ID 正则已隐含排除；作为独立断言保留，便于报错定位                                          |

镜头号为何这样定：`S01`–`S09` 与 `S10`+ 分别覆盖 "一位补零" 与 "多位"，字符串↔数值一一对应，排序必严格，不需要额外的 "前导零归一化" 步骤；`S1` 与 `S01` 不能共存，并列情形从根上消失。

`chunkId`/`clipId` 保持 "原样" 语义（不改大小写、不裁剪、不做 NFC 归一化）—— 归一化会引入第二套真值，比保留原样更危险。

### 2.3 校验清单与拒绝行为

编码前逐项校验，任一项不满足立即返回 `PLAN_ID_ENCODING_INVALID`，并带上 "字段名 + 分片下标 + 违规字符的码位"：



1. 字段存在、类型为字符串、长度 1–64；

2. 匹配 §2.2 正则；

3. `shotIds` 非空数组，元素均为字符串且全部匹配镜头正则；

4. `shotIds` 数值唯一（`S01` 出现两次即拒）；

5. 计划内 `chunkId` 唯一；

6. 计划内 `shotId` 不跨片重复（覆盖重叠属计划错误，不允许进入编码）；

7. 计划顺序存在且明确（取 E1-A 计划顺序；**不从账本顺序推断**）。

拒绝时：



* **不计算 hash**，不落 `coverageIdentity`，不写 `run.json`，不产生任何 "部分身份"；

* 不静默修复（不裁剪空白、不补零、不改大小写、不去重）；

* 上游按 `409` 处理，视为计划非法，不自动重试。

边界：编码层**只管字符合法性与唯一性**，不管覆盖完整性。镜头号是否连续、`Σ` 是否等于 13 镜，仍由 coverage / 账本层判定（Amd04 与 E1B 口径不变），不得把 "缺号" 塞进 `PLAN_ID_ENCODING_INVALID`。

### 2.4 保留拼接编码的理由与回退条款

约束字符集之后，`|` `,` `\n` 在字段内不可能出现，字段边界由分隔符唯一确定，**无需引入长度前缀**。这是最小改动：编码串不变、golden vector 不变、跨实现（TS/Python）不需要新约定。

回退条款（当下不触发，但冻结规则）：



* 若未来出现合法但违反 §2.2 的 ID（例如外部系统强制 `S-001` 或含 `|` 的 chunk 名），**不得放宽字符集**，改用长度前缀编码：



```
plan/v2\n
<len(chunkId)>:<chunkId>|<len(clipId)>:<clipId>|<n(shotIds)>:<len>:<shotId>...
```



* 换编码必须：版本前缀从 `plan/v1` 改为 `plan/v2`、重新生成全部基准向量、在 Amendment 中写明 "旧向量作废原因 + 新旧向量对照"，并保留 `cov/v1` 与 `cov/v2` 双实现一段时间以便迁移。**禁止静默替换**——`plan/v1` 与 `plan/v2` 的 hash 必须能被区分，否则历史 run 的身份会漂移。

`coverageIdentity` 侧同步收紧（同一 builder，不单独放开）：`runId` 限 `^[A-Za-z0-9._:-]{1,128}$`，`inputSha256` 限 `^[0-9a-f]{64}$`，`planHash` 限 64 位小写十六进制；任一不合规同样 `PLAN_ID_ENCODING_INVALID`。

### 2.5 基准向量复核（本轮只读复算，非测试执行）

按 §2.2 逐条比对真实 E1-B 账本 8 个分片（`CH_01`、`CH_02.1`–`CH_02.4`、`CH_03`、`CH_04`、`CH_05`；`CLIP_01`–`CLIP_05`；`S01`–`S13`）：**全部满足**新正则，无一处含分隔符、空白或控制字符。

以账本重算编码串（UTF-8、LF、无尾随空格）：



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
```

复算结果与 Amd04 §5.3 冻结值**字节级一致**：



```
planHash         = 784ea072fe9596b1a4e4a67ca6798bd511215004d2513e3e9ca34a7fb7b1ee2d
coverageIdentity = 448dc29ca761a8adad963bdbc9e7db1302d4e870896b57953699d29230e43eaf
```

结论：**编码规则未变，golden vector 不重算、不替换**。Amd05 只增加了 "什么输入允许进入编码"，不改变 "合法输入如何编码"。

## 3. P1：`v<N>.intent.tmp` 的完整生命周期

### 3.1 定性（先立禁则）

`.tmp` **永远不是 "已确认分配"**，也永远不是版本身份、不是发布依据、不是编号占用证明。它只有三种身份：



* 进行中的写（活着的持有者正在 A2，任何人不得触碰）；

* 崩溃残留（写没写完，无主）；

* 隔离对象（校验后移出 `.alloc`，作为证据）。

由此推出四条硬禁则：



1. 不得用 `.tmp` 的编号去发布、去引用版本、去判活、去算 `workModelRef`；

2. 不得把 `.tmp` rename 成正式 `.intent` 以外的任何 "身份文件"（包括 orphan 标记）；

3. 已存在正式 `v<N>.intent` 时，正式文件优先，`.tmp` **不得覆盖**它；

4. 任何清理都不得删除正式 `.intent`、已确认编号、`work-model.v*.json`、指针。

### 3.2 状态与转移



```
            A2 写 tmp（活持有者）
未出生 ─────────────────────────▶ 进行中(tmp 完整或残缺) ──── A4 rename ────▶ 正式 .intent(未确认)
                                        │                                        │
                                        │ 持有者死亡 + 取权 + ctrl.lock          │ A5/A6 两次 fsync
                                        ▼                                        ▼
                                  崩溃残留(无主)                            已确认分配(永久保留)
                                        │
                          校验通过 / 校验失败（两条都隔离）
                                        ▼
                              quarantine/*.q（证据，编号已消耗）
```

要点：**"编号已消耗" ≠ "分配已确认"**。隔离会让该 N 进入 A1 的 max 计算、永不再分配，但它从未取得两次 fsync 的成功，因此不得被声称 "已安全分配"（Amd04 §1.1 的口径不变）。这两件事必须分开表述，否则要么谎报确认，要么重复用号。

### 3.3 扫描与隔离流程（Q1–Q7）

前置（缺一不执行）：



```
Q0 持有效所有权（死亡证明成立、epoch 已增）+ 持 ctrl.lock
```



```
Q1 列出 versions/.alloc/v*.intent.tmp（仅此模式；不匹配 quarantine/）
Q2 逐个读文件名解析 Nt；解析失败 → 归为"不可解析残留"，Q5 处理
Q3 若 v<Nt>.intent 存在：
       → 正式优先。比对 tmp 与正式文件的 SHA；不同也**不得**覆盖正式文件
       → tmp 进入 Q5（原因 formal_wins）
Q4 若不存在正式 .intent：
       校验 tmp：JSON 可解析；schema=='alloc/v1'；N == Nt；runId/inputSha256/baseSeq/pid/holderId/createdAt 齐全且格式合法
       → 通过：原因 orphan_tmp（"未确认残留"，不是已确认）
       → 失败：原因 corrupt_tmp（原样隔离，不修补、不重算、不改写）
Q5 原子隔离：rename(v<Nt>.intent.tmp → .alloc/quarantine/v<Nt>.intent.tmp.<sha8>.<ts>.q)
       → fsync(quarantine 目录) → fsync(.alloc 目录)
Q6 两步 fsync 任一失败 → ALLOC_QUARANTINE_DURABILITY_UNKNOWN；保留现场，下次重试；不宣称清理完成
Q7 写审计记录（holderId/pid/Nt/原因/隔离名/SHA），不改指针、不写版本、不动 run.json
```

补充判定（fail-closed，优先于清理）：



* tmp 里记录的 `pid`/`holderId` 若指向**仍存活且非本进程**的持有者 → 说明 "所有权判定" 与 "文件证据" 矛盾，**立即停止清理**并返回 `409 OWNERSHIP_HELD`；不得因为 "我持锁" 就断言别人已死。

* tmp 的 `N` 大于 A1 当前 max 时不特殊处理：它已在 Q1 被看见，A1 的 max 会包含它（见 §3.5），不会造成重用。

### 3.4 命名、原子性与幂等



* 隔离目标名 = `v<Nt>.intent.tmp.<sha8>.<ts>.q`，`sha8` 取 tmp 原始内容的 SHA-256 前 8 位，`ts` 为 UTC ISO-8601 紧凑形式。名字自带内容指纹，重复扫描同一 tmp 会得到同名目标。

* 目标已存在且 SHA 相同 → 视为 "已完成隔离"，源 tmp 可直接 `unlink` 后 `fsync(dir)`（允许删除的只有已验证重复的 `.tmp`）。

* 目标已存在但 SHA 不同 → 追加 `-2`、`-3`；三次仍冲突则停止并报错，不得无限后缀。

* 所有 rename 必须在同一文件系统内（`st_dev` 相同、非网络挂载），否则 `ATOMIC_RENAME_UNSUPPORTED`，**禁止 copy+delete**。

* 全程只用 `rename` / `unlink` + 目录 fsync，禁止原地截断、禁止 "先删后建"。

### 3.5 A1 的 max 计算（配合 §3.1 的 "编号已消耗"）

A1 的可见集合明确为：



```
N = max(
      可见 versions/.alloc/v*.intent 的编号,
      可见 versions/.alloc/v*.intent.tmp 的编号,        ← 未清理的残留也占号
      可见 versions/.alloc/quarantine/v*.intent.tmp*.q 的编号, ← 已隔离的残留仍占号
      可见 versions/work-model.v*.json 的编号,
      pointer.workModelRef 中的编号（若有）
    ) + 1
```

理由：清理是 "尽力而为"，可能因崩溃、EIO、权限而未执行；只要文件还在（含隔离目录），该号就不能被重选。把隔离目录纳入 max，等价于把 "有痕即不复用" 写成可验证的规则，而不是依赖清理成功。

### 3.6 重建规则

需要重写同一 N 的 tmp（重试 A2）时：



1. 先按 Q3–Q5 处理该 N 的既有 tmp（不可存在未隔离的旧 tmp 就往下写）；

2. 以 `O_CREAT|O_EXCL` 建新 `v<N>.intent.tmp`；若 `EEXIST` 说明步骤 1 未完成 → 回到步骤 1，不得 `O_TRUNC` 覆盖；

3. 写入 → `fsync(file)` → 进入 A4；

4. 存在正式 `v<N>.intent` 时**禁止**重建 tmp（该号已归属正式文件）。

### 3.7 与既有条款的衔接



* `work-model.v<N>.tmp`（M3 的版本文件临时名）不在本轮范围，仍由 Amd04 §3 判活 / 孤儿覆盖。补一句口径统一：未 rename 的 `work-model.v*.tmp` 同样**不是版本身份**，不得被指针引用、不得被当作 "存在该版本"；其清理沿用本文件 §3.3 的 Q5/Q6 原子与 fsync 规则。

* `.tmp` 的存在不影响 orphan 判定：判 orphan 看 "正式版本文件 + 指针 + 有效事务"，不看临时文件（Amd04 §3.2 R5/R6 不变）。

## 4. 对前序文档的修订映射



| 前序                  | 本文件处理                                                                    |
| ------------------- | ------------------------------------------------------------------------ |
| Amd04 §2.2 S3       | 由 §1.3 的 S3' 替代（增 `baseSeq`、`seq = max(publishSeq, baseSeq)+1`、候选一致性三校验） |
| Amd04 §3.2 R3 a–d   | 由 §1.4 十三行判定表替代（含 1.5 的三类处理）                                             |
| Amd04 §3.2 R4/R5    | 增 §3.3 的 tmp 扫描（作为 R0，先于 R1）与 §3.5 的 max 集合                              |
| Amd04 §4 CR-04      | 三分支保留，判据改为 `baseSeq`；`P > B` 走 §1.5                                      |
| Amd04 §5.3 planHash | 编码串不变，增 §2.2 字符集与 §2.3 拒绝行为                                              |
| Amd04 §6 测试 13 项    | 保留，另增 §5 的 21 项                                                          |
| Amd03 §2.3          | 保留；`runId` 一律指 "恢复目标 run"，不改语义                                           |

## 5. 测试增量（21 项，本轮全部**仅设计、未执行**）

### 5.1 baseSeq 贯穿发布与恢复（9 项 → B-01）



| ID    | 输入                                                                | 操作      | 预期                                            | 不变量                        |
| ----- | ----------------------------------------------------------------- | ------- | --------------------------------------------- | -------------------------- |
| BS-01 | `P=6`，seq7 已 `lost_candidate`，seq8 `baseSeq=6`，S3 后 S5 前崩溃        | 取权 + 恢复 | seq8 补提交成功；指针 `seq=8`；seq7 仍 `lost_candidate` | 跳号不阻断恢复；只一次 rename         |
| BS-02 | intent 声明 `B=5`：甲 `S=6,P=6`（行 5，SHA 必不符）；乙 `S=9,P=6`（行 7，`B<P<S`） | 恢复      | 两者都不进 S5，均 `RECOVERY_STATE_INCONSISTENT`      | 指针 SHA 与失败前逐字节一致           |
| BS-03 | `P=8`，intent `{B:6,S:7}`，存在 committed `{B:7,S:8,pointerSha=当前}`   | 恢复      | 标 `overtaken`；候选保留                            | 不 rename；不重算；指针不变          |
| BS-04 | `P=8`，intent `{B:6,S:7}`，后继 committed 的 intent 文件丢失               | 恢复      | `RECOVERY_CHAIN_UNPROVEN`；中止扫描                | 不写任何终态；指针不变                |
| BS-05 | `P=7`，`Q=7`，指针 SHA == `candidateSha`                              | 恢复      | 只补 S6：`committed` + `pointerSha`              | 不重复 rename；无双 committed    |
| BS-06 | `P=7`，`Q=7`，指针 SHA ≠ `candidateSha`                               | 恢复      | `RECOVERY_STATE_INCONSISTENT`                 | 不改 intent 状态；指针不变          |
| BS-07 | `P=6`，`Q=9`，intent `{B:6,S:7}` 与 `{B:6,S:8}` 两个都 pending（同基准）     | 恢复      | `RECOVERY_SEQ_CONFLICT`；中止                    | 不选任一候选 rename；指针不变         |
| BS-08 | 接管后恢复旧 epoch（`intent.epoch=2`，`run.epoch=3`）的 pending 事务          | 恢复      | 按 `baseSeq` 正常补提交（epoch 旧不构成拒绝理由）             | 不新建 run 目录；`prevEpochs` 不变 |
| BS-09 | intent `{B:6,S:6}`（`S < B+1`）、`intent.epoch > run.epoch`、JSON 半截  | 恢复      | `INTENT_CORRUPT`；原样隔离                         | 指针不变；不修补；`S > B+1` 不判损坏    |

### 5.2 planHash 编码拒绝（5 项 → B-04）



| ID    | 输入                                                       | 预期                                  | 不变量                     |
| ----- | -------------------------------------------------------- | ----------------------------------- | ----------------------- |
| PE-01 | `chunkId="CH_01\|X"` 或 `clipId` 含 `,`                    | `PLAN_ID_ENCODING_INVALID`，不计算 hash | 无 `coverageIdentity` 落盘 |
| PE-02 | 字段含 `\n`、`\r`、`\t`、U+0007 或非 ASCII                       | 同上，报错带码位                            | 不注入行                    |
| PE-03 | `shotIds=[]`，或 `["S01","S01"]`                           | 同上                                  | 不去重、不补空                 |
| PE-04 | `shotIds` 含 `S1` / `S0` / `S00` / `s01` / `S01a` / `S-1` | 同上，逐项指出违规项                          | 不补零、不改大小写               |
| PE-05 | 计划内 `chunkId` 重复，或同一 `shotId` 跨两片                        | 同上                                  | 不静默合并分片                 |

### 5.3 `.tmp` 生命周期（7 项 → B-01）



| ID     | 输入                                                        | 操作      | 预期                                         | 不变量                    |
| ------ | --------------------------------------------------------- | ------- | ------------------------------------------ | ---------------------- |
| TMP-01 | A2 写 tmp 中途 kill（file fsync 前）                            | 取权 + 扫描 | 残缺 tmp 被隔离为 `corrupt_tmp`                  | 不宣称 N 已确认；不进入版本身份      |
| TMP-02 | A3 写完、A4 前 kill（tmp 完整且已 fsync，无正式 intent）                | 扫描      | 校验通过 → 隔离为 `orphan_tmp`；N 占号但**不**称已确认     | 指针不变；下次 N > 该 N        |
| TMP-03 | tmp 与正式 `v<N>.intent` 同时存在                                | 扫描      | 正式优先；tmp 隔离；正式文件 SHA 不变                    | 正式文件零字节改动              |
| TMP-04 | tmp 损坏（JSON 截断 / 文件名 N 与内容 N 不符 / `inputSha256` 非 64 hex） | 扫描      | 隔离为 `corrupt_tmp`，不修补                      | 不重算、不改写、不当分配           |
| TMP-05 | 隔离 rename 后、dir fsync 前 kill                              | 重启扫描    | 源或目标其一存在，无第三态；重跑幂等收敛                       | 不出现重复隔离体               |
| TMP-06 | 隔离时注入 quarantine 目录 fsync EIO                             | 扫描      | `ALLOC_QUARANTINE_DURABILITY_UNKNOWN`；保留现场 | 正式 intent / 版本 / 指针零改动 |
| TMP-07 | `.alloc` 下同时存在正式 intent、残留 tmp、quarantine 体               | 全量扫描    | 仅 `*.intent.tmp` 被移动；其余 SHA 不变             | 已确认编号与隔离编号都不复用         |

## 6. 计数变化



| 批    | 原            | 增             | 新      |
| ---- | ------------ | ------------- | ------ |
| B-01 | 34（26 + 8）   | +9（BS）+7（TMP） | **50** |
| B-03 | 9            | 0             | 9      |
| B-04 | 36（21+8+6+1） | +5（PE）        | **41** |
| B-05 | 10           | 0             | 10     |
| B-02 | 5            | 0             | 5      |
| T-01 | +6           | 0             | +6     |

## 7. 只读核验



| 项   | 结果                                                                                                                          |
| --- | --------------------------------------------------------------------------------------------------------------------------- |
| 代码  | 0 行改动；`server/director/kernel.ts` mtime 仍 2026-12-11 00:55                                                                  |
| 账本  | `e1b_run_ledger.json` sha `9ed3e650…`、`e1b_failed_chunks.json` sha `741b8899…`、`CH_02.raw.txt` 65536B（2026-12-10 23:45），均未变 |
| 作品  | 未读写；`current_run.json`、`runs/` 仍不存在                                                                                         |
| AI  | 0 次；未触碰 18766，未改网关 / 模型配置                                                                                                   |
| Git | 0 次写操作（无 add/commit/push/reset/checkout）                                                                                    |
| 文档  | 新增 4 个（本文件 + E1C-12 v3 + E1C-09 v4 + E1C-10 v4）；既有文件修改 0                                                                    |
| 复算  | `planHash` / `coverageIdentity` 与 Amd04 基准字节一致（只读复算，**非测试执行**）                                                              |

## 8. 状态



* `CONTRACT REVIEW: PASS`（自评，待终审）

* `DECISION FREEZE: PASS`（S-01/S-02/S-03 未改）

* `IMPLEMENTATION PLAN: PASS`（顺序未改，计数更新）

* `CODE IMPLEMENTATION: NOT STARTED`；B-01 未批准

* `TEST EXECUTION: 0`；§5 的 21 项均为设计条目

停在此，等待终审签字。不启动 B-01。