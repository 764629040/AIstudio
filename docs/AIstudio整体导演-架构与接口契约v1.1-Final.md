# AIstudio 整体导演 · 架构与接口契约 v1.1 Final

> 状态：**最终执行版（可据此开工）**。本轮只修订文档，未实施 E1 代码。
> 历史版本保留：`docs/AIstudio整体导演-架构与接口契约v1.md`（v1）、`docs/AIstudio整体导演-架构与接口契约v1.1.md`（v1.1），本文件不覆盖、不删除它们。
> 项目：`/Volumes/SD/VSCode/豆包/AIstudio`；正式剧库：`/Volumes/SD/VSCode/豆包/AI 短剧`
> 验收作品：`rev_mxc6w832_tche`（仅隔离只读副本）
> 定位：架构设计阶段收口；确认后按 E1-A → E1-B → E1-C → E1-D 顺序实施

---

## 0. 本版修订摘要（三处）

| 编号 | 修订内容 | 落点 |
| --- | --- | --- |
| **P0-1** | 彻底消除"12,288 预算 vs 12,832 历史成功请求"的矛盾：12,288 是**本项目主动选择的保守安全预算**；12,832 只是历史观测参考值；预算判据是**唯一构造函数产出的实际完整 HTTP 请求体 UTF-8 字节**；超预算不调用；不得据历史成功推断通道稳定 | §6、附录 F |
| **P0-2** | WorkModel **全部 AI 语义字段**统一 provenance 契约：`keyProps`、`relations[].type`、`breakRisk`、`MergeDecision.basis` 四处重点修；其余字段逐项分类（确定性 / AI 语义 / 派生 / 系统元数据），并给出全字段台账 | §4、附录 E |
| **P1-3** | D1 非标准时间码、D2 逐句时间缺失、D3 整片 L2 与分片理解，三项从"设计风险"升级为 **E1 强制验收条款**（含具体测试用例） | §17、附录 G |

一句话原则：**AI 得出的每一句语义判断都要能回答"谁判的、多确定、凭哪条证据"；代码能算的绝不伪造置信度；判断不了就进 openQuestions，不合并、不静默修正。**

---

## 1. 设计原则

| 编号 | 原则 | 落地约束 |
| --- | --- | --- |
| P1 | 一个 AI 导演，三个业务入口 | 入口 = AI 导演 / 专业工作台 / AI 反推剧情；其余为 `mode`；共用内核、注册表、调度器、提案、审计 |
| P2 | 不是提示词编辑器 | 产出结构化决策（beat / unit / impact / finding / proposal），提示词只是渲染物 |
| P3 | 事实 / 推断 / 人工确认三分 | 每条语义结论带 provenance + confidence + evidence |
| P4 | 素材层只读 | L1 镜头、`analysis.json`、原始提示词、原片镜号不可变 |
| P5 | 全文不进单次提示词 | UTF-8 字节预算 + 分片 + 归并；超预算不发起 |
| P6 | 确定性优先 | 时间、镜号、时长、对白原文、结构计数、图遍历由代码计算 |
| P7 | 可追溯 | 结论回链到 `clipId / shotId / 时间码 / 对白 / L2 analysisId / 证据帧` |
| P8 | 提案不可绕过 | 写入只由服务端提案 ID 驱动 |
| P9 | 失败说真话 | 通道失败、证据不足、越权、无法安全分片均为显式状态 |
| P10 | 不扩业务边界 | 不做全局审片助手页面、不改 L1/L2 引擎、不接付费生成 API、不改网关/模型/端口 |
| P11 | 入口可分工，能力不分裂 | 三入口交互可异，能力必须同源 |
| P12 | 预算是硬门 | 预算校验是调用前置条件，不是事后告警 |
| **P13** | **确定性字段不伪造置信度** | 代码算出的值直接用原始类型，禁止包一层 `confidence: 1` 的 AI 语义壳 |
| **P14** | **判不了就留疑** | 证据不足一律 `insufficient_evidence` / `openQuestions`，禁止用"多条件为真"强推结论 |

---

## 2. 现状盘点与真实缺口

### 2.1 可复用资产（已核实）

| 模块 | 关键接口 | 用途 |
| --- | --- | --- |
| `server/director/skill-types.ts` | `SkillManifest`、`SkillResult`、`DirectorTask`、`DirectorPlan`、`AuditStepRecord`、`TaskMeta` | 全导演唯一描述模型 |
| `server/director/skill-registry.ts` | `buildRegistry(root)`、`candidatesForTask(task)`、`matchByTags` | 唯一路由 |
| `server/director/dispatcher.ts` | `planTask`、`runDirectorTask(task,{registry,onStepComplete})` | 唯一执行 |
| `server/director/skill-runtime.ts` | `invokeSkill`、`succeedResult/failResult/needsReviewResult/insufficientEvidenceResult` | 结果规范化 |
| `server/director/skill-audit.ts` | `DirectorAuditStore`、`loadAuditTask`、`recoverPendingTasks` | 审计/恢复 |
| `server/director/model-profiles.ts` | `ModelCapabilityProfile`、`loadActiveModelProfiles`、`PlanSegmentInput`、`planGenerationUnits` | E2 规划 |
| `server/director/local-shot-director.ts` | `proposeShotRevision`、`checkShotConsistency`、`applyShotRevision` | 镜头模式（已有） |
| `server/director/local-proposal-store.ts` | `savePendingProposal`、`claimProposalForApply`、phase 状态机、`rollbackClaimToPending` | 提案底座 |
| `server/director/skills/story-understanding.skill.ts` | **整片单次**技能（入参 `sourceVideoId`，产 `segments[]`，落 L2） | D3 的交叉校验源 |
| `server/director/skills/evidence-collector.ts` | `collectShotFrames` → `{shotId,framePath,atSec}`、`extractAudioTrack` | 分片证据帧 |
| `server/l2/*` | `loadL1Analysis`、`computeL1Fingerprint`、`ShotRecord`、`saveL2Analysis`、`validateL2Analysis` | L2 能力 |
| `server/reverse-director.ts` | `ReverseDirectorGraph`、`extractDirectorUnderstandingGraph`、`proposeDirectorAdaptation` | 作品级雏形（E4 改造） |
| `server/reverse-review.ts` | `ReviewReport`、`ReviewFinding`、`ReviewSourceSnapshot`、`runDirectorReview` | 质检（复用） |
| `server/reverse-lab.ts` | `restoreReverseItemVersion`、`item.versions` | 版本恢复 |
| `server/ai-channel.ts` | `callStudioTextAI({activeRoot,systemInstruction,prompt,jsonMode?,geminiSchema?}) → {text,engine}` | 唯一通道；请求体在函数内构造（见 C1） |

### 2.2 真实缺口

1. **两套提案仓**（`_director_proposals/` vs `<item>/proposals/`）；
2. **作品级链路整本塞提示词**（`extractDirectorUnderstandingGraph` 单次全量，约 380–530 行；`proposeDirectorAdaptation` 约 1046 行）；
3. **选技未走注册表**（`reverse-director.ts` 用 `skill-learning.ts` 的 `selectSkillsForDirectorTask`）；
4. **语义模型无生成过程记录**（现有 Graph 只有 `extractedAt/engine/groundedFromVersion`）。

### 2.3 文档 vs 代码冲突（不得假设代码已支持）

| # | 冲突/缺口 | 位置 | 处理 |
| --- | --- | --- | --- |
| C1 | `callStudioTextAI` 内部构造请求体（含 `model/stream/messages` 与 jsonMode 追加系统文本），调用方拿不到 body 与字节 | `ai-channel.ts` 337 行起 | E1 抽出**同一个**构造函数 `prepareStudioTextRequest` 并导出（发送与预算共用同一 body 对象），只加测量不改协议/配置 |
| C2 | `SkillResult`/`AuditStepRecord` 无模型标识 | `skill-types.ts` | 增可选 `modelRef?`（值取 `engine`），additive |
| C3 | `runDirectorTask` 无进度回调 | `dispatcher.ts` | 增可选 `onProgress`；进度同时落 run ledger |
| C4 | `story-understanding` 是整片单次技能 | 同名文件 | E1 分片走新 `work-model-extract`；整片 L2 仅在预算内调用（D3） |
| C5 | `timeRange` 非标准：`"00:00–06:93"`（`06:93` = 6.93 秒） | 真实验收作品 | 专用 `SS:CC` 解析 + `shotDurs` 累计交叉校验（D1） |
| C6 | 单镜起止未直接存字段（只有 `probe.shotDurs[]` 与 CLIP 级 `timeRange`） | 同上 | 用 `shotDurs` 累计生成 13 镜起止；不从 `timeRange` 反推单镜 |
| C7 | `ReviewReport/Finding` 无 `unitId`/证据包引用 | `reverse-review.ts` | `ReviewEvidenceBundle` 独立存放 + additive 引用（E3） |
| C8 | `LocalProposalRecord` 无 `scope` | `local-proposal-store.ts` | 契约定义 `scope` 缺省 `shot`（E4 实施） |
| C9 | `analysis.json` 无逐句对白时间 | 真实验收作品 | `timingPrecision='approximate'|'unknown'`，禁止造精确时间（D2） |

---

## 3. 总体架构

### 3.1 三个业务入口

| 入口 | 用户 | 交互形态 | 允许 mode |
| --- | --- | --- | --- |
| ① **AI 导演** | 创作者/编剧 | 对话式：意图 → 理解与计划 → 确认/否决 | `work_understand`、`work_plan`、`work_revise`、`work_quality`、`work_impact`、`shot_revise`、`shot_check` |
| ② **专业工作台** | 分镜/提示词操作者 | 面板式：按镜头/单元检视、逐项确认、批量对比 | `shot_revise`、`shot_check`、`work_plan` 视图、`work_quality` 视图 |
| ③ **AI 反推剧情**（**E1 重点**） | 拉片分析者 | 流水线：导入 → 结构理解 → 剧情/人物/连续性 → 人工核对 | `work_understand`（E1 主战场）、`work_quality`（只读检视） |

三入口共享：`DirectorKernel`、Skills 注册表、Dispatcher、提案机制、审计、版本。任何入口不得私接 `callStudioTextAI`。
L2 定位：统一导演可调用的剧情理解能力（`story-understanding` + `server/l2/*`），不是独立 AI、不是普通用户页面。

### 3.2 模式矩阵

| mode | 产出 | 写入 | 阶段 |
| --- | --- | --- | --- |
| `work_understand` | `WorkModel` 版本 + run ledger | `director/`（非作品内容） | **E1** |
| `shot_revise` | 镜头修订提案（边界+跨字段） | 经确认写 `analysis.json` | 已有（批 3） |
| `shot_check` | `ConsistencyReport` | 零写入 | 已有 |
| `work_plan` | `UnitPlan` 新版本 | `director/unit-plans/` | E2 |
| `work_impact` | `ImpactReport` | 只读 | E3 |
| `work_quality` | 质检报告（含证据包） | `review_findings.json` + `review_evidence/` | E3 |
| `work_revise` | 作品级 patch 提案 | 经确认写 `analysis.json` | E4 |

### 3.3 分层

```
入口层：① AI 导演（对话） ② 专业工作台（面板） ③ AI 反推剧情（流水线，E1）
   │ DirectorRequest{mode,itemId,userRequest,scope?,options?}
   ▼
DirectorKernel（薄编排：意图→规格→planTask→runDirectorTask→归并→报告→审计）
   │ 复用 skill-registry / dispatcher / skill-runtime / skill-audit
   ├─► 语义层 WorkModel（E1 唯一落地产物）
   ├─► 规划层 UnitPlan（E2，接口先定）
   ├─► 执行层 Skills（registry 唯一入口）
   └─► 状态层 提案/版本/审计/run ledger
   ▼
素材层（只读）：L1 13 镜 + analysis.json + 证据帧
通道层：prepareStudioTextRequest → 预算门 → callStudioTextAI（唯一）
```

---

## 4. WorkModel 数据模型（全字段溯源契约）

落盘：`<剧库>/.director_reverse_lab/<itemId>/director/`
- `work-model.json`（当前版本）
- `work-model.history/<v>.json`（历史）
- `work-model.history/diffs/<from>-<to>.json`
- `work-model.run.json`（run ledger，进度/断点恢复）
- `work-model.human.json`（人工裁决台账）

写入原子替换（临时文件 + rename）；不触碰 `analysis.json`、`snapshots/`、`review_findings.json`。

### 4.1 两类字段（本版核心约定）

| 类别 | 定义 | 存储形态 | 校验 |
| --- | --- | --- | --- |
| **D 确定性** | 代码从原始数据算出或直接引用（镜号、时间、时长、对白原文、原提示词、计数、图引用） | **原始类型**（`string`/`number`/`string[]`），**不带 confidence** | 与源数据逐字/逐值比对 |
| **S 语义（AI）** | 模型判断（剧情功能、动机、关系类型、道具识别、风险等级、归并依据等） | `Sourced<T>`（provenance + confidence + evidence） | 必须有证据、置信度 < 1、可进 OQ |
| **H 人工** | 用户确认/编辑结果 | `Sourced<T>`（`human_confirmed`/`human_edited`），并必须有 `HumanDecision` 记录 | 台账比对 |
| **M 元数据** | 版本、规则版本、指纹、run 指针 | 系统写入 | 与 run ledger 一致 |

### 4.2 基础类型

```ts
export type ProvenanceKind =
  | 'deterministic' | 'observed_fact' | 'ai_inferred' | 'human_confirmed' | 'human_edited';

export interface EvidenceRef {
  kind: 'l1_shot' | 'l2_analysis' | 'frame' | 'transcript' | 'prompt' | 'review';
  ref: string;           // shotId / analysisId / framePath / 时间码
  timeRange?: string;
  note?: string;
}

/** 仅用于 S 类（语义）字段；D 类字段禁止用它包装 */
export interface Sourced<T> {
  value: T;
  provenance: Exclude<ProvenanceKind, 'deterministic'>;  // 语义字段不允许自称确定性
  confidence: number;        // 0..1，ai_inferred 必须 <1
  evidence: EvidenceRef[];   // ai_inferred 至少 1 条
  unverifiedNote?: string;
}

/** 三态判断：成立 / 不成立 / 证据不足 */
export interface CriterionAssessment {
  criterion: string;
  state: 'satisfied' | 'violated' | 'insufficient_evidence';
  computedBy: 'rule' | 'ai';
  ruleVersion?: string;      // computedBy='rule' 必填
  evidence: EvidenceRef[];   // satisfied/violated 均需证据
  note?: string;
}
```

### 4.3 WorkModel 主结构

```ts
export interface WorkModel {
  schemaVersion: 1;                 // M
  itemId: string;                  // M
  version: number;                 // M
  generatedAt: string;             // M
  extractionRuleVersion: string;   // M，'wm-rules@1'
  sourceFingerprints: {            // D
    analysisJsonSha256: string;
    l1Fingerprint: string;
    l2AnalysisIds: string[];
  };
  coverage: {                      // D
    shotIds: string[];
    missingShotIds: string[];
    timeCovered: { startSec: number; endSec: number };
  };
  beats: BeatNode[];
  characters: CharacterProfile[];
  scenes: SceneProfile[];
  stateTimeline: StateChange[];
  dialogue: DialogueLine[];
  continuityEdges: ContinuityEdge[];
  openQuestions: OpenQuestion[];
  mergeDecisions: MergeDecision[];
  run: { runId: string; chunkCount: number; succeededChunks: number; failedChunks: number }; // M
}
```

### 4.4 各结构（**逐字段标注类别**）

#### BeatNode
```ts
export interface BeatNode {
  beatId: string;                          // D
  title: Sourced<string>;                  // S（命名是 AI 概括，不得裸 string）
  summary: Sourced<string>;                // S
  dramaticFunction: Sourced<string>;       // S（建置/推进/转折/停顿/收束）
  startSec: number; endSec: number;        // D（shotDurs 累计）
  shotIds: string[];                       // D
  dialogueLineIds: string[];               // D
  entryCondition: Sourced<string>;         // S
  exitCondition: Sourced<string>;          // S
  transitionToNext: Sourced<string>;       // S
  l2SegmentId?: string;                    // D
  mergeBasis: {                            // D+S 混合，逐项带证据（见 §4.5）
    criteria: CriterionAssessment[];
    decision: 'merge' | 'keep_separate' | 'needs_human';
    gate: { ruleId: string; ruleVersion: string; result: 'merge'|'keep_separate'|'queue' };
  };
  /** 派生字段（只读聚合，不作为结论依据） */
  aggregate?: { provenance: ProvenanceKind; minConfidence: number; aiFields: string[] };
}
```

#### SceneProfile（重点修 `keyProps`）
```ts
export interface SceneProfile {
  sceneId: string;                          // D
  name: Sourced<string>;                    // S
  sceneType: Sourced<string>;               // S
  timeAndEnvironment: Sourced<string>;      // S
  spatialLayout: Sourced<string>;           // S
  characterPositions: Sourced<string>;      // S
  spatialRelations: Sourced<string>;        // S
  keyProps: PropAssertion[];                // S（**不再是 string[]**）
  spatialContinuity: Sourced<string>;       // S
  appearingShotIds: string[];               // D
  evidence: EvidenceRef[];                  // D（引用的证据）
}

export interface PropAssertion {
  propId: string;                           // D
  prop: Sourced<string>;                    // S（道具名/描述）
  shotIds: string[];                        // D（出现在哪些镜头）
  occurrence: {
    shotId: string;
    timeRange: string;                      // 该镜头的原始 timeRange
    evidence: EvidenceRef;                  // 该镜头的代表帧
  }[];                                      // 回答"这条道具判断来自哪个镜头"
  role?: Sourced<string>;                   // S（叙事作用：信物/时代锚点…）
}
```

#### CharacterProfile（重点修 `relations[].type`）
```ts
export interface CharacterProfile {
  characterId: string;                      // D
  name: Sourced<string>;                    // S
  role: Sourced<string>;                    // S
  appearance: Sourced<string>;              // S（外貌/发型/服装，沿用批 3 锚点语义）
  relations: CharacterRelation[];            // S（结构见下）
  motivation: Sourced<string>;              // S
  arc: Sourced<string>;                     // S
  appearingShotIds: string[];                // D
  unverifiedFields: string[];               // D（派生自 evidence 缺失路径）
  identityBasis: {                          // S（身份判定依据）
    nameSource: ProvenanceKind;              // 名字来自字幕/对白/AI 推断
    costumeAnchors: Sourced<string[]>;
    frameRefs: EvidenceRef[];
    mergeDecisionIds: string[];
  };
  evidence: EvidenceRef[];                   // D
}

export interface CharacterRelation {
  relationId: string;                        // D
  targetId: string;                          // D（引用其它 characterId，必须存在）
  type: Sourced<string>;                     // **S：关系类型独立来源+置信度+证据**
  note: Sourced<string>;                     // S
  evidence: EvidenceRef[];                   // D（同框/称谓/动作等判定证据）
  asserted: Sourced<boolean>;                // S：关系是否成立本身也是判断
}
```

#### StateChange
```ts
export interface StateChange {
  changeId: string;                          // D
  entityId: string;                          // D
  attribute: Sourced<'costume'|'injury'|'prop'|'position'|'emotion'|'knowledge'|'location'>; // S（分类是判断）
  from: Sourced<string>;                     // S
  to: Sourced<string>;                       // S
  atShotId: string; atSec: number;           // D（回答"来自哪个镜头"）
  cause: Sourced<string>;                    // S
  reversible: { value: boolean; basis: Sourced<string> };  // S（布尔也要依据）
  evidence: EvidenceRef[];                   // D
}
```

#### DialogueLine（D2）

**最终决定（Final-r1）**：对白原文是素材事实，不是 AI 推断，**不包装成语义字段**；类型固定为：

```ts
export interface DialogueLine {
  lineId: string;                            // D
  shotId: string;                            // D
  speaker: Sourced<string>;                  // S（字幕署名/画面可见/音轨可辨才可 observed_fact）
  text: string;                              // **D：原始逐字文本，不携带 provenance/confidence**
  textEvidence: EvidenceRef[];                // D：来自哪个镜头/哪条源数据
  textSourceFingerprint: string;              // D：源文本 sha256（可核对未被改写）
  startSec: number; endSec: number;          // D（无逐句时间时 = 镜头区间，必须配 timingPrecision）
  timingPrecision: 'exact' | 'approximate' | 'unknown';   // D
  kind: DialogueKind;                        // D 或 S，见下
}

/** 类型判定只能是"规则"或"AI"，证据不足则进 openQuestions，不允许第三种含糊状态 */
export type DialogueKind =
  | { source: 'rule'; value: 'dialogue'|'subtitle'|'narration'; ruleId: string }   // D
  | { source: 'ai'; value: 'dialogue'|'subtitle'|'narration';
      confidence: number; evidence: EvidenceRef[]; rationale?: string };          // S
```
规则：命中项目前缀规则（`kind-rule@1`，如含「字幕」→ `subtitle`）时用 `source:'rule'`；未命中且无法从画面/音轨判断时 **`kind` 置为 `null` 并进 `openQuestions(kind:'dialogue_attribution')`**，禁止猜一个值。

#### ContinuityEdge（重点修 `breakRisk`）
```ts
export interface ContinuityEdge {
  edgeId: string;                            // D
  fromShotId: string; toShotId: string;      // D
  kind: Sourced<'character'|'prop'|'costume'|'space'|'emotion'|'action_state'|'dialogue_timing'>; // S
  description: Sourced<string>;              // S
  breakRisk: RiskAssessment;                 // S 或规则（见下）
  evidence: EvidenceRef[];                   // D
}

export interface RiskAssessment {
  level: 'low' | 'medium' | 'high';
  computedBy: 'rule' | 'ai' | 'mixed';
  /** 规则部分：computedBy='rule'|'mixed' 必填；其置信度由规则确定性保证 */
  rule?: {
    ruleId: string;
    ruleVersion: string;
    inputs: string[];                 // 规则输入快照（如"同一人物跨场景""时间间隔>3s"）
    conclusion: 'low' | 'medium' | 'high';
  };
  /** AI 部分：computedBy='ai'|'mixed' 必填；置信度必须 <1 */
  ai?: {
    confidence: number;
    rationale: string;
    evidence: EvidenceRef[];
  };
  /** 有效置信度：rule→1；ai→ai.confidence；mixed→ai.confidence（规则不会降低不确定性） */
  confidence: number;
  evidence: EvidenceRef[];
}
```

#### OpenQuestion / MergeDecision
```ts
export interface OpenQuestion {
  questionId: string;                        // D
  kind: 'identity_ambiguous'|'beat_boundary'|'state_conflict'|'dialogue_attribution'
      | 'merge_conflict'|'evidence_gap'|'time_mapping_uncertain'|'l2_vs_chunk_conflict';  // D
  targetPath: string;                        // D
  description: string;                       // D（人话说明，不含内部编号）
  /** 候选项：值可能来自规则或 AI，必须逐项标注来源与置信度，禁止把推断当确定性 */
  candidates: {
    value: string;
    source: 'rule' | 'ai';
    confidence: number;                 // rule=1；ai<1
    evidence: EvidenceRef[];
    rationale?: string;
  }[];
  evidence: EvidenceRef[];                   // D
  blockingLevel: 'blocks_identity'|'blocks_beat'|'advisory'; // D（规则派生）
  status: 'open'|'resolved'|'dismissed';     // D
  resolution?: { decisionId: string; note: string };          // D
  createdAt: string;                         // D
}

export interface MergeDecision {
  decisionId: string;                        // D
  entityType: 'character'|'beat'|'scene'|'prop';  // D
  leftIds: string[]; rightIds: string[];     // D
  decision: 'merged'|'kept_separate'|'queued_for_human';  // D（由 gate 决定，不由 AI 直接给）
  basis: CriterionAssessment[];              // **S：每项三态 + 证据**
  gate: { ruleId: string; ruleVersion: string; result: 'merge'|'keep_separate'|'queue' };  // D
  rationale: Sourced<string>;                // S
  similarity?: number;                       // S（AI 建议分，仅参考，不参与 gate）
  decidedAt: string;                         // D
  openQuestionId?: string;                   // D
}
```

### 4.5 归并门（禁止"多条件为真就合并"）

人物/beat 归并必须走 `gate.ruleId`，且**默认不合并**：

| entityType | 允许 `merge` 的必要条件（全部满足才 merge） | 否则 |
| --- | --- | --- |
| `character` | `exactNameMatch = satisfied`（且有证据）**且** `costumeAnchorMatch = satisfied` **且** 无 `violated` 项 **且** `similarity ≥ 0.75`（仅参考） | 证据不足 → `queue`（进 OQ `identity_ambiguous`）；任一 `violated` → `kept_separate` |
| `beat` | `timeAdjacent = satisfied` **且** `noDialogueCut = satisfied` **且** `transition = satisfied` **且** `sameScene ∈ {satisfied, insufficient_evidence}` | `sameScene` 为 `violated` → `kept_separate`；时间不邻 → `kept_separate` |
| `scene` | `spaceMatch = satisfied` **且** 无 `violated` | 否则 `kept_separate` 或 `queue` |

硬规则：
1. `satisfied` 的条件数 ≥2 **不构成**合并理由；
2. 任何 `violated` 禁止 `merge`；
3. `insufficient_evidence` 只允许 `queue`，禁止 `merge`；
4. 每次决策必须落 `basis`（逐项三态 + 证据）；拒绝合并也要留记录。

### 4.6 生成记录与版本差异（回答四个溯源问题）

```ts
export interface WorkModelRun {
  runId: string; itemId: string;
  mode: 'full' | 'incremental';
  extractionRuleVersion: string;
  budgetBytes: number;                 // 12288（见 §6）
  chunkPlanHash: string;
  modelRefs: string[];
  chunks: {
    chunkId: string;
    shotIds: string[];
    businessPayloadBytes: number;      // 诊断口径
    requestBytes: number;              // **判据：实际发出 body 的 UTF-8 字节**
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
  mergedFromModelVersions: number[];
  /** 整片 L2 调用结果（D3）：未调用也要留痕 */
  fullL2?: { called: boolean; skippedReason?: 'too_large'|'disabled'; analysisId?: string; requestBytes?: number };
  notes: string[];
}

export interface WorkModelDiff {
  fromVersion: number; toVersion: number;
  createdAt: string;
  ruleVersionChange?: { from: string; to: string };
  modelRefs: string[];
  entries: {
    path: string; before: string; after: string;
    causedBy: 'rechunk'|'remerge'|'human_confirm'|'human_edit'|'rule_change'|'new_evidence';
    reason: string;
  }[];
  summary: string;
}

export interface HumanDecision {
  decisionId: string; targetPath: string;
  action: 'confirm'|'edit'|'reject'|'resolve_open_question';
  before?: string; after?: string; note?: string;
  decidedAt: string; resultingVersion: number;
}
```

四个溯源问题的读取路径：

| 问题 | 记录链 |
| --- | --- |
| 这个人物身份怎么确定的？ | `identityBasis` → `MergeDecision.basis`（逐项证据）→ 证据帧 |
| 为什么归为同一 Beat？ | `beat.mergeBasis.criteria` + `gate` + `shotIds/dialogueLineIds` |
| 状态变化来自哪个镜头？ | `StateChange.atShotId/atSec` + `evidence` + `cause` |
| 为什么与上一版不同？ | `WorkModelDiff.entries[].causedBy/reason` + `WorkModelRun.chunks` + `extractionRuleVersion` |

### 4.7 校验器 `validateWorkModel`（确定性，失败即 `INVALID_WORK_MODEL`）

1. `shotIds/clipId` 必须存在于 `analysis.json`（孤儿引用 = 0）；
2. 13 镜起止由 `shotDurs` 累计；`beats` 覆盖 `[0, duration]`，空洞/重叠 > 0.05s 失败；
3. `dialogue.text` 与源数据逐字一致（字符 diff = 0）；
4. `speaker` 为 `observed_fact` 必须带证据；为 `deterministic` 直接失败（PR2）；
5. **所有 S 类字段**：`evidence.length ≥ 1`，`confidence < 1`，`provenance ≠ 'deterministic'`；
   5a. **唯一例外**：`RiskAssessment.computedBy='rule'` 时 `confidence` 允许为 1（依据是 `rule.ruleId + rule.ruleVersion + rule.inputs`，不是 AI 推断）；`computedBy='mixed'` 时 `rule` 与 `ai` 两段必须同时存在，`confidence` 取 `ai.confidence`（<1），禁止合成一个无法解释的混合值；
   5b. `DialogueLine.text` 必须是 `string` 且 `textEvidence.length ≥ 1`、`textSourceFingerprint` 与源文本 sha256 一致；
   5c. `DialogueLine.kind`：`source='rule'` 必须带 `ruleId`；`source='ai'` 必须 `confidence < 1` 且有证据；为 `null` 时必须存在对应 `dialogue_attribution` 的 OpenQuestion；
   5d. `OpenQuestion.candidates[]` 逐项必须有 `source` 与 `confidence`（`source='rule'` 时 =1，`'ai'` 时 <1），不得把推断候选标成确定性；
6. **所有 D 类字段**：不得出现 `provenance/confidence` 包装（结构校验）；
7. 每个 `human_confirmed/human_edited` 有对应 `HumanDecision`；
8. 归并 `decision='merged'` 必须满足 §4.5 gate 且无 `violated`；
9. `coverage.missingShotIds` 非空 → 状态只能 `PARTIAL`；
10. `timingPrecision ≠ 'exact'` 时不得存在逐句精确时间码（D2）；
11. `l2SegmentId` 若存在，必须能在 L2 记录中找到（D3）。

---

## 5. 数据来源与可信度

| 数据 | 来源 | 类别 |
| --- | --- | --- |
| 镜号/时间码/时长/画幅/帧率 | `probe` + `shotDurs` 累计 | D |
| 对白原文 | `analysis.json shots[].dialogue` | D（PR1 豁免，逐字） |
| 说话人归属 | 字幕署名/画面/音轨 | S（有证据可 observed_fact） |
| 关系类型/动机/弧光 | AI | S |
| 道具识别 | AI + 证据帧 | S |
| 断链风险 | 规则或 AI | S（规则须记 ruleVersion） |
| 归并依据 | 规则 + AI 辅助 | S（CriterionAssessment） |
| 用户裁决 | 确认/编辑动作 | H |
| 版本/指纹/run | 系统 | M |

UI 强制：推断项带"推断"角标；`openQuestions` 非空时顶部提示"有 N 项需要你判断"；`timingPrecision` 为 `approximate/unknown` 的对白，在质检界面标注"逐句时间不精确，时序结论受限"。

---

## 6. 预算（P0-1 定案）

### 6.1 矛盾消除声明

- **12,288 字节是本项目主动选择的保守安全预算**，不是任何历史成功请求的实测值。
- 历史观测：批 3 有一次成功请求体为 **12,832 字节**（约 12.5KB），**仅作参考数据**。
- **不得**因为 12,832 曾成功，就把预算提高到 12,832 或据此推断通道在该量级稳定；单次成功不构成稳定性证据。
- 预算判据 = **实际发往网关的完整 HTTP 请求体 UTF-8 字节数** ≤ 12,288。

### 6.2 完整请求体包含什么（唯一构造，禁止重复/遗漏）

发送到 `POST {baseUrl}/v1/chat/completions` 的 body 由字段构成（与 `ai-channel.ts` 现有实现一致，E1 原样抽出）：

```json
{
  "model": "<cfg.textModel>",
  "stream": false,
  "messages": [
    { "role": "system", "content": "<systemInstruction + jsonMode 追加段>" },
    { "role": "user", "content": "<prompt>" }
  ]
}
```

- 计入预算：上述全部键与值（含 `model` 名、`stream`、两个 `messages` 的 `role` 与 `content`）、JSON 分隔符、jsonMode 时追加的系统文本。
- **不计入**：HTTP 头（`Content-Type`/`Authorization` 等，头不参与 body 解码），URL，TLS 开销。
- 口径定义：
  - `businessPayloadBytes = utf8Bytes(JSON.stringify({ systemInstruction: sysFinal, prompt }))` —— 诊断用；
  - `requestBytes = utf8Bytes(JSON.stringify(body))` —— **判据**；
  - 二者差值即封套开销（模型名 + 固定键），必须实测，不得估计。

### 6.3 唯一构造与预检流程

```ts
// E1 在 ai-channel.ts 内抽出（协议与配置零变更）
interface PreparedTextRequest {
  body: string;                  // 将要原样发送的 body 字符串
  requestBytes: number;          // utf8Bytes(body)
  businessPayloadBytes: number;
  model: string;                 // 与 body 内一致
}

function prepareStudioTextRequest(cfg, params): PreparedTextRequest;  // 内部函数，导出供测量
export async function callStudioTextAI(preparedOrParams, maybeCfg?): ... // 兼容旧签名；新路径传 PreparedTextRequest
```

- **测量与发送必须是同一个 body 对象**：先 `prepare` → 断言 `requestBytes ≤ 12,288` → 直接发送该 `body` 字符串（禁止二次 `JSON.stringify`）。
- 超预算：**不得调用 AI 通道**（不发请求，连重试也不行），记录 `BUDGET_EXCEEDED`。
- 分片：按完整镜头边界继续拆分；无法安全拆分（单镜自身体积超预算）→ `UNABLE_TO_CHUNK_SAFELY`。
- 允许的压缩：去掉与本次抽取无关的重复渲染文本（如 `copyReadyPrompt`、与抽取无关的格式说明）、证据帧数量降到每镜 1 帧。
- **禁止**：删对白、删剧情节点、删人物状态、删连续性锚点、截断长句、丢镜号。

### 6.4 并发与重试（E1）

- 并发 **1**（串行）；提高到 2 需独立压力测试（`test:channel-concurrency`），通过前不得声称通道具并发稳定性。
- 重试：首次 + 最多 2 次（总 ≤3）；仅对可重试错误（超时、5xx、`utf-8 codec … unexpected end of data`）。
- 失败如实：单片失败 → run `partial` + `missingShotIds`；全失败 → `blocked`；禁止把部分成功写成 `completed`。
- 断点恢复：`work-model.run.json` 驱动，重跑只跑 `pending/failed` 片；`too_large` 片不自动重跑。

---

## 7. Skills 调度契约

- 唯一路由 `buildRegistry(root).candidatesForTask(task)`；只按 `tags`+`dependsOn`；理由写 `AuditStepRecord.selectionReason`。
- 唯一执行 `runDirectorTask(task,{registry,onStepComplete,onProgress?})`；依赖按拓扑展开。
- E1 标签：`work_understand`、`work_model`、`chunk_extract`、`chunk_merge`。
- E1 技能：
  - `executable:work-model-extract`：单片抽取（输出片段，不输出全量）；
  - `executable:work-model-merge`：跨片归并 + `MergeDecision` + `OpenQuestion`；
  - `executable:story-understanding`：整片 L2，仅作交叉校验（D3）。
- 冲突：L2 与分片结果不一致 → `openQuestions(kind:'l2_vs_chunk_conflict')`，保留双方证据，禁止静默取其一。
- 审计必含：`skillId/skillVersion/modelRef/status/attempts/durationMs/inputSummary`。

---

## 8. 导演规划器（接口先定，E2 实施）

```ts
export interface DirectorRequest {
  mode: 'work_understand'|'work_plan'|'work_revise'|'work_quality'|'work_impact'|'shot_revise'|'shot_check';
  itemId: string;
  userRequest: string;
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
  unitPlan?: UnitPlan;               // E2
  impact?: ImpactReport | null;      // E3
  proposalId?: string | null;        // E4
  qualityReport?: { findings: number; blocking: number };  // E3
  blockedReasons: string[];
  message: string;
}
```

E1 只实现 `work_understand` 分支；其余字段返回 `undefined`。

---

## 9. 单元规划（E2 预留契约）

合并判断 8 项（替代"有对白禁止合并"）：对白完整性（硬约束）、同连续段落、说话-回应时序、动作连续性、情绪连续性、场景/人物连续性、合并时长 ≤ `maxUnitSec`、素材层不变。
拆分：只在剧情节点/动作/对白边界；不得截断对白；无可靠依据 → `NEEDS_REVIEW`。
`PlannedUnit` 必含 `sourceShotIds`、`sourceClipIds`、`sourceTimeRanges[{shotId,startSec,endSec}]`、`beatIds`、`dialogueLines`；`unit→beat→shot→时间` 断链即 `INVALID_PLAN`。

---

## 10. 跨镜头影响（E3 预留契约）

```ts
export interface ImpactReport {
  schemaVersion: 1;
  changeRef: { kind: 'unit'|'shot'|'field'; id: string; fields: string[] };
  directShots: string[];
  propagatedShots: string[];
  uninspectedRelatedShots: string[];        // 必须列出
  traversalDepth: number; maxTraversalDepth: number;   // 2 = 性能边界
  truncated: boolean;
  coverageStatus: 'complete_within_depth'|'depth_limited'|'insufficient_evidence';
  edges: ContinuityEdge[];
  findings: { level: 'CONFLICT'|'POTENTIAL_CONFLICT'|'CONSISTENT'|'INSUFFICIENT_EVIDENCE';
              shotId: string; field: string; original: string; conflicting: string;
              reason: string; scope: string; suggestedFix: string; needsHuman: boolean }[];
  computedBy: 'graph_traversal'|'ai_semantic'|'mixed';
}
```
两跳是性能边界不是事实边界；`truncated=true` 时必须显示"尚有 N 个关联镜头未检查"；AI 不得把未检查镜头判为无影响；修复只能形成独立待确认提案。

---

## 11. 质检与证据包（E3 预留契约，复用 reverse-review）

`ReviewEvidenceBundle`：`bundleId/itemId/unitId/sourceShotIds/planRef{planId,planVersion}/workModelRef{version,extractionRuleVersion}/artifacts[{kind,path,mimeType,durationSec}]/generationTimeRange/promptRef{kind,versionNumber,fingerprint}/requestedModel{name,params}/source/integrity{complete,missingParts}/uploadedAt`。
落 `review_evidence/<bundleId>.json`；与 `review_findings.json`、`analysis.json` 隔离。
规则：对齐失败 → `NEEDS_REVIEW`；证据不全 → `INSUFFICIENT_EVIDENCE` 并列缺失项；只写质检文件；不接生成 API、不买额度。

---

## 12. 提案 / 版本 / 恢复

- 状态机 `pending→claimed→written→snapshotted→completed`，失败 `rollbackClaimToPending`，中断由对账恢复。
- 并轨：统一 `_director_proposals/`，`scope: 'shot'|'work'|'unit'`（缺省 `shot`）；`<item>/proposals/` 旧仓只读兼容（`legacy: true`），不迁移不删除。
- 同作品串行写 `scope=work`；前端显示"排队写入中"。
- 版本：作品 `item.versions` + `restoreReverseItemVersion`；WorkModel/UnitPlan 各自版本；恢复留新版本，不覆盖历史。
- 错误码：`BOUNDARY_VIOLATION`/`BOUNDARY_REVIEW_REQUIRED`(403)、`ALREADY_APPLIED`(409)、`CROSS_WORK_CONTEXT_MISMATCH`(409)、`BUDGET_EXCEEDED`(400)、`INVALID_PLAN`(400)、`INVALID_WORK_MODEL`(400)、`UNABLE_TO_CHUNK_SAFELY`(409)、`WORK_MODEL_STALE`(409)、`CHANNEL_UNAVAILABLE`(502)。
- **E1 不产生提案**（WorkModel 写入 `director/` 不属于作品内容写入）。

---

## 13. 异常处理

| 异常 | 处理 | 用户可见 |
| --- | --- | --- |
| 超时/5xx/解码失败 | 同通道重试 ≤2；仍失败该片 failed | "AI 通道暂时不可用，已保留已完成部分，可重试" |
| 单片失败 | run `partial` + `missingShotIds` | "还有 N 个镜头未理解，可继续补" |
| 超预算 | 不调用；拆片；仍不可拆 → `UNABLE_TO_CHUNK_SAFELY` | "这个镜头太长，无法安全拆分，需要你决定" |
| 非法 JSON | `robust-json.ts`；两次失败 → `NEEDS_REVIEW` | "模型返回格式异常，需要你确认" |
| 跨片冲突 | `openQuestions`，不裁决 | "有 N 处需要你判断" |
| 身份不确定 | 不合并 + `identity_ambiguous` | "有两个疑似同一人物，需要你确认" |
| 时间码解析失败/累计不一致 | `time_mapping_uncertain` OQ 或硬失败，不静默修正 | "时间码有问题，需要核对" |
| 应用中断 | 对账重放或回滚 | "上次写入未完成，已恢复/已回滚" |
| 画像缺失 | 10s + `profile_unknown` | "按保守时长规划" |

---

## 14. HTTP 与前端

| 路由 | 阶段 |
| --- | --- |
| `POST .../director/work/understand`、`GET .../work/model`、`GET .../work/runs`、`GET .../work/diff` | **E1 新增** |
| `POST .../director/work/plan`、`GET .../work/plans` | E2 |
| `POST .../director/work/impact`、`.../work/quality`、`.../work/evidence` | E3 |
| `POST .../director/extract-graph`、`.../director/propose` | E4 改造（只追加字段） |
| `.../director/local/*`、`.../workspace`、`.../proposals/:id/apply|reject` | 保留 |

前端：三入口共用组件层，差异在布局与流程；E1 只在"AI 反推剧情"入口加语义模型检视面板（导出 JSON / 逐字段看证据 / 确认或编辑并落 `HumanDecision`），不动其他入口 UI。

---

## 15. 接口映射

| 现有实现 | 动作 | 阶段 |
| --- | --- | --- |
| `skill-registry.ts` / `dispatcher.ts` / `skill-runtime.ts` / `skill-audit.ts` | 复用；dispatcher 增 `onProgress?` | E1 |
| `ai-channel.ts` | 抽出 `prepareStudioTextRequest` + 导出测量；协议/配置不变 | E1 |
| `skill-types.ts` | 增 `AuditStepRecord.modelRef?`、`SkillResult.engine?` | E1 |
| `story-understanding.skill.ts` | 整片 L2 交叉校验（预算内） | E1 |
| `evidence-collector.ts` | 分片证据帧 | E1 |
| `server/l2/*` | 只读 L1、版本化 L2 | E1 |
| `model-profiles.ts` | `planGenerationUnits` | E2 |
| `local-proposal-store.ts` | `scope` 扩展 | E4 |
| `reverse-director.ts` | 改造为内核适配器 | E4 |
| `reverse-review.ts` | 复用 + 证据包引用 | E3 |
| `reverse-lab.ts` | 版本恢复 | E4 |
| `skill-learning.ts` | 作品路径不再选技 | E4 |
| `server.ts` | E1 仅加 4 条 work 路由 | E1 |

---

## 16. 模块清单

**E1 必须（5 个新文件 + 2 个 additive 改动）**

| 文件 | 职责 |
| --- | --- |
| `server/director/director-kernel.ts` | `DirectorRequest → DirectorRunResult`，E1 只 `work_understand` |
| `server/director/work-model.ts` | 类型 + `validateWorkModel` + 版本/diff/human/run 读写 |
| `server/director/work-model-chunker.ts` | `ChunkPlan` + 预算预检（调 `prepareStudioTextRequest`） |
| `server/director/skills/work-model-extract.skill.ts` | 单片抽取 |
| `server/director/skills/work-model-merge.skill.ts` | 跨片归并 + MergeDecision + OQ |
| `server/ai-channel.ts`（改） | 抽构造函数 + 测量导出（不改协议） |
| `server/director/skill-types.ts`（改） | `modelRef?` / `engine?` 可选字段 |

**E2–E4 预留**：`unit-planner.skill.ts`、`plan-store.ts`、`impact-analyzer.skill.ts`、`quality-check.skill.ts`、`review-evidence.ts`、语义模型检视面板。
**不新建**：第二套注册表/调度器/提案仓/审计/版本；独立剧情 AI；独立审片助手；独立质检系统。

---

## 17. E1 最终实施边界与验收

**E1 只证明一件事**：AI 导演能把一部真实作品拆分理解，形成完整、可追溯、可核对的结构化语义模型。

### E1-A 确定性抽取（不调 AI）
完成：原始镜头与镜号；**专用时间码解析**；时长累计与交叉校验；对白逐字；原始提示词；CLIP↔原片映射；素材只读保护。

强制验收（对应附录 G D1）：

| 用例 | 内容 | 通过标准 |
| --- | --- | --- |
| A-01 | 正常时间码 | `"00:00–06:93"` 解析为 `0.00–6.93`，与 `shotDurs[0..2]` 累计 6.93 一致（±0.01） |
| A-02 | `06:93` 特殊时间码 | 按 `SS:CC` 解析为 6.93s（**不得**当成 6分93秒 或 6.93 分钟） |
| A-03 | 非法时间码 | `"0:0–6:9x"` / `"06–15"` / 空串 → 明确错误 `TIME_CODE_UNPARSEABLE`，**禁止静默修正** |
| A-04 | 累计时长不一致 | 人为把 `shotDurs` 改 ±0.3s → 不一致 > 0.05s 即失败/OQ，不得通过 |
| A-05 | 末镜终点容差 | Σ`shotDurs` = 32.66 与 `probe.duration` = 32.67 差值 ≤ 0.02 → 通过并记录容差 |
| A-06 | 对白逐字 | 5 条 CLIP 的 `dialogue` 字符 diff = 0 |
| A-07 | 无逐句时间 | 不产生逐句时间码；`timingPrecision` 全为 `approximate`/`unknown`（D2） |
| A-08 | 素材只读 | 校验前后 `analysis.json` sha256 相同 |

### E1-B 分片 AI 理解
完成：分片计划；**完整请求体字节预算**；每片独立真实调用；每片独立审计；skill 版本/模型标识/耗时/重试；provenance+confidence+evidence；失败片状态；断点恢复与增量补片。

强制验收：

| 用例 | 内容 | 通过标准 |
| --- | --- | --- |
| B-01 | 预算判据 | 每片 `requestBytes ≤ 12288`，值取自**实际发送 body**，run ledger 可复核 |
| B-02 | 唯一构造 | 预检 body 与发送 body 字节完全相同（同一字符串，非二次序列化） |
| B-03 | 超预算不放行 | 构造超预算片 → 无任何网关请求（日志/审计无调用），状态 `BUDGET_EXCEEDED` |
| B-04 | 不可安全分片 | 单镜自身超预算 → `UNABLE_TO_CHUNK_SAFELY`，对白未被截断（字符比对） |
| B-05 | 不删核心信息 | 超预算分片前后的对白/状态/锚点集合差异为空 |
| B-06 | 独立审计 | 每片有独立 `auditTaskId`，含 `modelRef/attempts/durationMs` |
| B-07 | 失败留痕 | 制造 1 片失败 → run `partial`，`missingShotIds` 正确 |
| B-08 | 断点恢复 | 重跑只执行 `pending/failed`，`succeeded` 片不重复调用（`attempts` 不增） |
| B-09 | 并发 | 实测并发 1（顺序时间戳可证） |
| B-10 | 语义字段合规 | 所有 S 类字段 `evidence ≥1`、`confidence <1`（附录 E 台账逐项检查） |

### E1-C 跨片归并
完成：人物身份归并；情节节点归并；状态时间线；场景关系；镜头连续性；冲突检测；OQ；MergeDecision。

强制验收：

| 用例 | 内容 | 通过标准 |
| --- | --- | --- |
| C-01 | 不误合并 | 空镜（树叶）与人物镜头不产生人物合并 |
| C-02 | 归并留痕 | 任一 merge 都有 `MergeDecision`，`basis` 逐项三态 + 证据 |
| C-03 | 禁止多真即合 | 构造"两项 satisfied、一项 insufficient"的人物对 → 结果只能 `queue` |
| C-04 | 冲突不抹平 | `violated` 项存在时禁止 `merged`；OQ 必须记录 |
| C-05 | OQ 可读 | 每条 OQ 有 `targetPath/description/evidence/blockingLevel` |
| C-06 | 状态时间线 | 每条 `StateChange` 有 `atShotId/atSec/evidence` |
| C-07 | 关系类型 | 每条 `relations[].type` 有独立 provenance/confidence/evidence（P0-2） |
| C-08 | 道具来源 | 每个 `keyProps` 有 `occurrence{shotId,timeRange,evidence}`（P0-2） |
| C-09 | 断链风险 | `breakRisk` 带 `computedBy`；rule 型必须有 `ruleVersion`（P0-2） |
| C-10 | L2 冲突（D3） | 整片 L2 与分片结论冲突时，两者证据并存于 `l2_vs_chunk_conflict` OQ |

### E1-D 语义模型验收
完成：WorkModel 校验；JSON 导出；证据追溯；增量重算；历史版本比较；恢复；溯源问题验证。

| 用例 | 通过标准 |
| --- | --- |
| D-01 | `validateWorkModel` 11 项全通过 |
| D-02 | 一键导出 JSON，字段完整、可被外部脚本解析 |
| D-03 | 抽查 5 条语义结论可追到证据帧/对白/时间码 |
| D-04 | 删除 1 片后重跑：只补该片，版本 +1，diff 说明 `causedBy='rechunk'` |
| D-05 | 版本比较：能读 `history/v(n-1)` 并展示字段级差异 |
| D-06 | 恢复：回到旧版生成新版本（不覆盖），旧版仍可读 |
| D-07 | 四问可答：身份/Beat/状态来源/版本差异均有记录链 |
| D-08 | 人工确认落 `HumanDecision`，provenance 变 `human_confirmed` |
| D-09 | 正式作品指纹不变（见 §18） |

### E1 不做
生成单元合并拆分（E2）、自动改编（E4）、跨镜头自动修复（E3）、全局审片助手、新模型接入、正式作品写入。

### E2–E5（仅标准）
E2 单元可追溯 + 8 项合并依据 + `NEEDS_REVIEW` 兜底 + 两版可比较 + 素材指纹不变；E3 影响报告含 `uninspected/truncated` 且不冒充完整 + 证据不足 `INSUFFICIENT_EVIDENCE` + 零写入；E4 两仓并轨 + 补丁等价 + 作品路径无 `selectSkillsForDirectorTask`；E5 三入口同内核 + W01–W07。

---

## 18. 正式作品保护（E1 强制流程）

1. **开工前记录**：作品目录树指纹 + `analysis.json` sha256；
   基线：树指纹 `6f6f9c715b7cf0dc8f29533d3bc21a66`，sha256 `153b627858f8cae5e2331aaddbc942e685fbc269956cfe96ce19360fa367f9c6`，`probe.duration=32.67`，13 镜。
2. **创建独立只读副本**：`rev_mxc6w832_tche` → 新 `rev_<id>`，标题含`【整体导演·E1副本】`；复制后立即比对副本 `analysis.json` sha256 与正式一致。
3. **所有 E1 产物只写副本**：`<副本>/director/work-model.json`、`history/`、`diffs/`、`work-model.run.json`、`work-model.human.json`；测试脚本产物写 `docs/evidence/stage4-e1/`。
4. **正式作品只读**：E1 全程不对正式作品任何文件写入；任何写入路径必须断言 `itemId === 副本 id`。
5. **结束复核**：再算一次树指纹与 sha256，必须与开工值完全相同；差异即 FAIL。
6. **不删除**：原始素材、正式作品、历史数据、历史版本一律不删。
7. **git**：不执行 reset / clean / commit / push。

---

## 19. 七项风险 · 正式决策（沿用 v1.1，定案）

| 风险 | 决策 |
| --- | --- |
| R1 首次构建耗时 | 接受多次调用；必须支持进度、增量补片、断点恢复 |
| R2 64KB 解码异常 | 有条件接受；不改网关；最多 2 次重试；失败如实报 |
| R3 两仓并轨 | 旧仓只读兼容，不迁移不删 |
| R4 旧路由改造 | 只追加字段 |
| R5 时长画像未知 | 10s 保守 + `profile_unknown`；不得声称验证过任何模型能力 |
| R6 质检 | 复用 reverse-review |
| R7 作品级串行 | 同作品串行写 + 前端显示排队 |

---

## 20. 术语

入口 / 模式 / 素材层 / 语义层 / 规划层 / 单元 / run ledger / CriterionAssessment（三态判断）/ gate（归并门）/ coverageStatus。

---

## 附录 E · WorkModel 全字段 provenance 台账（P0-2 交付）

| 结构 | 字段 | 类别 | 生产 | 校验 |
| --- | --- | --- | --- | --- |
| WorkModel | schemaVersion/itemId/version/generatedAt/extractionRuleVersion | M | 系统 | 与 run 一致 |
| WorkModel | sourceFingerprints.* | D | 代码 | 与实际文件比对 |
| WorkModel | coverage.* | D | 代码 | 覆盖度与片状态一致 |
| WorkModel | run{runId,chunkCount,...} | M | 系统 | 与 run ledger 一致 |
| BeatNode | beatId | D | 代码 | 唯一 |
| BeatNode | title / summary | **S** | AI | evidence≥1、conf<1 |
| BeatNode | dramaticFunction | **S** | AI | 同上 |
| BeatNode | startSec/endSec/shotIds/dialogueLineIds/l2SegmentId | D | 代码 | 与源一致 |
| BeatNode | entryCondition/exitCondition/transitionToNext | **S** | AI | 同上 |
| BeatNode | mergeBasis.criteria[].state | D | 规则(+AI) | 三态；satisfied/violated 带证据 |
| BeatNode | mergeBasis.decision/gate | D | 规则 | 遵守 §4.5 |
| BeatNode | aggregate（派生） | 派生 | 代码 | 不作为依据 |
| SceneProfile | sceneId/appearingShotIds/evidence | D | 代码 | 引用存在 |
| SceneProfile | name/sceneType/timeAndEnvironment/spatialLayout/characterPositions/spatialRelations/spatialContinuity | **S** | AI | evidence≥1 |
| SceneProfile | **keyProps[].prop** | **S** | AI | 带 occurrence 证据（重点修） |
| SceneProfile | keyProps[].shotIds/occurrence | D | 代码 | 镜号/时间码有效 |
| SceneProfile | keyProps[].role | S | AI | evidence≥1 |
| CharacterProfile | characterId/appearingShotIds/evidence | D | 代码 | 引用存在 |
| CharacterProfile | name/role/appearance/motivation/arc | **S** | AI | evidence≥1 |
| CharacterProfile | **relations[].type** | **S** | AI | **独立来源+置信度+证据（重点修）** |
| CharacterProfile | relations[].asserted | **S** | AI | evidence≥1 |
| CharacterProfile | relations[].targetId/evidence | D | 代码 | 目标存在 |
| CharacterProfile | identityBasis.nameSource/costumeAnchors/frameRefs/mergeDecisionIds | S+D | 混合 | 与 MergeDecision 对应 |
| CharacterProfile | unverifiedFields | 派生 | 代码 | 由缺失证据算出 |
| StateChange | changeId/entityId/atShotId/atSec/evidence | D | 代码 | 镜号/时间有效 |
| StateChange | attribute/from/to/cause/reversible.value/basis | **S** | AI | evidence≥1；布尔需 basis |
| DialogueLine | lineId/shotId/startSec/endSec/timingPrecision | D | 代码 | 时间有效；PR-D2 |
| DialogueLine | text + textEvidence + textSourceFingerprint | D | 代码（源） | 逐字 diff=0；指纹一致 |
| DialogueLine | speaker | **S** | AI/证据 | observed_fact 必须有证据；禁止 deterministic |
| DialogueLine | kind | D 或 S（判别联合）/ null | 规则或 AI | rule 带 ruleId；ai 带 conf<1+证据；null 必挂 OQ |
| ContinuityEdge | edgeId/fromShotId/toShotId/evidence | D | 代码 | 引用存在 |
| ContinuityEdge | kind / description | **S** | AI | evidence≥1 |
| ContinuityEdge | **breakRisk** | **S/规则** | AI 或 rule | **rule→confidence=1 且 ruleVersion 必填；ai→conf<1+证据；mixed→rule+ai 双段（重点修）** |
| PropAssertion | propId/shotIds/occurrence | D | 代码 | 与镜头对齐 |
| OpenQuestion | 主体字段（id/kind/targetPath/evidence/status） | D | 代码/规则 | 必带 evidence |
| OpenQuestion | **candidates[].value/source/confidence/rationale** | **D+S 逐项** | 规则或 AI | **逐项标来源与置信度（重点修）** |
| MergeDecision | decisionId/leftIds/rightIds/decision/gate/decidedAt | D | 规则 | 遵守门 |
| MergeDecision | **basis[]** | **S** | 规则+AI | **逐项三态+证据（重点修）；多真不等于合并** |
| MergeDecision | rationale/similarity | S | AI | 仅参考 |
| WorkModelRun | chunks[].requestBytes/businessPayloadBytes/attempts/status | D | 代码 | 与发送体一致 |
| WorkModelRun | chunks[].modelRef/auditTaskId | M | 系统 | 与审计一致 |
| WorkModelDiff | entries[].causedBy/reason | D | 规则/人工 | 与 run 对应 |
| HumanDecision | 全部字段 | H | 人工 | 台账唯一 |

派生（不落盘、不判定）：`aggregate`、`unverifiedFields`、`coverage` 汇总计数。

## 附录 F · 12KB 预算口径与历史 12,832 的关系（P0-1 交付）

| 项 | 值/说明 |
| --- | --- |
| 预算上限 | **12,288 字节**（主动选择的安全预算，非实测） |
| 历史参考 | 批 3 有一次成功请求体 **12,832 字节**（仅记录，不作依据） |
| 判据 | 实际发送的完整 HTTP body 的 UTF-8 字节数 |
| 计数范围 | `model` + `stream` + `messages[0..1]{role,content}` + JSON 结构符 + jsonMode 追加段 |
| 不计数 | HTTP 头、URL、TLS |
| 业务载荷 | `utf8Bytes(JSON.stringify({systemInstruction,prompt}))`，仅诊断 |
| 预检 | `prepareStudioTextRequest` 产出 body 与字节 → 断言 → 发送同一字符串 |
| 超预算 | 不调用通道；按完整镜头边界拆；不可拆 → `UNABLE_TO_CHUNK_SAFELY` |
| 压缩许可 | 去重复渲染文本、每镜 1 帧；**禁止**删对白/节点/状态/锚点/截断 |
| 禁止推理 | 12,832 曾成功 ≠ 通道在该尺寸稳定；不得据此提预算 |
| 备注 | 若未来网关把请求头纳入限制，需重新标定预算（记为待观察项，不影响 E1） |

## 附录 G · D1/D2/D3 强制验收条款（P1-3 交付）

**D1 非标准时间码**
- 解析器只接受 `SS:CC`（整秒:百分秒），`:` 右侧必须是 2 位（`00`–`99`）；`"06:93"` = 6.93s。
- 禁止 `MM:SS` 解析器；禁止把 `06:93` 读出 6 分 93 秒或 6.93 分。
- 交叉验证：`timeRange` 起点/终点必须等于 `shotDurs` 累计值（±0.01）；末镜终点与 `probe.duration` 差 ≤0.02。
- 解析失败 → `TIME_CODE_UNPARSEABLE` 硬错误（E1-A 直接失败，不进入 AI）；
- 累计不一致 >0.05s → `openQuestions(time_mapping_uncertain)` 或硬失败（二者择一，须在实现中固定并写明）。
- **禁止静默修正源数据**：不得改写 `analysis.json`、不得四舍五入后写回。
- 测试：A-01 正常 / A-02 `06:93` / A-03 非法 / A-04 累计不一致 / A-05 末镜容差。

**D2 逐句时间缺失**
- 保留对白逐字（A-06）。
- `DialogueLine.timingPrecision ∈ {exact, approximate, unknown}`；当前数据只能 `approximate`（用镜头区间）或 `unknown`。
- 禁止生成看似精确的逐句时间码（校验器第 10 项）。
- 质检中涉及"对白与动作时序"的结论必须标注"受逐句时间缺失限制"，降级为 `POTENTIAL_CONFLICT` 或 `INSUFFICIENT_EVIDENCE`，不得给 `CONFLICT` 定论。
- 测试：A-07 + E3 时序结论降级检查。

**D3 整片 L2 vs 分片**
- `story-understanding` 保持整片单次，**不得伪装成分片技能**。
- E1 以 `work-model-extract`/`work-model-merge` 为主链路。
- 整片 L2 仅在 `requestBytes ≤ 12,288` 时允许调用；超预算记 `fullL2.skippedReason='too_large'`，**不得截断或删内容后强行调用**。
- 结果区分：`WorkModel` 记 `beats/characters...`（分片）与 `l2SegmentId` 引用（整片）；两者不做静默合并。
- 冲突：进 `openQuestions(kind:'l2_vs_chunk_conflict')`，双方证据并存，UI 显示"整片理解与分片理解不一致"。
- 测试：C-10 + B-03（L2 超预算不调用）+ D-01（`l2SegmentId` 可解析）。

## 附录 H · v1.1 → Final 修订对照

| 项 | v1.1 | Final |
| --- | --- | --- |
| P0-1 预算 | 12,288 与 12,832 并列出现，未说明矛盾 | 明确 12,288 为主动保守预算，12,832 仅参考；判据=实际 body；唯一构造函数；禁止据此提预算 |
| P0-2 语义溯源 | `keyProps: string[]`；`relations[].type: string`；`breakRisk: 'low'|'medium'|'high'`；`MergeDecision.basis` 为布尔集合 | 全部改为 Sourced/结构化：`PropAssertion` 带镜头与证据；`type: Sourced<string>` + `asserted`；`RiskAssessment{computedBy,ruleVersion,...}`；`CriterionAssessment[]` 三态+证据；新增归并门 §4.5；全字段台账（附录 E） |
| P1-3 风险 | D1/D2/D3 写在"附录 C 尚未解决" | 升级为 E1 强制验收（§17 用例表 + 附录 G），未通过不得验收 |
| 字段补充 | `BeatNode.title: string` | `Sourced<string>` |
| 字段补充 | 无 `kind` provenance | `DialogueLine.kind: DialogueKind`（rule / ai / null+OQ） |
| 字段补充 | `WorkModelRun` 无 `fullL2` | 增 `fullL2{called,skippedReason,analysisId,requestBytes}` |
| **Final-r1** | `text: Sourced<string>` 与 `Sourced` 排除 deterministic 冲突 | 改 `text: string + textEvidence + textSourceFingerprint` |
| **Final-r1** | `kind` 既称语义字段又允许规则写入 | 改判别联合 `DialogueKind`，证据不足置 null 并进 OQ |
| **Final-r1** | `RiskAssessment.confidence` 规则=1 与"所有 S 类 <1"冲突 | 拆 `rule`/`ai` 两段，规则例外写入校验器 5a |
| **Final-r1** | `OpenQuestion.candidates` 被整体归为确定性 | 逐项补 `source/confidence/rationale` |
| 校验器 | 8 项 | 11 项（增 S/D 结构校验、timing、l2 引用、归并门） |

## 附录 I · 本轮未改动的证明

- 业务代码：`find server src tools -newer <v1.1 文档> -name '*.ts|*.tsx|*.json|*.py'` 返回空（本轮只新增 `docs/` 下文档）；代码文件最新 mtime 早于本轮。
- git：未执行 reset / clean / commit / push；仓库既有 `M/??` 均为批 2/批 3 遗留。
- 正式作品：`analysis.json` sha256 `153b627858f8cae5e233…f9c6`；作品目录树指纹 `6f6f9c715b7cf0dc8f29533d3bc21a66`。
- 历史文档：`v1.md`、`v1.1.md` 均保留，未覆盖未删除。
- 未改动：网关、`.studio_ai_channel.json`、端口、`server.ts` 路由、任何 Skill 实现、正式剧库历史数据；未删除任何文件。

## 附录 J · 尚未解决的问题

| # | 问题 | 影响 | 计划 |
| --- | --- | --- | --- |
| O1 | 通道 64KB 解码异常未根治（外部） | 偶发需重试 | 按 R2；不宣称稳定 |
| O2 | `timeRange` 非标准且单镜起止无字段 | 依赖解析规则与累计校验 | E1-A 固定实现并加单测 |
| O3 | 逐句对白时间缺失 | 时序类结论精度受限 | `timingPrecision` 显式降级 |
| O4 | 人物身份判定无面部识别能力 | 归并偏保守、OQ 偏多 | 接受；不强调"完整" |
| O5 | 两仓并轨期间双读复杂度 | E4 实施风险 | legacy 只读包装，冲突以新为准并记日志 |
| O6 | 三入口 UI 复用度未核实到组件边界 | E5 可能需较大 UI 调整 | E1 只加反推入口面板 |
| O7 | 预算是否应含请求头（当前不含） | 若网关口径变化需重标定 | 记为待观察项 |

---

**架构设计阶段到此收口。** 等最终开工指令；确认后按 E1-A → E1-B → E1-C → E1-D 实施，不重新设计、不加多余架构层、不重复全面审计。

## 附录 K · Final-r1 类型契约一致性修正记录

| # | 冲突 | 修正 | 影响代码 |
| --- | --- | --- | --- |
| 1 | `DialogueLine.text: Sourced<string>` 要求 provenance 为 deterministic，但 `Sourced<T>` 已 `Exclude<…,'deterministic'>`，类型不成立 | `text: string` + `textEvidence: EvidenceRef[]` + `textSourceFingerprint: string` | E1-A 直接输出 string；校验器 5b |
| 2 | `kind: Sourced<…>` 与"前缀规则命中可确定性"不一致 | `DialogueKind` 判别联合：`rule`（带 ruleId）/ `ai`（conf<1+证据）/ `null`（必挂 OQ） | E1-A 规则判定；AI 判定留 E1-B |
| 3 | `RiskAssessment.confidence` 规则=1 会被"所有 S 类 <1"判失败 | 拆 `rule`（ruleId/ruleVersion/inputs/conclusion）与 `ai`（confidence/rationale/evidence）；校验器增 5a 例外 | E1-C/E3 |
| 4 | OpenQuestion 候选值可能来自 AI，却被整体标确定性 | `candidates[]` 逐项 `source/confidence/rationale/evidence` | E1-C |

结论：架构方向 PASS、实施范围 PASS、类型契约已闭合。**本文件即 E1 实施依据，不再追加架构评审轮次。**
