# AIstudio 主线双核 · P0-B 视频结构还原、导演理解与生成规划验证报告

- 项目：`/Volumes/SD/VSCode/豆包/AIstudio`（HEAD `e3fbc08`，本轮未执行任何 Git 写操作）
- 正式剧库：`/Volumes/SD/VSCode/豆包/AI 短剧`（仅只读必要配置，未写入）
- 测试目录：`.p0b_lab/{s1,s2,s3}`（全部新产物写在这里）
- 时间：2026-12-11
- 边界遵守：未改四份冻结合同、未启动 B-03、未改全局模型配置/API Key、未扩工作台/未建 L2 页面、未覆盖历史档案

## 0. 一句话结论

三件事里，**结构还原和生成规划已经用真实产物跑通，导演理解只在 s1 达到可用水平**：

- 三个样本都做到了「镜头时间轴 100% 覆盖原片 + 场景层级 + 可回溯帧号 + 关键帧」。
- s1 的剧情/人物关系/对白语境/语气判断有真实画面+ASR+F0 证据链，7 个剧情段里 6 段标记为 `PROSODY_REAL`。
- 三个样本都产出了可被 DirectorKernel 实际调度并返回 `COMPLETED` 的 ProductionPlan，`storyOrder` 与 `generationOrder` 分离，DAG 无环，失败探针能正确 `FAILED`。
- **但**：s2/s3 的语义理解 `BLOCKED`（agy 账户额度在验证中途耗尽）；场景地点/时间全部 `UNKNOWN`；同一人物在不同段落被拆成两个资产；反推 DirectorMethod 并未进入 DirectorKernel 的上下文。

## 1. 测试样本与覆盖

| 样本 | 类型 | 分辨率 | 帧率 | 时长 | 音轨 | SHA256 | 字节 |
|---|---|---|---|---|---|---|---|
| s1 | 都市情感短剧，明确剪辑点+多镜头连续对话 | 854×480 | 30 | 61.045s | AAC 44.1k | `1c8dfae7…5d0b28` | 2.88MB |
| s2 | 都市情感短剧，单地点为主、镜头较长 | 1920×1080 | 30 | 32.669s | AAC | `d0bdff74…c2a8a` | 3.51MB |
| s3 | 动漫 AMV 快剪混剪，闪光/特效密集 | 852×480 | 23.976 | 150.144s | AAC 48k | `6692d56d…c46eb` | 18.4MB |

三个样本是三个不同视频文件，不是同一视频复制。覆盖缺口：s2 缺少「明显地点/时间切换」，靠 s1（室内书桌/超市）与 s3（多作品切换）补；s3 无连续剧情，不能用来验证对白理解。
完整元数据与 SHA256 见 `docs/evidence/p0b/p0b_run_summary.json`。

## 2. 测试一：镜头与场景结构还原

### 2.1 镜头检测结果

| 样本 | 镜头数 | 确认切点 | 模糊边界 | 候选点 | 短于 0.2s | 平均镜长 | 最短/最长 | 覆盖 | 缺口 |
|---|---|---|---|---|---|---|---|---|---|
| s1 | 18 | 17 | 7 | 225 | 0 | 3.39s | 0.245 / 9.6s | 61.045 / 61.045 | 0 |
| s2 | 13 | 12 | 0 | 12 | 0 | 2.51s | 0.933 / 3.702s | 32.669 / 32.669 | 0 |
| s3 | 323 | 341（边界点） | 6 | 407 | 32 | 0.46s | 0.119 / 6.757s | 150.144 / 150.144 | 0 |

三样本 5 项结构校验全部 PASS：时间轴覆盖、相邻镜头无重叠、边界可用帧号回溯、短镜全部保留并标记 `very_short`、模糊边界不被强行并入确认切点。
产物：`.p0b_lab/<id>/{structure.json,structure_notes.json,shots/*.jpg}`。

**与基线口径的差异（必须说清，不能宣称谁绝对正确）**

- s1：基线 `docs/evidence/p0b/p0b_structure_baseline.json` 为 19 镜/18 切点；本实现 17 确认 + 7 模糊，落到 18 镜。差异点是 5.067s、`scene=0.141` 的边界——它低于确认阈值，被保留为 `needs_review`，没有为了对齐基线强行确认。
- s3：基线 720 镜，本实现 323 镜。原因是基线把「同一转场连续多帧命中的 scdet 点」逐帧计为切点；本实现按 ≤0.1s 归为同一转场，并限制单次转场跨度 ≤0.35s，避免长闪光序列吞掉后续真切点。s3 没有人工标注 ground truth，**不能断言 323 是唯一真值**，只能确认「覆盖完整、每个切点有分数依据、模糊点单独列出」。341 个确认边界点合并为 323 镜，是同刻多点去重的结果。

### 2.2 场景层

| 样本 | 场景数 | 校验 | CONFIRMED | NEEDS_REVIEW |
|---|---|---|---|---|
| s1 | 6 | PASS | 5 | 1（SC02 29.9–31.9s，指纹差不足） |
| s2 | 4 | PASS | 4 | 0 |
| s3 | 203 | PASS | 196 | 7 |

s1 场景切片（秒）：SC01 0–29.9（8 镜）、SC02 29.9–31.9（2 镜，待复核）、SC03 31.9–36（2 镜）、SC04 36–52.467（3 镜）、SC05 52.467–60.8（2 镜）、SC06 60.8–61.045（1 镜）。
s2：SC01 0–6.933、SC02 6.933–15.867、SC03 15.867–25.5、SC04 25.5–32.669。

校验覆盖：层级唯一、时间轴连续、UNKNOWN 不填猜测值、相邻指纹 <0.08 的误拆为 0、场景内部首尾差 >0.30 的误并为 0。后者在本轮实测中真出现过 1 例（s3 一场景内部混入异色镜头），已改为「按最大跳变处拆分场景」修复，而不是放宽校验。

**明确未做到**：地点、时间（日/夜）、出场人物姓名全部为 `UNKNOWN`、置信度 0。场景只证明「画面体系连续/断开」，不证明「这是哪个地点、什么时间」。

### 2.3 时间轴约束

- 每个镜头都有 `startSec/endSec` 与 `startFrame/endFrame`，可从原片帧号回溯。
- 生成镜头（storyShots）全部保留 `sourceRefs.shotIds / sceneIds / beatIds` 与 `mappingReason`。
- 合并/拆分有据：如 s1 的 G01 由 S01–S04 合并，理由写明「叙事段 B01 在原片跨 4 镜，按新片 3.9s 重排」；G02 复用 S04 是因为 B01 的后半对白落在同一镜头内，属于按对白切分而非重复计数。
- 场景归属已写回 `structure.json`（本轮新增），镜头表与场景表可交叉回溯。

## 3. 测试二：AI 导演的剧情、语境与语调理解

### 3.1 通道与证据等级（必须先说限制）

- 应用默认通道 `192.168.3.17:10110`（`auto`/`chat`）在本轮实测中纯文本与带图请求均 110s 无响应，不可用。
- 本机 `agy`（Claude `claude-sonnet-5-5-medium`）能真实读本地关键帧并产出结构化判断；但**验证中途账户额度耗尽**（`Your AI credits balance is too low to continue`）。
- 因此：**s1 的理解来自此前同 prompt、同模型的真实运行输出**（原始响应保存在 `/tmp/agy_s1_out.txt`，21KB，含读帧后的具体判断），本轮把它回灌进 `understanding.json` 并重新做证据校验；**s2/s3 没有可用的理解结果，如实记为 BLOCKED**，计划退回场景级 fallback（置信度 0.3）。
- 证据分级（写入 `audio_evidence.json`）：`transcriptText=REAL`、`wordTimestamps=VAD_WINDOW`（不是词级时间戳）、`prosodySignals=REAL`（RMS/静音比/F0 由 16k wav 实测）、`emotionInference=WEAK_SIGNAL_ONLY`（不宣称「听出情绪」）。

### 3.2 s1 理解结果（7 段，6 段 PROSODY_REAL + 1 段 VISUAL_ONLY）

逐段产物在 `.p0b_lab/s1/understanding.json`，每段含 whatHappens / characters（含 relationEvidence）/ goals / conflict / dialogueLiteral / dialogueInContext / expressionType / tone / emotion / toneTimeline / evidence（shotId+帧+ASR 编号）/ uncertainties / confidence。

关键样例：

1. **同一句台词在不同语境下的含义**：S01「你根本不是我爸」+ S02「我爸海鲜过敏」被判为 `probe`（质问/指控），不是字面陈述；依据是 S01 手指镜头、满脸泪痕，S02 中年男子手提塑料袋、面露愁苦。
2. **隐瞒/信息错位**：B04 里母亲说「我跟你爸在楼下买东西呢」，电话那头却是「我爸三年前不是已经…」，判为 `concealment`。同段还发现 ASR 把说话人写反（A08「闺女」），在 uncertainties 里标注「ASR 可能有误」，没有把识别文本当成事实。
3. **剧情反转点定位**：B06（41.767–46.933s）S14「楼下的超市3年前早就被大火烧了」+ S15 一声「妈」，F0 从 400Hz（σ78，带哭腔）到 372Hz、语速 0.18 字/秒，标记为全片情绪峰值；B07 用 S16 报纸头条「2023年跃华街14号超市特大火灾 父母儿子一家三口不幸遇难」作为外部证据，而不是让模型猜。
4. **不把音效当人声**：B07 的 S18 只有 0.24s、F0 500Hz（σ206）、RMS -16.2dB，明确写「可能是音效或尾声音乐，不应声称听出语气」，该段 `toneEvidence=VISUAL_ONLY`。
5. **人物关系图**：5 条关系全部标 `推断` 与置信度（夫妻 0.6、母女 0.55、父女 0.45、自称父子/对立 0.45、疑似兄妹 0.2），并在证据栏写清来自哪句字幕/哪一帧。

### 3.3 未做到与风险

- 语调结论只到「F0/响度/停顿 + 语义」层面，不是声学情绪识别；`emotionInference` 全片保持 `WEAK_SIGNAL_ONLY`。
- VAD 窗口时间不是词级时间戳，台词与具体说话人的对应在多处标注为不确定。
- s1 的 B01/B02/B03 有多个镜头「关键帧不在可读范围内」（模型自己声明），这些段落的画面描述退化为 ASR 推断，已在 uncertainties 里写明。
- **s2/s3 没有导演理解**：s2 计划里的表演/对白要求只按结构复述；s3 更是「无剧情混剪」，不应期望对白理解。

## 4. 测试三：反推结果转化为 ProductionPlan

### 4.1 三样本计划总览

| 样本 | 生成镜头 | 任务 | 资产 | 校验 | 环 | 缺资产 | 最大并行宽度 |
|---|---|---|---|---|---|---|---|
| s1 | 10 | 24 | 13 | PASS | 0 | 0 | 13 |
| s2 | 7 | 14 | 6 | PASS | 0 | 0 | 6 |
| s3 | 10 | 23 | 12 | PASS | 0 | 0 | 12 |

计划字段：`storyOrder`、`generationOrder`、`assets`（character_ref / scene_ref / style_ref）、`storyShots`（含景别、机位、运镜、表演、对白、声音、时长、衔接、≥4 条验收标准、mappingReason、evidence、confidence）、`generationTasks`（dependsOn / unlocks / failureImpact / parallelGroup / acceptance）、`metrics`。

### 4.2 s1 叙事顺序（storyOrder）

| 生成镜 | 源镜 | 时长 | 景别/运镜 | 对白（ASR 编号） |
|---|---|---|---|---|
| G01 | S01–S04 | 3.9s | 中近景 / 常规切换 | 根本不是我爸…（A01）/ 你到底是谁？（A02） |
| G02 | S04 | 3.9s | 中景 / 长镜固定 | 我真的是你爸爸（A03）/ 你怎么就是不相信（A04） |
| G03 | S05 | 3.8s | 中景 / 长镜固定 | 该放下了（A06）/ 儿子三年前已经死在那场火里了（A07） |
| G04 | S06–S07 | 2.9s | 中景 / 常规切换 | A07 后半 |
| G05 | S07 | 2.9s | 中景 / 长镜固定 | 喂，闺女妈怎么还不回来（A08） |
| G06 | S10–S11 | 3.2s | 中近景 / 常规切换 | 啊，我爸三年前不是已经（A10） |
| G07 | S12–S13 | 5.4s | 中景 / 常规切换 | 你在哪吗（A11）/ 楼下超市（A12/A13） |
| G08 | S14–S15 | 4.2s | 中景 / 长镜固定 | 楼下的超市3年前早就被大火烧了（A14）/ 可是我明明就在这里（A15） |
| G09 | S16 | 3.4s | 中景 / 长镜固定 | 无台词（报纸揭示） |
| G10 | S16–S18 | 3.4s | 中景 / 常规切换 | 无台词（结尾） |

G01 的验收标准原文包含：时长 3.9s±0.5s、人物外观与 C01/C02 参考一致、景别机位为中近景·常规切换、台词与 A01/A02 语义一致且口型对位、开场无前置衔接。

### 4.3 生产顺序（generationOrder）与叙事顺序对照

s1 实际生产序列：

`A_C01 → A_C02 → A_C03 → A_C04 → A_C05 → A_C06 → A_SC01_REF → … → A_SC06_REF → A_STYLE_REF → T_G01 → T_G06 → T_G07 → T_G08 → T_G09 → T_G02 → T_G10 → T_G03 → T_G04 → T_G05 → T_ASSEMBLY`

对照表（storyOrder ≠ generationOrder）：

| 生成镜 | storyOrder | generationOrder | 为什么这个生产位次 |
|---|---|---|---|
| G01 | 1 | 14 | 首镜，资产齐备后立即生成 |
| G06 | 6 | 15 | SC02/SC03 首镜，与 G01 跨场景，可提前并行 |
| G07 | 7 | 16 | SC03/SC04 首镜，可提前 |
| G08 | 8 | 17 | SC04 首镜，可提前 |
| G09 | 9 | 18 | SC05 首镜，可提前 |
| G02 | 2 | 19 | 同属 SC01、依赖 G01 的站位/造型状态，必须等 G01 |
| G10 | 10 | 20 | 同属 SC05，依赖 G09 |
| G03 | 3 | 21 | 同属 SC01，串行等待 G02 |
| G04 | 4 | 22 | 同属 SC01，等待 G03 |
| G05 | 5 | 23 | 同属 SC01，等待 G04 |

依赖规则：资产（并行组 0）→ 各场景首镜（可并行）→ 同场景后续镜头串行 → `T_ASSEMBLY` 合成。每个任务都有 `reason`（为什么先生成）、`dependsOn`、`unlocks`、`failureImpact`。

失败影响示例：`A_C01` 失败会影响 6 个下游任务；`A_STYLE_REF` 失败影响 11 个；`T_G01` 失败影响 G02→G03→G04→G05 与最终合成，共 5 个任务。s3 最大并行宽度 12，s2 为 6，说明不是把全部镜头串成一条线。

### 4.4 两个失败探针

- 循环依赖探针（G01↔某任务互加 dependsOn）：Kernel `FAILED`，理由 `dag_acyclic` 未通过。
- 缺人物资产探针（删除 character_ref 及 A_C 依赖）：Kernel `FAILED`，理由 `assets_complete` 未通过。
两份探针计划和结果分别落在各样本 `production_plan_cycle_probe.json` / `production_plan_missing_asset_probe.json` / `kernel_run.json`。

## 5. DirectorKernel 实际消费与调度证据

三样本都通过 `tools/p0b/run_kernel_plan.ts` 以真实 `WorkContext{mode:'reverse', activeRoot:.p0b_lab, subject:{kind:'reverseItem'}}` 调入：

| 样本 | finalStatus | 命中技能 | 技能状态 | 审计目录 |
|---|---|---|---|---|
| s1 | COMPLETED | `executable:production-plan-verify` | SUCCEEDED | `.p0b_lab/.director_reverse_lab/_director_audit/s1` |
| s2 | COMPLETED | 同上 | SUCCEEDED | `…/_director_audit/s2` |
| s3 | COMPLETED | 同上 | SUCCEEDED | `…/_director_audit/s3` |

技能选择理由记录为「任务能力标签命中：production_plan、plan_verify、p0b」；技能产出 `pass:true`、`storyOrder`、`generationOrder`、`maxParallelWidth`、关键帧存在性检查。审计目录里有 `task-*.json`，可查每步执行结果。

**明确没做到**：`DirectorMethod` 没有进入 Kernel 上下文。全仓 `server/director/**` 没有 `DirectorMethod`/方法论文本注入；`selectSkillsForDirectorTask` 产出的 `methodologyPromptBlock` 只被 `server/reverse-director.ts` 拼进文本 prompt，Kernel 的 `WorkContext` 只有 `objective`/`roleHint`/`params`。因此「反推方法论被导演系统消费」这一条判 FAIL，不是 PASS。

## 6. 本轮修复的实际缺陷（代码）

| 文件 | 缺陷 | 修复 | 验证 |
|---|---|---|---|
| `server/p0b/shot-structure.ts` | ① 场景切点分组无跨度上限，长闪光序列会把多刀并成一刀（s3 一度降到 177 镜）② 长视频只抽 44 镜关键帧，选中的计划镜头常常无帧（9 个镜头校验失败）③ 片尾镜头在容器时长内但已超过最后一帧，抽帧失败 | ① 分组加 0.35s 跨度上限 ② 每镜至少抽 mid 帧（>60 镜只对子集加 in/out）③ 回退到镜头头部/`-sseof` 片尾帧 | s3 从 177 恢复到 323 镜；计划缺帧 9→0 |
| `server/p0b/scene-structure.ts` | 场景首尾指纹差 >0.30 的异址镜头被并成一个场景（s3 校验 FAIL 1 例） | 按内部最大跳变处递归拆场景 | s3 场景校验 PASS |
| `server/p0b/understanding.ts` | 模型常把 `s1/shots/x.jpg` 写成 `shots/x.jpg`，被当成非法引用整段清空，导致「有画面判断但没有帧证据」 | 按唯一 basename 归一，仍只接受真实存在的帧 | s1 七个 beat 的 frameRels 从 0 恢复到 3–4 条/段 |
| `server/p0b/production-plan.ts` | 人物资产按全部 beats 建，但所有镜头都只依赖 `A_C01`，其余资产无 unlocks、failureImpact=0 | 只给入选叙事段的人物建资产，按镜头实际人物绑定依赖与验收标准 | s1 六个资产全部有下游任务与失败影响 |
| `server/director/skills/production-plan-verify.skill.ts` | 关键帧按计划目录解析，而计划里是 `s1/shots/...`（相对实验室根），误报「关键帧缺失」 | 同时按样本目录与父目录解析 | s2 从 NEEDS_REVIEW 变为 SUCCEEDED |
| `server/reverse-lab.ts` | `shotDurs.filter(d => d > 0.2)` 丢弃短镜，导致 Σ镜头时长 < 视频时长、ASL 失真 | 保留全部镜头，新增 `veryShortShotCount / timelineCoveredSec / timelineGapSec` | s3 旧口径实测：187 镜、覆盖 135.93s/150.14s；修复后 354 镜、覆盖 150.144s、缺口 0 |
| `server/director/register-builtin.ts` | 新技能未注册 | 注册 `productionPlanVerifyManifest` | Kernel 能命中并执行 |

新增文件：`server/p0b/{types,shot-structure,scene-structure,audio-evidence,understanding,production-plan}.ts`、`server/director/skills/production-plan-verify.skill.ts`、`tools/p0b/{run_structure,run_audio,run_sample,agy-channel,run_kernel_plan,run_p0b_tests,ingest_agy_raw,verify_legacy_probe}.ts`。

## 7. 自动化测试

`npx tsx tools/p0b/run_p0b_tests.ts` → **20 通过 / 0 失败**，结果落 `docs/evidence/p0b/p0b_unit_tests.json`。覆盖：

- 边界三分类：硬切确认、叠化识别为 `gradual_transition`、运动候选拒绝、模糊边界保留 review；
- 时间轴：短镜不被丢弃且带 `very_short`、覆盖等于时长；
- 场景：同址归并、换景拆分、超短异色场景不强行归并、相同指纹距离为 0；
- 计划：storyOrder/generationOrder 连续唯一且不同、DAG 无环、缺资产能被识别、循环依赖能被识别；
- 理解校验：伪造 shot/frame/asr 引用被剔除。

## 8. PASS / FAIL / BLOCKED 清单

| 验收项 | 结论 | 类别 | 证据 |
|---|---|---|---|
| A. 视频时间轴覆盖完整 | PASS | 真实业务 | 三样本 gap=0（`structure.json`） |
| A. 镜头边界可回溯原片 | PASS | 真实业务 | 秒+帧号+关键帧 |
| A. 场景层级合理、UNKNOWN 不强填 | PASS | 真实业务 | `scenes.json` 校验 |
| A. 错误合并/遗漏有检查结果 | PASS（s1/s2）；待人工（s3） | 真实业务 | s3 无 ground truth，不能断言 323 为真值 |
| A. 不确定边界不强制确认 | PASS | 真实业务 | s1 review 7、s3 review 6、s2 0 |
| B. 剧情/人物/冲突复述 | PASS（s1）；BLOCKED（s2/s3） | 真实业务 | s1 7 beats；agy 额度耗尽 |
| B. 对白语境（反问/隐瞒等） | PASS（s1） | 真实业务 | `probe`/`concealment` 判定+线索 |
| B. 语调有真实音频证据 | PASS（s1，6/7 段 PROSODY_REAL） | 真实业务 | F0/RMS/静音比实测 |
| B. 情绪识别 | BLOCKED | 真实业务 | 仅 `WEAK_SIGNAL_ONLY`，不宣称 |
| B. 人物身份跨段统一 | FAIL | 真实业务 | s1 同一中年男子被拆成 C02/C03 |
| C. storyOrder 明确 | PASS | 真实业务 | 三样本 storyShots |
| C. 两序分离 | PASS | 真实业务 | generationOrder 与 storyOrder 不同 |
| C. 人物/场景依赖完整 | PASS | 真实业务 | 每镜 dependsOn 有实际资产 |
| C. 失败影响可识别 | PASS | 真实业务 | failureImpact + 两个 FAILED 探针 |
| C. 计划可被 Kernel 读取 | PASS | 真实业务 | 3/3 COMPLETED |
| C. 循环依赖/缺资产被发现 | PASS | 真实业务 | 探针 FAILED，理由正确 |
| 反推 DirectorMethod 进入导演上下文 | FAIL | 代码 | Kernel 无方法论文本注入 |
| 旧链路短镜丢弃缺陷 | PASS（已修） | 代码 | s3 覆盖 135.93→150.14s |
| 自动化测试 | PASS | 自动化 | 20/20 |
| GUI 验收 | 未执行 | GUI | 本轮只做底层能力，不改工作台 |

## 9. 当前仍未实现/无法验证的能力

1. **人物身份统一**：跨段同一人（s1 的「深色夹克中年男子」与「字幕称老刘」）被建成两个资产，缺人物重识别与合并。
2. **地点/时间语义**：场景只到「画面体系边界」，地点、日/夜、闪回标记全部 `UNKNOWN`，需要额外的空间/时间推理或人工补标。
3. **s2/s3 导演理解**：agy 额度耗尽，不能补跑；应用默认通道仍超时。要恢复必须由产品负责人决定换通道或充值，本轮不擅自改配置。
4. **s3 真实剪辑数**：无人工标注，323 镜只能证明「覆盖完整+有据可查」，不能证明「与真实剪辑一一对应」。
5. **叠化识别只在合成样本验证**：真实片源里未观察到明确叠化转场，`gradual_transition` 分支有单元测试但没有真实业务样例。
6. **DirectorMethod 未入 Kernel**：目前只有文本 prompt 路径消费方法论；要让技能执行时也带方法论，需要改 `WorkContext`/dispatcher，属于下一阶段决定。
7. **未接外部生成 API**：按边界只验证计划与调度，没有真的生成新镜头；`T_ASSEMBLY` 也只是计划任务。
8. **GUI 未验收**：工作台没有新增页面，也没有跑界面回归。

## 10. 证据索引

- 总表：`docs/evidence/p0b/p0b_run_summary.json`
- 单测：`docs/evidence/p0b/p0b_unit_tests.json`
- 基线（未改）：`docs/evidence/p0b/p0b_structure_baseline.json`
- 旧探针修复实测：`docs/evidence/p0b/legacy_s1.json`、`legacy_s2.json`、`legacy_s3.json`
- 每样本：`.p0b_lab/<id>/structure.json`、`scenes.json`、`audio_evidence.json`、`understanding.json`（仅 s1）、`production_plan.json`、`kernel_run.json`、`shots/*.jpg`
- Kernel 审计：`.p0b_lab/.director_reverse_lab/_director_audit/{s1,s2,s3}/`
- s1 原始 agy 响应：`/tmp/agy_s1_out.txt`（临时文件，重启会丢；关键结论已落 `understanding.json`）

## 11. 勘误（2026-12-11 收尾任务追加，正文保留原样）

1. 第 2 节 s3 的「最长镜头 6.757s」应更正为 **2.377s**。6.757 属于已被 323 镜最终版本取代的 399 镜中间结果，最终 `structure.json` 的 maxShotSec=2.377。
2. 第 6 节与第 10 节的 Kernel 审计目录 `_director_audit/{s1,s2,s3}` 应更正为 **`_director_audit/{P0B_s1,P0B_s2,P0B_s3}`**。审计键带 `P0B_` 前缀；`kernel_run.json` 已按修正后的路径重跑，v1 路径标注错误的文件另存为 `kernel_run_v1_auditpath.json`。
3. 第 2 节提到的旧链路实测结果：`legacy_s3.json` 的 **354 镜**来自旧 `reverse-lab` 探针（单 scene>0.26 阈值），与本报告 323 镜不是同一条检测管线，两者不能直接比较，均已保留。
4. s3 的 `structure_notes.json` 记录 `keyframeCount=334`，最终 `structure.json` 引用 335 帧（片尾补帧 +1），仅计数差 1，不影响镜头、场景与计划。
5. 第 2 节 s3 的「341（边界点）」应理解为 **341 个确认候选点**；其中 19 个与前一点间隔 <0.1s，按去重规则合并，剩 322 个去重边界，加片头片尾构成 323 镜。341 不是最终镜头数，也不是 323 的矛盾来源。

完整版本裁定与接口结论见 `docs/AIstudio-主线双核-P0B-验收收尾与DirectorMethod接口落实.md` 与 `docs/evidence/p0b/p0b_version_ledger.json`。

本阶段到此停止，等待产品负责人验收后再决定 P0-C 范围。
