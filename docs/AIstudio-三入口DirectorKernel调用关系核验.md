# AIstudio 三入口 · DirectorKernel 调用关系核验与差距清单

> ⚠️ 本文是改造前的基线核验（结论：三入口未共用内核）。改造已落地，最新状态见 `AIstudio-DirectorKernel统一接入与反推接通报告.md`：反推入口已接通，AI 导演/工作台仍为 BLOCKED 并登记缺口。

> 核验方式：直接读源码（`src/App.tsx` / `src/api.ts` / `src/components/*` / `server.ts` / `server/*.ts` / `server/director/**`）逐层追到实际执行位置，**不以文件命名或架构文档推断**。本轮未修改任何文件。
>
> 核验时间：2026-12-11

---

## 0. 结论先行

| 事实 | 结论 |
|---|---|
| 三个入口是否共用一个 DirectorKernel | **否**。目前只有「爆款反推」的两个局部镜头任务（`shot_revision` / `shot_check`）真正走 `runDirectorTask`（dispatcher + registry + audit） |
| AI 导演入口 | 完全绕开内核，`guided-director.ts` 直接调 `callStudioTextAI`，5 处调用点 |
| 专业工作台 | 完全绕开内核，`server.ts` 与 `shot-production.ts` 直接调 AI 通道，7 处调用点 |
| 爆款反推 | 局部镜头导演走内核；「原作品理解图谱」与「L2 剧情理解」各自直连 AI 通道，是两套独立语义实现 |
| E1-A 确定性抽取 / E1-B 分片理解 | **没有任何生产入口**。只存在于 `server/director/work-model-*.ts` 与 `tools/director/run_e1*.ts`，外加一个已注册但无人调度的 `work-model-extract` 技能 |
| 全局判定 | **PARTIAL（局部共用）**，且核心语义链（WorkModel）为 **FAIL（无入口）**。不能报全系统 PASS |

一句话：「三个入口都是同一个 AI」目前只成立在**通道层**（都最终落到 `server/ai-channel.ts`）；不成立在**导演核心层**。

---

## 1. 三个入口的真实调用关系

### 1.1 AI 导演（`topTab === 'guided'`）

```
AI 导演按钮                      src/App.tsx:744-758（setTopTab('guided')，三入口按钮区 744-786）
  └─ GuidedDirectorView          src/App.tsx:2005（挂载点）
       ├─ apiGuidedIdea          src/components/GuidedDirectorView.tsx:610
       ├─ apiGuidedPreferStory   :675
       ├─ apiGuidedRefineStories :691
       ├─ apiGuidedSelectStory   :723
       ├─ apiGuidedReviseScript  :763
       └─ apiGuidedExtractAssets / apiGuidedConfirmScript（同文件 import，行 47-53）
            ↓  HTTP
POST /api/guided/idea|prefer-story|refine-stories|select-story|revise-script|confirm-script|extract-assets|generate-asset-image
                               server.ts:4106-4290
  └─ guided-director.ts
       ├─ runGuidedIdeaStage         guided-director.ts（→ callStudioTextAI :1013）
       ├─ runGuidedSelectStory       （→ callStudioTextAI :1229, :1259 自动修 lint）
       ├─ runGuidedReviseScript      （→ callStudioTextAI :1764）
       └─ runGuidedExtractAssets / runGuidedGenerateAssetImage（→ :2049 / callStudioImageAI）
```

- **后端 API**：`/api/guided/*`（`server.ts:4106-4290`）
- **DirectorKernel 调用位置**：**无**。`guided-director.ts` 未 import `server/director/*`（已 grep 验证为空）
- **WorkModel 生成/读取**：**无**
- **Skills 注册表与调度器**：**未使用**（不 import `skill-registry` / `dispatcher`）
- **AI 通道**：`callStudioTextAI` / `callStudioImageAI`（`server/ai-channel.ts`），直连
- **作品上下文**：剧项目目录 `activeRoot/<project>/`（`server.ts:229` `activeRoot`、`server/templates.ts:112` `PROJECT_DIRS`）
- **持久化**：项目文件（剧本 `.md`、资产表等）+ `loadGuidedProjectState(activeRoot, project)`

### 1.2 专业工作台（`topTab === 'workbench'`，S1–S8）

```
专业工作台按钮                   src/App.tsx:759-772
  └─ S1–S8 各步骤组件（AssetWorkbench / ShotProduction / FinalCut 等）
       ├─ apiGetProjectState / apiAutosaveFile / apiSaveVersion
       ├─ apiStageBrainstorm / apiInlineRewrite / apiAiFixLint（src/api.ts:204-253）
       └─ apiGenerateStoryboard / apiGeneratePromptPack / apiGetShotProduction（src/api.ts:2443+）
            ↓  HTTP
/api/projects/:name/ai-assist        server.ts:2511  → callStudioTextAI :2532, :2546
/api/projects/:name/stage-brainstorm server.ts:2872  → callStudioTextAI :2799
/api/projects/:name/inline-rewrite   server.ts:2881  → callStudioTextAI :2923
/api/projects/:name/ai-fix-lint      server.ts:2950  → callStudioTextAI :3044
/api/projects/:name/auto-fill-pitch  server.ts:2161  → callStudioTextAI :2201
/api/projects/:name/storyboard/generate server.ts:4355 → shot-production.ts:780（AI 调用 :848）
/api/projects/:name/prompt-pack/generate server.ts:4461 → shot-production.ts:1003
```

- **后端 API**：`/api/projects/:name/*`（上列 7 条）
- **DirectorKernel 调用位置**：**无**。`server.ts` 与 `shot-production.ts` 均不 import `server/director/*`
- **WorkModel 生成/读取**：**无**
- **Skills 注册表与调度器**：**未使用**（`registerBuiltinExecutableSkills()` 只在 `server.ts:4707` 启动时注册，但工作台没有任何任务构造/调度）
- **AI 通道**：直连 `callStudioTextAI` / `callStudioImageAI`
- **作品上下文**：剧项目目录，`/api/projects/:name/state` 读写项目状态
- **持久化**：项目目录文件 + 镜头生产元数据（`shot-production.ts`）

### 1.3 爆款反推（`topTab === 'reverse'`）

```
爆款反推按钮                     src/App.tsx:773-786
  └─ ReverseLabView             src/App.tsx:2030（挂载点）
       ├─ apiGetReverseLab / apiAnalyzeReverseVideo / apiGeneratePublishKit …
       ├─ ReverseDirectorPanel           ReverseLabView.tsx:2686
       │    ├─ apiGetDirectorWorkspace  ReverseDirectorPanel.tsx:83
       │    └─ apiExtractDirectorGraph  :121
       └─ LocalShotDirector             ReverseLabView.tsx:3842 / :3894（两处挂载分支）
            ↓  HTTP
/api/reverse-lab/items/:id/director/local/propose|check|apply   server.ts:3908/3923/3939
  └─ local-shot-director.ts
       └─ runDirectorTask（taskType=shot_revision :215 / shot_check :412）   ← 唯一真实内核入口
            ├─ dispatcher.ts:132 runDirectorTask
            ├─ skill-registry.ts:116 buildRegistry（内置可执行 + 文件技能）
            ├─ skill-runtime.ts:151 invokeSkill
            └─ skill-audit.ts DirectorAuditStore → <lab>/_director_audit/<itemId>/task-<taskId>.json

/api/reverse-lab/items/:id/director/extract-graph  server.ts:3972
  └─ reverse-director.ts（callStudioTextAI :528 / :1046）   ← 独立语义实现，不经内核

POST /api/l2/analyses/:sourceVideoId   server.ts:3320
  └─ server/l2/l2-engine.ts:303 callStudioTextAI        ← 第三套剧情理解，独立于内核
     前端仅 L2StoryView（debug 挂载 App.tsx:2046，?debug_l2=1）
```

- **后端 API**：`/api/reverse-lab/*`（含 local propose/check/apply、workspace、extract-graph、director-review）+ `/api/l2/*`
- **DirectorKernel 调用位置**：**仅 `local-shot-director.ts:215 / :412`**，覆盖 2 个 taskType
- **WorkModel 生成/读取**：**无**（`directorGraph` 是另一套「原作品理解图谱」，字段与 WorkModel 无关）
- **Skills 注册表与调度器**：**使用**（`buildRegistry(activeRoot)` + `planTask` + `invokeSkill`，按 manifest tags 匹配）
- **AI 通道**：技能内部经 `callStudioTextAI`（如 `shot-revision.skill.ts`），另有 `reverse-director.ts`、`l2-engine.ts` 直连
- **作品上下文**：`activeRoot/.director_reverse_lab/<itemId>/`（`analysis.json`、`versions`、快照）
- **持久化**：作品 JSON + 版本快照；审计 `<lab>/_director_audit/<itemId>/task-*.json`

---

## 2. 统一引擎边界（8 项逐条判定）

| 能力 | AI 导演 | 专业工作台 | 爆款反推 | 总判定 |
|---|---|---|---|---|
| 作品确定性抽取（E1-A） | FAIL（无实现） | FAIL（无实现） | FAIL（`analysis.json` 由外部解析器产出，非内核抽取） | **FAIL** |
| E1-B 分片计划 | FAIL | FAIL | FAIL | **FAIL**（仅工具脚本有，无入口） |
| 真实请求字节预算（12,288） | FAIL（无预算门） | FAIL（无预算门） | FAIL（局部导演调用无预算门） | **FAIL**（能力存在但只服务测试脚本） |
| 分片 AI 理解 | FAIL | FAIL | FAIL | **FAIL** |
| 跨片归并（E1-C） | — | — | — | **BLOCKED**（未实现） |
| WorkModel 统一 | FAIL | FAIL | FAIL | **FAIL**（无生成、无持久化、无读取 API） |
| Skills 调度统一 | FAIL（直连） | FAIL（直连） | **PASS**（dispatcher + registry + audit） | **PARTIAL** |
| AI 模型调用统一 | PASS（ai-channel） | PASS（ai-channel） | PASS（ai-channel，另有直连但同通道） | **PASS** |

入口级总评：

- AI 导演：**FAIL**（存在独立 AI 语义实现，绕过统一内核）
- 专业工作台：**FAIL**（同上，且完全没有内核依赖）
- 爆款反推：**PARTIAL**（局部导演 PASS；图谱/L2 两套独立语义实现）
- E1-B 能力：**FAIL（无入口）**——不是"只接了 AI 导演"，而是"三个入口都没接"

---

## 3. 差距清单

| # | 差距 | 证据 | 影响 | 严重度 |
|---|---|---|---|---|
| G1 | `guided-director.ts` 5 处直连 `callStudioTextAI`，无内核 | `guided-director.ts:1013/1229/1259/1764/2049` | AI 导演是独立引擎 | P0 |
| G2 | 工作台 7 处直连 AI 通道 | `server.ts:2201/2532/2546/2799/2923/3044`、`shot-production.ts:848` | 工作台是独立引擎 | P0 |
| G3 | WorkModel 无任何生产调用方 | `grep workModel server src` 仅命中 `server/director/work-model-*` 与测试脚本 | E1-B 成果无法被产品使用 | P0 |
| G4 | `work-model-extract` 已注册但无任务能匹配 | `register-builtin.ts:23`；现有 taskType 仅 `shot_revision`/`shot_check`（`local-shot-director.ts:219/416`） | 技能空转 | P0 |
| G5 | 反推入口存在两套语义实现：`reverse-director.ts`（图谱）与 `l2-engine.ts`（L2） | `reverse-director.ts:528/1046`、`l2-engine.ts:303` | 同一作品三种理解口径 | P1 |
| G6 | 预算门只覆盖 E1-B 脚本；其他 AI 调用不分片不计量 | `server/director/work-model-extract.ts` 唯一实现 | 大请求仍可能触发网关截断（已实测 64KB 解码失败） | P1 |
| G7 | 作品上下文两套：项目目录 vs 反推库 | `activeRoot/<project>` vs `activeRoot/.director_reverse_lab/<itemId>` | 内核必须显式区分 scope，否则跨作品串数据 | P0（设计约束） |
| G8 | 无 WorkModel 持久化位置与读取 API | 无 `work_model` 目录、无路由 | E1-C/D 无落点 | P1 |

---

## 4. 最小调整方案（本轮只设计，不实施）

### 4.1 新增唯一入口：`server/director/kernel.ts`

```ts
export type WorkMode = 'guided' | 'workbench' | 'reverse';
export type WorkSubject =
  | { kind: 'project'; name: string }          // 专业工作台 / AI 导演
  | { kind: 'reverseItem'; id: string };       // 爆款反推

export interface WorkContext {
  mode: WorkMode;
  activeRoot: string;
  subject: WorkSubject;
  /** 审计归属键：project 用项目名，reverse 用 itemId */
  auditKey: string;
  /** 业务参数：只影响任务意图与角色，不改变内核行为 */
  objective: string;
  roleHint?: string;
  params?: Record<string, unknown>;
}

export interface DirectorKernel {
  ensureFacts(ctx: WorkContext): Promise<{ factsRef: string; sourceKind: 'reverseItem' | 'project' }>;
  extractWorkModel(ctx: WorkContext, opts?: { resume?: boolean }): Promise<{ ledgerRef: string }>;
  readWorkModel(ctx: WorkContext): Promise<WorkModelRef | null>;
  runTask(task: DirectorTask): Promise<DirectorRunOutput>;   // 复用 dispatcher
}
```

内核**独占**：分片计划、预算门、真实调用、逐片账本、Skills 注册表与调度、审计落盘、WorkModel 位置约定。
适配层**只做**：业务参数映射、界面状态、结果展示。

### 4.2 三步落地（顺序固定，不并行）

1. **抽入口（不改 UI）**：把 `runWorkModelExtract` 的调用从 `tools/director/run_e1b.ts` 移入 `kernel.extractWorkModel`，工具脚本改为调用内核；`work-model-extract.skill.ts` 的 handler 也只调内核，删除重复装配。
2. **接反推（唯一可完整落地）**：反推适配层以 `subject={kind:'reverseItem'}` 调内核；`reverse-director.ts` 的图谱与 `l2-engine.ts` 的 L2 改为**内核的下游消费者**（读 WorkModel，不再自建一套理解），或明确标注为遗留只读并在文档中降级。
3. **接项目类入口（受输入源阻塞）**：AI 导演/工作台的 `subject={kind:'project'}`，但确定性事实源（剧本 S2、分镜 S5、镜头表）尚无 E1-A 适配器。在适配器完成前，内核必须返回 `SOURCE_UNAVAILABLE`，**禁止用 reverse 的 `analysis.json` 冒充项目事实**。

### 4.3 明确「不统一」的边界（避免过度合并）

- 剧本创作、创意对话、文案改写属于**业务写作能力**，继续留在 `guided-director.ts` / `server.ts`，不进内核。
- 内核只管：确定性事实抽取 → 分片理解 → 归并 → WorkModel → 导演技能调度。
- 判断标准：需要「镜头/人物/连续性/作品事实」的能力进内核；纯文本创作不进。

### 4.4 上下文隔离硬约束

- `WorkContext.subject` 一经构造不得改写；内核每次调用必须校验 `auditKey` 与 subject 一致，跨作品直接拒绝（复用 `skill-audit.ts:58-62` `assertIsolation` 的隔离断言模式）。
- 项目类与反推类**不得共用同一个 WorkModel 目录**：反推 `<lab>/<itemId>/work_model/`，项目 `<project>/.director/work_model/`。
- 三个入口不得互相调用对方路由（禁止"页面当入口中转站"）。

---

## 5. 本轮改动声明

- 未修改任何源码、路由、UI、模型配置。
- 未触发任何真实 AI 调用。
- 未写入 `rev_mxhfdaal_r091` 或正式作品目录。
- 本轮仅新增本文档 1 份；`git status --short` 仍为上轮遗留同一批 19 项（`M server.ts` / `M src/App.tsx` / `?? server/director/` 等），本轮未新增/未修改任何源码。
