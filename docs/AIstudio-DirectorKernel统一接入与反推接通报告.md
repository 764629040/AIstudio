# AIstudio · DirectorKernel 统一接入与反推入口接通报告

> 范围：仅本轮「最小架构调整」。不改三入口 UI，不进入 E2–E4，不修改正式作品原始数据。
> 验收对象：`rev_mxhfdaal_r091`（32.67s / 13 镜 / 5 CLIP）。

## 0. 结论

- **统一入口已建立**：`server/director/kernel.ts` 成为唯一导演核心入口，E1-A、E1-B、WorkModel 读写、任务调度都由它装配。
- **E1-B 只实现一次**：Kernel 和 `work-model-extract` 技能都只调用同一份 `work-model-extract.ts` 核心，技能不 import Kernel，Kernel 不 import 任何技能，无循环、无二次执行。
- **反推入口已真实接通**：经 `/api/reverse-lab/items/:id/director/work-model/extract` → Kernel → E1-A → E1-B，真实网关跑出 5/5 片、13/13 镜覆盖的 WorkModel，GET 可读回且 `stale=false`。
- **AI 导演 / 专业工作台：未接通，只登记**。两处事实源（剧本、分镜、镜头表）没有 E1-A 适配器，Kernel 对它们返回 `SOURCE_UNAVAILABLE / PROJECT_FACTS_ADAPTER`，能力矩阵为 `BLOCKED_*`，没有伪造任何数据。

---

## 1. 改了什么

| 类型 | 文件 | 说明 |
|---|---|---|
| 新增 | `server/director/kernel.ts`（500 行） | 唯一入口：上下文、E1-A、E1-B、WorkModel、任务调度、能力矩阵 |
| 新增 | `tools/director/run_kernel_tests.ts`（276 行） | 离线验收 15 项，不发起真实调用 |
| 修改 | `server.ts`（本轮约 +115 行） | 新增 3 条路由 + Kernel 导入；反推 workspace 只读附带 `workModel`。文件相对 HEAD 仍含前几轮未提交改动，不计入本轮 |
| 修改 | `tools/director/run_e1b.ts` | 真实执行分支与续跑分支改为经 Kernel，不再直调核心 |
| 修改 | `package.json` | 仅增 `test:kernel` 一行（其余脚本为前几轮遗留） |
| 未改 | `src/**`、`guided-director.ts`、`shot-production.ts`、`reverse-director.ts`、`l2/**`、`ai-channel.ts`、`work-model-*.ts` | UI 与既有入口实现零改动；E1-A/E1-B 核心零改动 |

新增路由：

- `GET /api/director/kernel/capabilities` — 三入口能力矩阵（缺口登记）
- `GET /api/reverse-lab/items/:id/director/work-model` — 只读取回
- `POST /api/reverse-lab/items/:id/director/work-model/extract` — 经 Kernel 执行 E1-A/E1-B（支持 `resume`、`chunkIds`）
- `GET /api/reverse-lab/items/:id/director/workspace` — 响应新增顶层 `workModel` / `workModelStale`（additive，UI 不受影响）

---

## 2. 调用关系（本轮之后，依据真实代码）

```
爆款反推（已有 UI，未改）
  ReverseLabView → api.ts → POST /api/reverse-lab/items/:id/director/work-model/extract
                               server.ts（新增）
                                 └─ buildWorkContext(mode='reverse', subject={reverseItem,id})
                                      └─ DirectorKernel.extractWorkModel
                                           ├─ ensureFacts  → work-model-deterministic.ts（E1-A）
                                           │                   └─ 只读 analysis.json + 树指纹校验
                                           ├─ runWorkModelExtract → work-model-extract.ts（E1-B）
                                           │                   └─ ai-channel.prepare/send（唯一发送路径）
                                           └─ 写 work-model.json（<lab>/_director_kernel/<id>/）
                                 └─ readWorkModel ← GET work-model（stale 校验）

AI 导演 / 专业工作台
  仍走各自既有路径（guided-director.ts / server.ts / shot-production.ts 直连 ai-channel）
  Kernel 对其返回 SOURCE_UNAVAILABLE（PROJECT_FACTS_ADAPTER 未实现）—— 未接通，已登记
```

调度方向：`entry → kernel → core`；`kernel → dispatcher → skill-registry → register-builtin → skills/*` 是单向链，技能只依赖 core。

---

## 3. Kernel 契约要点

- `WorkContext{ mode, activeRoot, subject, auditKey, objective, roleHint, params }`，`auditKey` 由 subject 推导，篡改即 `CROSS_WORK_CONTEXT` 拒绝。
- 入口/作品类型错配直接 `INVALID_CONTEXT`：反推只收 `reverseItem`，AI 导演与工作台只收 `project`。
- 落盘统一在 `<lab>/_director_kernel/<auditKey>/`：`e1a_deterministic_base.json`、`e1b_run_ledger.json`、`CH_*.json`、`work-model.json`。**不写作品目录**。
- `runTask(ctx, task)` 强制 `task.itemId === auditKey`，并注入 `activeRoot`；跨作品任务拒绝。
- `mergeStatus` 恒为 `NOT_MERGED_E1C_PENDING`、`kernel.mergeImplemented=false`，E1-C 之前不假装已归并。

### 循环调用如何被排除

| 检查 | 结果 |
|---|---|
| `skills/work-model-extract.skill.ts` 是否 import kernel | 否 |
| `kernel.ts` 是否 import `./skills/*` | 否 |
| E1-B 核心定义份数 | 1 份（`work-model-extract.ts`），技能与 Kernel 都是调用方 |
| 技能经 dispatcher 被调度时是否回调 Kernel 重跑 | 否：技能只调 core |

对应断言：`K-02`（源码级）+ `K-09`（行为级，Kernel 调用一次即得 WorkModel）。

---

## 4. 真实验收（反推入口 → Kernel）

**执行方式**：`POST .../work-model/extract`（服务 `localhost:4000`，网关 `127.0.0.1:18766`，模型 `hy4flash-free`）。

首轮结果：

| 分片 | 状态 | 尝试 | 请求字节 |
|---|---|---|---|
| CH_01 | FAILED | 3 | 4530 |
| CH_02 | SUCCEEDED | 1 | 4828 |
| CH_03 | SUCCEEDED | 1 | 4450 |
| CH_04 | SUCCEEDED | 1 | 2782 |
| CH_05 | SUCCEEDED | 1 | 4122 |

CH_01 三次均被网关响应流在 65534–65535 字节截断（`'utf-8' codec can't decode ... unexpected end of data`），属既有环境缺陷（不改网关）。

经同一路由 `resume=true` 断点恢复：CH_01 第 2 次尝试成功，CH_02–05 全部跳过（0 次新调用），总计真实调用 7 + 2 = 9 次尝试。

最终：

- `coverage 13/13`，`complete=true`；`5/5` 片 SUCCEEDED；模型 `hy4flash-free`
- `openQuestions 12`，`warnings 0`，`mergeStatus=NOT_MERGED_E1C_PENDING`
- `analysisSha256=527776d5…`、`treeFingerprint=551e128e…` 与生成前一致
- GET work-model：`ok=true`、`stale=false`、`ledgerSummary{chunks:5,succeeded:5,wholeFilmL2:measured 12139B}`
- workspace 路由已附带 `workModel`（非 null）

**只读证明**：执行前后 `analysis.json` sha256 均为 `527776d5a740463fc5ab714b55ac2d3820ebb5b94b4c9d429ad57834980beeba`，作品目录仍为 10 个文件；Kernel 产物全部落在 `_director_kernel/`。

---

## 5. 三入口能力矩阵（缺口登记）

| 能力 | 爆款反推 | AI 导演 | 专业工作台 |
|---|---|---|---|
| 确定性事实（E1-A） | READY | BLOCKED_SOURCE_UNAVAILABLE | BLOCKED_SOURCE_UNAVAILABLE |
| 分片理解（E1-B） | READY | BLOCKED_DEPENDENCY | BLOCKED_DEPENDENCY |
| WorkModel 读取 | READY | BLOCKED_DEPENDENCY | BLOCKED_DEPENDENCY |
| Skills 调度 | READY（既有局部镜头导演） | NOT_WIRED | NOT_WIRED |
| AI 通道 | READY | READY（直连，未过 Kernel） | READY（直连，未过 Kernel） |

AI 导演与专业工作台的缺口（不得当作已接通）：

1. 事实源不同：两者没有 `analysis.json`，事实来自 S2 剧本、S5 分镜、镜头表。需要新增「项目事实适配器」把剧本/分镜映射成 `E1ADeterministicBase` 等价结构（镜头时间、对白、提示词快照）。
2. 时间码口径不同：项目侧没有 `SS:CC` 时间码，需先定义镜头时长来源与累计校验规则，否则 E1-A 的 D1 判据无法复用。
3. 直连调用仍在：`guided-director.ts` 5 处、`server.ts` 6 处、`shot-production.ts` 1 处仍直接调 `callStudioTextAI`；这些属业务写作能力，是否迁入 Kernel 需按「是否涉及镜头/人物/连续性事实」逐条判定，本轮不动。
4. 因此 `K-06`/`K-08` 断言它们会拿到 `SOURCE_UNAVAILABLE` 且零调用，防止未来误接时静默伪造。

---

## 6. 回归结果

| 套件 | 结果 |
|---|---|
| `test:kernel`（新增） | 15/15 PASS |
| `test:e1a` | 25/25 PASS |
| `test:director` | 23/23 PASS |
| `test:local-director` | 26/26 PASS |
| `test:boundary` | 40/40 PASS |
| `test:local-concurrency` | 13/13 PASS |
| `test:local-recovery` | 52/52 PASS |
| `test:e1b`（`E1B_REUSE=1`，复用真实账本） | 18/18 PASS |
| `tsc --noEmit` | 通过 |

---

## 7. E1-C 的前置条件（未开工）

- WorkModel 已固定 `mergeStatus=NOT_MERGED_E1C_PENDING`，E1-C 的输入就是这份 `chunks[] + source`，不需要再动入口。
- 12 条 openQuestions 分散在各片，归并时必须按 `clipId → shotIds` 聚合，不能按分片数组位置拼接。
- 同一 CLIP 既可能一片成功，也可能被按镜头降级成多片（历史账本里 CH_02 出现过 4 个降级子片），E1-C 必须以 `clipId` 为聚合键、以 `degradedFrom` 识别父子关系。
- 网关 64KB 截断仍会造成单片失败；E1-C 不应把「片失败」当作「作品理解失败」，应在归并层标记缺口。

---

## 8. 运行状态说明

为使新路由生效，开发服务已以 `PORT=4000` 重启（`npm run dev`，日志 `/tmp/ai-studio-dev.log`），`http://localhost:4000` 返回 200。未改端口号、未改网关、未改模型配置。
