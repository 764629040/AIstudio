# AIstudio Skills 体系与统一 AI 导演接入机制 · 只读调查报告

- 调查时间：2026-12-10
- 工程根：`/Volumes/SD/VSCode/豆包/AIstudio`
- 调查性质：**只读调查、分析与实施方案设计**。未修改任何源代码，未增删改 Skill，未重跑正式作品审片，未接付费生图/生视频 API，未开发 L3/L4/L5。
- 取证原则：结论均追踪到真实代码文件、函数与调用链；代码存在 ≠ 功能完成；自动化测试通过 ≠ 真实业务能力通过。
- 状态标注口径：
  - 业务结论：**PASS**（已落地且证据闭合）/ **FAIL**（应有但缺失或未跑通）/ **BLOCKED**（受上游证据、模型或网关限制，暂不能判通过）。
  - Skill 五态：① 已实现且已验证；② 已实现但未充分验证；③ 已定义但未实现；④ 已接入但未验证；⑤ 尚未接入 AI 导演。

---

## 0. 结论速览（先读）

| 调查项 | 结论 | 一句话依据 |
| --- | --- | --- |
| 现有 Skills 数量 | **FAIL（名义上有三族，可执行能力为零）** | 官方族 17 个 Markdown、学习族磁盘为空、独立族 1 个 Markdown；**全工程 `skills/` 下无任何可执行脚本**（`find skills -type f ! -name "*.md"` 为空） |
| Skill 是否被 AI 导演真正调度 | **FAIL** | 唯一的技能选择函数 `selectSkillsForDirectorTask` 只做关键词打分并把方法论文本拼进提示词；不存在函数级技能派发、依赖编排或结果回传 |
| AI 导演自主判断/发现/调度能力 | **FAIL** | 发现=目录扫描；选技=正则+词命中打分；无动态多选编排、无技能依赖、无中间结果驱动改计划；失败重试与调用留痕仅局部存在 |
| L2 剧情理解纳入导演体系 | **BLOCKED（代码可复用，链路未接入）** | L2 后端 `server/l2/` 独立可用，但反推改编链路（`reverse-director.ts` / `reverse-lab.ts`）未读取任何 L2 记录；L2 真实媒体指标未达标（边界 F1=0、关系准确率=0） |
| 反推工作台 12 项目标能力 | **部分覆盖** | 画面/对白/提示词/单镜审查有雏形；剧情段落、人物状态连续性、生成边界规划、跨单元连续性规划、模型能力认知、影响范围分析基本缺失或仅为文案 |
| 统一调度架构 | **FAIL（现状）→ 需新建调度层** | 现状是三个入口各自装配固定提示词；导演核心、角色配置、技能层、上下文、工作流尚未分层解耦 |

---

## 1. 现有 Skills 完整清单（§A）

### 1.1 技能族总览

代码中实际存在**三族**技能，外加一套面向外部 Agent 的 MCP 工具契约：

| 族 | 存储位置 | 持久化形态 | 运行时角色 | 代码证据 |
| --- | --- | --- | --- | --- |
| A. 官方/默认技能（只读区） | 项目内 `skills/short-drama-director/`；存在主目录覆盖版 `/Volumes/SD/VSCode/Antigravity/skills/short-drama-director` | 17 个 `.md` 方法论文件 | 被扫描后截取摘要拼入提示词；也通过 `/api/skills/bundle`、`/api/skills/export` 分发给外部 Agent | `server/skill-learning.ts:287 listDefaultSkillsReadonly`；`server/evolution-core.mjs:13 resolveSkillRoot`（存在 PRIMARY_SKILL_DIR 时优先主目录覆盖版） |
| B. 自学习技能（学习区） | 反推库根 `<activeRoot>/.director_reverse_lab/_learned_skills/`：`registry.json`、`tasks.json`、`skills/<skillId>/vN.json + SKILL.md` | JSON 记录 + 版本快照 Markdown | 由 AI 从反推材料提炼通用方法；选技时按分类/词命中打分注入提示词 | `server/skill-learning.ts:340 loadLearnedSkillsRegistry`、`:600 executeSkillLearningTask`、`:972 selectSkillsForDirectorTask` |
| C. 独立专项技能（反推作品另存） | `/Volumes/SD/VSCode/Antigravity/skills/<slug>/SKILL.md`，并软链到 `~/.agents/skills/<slug>` | 单个 Markdown 配方卡 | 供外部 Agent 按需挂载；后端不参与其执行 | `server/reverse-lab.ts:1564 listIndependentSkills`、`:1599 saveReverseItemAsIndependentSkill`、`:1688 deleteIndependentSkill` |
| D. MCP 工具契约 | `server/mcp-server.mjs`（538 行） | 11 个 JSON-RPC 工具定义 + 处理器 | 打包进外部 Agent 的 `mcpServers` 配置；**进程内后端不通过 MCP 调度** | `server/mcp-server.mjs:112–227` 工具表；`server.ts:1159–1170` 导出示例配置；`server.ts:1092` 仅回传脚本路径 |

> 磁盘实况（只读核对）：`_learned_skills/` 下仅有空 `skills/` 目录，**无 registry.json / tasks.json，学习技能数为 0**；独立技能目录下现存 1 条 `short-drama-cold-warm-punchline`（反推自《“回去得加钱”》）。

### 1.2 A 族：官方默认技能逐项清单

项目内副本 `skills/short-drama-director/` 共 17 个 `.md`（主目录覆盖版同名同构）。**全部为方法论/提示词文本，无独立执行逻辑、无测试、不被进程内函数直接调用。**

| # | 文件位置（相对技能根） | 主要职责 | 输入 / 输出 | 实际执行入口 | 依赖 | 独立执行逻辑 | 测试 | 是否被导演实际调用 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A0 | `SKILL.md` | 总纲：两段角色契约、五条红线、文件/MCP 协议约定 | 输入=外部 Agent 上下文；输出=行为约束文本 | 无进程内入口；经 `/api/skills/bundle` 下发 | 无 | 无 | 无 | 否（进程内仅在选技时作为兜底，得分 3，见 `skill-learning.ts:1008`） | ③ 已定义但未实现（运行时执行）；⑤ 尚未接入 AI 导演 |
| A1 | `references/story-craft.md` | S1–S3 剧本上游：立项、前三集推进、防吃书账本 | 文本 | 无 | 无 | 无 | 无 | 仅 `selectSkillsForDirectorTask` 关键词命中时截取 800 字注入（`skill-learning.ts:993`） | ② 已实现但未充分验证；④ 已接入但未验证 |
| A2 | `references/director-craft.md` | S4/S5/S7 导演内功、防版权风控底线 | 文本 | 无 | 无 | 无 | 无 | 同上，默认得分 6（`skill-learning.ts:992`） | ② / ④ |
| A3 | `references/skill-router.md` | 片型/逐镜自动路由表、极化流派点将矩阵 | 文本（路由建议） | 无 | 无 | 无 | 无 | 否；其描述的"自动选技"在进程内无对应实现 | ③ 已定义但未实现 |
| A4 | `references/sample-absorb.md` | 样片与外部技能抽血吸收协议 | 文本 | 无 | 无 | 无 | 无 | 否 | ③ |
| A5 | `references/protocol.md` | 任意 Agent 通用文件/MCP 读写协议 | 文本 | 无 | 无 | 无 | 无 | 否 | ③ |
| A6 | `adapters/doubao-creative-video.md` | S7 豆包五段式协议适配器 | 文本 | 无 | 无 | 无 | 无 | 仅选技命中（`skill-learning.ts:999`） | ② / ④ |
| A7 | `adapters/generic-compact.md` | S7 通用精简与直聊无图安全适配器 | 文本 | 无 | 无 | 无 | 无 | 否 | ③ |
| A8 | `library/action-vfx.md` | 打斗调度、运镜焦段、特效物理库 | 文本 | 无 | 无 | 无 | 无 | 仅选技命中（`skill-learning.ts:1005`） | ② / ④ |
| A9 | `library/emotional-performance.md` | 情感微表演、台词拟人化、话轮库 | 文本 | 无 | 无 | 无 | 无 | 仅选技命中（`skill-learning.ts:996`） | ② / ④ |
| A10 | `library/literary-aesthetics.md` | 文艺光影、空气介质、群像留白库 | 文本 | 无 | 无 | 无 | 无 | 否 | ③ |
| A11 | `styles/seedance-craft-core.md` | 光学器材、去美化、反平庸底座 | 文本 | 无 | 无 | 无 | 无 | 仅选技命中（`skill-learning.ts:1002`） | ② / ④ |
| A12 | `styles/art-neon-drift.md` | 文艺极端 A 潮湿霓虹暧昧抽离流 | 文本 | 无 | 无 | 无 | 无 | 否 | ③ |
| A13 | `styles/art-cold-epic.md` | 文艺极端 B 冷峻诗意大空间吞噬流 | 文本 | 无 | 无 | 无 | 无 | 否 | ③ |
| A14 | `styles/thriller-16mm.md` | 极化惊悚 16mm 漂白窒息潜行流 | 文本 | 无 | 无 | 无 | 无 | 否 | ③ |
| A15 | `styles/emotion-manic-burst.md` | 极化情绪 疯批癫狂暴走流 | 文本 | 无 | 无 | 无 | 无 | 否 | ③ |
| A16 | `styles/scifi-mecha-titan.md` | 极化动作 科幻巨物重工业机甲流 | 文本 | 无 | 无 | 无 | 无 | 否 | ③ |

**A 族总体判定：FAIL（作为"可执行技能"）**。文件齐备且作为提示词素材可读，但没有任何一个被进程内当作可调用能力；其在运行时的唯一作用是被截取 ≤800 字拼入一条 AI 提示词（`skill-learning.ts:1024`）。

### 1.3 B 族：自学习技能

| 组件 | 文件位置 | 职责 | 输入 / 输出 | 执行入口 | 依赖 | 独立执行逻辑 | 测试 | 导演调用 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 学习任务入队 | `server/skill-learning.ts:524 enqueueSkillLearningForItem` | 指纹去重、入队、后台异步触发 | 输入 `LearnableReverseItemInput`；输出任务句柄 | `reverse-lab.ts:3369`（反推完成自动）、`reverse-lab.ts:6057`（手动）、`server.ts:3979` | 通道 AI、学习注册表 | 有（状态机、指纹、中断恢复） | 无独立测试文件 | 否（产出供选技使用） | ② 已实现但未充分验证 |
| 学习执行引擎 | `server/skill-learning.ts:600 executeSkillLearningTask` | 调 AI 提炼 2–3 条通用方法，比对决定新建/升版/补充/去重，落版本快照 | 输入任务+作品材料；输出 created/updated 技能 | 同上；`reverse-lab.ts:6063/6091/6095` | `callStudioTextAI`、注册表 | 有（归一化、合并、护栏拦截 default: 目标） | 无 | 否 | ②；磁盘当前 0 条产出，**未经过真实业务验证** |
| 学习技能选技 | `server/skill-learning.ts:972 selectSkillsForDirectorTask` | 按分类正则+词命中+跨作品加权选 1–3 条，产出方法论提示词块 | 输入 `{currentItemId,userRequest,styleTag}`；输出 `selectedSkills + methodologyPromptBlock` | `reverse-director.ts:896`（全工程唯一调用点） | 注册表、默认技能扫描 | 有（打分排序、usageCount 自增） | 无 | 是，但仅以文本注入改编提案提示词 | ④ 已接入但未验证 |
| 状态/版本管理 | `:881 setLearnedSkillStatus`、`:900 rollbackLearnedSkillVersion`、`:506 recoverInterruptedLearningTasks` | 停用/启用、版本回滚、中断任务恢复 pending | — | `server.ts:4005/4019` | 注册表 | 有 | 无 | 否 | ② |

**B 族总体判定：FAIL（业务有效性未验证）**。持久化、版本、隔离护栏代码闭合；但当前学习库为空，且学习产出只在改编提案一处被消费，未形成"学习→复用→再评估"闭环。

### 1.4 C 族：独立专项技能

| 组件 | 文件位置 | 职责 | 状态 |
| --- | --- | --- | --- |
| 列表/读取 | `reverse-lab.ts:1564 / 1591` | 扫描 Antigravity 技能目录、读 SKILL.md 正文 | ② 已实现但未充分验证（前端仅作展示/挂载登记） |
| 另存为技能 | `reverse-lab.ts:1599 saveReverseItemAsIndependentSkill` | 把反推档案的公式/节拍/维度/防漂移规则写成 Markdown 并软链 | ②；现存 1 条产物可核对 |
| 删除 | `reverse-lab.ts:1688` | 删除独立技能（保护两个默认核心 slug） | ② |

**C 族判定：FAIL（未接入导演调度）**。它是"作品配方快照"，不是可执行技能；后端选技链路（`selectSkillsForDirectorTask`）**不读取 C 族**。

### 1.5 D 族：MCP 工具（外部 Agent 契约）

`server/mcp-server.mjs` 已定义并实现处理器的工具：

| 工具名 | 定义行 | 处理器行 | 作用 |
| --- | --- | --- | --- |
| `director_list_projects` | 112 | — | 项目列表 |
| `director_get_brief` | 117 | 342 | 读取项目 brief |
| `director_get_inbox` | 127 | 348 | 读取待办收件箱 |
| `director_run_lint` | 136 | 354 | 调机审闸门 |
| `director_save_version` | 150 | 398 | 备份后递增版本落盘 |
| `director_report_progress` | 168 | — | 进度上报 |
| `director_complete_task` | 181 | 475 | 完成任务 |
| `director_get_evolution_queue` | 195 | — | 进化队列读取 |
| `director_claim_evolution_task` | 200 | — | 认领进化任务 |
| `director_apply_skill_evolution` | 212 | — | 提纯写入技能白名单文件 |
| `director_complete_evolution` | 227 | — | 完成进化任务 |

**判定：④ 已接入但未验证（对进程内导演而言 ⑤ 尚未接入）**。这些工具服务于"外部 Agent 挂接本工作室"的场景；Express 后端自身的 AI 调用链路并不经 MCP 派发（证据：全工程无进程内 `spawn`/stdio 连接到 `mcp-server.mjs`；`server.ts:1161` 仅把它写进导出的示例配置 JSON）。

---

## 2. AI 导演技能调度机制分析（§B）

### 2.1 现状：三个业务入口、三套提示词装配

| 业务入口 | 后端核心模块 | 前端视图 | AI 调用形态 | 是否读技能库 |
| --- | --- | --- | --- | --- |
| 创作向导（S1→S8） | `server/guided-director.ts`（2256 行） | `GuidedDirectorView.tsx`、`StepWorkspaces.tsx`、`StageAdvisorDrawer.tsx` | 按阶段固定调用 `callStudioTextAI` / `callStudioImageAI`；每段套 `buildStepSkillHardRules(step)` 硬红线 | **否**（无 `skill-learning` 导入；已 grep 确认） |
| 反推工作台 | `server/reverse-lab.ts`（6099 行） | `ReverseLabView.tsx` | 单体多模态大调用产出档案；另有审片、一致性、试生成、视频生成、remix、自由助手 | 间接（学习任务在反推后自动入队）；选技不在本模块 |
| 反推改编导演 | `server/reverse-director.ts`（1355 行） | `ReverseDirectorPanel.tsx`、`api.ts:1598+` | 两次 AI 调用：`extractDirectorUnderstandingGraph` 建图谱；`proposeDirectorAdaptation` 出改编提案 | **是**，全工程唯一调用 `selectSkillsForDirectorTask` 的位置（`:896`） |
| 制片生产执行 | `server/shot-production.ts`（1548 行）、`server/asset-task-queue.ts`（625 行） | `Stage5ProductionWorkspace.tsx`、`AssetTaskQueuePanel.tsx` | 分镜图/提示词包/成片导出；后台资产任务队列并发执行 | 否 |

### 2.2 §B 九问逐项回答（附代码证据）

**B1. AI 导演如何发现可用 Skills？**
- 默认族：`listDefaultSkillsReadonly()`（`skill-learning.ts:287`）递归扫描技能根下 `library/references/adapters/styles` 及 `SKILL.md`，逐文件算 SHA-256、标题、180 字摘要。
- 学习族：`loadLearnedSkillsRegistry()`（`:340`）读注册表 JSON，过滤 `status==='active'`。
- 独立族：`listIndependentSkills()`（`reverse-lab.ts:1564`）扫描 Antigravity 目录含 `director-recipe` 标签的 SKILL.md。
- 结论：**发现方式 = 文件系统/注册表扫描，不是能力注册中心；C 族不进入导演选技。**

**B2. 如何判断当前任务需要什么 Skill？**
- 默认族打分：`defaultScore()`（`skill-learning.ts:990–1009`）按**硬编码正则**匹配标题/路径，命中给固定分（6/10/9/8），兜底 3/1。
- 学习族打分（`:1052–1072`）：基础分=质量分/25；分类正则命中 +10；查询词逐词包含名/摘要/条件 +3；跨作品来源 +2。
- 结论：**判断依据是关键词正则命中，不是任务语义理解、不是技能能力声明。** 无技能能力描述（输入 schema、输出 schema、适用条件结构化匹配）。

**B3. 是否支持动态选择多个 Skills？**
- 形式上多选：默认族取前 2、学习族取前 3（`:1011–1014`、`:1074`）。
- 实质上**不构成多技能编排**：选中的技能只被渲染成一段 `methodologyPromptBlock`（`:1088–1090`），与作品事实块一并塞进单次 AI 提示词（`reverse-director.ts:987`）。没有第二个技能被依次调用。

**B4. 是否支持技能之间的依赖关系？**
- **不支持。** 代码中无技能依赖声明、无 DAG、无前置技能就绪检查（证据：`skill-learning.ts` 全文件无 dependency/requires 字段；选技函数签名仅 `{currentItemId,userRequest,styleTag,incrementUsage}`）。

**B5. 是否支持将上一个 Skill 的结果传递给下一个 Skill？**
- **不支持。** 技能输出是静态方法论文本；链路中唯一的"结果传递"是作品事实（graph、shots、chatHistory）在同一函数内装配，不存在技能 A 输出 → 技能 B 输入的结构化管道。

**B6. 是否能够根据中间结果动态改变后续执行计划？**
- **不支持。** 编排流程是固定顺序：建图谱 → 装配上下文 → 出提案 → 用户应用/放弃。无重规划节点、无基于中间结果的分支决策。对比：L2 引擎内部仅对 AI 调用做 1 次有界重试（`l2-engine.ts:301–311`），那是容错，不是计划重排。

**B7. 如何处理技能失败、超时、重试和结果不可信？**
- 通道层：文本 AI 单次调用，超时 185000ms（`ai-channel.ts:337+`，openai-compatible 路径），通道函数内**无内置重试**；媒体生成错误经 `classifyGeminiMediaError`（`ai-channel.ts:818`）分类，`callStudioVideoAI` 标记 `retryable:false`。
- 学习任务：状态机 `pending/running/completed/failed`，异常中断重启恢复为 pending（`skill-learning.ts:506`），失败保留 error 与 attempts（`:866–875`），不伪装成功。
- L2 引擎：AI 失败重试 1 次，800ms 间隔；校验失败直接抛错不修补（`l2-engine.ts:301–319`、`394`）。
- 缺失：**无技能级超时预算、无技能级重试策略、无可信度评分反哺选技、无结果不可信时的降级/兜底技能**。

**B8. 是否能够追踪每次技能调用的输入、输出和执行状态？**
- 提案层：`skillsUsed: SelectedSkillRef[]` 写入提案与记录（`reverse-director.ts:1299/1301/1333`）；作品工作区保留最近 100 条操作日志（`reverse-director.ts:1336–1354 recordDirectorOperation`）。
- 学习层：`tasks.json` 记录触发方式、指纹、产出技能、错误、引擎、完成时间（`skill-learning.ts:89–106`）。
- 缺失：**没有结构化的技能调用审计轨迹**（无逐次调用的输入快照、输出快照、耗时、状态码、所用版本）；技能摘要被截断（≤800/1100 字），不可追溯原文版本对应关系。

**B9. 是否存在"固定提示词代替真实技能调度"的情况？**
- **存在，且是现状主体：**
  1. 向导入口：`buildStepSkillHardRules(stepId)`（`ai-channel.ts:1903`）按 S1–S8 返回固定红线文本；`STAGE_ADVISOR_SPECS`（`ai-channel.ts:1958`）是硬编码的分阶段角色配置表。
  2. 反推主分析：`reverse-lab.ts:3088–3189` 一条单体系统提示词要求模型一次产出 10 项理解 + 13 维 breakdown + 六段式镜头 + 公式 + 生产计划。
  3. 改编提案：`reverse-director.ts:906–987` 把图谱事实、对话历史、技能方法论文本拼成单条提示词。
  4. 选技本身：正则打分 + 文本注入，不产生任何函数调用副作用。
- 即：**目前所谓"技能系统"在运行时主要是提示词素材库，"调度"是关键词匹配，不是能力编排。**

### 2.3 调度机制现状判定

| 能力 | 状态 | 证据 |
| --- | --- | --- |
| 技能目录发现 | PASS（只读扫描可用） | `skill-learning.ts:287/340`；`reverse-lab.ts:1564` |
| 按任务语义选技 | FAIL | 仅正则/词命中打分 |
| 多技能组合编排 | FAIL | 无编排器；文本拼注 |
| 技能依赖声明 | FAIL | 无依赖字段 |
| 技能间结果传递 | FAIL | 无结构化管道 |
| 中间结果驱动改计划 | FAIL | 固定线性流程 |
| 技能级失败/超时/重试 | FAIL | 仅任务状态机与 L2 单次重试 |
| 调用留痕 | BLOCKED | 有技能使用记录，无完整输入/输出/状态审计 |
| 外部 Agent MCP 契约 | ④ 已接入未验证 | `mcp-server.mjs` 工具表与处理器存在；未在本工程内被回连验证 |

---

## 3. L2 剧情理解能力现状及缺口（§C）

### 3.1 已有数据模型与引擎（可复用部分）

| 层 | 文件 | 职责 | 状态 |
| --- | --- | --- | --- |
| 类型与枚举 | `server/l2/l1-types.ts`、`l2-schema.ts` | L1 镜头类型；`StorySegment / StoryRelation / L2ModelInfo / L2AnalysisRecord`；8 类段落关系、复核状态枚举；确定性校验 `validateL2Analysis` | PASS（类型/校验闭合） |
| 证据读取 | `server/l2/l1-reader.ts` | 读 L1 分析记录、算 L1 指纹；可选读既有 `analysis.json` 事实（只读） | PASS |
| 持久化 | `server/l2/l2-store.ts` | 按 `<反推库根>/l2_store/<sourceVideoId>/<analysisId>.json` + `index.json` 落盘；stale 判定、版本列表、最新版读取 | PASS（隔离/版本/过期经 `isolation_test.ts` 覆盖） |
| 剧情引擎 | `server/l2/l2-engine.ts:222 runL2Analysis` | 读 L1 → 组装镜头线与事实线 → 调文本 AI 归纳段落/关系 → 归一化 → 确定性校验 → 落指纹落盘；AI 失败有界重试 1 次 | PASS（代码实现） |
| 评估 | `server/l2/l2-evaluate.ts`；`tools/l2/recompute_accuracy.ts`、`run_l2_pipeline.ts` | 边界/关联/关系指标离线重算 | PASS（工具链存在） |
| 前端 | `src/components/L2StoryView.tsx` | 段落/关系/版本查看 | PASS（真实 GUI 已核验）；**定位为独立调试视图，不应成为普通用户必经页面** |

### 3.2 L2 证据来源与机制现状

- **输入证据**：L1 镜头时间线（切点、时长、fps）；既有 CLIP 口径 `analysis.json` 中的对白/字幕/画面描述（只读参考）；独立音轨转写结果在反推主链路存在，但 **L2 引擎当前不直接消费音轨段**（`l2-engine.ts:233–240` 仅映射镜头与事实行）。
- **段落识别**：提示词规定按叙事目标、人物关系、冲突升级、信息揭示、关键决定、行动阶段、情绪/戏剧状态变化划分；明确禁止按硬切拆段、禁止凑固定段数（`l2-engine.ts:245–251`）。
- **关系分析**：8 类关系枚举（causal / emotional_continuity / temporal_continuity / location_transition / contrast / escalation / reversal / unknown），证据不足用 unknown（`:286`）。
- **校验与版本**：结构/ID 唯一/同作品引用/时间合法/交集/关系引用/置信度/状态全量确定性校验；L1 指纹变更后旧记录判 stale。

### 3.3 已有测试结果与失败原因（引自阶段 2 离线评估，`tools/l2/output/accuracy.json`、`STAGE2_REPORT.md`）

| 指标 | 数值 | 判定 |
| --- | --- | --- |
| 边界 Precision / Recall / F1 | 0 / 0 / 0（标注 6 条，TP 0，FN 6，FP 4） | FAIL |
| 段落关联 F1 | 0.8331 | PASS（相对最好的一项） |
| 关系类型准确率 | 0 | FAIL |
| 虚构段落数 | 0 | PASS（无幻觉段落） |
| 非法镜头引用 | 0 | PASS |
| 类型检查 / 构建 / 隔离 8 项 / 版本可读 / 过期识别 / 重启恢复 / 路径安全 | 全绿 | PASS |
| 真实媒体综合 | — | **BLOCKED**：受证据缺口、上游网关长输出截断、可用模型分段与关系能力限制 |

### 3.4 哪些可成为"剧情理解 Skill"的执行能力，哪些需修复

**可直接复用（作为技能后端能力，不另造引擎）：**
1. L1 证据读取与指纹机制（`l1-reader.ts`）。
2. 段落/关系/摘要/待解问题的确定性数据模型与校验（`l2-schema.ts`）。
3. 版本快照、stale 判定、隔离存储（`l2-store.ts`）。
4. 引擎的提示词纪律（不臆测、切点不等于剧情变化、证据不足留 unknown）可作为剧情理解技能的系统约束。

**必须先修复/补齐后才能进导演体系：**
1. 边界与关系判定能力弱：当前模型在叙事分段、对照/升级/反转关系上指标为 0，需更强模型复测并沉淀失败案例集。
2. 缺画面/对白多模态证据接入：无既有视觉分析的视频只能保守归单段；证据链路未打通。
3. 结果可信度未分级反哺：段落 confidence 有字段，但未进入选技或改编决策。
4. **链路未接线**：`reverse-director.ts`、`reverse-lab.ts` 当前不读取 L2 记录（grep 确认无 `server/l2` 引用）；L2 产出尚未成为改编图谱/提案的事实底座。

> 约束复核：本阶段**不重写剧情分析引擎**；L2 段落层作为既有资产纳入未来技能体系。`L2StoryView` 仅为调试/核验视图，不设计成普通用户必经页面。

---

## 4. 反推工作台所需能力矩阵（§D）

对 12 项目标能力逐项判定。判定口径：已有覆盖 / 需增强 / 需新增 / 属调度层而非独立技能；并标注依赖。

| # | 目标能力 | 现状落点（代码证据） | 判定 | 缺口说明 | 依赖 |
| --- | --- | --- | --- | --- | --- |
| D1 | 完整剧情理解 | 反推单体调用产出 `deepAnalysis.dramaUnderstanding` 10 项 + `breakdown`（`reverse-lab.ts:3096–3169`）；导演图谱 `story` 自由文本（`reverse-director.ts:449–464`）；L2 段落层独立存在 | **需增强（BLOCKED）** | 反推侧是一次性散文摘要，不可回溯镜头区间；L2 结构化段落未接入。缺"段落→镜头→证据"的双向可追溯 | L1 时间线、L2 引擎、多模态证据 |
| D2 | 人物关系与人物状态分析 | 图谱 `characters[]`：外貌/年龄/发型/服装/性格/动机/关系/出场镜头（`reverse-director.ts:466–485`）；`characters_and_relations` 理解项 | **需增强** | 有人物静态档案与跨镜出场映射；缺人物状态随段落演变（入场状态/目标/障碍/状态变化）的时间线刻画；无人物状态冲突检测 | D1、镜头证据 |
| D3 | 画面与镜头理解 | 反推多模态调用输入抽帧总览+关键转折帧（`reverse-lab.ts:3125`）；镜头 `cameraAndLight / continuityNote`；图谱 `shotLinks` 景别/角度/运镜（`reverse-director.ts:501–525`） | **部分覆盖，需增强** | 单镜画面描述有；缺镜头组级调度分析（机位轴线、视线匹配、构图节奏）与转场类型识别（现状仅有场景分时间点，无 cutType） | 抽帧、L1 切点 |
| D4 | 对白、语气和语境理解 | 独立音轨转写 `callStudioAudioTranscribeAI`（`ai-channel.ts:583`）；镜头 `dialogue / narration / subtitles / audioAndSfx`；`dialogue_accuracy` 理解项 | **部分覆盖，需增强** | 有对白原文与转写校验；缺话轮/语气/潜台词/停顿节奏的结构化理解；情绪对白未与人物状态联动 | 音轨转写、D1 |
| D5 | 情绪变化与动作连续性分析 | 审片引擎专门检查情绪弧线跳跃（`reverse-review.ts` 系统指令"排查情绪衔接"）；L2 段落含 `emotionalState`；镜头 `continuityNote` | **需增强（BLOCKED）** | 审片是事后挑错；缺在线的情绪-动作连续性建模；跨镜动作衔接仅有文案级 note | D1、D2、D3 |
| D6 | 剧情段落与生成边界判断 | L2 segments；反推侧 CLIP 边界由模型 JSON 直接划分（`docs/分层分段生成-现状与方案.md` 第四节；`reverse-lab.ts:3108` 固定六段式） | **FAIL（需新增决策层）** | 剧情段落层（L2）与生成单元层（CLIP）未打通；边界选择没有确定性规则、没有依据回链 | L2、L1、D3 |
| D7 | 精准改编及影响范围分析 | `proposeDirectorAdaptation` 出人物/场景/镜头补丁；`computeFieldDiffs`（`reverse-director.ts:712`）；`runConstraintPreservationAudit`（`:762`）正则保护校验；提案可应用/放弃 | **部分覆盖，需增强** | 有字段级 Diff 与若干保护规则；缺受影响段落/人物/场景/镜头的影响面评估清单，缺改编连锁反应（改人物→改哪些镜头提示词→改哪些生成单元）推理 | 图谱、D1、D2 |
| D8 | 视频生成模型能力认知 | 白名单 `VERIFIED_GEMINI_IMAGE_MODELS / VERIFIED_GEMINI_VIDEO_MODELS`（`ai-channel.ts:784–790`）；错误分类与通道诊断 `diagnoseMediaGenerationChannels` | **需增强** | 有模型白名单与错误分类；缺按模型登记的时长上限/分辨率/参考图上限/前后帧支持等能力画像；选型未参与规划决策 | 通道诊断记录 |
| D9 | 按模型单次时长智能生成规划 | 时长档位写死在提示词（5/10/15，字幕卡 2；`reverse-lab.ts:3117`）；生产侧硬钳制 3–15s；`productionPlan.totalAiClips/totalGenerateSec` 为模型文案 | **FAIL（需新增）** | 无模型时长能力表；无"剧情单元时长 → 模型档位 → 余量/缺口"的规划推导；不支持时长上限可调 | D8、D6 |
| D10 | 多生成单元间连续性规划 | 镜头 `continuityNote`；一致性审片 `auditReverseShotsConsistency`（`reverse-lab.ts:4204`）；资产队列锁定 | **需增强** | 有逐镜衔接提示与事后一致性审计；缺单元级连续性约束计划（人物服化道锚点表、场景空间锚点、首尾帧衔接契约）的显式生成与校验 | D2、D3、D7 |
| D11 | 提示词编排 | 适配器 Markdown（A6/A7）；镜头 `imagePrompt / videoPrompt / copyReadyPrompt`；`buildAndSavePromptPack`（`shot-production.ts:1003`） | **部分覆盖** | 单镜双提示词与提示词包存在；缺按协议模板做结构化编排、变量绑定与版本 diff 的能力；适配器仅为文本参考 | A 族适配器、D10 |
| D12 | 生成结果质量审查 | `runDirectorReview`（`reverse-review.ts:256`）：7 类 finding、三级严重度、置信度校准、stale 复核；前端 `ReviewFindingCard` | **部分覆盖，需增强** | 审片维度与置信度纪律较完整；但证据仍以文本+既有摘要为主，不重新观看原视频；缺生成成片与参考/提示词的闭环对比，缺自动复测闭环 | D3、D5、通道诊断 |

**矩阵小结：**
- 已实质覆盖：无（D11/D12 仅部分覆盖）。
- 需增强现有：D1、D2、D3、D4、D5、D7、D10、D11、D12。
- 需新增：D6（段落-生成边界决策）、D9（模型时长规划）。
- 属于调度机制而非独立 Skill：任务编排、技能选择、上下文装配、失败重试与审计（见第 5、6 节）。

---

## 5. 缺失 Skills 清单与复用/增强/新增分类（§A 收尾 + §D 收尾）

### 5.1 可复用（现有资产，不重造）

| 资产 | 现状 | 复用方式 |
| --- | --- | --- |
| L1 镜头/切点/探针数据层 | PASS | 作为所有理解类技能的上游证据输入 |
| L2 剧情段落/关系模型与校验、版本隔离 | PASS（代码/校验） | 包装为"剧情理解技能"的后端执行能力，不另写引擎 |
| 反推实体图谱（人物/场景/镜头关联） | 已实现未充分验证 | 作为改编技能的事实底座；补充状态时间线 |
| 通道抽象层 `callStudioTextAI / MultimodalAI / ImageAI / VideoAI / AudioTranscribeAI` | PASS | 所有技能统一经通道调用，保留引擎/错误分类记录 |
| 审片引擎与 finding 数据模型 | 已实现未充分验证 | 作为"质量审查技能"内核 |
| 技能学习注册表/版本/回滚/隔离护栏 | 已实现未充分验证 | 作为方法论沉淀区的持久化基础设施 |
| 机审闸门 `linter-core.mjs / linter.ts` | PASS | 作为提示词/文案技能的确定性校验后置环节 |

### 5.2 需要增强（现有代码骨架可承接）

1. **剧情理解能力**：在 L2 基础上补证据接入、关系判定复测、置信度分级反哺；反推图谱增加段落回链。
2. **人物状态建模**：在人物档案上增加按段落的状态/动机/变化记录与冲突检测。
3. **镜头/转场理解**：补转场类型分类与镜头组调度分析。
4. **改编影响面分析**：从字段 Diff 升级为"人物/场景/段落/镜头/生成单元"五级影响清单与连锁提示。
5. **一致性规划**：把逐镜 continuityNote 升级为显式连续性锚点契约表。
6. **提示词编排器**：从文案拼装升级为结构化模板绑定 + 版本 diff。
7. **审片闭环**：补成片-参考-提示词对比与问题复测回执。

### 5.3 确需新增（不是现有文案能替代的）

| 新增能力 | 性质 | 说明 |
| --- | --- | --- |
| 段落—生成边界决策器 | 调度/规划能力 | 依据 L2 段落、镜头时长与模型档位，输出生成单元划分及边界依据（对应 D6） |
| 模型能力画像与时长规划器 | 规划能力 | 登记各模型时长/分辨率/参考图/首尾帧能力，推导单元时长分配与余量（对应 D8/D9） |
| 技能注册与能力描述（schema） | 调度基础设施 | 每个技能声明输入 schema、输出 schema、适用条件、依赖、失败语义；替代当前纯文本正则匹配 |
| 技能调用编排器 | 调度基础设施 | 支持多选、依赖顺序、结果回传、中间结果驱动的重规划 |
| 技能调用审计轨迹 | 数据/观测能力 | 逐次记录输入快照、输出快照、技能版本、耗时、状态、可信度 |

### 5.4 明确不属于独立 Skill（归导演核心/调度层）

- 任务类型识别与入口路由；
- 作品上下文装配与跨作品隔离；
- 技能选择、组合与顺序决策；
- 失败兜底、重试策略、结果可信度裁决；
- 工作流状态推进与版本快照管理。

---

## 6. 统一 AI 导演技能调度架构建议（§E）

### 6.1 目标分层

建议将现状混在一起的"提示词 + 流程 + 数据"拆为七层，三个业务入口共用同一导演核心：

```
┌─────────────────────────────────────────────────────────────┐
│ 业务工作流层  Workflow                                        │
│  · 创作向导流（S1→S8）  · 反推分析流  · 反推改编流  · 制片流  │
├─────────────────────────────────────────────────────────────┤
│ AI 导演核心  Director Core                                    │
│  任务理解 → 技能选择 → 编排 → 结果裁决 → 状态推进            │
│  （只做决策与调度，不写具体方法论、不直拼大段提示词）          │
├─────────────────────────────────────────────────────────────┤
│ 专业角色配置层  Role Profile                                  │
│  按入口/任务加载角色设定、红线、输出契约（替代硬编码           │
│  STAGE_ADVISOR_SPECS 与固定步骤硬规则表）                    │
├─────────────────────────────────────────────────────────────┤
│ 技能能力层  Skills                                            │
│  · 官方方法论（只读 A 族）                                    │
│  · 学习方法论（B 族，版本/回滚/停用）                         │
│  · 独立配方（C 族，显式挂载）                                 │
│  每个技能：输入 schema / 输出 schema / 适用条件 / 依赖 / 失败语义│
├─────────────────────────────────────────────────────────────┤
│ 技能调度层  Dispatcher                                        │
│  发现 → 打分匹配 → 依赖拓扑 → 顺序执行 → 结果回传 → 重规划   │
│  （当前完全缺失，是第一建设重点）                             │
├─────────────────────────────────────────────────────────────┤
│ 当前作品上下文  Workspace Context（强隔离）                   │
│  本作品图谱、镜头、对白、L2 段落、对话历史、提案与版本快照    │
├─────────────────────────────────────────────────────────────┤
│ 数据与版本层  Persistence & Versioning                        │
│  L1/L2 存储、审片报告、技能注册表、学习任务、操作审计、指纹    │
└─────────────────────────────────────────────────────────────┘
```

### 6.2 隔离与复用原则

- **方法论全局复用**：A/B/C 三族技能的方法、技法、避坑规则可跨作品复用；注册表与版本全局可见。
- **作品上下文强隔离**：不同反推作品的图谱、段落、对话、提案、生成单元严格按 `itemId/sourceVideoId` 隔离；技能注入提示词时沿用现有纪律——只给方法，禁止混入来源作品人物与剧情（`skill-learning.ts:1101–1104` 已有该隔离表述，需在调度层强制执行并留痕）。
- **三入口同一导演核心**：向导、反推、制片共用核心与调度层；差异仅来自加载的角色配置与工作流模板。现状 `guided-director.ts` 不读技能库、`reverse-director.ts` 单点选技的两套并行形态应收敛。

### 6.3 技能注册描述（建议 schema，仅设计不实现）

每个技能条目建议包含：`skillId / zone / name / category / version / 适用条件 / 输入 schema / 输出 schema / 依赖技能 / 确定性校验钩子 / 失败降级策略 / 可信度口径 / 来源引用`。调度器据此替代当前正则打分；选技结果需附带选择理由与版本，写入审计轨迹。

### 6.4 与 L2 的纳入方式

- L2 作为"剧情理解技能"的后端执行器被调度层调用：输入 L1 指纹 + 可选既有事实，输出段落/关系/摘要/待解问题；调度层只消费其结构化结果与置信度，不把 `L2StoryView` 暴露为必经页面。
- 改编提案、人物状态、边界决策三类技能优先读取 L2 结果作为事实底座；L2 记录 stale 时在调度层显式标注"剧情理解可能过期"，不沿用旧结论做改编。

---

## 7. 分阶段实施路线（建议，不在本阶段开发）

> 本报告完成后即停止，等待产品负责人确认；以下仅为规划，不启动编码。

**阶段 0 · 基线固化（只读，现状已完成）**
- 本调查报告落地；锁定现有数据保护清单与受保护模块。

**阶段 1 · 调度地基（不改业务结果）**
- 建立技能注册表与能力 schema 描述；将 A/B/C 族现有元数据迁入。
- 实现调度器骨架：发现 → 选择（理由可追溯）→ 记录调用审计；先只调度"只读类"技能。
- 收敛三个入口的提示词装配方式：角色配置外置，导演核心统一装配上下文。

**阶段 2 · 理解能力接线**
- L2 结果接入反推图谱与改编提案；补证据接入与关系判定复测。
- 人物状态时间线、镜头/转场分析增强。
- 沿用现有隔离与版本机制，不重跑正式作品审片。

**阶段 3 · 规划与编排**
- 段落—生成边界决策器、模型能力画像与时长规划器。
- 多单元连续性锚点契约；提案影响面五级清单。

**阶段 4 · 生成闭环**
- 审片结果回链到提案与提示词；生成成片对比与复测回执；学习技能闭环（学习→复用→效果回流）。

**明确不在本次范围**：L3 对白/表演层、L4 生成任务规划的深度实现、L5 长期版本体系；付费生图/生视频 API 接入；其他项目调查。

---

## 8. 需要重点防范的架构风险

| # | 风险 | 说明 | 防范建议 |
| --- | --- | --- | --- |
| R1 | 提示词冒充调度 | 现状以固定提示词 + 关键词匹配代替技能编排，易被误判为"已有技能系统" | 调度层必须有真实函数派发与调用审计；评审时区分"文本素材"与"可执行能力" |
| R2 | 方法论污染作品事实 | 学习技能若带入来源作品人物/剧情，会污染当前改编 | 保留并强化双向隔离护栏；注入前做来源字段与作品事实分区；跨作品引用仅保留方法 |
| R3 | 默认技能被后台流程改写 | `evolution-core.mjs:155 applySkillEvolution` 可写白名单文件并备份；与 `skill-learning.ts` 的默认区不可变护栏（`DefaultSkillImmutableError`）存在口径张力 | 明确两区写入权限边界：默认区只读，进化改写须走显式人工审批并留备份 |
| R4 | 模型输出不可信被当成结论 | 单体大提示词一次产出多字段；AI 幻觉/截断会直接落盘 | 所有结构化结果过确定性校验；低置信度降级标注；关键结论可回溯到证据镜头/帧 |
| R5 | 上下文跨作品串档 | 作品对话、图谱、提案若共用缓存会串剧情 | 上下文按 itemId 隔离；跨作品读取只允许方法论；`CrossWorkContextError` 类保护延续到新调度层 |
| R6 | 技能版本漂移 | 学习技能多版本、回滚后引用旧方法；选技不记版本 | 调用记录绑定技能版本快照；结果可复现；旧版可读不可被新提案引用 |
| R7 | 上游网关不稳定被归因为技能缺陷 | 现有外部网关存在长输出截断、挂起/502 等问题 | 错误分类与 BLOCKED 状态如实落盘；不把通道故障计为业务能力失败；模型侧能力画像单独维护 |
| R8 | 过度拆分技能 | 为凑清单把同一工作流步骤拆成多个"技能"，增加编排复杂度 | 按"可独立验证的能力边界"拆分；提示词编排、工作流推进归调度层，不立技能 |
| R9 | L2/审片历史结果被覆盖 | 重跑或新逻辑改写既有分析、审片、反推记录 | 延续增量写盘、快照不覆盖、stale 标记机制；新逻辑只新增版本 |
| R10 | 外部 Agent 契约与进程内能力脱节 | MCP 工具面向外部 Agent，易被误认为后端已具备对应调度 | 文档与代码中标注 D 族为外部契约；进程内能力以实际调用链为准 |

---

## 9. 附：关键代码位置索引

| 主题 | 文件与位置 |
| --- | --- |
| 默认技能扫描 | `server/skill-learning.ts:287 listDefaultSkillsReadonly` |
| 学习技能注册表/任务 | `server/skill-learning.ts:340 / :355` |
| 学习执行引擎 | `server/skill-learning.ts:600 executeSkillLearningTask` |
| 唯一选技调用点 | `server/reverse-director.ts:896`；选择函数 `skill-learning.ts:972` |
| 改编提案装配 | `server/reverse-director.ts:867 proposeDirectorAdaptation`；事实块 `:906–987`；技能留痕 `:1299/1301/1333` |
| 图谱提取 | `server/reverse-director.ts:414 extractDirectorUnderstandingGraph` |
| 约束保护校验 | `server/reverse-director.ts:762 runConstraintPreservationAudit` |
| 反推主分析单体调用 | `server/reverse-lab.ts:3088–3189` |
| 自动入队学习 | `server/reverse-lab.ts:3369` |
| 审片引擎 | `server/reverse-review.ts:256 runDirectorReview` |
| 一致性审计 / 试生成 / 视频生成 | `server/reverse-lab.ts:4204 / 4351 / 4676` |
| 通道抽象 | `server/ai-channel.ts:337 callStudioTextAI`、`:432 Multimodal`、`:583 AudioTranscribe`、`:1207 Image`、`:1692 Video` |
| 固定步骤硬规则 / 角色配置 | `server/ai-channel.ts:1903 buildStepSkillHardRules`、`:1958 STAGE_ADVISOR_SPECS` |
| MCP 工具表与处理器 | `server/mcp-server.mjs:112–227 / :342–475` |
| 技能进化队列/写入/回滚 | `server/evolution-core.mjs:108 / :155 / :226`；CLI `server/evolution-cli.mjs` |
| L2 引擎/校验/存储 | `server/l2/l2-engine.ts:222`、`l2-schema.ts:141`、`l2-store.ts:93` |
| L2 评估与隔离测试 | `tools/l2/recompute_accuracy.ts`、`run_l2_pipeline.ts`、`isolation_test.ts` |
| 历史方案文档 | `docs/分层分段生成-现状与方案.md`；`tools/l2/output/STAGE2_REPORT.md`、`accuracy.json` |

---

**交付边界声明**：本报告仅完成只读调查与方案设计；未修改源代码、未增删改任何 Skill、未改动自学习历史记录与正式作品分析数据、未重跑审片、未接入付费生成 API、未启动 L3/L4/L5 开发。等待产品负责人确认后再进入下一阶段。
