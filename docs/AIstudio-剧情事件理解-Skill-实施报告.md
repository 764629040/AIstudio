# AIstudio · 剧情事件理解 Skill 实施报告

> 日期：2026-12-11  
> 范围：AIstudio 官方反推技能体系，正式接入 `executable:reverse-plot-event-understanding`  
> 结论：**PARTIAL**。技能已注册、可本地发现、可调度、可执行、可审计、可测试；真实多模态语义验证仍未执行（BLOCKED），4000 在线实例仍是旧版本。

## 1. 现状判断

本轮不是新增 Prompt，而是新增一个官方可执行技能，并接入现有 `registerBuiltinExecutableSkills → buildRegistry → planTask → runDirectorTask → DirectorAuditStore` 链路。

本地注册表已从 9 项变为 **10 项 / 9 active / 1 disabled**。新增技能为：

`executable:reverse-plot-event-understanding`

它只处理“可见事件、人物实例、镜头/场景/帧/对白证据、未知信息”，不处理人物正式身份、动机、因果、转折或整片故事综合。

## 2. 实际新增与修改

新增：

- `server/director/skills/reverse-plot-event-understanding.skill.ts`
  - 技能 manifest、handler、窗口组织、模型调用、确定性校验、JSON 落盘。
- `tools/plot_event/run_plot_event_tests.ts`
  - 真实 Registry / Dispatcher / Pipeline / 真实结构文件 / 真实视频帧的自动化验收；模型使用 fake invoker。
- `docs/evidence/plot-event/`
  - `plot_event_tests.json`：21/21 逐项结果。
  - `registry_snapshot.json`：本地 10/9/1 注册表快照。

修改：

- `server/director/register-builtin.ts`
  - 注册新 manifest；默认全链顺序和数量不变。
- `server/director/reverse-skill-pipeline.ts`
  - 新增 `runReversePlotEventPipeline`，专用任务类型 `reverse_plot_event_understanding`。
- `server.ts`
  - 新增 `POST /api/reverse-lab/items/:id/plot-events/run`
  - 新增 `GET /api/reverse-lab/items/:id/plot-events/:runId`
- `tools/p0c2/run_p0c2_tests.ts`、`tools/p0c3/run_p0c3_tests.ts`
  - 仅同步注册表计数断言：10/9/1；未改动业务断言。
- `server/director/skills/reverse-official-catalog.ts`
  - 修正“已实现 8 项”的过期注释为 9 项。

未新增其他技能，未修改冻结合同，未创建 Amendment，未启动 B-03。

## 3. 官方 Skill 注册情况

本地 Registry 事实：

- 官方反推总数：10
- active：9
- disabled：1
- 新技能 `zone=executable`、`status=active`、`handler=function`、`domain=reverse-analysis`
- 新技能标签：`reverse.plot_event_understanding`
- 默认 `reverse_full_analysis` 8 步链未包含新技能；它由专用任务单独调度，避免模型不可用时拖垮既有全链。

## 4. 实际调度链路与证据

专用任务计划：

`reverse-shot-boundary-analysis → reverse-scene-segmentation → reverse-character-continuity-analysis → reverse-plot-event-understanding`

证据：

- 真实 `runReversePlotEventPipeline` 在 `.p0c3_lab` 的 `P0C3_B2` 测试副本执行完成。
- `status=COMPLETED`
- 4 个步骤均 `SUCCEEDED`
- 审计文件已生成：
  `.p0c3_lab/.director_reverse_lab/_director_audit/P0C3_B2/task-plot_event_P0C3_B2_1796995459621.json`
- 产物路径：
  `.p0c3_lab/.director_reverse_lab/P0C3_B2/skills/run_plot_test_1796995459368_pipeline/plot-event-understanding/plot_understanding.json`
- 该产物按 `runId` 读取成功，不依赖 latest。

`reverse-plot-event-understanding` 在计划中不是“只加 manifest 文件”，而是作为独立步骤被 Dispatcher 真正执行并写入审计。

## 5. 输入、输出与保存路径

输入：

- 原视频路径及 SHA-256
- `structure.json`：镜头、时间、关键帧
- `scenes.json`：场景与镜头归属
- `character_continuity.json`：`VI...` 视觉实例、`CC...` 身份候选（仅候选）
- `dialogue_context.json`：ASR 对白与时间范围（可缺省）

输出：

`<itemDir>/skills/run_<runId>/plot-event-understanding/plot_understanding.json`

固定包含：

- `header`：itemId、runId、videoSha256、schemaVersion、promptVersion、modelInfo
- `windows`：窗口、镜头、帧、人物候选、对白引用
- `events`：事件候选
- `relations`：仅 `PRECEDES`
- `unknowns`：身份/姓名/社会关系/动机/因果等未知
- `validation`：引用、时间、覆盖率、结构、证据校验
- `lineage`：输入路径、promptVersion、modelRefs、modelCallCount、人工复核记录

不覆盖 `reverse_result.json`。专用运行额外写 `plot_index.json`，按 `runId` 记录，不覆盖历史。

## 6. Prompt、模型与确定性程序分工

Prompt 只负责：

- 按场景窗口观察画面；
- 输出可见动作、对象、状态变化、人物引用、对白引用、观察事实、未知；
- 明确禁止姓名、角色名、社会关系、动机、因果和转折。

模型只负责“观察候选”，不负责：

- 事件 ID 分配；
- 镜头/场景/时间合法性；
- 人物实例合法性；
- 关系生成；
- 最终状态。

确定性程序负责：

- 按场景切窗口，最多 8 镜 / 约 20 秒；
- 每窗最多 8 帧，优先关键帧，不足用 ffmpeg 补帧；
- 分配 `PEV001`、`W01`、`PREL001`；
- 校验 shot/scene/frame/dialogue/VI；
- 过滤 `CAUSES`、`REACTS_TO`、`REVEALS`、`TURNS`、动机词和姓名；
- 生成仅时间先后的 `PRECEDES`；
- 写盘和审计。

调用复用现有 `callStudioMultimodalAI`，未新建模型网关，未硬编码模型名、Key 或地址。

## 7. 证据硬校验实现

已实现并通过真实结构文件验证：

| 校验 | 结果 |
|---|---|
| 所有 `shotId` 存在且属于窗口 | 通过 |
| 所有 `sceneId` 存在且由镜头推导 | 通过 |
| 所有 frame 路径存在且带 SHA-256 | 通过 |
| 所有 `dialogueId` 存在 | 通过；非法 `D999` 被拒 |
| 所有 `VI...` 存在且属于窗口 | 通过；非法 `VI999` 降为 UNKNOWN 并记问题 |
| 事件时间在原视频范围内 | 通过；越界事件被拒 |
| 事件时间与 shot 区间有覆盖 | 通过 |
| 人物身份不得升级 | 通过；`CC01` 只能是 `identityRef`，actor 仍是 UNKNOWN |
| 第一阶段不得生成因果/动机/转折 | 通过；CAUSES 被丢弃，动机推断被过滤 |
| 无证据不得 CONFIRMED | 通过；无帧/对白时 `INSUFFICIENT_EVIDENCE` |
| 置信度不能升级 | 通过；事件状态始终是 `CANDIDATE` 或 `NEEDS_REVIEW` |

## 8. 自动化测试逐项结果

新技能测试：**21/21 PASS**。

| 项目 | 结果 |
|---|---|
| Skill 注册与发现 | PASS |
| Manifest 契约与 handler | PASS |
| 专用调度计划 | PASS |
| 默认 8 步全链不被改变 | PASS |
| 正常事件提取（无音轨） | PASS |
| 多事件、多人参与 | PASS |
| 人物实例绑定 `VI...` | PASS |
| 对白引用绑定 | PASS |
| CC 不升级为正式身份 | PASS |
| 无音轨输入 | PASS |
| 人物无法确认保留 UNKNOWN | PASS |
| 证据引用不存在（shot/dialogue/actor） | PASS |
| 时间范围越界 | PASS |
| 模型 JSON 格式错误 | PASS |
| 模型调用失败 | PASS |
| 无事件不伪造成功 | PASS |
| 禁止因果/动机/转折 | PASS |
| `runId` 保存与读取 | PASS |
| 真实 Dispatcher 执行与审计 | PASS |
| 帧/镜头/场景/人物证据可追溯 | PASS |

回归：

- P0-C2：**37/37 PASS**
- P0-C3：**31/31 PASS**
- 两者默认全链仍为 8 步，未被新技能改变。

说明：这两轮回归由既有测试脚本按原设计刷新了 `docs/evidence/p0c2`、`docs/evidence/p0c3` 下的测试摘要；未触碰正式剧库和正式作品。

## 9. 真实素材验证

已使用真实测试副本：

- `P0C3_A`：32.67s，13 镜/4 场，无音轨；fake 模型下 4 窗口/4 事件，validation PASS。
- `P0C2_CN`：32.67s，13 镜/4 场，有音轨；fake 模型下 4 事件，对白 D01–D04 绑定成功。
- `P0C3_B2`：15.08s，4 镜/1 场；真实 Dispatcher/Pipeline 1 事件，审计完成。

**BLOCKED**：真实多模态模型调用未执行，未消耗额度。因此不能声明“真实视频语义理解已通过”；当前只能证明事件提取与证据绑定链路可用。

## 10. 是否影响已有 Skills 和业务入口

- 默认 `reverse_full_analysis` 仍是 8 步，未加入新技能。
- P0-C2/P0-C3 业务断言未改，仅注册表计数断言同步为 10/9/1。
- 未修改专业工作台、AI 导演入口、四份冻结合同。
- 新增 HTTP API 只作为后端能力入口，未改 UI；4000 未重启，故 API 未在线生效。

## 11. 4000 在线实例状态

只读检查 `http://localhost:4000/api/reverse-lab/skills/official`：

- `count=9`
- active=4
- disabled=5

在线仍是旧实例，**不是**本轮本地 10/9/1 注册表。未重启、未部署、未把本地注册冒充线上。

## 12. Git 与意外修改

- HEAD 仍为 `e3fbc0860b86c89c5ccd34d86220e58013615c08`
- 未执行 `git add / commit / push / reset / clean`
- 工作区原本已脏：7 个已跟踪修改 + 大量未跟踪目录；本轮仅在其中新增文件/追加路由和管线代码
- 新增未跟踪：`server/director/skills/reverse-plot-event-understanding.skill.ts`、`tools/plot_event/`、`docs/evidence/plot-event/`
- 测试脚本额外生成 `.p0c2_lab`、`.p0c3_lab` 下新的 run 目录；均为测试副本，不涉及正式剧库

## 13. 尚未解决的问题

1. 真实多模态语义正确性未验收，当前为 BLOCKED；下一步需在授权额度下用独立测试副本跑真实模型。
2. 新 API 未在 4000 在线实例验证；本地代码注册不等于线上部署。
3. 人物正式身份、动机、因果、转折、整片故事综合均未实现，这是本阶段明确边界。
4. `plot_index.json` 当前为简单追加，未加并发写锁；并发运行可能丢条目，需后续按项目规范补。
5. P0-C/P0-C1 历史测试仍硬编码旧注册表数量（9/4/5、9/6/3），与本轮 10/9/1 不一致；未改这些历史阶段测试，避免把阶段基线改写成当前能力。
6. 全量 `tsc` 仍有 3 个既有错误（`server/p0b/shot-structure.ts` 2 个、`tools/p0c3/dump_evidence.ts` 1 个），不在本次改动文件内。

## 最终结论

**PARTIAL**

已完成的硬事实：

- 官方技能已注册：`executable:reverse-plot-event-understanding`
- 本地 Registry：10 / 9 active / 1 disabled
- 可通过现有 Dispatcher 计划、执行、审计
- 21/21 新测试通过；P0-C2 37/37、P0-C3 31/31 回归通过
- 产物按 `runId` 保存并可读取
- 事件已绑定 `VI...` / UNKNOWN、镜头、场景、帧、对白证据
- 只生成 `PRECEDES`，未生成因果、动机、转折或正式身份

未完成：

- 真实多模态模型语义验收（BLOCKED）
- 4000 在线部署（仍是旧 9/4/5）
- 人物身份、动机、因果、转折、整片故事综合（本阶段不做）
