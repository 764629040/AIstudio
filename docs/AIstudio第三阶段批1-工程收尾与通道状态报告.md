# AIstudio 第三阶段批 1 · 局部 AI 导演工程收尾报告：崩溃恢复安全核查与加固

> 收尾范围：仅核查并加固提案卡在 `applying` 状态时程序意外退出的恢复风险。
> 本轮不是新一轮架构重构；不修改 L1/L2 与第二阶段 Skills 调度架构，不接付费 API，不改模型与 AI 通道，不开发全局导演功能。
> 报告日期：2026-12-10。

## 0. 结论速览

| 维度 | 结果 |
| --- | --- |
| 已覆盖崩溃场景的自动恢复 | PASS |
| 既有专项 / 并发 / 调度器回归 | PASS |
| 工程类型检查与生产构建 | PASS |
| 真实 AI 修改链路 | BLOCKED（AI 通道端点不可达，与本轮工程无关，详见第 G 节边界） |
| 最终状态（工程与数据安全口径） | **PASS** |

> 说明：工程测试通过仅代表本地事务与崩溃恢复逻辑安全，**不等于**真实 AI 业务流程已通过；真实导演能力验证仍待 AI 通道恢复后进行。

---

## A. 原有崩溃恢复风险及根因

### A.1 加固前的风险清单

1. **申领后、作品写入前退出**：提案被置为 `applying` 后若进程退出，旧逻辑只能在再次进入应用流程时做三分支对账；缺少与申领时刻关联的持久化证据，且未区分「未开始」与「已完成」之外的中间态。
2. **作品/快照写入过程中退出**：旧逻辑对「作品已改但快照缺失」「快照与作品不一致」「被第三方改动」等中间态缺少明确出口，存在被错误地直接重置回 `pending`、随后盲目重试覆盖的风险。
3. **作品与快照已写完、`applied` 尚未保存时退出**：旧对账只能依据作品正文判断，未核对最新快照内容；补记审计时缺少可追溯的操作标识。
4. **内存状态不可用于崩溃恢复**：进程内 in-flight 标记仅在单进程内存中有效，进程退出后即丢失；崩溃后的状态必须以磁盘持久化证据为准，旧版本未把这一边界显式落到持久化记录上。

### A.2 根因归纳

- 应用事务由「提案 JSON + 作品 `analysis.json` + 历史快照文件」多个持久化对象组成，单文件 `tmp + rename` 的原子性**不能等同于多文件完整事务**；此前缺少按阶段留存的证据链。
- 提案状态机只区分 `pending / applying / applied / rejected`，没有「证据不足、禁止自动重试」的待人工恢复出口。
- 恢复判定只读函数返回值与当前正文，未系统回读快照文件与申领基线做交叉验证。

## B. 真实应用写入顺序（依据代码持久化路径核对）

入口：`applyShotRevision`（`server/director/local-shot-director.ts`）。真实持久化顺序如下：

1. **前置只读对账**：回读提案记录；`needs_recovery` 直接拒绝；卡在 `applying` 时先做磁盘证据对账（只读，不写作品、不生成快照）。
2. **申领应用权**：`claimProposalForApply` 在申领前记录快照文件数基线（`baselineSnapshotCount`），并把提案 CAS 落盘为 `applying`，生成本次操作唯一 `operationId`，阶段记为 `claimed`。
3. **归属与指纹校验**：作品 / 镜头 / 目标类型 / 原始提示词指纹逐项核验；任一校验失败则回滚占位到 `pending`。
4. **作品数据写入**：`applyUpdatedShotsToReverseItem` → `saveItemRecord` 先 `writeItemJsonAtomic` 原子写回 `analysis.json`（目标镜头提示词落盘）。
5. **历史快照生成**：同一 `saveItemRecord` 内随后 `syncSnapshotsToDisk`，把缺失的版本快照写入 `snapshots/<versionId>.json`；版本记录追加到作品档案。
6. **事务阶段留痕**：`markProposalPhaseWritten` 把提案阶段更新为 `written`。
7. **落账 applied**：`markProposalApplied` 写入 `status=applied`、`decidedAt`、`applyResult`（应用镜头 / 跳过镜头清单）。
8. 释放进程内互斥标记。

对照任务要求的五个时点：

| 时点 | 对应步骤 |
| --- | --- |
| 提案状态变为 applying | 步骤 2（申领落盘） |
| 作品数据写入 | 步骤 4（`analysis.json` 原子写） |
| 历史快照生成 | 步骤 5（快照文件落盘） |
| 提案状态变为 applied | 步骤 7 |
| 审计记录写入 | 步骤 7（`applyResult` / `decidedAt` 落提案记录）；提案生成阶段的调度审计另由第二阶段调度器留痕 |

> 边界：步骤 4、5 之间仍是多文件事务窗口；该窗口内崩溃落入「无法判定」分支处理，不做自动重试（见 C、D 节）。

## C. 本次实施的代码加固及涉及文件

### C.1 加固内容（最小必要改动，未重构调度架构）

1. **唯一操作标识**：每次应用生成 `operationId`（`op-<ts>-<hex4>`），记录 `proposalId / itemId / shotKey / target` 关联关系。
2. **阶段拆分与证据留痕**：提案记录新增 `phase`（`claimed → written → snapshotted → completed`）与 `evidence`（申领时快照基线数量、申领时间）。
3. **三分支磁盘证据对账**（`reconcileApplyingProposal`）：
   - **完成证据**：当前提示词等于方案新文本，且最新快照内同一镜头也是新文本 → 补记 `applied`，不回写作品、不新增快照；
   - **未开始证据**：当前仍是原文，且快照文件数未超过申领基线 → 回滚 `pending`，允许安全重试；
   - **其余中间态**（作品已改但快照缺失、快照与作品不一致、第三方改动、档案/镜头不存在等）→ 置 `needs_recovery`，禁止自动重试。
4. **启动恢复扫描**：服务启动时 `reconcileAllApplyingProposals(activeRoot)` 扫描全部卡在 `applying` 的提案；对账失败不阻塞启动。
5. **前置拦截**：`needs_recovery` 提案在再次申领前直接拒绝（错误码 `NEEDS_RECOVERY`，HTTP 400）；已应用提案重复提交仍为 `ALREADY_APPLIED`（409）。
6. **幂等对账**：恢复过程不写作品、不生成快照；重复执行扫描不产生重复写入或重复快照；`operationId` 在补记与恢复中保持不变。

### C.2 涉及文件

| 文件 | 改动 |
| --- | --- |
| `server/director/local-proposal-store.ts` | 新增 `needs_recovery` 状态、`ProposalPhase`、`ProposalEvidence`；`claimProposalForApply` 生成 `operationId` 并记录基线证据；新增 `markProposalPhaseWritten`、`markProposalNeedsRecovery`；`rollbackClaimToPending` 清理阶段；`reconcileMarkApplied` 置 `completed`；保留原有在途标记与错误类型 |
| `server/director/local-shot-director.ts` | 新增三分支对账与全量扫描；`applyShotRevision` 前置对账、申领前记基线、写入后记 `written` 阶段再落账；`needs_recovery` 前置拒绝 |
| `server.ts` | 启动阶段调用 `reconcileAllApplyingProposals`，try/catch 不阻塞启动；启动日志汇总补记 / 回滚 / 待人工恢复数量 |
| `tools/director/run_local_director_recovery_tests.ts` | 新增 F01–F08 故障注入测试（真实磁盘断言）；旧版弱断言恢复测试被替换 |
| `package.json` | `test:local-recovery` 脚本指向新恢复测试（脚本名保持不变） |

> 未改动：L1/L2 数据层、第二阶段 Skills 调度器、正式短剧工作台、模型配置与 AI 通道、前端应用按钮交互逻辑。

## D. F01–F08 故障注入测试：注入方法与实际结果

测试文件：`tools/director/run_local_director_recovery_tests.ts`。全部写入落在 `os.mkdtempSync` 独立临时目录；每条断言回读磁盘文件核验作品内容、目标词、非目标字段、其他镜头、快照数量与内容、版本号、提案状态、`operationId` 与审计记录。运行命令：`npx tsx tools/director/run_local_director_recovery_tests.ts`（npm 脚本 `test:local-recovery`）。

| 测试 | 模拟故障位置（注入方式） | 验收要求 | 实际结果 |
| --- | --- | --- | --- |
| F01 | `applying` 持久化后：直接把磁盘提案记录置为 `applying / claimed`，基线 0 | 可安全恢复，不永久卡死，允许重新应用 | **PASS**：对账回滚 `pending`；重新应用成功落 `applied`；非目标字段、其他镜头、快照基线均核验通过（F01a–h） |
| F02 | 作品写入前：同 F01 初始态，核对作品未发生写入 | 不产生作品修改，无多余快照 | **PASS**：恢复前后目标词仍为原文，动态字段未写入，快照数 0，提案回滚 `pending`（F02a–f） |
| F03 | 作品写入后、快照前：直接改写 `analysis.json` 目标词为方案新文本，不留版本/快照 | 不重复写入，进入待人工恢复，不自动重试 | **PASS**：进入 `needs_recovery` 并留痕；已落地文本未被回滚或覆盖；非目标字段、其他镜头不变；未自动补快照；再次应用被 `NEEDS_RECOVERY` 拒绝（F03a–h） |
| F04 | 快照生成后：先真实完整应用一次，再把提案退回 `applying / written` | 不重复写入、不重复生成快照 | **PASS**：对账补记 `applied`；作品、快照数、版本数均与真实应用后一致；最新快照内同一镜头为新文本；重复提交被 `ALREADY_APPLIED` 拒绝；原 `operationId` 保留（F04a–i） |
| F05 | `applied` 状态保存前：完整应用后清空提案审计字段并退回 `applying` | 识别已完成操作，审计不丢失，不重复改作品/快照 | **PASS**：补记 `applied`；`applyResult.appliedShotIds`、`decidedAt` 补齐；`operationId` 保留；阶段 `completed`；快照不新增（F05a–f） |
| F06 | 恢复过程中再次崩溃：先退回 `applying`，第一轮恢复补记后再次退回 `applying`，二次恢复 | 再次恢复仍然安全 | **PASS**：两轮恢复均只补记 `applied`；作品内容、快照数前后一致；最终 `applied`（F06a–e） |
| F07 | 重复执行恢复检查：对 `pending / applied / needs_recovery` 三类状态连续扫描三次 | 无任何重复副作用 | **PASS**：第二、三次扫描待处理项为 0；快照数量、作品内容不变；待人工恢复提案状态保持（F07a–e） |
| F08 | 无法确定写入结果：中断期间第三方把目标词改成既非原文也非方案的内容 | 进入 `NEEDS_RECOVERY`，不自动重试，不猜测覆盖 | **PASS**：进入 `needs_recovery`；第三方文本原样保留；未自动生成快照；再次应用被拒绝（F08a–e） |

汇总：**52 项断言全部通过（52/52）**。

## E. 作品、快照、提案与审计一致性证据

每个故障场景在注入前后均做以下磁盘核验（测试内 `check` 断言）：

- **作品内容**：目标镜头提示词与方案新文本 / 原文 / 第三方改动逐一比对；
- **非目标字段**：静态目标不改动 `videoPrompt`；动态目标不改动 `imagePrompt`；
- **其他镜头**：`CLIP_02` 静态/动态词与中断前一致；
- **快照文件数量**：对比申领基线与恢复前后磁盘 `snapshots/*.json` 数量；
- **快照内容**：读取最新快照文件，定位同一镜头比对提示词；
- **版本号**：恢复前后 `item.versions` 长度一致，不新增截断；
- **提案状态**：`pending / applying / applied / needs_recovery` 与对账分支一致；
- **operationId**：申领、补记、恢复全链路保持同一标识，不被替换；
- **审计记录**：`applied` 提案含 `appliedShotIds` 与 `decidedAt`；待人工恢复提案含 `recoveryNote`。

实测一致性结论：作品数据与历史快照未出现无法解释的不一致；完成分支不会二次写作品或二次出快照；未开始分支不残留新增快照；中间态不被猜测性重试。

## F. 回归测试结果

| 命令 | 结果 |
| --- | --- |
| `npm run test:local-concurrency` | 13/13 通过（C01–C12） |
| `npm run test:local-director` | 26/26 通过（T01–T15） |
| `npm run test:director` | 23/23 通过（调度器 / 技能画像 / 依赖拓扑等） |
| `npm run lint`（`tsc --noEmit`） | 通过，无类型错误 |
| `npm run build`（vite build） | 构建成功（仅既有 chunk 体积提示，无报错） |

恢复专项：`npm run test:local-recovery` 52/52 通过。

## G. 正式作品数据保护结果

- 正式剧库反推根目录：`/Volumes/SD/VSCode/豆包/AI 短剧/.director_reverse_lab`。
- `_director_proposals` 目录：**0 个提案文件**。
- 两部正式作品 `analysis.json` 修改时间保持 Dec 9 23:37 / 23:38，本轮未被写回。
- 快照目录各仅保留 `ver_1_initial.json`，未新增或覆盖快照。
- 本轮全部写入测试使用独立 `mkdtemp` 临时目录；未删除、迁移或覆盖任何历史作品。

### 通道状态（边界说明，不在本轮加固范围）

AI 通道配置端点 `127.0.0.1:18766` / `18765` 仍为连接拒绝，无可用 `GEMINI_API_KEY`；本轮未更换模型、未改端口、未购密钥、未接付费 API、未伪造 AI 回复。七项真实导演能力验证与完整 AI 导演工作流留待通道恢复后进行。

## H. 最终状态

- **工程与数据安全口径：PASS。** 已覆盖的崩溃场景（申领后写入前、写入/快照过程中、落账前、恢复中再崩溃、重复扫描、第三方不一致）均可安全处理；证据充分才自动补记，证据不足进入 `needs_recovery` 等待人工核查，恢复过程幂等。
- **未覆盖边界（诚实声明）**：
  1. 跨进程 / 多实例并发仍依赖后续文件锁或乐观锁兜底；本轮为单进程单链路验证；
  2. 多文件事务（提案 JSON + `analysis.json` + 快照文件）在文件系统层面不具备跨文件原子性，本轮以证据对账与待人工恢复出口兜底，不宣称强一致事务；
  3. 崩溃在「`analysis.json` 已写、快照未补写」之间时对账判 `needs_recovery`，快照缺失由既有完整性审计与下次保存补写流程处理；
  4. 真实 AI 修改业务链路因通道 BLOCKED 未做端到端验证。
- **人工处理要求**：出现 `needs_recovery` 提案时，需人工对照作品正文与历史快照核查，确认后再决定是否手动重放或回滚；系统不会自动重试覆盖。

本轮工程收尾到此停止，等待产品负责人验收。
