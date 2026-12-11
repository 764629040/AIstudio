# E1-C Amendment 07：残缺分配身份与发布提交后恢复边界修订

> 效力：
>
> **Amd07 > Amd06 > Amd05 > Amd04 > Amd03 > Amd02 > Amd01 > v1.1 > v1**
> 只修两处终审发现的 P0：残缺 
>
> `AllocIntent`
>
>  的身份凭据来源、S5 成功 / S6 失败时的恢复语义。
> 不改 E1-C 结构，不改 S-01/S-02/S-03，不改 B-01 → B-03 → B-04 → B-05 → B-02 顺序，不放宽任何死亡证明。
> 本轮仅写文档：0 代码、0 AI 调用、0 作品写入、0 git 写操作。Amd01–Amd06 及全部历史文件保留。

## 0. 两处矛盾的准确表述



| # | 矛盾                                                                                                                | 根因                                                          | 修法                                                                     | 等级 |
| - | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------- | -- |
| 1 | Amd06 §1.4 第 8 行：intent JSON 缺字段 → `OWNERSHIP_UNVERIFIABLE` → 不隔离；而 B-01 TMP-01 要求把 A3 写到一半的 `v<N>.intent.tmp` 隔离 | **身份被放在被写坏的那个文件里**。JSON 写一半时身份也写一半，于是 "要么隔离坏文件、要么放弃清理" 成了死结 | 身份前置：独立 **claim** 文件先落盘，**身份写在 claim 的内容里**（含完整 `hostId`），文件名只作关联键，`.intent.tmp` 只承载数据，不承载身份 | P0 |
| 2 | Amd06 §4.5：任何失败路径指针 SHA 逐字节不变；而 S5 是唯一提交点，S5 成功后 S6 失败时新指针已生效                                                     | 把 "事务提交" 当成 "整个 S1–S6 全成功"，漏了提交点这个分水岭                       | 以 S5 的 `rename + fsync(pointer dir)` 为提交点，前后两套失败语义                     | P0 |

两处都属 "规则错位"，不是补丁不足：一处是身份的**存放位置**错，一处是失败语义的**时间边界**错。

## 1. P0-01：残缺分配的身份凭据

### 1.1 为什么不能在 `.intent.tmp` 里找身份

A3 的写序是 `O_CREAT|O_EXCL` 建 tmp → 逐段写 JSON → fsync。崩溃可能落在任何一段之间，于是磁盘上出现 "半个 JSON"。此时：



* 若坚持 "JSON 不完整即身份不可验证"，则残缺 tmp 永远无法清理，`.alloc` 只会越积越多，而 `max` 又必须把它算进去（编号已消耗）→ 每崩一次就永久烧掉一个编号，且没有任何自动收敛路径。

* 若放宽成 "JSON 不完整即视为已死"，则任何活进程写到一半都会被别人隔离 —— 两个临界区同时成立，正是最危险的那类错误。

结论：**身份不能和可能被写坏的数据放在同一个文件里**。必须有一个 "先于数据、可独立验证" 的凭据，且**在建立 tmp 之前必须确认该凭据完整可验证**——写坏的凭据不是凭据。

### 1.2 设计原则



1. **身份先行（identity-first）**：claim 在 `.intent.tmp` 之前落盘；没有 claim 就不允许创建 tmp。

2. **内容即凭据（content-as-credential），名字只是索引**：只有**内容完整、可解析、字段齐全**、且含**完整 `hostId`** 的 claim 才是凭据。文件名里的 `hh16`/`pid`/`stamp`/`prec` 只用于定位与一致性校验，**不得代替完整 `hostId`**，也不得单独用于判定同机或死亡。

3. **claim 不走 tmp+rename**：rename 无法把 "内容不完整" 变成 "完整"，原子性来自"**一次性写全 + fsync**"，不是来自 rename；直接以最终名 `O_CREAT|O_EXCL` 创建，同时避免 "claim 自己的临时文件" 这类残骸（Amd06 第 7 点）。

4. **claim 只增不改**：创建后永不 rename、永不删除、永不改写；它同时是 "该编号已被占用" 的永久物证。

5. **身份与数据分离后，"JSON 残缺" 不再是身份问题**：`.intent.tmp` 残缺只说明数据不完整，身份仍由 claim 单独证明——前提是 claim 自身完整可验证。claim 不完整时不存在"降级判定"，直接不可验证。

### 1.3 claim 文件命名



```
v<N>.intent.claim.<hh16>.<pid>.<stamp>.<prec>
```



| 段         | 含义       | 规则                                                                                            |
| --------- | -------- | --------------------------------------------------------------------------------------------- |
| `v<N>`    | 编号       | 十进制，≥1，无前导零，与 `.intent` / `.intent.tmp` 同编号                                                   |
| `hh16`    | 主机标识摘要   | `sha256(normalizedHostId)` 的前 16 位小写十六进制；`normalizedHostId` = 去分隔符、小写、去空白后的 `hostId`          |
| `<pid>`   | 进程号      | 十进制，无前导零                                                                                      |
| `<stamp>` | 启动时刻紧凑形式 | `YYYYMMDDTHHMMSSmmm`（UTC，毫秒固定 3 位，共 18 字符）；`UNKNOWN` 时写 `00000000T000000000` 且 `prec` 必须为 `u` |
| `<prec>`  | 精度       | `m`（毫秒）/ `s`（秒）/ `u`（unknown），与 `pidStartPrecision` 一一对应                                      |

整名匹配：



```
^v([1-9][0-9]{0,9})\.intent\.claim\.([0-9a-f]{16})\.([1-9][0-9]{0,9})\.(\d{8}T\d{9})\.([msu])$
```

名字层面只能判定**三件关联性的事**，**不能判定身份**：

* 归属编号 `N`（用于关联与 `max`）；
* 与内容对照用的四个关联键：`hh16`（主机摘要）、`pid`、`stamp`、`prec`；
* 名字格式是否合法——不匹配本正则的 claim 名一律视为不可验证（J5）。

**名字不构成身份**：它不含完整 `hostId`、不含 `holderId`、也不表示内容是否完整。身份必须由"完整内容 + 完整 `hostId` + 与当前主机相同"共同建立（§1.3a、§1.4、§1.8）。

### 1.3a `hh16` 的编码、碰撞与它不能证明什么

**规范化**：`normalizedHostId` = 去首尾空白 → 去所有 `-` → 转小写 → 去内部空白。规范化后为空、含控制字符或含非可打印字符 → 视为 `hostId` 缺失（等同 `UNKNOWN`，走不可验证）。

**计算**：`hh16 = lowerhex( sha256( UTF8(normalizedHostId) ) )[0:16]`，即 64 bit。只取前 16 位是长度取舍，不是安全取舍。

**碰撞**：`hh16` 只在**两端内容都完整**时才用于交叉核对；完整 `hostId` 不相等 → 冲突（J4，`OWNERSHIP_UNVERIFIABLE`）。claim 内容不完整时**不进入摘要比较**——不存在"靠 64 bit 摘要推定同机"这条路径，因此 R-51 的实际暴露面为零，仅作归档，不得据此放宽任何判定。

**文件名能确定什么、不能确定什么**：

| 项 | 在文件名里 | 能否作为身份依据 |
| - | - | - |
| `N` | 是 | 仅用于关联与 `max`；不代表分配完成 |
| 主机 | 仅 `hh16` 摘要 | **否**。只作关联键与一致性校验，不代替完整 `hostId` |
| 完整 `hostId` | **否** | 只在内容里；判同机只能用它 |
| `pid` | 是 | 否。须与内容一致后，才在"同机"前提下参与死亡判定 |
| `pidStartTime` | 是（`stamp`） | 否。须与内容换算一致 |
| `pidStartPrecision` | 是（`prec`） | 否。须与内容一致，不得升级 |
| `holderId` | **否** | 只在内容里；缺失即无法判定本人/他人 |
| 内容是否完整 | **否** | 只能读内容确认 |

结论必须说准：**文件名不含完整 `hostId`、不含 `holderId`，无法确定身份**。正确规则是：

* **进入身份验证的四个前提**：claim 内容完整、可解析、字段齐全；名与内容五项全部一致；取得完整、可验证的 `hostId`；该 `hostId` 与当前主机相同。四项全成立，才允许继续用 PID / 启动时间 / 死亡证明判定。
* **否则一律 `OWNERSHIP_UNVERIFIABLE`**：内容缺失、截断、损坏、字段缺失、名内容不一致、完整 `hostId` 取不到或无法验证——全部走这一条，且**不隔离、不删除、不重命名、不补写 claim、不分配新序号、不继续发布**。

代价要说清：此前"0 字节 claim 也能判死"的路径被删除。共享目录上只要出现一个内容不完整的 claim，该 `N` 即被占死并阻断整轮分配，直到人工移出——这是"绝不误隔离远端存活进程"的代价，属本轮明确接受的 fail-closed。

### 1.3b 信任边界：文件名可伪造，协议防到哪一层

**威胁模型**：同一 UID 下的并发进程与崩溃，**不含恶意伪造**。理由是可写 `.alloc` 的进程本来就能改 `.intent`、候选与指针，同 UID 内的恶意写者不是本协议的防御对象（那要靠权限隔离 / 不同 UID，不在 B-01 范围）。

在这个模型内，仍设四道闸门，**顺序固定、不得交换**：

1. **内容完整性闸门**：内容必须完整可解析、字段齐全。不通过 → `OWNERSHIP_UNVERIFIABLE`，**立即停手**，后面几道不再执行。
2. **一致性闸门**：名与内容五项逐一比对（`N`/`hh16`/`pid`/`stamp`/`prec`），并复核 `hostIdHash16 == sha256(hostId)[0:16]`；任一不等 → J4。
3. **同机闸门**：用**完整 `hostId`** 与当前主机比较；不同 → `CROSS_HOST_UNSUPPORTED`（并入 J4 处理）；取不到 → 不可验证。
4. **时序闸门**：claim 的 `ctime` 必须早于同 `N` 的 `.intent.tmp`；倒置 → 停手。这条只用**先后关系**，不用时间长短，不是"按年龄判死"。

**伪造的后果上限**：造一个假 claim 名，最好结果是 "多占一个号"（单调、无害），最坏结果是 "阻断本轮分配"（拒绝服务，不损坏数据）。它不能让协议删除或改写数据：隔离只有 `tmp → quarantine` 这一条 rename 通道，永不触碰 `.intent`、claim 与指针。反向风险 —— 伪造 "死者身份" 去隔离一个活进程的 tmp—— 属威胁模型之外，登记 R-52，并由 "隔离只动 tmp、事后可回溯（quarantine 保留原文件 + SHA）" 把损失限制在可审计范围内。

### 1.4 claim 内容（校验副本）



```
{
  "schema": "alloc-claim/v1",
  "N": 7,
  "hostId": "…原始值（唯一的主机身份依据；规范化后与当前主机比较）",
  "hostIdHash16": "a1b2c3d4e5f6a7b8",
  "pid": 9001,
  "pidStartTime": "2026-12-11T01:55:20.123Z",
  "pidStartPrecision": "ms",
  "holderId": "…",
  "runId": "…",
  "createdAt": "2026-12-11T02:00:00.000Z"
}
```



* **内容必须完整、可解析、字段齐全**：`schema`（`alloc-claim/v1`）、`N`、`hostId`、`hostIdHash16`、`pid`、`pidStartTime`、`pidStartPrecision`、`holderId`、`runId`、`createdAt` 十项全部存在、类型正确、JSON 可解析。缺任何一项即不可验证。
* 内容与名字**必须五项一致**：`N`、`hh16`（= `hostIdHash16` = `sha256(normalizedHostId)` 前 16 位）、`pid`、`stamp`（由 `pidStartTime` + 精度换算）、`prec`。
* **内容缺失、截断、损坏、解析失败、字段缺失** → `OWNERSHIP_UNVERIFIABLE`，**不得**降级使用（原 `claim_degraded` 一词废止）：不隔离、不删除、不重命名、不补写、不分配、不发布。
* 内容与名字**冲突**，或 `hostIdHash16 ≠ sha256(hostId)` 前 16 位，或完整 `hostId` 与当前主机不同 → `OWNERSHIP_UNVERIFIABLE`（J4）。
* **完整 `hostId` 是唯一的主机身份依据**：取不到、不可读、规范化后为空或不合法 → 不可验证；`hh16` 不参与「是否同机」的判定。

### 1.5 创建顺序与 fsync（A 阶段重排）



```
A0  U 门（Amd06 §2.3）+ I 门（Amd06 §1.4，对本轮之前的残留）
A1  N = max(既有 .alloc/v*.intent, 可解析 v*.intent.tmp, v*.intent.claim, quarantine/*.q,
            work-model.v*.json, pointer.workModelRef) + 1
      ← claim 进入 max：占号即已消耗，即使后续什么都没写成
A2  O_CREAT|O_EXCL 创建 v<N>.intent.claim.<hh16>.<pid>.<stamp>.<prec>
      → **一次性写全内容**（单次 write，长度必须等于序列化结果；禁止分段追加、禁止「先建后补」）
      → fsync(claim file) → fsync(.alloc dir)
      ├─ 内容完整 + 两次 fsync 成功 → claim 已确认，N 视为已占用
      ├─ 内容不完整 / 解析失败 → OWNERSHIP_UNVERIFIABLE：N 已消耗且**阻断整轮分配**；不建 tmp；人工移出后才恢复
      └─ fsync 失败 → ALLOCATION_DURABILITY_UNKNOWN；不建 tmp；N 不宣称（内容完整则可下轮重试）
A3  O_CREAT|O_EXCL 创建 v<N>.intent.tmp → 写 AllocIntent JSON → fsync(file)
      ├─ 失败 → ALLOCATION_DURABILITY_UNKNOWN（claim 已在，N 已占；tmp 交由恢复按 §1.7 处理）
A4  rename v<N>.intent.tmp → v<N>.intent → fsync(.alloc dir)
      ├─ 失败 → 同 A3
A5  完成。claim 原地保留（不删、不改、不 rename），作为"该 N 曾分配给该进程"的永久物证
```

四条顺序约束（不可交换）：



* **claim 必须先于 tmp**：tmp 存在而 claim 不存在的组合，一律按 "身份不可证" 处理，不得事后补 claim（补写等于伪造凭据）。

* **claim 的 fsync 必须先于 tmp 的创建**：若 claim 只在 page cache 里、随后断电，磁盘上会出现有 tmp 无 claim 的孤儿 —— 正是本轮要消灭的形态。先 `fsync(file)` 再 `fsync(dir)`，两步都成功才允许建 tmp。

* **claim 的 fsync 失败不得回删 claim**：删一个可能已落盘的 claim 会让 N 变成 "看起来没被占用"，从而被重用。宁可留一个 claim 占号。



* **claim 内容必须一次写全**：内容即凭据，任何「先建空文件、稍后补内容」的写法都会留下一个内容不完整的 claim，使该 `N` 从此不可验证并阻断分配——这是把崩溃窗口从「可能误判身份」换成「必须人工处理」的有意取舍。

### 1.6 claim 自身创建过程中的崩溃（C0–C5）



| # | 崩溃点 | 磁盘状态 | 身份可证？ | 处置 |
| - | - | - | - | - |
| C0 | `O_CREAT\|O_EXCL` 之前 | 无 claim、无 tmp | — | 无残留；N 未消耗 |
| C1 | 文件已创建、内容 0 字节 | claim 名存在、内容为空 | **否**（内容不完整） | `OWNERSHIP_UNVERIFIABLE`；N 已占且**阻断整轮分配**；不建 tmp；人工移出后才恢复 |
| C2 | 内容写到一半崩溃 | 文件短于序列化长度、JSON 不可解析 | **否** | 同 C1 |
| C3 | 内容写完、`fsync(file)` 未完成 | 内容可能完整也可能残缺 | 完整 → 是；残缺 → **否** | 完整：`ALLOCATION_DURABILITY_UNKNOWN`，可下轮重试；残缺：同 C1 |
| C4 | `fsync(dir)` 失败 | 名字可能在也可能不在 | 在且内容完整 → 是；否则否 | `ALLOCATION_DURABILITY_UNKNOWN`，不建 tmp；残缺按 C1 |
| C5 | claim 完整、tmp 尚未创建 | claim 独占 | 是 | 分配未完成；N 永久占用；无 tmp 需清理 |

代价必须写明：**C1–C4 中内容残缺的所有形态都不再有"降级判定"，一律停手并阻断分配**，因为凭据是内容而不是名字，而残缺的内容无法证明创建者是谁。好处仍在——claim 没有 tmp 形态，因此不会出现"第二个无法证明创建者的残留文件"；代价是 claim 写坏一次就要人工介入一次。这是本轮明确选择的 fail-closed 方向：宁可停下，不猜。

### 1.7 claim 存在性 × tmp 状态的判定（替换 Amd06 §1.4 第 8 行）

U 门按**形态**分流：以 `.intent.tmp` 结尾者归 Amd06 §2.3（名字不合法 → `ALLOC_NUMBER_UNVERIFIABLE`）；以 `.intent.claim` 命名者归本节 J 判定（名字不合法 → J5）；`.intent`、`<N>.orphan.json`、合法 tmp/claim 直接放行。claim 名不进 U 门，否则一个坏 claim 会把整轮分配判成「编号不可验证」，错误码就指错了方向。



| # | claim | `.intent.tmp` | `.intent` | 判定 | 动作 |
| - | - | - | - | - | - |
| J1 | 有，内容完整可解析、五项一致、完整 `hostId` 与当前主机相同 | 有 | 无 | 身份可证 | 按 §1.8 判死亡证明；成立 → 隔离 tmp；不成立 → 停手 |
| J2 | 有，内容完整 | 无 | 有 | 正常完成态 | 不处理；N 占号成立 |
| J3 | 有，内容完整 | 有 | 有 | 正式文件优先（Amd05 TMP-03） | 正式 `.intent` 零改动；tmp 按 J1 判定 |
| J4 | 内容缺失 / 截断 / 损坏 / 解析失败 / 字段缺失 / 名内容冲突 / 完整 `hostId` 取不到或与当前主机不同 | 任意 | 任意 | 不可验证 | `OWNERSHIP_UNVERIFIABLE`；不隔离、不删除、不重命名、不补写、不分配；人工处置 |
| J5 | 有，但名不可解析（无法与内容关联） | 任意 | 任意 | 不可验证 | 同 J4 |
| J6 | 无 claim | 有 | 无 | 无凭据的孤儿 tmp | `OWNERSHIP_UNVERIFIABLE`；不隔离、不删、不 rename、不分配；人工处置 |
| J7 | 无 claim | 无 | 有 | 早于本文件的历史正式文件 | 按 Amd04/05/06 既有规则；不要求补 claim |
| J8 | 同 `N` 多个 claim | 任意 | 任意 | 凭据冲突 | `RECOVERY_STATE_INCONSISTENT`；停手，人工 |
| J9 | claim 的 `N`/`runId` 与 tmp 或 `.intent` 对应字段不一致 | — | — | 关联不一致 | `INTENT_CORRUPT`；停手，不隔离 |

**关联扫描的唯一规则（回答 "会不会把已提交版本误判为未完成分配"）**：



1. 扫描键只有 `N`。对每个 `N`，集合 = `claim(N) ∪ .intent.tmp(N) ∪ .intent(N) ∪ <N>.orphan.json`，一次枚举、一次判定，不做第二轮 "补扫"。

2. **分配是否完成由 `.intent` 决定，不由 claim 决定**。`intent.state ∈ {committed, lost_candidate, overtaken}` → 该 `N` 已终结：只做一致性校验（`N` 对齐、证据齐全），**永不**把该 `N` 记作 "未完成分配"，**永不**为它写 `<N>.orphan.json`，**永不**改动其 `.intent`。

3. claim 只表达两件事："这个号被谁拿走了"、"该号已被消耗"。它**不表达**"分配完成 / 未完成"。因此 "claim 还在 → 版本没做完" 是错误推理，禁止出现在实现里。

4. `intent.state == pending`，或 `.intent` 不存在但 claim 存在 → 才是 "未完成"，按 J1–J9 处理。

5. 同 `N` 出现多 claim（J8）、claim 的 `N` 与文件 `N` 不一致、claim 与 intent 的 `pid`/`runId` 不一致（J9）→ 停手，不猜哪一个是真的。

6. 已终结 `N` 上仍有残留 tmp（J3）：正式 `.intent` 零改动；tmp 仅在死亡证明成立时可隔离；隔离后该 `N` 依然视为已终结。

**J6 是用户要求第 5 点的落点，也是本轮唯一 "无法自愈" 的分支**：没有 claim 就没有凭据，凭据不可事后补写，只能人工确认后移出。它是显式的、可审计的停点，不是漏洞。

### 1.8 claim 身份 → 死亡证明（判据不变，来源换了）

**前置条件（缺一不可）**：claim 内容完整可解析、字段齐全、与文件名五项一致、完整 `hostId` 与当前主机相同。任一不满足 → `OWNERSHIP_UNVERIFIABLE`，**不进入**下面的 PID 判定。`hh16` 不参与此判定，也不参与死亡证明。

在满足前置条件后，拿 claim 的 `(hostId, pid, pidStartTime, pidStartPrecision, holderId)` 套 Amd06 §1.4 的 I1–I8：

* 完整 `hostId` 与当前主机不同 → `CROSS_HOST_UNSUPPORTED`（已在 J4 拦下，此处不重复）；
* pid 不存在（ESRCH）或僵尸 → 已死 → **允许隔离 tmp**；
* pid 存在且 `pidStartTime` 在共有精度上不等 → PID 已复用、原进程已死 → **允许隔离**；
* 相等且 `holderId` = 本人 → 跳过；≠ 本人 → `409 OWNERSHIP_HELD`；
* 不可比 / `UNKNOWN` → `OWNERSHIP_UNVERIFIABLE`，停手。

死亡证明仍只有三选一：`ESRCH ∨ 僵尸 ∨ startTime 不匹配`。硬禁令不变，并**新增一条**：`hh16` 及任何摘要、文件名、`mtime`/`ctime` 年龄、锁龄、心跳均不得作为身份或死亡依据（`hh16` 只作关联）。

### 1.9 TMP-01 重定义

旧 TMP-01 只写"A2 写入中途崩溃 → 残缺 tmp 隔离"，没写凭据从哪来，因此与 Amd06 §1.4 第 8 行直接冲突；而 Amd07 初稿又允许"名字可证"的弱凭据，两者都不成立。重定义为：

> **TMP-01**：`v<N>.intent.claim.<hh16>.<pid>.<stamp>.<prec>` 内容**完整、可解析、字段齐全**，与文件名五项全部一致，`hostId` 完整且与当前主机相同；A3 写 `AllocIntent` JSON 中途崩溃，留下残缺 `v<N>.intent.tmp`；原进程已死（ESRCH 或 `pidStartTime` 不匹配）→ 允许安全隔离：`rename` 到 `quarantine/v<N>.intent.tmp.<sha8>.<ts>.q` + `fsync(quarantine dir)` + `fsync(.alloc dir)`；claim 原地保留且零改动；`N` 不复用；正式文件零改动。

即：TMP-01 现在同时锁住两件事——**凭据必须完整可验证**（不是"名字在就行"），**死亡证明必须成立**（不是"残缺即隔离"）。claim 内容任一不满足，TMP-01 判 `OWNERSHIP_UNVERIFIABLE`，不得隔离。

### 1.10 测试（9 项，仅设计）



| ID    | 输入                                                                           | 操作      | 预期                                                         | 不变量                               |
| ----- | ---------------------------------------------------------------------------- | ------- | ---------------------------------------------------------- | --------------------------------- |
| CI-01 | claim 内容完整、五项一致、完整 `hostId` 同机（pid 9001、`startTime` 记录值），已两次 fsync；`.intent.tmp` 半截 JSON；9001 不存在 | 扫描 + 接管 | 判已死 → 隔离 tmp | claim 名 / 内容 / 位置不变；N 不复用；正式文件零改动 |
| CI-02 | 残缺 `.intent.tmp`，`.alloc` 内无对应 claim                                         | 扫描      | `OWNERSHIP_UNVERIFIABLE`；不隔离、不删、不改名、不分配                    | tmp 文件名、内容 SHA、mtime 全不变          |
| CI-03 | claim 记 pid 9001 / `N=7`，tmp 的 JSON 记 pid 9002 / `N=7`（或 tmp 名为 `v8.…`）      | 扫描      | `INTENT_CORRUPT`；停手                                        | 两文件零改动；无新 N                       |
| CI-04 | claim 名在、内容 0 字节（C1）；`.intent.tmp` 存在；claim 里的 pid 存活 | 扫描 | 内容不完整 → `OWNERSHIP_UNVERIFIABLE`；不隔离、不分配；**判活与否不改变结论** | tmp、claim 均零动作；不得凭年龄判死 |
| CI-05 | 同 CI-04，但该 pid 不存在 | 扫描 | **仍** `OWNERSHIP_UNVERIFIABLE`；不隔离 | 原稿"名可解析即判死"的预期作废；两文件零动作；N 阻断 |
| CI-06 | 名与内容身份段冲突（pid/`hh16`/`stamp`/`prec` 任一不等）；或内容缺字段；或 `hostIdHash16 ≠ sha256(hostId)[0:16]`；或完整 `hostId` 与本机不同 | 扫描 | `OWNERSHIP_UNVERIFIABLE`（J4）；三者全不动 | 审计记录冲突字段；不补写、不隔离 |
| CI-07 | claim 名可解析，但其 `ctime` 晚于同 `N` 的 `.intent.tmp`（时序倒置），或 claim 指向一个与内容无关的活 pid  | 扫描      | 停手（`OWNERSHIP_UNVERIFIABLE`）；不隔离                           | 两文件零动作；无新 N                       |
| CI-08 | `hh16` 与 `sha256(hostId)` 前 16 位相等，但内容完整 `hostId` 不同                         | 扫描      | J4 `OWNERSHIP_UNVERIFIABLE`；不得当同机                          | claim 名 / 内容零改动                   |
| CI-09 | `v7.intent` 已 `committed`，同时存在残留 `v7.intent.claim.*` 与 `v7.intent.tmp`（进程已死） | 扫描      | 正式优先：`.intent` 零改动、不写 `<7>.orphan.json`、`7` 不记为未完成；tmp 可隔离 | committed 状态与 SHA 不变；N 不复用        |

## 2. P0-02：提交点前后的失败语义

### 2.1 矛盾在哪

Amd06 §4.5 写 "任何失败路径必须保证指针文件 SHA 与失败前逐字节一致"。这在 S1–S4 与 "V1–V6 拒绝" 时成立，但在 **S5 之后**不成立：S5 的 `rename(candidate → current_run.json)` 一旦成功，指针内容就已经是候选；此时指针 SHA 天然变了。要求 "不变" 只有两种实现方式，都错：



* 把新指针改回去（回滚已提交的发布，可能让读者看到更旧的快照）；

* 或者干脆不承认 S5 已提交，恢复时再 rename 一次（重复发布）。

正确做法是把 "失败" 按**提交点**切成三段。

### 2.2 提交点定义



```
提交点 = S5 的 rename 成功且 fsync(pointer dir) 成功
```



* **提交点之前**（S1–S4 任一步失败、V1–V6 拒绝、S5 rename 前失败）：事务未提交，指针必须是旧值。

* **提交点本身不确定**（rename 成功但 `fsync(pointer dir)` 失败）：`PUBLISH_DURABILITY_UNKNOWN`，既不回滚也不重发，交恢复核验实际落盘状态。

* **提交点之后**（S5 成功、S6 失败）：事务已提交，指针就是新值，只剩 "记账" 没做完。

### 2.3 三段失败语义



| 段       | 情形                                       | 指针                             | PublishIntent                          | 候选       | 后续                                                     |
| ------- | ---------------------------------------- | ------------------------------ | -------------------------------------- | -------- | ------------------------------------------------------ |
| ① 提交点前  | S1/S2 失败、V1–V6 拒绝、S3/S4 失败、S5 rename 前失败 | SHA 逐字节不变                      | 保持原状态（无 intent 则无；有则 `pending` 不动）     | 保留，不改名不删 | 下一轮重新 prepare（新 seq），或人工                               |
| ② 提交不确定 | rename 成功、`fsync(pointer dir)` 失败        | **可能已新**                       | 保持 `pending`（不得写 committed）            | 保留       | `PUBLISH_DURABILITY_UNKNOWN`；**禁止回滚、禁止重复发布**；恢复先核验实际状态 |
| ③ 提交点后  | S5 成功、S6 写失败 / EIO                       | **确定为新值**，内容 == `candidateSha` | 保持 `pending`；**不得伪造 **`committed` | 保留（提交证据） | 恢复只补 S6；不重跑 S5                                         |

### 2.4 ② 的处理（durability unknown）



1. 立即返回 `PUBLISH_DURABILITY_UNKNOWN`，停止后续动作；不 `rename` 回旧指针，不删候选，不改 intent。

2. 恢复时的核验顺序（持权 + ctrl.lock）：

* 读 `current_run.json`，算其 SHA；

* `SHA == intent.candidateSha` 且 `pointer.seq == intent.seq` → **已提交**，按 ③ 处理（只补 S6）；

* `pointer.seq == intent.baseSeq`（仍是旧指针）且候选仍在 → 按 ① 处理（可重做 S5）；

* 两者都不成立（指针是第三个值、候选丢失、SHA 既非旧也非新）→ `RECOVERY_STATE_INCONSISTENT`，停手。

1. 无论哪支，都不得 "因为 fsync 失败就假定失败"——`fsync` 报错不等于没落盘，等于**不知道**。

### 2.4a `P == B` 不等于 "可以重开一局"

`P == B` 只说明 "指针没前进"，不足以授权重做 S5。必须**同时**满足下列全部条件，才允许按 ① 段重做 S5：



* 候选文件按原 `candidatePath` 存在，且 `SHA == candidateSha`（缺失或不符 → `CANDIDATE_CORRUPT`，按表转 `lost_candidate`）；

* `intent.state == 'pending'`（已 committed/overtaken 的，另按 ③ 或链证明处理，不得回退）；

* `intent.baseSeq == P` 且 `intent.seq == S`，并且 `S ≥ B + 1`；

* `Q ∈ {S-1, S}`：`Q == S-1` 才执行 S4，`Q == S` 直接 S5（`Q` 为其他值 → `RECOVERY_SEQ_CONFLICT`）；

* 重跑 V1–V6 全部通过：所有权 Guard（`epoch`/`holderId`/`lockGen`）与当前一致、`pointer.seq == baseSeq`、候选 SHA 与版本号校验、同 FS 校验；

* 候选 payload 的 `baseSeq` 与 `intent.baseSeq` 一致；候选文件名仍以 `<baseSeq+1>.` 开头。

任一条不成立 → 停手，指针零字节改动，不得 "重新 prepare 一个新事务" 来绕过 —— 那等于把一次未完成事务悄悄换成一次新发布。

### 2.5 ③ 的恢复：只补 S6

判定条件（全部成立才允许补）：`P == S`、`Q == S`、`pointer SHA == candidateSha`、intent `state == 'pending'`。

允许的动作只有一条：把 `pending` 原子替换为 `committed` 并写入 `pointerSha`（`tmp → fsync(file) → rename → fsync(intents dir)`）。

禁止：



* 不重新执行 S5（指针已是新值，再 rename 等于重复发布）；

* 不重新分配 seq、不新建 intent（`intents/<seq>.json` 仍全局唯一）；

* 不改 `seq/baseSeq/candidatePath/candidateSha/snapshotSha/runId/epoch/holderId/kind/workModelRef/workModelSha/createdAt`（Amd06 §4.2 全保留）；

* S6 重试失败 → 再停；intent 仍 `pending`；下一轮仍按同一判据重试；**不降级为 **`lost_candidate`（候选没丢）。

Amd05 的十三行表里本来就有 `P==S, Q==S, SHA==candidateSha → 只补 S6` 这一行；本节做的是把它从 "众多分支之一" 升级为**提交点之后唯一合法路径**，并写明 `pending` 因此有两种含义：



* (a) **未提交**：指针还没前进，或证据不足待判；

* (b) **已提交、未记账**：`P==S && Q==S && SHA==candidateSha`，只差 S6 那一笔。

两者都以 `pending` 表示 "未到终态"，区别只在指针是否已前进，判据（`P/Q/SHA`）足以区分；任何实现都不得为 (b) 伪造 `committed`，也不得把 (b) 当 (a) 回滚。

### 2.6 测试（5 项：S6-01–04 + RB-01，仅设计）



| ID    | 输入                                                                  | 操作      | 预期                                                             | 不变量                           |
| ----- | ------------------------------------------------------------------- | ------- | -------------------------------------------------------------- | ----------------------------- |
| S6-01 | S5 rename 成功 + `fsync(pointer dir)` 成功；S6 写 intent 时 EIO            | 恢复      | 判 `P==S && Q==S && SHA==candidateSha` → 只补 S6 → committed      | 不重跑 S5；指针 SHA 保持新值；无第二 intent |
| S6-02 | S5 rename 成功、`fsync(pointer dir)` 返回 EIO                            | 现场 + 恢复 | `PUBLISH_DURABILITY_UNKNOWN`；恢复核验：指针已是新值 → 按 ③ 只补 S6           | 无回滚、无第二次 rename、无新 seq        |
| S6-03 | S5 rename 前失败（`rename` 返回 ENOENT/EACCES）                            | 现场      | 指针 SHA 逐字节不变；intent `pending`                                  | 候选保留；intents 计数不变             |
| S6-04 | 补 S6 连续两次失败（第二次也 EIO）                                               | 恢复 ×2   | 两次都停在 pending；第三次仍按同一判据重试                                      | 不重复 S5、不生成新 seq、不创建第二份 intent |
| RB-01 | `P==B`、候选存在但 SHA 与 `candidateSha` 不符（另构造 `Q` 越界、Guard epoch 不符两个变体） | 恢复      | 不得重做 S5：`CANDIDATE_CORRUPT` / `RECOVERY_SEQ_CONFLICT`，按表转终态或停手 | 指针零字节改动；不新 prepare、不新 seq     |

## 3. 对前序文档的修订映射



| 前序                                      | 本文件处理                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Amd06 §1.4 第 8 行（JSON 缺字段 → 不可验证 → 不隔离） | 由 §1.7 J1–J9 取代：身份来源改为 claim；JSON 残缺本身不再是身份问题；**只有 claim 缺失 / 名不可解析 / 内容冲突**才 `OWNERSHIP_UNVERIFIABLE` |
| Amd06 §1.2 `AllocIntent` 字段             | 字段不变；但声明 "`.intent.tmp` / `.intent` 里的 `hostId/pid/pidStartTime` 仅作审计冗余，**不作判据**；判据一律取自 claim"         |
| Amd06 §1.6 解除条件                         | 保留；补 J6：无 claim 的孤儿 tmp 只能人工移出，不得补写 claim                                                              |
| Amd05 §3.5 max 集合                       | 新增成员 `v*.intent.claim`（§1.5 A1）                                                                        |
| Amd05 A1–A6                             | 由 §1.5 A0–A5 取代（claim 前置、A2 拆成 claim 与 tmp 两步）                                                         |
| Amd06 §4.5 失败四件事                        | 限定适用域：仅 "提交点之前"（§2.3 ①）；提交点之后按 §2.5，只保证 "不回滚、不重复、不伪造 committed"                                        |
| Amd06 §4.4 S6 规则                        | 保留；补 §2.5 的允许动作白名单与四条禁止                                                                                |
| Amd05 §1.4 十三行表                         | 保留；`P==S, Q==S, SHA==candidateSha` 一行补注 "含 S6 未写" 的合法原因（§2.5）                                          |
| Amd06 §1.5 死亡证明                         | 不变；只补 "身份取自 claim" 与禁止用年龄 /mtime/ 锁龄推断死亡                                                               |
| 本文件初稿 §1.3a（内容缺失 → 按「非本人」继续判） | **已作废**：内容不完整一律 `OWNERSHIP_UNVERIFIABLE`，不进入 PID 判定；`hh16` 只作关联，不作身份或死亡依据 |
| 本文件初稿 §1.6 C1–C5（名字即凭据、残缺可判死） | **已作废**：以「内容完整 + 两次 fsync」为准；残缺 claim 一律阻断分配，人工移出后恢复 |

## 4. 测试增量（14 项，本轮全部**仅设计、未执行**）



| 组             | ID          | 数量     |
| ------------- | ----------- | ------ |
| 残缺分配凭据（claim） | CI-01–CI-09 | 9      |
| 提交点后恢复（S5/S6） | S6-01–S6-04 | 4      |
| `P==B` 再验证    | RB-01       | 1      |
| 重定义（不新增计数）    | TMP-01      | 0      |
| 合计新增          |             | **14** |

## 5. 计数变化



| 批    | 原（Amd06） | 增                  | 新      |
| ---- | -------- | ------------------ | ------ |
| B-01 | 62       | +9（CI）+4（S6）+1（RB） | **76** |
| B-03 | 9        | 0                  | 9      |
| B-04 | 41       | 0                  | 41     |
| B-05 | 10       | 0                  | 10     |
| B-02 | 5        | 0                  | 5      |
| T-01 | +6       | 0                  | +6     |
| 数据安全 | 18       | +5（DS-25…DS-29）    | **23** |

## 6. 只读核验



| 项   | 结果                                                                                |
| --- | --------------------------------------------------------------------------------- |
| 代码  | 0 行改动；`server/director/kernel.ts` 17400B，mtime 仍 `Dec 11 00:55:20 2026`           |
| 账本  | `e1b_run_ledger.json` sha `9ed3e650…`、`e1b_failed_chunks.json` sha `741b8899…`，未变 |
| 作品  | 未读写；`runs/`、`current_run.json` 仍不存在                                               |
| AI  | 0 次；未触碰模型 / 网关 / 配置                                                               |
| Git | 0 次写操作（无 add/commit/push/reset/checkout）；HEAD 仍 `e3fbc08`                         |
| 文档  | 本轮新增 4 个（本文件 + E1C-12 v5 + E1C-09 v6 + E1C-10 v6）；既有文件修改 0                        |

## 7. 状态



* `CONTRACT REVIEW: PASS`（自评，待终审）；本轮已删除"文件名可作弱凭据"的路径，改为"内容完整 + 完整 `hostId` 同机"才进入身份判定

* P0-01（残缺分配身份）—— **已关闭**（claim 前置 + **内容即凭据** + 完整 `hostId` 同机 + 四道闸门 + J1–J9 + 关联唯一规则 + CI-01–09）

* P0-02（S5 后恢复语义）—— **已关闭**（提交点三分段 + ② 的核验顺序 + ③ 的只补 S6 + `P==B` 再验证清单 + S6-01–04 + RB-01）

* `DECISION FREEZE: PASS`（S-01/S-02/S-03 未改）

* `IMPLEMENTATION PLAN: PASS`（顺序未改，B-01 62 → 76）

* `CODE IMPLEMENTATION: NOT STARTED`；`TEST EXECUTION: 0`；B-01 未批准

停在此，等待终审签字。不启动 B-01。