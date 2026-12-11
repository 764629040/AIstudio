# AIstudio 整体导演 · 架构与接口契约 v1.1

> 状态：**架构评审稿（v1.1 修订版）**，本轮只修文档，未实施任何代码。
> 基线：`docs/AIstudio整体导演-架构与接口契约v1.md`（v1，2026-12-10 19:25）
> 项目：`/Volumes/SD/VSCode/豆包/AIstudio`；正式剧库：`/Volumes/SD/VSCode/豆包/AI 短剧`
> 验收作品：`rev_mxc6w832_tche`（仅隔离只读副本）
> 修订依据：产品负责人评审意见（六项必改 + 七项风险定案 + E1 范围重定义）

---

## 0. 摘要与 v1.1 修订要点

v1 的架构骨架有效，v1.1 不推翻它，修的是六处**定义错误或定义缺失**：

1. **入口定义纠偏**：v1 把"作品导演 / 镜头导演 / 镜头检查"当成三个业务入口，错误。正式入口只有三个——**AI 导演、专业工作台、AI 反推剧情**；其余全部是 `DirectorKernel` 的任务模式。
2. **WorkModel 补全与溯源**：补齐 `SceneProfile`、`OpenQuestion` 等被引用未定义的结构；明确 provenance 规则（对白原文 vs 说话人、语义字段、人物跨片归并、无法确认时进 openQuestions）；新增可回答"这个人物身份怎么确定的 / 为什么归为同一 Beat / 这条状态变化来自哪个镜头 / 为什么与上一版不同"的生成记录与版本差异结构。
3. **预算与并发口径**：预算以 **UTF-8 实际字节**计，明确"业务载荷"与"完整请求体"两个口径；预检必须在 `callStudioTextAI` 之前完成；超预算不发请求；不得为凑预算丢核心信息；单镜头自身超预算时返回 `UNABLE_TO_CHUNK_SAFELY`，禁止静默截断对白。E1 并发 **1**；两次重试；失败如实 `PARTIAL`/`BLOCKED`。
4. **单元规划规则**：废除"有对白就禁止合并"，改为按对白完整性、连续段落、说话-回应时序、动作/情绪/场景/人物连续性、合并时长对画像上限的 8 项判断；补齐 `sourceTimeRanges` 与 `unit → beat → shot → 原始时间` 四段追溯；无可靠拆分依据时 `NEEDS_REVIEW`。
5. **影响范围表达**：两跳是性能边界不是事实边界；`ImpactReport` 必须区分 `directShots / propagatedShots / uninspectedRelatedShots`，并带 `traversalDepth / truncated / coverageStatus`；禁止把两跳结果说成完整影响范围；AI 不得把未检查镜头判为无影响。
6. **真实结果质检输入**：新增 `ReviewEvidenceBundle` 正式契约，把外部生成结果与 `UnitPlan` 版本、`WorkModel` 版本、原始镜头、参考提示词版本、模型参数关联；证据不足返回 `INSUFFICIENT_EVIDENCE`；不接生成 API、不买额度。

七项风险已由产品负责人定案（见 §19），不再作为"待确认项"。E1 范围按 E1-A/B/C/D 四层重定义（见 §17），`UnitPlan` 只保留接口不提前实施。

---

## 1. 设计原则

| 编号 | 原则 | 落地约束 |
| --- | --- | --- |
| P1 | **一个 AI 导演，三个业务入口** | 三个入口只允许调用同一个 `DirectorKernel`；禁止为某入口另写选技/提案/快照逻辑 |
| P2 | 不是提示词编辑器 | 导演产出是结构化决策（beat / unit / impact / finding / proposal），提示词只是最终渲染物 |
| P3 | 事实 / 推断 / 人工确认三分 | 每条语义结论带 `provenance`；`ai_inferred` 不得当事实展示、不得作确定性校验依据 |
| P4 | 素材层只读 | L1 镜头、`analysis.json`、原始提示词、原片镜号一律只读；规划层输出独立存放 |
| P5 | 全文不进单次提示词 | UTF-8 字节预算 + 分片 + 归并；超预算不发起请求 |
| P6 | 确定性优先 | 时间、镜号、时长、对白原文、结构计数、图遍历一律代码计算；AI 只做语义判断 |
| P7 | 可追溯 | 任何结论可回链到 `clipId / shotId / 时间码 / 对白 / L2 analysisId / 证据帧` |
| P8 | 提案不可绕过 | 写入只由服务端提案 ID 驱动；客户端不得提交任意文本直写 |
| P9 | 失败说真话 | 通道失败、证据不足、越权、无法安全分片一律显式状态，禁止伪装 PASS |
| P10 | 不扩业务边界 | 不做全局审片助手页面，不改 L1/L2 引擎，不接付费生成 API，不改网关/模型/端口 |
| P11 | 入口可分工，能力不分裂 | 三入口交互、角色、流程可不同；Skills / 提案 / 审计 / 版本必须同源 |
| P12 | 预算是硬门 | 预算校验是调用前置条件，不是事后告警 |

---

## 2. 现状盘点与真实缺口

### 2.1 可复用资产（已核实，含真实接口）

| 模块 | 关键接口 | 用途 |
| --- | --- | --- |
| `server/director/skill-types.ts` | `SkillManifest`、`SkillResult`（status/evidence/confidence/humanReview）、`DirectorTask`、`DirectorPlan`、`SkillExecutionContext`、`AuditStepRecord`、`TaskMeta` | 全导演唯一描述模型 |
| `server/director/skill-registry.ts` | `buildRegistry(root)`、`SkillRegistry.candidatesForTask(task)`、`matchByTags` | 唯一 Skills 路由 |
| `server/director/dispatcher.ts` | `planTask(registry, task)`、`runDirectorTask(task, {registry, onStepComplete})` → `DirectorRunOutput{plan,steps,finalStatus,outputs,replanCount,blockedReasons}` | 唯一执行入口 |
| `server/director/skill-runtime.ts` | `invokeSkill`、`succeedResult/failResult/needsReviewResult/insufficientEvidenceResult` | 结果规范化 |
| `server/director/skill-audit.ts` | `DirectorAuditStore`、`loadAuditTask`、`recoverPendingTasks` | 审计与中断恢复 |
| `server/director/model-profiles.ts` | `ModelCapabilityProfile`、`loadActiveModelProfiles(root)`、`PlanSegmentInput`、`GenerationUnit`、`planGenerationUnits(segments, maxUnitSec)` | 生成单元规划（E2 才接入） |
| `server/director/local-shot-director.ts` | `proposeShotRevision`、`checkShotConsistency`、`applyShotRevision`、`reconcileAllApplyingProposals` | 镜头任务模式 |
| `server/director/local-proposal-store.ts` | `savePendingProposal`、`claimProposalForApply`(CAS)、phase 状态机、`rollbackClaimToPending`、`reconcileMarkApplied` | 提案底座（扩展 `scope`） |
| `server/director/skills/story-understanding.skill.ts` | `storyUnderstandingManifest`；handler 吃 `sourceVideoId`，产出 `segments[]`（含 `entryCondition/exitCondition/transitionToNext/confidence`），经 `saveL2Analysis`/`validateL2Analysis` 落 L2 | 整片 L2 剧情理解；**注意：其粒度是整片单次，不是分片技能** |
| `server/director/skills/evidence-collector.ts` | `collectShotFrames` → `CollectedFrame{shotId,framePath,atSec}`、`extractAudioTrack` | 分片证据帧（可直接作为 `EvidenceRef`） |
| `server/l2/*` | `loadL1Analysis`、`computeL1Fingerprint`、`l1-types.ts(ShotRecord)`、`l2-store`、`l2-schema`、`l2-evaluate` | L2 作为导演可调用能力 |
| `server/reverse-director.ts` | `ReverseDirectorGraph`、`extractDirectorUnderstandingGraph`、`proposeDirectorAdaptation`、`apply/reject`、`director_context.json`、`CrossWorkContextError` | 作品级雏形（改造为内核适配器） |
| `server/reverse-review.ts` | `ReviewReport`、`ReviewFinding`、`ReviewSourceSnapshot`、`runDirectorReview`、`diffReviewSnapshot`、`reconcileStaleFindings` | 质检报告（**复用，不重建**） |
| `server/reverse-lab.ts` | `restoreReverseItemVersion`、`item.versions` | 版本恢复 |
| `server/ai-channel.ts` | `callStudioTextAI({activeRoot,systemInstruction,prompt,jsonMode?,geminiSchema?}) → {text,engine}` | 唯一文本通道；`engine` 含模型标识 |
| 前端现有 | `ReverseLabView.tsx`、`L2StoryView.tsx`、`ReviewFindingCard.tsx`、`LocalShotDirector.tsx` | 三入口与检查视图的现有承载 |

### 2.2 真实缺口

1. **两套提案仓**：镜头模式 `_director_proposals/`（`local-proposal-store.ts`）；作品模式 `<item>/proposals/`（`reverse-director.ts` 的 `proposalsDirForItem`）→ 必须并轨（R3 决策：旧仓只读兼容）。
2. **作品级链路整本塞提示词**：`extractDirectorUnderstandingGraph` 把全部镜头提示词 + 九维 + 十维拼成一段后单次 `callStudioTextAI`（约 380–530 行）；`proposeDirectorAdaptation` 亦为单次全量（约 1046 行）。
3. **选技未走注册表**：`reverse-director.ts` 用的是 `server/skill-learning.ts` 的 `selectSkillsForDirectorTask`，与 `skill-registry`/`dispatcher` 并行。
4. **语义模型没有"生成过程"记录**：现有 `ReverseDirectorGraph{extractedAt,engine,groundedFromVersion}` 只有结果，没有分片、每片状态、规则版本、归并依据。

### 2.3 文档设计 vs 实际代码：冲突与缺口（不得假设代码已支持）

| # | 冲突/缺口 | 具体位置 | v1.1 处理 |
| --- | --- | --- | --- |
| C1 | `callStudioTextAI` 是**内部构造请求体**（含 `model/stream/messages` 与 jsonMode 追加的系统文本），调用方拿不到请求体字节 | `server/ai-channel.ts` `callStudioTextAI`（337 行起，payload 构造在函数内） | E1 需在 ai-channel 内抽出**同一个**请求体构造函数并导出测量函数（只加测量，不改协议、不改配置） |
| C2 | `SkillResult` / `AuditStepRecord` **没有模型标识字段** | `skill-types.ts` | E1 增可选 `AuditStepRecord.modelRef?` 与 `DirectorRunResult.invokedSkills[].modelRef`（additive；值取 `callStudioTextAI` 返回的 `engine`） |
| C3 | `runDirectorTask` 只有 `onStepComplete`，**没有进度回调** | `dispatcher.ts` RunOptions | E1 增可选 `onProgress`（additive），进度同时落 run ledger，供断点恢复 |
| C4 | `story-understanding` **是整片单次技能**（入参 `sourceVideoId`，内部取帧+音轨后一次调用），不能直接当"分片技能"复用 | `skills/story-understanding.skill.ts` | E1 新增薄技能 `executable:work-model-extract` 处理单片；`story-understanding` 保留为整片 L2 通道，二者经 merge 技能合流 |
| C5 | `analysis.json` 的 `timeRange` 不是标准时间码：`"00:00–06:93"`（`06:93` = 6.93 秒，冒号非分秒） | 真实验收作品 `shots[].timeRange` | E1 定义专用解析规则 `SS:CC`（整秒:百分秒），并以 `probe.shotDurs` 累计值交叉校验（本作品累计边界 6.93 / 15.86 / 24.56 / 25.49 / 32.67 与 `timeRange` 完全吻合，已核对） |
| C6 | 镜头级精确起止时间未直接存字段：只有 `probe.shotDurs[]`（13 个时长）与 CLIP 级 `timeRange` | 同上 | E1-A 用 `shotDurs` 累计生成 13 镜起止；不允许凭 `timeRange` 反推单镜时间 |
| C7 | `ReviewReport/ReviewFinding` 无 `unitId`、无证据包引用 | `server/reverse-review.ts` | `ReviewEvidenceBundle` 独立存放；`ReviewReport.evidenceBundleIds?: string[]`、`ReviewFinding.evidenceBundleId?` 作为 additive 扩展（E3 实施） |
| C8 | `LocalProposalRecord` 无 `scope` 字段 | `local-proposal-store.ts` | v1.1 契约定义 `scope` 缺省 `'shot'`，E4 实施；E1 不涉及提案 |

---

## 3. 总体架构

### 3.1 三个业务入口（正式定义）

| 入口 | 用户是谁 | 交互与流程 | 允许的 `mode` |
| --- | --- | --- | --- |
| **① AI 导演** | 创作者/编剧 | 对话式：说意图 → 看导演理解与计划 → 确认/否决 | `work_understand`、`work_plan`、`work_revise`、`work_quality`、`shot_revise`、`shot_check` |
| **② 专业工作台** | 分镜/提示词操作者 | 面板式：按镜头/单元检视、逐项确认、批量对比 | `shot_revise`、`shot_check`、`unit_plan` 视图、`work_quality` 视图 |
| **③ AI 反推剧情** | 拉片分析者（**本阶段重点**） | 流水线式：导入作品 → 结构理解 → 剧情/人物/连续性 → 人工核对 | `work_understand`（E1 主战场）、`work_quality`（只读检视） |

三条入口差异只在**交互形态、专业角色、工作流顺序**；`DirectorKernel`、`Skills` 注册表、`Dispatcher`、提案、审计、版本**完全同源**。任何入口都不允许私接 `callStudioTextAI`。

> L2 的定位：**统一 AI 导演可调用的剧情理解能力**，通过 `story-understanding` 技能与 `server/l2/*` 读写；不做独立 AI，不做普通用户页面（`L2StoryView` 是结果视图，不是第二套引擎）。

### 3.2 模式矩阵（入口 × 任务模式）

| 任务模式 | 产出 | 写入范围 | 提案 | 阶段 |
| --- | --- | --- | --- | --- |
| `work_understand` | `WorkModel` 版本 + run ledger | `director/work-model.json`、history、run | 无 | **E1** |
| `shot_revise` | 镜头修订提案 + 边界 + 跨字段 | 经确认写 `analysis.json` | `scope=shot` | 已有（批 3） |
| `shot_check` | `ConsistencyReport` | 零写入 | 零提案 | 已有（批 3） |
| `work_quality` | 质检报告（只读检视）/ 更复杂证据检查 | `review_findings.json`（+ 证据包目录） | 不产生改写 | E3（接口先定） |
| `work_plan` | `UnitPlan` 新版本（可比较） | `director/unit-plans/` | 方案待确认（不改素材） | E2 |
| `work_impact` | `ImpactReport` | 只读 | 修复建议为独立待确认提案 | E3 |
| `work_revise` | 作品级 patch 提案 | 经确认写 `analysis.json` | `scope=work` | E4 |

### 3.3 分层与数据流

```
┌─────────────────────────────────────────────────────────────────────────────┐
│ 入口层：① AI 导演（对话） ② 专业工作台（面板） ③ AI 反推剧情（流水线，E1 重点） │
└───────────────────────────────────┬─────────────────────────────────────────┘
                                    │ DirectorRequest{mode,itemId,userRequest,...}
┌───────────────────────────────────▼─────────────────────────────────────────┐
│ DirectorKernel（薄编排，不实现创作算法）                                      │
│ 意图解读 → 任务规格 → planTask → runDirectorTask → 结果归并 → 提案/报告 → 审计 │
│ 复用现有：skill-registry / dispatcher / skill-runtime / skill-audit           │
└───────┬────────────────────┬────────────────────┬───────────────────────────┘
        │                    │                    │
┌───────▼──────────┐ ┌───────▼─────────┐ ┌────────▼─────────┐ ┌───────────────┐
│ 语义层 WorkModel │ │ 规划层 UnitPlan  │ │ 执行层 Skills     │ │ 状态层          │
│ v1（结构化+溯源） │ │ v1（E2，接口先定）│ │ (registry 唯一)   │ │ 提案/版本/审计  │
└───────┬──────────┘ └───────┬─────────┘ └────────┬─────────┘ └───────────────┘
        │                    │                    │
┌───────▼────────────────────▼────────────────────▼───────────────────────────┐
│ 素材层（只读）：L1 13 镜 + analysis.json（5 CLIP + 提示词）+ 证据帧          │
│ 通道层：callStudioTextAI（唯一）；预算门在调用之前                            │
└───────────────────────────────────────────────────────────────────────────┘
```

E1 实跑数据流（**只有这一段在本阶段落地**）：

```
L1(13镜 shotDurs) ──► [确定性抽取 E1-A] ── 镜号/时间/时长/对白原文/原提示词
                              │
                              ▼
                   [ChunkPlan：UTF-8 字节预检 ≤12KB，镜头不切断]
                              │ 并发=1
                              ▼
              [E1-B 每片 work-model-extract（真实通道，逐片审计+重试≤2）]
                              │ 部分失败 → PARTIAL，缺失片登记
                              ▼
              [E1-C merge：实体归并规则 + 冲突入 openQuestions]
                              │
                              ▼
        [validateWorkModel 确定性校验] ──► work-model.json + history + diff + human 台账
                              │
                              ▼
                   [E1-D 可导出 / 可核对 / 增量重算 / 版本比较]
```

---

## 4. WorkModel v1.1 数据模型（契约）

落盘：`<剧库>/.director_reverse_lab/<itemId>/director/work-model.json`
伴随：`work-model.history/<v>.json`、`work-model.history/diffs/<from>-<to>.json`、`work-model.run.json`（run ledger）、`work-model.human.json`（人工裁决台账）
写入一律"临时文件 + rename"原子替换；所有文件位于 `director/` 下，**不触碰** `analysis.json`、`snapshots/`、`review_findings.json`。

### 4.1 溯源基础类型

```ts
export type ProvenanceKind =
  | 'deterministic'   // 代码从原数据算出：时间码、镜数、时长、对白原文
  | 'observed_fact'   // 原片可直接观察（画面/音轨/字幕），绑定证据
  | 'ai_inferred'     // 模型语义推断
  | 'human_confirmed' // 用户确认
  | 'human_edited';   // 用户手工修改

export interface EvidenceRef {
  kind: 'l1_shot' | 'l2_analysis' | 'frame' | 'transcript' | 'prompt' | 'review';
  ref: string;              // shotId / analysisId / framePath / "00:00–06.93"
  timeRange?: string;
  note?: string;
}

export interface Sourced<T> {
  value: T;
  provenance: ProvenanceKind;
  confidence: number;        // deterministic 恒为 1
  evidence: EvidenceRef[];
  unverifiedNote?: string;   // ai_inferred 时必须说明依据薄弱点
}
```

### 4.2 强制 provenance 规则（E1 验收会逐条检查）

| # | 规则 | 校验方式 |
| --- | --- | --- |
| PR1 | `DialogueLine.text` 必须 `deterministic`，逐字等于 `analysis.json shots[].dialogue`（含标点与字幕前缀） | 归一化仅去首尾空白，字符 diff 必须为 0，否则 `INVALID_WORK_MODEL(DIALOGUE_MISMATCH)` |
| PR2 | `DialogueLine.speaker` **独立标记可信度**：只有字幕署名、画面可见说话人、音轨可辨时才允许 `observed_fact`；其余一律 `ai_inferred` 且 `confidence ≤ 0.6` | 出现 `deterministic` speaker 且无证据 → 校验失败 |
| PR3 | `dramaticFunction`、`transitionToNext`、`motivation`、`arc` 等语义字段必须 `Sourced`，不得裸字符串 | 类型层面禁止 `string` |
| PR4 | `deterministic` 字段不得由 AI 生成或改写；AI 输出命中 deterministic 字段时，以代码计算结果为准并记 `override` 日志 | merge 阶段强制覆盖并记录 |
| PR5 | `human_confirmed` / `human_edited` 必须存在对应 `HumanDecision` 记录，且 AI 后续不得静默覆盖（需新版本 + diff 记录） | 台账比对 |
| PR6 | 任何 `ai_inferred` 必须至少 1 条 `EvidenceRef`；无证据则必须是 `confidence < 0.4` 且该结论进 `openQuestions`（`kind:'evidence_gap'`） | 校验器强制 |
| PR7 | `ai_inferred` 不得作为 `validateWorkModel` 的判定依据（校验只用 deterministic / observed_fact） | 校验器实现约束 |

### 4.3 WorkModel 主结构

```ts
export interface WorkModel {
  schemaVersion: 1;
  itemId: string;
  version: number;
  generatedAt: string;
  /** 抽取规则版本：规则变更必须 +1 并触发全量重算 */
  extractionRuleVersion: string;      // 'wm-rules@1'
  sourceFingerprints: {
    analysisJsonSha256: string;       // 本作品实测 153b6278…f9c6
    l1Fingerprint: string;            // computeL1Fingerprint
    l2AnalysisIds: string[];
  };
  coverage: {
    shotIds: string[];                // 已覆盖
    missingShotIds: string[];         // 未覆盖（分片失败/未排入）
    timeCovered: { startSec: number; endSec: number };
  };
  beats: BeatNode[];
  characters: CharacterProfile[];
  scenes: SceneProfile[];             // v1.1 新增正式定义
  stateTimeline: StateChange[];
  dialogue: DialogueLine[];
  continuityEdges: ContinuityEdge[];
  openQuestions: OpenQuestion[];       // v1.1 新增正式定义
  mergeDecisions: MergeDecision[];     // v1.1 新增：归并依据留痕
  /** 生成过程引用（详情在 run ledger，此处只留指针） */
  run: { runId: string; chunkCount: number; succeededChunks: number; failedChunks: number };
}
```

### 4.4 各节点结构（补齐 v1 缺失定义）

```ts
export interface BeatNode {
  beatId: string;                     // BEAT_01
  title: string;
  summary: Sourced<string>;
  dramaticFunction: Sourced<string>;   // 建置/推进/转折/停顿/收束（PR3）
  startSec: number; endSec: number;    // deterministic（由 shotDurs 累计）
  shotIds: string[];                   // deterministic，必须真实存在
  dialogueLineIds: string[];           // 本 beat 覆盖的对白行
  entryCondition: Sourced<string>;
  exitCondition: Sourced<string>;
  transitionToNext: Sourced<string>;
  l2SegmentId?: string;
  /** 为什么这些镜头被归为同一 beat（回答"为什么归为同一 Beat"） */
  mergeBasis: {
    timeAdjacent: boolean;             // deterministic：与上一 beat 无空洞
    sameScene: boolean;                // AI/证据判断
    noDialogueCut: boolean;            // deterministic：未在句中切开
    transition: 'continuous' | 'jump';
    evidence: EvidenceRef[];
  };
  provenance: ProvenanceKind;          // beat 整体：存在 ai_inferred 子字段时取 ai_inferred
  confidence: number;
}

export interface SceneProfile {        // v1.1 新增（字段与 ReverseSceneProfile 兼容）
  sceneId: string;                     // SCENE_01
  name: Sourced<string>;
  sceneType: Sourced<string>;          // 室内/室外/回忆空间…
  timeAndEnvironment: Sourced<string>;
  spatialLayout: Sourced<string>;
  characterPositions: Sourced<string>;
  spatialRelations: Sourced<string>;
  keyProps: string[];                  // 观察得到的道具（observed_fact 优先）
  spatialContinuity: Sourced<string>;
  appearingShotIds: string[];          // deterministic
  evidence: EvidenceRef[];
}

export interface CharacterProfile {
  characterId: string;                 // CHAR_01
  name: Sourced<string>;
  role: Sourced<string>;
  appearance: Sourced<string>;         // 外貌/发型/服装（沿用批 3 锚点语义）
  relations: { targetId: string; type: string; note: Sourced<string> }[];
  motivation: Sourced<string>;
  arc: Sourced<string>;
  appearingShotIds: string[];          // deterministic
  unverifiedFields: string[];          // 与 ReverseCharacterProfile 同口径
  /** 身份判定依据（回答"这个人物身份怎么确定的"） */
  identityBasis: {
    nameSource: ProvenanceKind;
    costumeAnchors: string[];          // 服装/发型/体型等可核对锚点
    frameRefs: EvidenceRef[];          // 证据帧
    mergeDecisionIds: string[];        // 关联 MergeDecision
  };
  evidence: EvidenceRef[];
}

export interface StateChange {
  changeId: string;                    // ST_01
  entityId: string;                    // CHAR_xx / PROP_xx / SCENE_xx
  attribute: 'costume'|'injury'|'prop'|'position'|'emotion'|'knowledge'|'location';
  from: Sourced<string>; to: Sourced<string>;
  /** 回答"这条状态变化来自哪个镜头" */
  atShotId: string; atSec: number;     // deterministic
  cause: Sourced<string>;
  reversible: boolean;
  evidence: EvidenceRef[];             // 至少含该镜头证据帧
}

export interface DialogueLine {
  lineId: string;                      // DL_01
  shotId: string;                      // deterministic
  speaker: Sourced<string>;            // PR2：独立可信度
  text: Sourced<string>;               // PR1：deterministic 逐字
  startSec: number; endSec: number;    // deterministic（无逐句时间时用镜头区间 + 标记 approximate）
  timingPrecision: 'exact' | 'approximate';  // 逐句时间缺失时必须 approximate
  kind: 'dialogue'|'subtitle'|'narration';
}

export interface ContinuityEdge {
  edgeId: string;
  fromShotId: string; toShotId: string;  // deterministic
  kind: 'character'|'prop'|'costume'|'space'|'emotion'|'action_state'|'dialogue_timing';
  description: Sourced<string>;
  breakRisk: 'low'|'medium'|'high';
  evidence: EvidenceRef[];
}

export interface OpenQuestion {        // v1.1 新增
  questionId: string;                  // OQ_01
  kind: 'identity_ambiguous'|'beat_boundary'|'state_conflict'|'dialogue_attribution'
      | 'merge_conflict'|'evidence_gap'|'time_mapping_uncertain';
  targetPath: string;                  // 例：characters[0].name / beats[2].startSec
  description: string;
  candidates: { value: string; support: EvidenceRef[] }[];
  evidence: EvidenceRef[];
  blockingLevel: 'blocks_identity'|'blocks_beat'|'advisory';
  status: 'open'|'resolved'|'dismissed';
  resolution?: { decisionId: string; note: string };
  createdAt: string;
}

export interface MergeDecision {       // v1.1 新增：跨片归并留痕
  decisionId: string;                  // MD_01
  entityType: 'character'|'beat'|'scene'|'prop';
  leftIds: string[]; rightIds: string[];
  decision: 'merged'|'kept_separate'|'queued_for_human';
  basis: {
    exactNameMatch: boolean;
    costumeAnchorMatch: boolean;
    shotOverlap: boolean;
    timeAdjacent: boolean;
    sceneMatch: boolean;
    dialogueBoundaryRespected: boolean;
  };
  score?: number;                      // 0..1（AI 建议相似度，仅参考）
  provenance: ProvenanceKind;
  decidedAt: string;
  openQuestionId?: string;             // 无法确认时必须指向 OQ
}
```

### 4.5 生成记录与版本差异（回答四个溯源问题）

```ts
/** work-model.run.json：这次生成到底怎么跑的 */
export interface WorkModelRun {
  runId: string;                       // RUN_20261210T192500
  itemId: string;
  mode: 'full'|'incremental';
  extractionRuleVersion: string;
  budgetBytes: number;                 // 12288（完整请求体口径）
  chunkPlanHash: string;               // ChunkPlan 摘要，规则变更即可复现
  modelRefs: string[];                 // 实际使用的模型标识（来自 callStudioTextAI.engine）
  chunks: {
    chunkId: string;
    shotIds: string[];
    businessPayloadBytes: number;      // 业务载荷
    requestBytes: number;              // 完整请求体（预算判据）
    status: 'pending'|'running'|'succeeded'|'failed'|'skipped'|'too_large';
    attempts: number;
    skillId: string; skillVersion: string;
    modelRef?: string;
    auditTaskId?: string;
    durationMs?: number;
    error?: { code: string; message: string };
  }[];
  startedAt: string; finishedAt?: string;
  status: 'running'|'completed'|'partial'|'blocked'|'failed';
  /** 归并依据的模型版本与规则版本 */
  mergedFromModelVersions: number[];
  notes: string[];
}

/** work-model.history/diffs/<from>-<to>.json */
export interface WorkModelDiff {
  fromVersion: number; toVersion: number;
  createdAt: string;
  ruleVersionChange?: { from: string; to: string };
  modelRefs: string[];
  entries: {
    path: string;                      // characters[0].name
    before: string; after: string;
    causedBy: 'rechunk'|'remerge'|'human_confirm'|'human_edit'|'rule_change'|'new_evidence';
    reason: string;
  }[];
  summary: string;                     // 一句话说清"为什么与上一版不同"
}

/** work-model.human.json */
export interface HumanDecision {
  decisionId: string;                  // HD_01
  targetPath: string;
  action: 'confirm'|'edit'|'reject'|'resolve_open_question';
  before?: string; after?: string;
  note?: string;
  decidedAt: string;
  resultingVersion: number;
}
```

**四个溯源问题的回答路径（契约要求，E1 验收逐条问）**

| 问题 | 必须能读取的记录 |
| --- | --- |
| 这个人物身份是怎么确定的？ | `CharacterProfile.identityBasis`（nameSource / costumeAnchors / frameRefs）→ `MergeDecision[]` → `evidence` 帧路径 |
| 这段剧情为什么被归为同一个 Beat？ | `BeatNode.mergeBasis`（timeAdjacent / sameScene / noDialogueCut / transition）+ `shotIds` + `dialogueLineIds` + `evidence` |
| 这条人物状态变化来自哪个镜头？ | `StateChange.atShotId` + `atSec` + `evidence`（该镜头代表帧）+ `cause` |
| 这次语义模型为什么与上一版不同？ | `WorkModelDiff.entries[].causedBy/reason` + `WorkModelRun.chunks`（哪片新跑/失败/补跑）+ `extractionRuleVersion` |

### 4.6 确定性校验器 `validateWorkModel`

校验项（全部 deterministic，失败即 `INVALID_WORK_MODEL`，带 code）：

1. `shotIds / clipId` 必须存在于 `analysis.json`（孤儿引用 = 0）；
2. 13 镜时间由 `probe.shotDurs` 累计，`beats` 覆盖 `[0, duration]`，空洞 > 0.05s 或重叠 > 0.05s 即失败；
3. `DialogueLine.text` 与源数据逐字一致（PR1）；
4. `speaker` 无证据却为 `deterministic` → 失败（PR2）；
5. 每个 `ai_inferred` 有证据或已进 `openQuestions`（PR6）；
6. 每个 `human_confirmed/human_edited` 有对应 `HumanDecision`（PR5）；
7. `coverage.missingShotIds` 非空时，整体状态只能是 `PARTIAL`；
8. `schemaVersion / extractionRuleVersion` 必须存在且与 run ledger 一致。

---

## 5. 数据来源与可信度

| 数据 | 来源 | 类型 | AI 可否覆盖 |
| --- | --- | --- | --- |
| 镜号/时间码/时长/画幅/帧率 | `probe` + `shotDurs` 累计 | deterministic | 否 |
| 对白/字幕原文 | `analysis.json shots[].dialogue` | deterministic | 否（只允许人工确认后改） |
| 说话人归属 | 字幕署名/画面/音轨 | observed_fact（有证据）/ ai_inferred | 是，但必须标推断 |
| 现有提示词 | `analysis.json` | deterministic | 仅经提案+确认（E4） |
| 剧情段落/情绪/关系 | `story-understanding`（L2）+ 分片抽取 | observed_fact + ai_inferred | 是，保留旧版本 |
| 人物动机/弧光 | AI 语义 | ai_inferred | 是，标未确认 |
| 空间连续性 | AI + 证据帧 | mixed | 是 |
| 用户裁决 | 确认/拒绝/编辑 | human_confirmed / human_edited | 只由用户产生 |

UI 强制：推断项带"推断"角标；`openQuestions` 非空时顶部提示"有 N 项证据不足/存在冲突待你判断"，不允许静默忽略。

---

## 6. 分片预算与并发（硬门）

### 6.1 两个字节口径（必须先定清楚再实现）

```ts
/** 业务载荷：模型真正要读的内容（系统纪律 + 用户内容），不含通信封装 */
businessPayloadBytes = byteLengthUtf8(JSON.stringify({
  systemInstruction: systemInstructionWithJsonModeSuffix,  // 与 ai-channel 拼法一致
  prompt,
}));

/** 完整请求体：实际发往网关的 HTTP body */
requestBytes = byteLengthUtf8(JSON.stringify({
  model, stream: false,
  messages: [{role:'system',content:sys}, {role:'user',content:prompt}],
}));
```

- **预算判据 = `requestBytes`**，默认 `12288`（依据：批 3 成功请求体实测 12,832 字节）。
- `businessPayloadBytes` 只作诊断与优化依据，不单独作为放行条件。
- 两者差值为封套开销（模型名 + 固定键），必须由**同一个构造函数**产出，禁止两处各算一遍（见 C1）。
- 所有字节数为 **UTF-8 实际字节**（`Buffer.byteLength(s,'utf8')`），不用字符数估算。

### 6.2 预检与放行

1. 分片后逐片计算 `requestBytes`；
2. `> budgetBytes` → **不发起请求**，按规则继续拆（只拆到完整镜头边界）；拆完仍超 → 该片 `too_large`；
3. 单镜头自身超预算 → 整体状态 `UNABLE_TO_CHUNK_SAFELY`（`BLOCKED` 类），明确报告"该镜头无法安全分片"，**禁止**静默截断对白、删镜头、删人物状态；
4. 允许的压缩手段只有：去掉与本次抽取无关的字段（如 `copyReadyPrompt` 等重复渲染文本）、缩短证据帧数量（保留每镜 1 帧）；**禁止**删对白、剧情节点、人物状态、连续性锚点；
5. 预检结果写入 run ledger（`businessPayloadBytes / requestBytes / status`），可复核。

### 6.3 并发与重试（E1 定案）

- **并发 = 1**（串行）。理由：先验证真实通道在连续多片调用下的稳定性；不因配置"允许 2"就宣称通道稳定。
- 提高到 2 需要独立压力测试（`test:channel-concurrency`，连续 N 次分片调用 + 失败率/耗时统计），通过前不得提。
- 重试：首次 + **最多 2 次重试**（总 ≤3 次），只对可重试错误（超时、5xx、`utf-8 codec ... unexpected end of data` 类解码失败）重试；`BUDGET_EXCEEDED`、4xx、契约错误不重试。
- 失败如实：任一片最终失败 → run `partial`，缺失片进 `coverage.missingShotIds`；全部失败 → `blocked`；禁止把部分成功写成 `completed`。

---

## 7. Skills 调度契约

- 唯一入口 `buildRegistry(activeRoot).candidatesForTask(task)`；只按 `tags` + `dependsOn` 决策；选择理由写 `AuditStepRecord.selectionReason`。
- 执行唯一入口 `runDirectorTask(task, {registry, onStepComplete, onProgress?})`；依赖按拓扑展开（批 3 已修）。
- E1 需要的能力标签（新增，不改既有）：`work_understand`、`work_model`、`chunk_extract`、`chunk_merge`。
- E1 新增技能（薄）：
  - `executable:work-model-extract`（单片抽取，输出该片 beats/characters/scenes/dialogue/state/edges 片段）
  - `executable:work-model-merge`（跨片归并 + 冲突标注 + MergeDecision）
- `story-understanding`（整片 L2）与分片技能并存：整片结果作为**交叉校验源**，冲突进 `openQuestions`，不静默取其一。
- 中间结果触发重规划：`openQuestions` 存在 `blocks_*` 级别时，`onStepComplete` 追加 merge 复核步。
- 作品模式下 `reverse-director.ts` 不再调用 `selectSkillsForDirectorTask`（E4 完成；E1 不改该文件）。

调度计划与审计必须能回答"本次任务用了哪些技能、为什么"。

---

## 8. 导演规划器（接口保留，E2 实施）

```ts
export interface DirectorRequest {
  mode: 'work_understand'|'work_plan'|'work_revise'|'work_quality'|'work_impact'
      |'shot_revise'|'shot_check';
  itemId: string;
  userRequest: string;           // 原话原样留存
  scope?: { beatIds?: string[]; unitIds?: string[]; shotKeys?: string[] };
  options?: { persist?: boolean; maxUnitSec?: number; planStrategy?: string };
}

export interface DirectorRunResult {
  mode: DirectorRequest['mode'];
  status: 'COMPLETED'|'NEEDS_REVIEW'|'PARTIAL'|'BLOCKED'|'FAILED';
  taskId: string;
  plan: DirectorPlan;
  invokedSkills: { skillId: string; status: string; modelRef?: string; durationMs: number }[];
  workModel?: { version: number; covered: number; total: number; openQuestions: number };
  unitPlan?: UnitPlan;                    // E2
  impact?: ImpactReport | null;           // E3
  proposalId?: string | null;             // E4
  qualityReport?: { findings: number; blocking: number };  // E3
  blockedReasons: string[];
  message: string;                        // 面向用户，不含内部技能编号
}
```

E1 只使用 `work_understand` 分支；其余字段类型先定、返回 `undefined`。

---

## 9. 生成单元规划规则（E2 实施，规则本轮定案）

### 9.1 合并判断（替代"有对白就禁止合并"）

合并候选必须同时满足：

1. **对白完整性**——合并后不出现半句对白（硬约束，不满足即不合并）；
2. **对白属于同一连续剧情段落**——同一 beat 或相邻且 transition 连续；
3. **说话与回应时序**——问-答对被合并则必须整段包含，不得跨单元断开；
4. **动作连续性**——动作链未被切断（起手/过程/收势在同一单元）；
5. **情绪连续性**——`inEmotion/outEmotion` 不出现跳变（跳变需单独成单元）；
6. **场景与人物连续性**——同场景/同光色/同人物组合优先合并（跨场景默认不合并）；
7. **合并时长 ≤ `maxUnitSec`**（画像上限；缺失时 10s 且标 `profile_unknown`）；
8. **不改变素材层**——不重排、不改镜号、不改提示词。

对白存在本身不禁止合并；**对白完整性才是硬约束**。

### 9.2 拆分规则

- 只在**可靠依据**处拆：剧情节点边界、动作边界、对白边界；
- 不得截断完整对白；
- 无可靠依据（例如单一长镜内无动作/对白变化点）→ `NEEDS_REVIEW`，不强行拆；
- 拆分产物 `splitFrom` 指向父节点，父节点原样保留。

### 9.3 PlannedUnit（补齐原始时间映射）

```ts
export interface PlannedUnit {
  unitId: string;                    // U01（同输入同 ID，稳定）
  beatIds: string[];
  sourceShotIds: string[];           // 非空，真实镜号
  sourceClipIds: string[];           // 与现有 CLIP 对齐时填
  /** 关键补充：可精确追溯每个原始镜头在本单元内的起止 */
  sourceTimeRanges: { shotId: string; startSec: number; endSec: number }[];
  startSec: number; endSec: number; durationSec: number;
  splitFrom?: { kind: 'shot'|'clip'|'beat'; id: string };
  dialogueLines: string[];           // lineId 列表
  dialogueComplete: boolean;         // 由确定性校验计算
  continuity: { inEmotion: string; outEmotion: string; handover: string[] };
  generationMode: 'single_shot'|'multi_shot_merge'|'split_of_shot';
  mergeBasis?: { criteria: string[]; notes: string };   // 命中的 8 项依据
  risks: string[];
}
```

追溯链硬要求：`unit → beat → shot → sourceTimeRanges` 任一环缺失 → `INVALID_PLAN`。`analysis.json`、镜号、提示词零变化（指纹断言）。

---

## 10. 跨镜头影响分析（范围必须诚实）

```ts
export interface ImpactReport {
  schemaVersion: 1;
  changeRef: { kind: 'unit'|'shot'|'field'; id: string; fields: string[] };
  directShots: string[];
  propagatedShots: string[];              // 已发现的传播影响（≤2 跳）
  uninspectedRelatedShots: string[];      // 存在关联但未检查（v1.1 新增，必须列出）
  traversalDepth: number;                 // 本次实际深度
  maxTraversalDepth: number;             // 当前性能边界=2
  truncated: boolean;                     // 是否因上限停止
  coverageStatus: 'complete_within_depth'|'depth_limited'|'insufficient_evidence';
  edges: ContinuityEdge[];
  findings: {
    level: 'CONFLICT'|'POTENTIAL_CONFLICT'|'CONSISTENT'|'INSUFFICIENT_EVIDENCE';
    shotId: string; field: string;
    original: string; conflicting: string;
    reason: string; scope: string; suggestedFix: string; needsHuman: boolean;
  }[];
  computedBy: 'graph_traversal'|'ai_semantic'|'mixed';
}
```

规则：
1. `maxTraversalDepth = 2` 是**性能边界**，不是事实边界；只报告"2 跳内所见"。
2. 图遍历 2 跳后仍有邻居 → `truncated = true`、`coverageStatus = 'depth_limited'`，并把邻居放入 `uninspectedRelatedShots`；UI 必须显示"影响范围受限，尚有 N 个关联镜头未检查"。
3. AI 语义判断只能补充/细化 `directShots` 与 `propagatedShots`；**不得**把 `uninspectedRelatedShots` 判为"无影响"或从报告中隐藏。
4. 任何跨镜头修复只能生成独立待确认提案（`origin: 'impact_fix'`），禁止自动改。

---

## 11. 质检与真实生成结果输入契约

### 11.1 复用边界

质检复用 `server/reverse-review.ts`（`ReviewReport`/`ReviewFinding`/`runDirectorReview`/`diffReviewSnapshot`/`reconcileStaleFindings`），**不重复建设质检系统**。

### 11.2 `ReviewEvidenceBundle`（v1.1 新增正式契约）

```ts
export interface ReviewEvidenceBundle {
  schemaVersion: 1;
  bundleId: string;                   // RVB_01
  itemId: string;
  unitId: string;                     // 被检查的生成单元
  sourceShotIds: string[];            // 单元对应原始镜头
  planRef: { planId: string; planVersion: number };
  workModelRef: { version: number; extractionRuleVersion: string };
  /** 外部平台的生成结果 */
  artifacts: {
    kind: 'video'|'image'|'screenshot'|'text';
    path: string;                     // 落盘路径（剧库内证据目录，按作品隔离）
    mimeType?: string;
    durationSec?: number;
    frameCount?: number;
  }[];
  generationTimeRange?: { startSec: number; endSec: number };  // 结果覆盖的时间范围
  /** 这次生成对应的参考提示词版本（防止"拿新提示词验旧结果"） */
  promptRef: {
    kind: 'image'|'video'|'copyReady';
    versionNumber: number;
    fingerprint: string;              // fingerprintPrompt 结果
  };
  requestedModel?: { name: string; params?: Record<string, unknown> }; // 用户提供时记录，不校验真实性
  source: 'user_upload'|'external_platform_export'|'manual_note';
  integrity: {
    complete: boolean;                // 是否覆盖单元全时长/全镜头
    missingParts: string[];           // 缺哪些镜头/时间段
    note?: string;
  }
  uploadedAt: string;
  uploadedBy?: string;                // 角色标识，不落敏感信息
}
```

落盘：`<item>/review_evidence/<bundleId>.json`（与 `review_findings.json`、`analysis.json` 隔离）。
与现有结构衔接（additive，E3 实施）：`ReviewReport.evidenceBundleIds?: string[]`、`ReviewFinding.evidenceBundleId?: string`。

### 11.3 质检规则

1. 质检必须先解析 `ReviewEvidenceBundle`，把"外部结果"与 `UnitPlan` 版本、`WorkModel` 版本、原始镜头、参考提示词指纹对齐；
2. 对齐失败（例如提示词指纹与记录不符、单元与镜头不匹配）→ `NEEDS_REVIEW`，不得出结论；
3. 证据不足（`integrity.complete=false` 且缺关键镜头/时间段）→ `INSUFFICIENT_EVIDENCE`，明确列出缺什么；
4. 结论分级沿用 `CONFLICT/POTENTIAL_CONFLICT/CONSISTENT/INSUFFICIENT_EVIDENCE`；`ReviewFinding` 必须带 `shotIds`、`evidence`、`suggestion`；
5. 质检只写 `review_findings.json` 与证据包引用，不改提示词、不建改写提案；
6. AIstudio 不接入视频生成 API、不购买额度；生成由用户在外部完成，导演只负责"检查它是否符合规划"。

---

## 12. 提案、确认、版本与恢复

- 状态机沿用 `pending → claimed → written → snapshotted → completed`，失败 `rollbackClaimToPending`；中断由 `reconcileApplyingProposal`/`reconcileAllApplyingProposals` 对账。
- 提案仓并轨（R3）：统一 `_director_proposals/`；`LocalProposalRecord` 增 `scope: 'shot'|'work'|'unit'`（缺省 `'shot'`）；`<item>/proposals/` 旧仓**只读兼容**（读到时标 `legacy: true`），不迁移、不删除。
- 并发（R7）：同一作品同一时刻只允许一个 `scope=work` 的 applying 提案，串行写入；前端显示等待状态（"排队写入中"），不静默等待。
- 版本：作品内容走 `item.versions` + `restoreReverseItemVersion`；语义模型与单元方案各自版本化，不与作品版本混用；恢复必须留新版本记录，不覆盖历史。
- 错误码：`BOUNDARY_VIOLATION`/`BOUNDARY_REVIEW_REQUIRED`(403)、`ALREADY_APPLIED`(409)、`CROSS_WORK_CONTEXT_MISMATCH`(409)、`BUDGET_EXCEEDED`(400)、`INVALID_PLAN`(400)、`INVALID_WORK_MODEL`(400)、`UNABLE_TO_CHUNK_SAFELY`(409)、`WORK_MODEL_STALE`(409)、`CHANNEL_UNAVAILABLE`(502)。
- **E1 不产生任何提案**：语义模型写入 `director/` 目录，不属于作品内容写入。

---

## 13. 异常处理

| 异常 | 处理 | 用户可见 |
| --- | --- | --- |
| 超时 / 5xx / `utf-8 codec … unexpected end of data` | 同通道重试 ≤2（总 ≤3）；仍失败 → 该片 failed | "AI 通道暂时不可用，已保留已完成部分，可重试" |
| 单片失败 | run `partial`，`missingShotIds` 列出 | "还有 N 个镜头未理解，可继续补" |
| 单镜超预算 | `too_large`，整体 `UNABLE_TO_CHUNK_SAFELY` | "这个镜头太长，无法安全拆分，需要你决定" |
| AI 返回非法 JSON | `robust-json.ts` 解析，两次失败 → `NEEDS_REVIEW` | "模型返回格式异常，需要你确认" |
| 跨片冲突 | `openQuestions`，不自动裁决 | "有 N 处需要你判断" |
| 归并无法确认是否同一人物 | 不合并，进 `openQuestions(identity_ambiguous)` | "有两个疑似同一人物，需要你确认" |
| 应用中断 | 启动对账，重放或回滚 | "上次写入未完成，已恢复/已回滚" |
| 画像缺失 | 10s 保守 + `profile_unknown` | "按保守时长规划" |

---

## 14. HTTP 与前端契约

| 路由 | 状态 | 说明 |
| --- | --- | --- |
| `POST .../director/local/propose`、`.../local/check`、`.../local/apply` | 保留 | 镜头模式（批 3） |
| `GET .../director/workspace` | 保留 + 追加字段 | `workModelSummary?`、`planSummary?`、`openQuestionsCount?` |
| `POST .../director/extract-graph` | 改造（E4） | 内部改 `mode=work_understand` 分片链路，**响应字段只追加** |
| `POST .../director/propose` | 改造（E4） | 内部改 `mode=work_revise`，字段只追加 |
| `POST .../director/proposals/:id/apply|reject` | 保留 | 作品级确认 |
| `POST .../director/work/understand` | 新增（E1） | 构建/增量补片；返回 run + coverage |
| `GET .../director/work/model` | 新增（E1） | 读 `WorkModel`（含 coverage/openQuestions/version） |
| `GET .../director/work/runs` | 新增（E1） | run ledger（进度、每片状态、模型、字节） |
| `GET .../director/work/diff?from=&to=` | 新增（E1） | WorkModelDiff（回答"为什么与上一版不同"） |
| `POST .../director/work/plan`、`GET .../work/plans` | 新增（E2） | 单元方案与比较 |
| `POST .../director/work/impact` | 新增（E3） | 影响分析 |
| `POST .../director/work/quality` | 新增（E3） | 质检（含 `evidenceBundleId`） |
| `POST .../director/work/evidence` | 新增（E3） | 上传 `ReviewEvidenceBundle` |

前端：三入口共用组件层，差异在布局与流程；作品导演面板三段式"我理解的作品 / 制作计划（E2） / 需要你判断的问题"；所有 AI 建议一律"生成待确认提案"，无"直接应用建议"按钮；E1 在 AI 反推剧情入口内提供"语义模型"检视面板（可导出 JSON、可按字段追溯证据、可确认/编辑并落 `HumanDecision`）。

---

## 15. 与现有代码的接口映射

| 现有实现 | 本阶段动作 | 具体接口 | 阶段 |
| --- | --- | --- | --- |
| `skill-registry.ts` | 复用（唯一路由） | `buildRegistry`、`candidatesForTask` | E1 |
| `dispatcher.ts` | 复用 + 增 `onProgress?`（additive） | `planTask`、`runDirectorTask` | E1 |
| `skill-audit.ts` | 复用 + 记录 `modelRef`（additive） | `DirectorAuditStore`、`recoverPendingTasks` | E1 |
| `skill-types.ts` | 增可选字段（不改既有语义） | `AuditStepRecord.modelRef?`、`SkillResult.engine?` | E1 |
| `ai-channel.ts` | **只加测量能力**：抽出请求体构造函数 + `measureStudioTextRequestBytes`；协议/配置不变 | `callStudioTextAI` 保持签名 | E1 |
| `skills/story-understanding.skill.ts` | 复用（整片 L2），不与分片技能混用 | `storyUnderstandingManifest` | E1 交叉校验 |
| `skills/evidence-collector.ts` | 复用（分片证据帧） | `collectShotFrames` | E1 |
| `server/l2/*` | 复用只读/版本化 | `loadL1Analysis`、`computeL1Fingerprint`、`saveL2Analysis`、`validateL2Analysis` | E1 |
| `model-profiles.ts` | 复用（E2 才调用 `planGenerationUnits`） | `loadActiveModelProfiles`、`planGenerationUnits` | E2 |
| `local-proposal-store.ts` | 扩展 `scope` 等（E4） | `savePendingProposal` 等不变 | E4 |
| `local-shot-director.ts` | 复用（不改） | `proposeShotRevision`/`checkShotConsistency`/`applyShotRevision` | — |
| `shot-intent.ts`/`shot-boundary.ts` | 复用思路与词表（作品级边界借鉴） | `buildShotIntentBoundary`、`validateRevisionBoundary` | E4 |
| `reverse-director.ts` | 改造为内核适配器（E4）；E1 不动 | 保留全部导出与类型 | E4 |
| `reverse-review.ts` | 复用（E3 加证据包引用） | `runDirectorReview`、`ReviewReport` | E3 |
| `reverse-lab.ts` | 复用 | `restoreReverseItemVersion` | E4 |
| `skill-learning.ts` | 作品模式不再选技 | 移除 `reverse-director.ts` 的调用 | E4 |
| `server.ts` | E1 仅新增 4 条 work 路由；E4 改造 2 条 | 见 §14 | E1/E4 |

---

## 16. 模块清单（按阶段标注，不为补文档而堆模块）

**E1 必须（5 个新文件，全部薄）**

| 文件 | 职责 |
| --- | --- |
| `server/director/director-kernel.ts` | `DirectorRequest → DirectorRunResult`；E1 只实现 `work_understand` 分支 |
| `server/director/work-model.ts` | 类型 + `validateWorkModel` + 版本/指纹/diff/human 台账读写 |
| `server/director/work-model-chunker.ts` | `ChunkPlan` 构造 + 预算预检调用 |
| `server/director/skills/work-model-extract.skill.ts` | 单片抽取技能 |
| `server/director/skills/work-model-merge.skill.ts` | 跨片归并 + MergeDecision + openQuestions |

**E2–E4 预留（本轮只定契约）**：`unit-planner.skill.ts`、`plan-store.ts`、`impact-analyzer.skill.ts`、`quality-check.skill.ts`、`review-evidence.ts`、`WorkDirectorPanel` 组件。

**不新建**：第二套注册表/调度器/提案仓/审计/版本系统；独立剧情 AI；独立审片助手页面；独立质检系统。

---

## 17. E1 实施范围与验收标准

**E1 只证明一件事**：AI 导演能把一部真实作品拆分理解，形成**完整、可追溯、可核对**的结构化作品语义模型。

### E1-A 确定性抽取（不调用 AI）
- 内容：13 镜镜号、起止时间（`shotDurs` 累计）、时长、对白原文、原始提示词、素材映射（CLIP↔原片镜）。
- 验收：
  1. 13 镜起点/终点与 `shotDurs` 累计一致（末镜终点 = `probe.duration` 32.67±0.02）；
  2. 每镜时间与 `timeRange` 解析结果一致（`SS:CC` 规则，C5）；
  3. 对白原文逐字一致（字符 diff = 0，5 条 CLIP 全覆盖）；
  4. 原始提示词与 `analysis.json` 逐字一致，且本阶段**不写回**；
  5. 对 `analysis.json` 只读：校验前后 sha256 相同（`153b6278…f9c6`）。

### E1-B 分片 AI 理解
- 内容：`ChunkPlan`（≤12KB 请求体、镜头不切断、对白不跨片）→ 每片独立真实调用 → 独立审计。
- 验收：
  1. 每片 `requestBytes ≤ 12288`（run ledger 可复核），且无片因预算删对白/状态；
  2. 每片独立 `auditTaskId`，记录 `skillId/skillVersion/modelRef/status/attempts/durationMs`；
  3. 语义结论全部带 `provenance + confidence + evidence`；
  4. 人为制造 1 片失败 → run `partial`，`missingShotIds` 正确；重跑只补该片；
  5. 并发实测 = 1（日志可证），重试 ≤2。

### E1-C 跨片归并
- 内容：人物身份归并、剧情节点归并、状态时间线、场景关系、镜头连续性、冲突检测。
- 验收：
  1. 同一人物跨片出现（如 CLIP_01 的树叶空镜与 CLIP_02 的少年）**不误合并**；
  2. 同名/同服装锚点的人物归并必须留下 `MergeDecision`（basis 逐项可读）；
  3. 无法确认时**不合并**，进 `openQuestions(identity_ambiguous)`；
  4. 每处冲突都有 OQ 记录（禁止"为了让结果完整"抹平冲突）；
  5. `beats` 的 `mergeBasis` 可解释（时间相邻/同场景/未切对白）。

### E1-D 语义模型验收
- 验收：
  1. `work-model.json` 通过 `validateWorkModel` 全部 8 项；
  2. 可导出 JSON（前端一键导出，字段完整）；
  3. 抽查 5 条结论可追溯到证据（帧路径/对白/时间码）；
  4. 增量重算：删除 1 片后重跑，仅补该片，版本 +1，diff 说明原因；
  5. 版本比较与恢复：能读 `history/v(n-1).json` 并回到旧版（生成新版本，不覆盖）；
  6. 四个溯源问题全部可答（§4.5 表）。

### E1 明确不做
生成单元合并拆分（E2）、作品级自动改编（E4）、跨镜头自动修复（E3）、全局审片助手、新模型接入、正式作品写入。`UnitPlan` 接口保留但**不得提前实施**。

### E2–E5 预留验收（本轮只写标准）
- E2：单元可追溯（`sourceTimeRanges` 非空）、合并依据命中 8 项、无可靠依据时 `NEEDS_REVIEW`、两版方案可比较、`analysis.json` 指纹不变。
- E3：影响报告含 `uninspectedRelatedShots/truncated` 且不冒充完整；质检证据不足返回 `INSUFFICIENT_EVIDENCE`；零写入。
- E4：两仓并轨（legacy 只读）、同一请求改造前后补丁等价、`selectSkillsForDirectorTask` 在作品路径不再出现。
- E5：三入口同一内核（同请求同结果）、W01–W07 对九条目标验收。

---

## 18. 数据安全与隔离

1. 正式作品 `rev_mxc6w832_tche` 全程只读；写入只发生在新建副本（标题含`【整体导演·测试副本】`）。
2. 前后各算一次作品目录树指纹（当前基线 `6f6f9c715b7cf0dc8f29533d3bc21a66`）与 `analysis.json` sha256（`153b6278…f9c6`），写入 `docs/evidence/stage4/`。
3. 语义模型/方案/证据包全部落 `director/` 或 `review_evidence/`，与 `analysis.json`、`snapshots/`、`review_findings.json` 互不覆盖。
4. 提案安全机制不削弱：服务端签发、CAS 申领、过期指纹、跨作品拒绝。
5. 拒绝/失败/检查/质检零写入。
6. 不删历史版本、语义模型、方案、证据包、素材。

---

## 19. 七项风险 · 正式决策（定案，不再待确认）

| 风险 | 正式决策 | 落地要求 |
| --- | --- | --- |
| R1 首次语义构建耗时 | **接受**，允许多次调用 | 必须有进度（`GET .../work/runs`）、增量补片、断点恢复（run ledger 驱动） |
| R2 64KB 解码异常 | **有条件接受**，不改网关 | 最多重试 2 次（总 ≤3），失败如实 `PARTIAL/BLOCKED`，不换模型、不模拟 |
| R3 两套提案仓并轨 | **旧仓只读兼容** | 不迁移、不删除历史；新写入统一 `_director_proposals/`，`scope` 缺省 `shot` |
| R4 旧路由响应改造 | **只追加字段** | 不删除、不改变旧字段语义；前端可渐进接入 |
| R5 模型时长画像未知 | **10 秒保守规划值 + `profile_unknown`** | 不得声称已验证任何模型（含 `hy4flash-free`）的 10 秒生成能力 |
| R6 质检与 reverse-review | **复用现有** | 不重复建设；只加 `ReviewEvidenceBundle` 与引用字段 |
| R7 作品级提案串行 | **同作品串行写入** | 前端显示"排队写入中"，不静默等待 |

> R5 说明：10 秒是**临时保守规划策略**，与 `hy4flash-free` 或任何视频模型的真实时长能力无关。

---

## 20. 术语

- **入口**：用户可见的产品面（AI 导演 / 专业工作台 / AI 反推剧情）。
- **模式（mode）**：内核支持的任务类型，不构成入口。
- **素材层**：L1 13 镜 + `analysis.json` 的 CLIP 与提示词，只读。
- **语义层**：`WorkModel`，结构化剧情/人物/场景/状态/连续性，带 provenance。
- **规划层**：`UnitPlan`，可合并拆分的单元方案，可多版本比较（E2）。
- **run ledger**：一次语义生成的逐片执行记录，支撑进度、重试与断点恢复。
- **coverageStatus**：影响分析覆盖状态，明确是否受两跳上限限制。

---

## 附录 A · 六项修订对照表

| # | v1 的问题 | v1.1 的修订 | 位置 |
| --- | --- | --- | --- |
| 1 | 把"作品导演/镜头导演/镜头检查"当三个业务入口 | 入口=AI 导演/专业工作台/AI 反推剧情；其余为 mode；同内核同能力 | §1 P1/P11、§3.1、§3.2 |
| 2 | `SceneProfile`、`OpenQuestion` 被引用未定义；provenance 规则不完整；无生成记录 | 补齐结构；PR1–PR7；`WorkModelRun`/`WorkModelDiff`/`HumanDecision`/`MergeDecision`/`identityBasis`/`mergeBasis`；四问可答 | §4 |
| 3 | 预算按估算、口径混用、并发含糊 | UTF-8 字节；业务载荷 vs 请求体分列；预检前置；超预算不发起；不得删核心信息；单镜超预算 `UNABLE_TO_CHUNK_SAFELY`；并发 1、重试 ≤2 | §6 |
| 4 | "有对白禁止合并" | 8 项合并判断；对白完整性为硬约束；拆分需可靠依据否则 `NEEDS_REVIEW`；`sourceTimeRanges`；四段追溯 | §9 |
| 5 | 两跳遍历结果被当作完整影响 | `uninspectedRelatedShots/traversalDepth/truncated/coverageStatus`；禁止冒充完整；AI 不得判未检查为无影响 | §10 |
| 6 | 质检无外部结果输入契约 | `ReviewEvidenceBundle` 全字段 + 落盘 + 与 Plan/WorkModel/提示词版本关联 + 证据不足 `INSUFFICIENT_EVIDENCE` | §11 |

## 附录 B · v1 内容处置清单

**原样保留**：原则 P1–P10；现状资产盘点的接口名与代码映射；分层图骨架；`DirectorRequest/DirectorRunResult`；`ImpactReport` 分级词表；提案状态机与错误码主体；E1–E5 分阶段命题；数据安全条款；"不新建第二套…"清单。

**修改**：入口定义（3.1/3.2）；WorkModel 结构（补齐+溯源）；预算与并发（6）；单元合并规则（9）；影响范围字段（10）；质检输入（11）；§19 由"待确认"改为"定案"；E1 由笼统一句改为 E1-A/B/C/D。

**废弃**：v1 中"作品导演 / 镜头导演 / 镜头检查 = 三个业务入口"的表述；"`ImpactReport` 已含完整影响范围"的隐含假设；"存在对白就禁止合并"；"并发 2 可启用"的默认；"两跳即全部"的表述。

**新增标识**：`work-model-extract`、`work-model-merge` 技能；`WorkModelRun`、`WorkModelDiff`、`HumanDecision`、`MergeDecision`、`OpenQuestion`、`SceneProfile`、`ReviewEvidenceBundle`；错误码 `INVALID_WORK_MODEL`、`UNABLE_TO_CHUNK_SAFELY`。

## 附录 C · 尚未解决的设计冲突与风险

| # | 冲突/风险 | 现状 | 影响 | 处理建议 |
| --- | --- | --- | --- | --- |
| D1 | `timeRange` 格式非标准（`06:93`），且单镜起止无字段 | 已核实（C5/C6） | 需专用解析 + `shotDurs` 交叉校验 | E1-A 加解析单测；若解析失败进 `openQuestions(time_mapping_uncertain)` |
| D2 | 对白逐句时间缺失（`analysis.json` 只有整条文本） | 已核实 | 质检"对白与动作时间关系"只能 `approximate` | `DialogueLine.timingPrecision` 显式标注；不伪造精确时间 |
| D3 | `story-understanding` 整片单次 vs E1 分片 | 已核实（C4） | 整片调用本身可能超预算（本作品 5 CLIP 尚可，长作品不行） | E1 分片技能为主；整片 L2 仅在预算内调用，超预算标 `skipped(too_large)` |
| D4 | 通道 64KB 外部故障未根治 | 批 3 实测 | 偶发需重试 | 按 R2 执行；不宣称通道稳定 |
| D5 | 语义模型"人物身份"依赖 AI 视觉证据帧判断，无面部识别能力 | 现有能力边界 | 身份归并可能保守（多进 OQ） | 接受保守；不得为"看起来完整"强合并 |
| D6 | 两仓并轨期间双读逻辑复杂度 | 设计层 | E4 实施风险 | legacy 只读包装，先读新后读旧，冲突以新为准并记日志 |
| D7 | 三入口 UI 复用度未知（`ReverseLabView` 与工作台组件差异大） | 未核实到组件边界 | E5 可能需较大 UI 调整 | E1 只在反推剧情入口加语义模型面板，不动其他入口 UI |

## 附录 D · 本轮未修改的证明（2026-12-10 19:25 之后）

- 代码文件：`find server src tools -newer docs/AIstudio整体导演-架构与接口契约v1.md` 返回**空**（无任何 `.ts/.tsx/.json` 代码文件比 v1 文档更新）；代码文件最新 mtime 为 `tools/director/run_boundary_tests.ts 19:02:09`（批 3 遗留，早于本轮）。
- 仓库状态：`git status` 中的 `M/??` 全部为批 2/批 3 遗留（`server.ts`、`src/api.ts`、`server/director/`、`tools/` 等），本轮只新增 `docs/` 下文档；未执行 commit/push/reset/clean。
- 正式作品：`analysis.json` sha256 `153b627858f8cae5e2331aaddbc942e685fbc269956cfe96ce19360fa367f9c6`；作品目录树指纹 `6f6f9c715b7cf0dc8f29533d3bc21a66`（与批 3 基线一致）。
- 未改动：`.studio_ai_channel.json`、网关、端口、`server.ts` 路由、任何 Skill 实现、任何正式剧库历史数据；未删除任何文件。

---

**本轮结束。** 等待产品负责人最终架构评审；未获确认不启动 E1 代码实施。
