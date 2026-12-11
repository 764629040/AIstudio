# AIstudio・P0-C2 官方反推技能「剧情事件与叙事结构分析」实施报告

**项目：** `/Volumes/SD/VSCode/豆包/AIstudio`

**技能：** `executable:reverse-story-beat-analysis`

**运行目录：** `.p0c2_lab`（独立测试副本，未写正式剧库）

**结论：** 确定性证据组织层 PASS；语义剧情理解 BLOCKED；在线 4000 实例未重启，HTTP 运行态 UNVERIFIED。



***

## 结论先行

本任务把剧情事件技能从 P0-C 的 disabled 占位转成了 **真实 active 内置技能**，并接入既有的 Registry、Dispatcher、Kernel、Audit、Synthesis 链路，没有新建第二套技能运行时。

真实中文短剧验证结果：



* 32.669 秒、13 镜、4 场、5 段 ASR 对白；

* 剧情技能输出 **5 个候选事件、4 条 BEFORE 时间关系、4 个候选段落**；

* 每个事件都能回溯到 shot /scene/dialogue 证据；

* `confirmedEventCount = 0`，语义状态 `BLOCKED_SEMANTIC_MODEL`；

* 无音轨副本输出 **3 个画面场景变化候选、2 条时间关系、4 个候选段落**，对白事件为 0，链路未整体失败；

* 自动化验收 **37/37 通过**；

* 总控最终 `NEEDS_REVIEW`，流水线 `REVIEW_REQUIRED`。

**没有把候选事件包装成确定剧情，也没有在没有语义模型时编造人物关系、动机、冲突、反转或因果。**



***

## A. 代码实现

### A1. 新增 / 修改文件



| 类型 | 文件                                                                | 作用                                                                      |
| -- | ----------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 新增 | `server/director/skills/reverse-story-beat-analysis.skill.ts`     | 剧情事件技能 Manifest + 真实 handler；确定性证据组织层；语义层 BLOCKED                       |
| 修改 | `server/director/register-builtin.ts`                             | 注册剧情技能，官方反推目录变为 9 总 / 7 active / 2 disabled                             |
| 修改 | `server/director/skills/reverse-official-catalog.ts`              | 移除 story-beat disabled 占位，只保留 character-continuity、audiovisual-language |
| 修改 | `server/director/skills/reverse-result-synthesis.skill.ts`        | 消费 story；把 dialogue/prosody 改为可选；写出剧情事件 / 关系 / 段落与结构校验                  |
| 修改 | `server/director/skills/reverse-finished-video-analysis.skill.ts` | 总控接入 story；dialogue/prosody 改为可选 `consumes`，无音轨不整体失败                    |
| 修改 | `server/director/reverse-skill-pipeline.ts`                       | 输出 `storyPath / storyEventCount / storyBeatCount`                       |
| 修改 | `server/reverse-lab.ts`                                           | 同步 `ReverseSkillRunRef.outputs` 剧情字段                                    |
| 新增 | `tools/p0c2/run_p0c2_tests.ts`                                    | 37 项自动化验收                                                               |
| 新增 | `tools/p0c2/dump_registry.ts`                                     | 注册表快照                                                                   |
| 新增 | `tools/p0c2/run_p0c2_director_read_test.ts`                       | 导演工作区读取剧情结果验证                                                           |

未修改四份冻结合同，未新增 Amendment，未启动 B-03，未改模型配置 / API Key，未执行任何 Git 写操作。

### A2. 注册信息



```
skillId        = executable:reverse-story-beat-analysis
domain         = reverse-analysis
source.kind    = builtin
metadata.official = true
status         = active
enabled        = true
handler        = 真实函数（非占位）
dependsOn      = shot-boundary, scene-segmentation
consumes       = dialogue-context, prosody-performance（可选数据依赖）
```

注册表实测：官方反推技能 **9 项 / 7 active / 2 disabled**。story 的 `source.ref` 指向真实文件 `server/director/skills/reverse-story-beat-analysis.skill.ts`。

### A3. Handler 的真实执行入口

Handler 按以下顺序执行：



1. 校验 `videoPath` 属于当前作品目录，计算视频 SHA-256；

2. 读取镜头 `structure.json`、场景 `scenes.json`；

3. 可选读取对白 `dialogue_context.json`、声学 `prosody_performance.json`；

4. 逐条 ASR 对白生成候选事件，建立 shot/scene/dialogue 证据映射；

5. 没有对白事件时，才从场景边界生成画面变化候选；

6. 生成时间先后关系，并校验非法引用、自引用、重复关系、环；

7. 按场景边界生成候选段落；

8. 写出 `story_beats.json`，同时写 `skill-story-beat-analysis.json` 执行信封。

没有按固定秒数分段，没有把连续镜头直接合并成事件，没有通过关键词匹配假装技能执行。

### A4. 数据结构与状态

输出文档 `story_beats.json` 包含：



* `events[]`：`eventId / eventType / description / participants / actions / consequences / startTime / endTime / shotIds / sceneIds / dialogueIds / evidenceRefs / causalRelations / confidence / status / unknowns`

* `relations[]`：`relationId / sourceEventId / targetEventId / relationType / evidenceRefs / confidence / status`

* `beats[]`：`beatId / title / eventIds / startTime / endTime / narrativeFunction / openingCondition / turningPoint / endingCondition / characterChanges / conflictChanges / informationChanges / evidenceRefs / confidence / status / unknowns / boundaryBasis / containsCrossSceneEvent`

* `validation`：事件数、关系数、段落数、证据完整率、时间越界、关系合法性、环检测、语义状态

* `unknowns`：未解决事件 / 关系 / 段落、说话人未知、语义阻塞、重复对白 ID、无效证据引用

* `semantic`：`status=BLOCKED_SEMANTIC_MODEL`、`modelCalled=false`、阻塞原因与待补能力

状态只用 `CONFIRMED / CANDIDATE / NEEDS_REVIEW / BLOCKED_SEMANTIC_MODEL / UNKNOWN`。本任务所有剧情事件均为 `CANDIDATE`，没有升级为 `CONFIRMED`。

### A5. 失败与降级策略



| 场景               | 行为                                                |
| ---------------- | ------------------------------------------------- |
| 无有效镜头            | `FAILED / NO_VALID_SHOTS`                         |
| 无有效场景            | `INSUFFICIENT_EVIDENCE`                           |
| 无音轨 / 无对白        | 不生成对白事件；用场景变化候选兜底，技能仍可 `SUCCEEDED`                |
| 无效 shot/scene 引用 | 保留候选，标 `NEEDS_REVIEW` + `invalidEvidenceRefs`     |
| 事件时间越界           | 时间 clamp 到视频范围，标 `OUT_OF_BOUNDS` + `NEEDS_REVIEW` |
| 同一对白 ID 多事件      | 生成 `CONTRADICTS` 关系，事件标 `NEEDS_REVIEW`            |
| 关系非法 / 环         | 图校验失败，所有事件退回 `NEEDS_REVIEW`                       |
| 语义模型不可用          | 明确 `BLOCKED_SEMANTIC_MODEL`，不生成因果 / 动机 / 反转结论     |

### A6. 与 Synthesis 的接口

`reverse-result-synthesis` 新增：



* `analysis.story`：剧情产物摘要

* `analysis.storyEvents`：完整候选事件数组

* `analysis.storyRelations`：完整关系数组

* `analysis.storyBeats`：完整候选段落数组

* `validation.storyStructure`：事件 / 关系 / 段落计数、证据完整率、时间越界、关系合法性、环检测、语义状态

* `unknowns.storyStructure`：候选事件数、待复核事件数、候选段落数、语义阻塞原因

Synthesis 对 dialogue/prosody 改为可选：无音轨时仍能汇总镜头、场景和剧情事件；`audioStatus=UNAVAILABLE`，但不会伪造对白或声学。



***

## B. 自动化测试

### B1. 结果



```
命令：P0C2_LAB="$PWD/.p0c2_lab" npx tsx tools/p0c2/run_p0c2_tests.ts
结果：37 / 37 通过
证据：docs/evidence/p0c2/p0c2_tests.json
日志：docs/evidence/p0c2/p0c2_test_stdout.txt
```

### B2. 覆盖的 18 类边界



| #  | 边界                 | 结果                                         |
| -- | ------------------ | ------------------------------------------ |
| 1  | 单场景多个剧情事件          | PASS                                       |
| 2  | 单个事件跨越多个场景         | PASS                                       |
| 3  | 多镜头共同支持一个事件        | PASS                                       |
| 4  | 一个镜头为多个事件提供不同证据    | PASS                                       |
| 5  | 时间先后存在，但不能确认因果     | PASS：只有 BEFORE，没有 CAUSES                   |
| 6  | 有对白但上下文不足          | PASS：说话人 / 意图 / 潜台词保留 UNKNOWN              |
| 7  | 无音轨仍生成画面事件候选       | PASS：3 个视觉候选                               |
| 8  | 无对白不生成虚假对白事件       | PASS：dialogueIds 全空                        |
| 9  | 模型不可用确定性层仍运行       | PASS：modelCalled=false，仍产出候选               |
| 10 | 语义结论明确 BLOCKED     | PASS                                       |
| 11 | 模型返回无效证据引用时拒绝确认    | PASS：`invalidEvidenceRefs` + NEEDS\_REVIEW |
| 12 | 事件时间越界             | PASS：clamp + OUT\_OF\_BOUNDS               |
| 13 | 事件关系非法引用           | PASS：`MISSING_TARGET`                      |
| 14 | 事件关系循环             | PASS：`RELATION_CYCLE`                      |
| 15 | 段落边界缺乏证据时保留候选      | PASS：`SCENE_BOUNDARY_ONLY` + CANDIDATE     |
| 16 | 多个事件存在证据冲突         | PASS：`CONTRADICTS` + NEEDS\_REVIEW         |
| 17 | 空视频 / 无有效镜头 / 损坏素材 | PASS：无镜头 FAILED；损坏素材链路 FAILED              |
| 18 | 与 P0-C / P0-C1 兼容  | PASS：旧技能 ID 仍注册、旧 6 步证据可读；旧测试脚本未重跑         |

### B3. 测试真实性说明



* 合成边界用例走 `runDirectorTask`，真实经过 Dispatcher；story 的 `dependsOn` 会真实执行镜头 / 场景技能，然后执行剧情技能。

* 关系非法引用 / 循环 / 重复使用导出的 `validateStoryGraph` 做边界校验；主链正常生成的关系另行通过真实 handler 产物检查。

* 空镜头失败用例额外直接调用真实 handler，确认 `FAILED / NO_VALID_SHOTS`，因为 Dispatcher 会先被场景依赖阻断。

* 真实中文对白与无音轨用例走完整 `runReverseSkillPipeline`，真实经过 `shot → scene → dialogue → prosody → story → synthesis → controller`。

### B4. 类型检查

`npx tsc --noEmit` 仍只有 P0-B 既有的 2 个错误：



```
server/p0b/shot-structure.ts(337/338)
```

P0-C2 新增代码没有新增类型错误。



***

## C. 真实素材验证

### C1. 有对白中文短剧



| 项目           | 值                                                                  |
| ------------ | ------------------------------------------------------------------ |
| 素材           | `2026-11-25_ATing微电影…7712040941637859688.mp4`                      |
| 视频 SHA-256   | `d0bdff747c14e2216e00b526dd0826cbf09dabc13f058a568dc42eafbf9c2a8a` |
| 时长           | 32.669 秒                                                           |
| 音频 SHA-256   | `c5b4981c456c24d0d81842eff470e608b3e70dd58431e795b313a7f19766da82` |
| ASR          | SenseVoice 本地网关（sensevoice），5 窗口                                   |
| 镜头 / 场景 / 对白 | 13 / 4 / 5                                                         |
| 剧情事件         | 5 个候选事件                                                            |
| 事件关系         | 4 条 BEFORE                                                         |
| 候选段落         | 4 个                                                                |
| 已确认事件        | 0                                                                  |
| 语义状态         | BLOCKED\_SEMANTIC\_MODEL                                           |
| 证据完整率        | 5/5 事件有证据引用；100%                                                   |

事件与证据对应：



| 事件  | 时间           | 对白  | 镜头      | 场景        | 状态        |
| --- | ------------ | --- | ------- | --------- | --------- |
| E01 | 0–6.53       | D01 | S01–S03 | SC01      | CANDIDATE |
| E02 | 6.53–13.07   | D02 | S03–S06 | SC01–SC02 | CANDIDATE |
| E03 | 13.07–19.6   | D03 | S06–S09 | SC02–SC03 | CANDIDATE |
| E04 | 19.6–26.14   | D04 | S09–S12 | SC03–SC04 | CANDIDATE |
| E05 | 26.14–32.669 | D05 | S12–S13 | SC04      | CANDIDATE |

E02/E03/E04 跨场景是真实时间轴结果，不是链路错误；`linkedSceneId=null` 被保留为 “跨场景”，没有强行补一个场景 ID。

关系只有 `BEFORE`，没有 `CAUSES / REVEALS / ESCALATES / RESOLVES / PARALLELS`。时间先后没有被写成因果。

4 个段落均由场景边界生成，`narrativeFunction / openingCondition / turningPoint / endingCondition` 全为 `UNKNOWN`，`boundaryBasis=SCENE_BOUNDARY_ONLY`，`containsCrossSceneEvent` 如实标为 true。

### C2. 无音轨副本



| 项目           | 值                                                                  |
| ------------ | ------------------------------------------------------------------ |
| 视频 SHA-256   | `d38154224d0c0fbf93d6234246550c4ea90eb0d9816896853530023e9837ac83` |
| 时长           | 32.666667 秒                                                        |
| hasAudio     | false                                                              |
| 镜头 / 场景 / 对白 | 13 / 4 / 0                                                         |
| 画面事件候选       | 3 个 `VISUAL_SCENE_TRANSITION_CANDIDATE`                            |
| 事件关系         | 2 条 BEFORE                                                         |
| 候选段落         | 4 个                                                                |
| 对白事件         | 0                                                                  |
| 语义状态         | BLOCKED\_SEMANTIC\_MODEL                                           |

无音轨时，对白 / 声学技能返回证据不足，但 story 不依赖它们硬阻塞；仍然用镜头 / 场景生成画面候选，synthesis 与总控继续完成，最终 `REVIEW_REQUIRED`，没有整体失败。

### C3. 关键产物



* 真实对白 story：`docs/evidence/p0c2/success/story_beats.json`

* 真实对白 reverse\_result：`docs/evidence/p0c2/success/reverse_result.json`

* 真实对白总控：`docs/evidence/p0c2/success/finished_video_analysis.json`

* 真实对白音频证据：`docs/evidence/p0c2/success/audio_evidence.json`

* 真实对白音轨：`docs/evidence/p0c2/success/audio_track.mp3`

* 无音轨 story：`docs/evidence/p0c2/no_audio/story_beats.json`

* 无音轨 reverse\_result：`docs/evidence/p0c2/no_audio/reverse_result.json`

* 素材元数据：`docs/evidence/p0c2/source_metadata.json`

* SHA-256 清单：`docs/evidence/p0c2/p0c2_artifact_ledger.json`



***

## D. 业务闭环

### D1. 离线真实链路

有对白真实运行：



```
shot-boundary          SUCCEEDED
scene-segmentation     SUCCEEDED
dialogue-context       SUCCEEDED
prosody-performance    SUCCEEDED
story-beat-analysis    SUCCEEDED（输出文档 SUCCEEDED_WITH_SEMANTIC_BLOCKED）
result-synthesis       SUCCEEDED
finished-video-analysis NEEDS_REVIEW
pipeline               REVIEW_REQUIRED
```



* 真实经过 Dispatcher：7 步均进入审计。

* 真实进入 `reverse-result-synthesis`：`analysis.storyEvents=5`、`storyRelations=4`、`storyBeats=4`。

* 真实持久化：`story_beats.json`、`reverse_result.json`、`finished_video_analysis.json` 均存在。

* 导演工作区读取：`getDirectorWorkspaceForReverseItem` 能读到 13 镜、4 场、5 事件、4 关系、4 段落，`storySemanticStatus=BLOCKED_SEMANTIC_MODEL`，PASS。

* 审计：`docs/evidence/p0c2/audit/success_audit_task.json`，7 步记录完整。

无音轨真实运行：



```
dialogue-context       INSUFFICIENT_EVIDENCE
prosody-performance    INSUFFICIENT_EVIDENCE
story-beat-analysis    SUCCEEDED
result-synthesis       SUCCEEDED（audioStatus=UNAVAILABLE）
finished-video-analysis NEEDS_REVIEW
pipeline               REVIEW_REQUIRED
```

这说明 “可选音频缺失” 不会让画面 / 剧情链路整体失败。

### D2. 在线 4000 实例：UNVERIFIED

按任务边界没有重启用户正在使用的 4000 服务，也没有用临时端口冒充正式实例。

只读检查显示当前进程 PID `51019` 仍在运行旧注册表：



```
GET /api/reverse-lab/skills/official
count=9, active=4, disabled=5
story = disabled
```

因此：



* **代码 / 离线 Registry / Dispatcher / Synthesis / 持久化 / 导演读取：PASS**

* **在线 4000 HTTP 运行实例加载 P0-C2 注册表：UNVERIFIED**

* 在线 UI 能否看到 story active、能否从正式接口触发剧情技能：本轮不得判 PASS。

这是当前业务闭环的唯一未闭环点，必须等产品负责人允许重启或安排正式发布窗口后再验收。



***

## E. 风险与遗留问题

### 状态清单



| 项目                               | 状态                               |
| -------------------------------- | -------------------------------- |
| Manifest / Registry / 真实 Handler | **PASS**                         |
| 统一 Dispatcher 调度与审计              | **PASS**                         |
| 确定性事件候选与证据映射                     | **PASS**                         |
| 事件关系图校验（非法引用 / 重复 / 环）           | **PASS**                         |
| 候选段落与边界保留                        | **PASS**                         |
| dialogue/prosody 可选、无音轨降级        | **PASS**                         |
| synthesis 消费 story 并持久化          | **PASS**                         |
| 导演工作区读取                          | **PASS**                         |
| 37 项自动化测试                        | **PASS（37/37）**                  |
| 真实有对白素材跑通                        | **PASS（候选层）**                    |
| 真实无音轨素材跑通                        | **PASS（画面候选层）**                  |
| 语义剧情理解                           | **BLOCKED（模型未调用）**               |
| 人物关系 / 动机 / 潜台词 / 情绪             | **BLOCKED / NOT\_CLAIMED**       |
| 因果 / 揭示 / 反转 / 冲突升级关系            | **BLOCKED（未生成）**                 |
| 叙事段落功能 / 转折点                     | **PARTIAL（只有场景边界候选，全部 UNKNOWN）** |
| 完整剧情结构还原                         | **不得判 PASS（仅候选）**                |
| 在线 4000 实例加载 P0-C2               | **UNVERIFIED（未重启）**              |
| 历史 P0-C1 测试脚本按 6 步计数             | **UNVERIFIED（未重跑；新链为 7 步）**      |
| P0-C2 新增代码类型检查                   | **PASS（无新增错误）**                  |
| P0-B 既有 2 个类型错误                  | **既存问题，不计 P0-C2 FAIL**           |

### 明确风险



1. **语义层仍未实现。** 事件类型只来自台词语用线索和场景变化，不能说明 “人物为什么这样做”“这场冲突是否升级”“这句话是不是反转”。这些全部保留在 `unknowns` 与 `BLOCKED_SEMANTIC_MODEL`。

2. **段落不是叙事段落。** 当前段落边界来自场景边界，`narrativeFunction / turningPoint` 全 UNKNOWN。它只能叫 “候选段落”，不能叫完整叙事结构。

3. **有对白时没有生成画面事件。** 当前策略是：有对白事件时不做画面事件兜底，避免把镜头结构冒充剧情；代价是画面里的行为 / 动作没有独立事件候选。语义模型可用后需要补这一层。

4. **BEFORE 是时间事实，不是因果。** 4 条 BEFORE 为 CONFIRMED 只表示时间先后；`CAUSES / ENABLES` 未生成。

5. **可视化事件跨场景导致段落&#x20;**`containsCrossSceneEvent`**&#x20;普遍为 true。** 无音轨时 3 个场景切换事件本身跨两个场景，因此 4 个候选段落都标了跨场景事件；这是边界候选的真实状态，不是叙事结论。

6. **旧 P0-C1 测试脚本未重跑。** 其断言 “6 步” 与新链 “7 步” 不一致；本轮只验证旧 6 步证据可读、旧技能 ID 仍注册。不能把旧测试脚本未重跑说成兼容性全 PASS。

7. **在线 4000 未加载新注册表。** 这是发布 / 重启问题，不是代码执行结果；本轮没有越界重启。



***

## 证据索引



```
docs/evidence/p0c2/
├── p0c2_tests.json                 37/37 自动化结果
├── p0c2_test_stdout.txt            测试原始输出
├── p0c2_run_summary.json           真实/无音轨/损坏素材运行摘要
├── p0c2_registry.json              9/7/2 注册表快照
├── p0c2_director_read.json         导演工作区读取结果
├── p0c2_live_http_catalog.json     当前 4000 旧注册表只读快照
├── source_metadata.json            素材 SHA/音频 SHA/ASR/计数
├── p0c2_artifact_ledger.json       证据文件 SHA-256 清单
├── p0c2_tsc.txt                    类型检查原始输出
├── success/                        有对白真实产物
├── no_audio/                       无音轨真实产物
├── fixtures/                       边界 fixture 的 story 产物
└── audit/                          两次真实运行的 7 步审计
```



***

## 停止点

P0-C2 代码、自动化测试、真实素材验证与证据已提交。

没有继续扩展语义模型、没有启动 B-03、没有修改正式剧库、没有重启 4000、没有执行 Git 写操作。

等待产品负责人验收；在线 4000 的注册表加载需在获得允许后单独安排。