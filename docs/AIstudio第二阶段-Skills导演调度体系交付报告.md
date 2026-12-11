# AIstudio 第二阶段 · Skills 驱动统一 AI 导演执行体系 · 交付验收报告

- 交付时间：2026-12-10
- 工程根：`/Volumes/SD/VSCode/豆包/AIstudio`
- 阶段范围：阶段 A（注册/执行/调度/审计）、阶段 B（剧情理解 Skill 复用补强）、阶段 C（真实反推链路验证）、阶段 D（模型画像与规划接口）
- 验收口径：**PASS**（真实实现且证据闭合）/ **FAIL**（应有而缺失或未跑通）/ **BLOCKED**（受 AI 通道、密钥或上游证据限制，暂不能判通过）。调用成功不等于分析正确；离线测试通过不等于真实媒体验收通过。
- 数据保护：未修改任何正式剧库、历史 L2 记录、`analysis.json`、`review_findings.json`；新产物仅落在 `server/director/`、`tools/director/` 与 `tools/director/output/`。

---

## 0. 结论速览（验收总表）

| 验收维度 | 结论 | 代码位置 / 证据 |
| --- | --- | --- |
| 代码实现 | **PASS** | 阶段 A–D 共 15 个新 TS 模块、约 2844 行；非文档占位，处理器为真实函数（见 §4 清单） |
| 自动化测试 | **PASS** | `tools/director/run_tests.ts`：23/23 PASS；覆盖注册、调用、传递、隔离、失败恢复、调度重规划、规划规则 |
| 调度验证 | **PASS（离线机制）** | 调度器按清单声明标签匹配 + 依赖拓扑 + 中间结果重规划；`verify_reverse_chain.ts` 4 项检查全 true |
| 剧情理解（真实媒体） | **BLOCKED** | 7 条视频新鲜运行全部 `INSUFFICIENT_EVIDENCE`：AI 网关连接拒绝且无 Gemini 密钥；基线指标仅作历史快照，未调口径、未删样本 |
| 业务验证（真实反推链路） | **BLOCKED（离线链路 PASS）** | 离线调度/隔离链路 PASS；真实画面与对白理解依赖不可用的 AI 通道，通道恢复后须重跑评估 |
| 数据保护 | **PASS** | L2 历史记录 14 份、受保护档案 4 份未被覆盖；跨作品审计写入/读取均被拦截 |
| L2 独立界面关闭 | **PASS** | 导航/菜单/业务流程/直连 URL 均无入口；真实 GUI 核验（含绕过路径与调试正对照）；后端引擎、模型、历史结果与调试代码保留 |
| AI 通道诊断 | **BLOCKED** | 现有本地网关 18766/18765 进程均未监听；无 `GEMINI_API_KEY`；未引入付费 API/密钥；证据见附录 C |
| 真实媒体验收（7 视频） | **BLOCKED** | 新鲜运行 7/7 `INSUFFICIENT_EVIDENCE`，逐条记录见附录 C；基线指标原样保留为历史快照 |

> 关键阻塞：当前 `.studio_ai_channel.json` 指向 `http://127.0.0.1:18766`，实测连接拒绝（HTTP 000）；环境无 `GEMINI_API_KEY`。剧情理解的多模态画面/对白理解在通道恢复前无法验收。

---

## 1. Skills 运行架构说明

### 1.1 分层结构

```
业务入口（反推工作台 / 向导 / 后续反推任务）
        │  只传入任务上下文（任务类型、意图、约束、输入），不拼装 Markdown 技能文本
        ▼
┌─────────────────────────────────────────────────────────┐
│ AI 导演核心（server/director/）                          │
│  ├─ skill-registry  注册与发现（四分区统一管理）          │
│  ├─ skill-runtime    统一执行接口与结果状态机              │
│  ├─ dispatcher      规划 → 执行 → 中间结果判断 → 重规划  │
│  ├─ skill-audit      审计留痕、作品隔离、故障恢复           │
│  ├─ model-profiles  模型能力画像 + 生成单元规划接口        │
│  └─ skills/         可执行技能实现（剧情/人物/对白/情绪/汇总）│
└─────────────────────────────────────────────────────────┘
        │  复用既有工程，不重造引擎
        ▼
  L1 时间线（tools/l1/output，只读）｜ L2 模型/校验/持久化（server/l2，只读复用）
```

### 1.2 技能分区（注册发现）

| 分区 | 来源 | 状态/权限 | 执行能力 |
| --- | --- | --- | --- |
| `default` | 官方只读 Markdown 方法论 | `read_only`，文件不可写 | 无 handler，运行时返回 `NOT_IMPLEMENTED` |
| `learned` | 自学习技能（隔离目录、版本、来源追溯） | `active` / `disabled` | 尚未接入执行适配器，无 handler |
| `independent` | 独立配方 Markdown | `read_only` | 无 handler |
| `executable` | 进程内真实可执行技能 | `active` | 有 handler，由运行时统一调用 |

- 注册表发现复用既有：`listDefaultSkillsReadonly()`、`loadLearnedSkillsRegistry()`、`listIndependentSkills()`（`server/director/skill-registry.ts`）。
- 官方族保持只读；自学习族保留版本号、来源条目、停用（`disabled`）、历史版本回退与隔离目录。
- 技能不是 Markdown 提示词片段：可执行技能以函数处理器注册，清单声明输入/输出规格、依赖、能力标签。

### 1.3 上下文隔离原则

- 每条执行记录强绑定 `itemId`；审计写入/读取跨作品直接抛错。
- 方法论可全局复用；作品剧情数据只进入本作品上下文，不跨作品回传。

---

## 2. Skill 统一接口规范

### 2.1 清单字段（`skill-types.ts`）

| 字段 | 说明 |
| --- | --- |
| `skillId` | 唯一标识 |
| `name` / `version` | 名称 / 语义化版本 |
| `zone` | 分区：default / learned / independent / executable |
| `responsibility` | 职责一句话 |
| `tags` | 能力标签（调度匹配依据，非正文正则撞库） |
| `inputs` / `outputs` | 字段规格（类型、必填、说明） |
| `dependsOn` | 依赖技能 skillId（拓扑解析） |
| `status` | active / disabled / read_only |
| `source` | 来源类型与引用路径 |
| `provenance` | 自学习追溯：来源任务、材料、上一版本、是否停用 |
| `handler` | 执行处理器（缺省即资料型技能） |

### 2.2 结果状态机（`skill-runtime.ts`）

| 状态 | 触发条件 |
| --- | --- |
| `NOT_FOUND` | 注册表中无此技能 |
| `NOT_IMPLEMENTED` | 清单存在但无可执行处理器（仅资料/方法论） |
| `RUNNING` | 执行中（审计快照） |
| `SUCCEEDED` | 执行链路成功；结论可靠性另由 `evidence` / `confidence` / `humanReview` 表达 |
| `FAILED` | 处理器异常、校验不通过、通道错误、必填输入缺失 |
| `NEEDS_REVIEW` | 结果需要人工确认（`humanReview.required=true, state=pending`） |
| `INSUFFICIENT_EVIDENCE` | 证据不足，不得作为下游结论依据 |

### 2.3 结果信封

`SkillResult` 含：状态、技能 ID/版本、原因、输入摘要（键名+来源，不落剧情原文）、结构化输出、证据条目、置信度（0–1）、错误（消息/码/尝试次数）、人工确认状态、起止时间与耗时。

输入规格校验：必填字段缺失时不进入处理器，直接 `FAILED(INPUT_MISSING)`。

---

## 3. AI 导演调度机制

### 3.1 规划（`dispatcher.ts → planTask`）

1. 读取任务类型、意图、约束，转为能力标签集合。
2. 清单声明标签交集匹配；排除 `disabled`。
3. 递归展开 `dependsOn` 依赖。
4. 拓扑排序确定执行顺序。

### 3.2 执行与重规划

- 上游成功输出注入下游 `upstream`；证据不足/待复核/失败的技能进入阻塞集合。
- 每步完成后调用重规划钩子：依据中间结果（如低置信度、证据缺口）追加步骤、跳过下游。
- 阻塞规则：
  - `SUCCEEDED` → 输出进入上游池；
  - `NEEDS_REVIEW` / `INSUFFICIENT_EVIDENCE` → 下游连带阻塞；
  - `FAILED` / `NOT_FOUND` / `NOT_IMPLEMENTED` → 下游连带阻塞。
- 调度过程全程审计：任务目标、选择原因、输入摘要、结果、证据、状态、错误、重试、人工确认。

### 3.3 故障恢复（`skill-audit.ts`）

- 审计落盘：`<反推库根>/_director_audit/<itemId>/task-<taskId>.json`。
- 未收尾任务（无 `finalStatus`、残留 `RUNNING` 步骤）可由 `recoverPendingTasks()` 枚举；重启后不把残留步骤误判为成功。

---

## 4. 已实现 Skills 清单及状态

### 4.1 可执行技能（executable）

| skillId | 名称 | 版本 | 依赖 | 状态 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `executable:story-understanding` | 剧情理解（L2 增强） | 2.1.0 | — | **已实现；真实媒体验收 BLOCKED** | 分层理解：整体故事 → 局部事件 → 段落边界 → 段落关系 → 镜头关联；帧/音轨证据采集；复用 L2 校验与版本持久化 |
| `executable:character-analysis` | 人物出场分析 | 1.0.0 | story | PASS（离线派生） | 归纳人物在段落中的出场归属 |
| `executable:dialogue-analysis` | 对白分析 | 1.0.0 | story | PASS（离线派生） | 提取承载对白的段落与台词证据 |
| `executable:emotion-continuity` | 情绪连续性检查 | 1.0.0 | story | PASS（离线派生） | 相邻段落情绪衔接，标记潜在断点 |
| `executable:synthesis` | 分析结果汇总 | 1.0.0 | story/character/dialogue/emotion | PASS（离线派生） | 汇总各技能输出为完整分析结果 |

### 4.2 资料型技能（已发现，未实现执行）

- `default` 族：官方 Markdown 方法论，只读，运行时 `NOT_IMPLEMENTED`。
- `learned` 族：当前学习库为空（沿用第一阶段盘点结论）；有记录后按隔离/版本/追溯接入。
- `independent` 族：独立配方 Markdown，`read_only`。

### 4.3 证据采集与稳健解析（支撑模块）

- `skills/evidence-collector.ts`：逐镜头代表帧抽取、音轨提取、媒体探测（ffmpeg/ffprobe）。
- `skills/robust-json.ts`：多候选 JSON 提取、截断文本最小修复、缺键兜底解析；解析失败返回 `null`，不伪造结果。

---

## 5. L2 剧情理解 Skill 验收报告（阶段 B）

### 5.1 复用与不重复开发

- 复用 `server/l2/`：L1 读取、指纹、确定性校验、版本持久化（`saveL2Analysis`）、评估器（`evaluateL2`）。
- 未重写剧情分析引擎；未修改 L1 算法、未覆盖历史 L2 记录。

### 5.2 证据补强（相对第一阶段纯文本链路）

| 证据类型 | 实现 | 本次实际采集 |
| --- | --- | --- |
| 原视频画面证据 | 每镜头中点抽帧（480 宽 JPEG） | 7 条视频帧目录均已生成 |
| 对白/声音证据 | 音轨提取（16kHz 单声道 m4a）→ 独立转写通道 | 7 条音轨已提取；转写因无 Gemini 密钥未完成 |
| 人物/动作证据 | 局部事件层逐镜头批次多模态归纳 | 通道阻塞，未产出 |
| 剧情事件证据 | 整体故事层 + 局部事件层 | 通道阻塞，未产出 |
| 段落边界 / 关系判断 | 文本层基于 1+2 结果产出段落与关系 | 通道阻塞，未产出 |
| 镜头关联 | 段落 `relatedShotIds` 回链 L1 真实 shotId，后端确定性校验 | 校验器复用既有实现 |

### 5.3 7 条真实视频逐条结果（新鲜运行）

| 视频 ID | 新鲜运行状态 | 置信度 | 既有基线（只读快照） |
| --- | --- | --- | --- |
| rev_mxc | INSUFFICIENT_EVIDENCE | 0 | 5 段 / 4 关系 |
| yn_fd3 | INSUFFICIENT_EVIDENCE | 0 | 1 段 / 0 关系 |
| yn_087 | INSUFFICIENT_EVIDENCE | 0 | 1 段 / 0 关系 |
| bvdv | INSUFFICIENT_EVIDENCE | 0 | 1 段 / 0 关系 |
| longtake_a | INSUFFICIENT_EVIDENCE | 0 | 1 段 / 0 关系 |
| longtake_b | INSUFFICIENT_EVIDENCE | 0 | 1 段 / 0 关系 |
| longtake_c | INSUFFICIENT_EVIDENCE | 0 | 1 段 / 0 关系 |

### 5.4 基线指标（历史 L2 记录 vs 独立标注；口径未调整）

| 指标 | 总体值 | 说明 |
| --- | --- | --- |
| 边界 F1 | 0 | 标注边界 6 条，TP=0 / FN=6 / FP=4 |
| 镜头关联 meanShotF1 | 0.8331 | — |
| 关系准确率 | 0 | 关系 GT 未命中 |
| 虚构段落 | 0 | — |
| 非法镜头引用 | 0 | — |

逐视频基线：

| 视频 | 边界 F1 | 关联 F1 | 关系准确率 | 虚构 | 非法引用 |
| --- | --- | --- | --- | --- | --- |
| rev_mxc | 0 | 0.6732 | 0 | 0 | 0 |
| yn_fd3 | 0 | 0.4921 | 0 | 0 | 0 |
| yn_087 | 0 | 1.0 | null | 0 | 0 |
| bvdv | 0 | 0.6667 | 0 | 0 | 0 |
| longtake_a | 0 | 1.0 | null | 0 | 0 |
| longtake_b | 0 | 1.0 | null | 0 | 0 |
| longtake_c | 0 | 1.0 | null | 0 | 0 |

> 说明：以上为第一阶段历史记录的离线快照，**不计入本阶段验收**。本阶段未通过修改统计口径、删除困难样本或降低验收要求制造 PASS；真实媒体验收在 AI 通道恢复后重跑 `tools/director/evaluate_stage2.ts`。

### 5.5 已修复的工程问题

- 模型输出截断：新增截断 JSON 最小修复 + 多候选解析（`robust-json.ts`）。
- 结构化解析不稳定：解析失败显式返回 `null`，上层判证据不足/失败，不静默修补。
- 通道瞬时故障：分层理解文本层保留 2 次有限重试（与既有 L2 引擎一致），不无限重试。

---

## 6. 真实技能调度运行记录（阶段 C）

脚本：`tools/director/verify_reverse_chain.ts`；报告：`tools/director/output/stage3_chain.json`。

- 两个独立测试作品 `item_alpha`（rev_mxc）、`item_beta`（yn_fd3）分别走完整导演链路。
- 实际调度记录：
  - 每个作品仅执行 `executable:story-understanding`；其余 4 个派生技能因上游证据不足被连带阻塞。
  - 执行技能来自注册表（非 Markdown 拼接）。
  - 未固定顺序执行全部技能：计划 5 项，实际执行 1 项。
  - 中间结果（证据不足）触发下游阻塞。

| 检查项 | 结果 |
| --- | --- |
| 导演实际调用了注册表技能 | PASS |
| 不是固定顺序执行全部技能 | PASS |
| 中间结果影响后续调度 | PASS |
| 两作品审计上下文无污染 | PASS |

- 链路结论：离线调度机制 **PASS**；真实媒体验收 **BLOCKED**。

---

## 7. 不同作品上下文隔离验证

| 验证点 | 证据 |
| --- | --- |
| 跨作品审计写入被拦截 | `DirectorAuditStore` 写入 `item-alpha` 记录到 `item-beta` 仓库时抛错（测试用例「跨作品审计写入被拦截」PASS） |
| 跨作品审计读取被拦截 | `loadAuditTask` 归属不一致抛错（测试用例 PASS） |
| 审计记录不串作品 | `stage3_chain.json`：A 记录不含 `yn_fd3`，B 记录不含 `rev_mxc` |
| 持久化隔离 | L2 按 `sourceVideoId` 目录隔离；证据目录按作品 ID 隔离；恢复枚举按作品归属 |

---

## 8. 模型能力画像与生成规划接口（阶段 D）

### 8.1 模型能力画像（`model-profiles.ts`）

`ModelCapabilityProfile` 字段：模型名、版本、单次时长上限、参考图能力、音频能力、其他限制、来源与更新时间。

- 画像仅用于导演规划，**不接入图片/视频生成 API**。
- 当前通道模型名来自配置；时长上限、参考图/音频能力在未实测前标 `null / unknown`。
- 视频生成模型为占位画像（未接入），明确标注「本阶段不接入付费视频生成 API」。

### 8.2 生成单元规划接口

`planGenerationUnits(segments, maxUnitSec)`：

- 以剧情段落边界为首要依据，不按固定秒数机械切割。
- 相邻短段落可合并（合计不超上限）；含对白段落不与邻段合并，保证对白语义完整。
- 超长段落标注需在镜头/动作边界二次拆分。
- 每个生成单元携带：段落归属、对白完整性检查、情绪衔接上下文、镜头交接清单、独立提示词。

> 本阶段只建立规范与接口；未开发反推 UI，未扩展为独立产品。

---

## 9. 全部测试结果

### 9.1 自动化测试（`npm run test:director`）

23/23 PASS，分组：

| 分组 | 用例 |
| --- | --- |
| 注册发现 | 内置剧情技能注册、派生技能注册、资料型技能无 handler |
| 状态机 | NOT_FOUND / NOT_IMPLEMENTED / SUCCEEDED / FAILED(异常) / FAILED(输入缺失) / NEEDS_REVIEW / INSUFFICIENT_EVIDENCE |
| 隔离恢复 | 跨作品写入拦截、跨作品读取拦截、未收尾任务进入恢复清单 |
| 调度 | 标签匹配 3 项、低置信度重规划跳过下游、重规划计数、拓扑顺序、上游输出注入下游 |
| 规划 | 短段落合并、对白段落不合并、超长段落标注、视频画像占位、未接入限制记录 |

### 9.2 脚本回归

- `npx tsc --noEmit`：通过（无类型错误）。
- `tools/director/evaluate_stage2.ts`：7 视频离线基线 + 新鲜运行状态落盘。
- `tools/director/verify_reverse_chain.ts`：链路隔离与调度检查通过。

---

## 10. 遗留问题与后续建议

### 10.1 阻塞项（必须先解除）

1. **AI 通道恢复**：修复本地网关（18766/18765）或配置可用 Gemini 密钥；通道恢复后重跑 `evaluate_stage2.ts`，对 7 条视频逐条验收边界、关系、关联指标。
2. **真实媒体验收口径**：通道可用前，剧情理解 Skill 结论保持 `INSUFFICIENT_EVIDENCE`/待复核；不得用离线夹具结果冒充真实通过。

### 10.2 工程遗留

1. 自学习技能执行适配器：当前 learned 族仅有方法论记录，后续需定义学习成果到可执行处理器的接入方式与版本回退流程。
2. 剧情理解 Skill 的局部事件层批次策略、长镜头多阶段归属，待真实多模态输出后调优。
3. 生成规划接口当前为段落级；镜头级拆分与人物/动作连续性衔接待 L3 阶段镜头层就绪后细化。
4. 导演后端尚未挂接新的 HTTP 路由（本阶段未做 UI）；后续反推工作台接入时，由业务入口调用 `runDirectorTask`，不在导演核心内拼装提示词。

### 10.3 明确未做（遵循阶段约束）

- 未开发新 L2 独立工作台，未扩展 `L2StoryView` 普通用户功能。
- 未重写可复用的 L2 数据模型与持久化体系。
- 未大规模新增重复 Markdown 技能；未开发 L3/L4/L5。
- 未接入付费图片/视频生成 API；未修改正式作品历史数据与官方技能权限。

---

## 附录 A. 代码与产物清单

### 新增后端模块（`server/director/`）

| 文件 | 职责 |
| --- | --- |
| `skill-types.ts` | 清单/结果/任务/审计类型与状态枚举 |
| `skill-registry.ts` | 四分区注册、发现、标签匹配、依赖展开 |
| `skill-runtime.ts` | 统一执行入口、状态机、结果构造器、输入校验 |
| `dispatcher.ts` | 规划、执行、阻塞、重规划、任务收尾 |
| `skill-audit.ts` | 审计落盘、隔离断言、恢复枚举 |
| `model-profiles.ts` | 模型画像 + 生成单元规划 |
| `register-builtin.ts` | 内置可执行技能幂等注册 |
| `index.ts` | 统一公开出口 |
| `skills/story-understanding.skill.ts` | 剧情理解可执行技能（分层 + 证据 + 持久化） |
| `skills/derivation-skills.ts` | 人物/对白/情绪/汇总派生技能 |
| `skills/evidence-collector.ts` | 帧/音轨/探测采集 |
| `skills/robust-json.ts` | 稳健 JSON 解析与截断修复 |

### 脚本与报告（`tools/director/`）

| 文件 | 职责 |
| --- | --- |
| `run_tests.ts` | 自动化测试（23 项） |
| `evaluate_stage2.ts` | 7 视频重评估（新鲜运行 + 基线快照） |
| `verify_reverse_chain.ts` | 反推调度链路与隔离验证 |
| `output/stage2_evaluation.json` | 阶段 B 评估原始记录 |
| `output/stage3_chain.json` | 阶段 C 链路运行记录 |

### 启动挂载

- `server.ts`：`startServer()` 入口调用 `registerBuiltinExecutableSkills()`，进程启动即注册内置可执行技能。

---

## 附录 B. L2 独立剧情段落界面关闭验收

### B.1 已执行的关闭动作

| 项 | 处理 | 位置 |
| --- | --- | --- |
| 顶部导航「剧情段落」按钮 | 已移除；普通用户不可见 | `src/App.tsx` 导航区 |
| 页面挂载渲染 | 普通 tab 流程不再挂载；`TopTab` 类型联合已删除 `'l2'` | `src/App.tsx` 路由/渲染区 |
| 业务流程入口 | 全量检索：反推视图、AI 导演、专业工作台、向导、台账/审核/更多菜单均无 L2 入口或 L2 API 调用 | `src/components/` |
| 直接访问阻断 | 无独立 URL/Hash 路由；`mode=viewer`、`?debug_l2=0`、`#/l2` 等直连均不能打开 L2 页（见 B.4） | `src/App.tsx` |
| 内部调试兜底 | 组件保留诊断代码；仅 `?debug_l2=1` 显式挂载诊断视图；默认不渲染 | `src/App.tsx`、`src/components/L2StoryView.tsx` |

### B.2 绕过入口排查

- 无客户端路由库（无 `BrowserRouter/HashRouter`）；页面由 `topTab` 状态驱动，URL 仅解析 `mode`、`project` 两个普通参数与 `debug_l2` 调试参数。
- 后端无独立 L2 页面路由：`/api/l2/videos`、`/api/l2/l1/:sourceVideoId`、`/api/l2/analyses/...` 均为 JSON 数据接口，保留供后端与调试使用。
- 除 `L2StoryView` 外，前端无任何组件调用 L2 数据接口（`apiGetL2*` / `apiPostL2*`）。

### B.3 保留项（未删除/未覆盖）

- L2 后端引擎：`server/l2/` 六个模块（`l1-reader`/`l1-types`/`l2-engine`/`l2-evaluate`/`l2-schema`/`l2-store`）完整保留。
- 数据模型与持久化机制：`l2-schema.ts` / `l2-store.ts` 保留。
- 历史分析结果：14 份 L2 版本记录原样保留，未覆盖旧结果；4 份受保护 `analysis.json` / `review_findings.json` 指纹未变。
- 内部调试/诊断代码：组件、API 函数与后端路由保留，仅经调试开关访问。
- 导演 Skill 对后端的复用未受影响：`story-understanding.skill.ts` 仍调用 `saveL2Analysis` / `validateL2Analysis` 等后端能力。

### B.4 真实 GUI 核验记录（2026-12-10，实例 `http://localhost:4000/`）

- 顶部导航实际可见：AI 导演 / 专业工作台 / 爆款反推 / 更多；无「剧情段落」。
- 「更多」菜单实际条目：流程台账、审核记录、协作信箱、技能进化中心、接入电脑；无 L2 入口。
- 三个业务面核验：AI 导演视图、专业工作台视图、爆款反推视图均可正常打开，页面文本与按钮均无「剧情段落 / L2」入口。
- 绕过直连测试（DOM 扫描，标题与标签均为 false）：
  - `http://localhost:4000/#/l2`
  - `http://localhost:4000/?debug_l2=0`
  - `http://localhost:4000/?mode=viewer`
  - `http://localhost:4000/?project=x#/l2`
- 调试正对照：`http://localhost:4000/?debug_l2=1` 下诊断视图正常挂载（保留内部诊断能力）；去掉该参数后默认不渲染。

### B.5 验收结论

- 普通用户视角：**看不到、进不去**独立剧情段落页面 —— **PASS**。
- 后端能力、历史数据与调试代码：**完整保留** —— **PASS**。
- 剧情理解定位：作为 AI 导演基础 Skill，由导演在反推/专业工作台/AI 导演业务中按需调用，不再要求用户通过独立 L2 页面使用。

---

## 附录 C. AI 通道故障诊断与真实媒体验收

### C.1 故障根因排查

| 检查项 | 实测结果 | 证据 |
| --- | --- | --- |
| 正式通道配置 | `enabled=true`，`provider=openai-compatible`，`baseUrl=http://127.0.0.1:18766`，`textModel=hy4flash-free` | `AI 短剧/.studio_ai_channel.json`；`GET /api/ai-channel` 返回一致 |
| 网关 18766 | 无进程监听；`curl` 退出码 7，HTTP 000；应用自测返回 `connect ECONNREFUSED 127.0.0.1:18766`（latency 149ms，models=[]） | `lsof -iTCP:18766` 空；`POST /api/ai-channel/test` |
| 备用网关 18765 | 无进程监听；HTTP 000 | `lsof -iTCP:18765` 空 |
| Gemini 环境密钥 | 环境变量无 `GEMINI_API_KEY`，配置内 `hasApiKey=false` | `env` 扫描；`/api/ai-channel` `hasEnvGeminiKey=false` |
| 本机运行中的 AI 后端 | 仅 agy CLI hub 进程在 64212/50262 等端口提供 Web SPA 与 stdio/ACP，未暴露 OpenAI 兼容 HTTP 聊天接口；逐端口探测 `/v1/models` 均返回 HTML 或 400/404 | 端口扫描与 curl 探测记录 |
| 既有 CodeBuddy/WorkBuddy 网关 | 对应应用与启动进程均不存在，本地无启动脚本可恢复 | `/Applications` 与进程列表排查 |

**结论**：故障根因为「外部本地调试网关进程未运行，且无可用 Gemini 密钥」；本机现存 agy CLI 不提供可复用的 OpenAI 兼容 HTTP 端点。按约束未引入付费 API、未购买密钥、未改动用户模型配置，也未使用虚构响应或夹具冒充真实验收。

### C.2 通道修复结果

- **BLOCKED**：现有网关无法在本机由代码侧恢复（依赖的 CodeBuddy/WorkBuddy 外部网关进程缺失；agy CLI 无 HTTP 服务子命令）。
- 恢复前置条件（二选一，均需用户侧操作）：启动原有多模态本地网关（18766/18765），或在授权后配置可用的 Gemini API Key。

### C.3 7 条真实视频逐条新鲜运行（2026-12-10 06:35:56Z）

新鲜运行均 `persist:false`，不落盘、不覆盖历史记录；通道预检失败原因：`connect ECONNREFUSED 127.0.0.1:18766`。

| sourceVideoId | 新鲜状态 | 证据条数 | 阻断原因 | 基线版本（只读快照） |
| --- | --- | --- | --- | --- |
| rev_mxc | INSUFFICIENT_EVIDENCE | 14 | AI 通道不可用 | v1，5 段，4 关系 |
| yn_fd3 | INSUFFICIENT_EVIDENCE | 5 | AI 通道不可用 | v1，1 段，0 关系 |
| yn_087 | INSUFFICIENT_EVIDENCE | 5 | AI 通道不可用 | v1，1 段，0 关系 |
| bvdv | INSUFFICIENT_EVIDENCE | 4 | AI 通道不可用 | v1，1 段，0 关系 |
| longtake_a | INSUFFICIENT_EVIDENCE | 1 | AI 通道不可用 | v1，1 段，0 关系 |
| longtake_b | INSUFFICIENT_EVIDENCE | 1 | AI 通道不可用 | v1，1 段，0 关系 |
| longtake_c | INSUFFICIENT_EVIDENCE | 1 | AI 通道不可用 | v1，1 段，0 关系 |

### C.4 基线指标对比（既有记录 vs 标注集，口径与阶段 1 一致，未调整）

| 指标 | 历史基线快照 | 本阶段新鲜运行 |
| --- | --- | --- |
| 边界 F1 | 0（TP 0 / FN 6 / FP 4，P/R 均 0） | 无法产出新鲜预测，不计入验收 |
| 段落-镜头关联 meanAssociationF1 | 0.8331 | 同上 |
| 关系准确率 | 0 | 同上 |
| 虚构段落 / 非法镜头引用 | 0 / 0 | 同上 |

- 基线文件 `tools/l2/output/accuracy.json` 未被覆盖；阶段评估产物仅写入 `tools/director/output/stage2_evaluation.json`（`realMediaAiValidation=BLOCKED`）。
- 通道恢复后须重跑 `npx tsx tools/director/evaluate_stage2.ts`，逐条复核边界、关系、关联指标；在此之前真实媒体验收不得判 PASS。

### C.5 数据保护复核

- L2 历史记录：14 份 json 原样保留；`find -newermt 2026-12-10 06:00` 无新增/修改。
- 受保护档案 4 份（`rui_jiaqian_7716087347271933311`、`rev_mxc6w832_tche` 各一份 `analysis.json` + `review_findings.json`），SHA-256 指纹未变。
- 未修改 L1 算法、正式反推作品历史结果、CLIP/生成任务；未接入外部图片/视频生成 API。


