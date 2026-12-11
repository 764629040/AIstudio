# AIstudio 整体导演 · 架构与接口契约 v1

> 状态：架构评审稿（**本轮只做设计与契约，不含代码实施**）
> 适用范围：`/Volumes/SD/VSCode/豆包/AIstudio`，正式剧库 `/Volumes/SD/VSCode/豆包/AI 短剧`
> 验收作品：`rev_mxc6w832_tche`（仅使用隔离只读副本）
> 前置：阶段三批 3 已关闭（`docs/AIstudio第三阶段批3-修改边界与一致性能力增强报告.md`）

---

## 0. 结论摘要

1. **不新建导演系统**。现状已有一套真实可运行的导演基础：技能注册表、调度器、审计、局部导演提案/确认/快照/恢复、模型画像与生成单元规划、L2 剧情理解、作品级理解图谱与改编提案、作品级审片。缺口不是"缺模块"，而是**这些模块之间没有统一成一个导演**：存在两套提案仓、一条整本塞提示词的全局链路、一套未走注册表的选技逻辑。
2. 本阶段新增的是**一个导演内核（DirectorKernel）+ 一份作品语义模型（WorkModel v1）**，其余全部改造现有模块接入，不并排另起。
3. 作品语义模型是**结构化、带来源标注、可核对、可版本化**的数据资产，不是 AI 总结文本；全文剧本按**分片抽取 → 跨片归并 → 一致性校验**生成，任何单次调用都不允许承载整部作品全文。
4. 素材层（L1 原片镜头、现有 CLIP 与提示词）**只读**；规划层（生成单元方案）可合并、可拆分，但每个单元必须能追溯到原片镜头、剧情节点与时间范围，且规划方案可比较、可回退。
5. 修改权始终属于用户：AI 可检查、可提建议，**不得自动改写**；三个入口共用同一套提案与确认机制。

---

## 1. 设计原则（评审先看这一节）

| 编号 | 原则 | 落地约束 |
| --- | --- | --- |
| P1 | 一个导演，多种模式 | 三个入口只允许调用同一个 `DirectorKernel`；禁止为某入口另写选技/提案/快照逻辑 |
| P2 | 不是提示词编辑器 | 导演产出是**结构化决策**（beat、unit、impact、finding、proposal），提示词只是决策的最终渲染物 |
| P3 | 事实 / 推断 / 人工确认三分 | 每条语义结论必须带 `provenance`，禁止把 `ai_inferred` 当事实展示或当校验依据 |
| P4 | 素材层不可变 | L1 镜头、`analysis.json`、现有提示词只读；规划层输出独立存放 |
| P5 | 全文不进单次提示词 | 硬预算 + 分片 + 归并；沿用批 3 的实测结论（>约 64KB 中文载荷会在通道侧解码失败） |
| P6 | 确定性优先 | 能确定算的（时间、镜号、对白逐字、结构计数、图遍历）一律用代码算；AI 只做语义判断 |
| P7 | 可追溯 | 任何结论可回链到 `clipId / shotId / 时间码 / 对白 / L2 analysisId / 证据帧` |
| P8 | 提案不可绕过 | 写入只能由服务端提案 ID 驱动；客户端不得提交任意文本直写 |
| P9 | 失败要说真话 | 通道失败、证据不足、越权一律显式状态，禁止伪装 PASS |
| P10 | 不扩业务边界 | 不做全局审片助手页面，不改 L1/L2 引擎，不接付费生成 API，不改网关/模型/端口 |

---

## 2. 现状盘点与真实缺口

### 2.1 可复用资产（已核实存在，含真实接口）

| 模块 | 关键接口 | 本阶段用途 |
| --- | --- | --- |
| `server/director/skill-types.ts` | `SkillManifest`、`SkillResult`（status/evidence/confidence/humanReview）、`DirectorTask`、`DirectorPlan`、`SkillExecutionContext` | 全导演唯一描述模型与结果信封，**不新增第二套** |
| `server/director/skill-registry.ts` | `buildRegistry(root)`、`SkillRegistry.candidatesForTask(task)`、`matchByTags` | Skills 路由唯一入口（替换旧选技） |
| `server/director/dispatcher.ts` | `planTask(registry, task)`、`runDirectorTask(task, {registry, onStepComplete})` → `DirectorRunOutput{plan,steps,finalStatus,outputs,replanCount,blockedReasons}` | 执行与重规划唯一入口 |
| `server/director/skill-runtime.ts` | `invokeSkill`、`succeedResult/failResult/needsReviewResult/insufficientEvidenceResult` | 技能结果规范化 |
| `server/director/skill-audit.ts` | `DirectorAuditStore`（`recordTaskMeta/recordStep`）、`loadAuditTask`、`recoverPendingTasks` | 审计与中断恢复 |
| `server/director/model-profiles.ts` | `ModelCapabilityProfile`、`loadActiveModelProfiles(root)`、`PlanSegmentInput`、`GenerationUnit`、`planGenerationUnits(segments, maxUnitSec)` | 生成单元规划（已有"段落边界优先、时长仅作上限"的实现） |
| `server/director/local-shot-director.ts` | `proposeShotRevision`、`checkShotConsistency`、`applyShotRevision`、`reconcileAllApplyingProposals` | 镜头模式（批 3 已完成边界与一致性） |
| `server/director/local-proposal-store.ts` | `savePendingProposal`、`claimProposalForApply`(CAS)、phase 状态机、`rollbackClaimToPending`、`reconcileMarkApplied`、`listProposalRecords` | 提案/确认/恢复底座（本阶段扩 `scope`，不新建） |
| `server/director/skills/story-understanding.skill.ts` | `storyUnderstandingManifest`、handler 产出 `segments[]`（含 `entryCondition/exitCondition/transitionToNext/confidence`），经 `saveL2Analysis` / `validateL2Analysis` 落 L2 | 剧情分段的**现成来源**，直接喂 `PlanSegmentInput` |
| `server/l2/*` | `loadL1Analysis`、`computeL1Fingerprint`、`l2-store`、`l2-schema`、`l2-evaluate` | L2 作为导演可调用能力，**不做成独立 AI 或用户页面** |
| `server/reverse-director.ts` | `ReverseDirectorGraph{story,characters,scenes,shotLinks}`、`extractDirectorUnderstandingGraph`、`proposeDirectorAdaptation`、`apply/reject`、`director_context.json` | 作品级语义与提案的**现有雏形**，改造接入内核 |
| `server/reverse-review.ts` | `ReviewReport`/`ReviewFinding`、`runDirectorReview`、`diffReviewSnapshot`、`reconcileStaleFindings`、`updateReviewFindingStatus` | 质检报告模型直接复用（`review_findings.json` 已与 `analysis.json` 隔离） |
| `server/reverse-lab.ts` | `restoreReverseItemVersion`、`item.versions` | 版本与恢复 |
| `server/ai-channel.ts` | `callStudioTextAI` | 唯一文本 AI 通道，禁止绕开 |

### 2.2 真实缺口（三处，均在代码里可定位）

1. **两套提案仓**：镜头模式写 `_director_proposals/`（`local-proposal-store.ts`），作品模式写 `<item>/proposals/`（`reverse-director.ts` 的 `proposalsDirForItem`）。两套 ID、两套状态、两套应用语义 → 违反 P1，必须统一。
2. **作品级链路是"整本塞提示词"**：`extractDirectorUnderstandingGraph` 把全部镜头提示词 + 九维分析 + 十维理解拼成一段（`reverse-director.ts` 约 380–530 行的拼装与单次 `callStudioTextAI`）；`proposeDirectorAdaptation` 同样是单次全量调用（约 1046 行）。作品扩大到数十镜时必然触发 P5 与批 3 实测的解码边界。
3. **选技未走注册表**：`reverse-director.ts` 用的是 `server/skill-learning.ts` 的 `selectSkillsForDirectorTask`（旧逻辑），与 `skill-registry` / `dispatcher` 并行 → 技能命中理由、依赖展开、审计链在作品模式下缺失。

补充事实（决定设计，不是抱怨）：当前作品 `rev_mxc6w832_tche` 的结构本身就有两层——原片 13 镜，`analysis.json` 里已是 5 条 CLIP（`generationMode: multi_shot_merge`、`generateDurationSec: 10`、`timeRange`、`continuityNote`）。也就是说"素材层 / 规划层"在数据里已经存在，只是没有被显式建模，也没有"方案（plan）"这一层可比较的版本。

---

## 3. 总体架构

### 3.1 分层

```
┌──────────────────────────────────────────────────────────────────────┐
│ 入口层（三个既有入口，只切换 mode 与视图）                            │
│  ① 作品导演：理解 / 规划 / 质检 / 改编                                │
│  ② 镜头导演：改一个镜头       ③ 镜头检查：只读复核                    │
└───────────────────────────────────────────┬──────────────────────────┘
                                            │ DirectorRequest{mode,...}
┌───────────────────────────────────────────▼──────────────────────────┐
│ 导演内核 DirectorKernel（新增，薄编排层，不实现任何创作算法）          │
│  意图解读 → 任务规格 → 规划 → 调度执行 → 结果归并 → 提案/报告 → 审计  │
│  复用：planTask / runDirectorTask / audit（均为现有实现）            │
└───────┬───────────────┬───────────────┬───────────────┬──────────────┘
        │               │               │               │
┌───────▼──────┐ ┌──────▼───────┐ ┌─────▼──────┐ ┌──────▼───────────┐
│ 语义层        │ │ 规划层        │ │ 执行层      │ │ 状态层            │
│ WorkModel v1 │ │ UnitPlan v1   │ │ Skills      │ │ 提案/版本/快照/审计│
│ （结构化+溯源）│ │ （单元方案）   │ │ registry    │ │ （既有机制扩展）   │
└───────┬──────┘ └──────┬───────┘ └─────┬──────┘ └───────────────┘
        │               │               │
┌───────▼───────────────▼───────────────▼──────────────────────────────┐
│ 素材层（只读）：L1 原片镜头 / analysis.json / 现有 CLIP 与提示词      │
│ 通道层：callStudioTextAI（唯一），预算受控，禁止整本入参                │
└──────────────────────────────────────────────────────────────────────┘
```

### 3.2 模式矩阵（三个入口 → 同一内核）

| 入口 | `mode` | 产出 | 写入 | 提案 |
| --- | --- | --- | --- | --- |
| 作品导演 · 理解 | `work_understand` | `WorkModel` 增量/更新 + 证据 | 写入语义层（独立目录，非 `analysis.json`） | 不需要 |
| 作品导演 · 规划 | `work_plan` | `UnitPlan` 新版本（可比较） | 写入规划层 | 方案本身即"待确认方案"，不写素材 |
| 作品导演 · 改编 | `work_revise` | 作品级提案（字段 patch + diff + 影响） | 经确认后写 `analysis.json`（沿用版本/快照） | 统一提案仓 `scope=work` |
| 作品导演 · 质检 | `work_quality` | `QualityReport`（复用 `ReviewReport`） | 只写 `review_findings.json` | 不产生改写 |
| 镜头导演 | `shot_revise` | 镜头修订提案 + 边界 + 跨字段 | 经确认写入 | 统一提案仓 `scope=shot`（批 3 行为不变） |
| 镜头检查 | `shot_check` | `ConsistencyReport` | 零写入 | 零提案 |

"三个入口"= ①作品级（理解/规划/质检/改编四种 mode）、②镜头修改、③镜头检查；对外仍是三个业务面，对内只有一个内核。

### 3.3 端到端数据流

```
                     ┌──────────── L1（原片镜头时间线，只读）────────────┐
                     │ 13 镜 · 时间码 · 证据帧                           │
                     ▼                                                │
[分片计划 ChunkPlan] ──► [逐片抽取技能 ×N] ──► [确定性归并/去重/冲突检测]
      ▲                        │                            │
      │ 依据字节预算/镜数/对白完整性        │                            ▼
      └────────────────────────────────┴──► [WorkModel v1（带 provenance）]
                                                     │
                     ┌───────────────────────────────┼──────────────────┐
                     ▼                               ▼                  ▼
            [剧情节点 beats]                [人物状态时间线]      [连续性边 ContinuityEdge]
                     │                               │                  │
                     └────────► [UnitPlan v1：单元 = 段落/镜组 + 时长上限] ◄┘
                                        │（planGenerationUnits）
                                        ▼
                          [影响分析 ImpactReport（图遍历 + AI 判级）]
                                        │
                     ┌──────────────────┴──────────────────┐
                     ▼                                     ▼
             [修改提案 scope=work/shot]              [质检报告 QualityReport]
                     │ 用户确认                                │
                     ▼                                         ▼
             [apply：CAS → 写入 → 快照 → 版本]        [问题单 → 建议提案（待确认）]
                     │
                     ▼
             [reconcileApplyingProposal / 回滚 / 版本恢复]
```

---

## 4. 核心数据模型 v1（契约）

所有落盘均为 JSON，`schemaVersion` 显式；写入一律"临时文件 + rename"原子替换（沿用 `reverse-director.ts` 的 `atomicWriteJson` 做法）。

### 4.1 溯源与可信度（全模型共用）

```ts
export type ProvenanceKind =
  | 'deterministic'      // 代码从原始数据算出（时间码、镜数、对白逐字、图遍历）
  | 'observed_fact'      // 原片可直接观察（画面/音轨/字幕），已绑定证据
  | 'ai_inferred'        // 模型语义推断
  | 'human_confirmed'    // 用户确认过
  | 'human_edited';      // 用户手工改过

export interface EvidenceRef {
  kind: 'l1_shot' | 'l2_analysis' | 'frame' | 'transcript' | 'prompt' | 'review';
  ref: string;            // clipId / shotId / analysisId / 帧路径 / 时间码
  timeRange?: string;     // 00:00–06:93
  note?: string;
}

export interface Sourced<T> {
  value: T;
  provenance: ProvenanceKind;
  confidence: number;       // 0..1，deterministic 恒为 1
  evidence: EvidenceRef[];
  /** 被 AI 推断但未经确认时，展示层必须标注「推断」 */
  unverifiedNote?: string;
}
```

**硬规则**：`ai_inferred` 不得作为确定性校验依据、不得在 UI 里显示为事实；`human_confirmed` 只能由确认动作写入；`deterministic` 只能由代码生成。

### 4.2 作品语义模型 `WorkModel v1`

存储：`<剧库>/.director_reverse_lab/<itemId>/director/work-model.json`
伴随：`work-model.history/<version>.json` + `work-model.meta.json`（来源指纹）

```ts
export interface WorkModel {
  schemaVersion: 1;
  itemId: string;
  version: number;                 // 语义模型自己的版本，独立于作品 versions
  generatedAt: string;
  /** 来源指纹：判断是否需要重算，不用于改素材 */
  sourceFingerprints: {
    analysisJson: string;          // sha256
    l1Fingerprint: string;         // computeL1Fingerprint 结果
    l2AnalysisIds: string[];
  };
  /** 覆盖度：哪些镜头已被抽取覆盖（用于增量重算） */
  coverage: { shotIds: string[]; missingShotIds: string[] };

  beats: BeatNode[];               // 剧情节点（按时间序）
  characters: CharacterProfile[];  // 人物与关系
  stateTimeline: StateChange[];    // 状态变化（服装/伤势/道具/位置/情绪/认知）
  scenes: SceneProfile[];          // 场景与空间连续性
  dialogue: DialogueLine[];        // 对白/字幕/旁白时间线（逐字）
  continuityEdges: ContinuityEdge[];// 镜头/单元间关联
  openQuestions: OpenQuestion[];   // 证据不足或互相矛盾，待人工裁决
}

export interface BeatNode {
  beatId: string;                  // BEAT_01
  title: string;
  summary: Sourced<string>;
  startSec: number; endSec: number;
  shotIds: string[];               // 必须回链到原始镜头
  dramaticFunction: string;        // 建置/推进/转折/停顿/收束
  entryCondition: Sourced<string>;
  exitCondition: Sourced<string>;
  transitionToNext: Sourced<string>;
  /** 来自 story-understanding 的 segmentId；确定性映射时必带 */
  l2SegmentId?: string;
}

export interface CharacterProfile {
  characterId: string;             // CHAR_01
  name: Sourced<string>;
  role: Sourced<string>;
  appearance: Sourced<string>;     // 外貌/发型/服装（受批3锚点保护复用）
  relations: { targetId: string; type: string; note: Sourced<string> }[];
  motivation: Sourced<string>;
  arc: Sourced<string>;
  appearingShotIds: string[];
  unverifiedFields: string[];      // 与现有 ReverseCharacterProfile 同口径
}

export interface StateChange {
  changeId: string;                // ST_01
  entityId: string;                // CHAR_xx / PROP_xx / SCENE_xx
  attribute: 'costume' | 'injury' | 'prop' | 'position' | 'emotion' | 'knowledge' | 'location';
  from: Sourced<string>; to: Sourced<string>;
  atShotId: string; atSec: number;
  cause: Sourced<string>;          // 因何改变（动作/剧情事件）
  reversible: boolean;             // 是否可逆（影响后续镜头可用性）
}

export interface DialogueLine {
  lineId: string;
  shotId: string;
  speaker: Sourced<string>;        // 角色 or 屏幕字幕/旁白
  text: Sourced<string>;           // 逐字原文，deterministic 从 analysis.json 取
  startSec: number; endSec: number;
  kind: 'dialogue' | 'subtitle' | 'narration';
}

export interface ContinuityEdge {
  edgeId: string;
  fromShotId: string; toShotId: string;
  kind: 'character' | 'prop' | 'costume' | 'space' | 'emotion' | 'action_state' | 'dialogue_timing';
  description: Sourced<string>;
  breakRisk: 'low' | 'medium' | 'high';   // 断裂风险（供影响分析加权）
}
```

与其他模块的关系：
- `BeatNode` 与 `PlanSegmentInput` 一一映射（`segmentId←beatId`、`relatedShotIds←shotIds`、`dialogue←本节点对白拼接`、`emotionalState←exitCondition 情绪`），因此 **`planGenerationUnits` 无需改签名**即可消费 WorkModel。
- `CharacterProfile` 与现有 `ReverseCharacterProfile` 字段兼容（`appearance/unverifiedFields/appearingClipIds` 同名沿用），作品模式可直接喂给 `proposeDirectorAdaptation` 的人物 patch 逻辑。
- `DialogueLine.text` 必须是 `deterministic`：直接取 `analysis.json shots[].dialogue`，不经过 AI，保证批 3 的"逐字保留"约束在作品级继续成立。

### 4.3 生成单元方案 `UnitPlan v1`

存储：`director/unit-plans/<planVersion>.json`，`UnitPlan` 可多版本并存，供方案比较。

```ts
export interface UnitPlan {
  schemaVersion: 1;
  planId: string;                  // PLAN_01
  planVersion: number;
  itemId: string;
  baseWorkModelVersion: number;
  strategy: 'segment_first' | 'merge_priority' | 'split_priority';
  maxUnitSec: number;              // 来自 ModelCapabilityProfile，未知时保守值
  units: PlannedUnit[];
  notes: string[];
  createdAt: string;
  approved: boolean;               // 用户是否采纳此方案（不影响素材层）
}

export interface PlannedUnit {
  unitId: string;                  // U01（稳定：同输入同 ID）
  beatIds: string[];
  /** 素材层溯源：必须非空，且只允许引用真实存在的 shotId / clipId */
  sourceShotIds: string[];
  sourceClipIds: string[];         // 若与现有 CLIP 对齐则填，否则空
  startSec: number; endSec: number;
  durationSec: number;
  /** 拆分来源：一个原 CLIP/段落被拆时记录父节点，禁止覆盖父节点 */
  splitFrom?: { kind: 'shot' | 'clip' | 'beat'; id: string };
  dialogueLines: string[];         // lineId 列表，保证对白完整
  dialogueComplete: boolean;       // 由确定性校验计算，不由 AI 声明
  continuity: { inEmotion: string; outEmotion: string; handover: string[] };
  generationMode: 'single_shot' | 'multi_shot_merge' | 'split_of_shot';
  risks: string[];
}
```

### 4.4 影响分析 `ImpactReport`

```ts
export interface ImpactReport {
  schemaVersion: 1;
  changeRef: { kind: 'unit' | 'shot' | 'field'; id: string; fields: string[] };
  directShots: string[];
  propagatedShots: string[];
  edges: ContinuityEdge[];        // 触发传播的边
  findings: {
    level: 'CONFLICT' | 'POTENTIAL_CONFLICT' | 'CONSISTENT' | 'INSUFFICIENT_EVIDENCE';
    shotId: string;
    field: string;
    original: string;
    conflicting: string;
    reason: string;
    scope: string;
    suggestedFix: string;
    needsHuman: boolean;
  }[];
  computedBy: 'graph_traversal' | 'ai_semantic' | 'mixed';
}
```

分级枚举**沿用批 3**，不新增第二套词表；`graph_traversal` 部分必须 deterministic。

### 4.5 统一提案记录 `DirectorProposalRecord v2`

在 `local-proposal-store.ts` 的 `LocalProposalRecord` 上做**向后兼容扩展**（不新建 store）：

```ts
export interface DirectorProposalRecord extends LocalProposalRecord {
  scope: 'shot' | 'work' | 'unit';        // 新增；缺省按 'shot' 解释（历史兼容）
  /** 作品级提案才有 */
  workPatch?: {
    characterUpdates: DirectorCharacterPatch[];
    sceneUpdates: DirectorScenePatch[];
    shotUpdates: DirectorShotPatch[];
    creativeBriefPatch: unknown | null;
  };
  /** 单元级提案才有 */
  unitPlanPatch?: { planId: string; planVersion: number; units: PlannedUnit[] };
  impact?: ImpactReport;                   // 跨镜头影响（作品/单元级）
  baseWorkModelVersion?: number;           // 提案基于哪一版语义模型
  basePlanVersion?: number;
}
```

存储路径统一为 `_director_proposals/`；`<item>/proposals/` 仅作**只读历史兼容**（读到即标记 `legacy: true`），迁移由一次性读取适配完成，不删旧文件。

---

## 5. 数据来源与可信度

| 数据 | 来源 | 类型 | 是否可被 AI 覆盖 |
| --- | --- | --- | --- |
| 镜头数、时间码、时长、画幅 | `analysis.json` / `probe` | deterministic | 否 |
| 对白/字幕逐字 | `analysis.json shots[].dialogue` + 音轨转写 | deterministic | 否（只允许人工确认后改） |
| 现有提示词 | `analysis.json` | deterministic | 仅经提案+确认 |
| 剧情段落/情绪/关系 | `story-understanding`（L2） | observed_fact + ai_inferred（各自标注） | 是，但保留旧版本 |
| 人物动机/弧光 | AI 语义 | ai_inferred | 是，标记未确认 |
| 空间连续性 | AI 语义 + 证据帧 | mixed | 是 |
| 用户裁决 | 确认/拒绝动作 | human_confirmed | 只由用户产生 |

UI 文案强制：推断项一律带"推断"角标；`openQuestions` 非空时在工作台顶部提示"有 N 项证据不足待你判断"，不允许静默忽略。

---

## 6. 分片抽取与归并管线（P5 的落地）

### 6.1 分片计划（确定性）

```ts
export interface ChunkPlanItem {
  chunkId: string;
  shotIds: string[];
  startSec: number; endSec: number;
  estBytes: number;        // 由序列化后字节数实测，不用字数猜
  includesDialogue: boolean;
}
export interface ChunkPlan {
  budgetBytes: number;     // 默认 12288（批 3 成功请求体约 12.8KB 的保守复用）
  chunks: ChunkPlanItem[];
  reason: string;          // "按镜头边界切分，对白不跨片"
}
```

切分规则（全部确定性，代码实现）：
1. 以 L1 镜头为单位装箱，**不切断单个镜头**；
2. 含对白的镜头不跨片（对白完整性优先于预算）；
3. 估算超预算时先减少图片提示词引用（只带必要的首帧字段），再减少镜头数；
4. 每片附"本片在全集中的位置"（前一片 exit 摘要），保证跨片上下文不断裂。

### 6.2 抽取 → 归并 → 校验

```
ChunkPlan ──► chunk_extract(N 次，每片独立 SkillResult，独立审计)
          ──► 确定性归并：按 shotId 合并、按时间排序、同 ID 去重、冲突入 openQuestions
          ──► 确定性校验（validateWorkModel）：ID 合法性/时间覆盖完整/对白逐字/无孤儿引用
          ──► 语义复核（仅当存在冲突或低置信）：调用 consistency 能力，产出 POTENTIAL_CONFLICT
          ──► 落盘 work-model.json + history + meta(指纹)
```

失败语义：任一分片失败 → 整体状态 `PARTIAL`（不是 `COMPLETED`），已成功分片保留，`coverage.missingShotIds` 明确列出；重跑只补缺失片（增量）。

---

## 7. Skills 调度契约

### 7.1 任务类型与能力标签（新增标签，不改既有）

| mode | `taskType` | `constraints`（标签） | 期望技能 |
| --- | --- | --- | --- |
| 理解 | `work_understand` | `work_model`, `chunk_extract` 或 `chunk_merge` | `executable:story-understanding`（现有）+ 新增 `executable:work-model-extract`、`executable:work-model-merge` |
| 规划 | `work_plan` | `unit_plan` | 新增 `executable:unit-planner`（内部调 `planGenerationUnits`，AI 只判语义切点） |
| 影响 | `work_impact` | `impact_analysis` | 新增 `executable:impact-analyzer`（图遍历 deterministic + 复用一致性能力） |
| 质检 | `work_quality` | `quality_check` | `executable:quality-check`（复用 `reverse-review` 的 finding 生成） |
| 改编 | `work_revise` | `work_patch` | 复用 `executable:synthesis` + 现有 `proposeDirectorAdaptation` 逻辑迁入 |
| 镜头 | `shot_revision` / `shot_check` | 沿用批 3 | 不变 |
| 跨字段 | `shot_crossfield` | 沿用批 3 | 不变 |

### 7.2 路由规则（禁止关键词撞库）

- 唯一入口：`buildRegistry(activeRoot).candidatesForTask(task)`；
- 只按 `tags` 与 `dependsOn` 决策，选择理由必须写入 `AuditStepRecord.selectionReason`；
- 依赖按 `planTask` 的拓扑排序展开（批 3 已修，作品模式直接受益）；
- 中间结果触发追加（例如 `work_model` 出现 `openQuestions` → `onStepComplete` 追加 `work-model-merge` 复核步）；
- 同一任务内技能失败不得静默跳过，`blockedReasons` 必填。

### 7.3 预算与并发

- 单任务串行执行步骤（沿用现有 dispatcher 语义），分片之间可并发但受 `chunkConcurrency` 上限约束（默认 2），避免通道限流；
- 每个分片请求体必须小于 `budgetBytes`；超预算直接拒绝发起并标注 `BUDGET_EXCEEDED`，不允许"先发了再说"。

---

## 8. 导演规划器（任务级编排）

```ts
export interface DirectorRequest {
  mode: 'work_understand' | 'work_plan' | 'work_revise' | 'work_quality'
      | 'shot_revise' | 'shot_check';
  itemId: string;
  userRequest: string;              // 用户原话，必须原样留存
  scope?: { batchId?: string; beatIds?: string[]; unitIds?: string[]; shotKeys?: string[] };
  options?: { persist?: boolean; maxUnitSec?: number; planStrategy?: string };
}

export interface DirectorRunResult {
  mode: DirectorRequest['mode'];
  status: 'COMPLETED' | 'NEEDS_REVIEW' | 'PARTIAL' | 'BLOCKED' | 'FAILED';
  taskId: string;
  plan: DirectorPlan;               // 调度计划（含理由）
  invokedSkills: { skillId: string; status: string; durationMs: number }[];
  /** 按 mode 之一填充 */
  workModel?: { version: number; coverage: { covered: number; total: number }; openQuestions: number };
  unitPlan?: UnitPlan;
  proposalId?: string | null;
  impact?: ImpactReport | null;
  qualityReport?: { findings: number; blocking: number };
  blockedReasons: string[];
  /** 面向用户的一句话说明，不含内部技能编号 */
  message: string;
}
```

意图解读输出（作品级，复用批 3 `shot-intent` 的思路但字段不同）：`目标 / 保留 / 未授权 / 影响范围预估 / 需要用户确认的额外影响`。展示上仍只用三块轻量 UI，不加专业配置面板。

---

## 9. 生成单元规划（合并/拆分规则）

以 `planGenerationUnits(segments, maxUnitSec)` 为唯一算法入口，契约补充：

1. **输入**：`PlanSegmentInput[]` 来自 `WorkModel.beats`（确定性映射），`maxUnitSec` 来自 `loadActiveModelProfiles(root)`；画像缺失（现状：`maxSingleGenerationSec: null`）时使用保守值 10s 并标注 `profile_unknown`。
2. **合并允许**：相邻 beat 共享场景/光色/人物连续、且合计 ≤ `maxUnitSec`、且不含对白（对白完整优先）。
3. **拆分允许**：单 beat 超上限时，在 `keyActions`/镜头边界处二次拆分；拆分产物必须带 `splitFrom`。
4. **禁止**：改变 `analysis.json` 的 `shots[]`、`clipId`、`timeRange`、提示词；禁止在无 `sourceShotIds` 的情况下产出单元。
5. **可比较**：每次规划产出新 `planVersion`，保留历史版本；比较视图展示"单元数/总时长/合并点/对白完整性/风险"差异，不覆盖旧方案。
6. **可追溯**：unit → `beatIds` → `shotIds` → 时间码，四段链条任一缺失即为 `INVALID_PLAN`（确定性校验拒绝）。

---

## 10. 跨镜头关联与影响分析

- **确定性部分**：`ContinuityEdge` 图遍历，得到 `directShots`（直接涉及）与 `propagatedShots`（一跳/两跳传播）；遍历深度上限 2，超出记 `INSUFFICIENT_EVIDENCE`（避免全文扩散）。
- **语义部分**：对每个受影响镜头，复用批 3 的一致性判断能力（同四级分级、同"引用原文"要求），禁止关键词包含判定。
- **合成**：`ImpactReport.findings` 按镜头聚合，`scope` 写清"为什么这个镜头会受影响"（角色/道具/情绪/对白时序/空间）。
- **权限**：影响分析只报告；任何"顺手修一下相邻镜头"的行为一律禁止，只能生成独立待确认提案（批 3 `crossfield_fix` 模式在作品级复用为 `origin: 'impact_fix'`）。

---

## 11. 质检与返修闭环

1. 质检输入：`WorkModel` + `UnitPlan` + 现有提示词 + 原片关键帧证据。
2. 输出：复用 `ReviewReport`/`ReviewFinding`（含严重度、定位、证据、是否影响实际生成），落 `review_findings.json`（与 `analysis.json` 隔离，沿用 `diffReviewSnapshot`、`reconcileStaleFindings`）。
3. 问题 → 返修：finding 可一键"生成修正建议"，进入提案仓（`scope` 按影响面定），**必须用户确认**才写。
4. 返修后重跑受影响单元的质检（只重检受影响范围，不做全量重跑）。
5. 结果回来后质检（用户目标 8）：`work_quality` mode 支持对"已生成结果"（导入的回片/截图/文本回填）做证据比对，结论分级同上，缺证据即 `INSUFFICIENT_EVIDENCE`。

---

## 12. 提案、确认、版本与恢复

### 12.1 状态机（沿用 `local-proposal-store.ts` 现有四阶段）

`pending → claimed → written → snapshotted → completed`，任一步失败 `rollbackClaimToPending`；进程中断由 `reconcileApplyingProposal`/`reconcileAllApplyingProposals` 对账恢复。作品级提案沿用同一状态机，不新增并行状态。

### 12.2 幂等与并发

- 申领 CAS（`claimProposalForApply`）+ `inFlight` 互斥，作品级同样生效；
- 同一作品同一时刻只允许一个 `scope=work` 的 applying 提案（跨镜头写入必须串行）；
- `operationId` 贯穿提案/作品/镜头/字段，写入幂等。

### 12.3 版本与恢复

- 作品内容版本继续走 `item.versions` + `restoreReverseItemVersion`；
- 语义模型与单元方案各自版本化（`work-model.history/`、`unit-plans/`），**不与作品版本混用**；
- 恢复动作必须留下新版本记录（批 3 T06 已验证该语义），不覆盖历史。

### 12.4 错误码（沿用 + 少量新增）

| 错误码 | HTTP | 场景 |
| --- | --- | --- |
| `BOUNDARY_VIOLATION` / `BOUNDARY_REVIEW_REQUIRED` | 403 | 批 3 越权拦截 |
| `ALREADY_APPLIED` | 409 | 重复应用 |
| `CROSS_WORK_CONTEXT_MISMATCH` | 409 | 跨作品上下文 |
| `BUDGET_EXCEEDED`（新增） | 400 | 分片超预算，拒绝发起 |
| `INVALID_PLAN`（新增） | 400 | 单元缺溯源链 |
| `WORK_MODEL_STALE`（新增） | 409 | 提案基于旧语义模型版本 |
| `CHANNEL_UNAVAILABLE`（新增） | 502 | 通道失败（含 64KB 解码类） |

---

## 13. 异常处理

| 异常 | 处理 | 用户可见 |
| --- | --- | --- |
| 通道超时/解码失败（批 3 实测类） | 同通道重试 ≤2；仍失败 → `CHANNEL_UNAVAILABLE`，任务 `BLOCKED`，已成功分片保留 | "AI 通道暂时不可用，已保留已完成部分，可重试" |
| 单分片失败 | 整体 `PARTIAL`，`missingShotIds` 列出 | "还有 N 个镜头未理解，可继续补" |
| AI 返回非法 JSON | 复用 `robust-json.ts` 解析；两次失败 → `NEEDS_REVIEW`，不写入 | "模型返回格式异常，需要你确认" |
| 语义冲突 | 入 `openQuestions`，不自动裁决 | "有 N 处需要你判断" |
| 应用中断 | 启动时对账，按证据判定重放或回滚 | "上次写入未完成，已恢复/已回滚" |
| 模型画像缺失 | 保守上限 + `profile_unknown` 标注 | 不提示技术细节，仅在方案说明里写"按保守时长规划" |

---

## 14. HTTP 与前端契约

### 14.1 路由（现有保留，新增少量）

| 路由 | 状态 | 说明 |
| --- | --- | --- |
| `POST /api/reverse-lab/items/:id/director/local/propose` | 保留 | 镜头修改（批 3） |
| `POST .../director/local/check` | 保留 | 镜头检查（批 3） |
| `POST .../director/local/apply` | 保留 | 镜头上写 |
| `GET .../director/workspace` | 保留 | 工作台上下文（扩展返回 `workModelSummary/planSummary`） |
| `POST .../director/extract-graph` | **改造** | 内部改为 `mode=work_understand` 分片链路，响应保持兼容字段 |
| `POST .../director/propose` | **改造** | 内部改为 `mode=work_revise` 走内核 |
| `POST .../director/proposals/:id/apply|reject` | 保留（迁移到统一仓） | 作品级确认 |
| `POST .../director/work/understand`（新增） | 新增 | 语义模型构建/增量补片 |
| `POST .../director/work/plan`（新增） | 新增 | 生成单元规划，返回 `unitPlan` |
| `GET .../director/work/model`（新增） | 新增 | 读取 `WorkModel`（含 coverage/openQuestions） |
| `POST .../director/work/impact`（新增） | 新增 | 影响分析 |
| `POST .../director/work/quality`（新增） | 新增 | 质检（只写 findings） |
| `GET .../director/work/plans`（新增） | 新增 | 方案列表与比较 |

兼容承诺：改造的两个旧路由**响应字段不删**，只追加 `workModelVersion/unitPlanVersion/impact` 等新字段，前端可渐进接入。

### 14.2 前端

- 作品导演面板：三段式"我理解的作品 / 制作计划（单元） / 需要你判断的问题"，无配置面板；
- 单元方案比较：横向卡片对比单元数/时长/合并点/风险；
- 镜头导演与检查：保持批 3 界面不变；
- 所有"AI 建议"按钮一律为"生成待确认提案"，不提供"直接应用建议"。

---

## 15. 与现有代码的接口映射

| 现有实现 | 本阶段动作 | 具体接口 |
| --- | --- | --- |
| `director/skill-registry.ts` | 复用（唯一路由） | `buildRegistry`、`candidatesForTask` |
| `director/dispatcher.ts` | 复用（唯一执行） | `planTask`、`runDirectorTask`、`onStepComplete` |
| `director/skill-audit.ts` | 复用 + 扩展任务类型枚举 | `DirectorAuditStore`、`recoverPendingTasks` |
| `director/skill-runtime.ts` | 复用 | `invokeSkill`、结果构造函数 |
| `director/model-profiles.ts` | 复用 + 新增 `resolveBudget()`（画像缺失时保守值） | `loadActiveModelProfiles`、`planGenerationUnits` |
| `director/local-proposal-store.ts` | 扩展 `scope/workPatch/unitPlanPatch/impact`；新增 `listProposalsByScope` | `savePendingProposal`、`claimProposalForApply` 等保持不变 |
| `director/local-shot-director.ts` | 复用，改为经内核调用（对外签名不变） | `proposeShotRevision`、`checkShotConsistency`、`applyShotRevision` |
| `director/shot-intent.ts` / `shot-boundary.ts` | 复用（作品级边界复用同一词表与校验思路） | `buildShotIntentBoundary`、`validateRevisionBoundary` |
| `director/skills/story-understanding.skill.ts` | 复用为"分片语义抽取"的一环 | `storyUnderstandingManifest`（输出 `segments`） |
| `server/l2/*` | 复用（只读 L1、写 L2 版本） | `loadL1Analysis`、`computeL1Fingerprint`、`saveL2Analysis`、`validateL2Analysis` |
| `server/reverse-director.ts` | **改造为适配器**：`extractDirectorUnderstandingGraph` → 内核 `work_understand`；`proposeDirectorAdaptation` → `work_revise`；`ReverseDirectorGraph` → 由 `WorkModel` 生成只读投影 | 保留导出与类型，内部改调用；`CROSS_WORK_CONTEXT_MISMATCH` 保留 |
| `server/reverse-review.ts` | 复用 | `runDirectorReview`、`ReviewReport`、`diffReviewSnapshot` |
| `server/reverse-lab.ts` | 复用 | `restoreReverseItemVersion`、`versions` |
| `server/skill-learning.ts` | 作品中不再选技（仅保留学习方法论） | 移除 `reverse-director.ts` 对 `selectSkillsForDirectorTask` 的调用 |
| `server/ai-channel.ts` | 复用，不改 | `callStudioTextAI` + 预算前置校验 |
| `server.ts` | 新增 4 条 work 路由，改造 2 条 | 见 14.1 |

---

## 16. 新增与复用清单

**新增（薄，全部围绕契约，不复制既有能力）**

| 文件 | 职责 |
| --- | --- |
| `server/director/director-kernel.ts` | `DirectorRequest → DirectorRunResult`，mode 分派、进度与状态合成 |
| `server/director/work-model.ts` | `WorkModel` 类型、确定性校验 `validateWorkModel`、版本与指纹读写 |
| `server/director/work-model-chunker.ts` | `ChunkPlan` 构造（预算/对白/镜界规则） |
| `server/director/skills/work-model-extract.skill.ts` | `executable:work-model-extract`（单分片抽取，返回片段而非全量） |
| `server/director/skills/work-model-merge.skill.ts` | `executable:work-model-merge`（跨片归并 + 冲突标注） |
| `server/director/skills/unit-planner.skill.ts` | `executable:unit-planner`（beat→`PlanSegmentInput`→`planGenerationUnits`→语义复核切点） |
| `server/director/skills/impact-analyzer.skill.ts` | `executable:impact-analyzer`（图遍历 + 语义分级） |
| `server/director/skills/quality-check.skill.ts` | `executable:quality-check`（产出 `ReviewFinding`） |
| `server/director/plan-store.ts` | `UnitPlan` 多版本读写与比较 |
| `src/components/WorkDirectorPanel.tsx`（或扩展现有作品导演组件） | 三段式展示 + 方案比较，无配置面板 |

**复用（不改）**：`skill-types`、`skill-registry`、`dispatcher`、`skill-runtime`、`skill-audit`、`shot-intent`、`shot-boundary`、`local-proposal-store`（仅扩展字段）、`local-shot-director`、`model-profiles` 的 `planGenerationUnits`、`l2/*`、`reverse-review`、`reverse-lab` 版本恢复。

**不新建**：第二套注册表、第二套调度器、第二套提案仓、第二套审计、第二套版本系统、独立剧情 AI、独立审片助手页面。

---

## 17. 分阶段实施与验收标准

### E1 语义底座（WorkModel + 分片）
- 交付：`work-model.ts`、`chunker`、extract/merge 技能、`GET .../work/model`。
- 确定性验收（新测试文件 `tools/director/run_work_model_tests.ts`）：
  1. 13 镜作品分片后每片 < 预算，且无镜头被切断；
  2. 含对白镜头不跨片；
  3. 归并后 `coverage` 覆盖全部 `shotId`，无孤儿引用；
  4. 对白逐字与 `analysis.json` 完全一致（diff = 0）；
  5. 人为去掉一片 → 状态 `PARTIAL` 且 `missingShotIds` 正确。
- 真实 AI 验收：同一副本连续两次构建，`beats` 数稳定（允许措辞差异），`provenance` 分类正确，`openQuestions` 有据可查。

### E2 规划与方案比较
- 交付：`unit-planner`、`plan-store`、`work/plan`、`work/plans`。
- 验收：单元全部可追溯（`sourceShotIds` 非空）；合并单元合计 ≤ `maxUnitSec`；拆分带 `splitFrom`；两版方案并列可比较；`analysis.json` 与提示词零变化（指纹断言）。

### E3 影响与质检
- 交付：`impact-analyzer`、`quality-check`、`work/impact`、`work/quality`。
- 验收：图遍历结果与人工标注的"应受影响集合"一致（用现有作品人工标注 3 组）；跨镜头冲突只出建议、不自动改；质检零写入（`review_findings.json` 之外的指纹不变）。

### E4 作品级改编统一
- 交付：`reverse-director.ts` 改为内核适配器；两套提案仓并轨（`scope` 上线，legacy 只读）。
- 验收：同一用户请求在改造前后产出等价补丁（字段级 diff 对比）；apply/reject/恢复行为与批 3 T06 一致；无第二条选技路径（grep 断言 `selectSkillsForDirectorTask` 不再被 `reverse-director.ts` 引用）。

### E5 真实创作验收（对应九条目标）
用 `rev_mxc6w832_tche` 的**新建只读副本**执行 W01–W07：

| 用例 | 目标 | 验收要点 |
| --- | --- | --- |
| W01 | 目标 1/3 | 完整剧情走向与 13 镜/5 单元映射正确，段落边界与人工核对一致 |
| W02 | 目标 2 | 人物卡与状态时间线可核对，推断项全部带标注，无"事实化"表述 |
| W03 | 目标 4 | 任务说明命中技能清单可解释（含依赖展开），审计可读 |
| W04 | 目标 5/6 | 规划产物按剧情节点与对白完整性切分，时长受画像约束，方案可比较 |
| W05 | 目标 7 | 改动一个单元 → 影响集合与人工标注一致，越权为 0 |
| W06 | 目标 8 | 质检能定位到具体镜头/字段并给证据，零写入 |
| W07 | 目标 9 | 用户反馈后方案修订为新版本，旧方案可回退，素材层不变 |

全阶段回归：`npm run lint`、`build`、`test:director`、`test:local-director`、`test:local-concurrency`、`test:local-recovery`、`test:boundary`、新增 `test:work-model`、`test:plan`、`test:impact`。

---

## 18. 数据安全与隔离（本阶段硬约束）

1. 正式作品 `rev_mxc6w832_tche` 全程只读；所有写入只发生在**新建副本**（标题带 `【整体导演·测试副本】`）。
2. 启动前后各算一次作品树指纹（`find -exec md5 | sort | md5`）与 `analysis.json` sha256，写入 `docs/evidence/stage4/`，作为"未改动"证明。
3. AI 分析数据落 `director/` 子目录（`work-model.json`、`unit-plans/`、`work-model.history/`），与 `analysis.json`、`snapshots/`、`review_findings.json` 互不覆盖。
4. 提案 ID 安全机制不削弱：服务端签发、CAS 申领、过期指纹校验、跨作品拒绝。
5. 拒绝/失败/检查/质检一律零写入。
6. 不删除任何历史版本、历史语义模型、历史方案或用户素材。

---

## 19. 风险与待评审确认项

| # | 风险/决策 | 建议 | 需要确认 |
| --- | --- | --- | --- |
| R1 | 语义模型抽取成本随镜头数线性增长 | 增量抽取（只补 `missingShotIds`）+ 分片并发 2 | 是否接受首次全量构建耗时（预计 5 镜≈3–5 次调用） |
| R2 | 通道 64KB 解码边界（外部故障，批 3 已证） | 预算 12KB + 同通道重试，不改网关 | 是否接受"偶发需重试"而非根治 |
| R3 | 两套提案仓并轨存在迁移风险 | `scope` 缺省 `shot` 向后兼容，legacy 只读 | 是否允许一次性读取适配（不迁文件） |
| R4 | `ReverseDirectorGraph` 与 `WorkModel` 双模型并存期 | 以 WorkModel 为准，Graph 作为投影视图只读 | 是否允许改造旧路由响应（保留字段、只追加） |
| R5 | 模型时长画像未知 | 保守 10s + `profile_unknown` 标注 | 是否允许先不实测时长能力 |
| R6 | "质检"与"审片"命名冲突 | 质检 = 只读 quality_check；不新建审片页面 | 确认不与 `reverse-review` 现有业务重复 |
| R7 | 作品级提案串行写入影响体验 | 同一作品同一时刻一个 work-applying | 是否接受排队等待 |

---

## 20. 术语

- **素材层**：L1 原片镜头（13 镜）与 `analysis.json` 中的 CLIP/提示词，只读。
- **语义层**：`WorkModel`，结构化剧情/人物/状态/连续性，带 provenance。
- **规划层**：`UnitPlan`，可合并拆分的生成单元方案，可多版本比较。
- **单元（unit）**：一次生成任务的时间/内容单位，必须追溯到原片镜头与 beat。
- **内核（Kernel）**：三个入口共用的编排层，不含创作算法。
- **provenance**：结论来源类型（deterministic / observed_fact / ai_inferred / human_confirmed / human_edited）。

---

**本轮到此停止。** 未获架构评审确认前，不进入任何代码实施。
