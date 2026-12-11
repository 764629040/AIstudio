# AIstudio 阶段 2：L2 剧情段落理解层 — 交付报告

> 范围：本阶段只交付独立的 L2 剧情段落理解层。未实施 L3/L4/L5，未让 L1/L2 接管现有正式视频生成流程，未改动既有解析、AI 多模态分析、历史 CLIP、`analysis.json`、`review_findings.json` 与正式作品。

## 1. 代码实现

### 1.1 新增 / 修改文件

**后端新增（`server/l2/`）**
- `l1-types.ts`：L1 记录只读类型镜像（切点、镜头、探针、L1 记录）。
- `l2-schema.ts`：`StorySegment` / `StoryRelation` / `L2ModelInfo` / `L2AnalysisRecord` 类型，枚举（复核状态、8 类段落关系），以及确定性校验 `validateL2Analysis`。
- `l1-reader.ts`：加载 L1 记录、计算 L1 数据指纹（canonical JSON 的 sha256）、推导项目根。
- `l2-store.ts`：独立目录版本化落盘、索引、作品隔离、过期判定、旧版读取、重启恢复、原子写（tmp+rename）、安全 ID 校验。
- `l2-engine.ts`：读 L1 → 读可选既有 `analysis.json` 事实（只读）→ `callStudioTextAI` 归纳 → 归一化 → 确定性校验 → 存指纹 → 落盘。
- `l2-evaluate.ts`：边界 P/R/F1、时间偏差、段落–镜头关联 F1、关系类型匹配、虚构段落/非法引用计数。

**后端修改**
- `server.ts`：挂载 5 条 `/api/l2/...` 路由（视频清单、L1 镜头、分析列表、单条分析、重新分析）；导入 L2 读取/指纹/引擎模块。

**前端新增 / 修改**
- `src/components/L2StoryView.tsx`（新增）：独立最小可用查看界面。
- `src/api.ts`：L2 类型与 5 个 API 封装。
- `src/App.tsx`：新增「剧情段落」导航页签与组件挂载。

**测试 / 工具（`tools/l2/`）**
- `testset/annotations.json`：7 条真实视频人工标注（独立于 AI 结果）。
- `run_l2_pipeline.ts`：批量跑引擎 → 落盘 → 评估。
- `recompute_accuracy.ts`：离线复算（复用已落盘记录，不再调用 AI）。
- `isolation_test.ts`：隔离 / 版本 / 过期 / 重启恢复 / 路径安全 确定性测试。

### 1.2 L2 数据模型

- **StorySegment**：segmentId、sourceVideoId、title、summary、startTime/endTime/duration、relatedShotIds、mainCharacters、locations、keyActions、dialogueSummary、emotionalState、dramaticFunction、entryCondition、exitCondition、transitionToNext、evidence（shotIds/timeRanges/notes）、confidence、reviewStatus、version、createdAt/updatedAt。
- **StoryRelation**：relationId、sourceSegmentId、targetSegmentId、relationType（causal / emotional_continuity / temporal_continuity / location_transition / contrast / escalation / reversal / unknown）、explanation、evidence、confidence。
- **L2AnalysisRecord**：analysisId、sourceVideoId、l1Fingerprint、l1SnapshotVersion、segments、relations、overallStorySummary、unresolvedQuestions、warnings、modelInfo、createdAt、version；加载时回填 `stale`。

### 1.3 AI 剧情理解流程

1. 按时间顺序读取指定 `sourceVideoId` 的 L1 镜头（时间区间、转场类型、检测置信度、复核状态）；L1 切点仅作时间结构证据，不作为剧情变化依据。
2. 读取同目录既有 `analysis.json` 的镜头对白/画面（只读，CLIP 口径与 L1 划分不同，仅作内容证据）；读不到则标记未知。
3. 先整体理解（主旨、人物关系、起始状态、核心矛盾、关键变化、结局、首尾作用），再按剧情意义分段（叙事目标/人物关系/冲突/信息揭示/关键决定/行动阶段/情绪状态变化），不强制固定段落数。
4. 段落与镜头关联：只允许引用真实存在、同作品的 shotId；段落时间须与关联镜头有合理交集；长镜头多阶段可经 evidence.timeRanges 标注。
5. 段落关系分析；证据不足用 `unknown`，不臆造因果/反转/升级。
6. 后端确定性校验：JSON 结构、ID 唯一、sourceVideoId 一致、shotId 真实且不跨作品、时间合法且不超总长、duration 与起止一致、段落与镜头有交集、关系引用真实段落、置信度 ∈ [0,1]、复核状态合法。校验失败直接抛错，不静默修补。

### 1.4 持久化与版本管理

- L2 独立存储：`<反推库根>/l2_store/<sourceVideoId>/<analysisId>.json` + `index.json`，与 `analysis.json`、`review_findings.json` 平级互不覆盖。
- 每次分析独立版本记录，旧版保留可读；`version` 按历史数递增。
- 记录保存 L1 canonical JSON 指纹；加载时比对指纹，L1 变更则回填 `stale: true`（过期），旧版本不被覆盖。
- 原子写；保存失败不产生半成品；不同 `sourceVideoId` 完全隔离；服务重启后从磁盘恢复。
- 未引入 Firestore / GCS 等云端依赖，未改变正式剧库路径。

### 1.5 L1 / L2 关联方式

L2 只引用 L1 的 shotId 与时间区间，不修改 L1 的 shotId、原始时间范围、切点检测结果，不为适配 L2 合并/删除 L1 镜头；`linkedClipIds` 未回填历史 CLIP；L2 段落不映射为视频生成任务。

### 1.6 UI 实现

- 左侧视频清单（时长、镜头数、整体摘要、过期标记）；右侧段落详情（整体剧情、段落标题/摘要/时间、人物/场景/动作/对白/情绪/作用/进出状态/衔接、关联镜头时间区间与转场、置信度）。
- 段落可展开查看关联原始镜头；段落关系以中文标签展示；待确认问题与提示单列；历史版本下拉切换；过期结果有标记。
- 不展示 shotId、JSON、算法阈值；无生成按钮；未重构 ReverseLabView。

## 2. 自动化校验

| 项目 | 结果 |
| --- | --- |
| 类型检查 `npx tsc --noEmit` | PASS，退出码 0 |
| 生产构建 `npx vite build` | PASS（仅既有 chunk 体积告警，非错误） |
| 数据结构校验 | PASS：`validateL2Analysis` 覆盖 ID 唯一、引用真实/同作品、时间合法、交集、关系引用、置信度与状态合法 |
| 时间轴完整性 | PASS：起止 ∈ [0, 总长]、endTime>startTime、duration 与起止一致、端点贴近 0/总长自动对齐 |
| 作品隔离 | PASS：隔离测试 8/8；正式作品目录无 L2 数据 |
| 版本保留 / 旧版可读 | PASS：历史版本不被覆盖、v1 可读取、最新版正确 |
| 过期识别 | PASS：L1 指纹变更后旧 L2 判为 stale |
| 重启恢复 | PASS：隔离测试验证磁盘恢复；后端重启后浏览器实测从磁盘列出 L2 记录 |
| 路径安全 | PASS：非法 `sourceVideoId`（路径穿越）被拒绝 |

确定性测试结果：`8/8 通过`（`tools/l2/isolation_test.ts`）。

## 3. 真实媒体验证

### 3.1 样本清单与人工标注

复用阶段 1 已有真实视频（未修改原视频与历史作品），共 7 条：

| sourceVideoId | 时长(s) | L1 镜头 | 标注段落 | 覆盖场景 |
| --- | --- | --- | --- | --- |
| rev_mxc | 32.667 | 14 | 4 段（contrast/escalation/reversal） | 多镜头完整剧情、冲突升级与反转 |
| yn_fd3 | 10.125 | 5 | 3 段（temporal_continuity/location_transition） | 多镜头构成段落、多场景连续叙事 |
| yn_087 | 15.083 | 5 | 1 段（争议点单列，不计统计） | 同场景节庆群舞 |
| bvdv | 10.042 | 4 | 2 段（location_transition） | 场景变化连续叙事 |
| longtake_a | 10.042 | 1 | 1 段 | 单长镜头 |
| longtake_b | 15.042 | 1 | 1 段 | 单长镜头 |
| longtake_c | 10.042 | 1 | 1 段 | 单长镜头 |

人工标注独立于 AI 结果；争议边界（yn_087 的 7.83/11.25）单列，不计入通过样本。

### 3.2 总体指标（`tools/l2/output/accuracy.json`）

| 指标 | 数值 |
| --- | --- |
| 标注边界数 | 6 |
| 边界 TP / FN / FP | 0 / 6 / 4 |
| 边界 Precision / Recall / F1 | 0 / 0 / 0 |
| 平均边界时间偏差 | 无匹配边界，无法计算（null） |
| 平均段落–镜头关联 F1 | 0.8331 |
| 关系类型准确率 | 0（GT 3 条，关系端点对齐 3 条，类型匹配 0） |
| 虚构段落 | 0 |
| 非法镜头引用 | 0 |

分视频：

| 视频 | 边界 TP/FN/FP | 关联 F1 | 关系准确率 | 虚构/非法 |
| --- | --- | --- | --- | --- |
| rev_mxc | 0/3/4 | 0.6732 | 0/3 | 0/0 |
| yn_fd3 | 0/2/0 | 0.4921 | 0/2 | 0/0 |
| yn_087 | 0/0/0 | 1.0000 | —（无 GT 关系） | 0/0 |
| bvdv | 0/1/0 | 0.6667 | 0/1 | 0/0 |
| longtake_a | 0/0/0 | 1.0000 | — | 0/0 |
| longtake_b | 0/0/0 | 1.0000 | — | 0/0 |
| longtake_c | 0/0/0 | 1.0000 | — | 0/0 |

### 3.3 误判 / 漏判 / 争议案例

- **证据缺口（主因）**：yn_fd3 / yn_087 / bvdv / longtake_a/b/c 在反推库无对应既有视觉分析，模型仅有 L1 时间线，无画面与对白证据，按规则保守归为单段并把未知项写入 `unresolvedQuestions`。这是语料/证据受限，不是模型凭空补全。
- **rev_mxc 分段偏差**：模型产出 5 段，边界（6.93/15.87/24.57/25.50）与标注（4.30/11.50/20.867）在 0.6s 容差内无匹配；关系类型被判为时间连续/情绪连续，未命中标注的对照/升级/反转。
- **关系判定偏弱**：模型倾向给出 `temporal_continuity` 等保守类型，缺少对照、升级、反转的判定证据。
- **上游网关不稳定**：本地 codebuddy 网关（外部工具，非本项目代码）偶发 CLI stdout 在 64KB 边界被截断（utf-8 解码错误）或返回不可解析结构；同一视频多次运行结果不稳定。引擎内仅做一次有界重试，失败按 BLOCKED 记录，不伪造成功。
- **争议样本**：yn_087 标注争议点已单列，未计入边界统计。

### 3.4 证据充分性说明

- 有既有对白/画面证据的 rev_mxc，模型能给出人物、对白概述、情绪与剧情作用，并产出段落与关系；缺证据的视频严格标未知。
- 当前可用文本模型对叙事阶段划分与关系类型的判断能力有限；边界与关系量化指标未达标。

## 4. 真实 GUI 验收

- **新构建实例**：已重启后端实例（`PORT=4000 npx tsx server.ts`），访问地址 `http://localhost:4000/`。
- **真实浏览器操作**（内置浏览器，非代码路径核验）：
  - 进入「剧情段落」页签，左侧列出 7 条视频、时长、镜头数与整体摘要。
  - 打开 rev_mxc：展示 5 个段落的标题、摘要、时间范围与「自动判断」状态；整体剧情、段落关系（中文标签：时间连续/剧情对照/情绪连续）、待确认问题、提示均正常。
  - 展开段落 1：展示人物、场景、核心动作、对白概述、情绪、剧情作用、进入/离开状态、衔接，以及关联镜头的时间区间与转场类型；不暴露 shotId；显示置信度 90%。
  - 历史版本下拉：构造双版本样例核验，可在「第 1 版 / 第 2 版」间切换，旧版摘要正确回读；演示数据已清理。
  - 界面无生成按钮；未接入现有生成流程。
- **未直接目视项**：当前无 stale 记录，过期红标未在界面直接展示；后端过期判定已由隔离测试验证（指纹不一致 → stale）。

## 5. 数据保护核验

### 5.1 受保护文件哈希（前后比对一致）

反推库内正式作品与素材（基线 sha256，复核后无变化）：

- `rev_mxc6w832_tche/2026-11-25_ATing微电影_当时的我意气风发听不见劝阻， 命运真是待我不薄，错过也是命运_7712040941637859688.mp4`：`d0bdff74…f9c2a8a`
- `rev_mxc6w832_tche/analysis.json`：`153b6278…367f9c6`
- `rev_mxc6w832_tche/review_findings.json`：`d1f0525f…f3b9c7c6`
- `rui_jiaqian_7716087347271933311/analysis.json`：`1657ec55…503a212`
- `rui_jiaqian_7716087347271933311/review_findings.json`：`c0f7eedc…f66a561`

### 5.2 未改动项复核

- L1 原始产物（`tools/l1/output/`）：哈希前后一致，未改检测算法、shotId 与时间区间。
- `analysis.json` / `review_findings.json`：哈希未变；历史 CLIP 未被重命名或回填 `linkedClipIds`。
- 历史生成任务、时长限制、正式剧库路径：未改动。
- L2 独立存储位置：`<反推库根>/l2_store/`，正式作品目录（含 rui_jiaqian）无 L2 写入；L2 未覆盖任何历史分析记录。
- 未删除正式作品与素材，未修改原视频，未执行 git reset/clean/commit/push，未升级全局 Python 环境，未引入不必要新依赖。

## 6. 最终结论

| 维度 | 结论 | 说明 |
| --- | --- | --- |
| 代码实现 | **PASS** | 数据模型、确定性校验、引擎、版本/持久化、隔离、前端查看界面落地；tsc/build 绿 |
| 自动化校验 | **PASS** | 类型检查/构建通过；隔离/版本/过期/重启恢复/路径安全 8/8；结构与时间轴校验通过 |
| 真实媒体 | **BLOCKED** | 边界 F1=0、关系类型准确率=0；受证据缺口与上游网关不稳定、可用模型分段/关系能力限制；关联 F1 0.8331、无虚构段落、无非法引用。量化验收未达标，需后续补齐画面/对白证据与更强模型后复测 |
| 真实 GUI | **PASS**（过期标记子项由测试覆盖） | 真实浏览器完成清单、段落详情、镜头关联、关系、历史版本切换核验；过期红标未目视，后端判定由隔离测试保证 |
| 数据保护 | **PASS** | 受保护文件与 L1 哈希前后一致；L2 独立目录存储，正式作品/历史 CLIP/生成任务未改动 |

### 剩余问题（移交下一阶段前）

1. 缺既有视觉分析的视频无画面/对白证据，L2 只能保守标未知；需在后续阶段补齐抽帧/多模态证据接入（属 L3 范围，本阶段未实施）。
2. 可用模型的叙事分段与关系类型判定能力不足，边界/关系指标待更强模型复测。
3. 外部本地网关长输出截断/结构不稳定，需网关侧修复；引擎当前仅有限重试并如实标 BLOCKED。
4. 未实施 L3 对白与连续表演层、L4 生成任务规划、L5 版本管理；L2 段落未映射生成任务。
