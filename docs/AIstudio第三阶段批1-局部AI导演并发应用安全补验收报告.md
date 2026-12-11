# 局部 AI 导演 · 同一提案并发应用安全补验收报告

- 验收轮次：第三阶段第一批局部 AI 导演 · 最后一项工程安全补验收
- 验收时间：2026-12-10
- 工程根：`/Volumes/SD/VSCode/豆包/AIstudio`
- 范围：只核查/加固「同一 proposalId 被两个请求同时应用」这一竞态边界；不重新开发功能，不重复大规模审计。

---

## 1. 是否发现并发应用竞态

**结论：加固前代码存在结构性 TOCTOU（检查-再-执行）竞态隐患；单进程当前运行方式下未观测到实际重复写入，但安全保证是隐式的、不充分的。**

加固前 `applyShotRevision` 的时序为：

1. `loadProposal` 读取提案，状态为 pending；
2. 通过归属 / 状态 / 指纹校验；
3. `applyUpdatedShotsToReverseItem` 写作品并生成快照；
4. `markProposalApplied` 在写入成功后才把状态翻转为 applied。

即「应用权申领」发生在受保护资源（作品 + 快照）变更**之后**，临界区内没有任何原子占位。

### 实际交错可能性核查

- **单进程（当前部署方式）**：`applyShotRevision` 及其调用的 `applyUpdatedShotsToReverseItem` / `saveItemRecord` 全部为同步函数，Node 事件循环不会在同步函数内部抢占；两个 HTTP 处理在单进程内实际串行执行。按现状运行，单进程内不会出现两个请求同时通过检查并重复写入。
- **隐患窗口**：一旦该链路未来引入任何 `await`（异步 I/O、AI 回包等待等），或部署为多进程 / 多实例，就会退化为真实竞态：A、B 同时读到 pending → 分别通过状态检查 → 各自写作品、各自生成快照 → 重复应用。
- **多进程**：提案记录是普通 JSON 文件，读-改-写没有文件锁；跨进程并发下上述 TOCTOU 真实存在，**本轮未覆盖、也不在本轮声称已解决**。

## 2. 根因

1. 状态校验与应用权申领分离：先读后判，写入后才翻转状态，中间窗口可被第二个请求穿过。
2. 没有申请阶段的原子占位（claim）；第二个并发请求无法从服务端记录上看到「该提案正在被处理」。
3. 进程内缺少显式互斥标记；安全完全依赖「链路恰好是同步的」这一偶然前提。

## 3. 代码加固与改动文件

采用最小加固，未引入新架构，未破坏既有提案状态机、版本快照与恢复逻辑。

### 3.1 `server/director/local-proposal-store.ts`

- `ProposalStatus` 新增瞬态 `applying`（pending → applying → applied / rejected）。
- 新增进程内处理中集合 `inFlightProposalIds` 及访问函数 `isProposalInFlight / markProposalInFlight / releaseProposalInFlight`。
- 新增 `claimProposalForApply(activeRoot, proposalId)`：
  - 从磁盘重载记录；`applied`→`ALREADY_APPLIED`，`rejected`→`REJECTED_PROPOSAL`，`applying`→`ALREADY_APPLIED`，其他非 pending→`INVALID_PROPOSAL`；
  - 内容为空→`INVALID_PROPOSAL`；
  - 校验通过后原子落盘为 `applying`（临时文件 + `renameSync`，与既有 `persist` 一致），返回记录。
- 新增 `rollbackClaimToPending(activeRoot, proposalId, reason)`：申领后、写入前校验失败时把占位回滚为 pending，避免提案被永久卡死并留失败原因。

### 3.2 `server/director/local-shot-director.ts`

- `applyShotRevision` 调整为：
  1. 进程内互斥标记检查（`isProposalInFlight`），重复进入直接拒绝；
  2. `claimProposalForApply` 先申领应用权、原子占位；
  3. 归属（作品 / 镜头 / 类型）、镜头存在性、指纹过期校验；写入前失败一律回滚 pending 并抛出原错误；
  4. 字段隔离补丁 + 复用既有 `applyUpdatedShotsToReverseItem` 写作品与快照；
  5. 成功后 `markProposalApplied`；`finally` 释放进程内互斥标记。
- 未改动：提案生成链路、调度器复用、字段隔离规则、快照与恢复函数。

### 3.3 其他

- `package.json` 新增可重复执行的脚本：`test:local-director`、`test:local-concurrency`。

### 3.4 适用边界（必须如实标注）

- 本轮加固中的进程内互斥标记与磁盘 CAS 占位，**只保证单进程内不重复应用**；不是跨进程原子锁。
- 若未来多进程 / 多实例部署，仍需文件锁（flock）或数据库乐观锁（版本号 compare-and-swap）兜底；本轮未实现，也不把进程内锁描述为跨进程原子锁。

## 4. 并发测试是否真实制造了竞争条件

**说明（诚实性边界）**：当前 Node 单进程 + 同步应用链路无法制造线程级真正交错；测试不冒充这一点。测试在真实后端函数、真实提案持久化、真实快照链路上，覆盖了临界区守卫在重复 / 并发进入时的行为：

- 先由两个独立观察者分别 `loadProposal`，确认二者初始都读到 pending（复现旧模型下 TOCTOU 的起点）；
- 8 个指向同一 `proposalId` 的应用请求经 `queueMicrotask` 在同一轮事件循环中同时排队进入应用流程；
- 断言最终持久化结果：成功数、拒绝数、字段写入、快照条数、提案终态与审计记录。

测试文件：`tools/director/run_local_director_concurrency_tests.ts`（独立临时目录 `mkdtemp`，不写正式作品）。

## 5. 两个请求的实际返回结果

8 路并发实测结果：

| 项目 | 实际结果 |
| --- | --- |
| 成功应用请求 | 1 路 fulfilled |
| 被拒绝请求 | 7 路 rejected，错误码全部为 `ALREADY_APPLIED`（「该提案正在处理中 / 已应用，请勿重复提交」） |
| 串行二次应用（C12） | 拒绝，`ALREADY_APPLIED` |

## 6. 最终写入次数与快照数量

| 验收项 | 预期 | 实测 |
| --- | --- | --- |
| 有效作品写入次数 | 1 | 1（静态目标字段被写入一次） |
| 有效版本快照新增 | 1 条 | 1 条（版本 1→2） |
| 落盘快照文件 | 与版本记录一一对应、无多余快照 | 2 文件 = 2 版本（v1 初始快照在首次落盘时补写，不计入本次应用新增） |
| 提案最终状态 | `applied` | `applied` |
| 审计记录 | 含应用镜头 + 应用时间 | 含 `CLIP_01` 与 `decidedAt` |
| 动态字段 / 其他镜头 | 不发生非预期变化 | 动态正文与 CLIP_02 均保持原值 |

## 7. 原有测试回归结果

| 测试 / 检查 | 命令 | 结果 |
| --- | --- | --- |
| 并发专项（新增 13 断言） | `npm run test:local-concurrency` | **13/13 PASS** |
| 局部导演专项 T01–T15（26 断言） | `npm run test:local-director` | **26/26 PASS** |
| 既有导演测试 | `npm run test:director` | **23/23 PASS** |
| 类型检查 | `npm run lint`（`tsc --noEmit`） | 0 错误 |
| 生产构建 | `npm run build` | ✓ 构建成功（仅 chunk 体积告警） |

回归确认未破坏：静态提示词修改、动态提示词修改、人工拒绝、过期提案拒绝、重复应用拒绝、历史快照、版本恢复、作品隔离（由局部专项 26 项断言覆盖）。

## 8. 正式作品数据保护结果

- 正式反推库提案目录 `_director_proposals/`：提案文件 **0** 个。
- 两个正式作品 `analysis.json` mtime 仍为 12-09 23:38 / 23:37，本轮无改动。
- 历史快照目录未删除、未覆盖、未迁移；测试临时目录用后无残留。
- 未触碰 L1/L2、正式短剧工作台、第二阶段调度架构；未接新付费模型 / API；未改 AI 通道配置；未执行 git commit / push / reset / clean；未开发全局导演、全局审片等新功能。

## 9. 最终结论

| 维度 | 结论 | 说明 |
| --- | --- | --- |
| 单进程并发应用安全 | **PASS** | 进程内互斥标记 + 磁盘 CAS 占位 + 状态机拒绝，并发重复进入只放行一个；写入 / 快照 / 终态 / 审计计数符合预期。 |
| 跨进程并发安全 | **BLOCKED（未覆盖）** | 现有进程内锁不是跨进程原子锁；多进程部署需文件锁或乐观锁，本轮不实现、不声称。 |
| 工程实现 | **PASS** | 加固最小化，未破坏状态机、快照与恢复链路；lint / 构建 / 全部既有测试通过。 |
| 数据安全 | **PASS** | 正式作品全程只读，无未授权写入。 |
| 真实 AI 修改 | **BLOCKED** | AI 通道仍不可用（127.0.0.1:18766/18765 ECONNREFUSED，无 Gemini Key）；本轮工程测试不代表真实 AI 业务验收。 |

本轮补验收到此停止，等待产品负责人验收；未自行启动下一阶段。
