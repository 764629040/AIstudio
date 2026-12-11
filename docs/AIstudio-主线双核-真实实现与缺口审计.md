# AIstudio 主线双核・真实实现与缺口审计（只读）

日期：2026-12-11　性质：只读核查，未改任何代码 / 测试 / 合同 / 剧库，未执行 Git 写。

范围：**AI 反推工作台**（第一优先级）、**底层导演 AI**（第二优先级），以及两者之间的闭环。

对照对象：`server/reverse-lab.ts`、`reverse-director.ts`、`media-parser-service.ts`、`ai-channel.ts`、`server/director/*`、`server/skill-learning.ts`、`server.ts` 路由；真实落盘数据：`<剧库>/.director_reverse_lab/`、`.director_reverse_lab/_learned_skills/`、`/Volumes/SD/VSCode/Antigravity/skills/`。

> 判定口径：
>
> **真实**
>
> ＝有代码且跑到过真实数据；
>
> **半真实**
>
> ＝代码在但被上游密钥 / 模型卡住或只在部分场景跑通；
>
> **缺**
>
> ＝无实现或只有文案。



***

## 0. 结论速览



| 核心                  | 现状                           | 一句话证据                                                                                                       |
| ------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 反推・视频解析             | **真实（画面）／半真实（声音）**           | ffmpeg 场景切换探测 + 自适应关键帧 + 接触表 + 独立音轨全在 `reverse-lab.ts:2197-2340 / 3050`；但镜头切换与 AI 方案不同步（实测 8 个边界 vs 6 段方案）  |
| 反推・台词 / 情绪          | **半真实→假的边缘**                 | 唯一真实样例 `evidence.audioIncluded=false`，且音轨转写函数是 Gemini-only（`ai-channel.ts:672-676`，无 key 直接抛错），降级后只送图片不理解声音 |
| 反推・产出               | **真实但形态不对**                  | 六段式镜头（19 字段）×9 维拆解 ×13 键 breakdown× 配方 5 键，本质仍是 "方案 + 提示词包"，不是可复用方法论对象                                      |
| 导演 AI・内核            | **真实但未完成**                   | WorkModel 逐章抽取 5/5 成功、覆盖 13/13，`mergeStatus=NOT_MERGED_E1C_PENDING`（`kernel.ts:421`），12 个 OpenQuestion 未收敛  |
| 导演 AI・技能            | **真实可执行（6 个）＋不可执行（18 个 md）** | `register-builtin.ts` 注册 6 个进程内技能；default 17 md + independent 1 md 只读、learned 区为空                           |
| 导演 AI・调度            | **真实已接入**                    | `dispatcher.ts` 标签匹配 + 拓扑 + 阻塞传播 + 重规划钩子；35 份真实审计，20 步 SUCCEEDED / 19 步 INSUFFICIENT\_EVIDENCE / 1 FAILED   |
| 闭环 反推→方法论→Skills→导演 | **断**                        | 反推只产出 "配方卡 md"（只读），学习区 0 条，导演侧只把方法论文本拼进提示词（`skill-learning.ts:972`）                                         |



***

## 1. AI 反推：真实到哪一步

### 1.1 链路与代码位置



1. 取片：`parseMediaLinkUnified`（`media-parser-service.ts:1069`）双路 —— 本地 media-parser 服务 + yt-dlp 兜底（`:647 / :882`）。**实测降级已发生**：启动日志 `media-parser 进程异常退出（ModuleNotFoundError: flask）`，即真实解析目前走 yt-dlp 单路。

2. 解码与边界：ffmpeg `probe`（`reverse-lab.ts:2154-2180`）→ 场景切换 `select='gt(scene,0.14)'` 主探 + `0.26` 复核（`:2197-2206`）→ `shotCount/avgShotLen/shotDurs` 写入 `probe`。

3. 视觉采样：自适应关键帧 + `adaptive_keyframes.jpg` 接触表（`:2268-2340`），`framesSampled` 实际 24。

4. 声音：抽 `audio_track.mp3` → `callStudioAudioTranscribeAI`（`:3050`）。

5. 多模态理解：`callStudioMultimodalAI`（`:3228`），openai 兼容路径上行 `image_url`（≤12 帧，`ai-channel.ts:563-603`）。

6. 结构化：`shots[]`（6 段 × 19 字段）、`dimensions[]`（9 维）、`deepAnalysis.breakdown`（13 键）、`reusableFormula`（name/summary/bestFor/beats/antiDriftRules）、`creativeBrief`（8 键）、`productionPlan`（7 键）。

### 1.2 真实数据（唯一 1 条）

`rui_jiaqian_7716087347271933311`（抖音链接下载，1920×1080 / 46.57s / 30fps）：



* `probe.shotCount=8`，`shotDurs=[3.07, 8.37, 11.5, 3.6, 3.8, 3.9, 4.1, 8.23]`

* `shots=6` 段（AI 重新切段，**未对齐 8 个真实边界**）

* `evidence = { analyzedRealVideo:true, audioIncluded:false, framesSampled:24, modality:'images', engine:'历史反推档案' }`

* `linkedSkillSlug = short-drama-cold-warm-punchline`（已另存为独立技能 md）

### 1.3 缺口



| 编号  | 缺口                | 证据                                                                                                                                                        |
| --- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R-1 | 台词与情绪没有 "听" 的证据   | `audioIncluded:false`；`callStudioAudioTranscribeAI` 强制 Gemini，无 key 直接 throw（`ai-channel.ts:672-676`），catch 后只提示 "由多模态主模型直接聆听原视频音轨"，而 openai 路径只送图片，实际听不到 |
| R-2 | 镜头边界与方案脱钩         | `probe` 8 个剪辑点 vs `shots` 6 段；方案未声明合并了哪几个边界                                                                                                               |
| R-3 | 人物 / 场景状态连续性缺失    | `breakdown` 有 `characterRelations/sceneProgression`，但无逐镜状态机（服装 / 道具 / 位置前后一致性）                                                                            |
| R-4 | 产出不是方法论对象         | `reusableFormula` 是自由文本 5 键，没有 "触发条件 / 步骤 / 反例 / 证据引用" 这类可执行结构                                                                                            |
| R-5 | 结构强依赖大模型 JSON 稳定性 | 反推要求整段严格 JSON；当前一键通道是 4B 模型（`auto→qwen3.5-4b`），JSON 失败即整次分析失败（`ReverseAiAnalysisError`）                                                                   |



***

## 2. 底层导演 AI：真实到哪一步

### 2.1 内核

`kernel.ts`：`buildWorkContext:96` → `ensureFacts:217` → `extractWorkModel:311` → `readWorkModel:449` → `runTask:474`（转发 `runDirectorTask`）。

真实产物 `_director_kernel/rev_mxhfdaal_r091/work-model.json`：



* `stage:E1-B`、`chunks:5`（CH\_01–CH\_05，`attempts` 2/1/1/1/1）、`coverage{shotCount:13, expectedShots:13, complete:true}`

* `openQuestionCount:12`、`mergeStatus:NOT_MERGED_E1C_PENDING`、`modelRef:hy4flash-free`

* 每章 6.5–7 KB 原文，独立成 `CH_*.raw.txt`（可追溯）

**缺**：跨章归并（`kernel.ts:421-422 mergeImplemented:false`）→ 得到的是 "5 份分章理解"，不是 "一部片的剧情模型"。

### 2.2 技能四区（磁盘实况）



| 区           | 位置                                                      | 实况                                                                                                | 可执行性        |
| ----------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------- |
| default     | `skills/short-drama-director/`                          | 17 个 md                                                                                           | 只读，无处理器     |
| learned     | `<反推库>/_learned_skills/`                                | **空**（无 registry.json，`skills/` 目录为空）                                                             | 无           |
| independent | `/Volumes/SD/VSCode/Antigravity/skills/<slug>/SKILL.md` | 1 条（反推自《"回去得加钱"》）                                                                                 | 只读配方卡       |
| executable  | `server/director/skills/*.skill.ts`                     | 6 个：story-understanding、shot-revision、crossfield-check、consistency-check、work-model-extract + 派生族 | **进程内真实执行** |

### 2.3 调度（本轮已核到是 "真调度"，不是拼提示词）

`dispatcher.ts`：`planTask:71`（按 manifest `tags` 匹配 + `dependsOn` 拓扑展开）、`runDirectorTask:132`（顺序执行、上游输出注入、`NEEDS_REVIEW/INSUFFICIENT_EVIDENCE` 向下游传播阻塞、`onStepComplete` 重规划、`DirectorAuditStore` 落盘）。

与旧报告（2026-12-10 `docs/AIstudio-Skills体系与AI导演调度调查报告.md`）结论 "可执行能力为零、无函数级派发"**已不一致**—— 阶段 A.1/A.3 已落地。

### 2.4 真实执行分布（35 份审计）



| 技能                                  | SUCCEEDED | INSUFFICIENT\_EVIDENCE | FAILED |
| ----------------------------------- | --------- | ---------------------- | ------ |
| `executable:shot-prompt-revision`   | 14        | 19                     | 1      |
| `executable:shot-crossfield-check`  | 6         | 0                      | 0      |
| `executable:shot-consistency-check` | 1         | 0                      | 0      |

接入点：`server.ts:3918 proposeShotRevision` / `:3933 checkShotConsistency` / `:3949 applyShotRevision`；内核接口 `:3995` 读 WorkModel、`:4016` 触发抽取。

### 2.5 缺口



| 编号  | 缺口                    | 证据                                                                                                    |
| --- | --------------------- | ----------------------------------------------------------------------------------------------------- |
| D-1 | 剧情理解不归并               | `mergeStatus:NOT_MERGED_E1C_PENDING`，12 OpenQuestion 无人收敛                                             |
| D-2 | "规划" 由调用方喂标签，不是 AI 自主 | `planTask` 只吃 `task.taskType + constraints`；无 LLM 规划、无目标分解                                            |
| D-3 | 失败恢复靠人工看审计            | `skill-runtime.ts:14` 明确 "运行时不重试业务语义，重试由调度器按审计记录决定"，但调度器无自动重试策略；19 步因证据不足停住                           |
| D-4 | 方法论文本≠能力              | `selectSkillsForDirectorTask` 是关键词打分（`skill-learning.ts:972` 起），命中后只拼 `methodologyPromptBlock`        |
| D-5 | 反推未进入导演上下文            | kernel 的 subject 只认 `reverseItem` 的章节原文 / WorkModel，未消费 `reusableFormula`、`deepAnalysis`、`dimensions` |



***

## 3. 闭环在哪里断（4 个断点）



1. **证据断在声音**：反推的 "对白 / 情绪" 没有 ASR 证据（R-1），而 ASR 恰恰已经在本机网关可用（`/v1/audio/transcriptions`，sensevoice，实测 200）。

2. **产出断在形态**：反推输出的是 "镜头方案 + 提示词 + 自由文本配方"，没有结构化方法论对象（R-4）。

3. **沉淀断在执行**：independent/learned 两区都是 md，不会变成处理器（D-4）；学习区至今 0 条。

4. **理解断在归并**：导演侧只有分章理解，没有一部片的剧情模型（D-1），因此 "根据结果调整下一步" 没有稳定的世界状态可依据。



***

## 4. 按新优先级的下一步（建议，未开工）

**P0（反推把证据做实，两周内可验收）**



1. 音轨转写改走本地 ASR：`callStudioAudioTranscribeAI` 优先 `openai-compatible` 的 `/v1/audio/transcriptions`（sensevoice，回退 Gemini）。验收：新反推样例 `audioIncluded:true`，对白段有 `startSec/endSec` 且与画面段落能对上。

2. 剪辑点对齐：以 ffmpeg `shotDurs` 为主键，要求 `shots` 覆盖全部边界或在方案里显式声明 "合并了第 N/M 个剪辑点"。验收：`probe.shotCount == Σ方案覆盖边界`。

**P1（把理解变成能力）**



1. WorkModel 归并：产出整片 story model（人物 / 关系 / 主线 / 转折 / 悬念 / 结尾），OpenQuestion 收敛为显式清单。验收：`mergeStatus` 变为 MERGED，跨章引用可追溯。

2. 方法论对象化：把 `reusableFormula` 升级为 `DirectorMethod`（触发条件｜步骤｜反例｜证据引用｜适用项目标签），至少 3 条 / 作品，并能被 2 个不同项目检索命中。

**P2（能力规模化）**



1. learned 技能可执行化（每条 learned 技能绑定 handler 或 plan 模板，跑出 1 次真实 SUCCEEDED）。

2. 自动重试与重规划策略（把 19 步 INSUFFICIENT\_EVIDENCE 的失败原因分类，给出补齐证据或降级的默认动作）。

**不做**：专业工作台的新功能研发（仅消费上述能力）；B-01 协议审查不占产品主线。



***

## 5. 风险提示



* 把一键文本通道（4B）直接用于反推的结构化 JSON，失败率会很高（R-5）；建议反推结构化仍走强模型，网关仅承担文案。

* 反推目前只有 1 条真实样例，任何 "能力提升" 结论都必须以新增样例为准，不能以旧档案的自动升级记录为准（该档案 `engine: 历史反推档案`）。

* kernel 的真实产物只覆盖 13 个镜头的一部片，样本极小；归并方案要在 2–3 部片上复验。



***

## 6. 本轮边界

只读核查与撰写；未改代码 / 测试 / 合同；未执行 Git 写；剧库仅读取反推库、内核产物与通道配置；B-01 停在此处，未推进 B-03。本文件为唯一新增。