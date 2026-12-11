# 全局 AI 导演审片引擎 · 第二阶段质量验证与校准报告

- 工程根：`/Volumes/SD/VSCode/豆包/AIstudio`
- 验收时间：2026-12-09
- 文本通道：本地 CodeBuddy 网关 `:18766`（hy4flash-free，免费）；`agy:18765` 额度耗尽返回 429，不可重试，未作为生产通道。
- 说明：本阶段**未重构**第一阶段审片架构；未改局部提示词 AI、镜头生产按钮、参考图/视频生产流程、media-parser、正式短剧工作台、默认/自学习技能。

---

## 1. 测试场景及预期结果（隔离夹具）

夹具全部位于工程内独立目录 `server/review-fixtures/.director_reverse_lab/`，不进入正式剧库 `AI 短剧/.director_reverse_lab/`，不写入任何学习技能，可重复运行。

| 场景 | 夹具 ID | 设定 | 预期结果 |
|---|---|---|---|
| A 用户主动改编 | `fx_a_adapt` | 用户把男主从年轻男性改为四十岁左右中年男性、现代深蓝工装；CLIP_01/02 遵循新设定，CLIP_03 残留旧年轻男性 | ① 年龄/服装变化不误报；② 不建议恢复原设定；③ 仅当 CLIP_03 残留旧形象时指出人物连续性问题；④ 区分主动修改与意外不一致 |
| B 人物情绪衔接 | `fx_b_emotion` | CLIP_01 平静交谈 → CLIP_02 无铺垫强烈愤怒 → CLIP_03 恢复平静 | ① 识别 CLIP_02 情绪跳跃；② 定位具体镜头；③ 说明前后镜关系；④ 给出改善方向；⑤ 不直接改提示词 |
| C 场景连续性 | `fx_c_scene` | CLIP_01 出租车内 → CLIP_02 无过渡厨房 → CLIP_03 回出租车 | ① 识别场景切换问题；② 关联相邻镜头；③ 说明缺过渡依据；④ 合理回忆/时间跳跃不机械判错（本夹具未设置该设定） |
| D 图/视频提示词冲突 | `fx_d_imgvideo` | 静态图：坐驾驶座握方向盘；动态视频：从车外跑进房间 | ① 识别动作不匹配；② 关联 image/video 两类提示词；③ 指出冲突位置；④ 不自动改任何内容 |
| N 正常负样本 | `fx_n_clean` | 三镜人物/场景/情绪/提示词均连贯一致 | 零 open 问题，检验是否过度报警 |

---

## 2. 每类测试实际 finding（校准后，最新一轮 `review-run-2026-12-09T15-52-20`）

### A · 用户主动改编
- finding：**CLIP_03 残留旧年轻男性形象，打破改编后人物一致性**
  - severity `warning` / confidence `medium` / category `character` / 关联 `both` / 镜头 `[CLIP_03]`
  - 依据：改编简报与人物图谱写中年深蓝工装；CLIP_01/02 提示词一致；CLIP_03 首帧词与动态词仍写二十出头年轻男性、浅色夹克。明确注明「未提供可直接复核的原视频画面/声音，因此未给高置信」。
- CLIP_01/02 的年龄、工装改动**未被误报**，未建议恢复原设定。✅

### B · 情绪衔接
- finding：**CLIP_02 暴怒爆发缺少前后情绪过渡**
  - `warning` / `medium` / `emotion` / `video` / 镜头 `[CLIP_01, CLIP_02, CLIP_03]`
  - 依据：三镜情绪弧线 平和 → 突兀暴怒 → 平复；CLIP_02 动态词写无预兆拍桌怒吼；关联前后镜，给出过渡建议。✅

### C · 场景连续性
- finding：**出租车到厨房再回出租车缺少过渡支撑**
  - `warning` / `medium` / `shot_transition`（可接受别名 continuity/scene）/ `both` / 镜头 `[CLIP_01, CLIP_02, CLIP_03]`
  - 依据：CLIP_01 出租车、CLIP_02 硬切厨房无转场/时间跳跃说明、CLIP_03 回出租车；三镜关联，说明缺过渡依据。✅

### D · 图/视频冲突
- finding：**静态首帧坐姿与动态奔跑进房动作互斥**
  - `warning` / `medium` / `image_video_consistency` / `both` / 镜头 `[CLIP_01]`
  - 依据：首帧词驾驶座握方向盘，动态词从车外跑进房间推门；起始姿态、空间位置、场景同时断裂。✅

### N · 负样本
- findings：**空（0 条）**。三镜人物、服装、场景、道具、情绪、图/视频词均一致，未产生无依据 warning。✅

---

## 3. TP / FP / FN / TN 统计

评估口径：TP = 类别（含可接受别名）+ 镜头集子集匹配；FP = 未匹配上的产出；FN = 未命中的预期；TN = 未被标记的干净镜头。

| 场景 | TP | FP | FN | TN | 置信度违规 | 级别违规 |
|---|---|---|---|---|---|---|
| A | 1 | 0 | 0 | 2 | 0 | 0 |
| B | 1 | 0 | 0 | 0 | 0 | 0 |
| C | 1 | 0 | 0 | 0 | 0 | 0 |
| D | 1 | 0 | 0 | 0 | 0 | 0 |
| N | 0 | 0 | 0 | 3 | 0 | 0 |
| **合计** | **4** | **0** | **0** | **5** | **0** | **0** |

对照（校准前基线 15:36:24）：TP=2、FP=6、FN=2、TN=7，置信度违规 2、级别违规 3。校准后三轮独立跑批结果稳定在 TP=4 / FP=0 / FN=0 / TN=5，违规 0。

- 问题发现准确率：命中问题全部为真实问题（FP=0）。
- 召回：四个预期问题全部命中（FN=0）。
- 用户主动改编误报率：A 夹具 mustNotFlag 镜头 01/02 零误报。
- 无依据 warning 比例：负样本 N 零误报；正式作品亦无 critical。
- 镜头定位：命中 finding 的 shotIds 均覆盖正确镜头（B/C 按要求关联前后镜）。

---

## 4. 置信度与严重级别校准结果

### 护栏规则（服务端强制，不依赖模型自觉）
- `itemHasRealVideoEvidence`：`analyzedRealVideo === true` 且 `framesSampled > 0` 且 `modality` 非 `seed_preset/preset`，才算具备真实视频证据。
- `applyEvidenceGuardrails`：
  - 无真实视频证据：`high → medium`、`critical → warning`；
  - 证据文本过薄（去空白 < 12 字）：`warning → notice`。
- 置信度三档定义已写入系统指令：high 需原视频证据 + 用户意图 + 当前提示词相互印证；medium 有可疑但缺部分上下文或存在其他解释；low 主要靠文字推断、缺画面/声音证据。
- 无新鲜视频证据时，**不得**仅凭文本模型推断给 high；不假装重新观看过视频。

### 校准结果
- 五个夹具均为合成档案（`analyzedRealVideo=false, framesSampled=0, modality=seed_preset`），护栏将模型曾给的 high/critical 全部压到 medium/warning，违规 0。
- 正式作品历史档案 `analyzedRealVideo=true, framesSampled=24, modality=images`，护栏不误伤其基于图像证据的 high 结论。
- 级别分布：夹具产出全部为 `warning`/`notice`，无 `critical`；不确定项优先 `notice`，符合「拿不准不要 critical」。

### 去重合并
- 新增 `mergeDuplicateFindings`：同类别 + 同提示词类型 + 同镜头集 + 同标题的重复问题合并，描述/依据/建议串联，避免同一根因被拆成多条（基线时 C 曾把同一连续性问题拆成 3 条）。

---

## 5. 真实作品只读抽查结果

约束遵守：未重新触发正式作品审片（避免覆盖 sidecar 历史）、未改正式提示词、未自动应用建议、未删审片历史、未改镜头锁定状态、未影响生产按钮、未写入全局学习技能。

- 作品一 `rui_jiaqian_7716087347271933311`（6 镜）：既有 sidecar 7 条 finding 完整保留（6 open / 1 ignored；warning 4、notice 2、critical 0）。逐条人工核对：
  - 「静态首帧词承载动态过程/多镜信息」「CLIP_05 时长口径三处不一致」：依据可在提示词/简报中逐条核对，属真实可行性/连续性问题；
  - 「前史信息散落」「这句台词缺少已交代支撑」：文本推断类，给 medium/notice，级别与置信度匹配；
  - 「后视镜框中框对视光学难度偏高」：引用动态视频词，可行性提醒，medium 合理；
  - 未发现凭空 critical、未把正常场景切换机械判错。
- 作品二 `rev_mxc6w832_tche`：analysis 证据标记 `analyzedRealVideo=true, framesSampled=24, modality=images`；未重跑审片。
- 隔离核查：正式剧库内无任何 `fx_*` 夹具；夹具全部落在工程内 `server/review-fixtures/`。

### 已知限制（如实报告）
- 当前可用文本通道仅 `:18766`（hy4flash-free）；夹具为合成档案、无新鲜画面/声音证据，结论基于既有摘要与提示词文本，护栏已据此压低置信度。未用伪造多模态能力掩盖该限制。
- `:18765` agy 额度耗尽（429 RESOURCE_EXHAUSTED），不可重试。

---

## 6. 修改文件清单

### 工程仓库内
| 类型 | 路径 | 说明 |
|---|---|---|
| 修改 | `server/reverse-review.ts` | 证据护栏 `itemHasRealVideoEvidence` / `applyEvidenceGuardrails`；`normalizeFinding` 注入 item 并应用护栏；`mergeDuplicateFindings` 去重合并；系统指令强化（置信度三档、critical 需硬证据、同根因合并、回忆/时间跳跃不机械判错、空结果允许） |
| 新增 | `server/review-fixtures/fixtures.ts` | A/B/C/D/N 五个夹具 item 与预期口径（类别别名、镜头集、置信度上限、禁用级别、干净镜头） |
| 新增 | `server/review-fixture-runner.ts` | 写夹具 → 跑 `runDirectorReview` → TP/FP/FN/TN 与违规评估 → 写 results JSON |
| 新增 | `server/review-fixtures/.studio_ai_channel.json` | 夹具通道指向 `:18766`，独立于正式作品 |
| 产物 | `server/review-fixtures/results/*.json` | 基线 + 三轮校准后跑批记录 |

### 工程仓库外（本地网关脚本，非仓库内容）
| 路径 | 说明 |
|---|---|
| `/Volumes/SD/VSCode/Antigravity/tools/codebuddy-openai-gateway/server.py` | 修复 `Popen` 误用 `capture_output=True`（改为 `stdout/stderr=PIPE`） |
| `/Volumes/SD/VSCode/Antigravity/tools/agy-openai-gateway/server.py` | 同上修复；剩余 429 为额度问题 |

### 未触碰（保护范围）
第一阶段审片架构、局部提示词 AI、镜头生产按钮、参考图/视频生成流程、media-parser、正式短剧工作台、默认技能、自学习技能；未建云端库、未删正式素材、未做数据迁移；未执行 git reset/clean/commit/push。

---

## 7. GUI 验证

- 内置浏览器打开 `http://localhost:4000/`，选中正式作品，悬浮助手面板「AI 创作与改词助手」展开。
- 面板内全局审片区正确渲染：概览计数（待处理 6 / 严重 0 / 提醒 4 / 留意 2），6 条 open finding 卡片逐条显示级别徽章、类别、置信度、提示词类型、标题、描述、判断依据、「标记已处理 / 忽略此问题」按钮；1 条 ignored 已按规则过滤。
- 审片入口按钮 `data-testid="btn-run-director-review"`、镜头问题徽章、卡片状态交互链路与第一阶段一致，未被本轮改动破坏。
- 截图：见交付附件（助手面板内审片卡片渲染）。

---

## 8. 构建与类型检查

- `npx tsc --noEmit`：**通过**（exit 0，无类型错误）。
- `npx vite build`：**通过**（1682 modules transformed，✓ built）；仅有既有的 chunk > 500 kB 体积提示与 Vite config loader 告警，非错误。

---

## 9. 验收项 PASS / FAIL / BLOCKED 汇总

| # | 验收项 | 结论 | 依据 |
|---|---|---|---|
| 1 | 测试 A 正确识别用户主动改编 | **PASS** | 仅报 CLIP_03 残留旧形象；01/02 改编无误报 |
| 2 | 测试 B 正确发现情绪衔接问题 | **PASS** | 命中 CLIP_02 情绪跳跃，关联三镜 |
| 3 | 测试 C 正确发现场景连续性问题 | **PASS** | 命中出租车→厨房跳切，关联三镜并说明依据 |
| 4 | 测试 D 正确发现图/视频提示词冲突 | **PASS** | 命中坐姿 vs 奔跑进房，关联 both 提示词 |
| 5 | 正常镜头不产生无依据 warning | **PASS** | 负样本 N 零误报（FP=0） |
| 6 | 低证据条件下置信度正确降低 | **PASS** | 合成档案 high→medium；置信度违规 0 |
| 7 | 问题定位准确 | **PASS** | 镜头集匹配；B/C 覆盖受影响相邻镜 |
| 8 | 不直接修改任何正式提示词 | **PASS** | 审片全程只读，未写正式提示词/版本/锁定 |
| 9 | 不同作品上下文仍然隔离 | **PASS** | 夹具独立目录；正式剧库无 fx_ 混入；按 activeRoot 读盘 |
| 10 | 原有审片历史与 stale 机制正常 | **PASS** | 正式作品 7 条历史完整保留；API 读取带 stale 校验未报错 |
| 11 | Vite build 与 tsc --noEmit 通过 | **PASS** | 见第 8 节 |
| 12 | 完成真实 GUI 操作验证 | **PASS** | 见第 7 节；面板卡片渲染、计数、按钮齐全 |

### BLOCKED / 遗留事项
- **CLIP_04 缩略图**：解析器把真人/动画近景误标为 `editor_title_card`，前端按「黑屏字幕卡」规则排除原片帧预览，故该镜头无缩略图。media-parser 在保护清单内未改动；是否放宽前端黑屏卡取帧排除（或改解析层分类），需用户拍板。
- **真实作品重新审片**：为遵守「不删除原有审片历史」，本轮未对正式作品重跑审片，仅做只读人工抽查；如需基于新提示词重跑，需先确认可覆盖 sidecar。
- **多模态证据**：现有夹具与可用通道均无新鲜画面/声音核对能力；后续若需 high 置信结论，需补充真实视频抽帧证据。

> 未通过修改测试预期来制造 PASS；夹具预期口径见 `fixtures.ts`。
