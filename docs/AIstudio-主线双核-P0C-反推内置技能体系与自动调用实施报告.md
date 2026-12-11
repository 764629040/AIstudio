# AIstudio・P0-C 反推内置技能体系建设与自动调用・实施报告



* 日期：2026-12-11

* 项目：`/Volumes/SD/VSCode/豆包/AIstudio`

* Git 基线：`e3fbc08`（本轮未执行任何 Git 写操作，HEAD 未变化）

* 正式剧库：`/Volumes/SD/VSCode/豆包/AI 短剧`（未修改）

* 测试隔离目录：`/Volumes/SD/VSCode/豆包/AIstudio/.p0c_lab/p0c_evidence_run`

* 证据目录：`docs/evidence/p0c/`

## 结论

**P0-C 最小可运行闭环：PASS。**

真实素材已完成「反推条目 → 官方技能发现 → 总控技能 → 镜头结构 → 场景划分 → 结果汇总 → 结构化结果回传 → 审计落盘」，29 项自动化检查全部通过；323 镜、203 场、逐镜 `sceneId` 绑定 323/323，时间轴完整覆盖 150.144s。

**同时存在明确 BLOCKED，不得合并成 “全部完成”：**



1. **反推界面上传类真实端到端自动触发：BLOCKED。** 自动调用代码已接入 `analyzeVideoIntoReverseLab`，但该入口依赖多模态模型完成原分析；当前模型额度 / 通道不可用，无法用真实上传任务证明 “进入反推任务后自动调用”。本轮没有用历史缓存冒充。

2. **5 个语义技能：BLOCKED。** story-beat、character-continuity、dialogue-context、prosody-performance、audiovisual-language 已按统一契约登记，但均为 `disabled`，没有 handler，也没有伪装成可执行能力。

3. `tsc --noEmit`**：非本轮引入的 2 个 P0-B 类型错误仍在**（`server/p0b/shot-structure.ts:337/338`）。本轮新增文件没有类型错误；运行时 `tsx` 与真实链路正常。未借 P0-C 顺手改动 P0-B。

## 一、统一技能基础设施

### 1.1 复用的现有运行时

没有新建独立技能引擎，直接复用：



* `server/director/skill-types.ts`：技能契约与 `SkillManifest`。

* `server/director/skill-registry.ts`：注册、查找、按域 / 能力发现。

* `server/director/dispatcher.ts`：按任务与依赖拓扑规划、执行、阻塞下游。

* `server/director/kernel.ts`：`WorkContext`、`runTask`、审计归属校验。

* `server/director/skill-audit.ts`：`_director_audit/<itemId>/task-<taskId>.json`。

### 1.2 本轮对契约的扩展

`SkillManifest` 新增可选字段：



* `domain`、`capabilities`、`applicableConditions`

* `executionMethod`、`evidenceRequirements`

* `failurePolicy`

* `enabled`

* `metadata`

`inputs` / `outputs` 继续承担输入输出 schema；`dependsOn` 继续承担依赖；`handler` 继续承担执行器；`status` 继续承担生命周期。

注册表新增：



* `listByDomain(domain)`

* `listByCapability(capability)`

并统一在 `matchByTags`、`candidatesForTask`、`planTask` 中过滤 `status === 'disabled'` 或 `enabled === false`。`registerExecutableSkill` 改为：`active` 技能必须有 handler；`disabled` 允许无 handler，但不会被调度。

### 1.3 三类技能的边界



| 类型     | 当前落点                                                                         | 是否可执行  | 说明                            |
| ------ | ---------------------------------------------------------------------------- | ------ | ----------------------------- |
| 官方内置技能 | `domain='reverse-analysis'`，`source.kind='builtin'`，`metadata.official=true` | 4 项可执行 | 产品初始化能力，不依赖学习                 |
| 学习型技能  | 原 `_learned_skills` 链路                                                       | 原样保留   | 本轮未把学习结果冒充官方技能                |
| 导演执行技能 | 原 `executable:*` 导演技能                                                        | 原样保留   | 与反推共享 registry/kernel，但不是同一个域 |

17 个导演知识 Markdown 未被登记为反推内置技能。

## 二、第一批 9 个官方反推技能



| # | skillId                                            | 状态             | 执行方式                               | 真实证据                                       |
| - | -------------------------------------------------- | -------------- | ---------------------------------- | ------------------------------------------ |
| 1 | `executable:reverse-finished-video-analysis`       | active / 可执行   | 读取上游产物，校验子技能完整后汇总总控结果              | `finished_video_analysis.json`             |
| 2 | `executable:reverse-shot-boundary-analysis`        | active / 可执行   | 真实 FFmpeg 扫描 + 切点判定 + 关键帧抽取        | `structure.json`、`shots/*.jpg`             |
| 3 | `executable:reverse-scene-segmentation`            | active / 可执行   | 读取上游 `structure.json`，按视觉指纹归并 / 分裂 | `scenes.json`、`structure_with_scenes.json` |
| 4 | `executable:reverse-result-synthesis`              | active / 可执行   | 合并 shot/scene，逐镜绑定 `sceneId`       | `reverse_result.json`                      |
| 5 | `executable:reverse-story-beat-analysis`           | disabled / 未实现 | 计划：多模态语义 + 事实 / 推断分离               | 无（blockedBy 已登记）                           |
| 6 | `executable:reverse-character-continuity-analysis` | disabled / 未实现 | 计划：人物聚类 + 服装 / 道具锚点                | 无（blockedBy 已登记）                           |
| 7 | `executable:reverse-dialogue-context-analysis`     | disabled / 未实现 | 计划：ASR 时间戳 + 说话人证据                 | 无（blockedBy 已登记）                           |
| 8 | `executable:reverse-prosody-performance-analysis`  | disabled / 未实现 | 计划：PCM/F0/RMS + 镜头对齐               | 无（blockedBy 已登记）                           |
| 9 | `executable:reverse-audiovisual-language-analysis` | disabled / 未实现 | 计划：镜头级构图 / 景别 / 节奏证据               | 无（blockedBy 已登记）                           |

注册入口：`server/director/register-builtin.ts`（4 个可执行 + 5 个 disabled 契约占位）。

实现文件：



* `server/director/skills/reverse-skill-common.ts`

* `server/director/skills/reverse-shot-boundary.skill.ts`

* `server/director/skills/reverse-scene-segmentation.skill.ts`

* `server/director/skills/reverse-result-synthesis.skill.ts`

* `server/director/skills/reverse-finished-video-analysis.skill.ts`

* `server/director/skills/reverse-official-catalog.ts`

## 三、真实执行链与结果

### 3.1 执行命令



```
P0C_LAB=/Volumes/SD/VSCode/豆包/AIstudio/.p0c_lab/p0c_evidence_run \
npx tsx tools/p0c/run_p0c_tests.ts
```

测试素材来自 P0-B 真实视频副本：

`/Volumes/SD/VSCode/豆包/AIstudio/.p0c_lab/p0c_evidence_run/.director_reverse_lab/P0C_S3/source.mp4`（150.144s，18MB）

没有引用 P0-B 历史分析 JSON 冒充结果。

### 3.2 调度链



```
reverse_full_analysis 任务
  └─ executable:reverse-shot-boundary-analysis   （真实 FFmpeg，51.885s）
      └─ executable:reverse-scene-segmentation    （20ms）
          └─ executable:reverse-result-synthesis  （8ms）
              └─ executable:reverse-finished-video-analysis（2ms）
```

依赖由各 manifest 的 `dependsOn` 声明，`planTask` 按拓扑展开；总控 handler 读取 `ctx.upstream`，没有在 handler 内手写调用顺序，也没有按关键词匹配技能。

### 3.3 产物与一致性



| 指标               | 结果                         |
| ---------------- | -------------------------- |
| 镜头数              | 323                        |
| 场景数              | 203                        |
| 汇总结果镜头数          | 323                        |
| 逐镜 `sceneId` 映射  | 323/323                    |
| 时间轴覆盖            | 150.144 / 150.144s，gap 0   |
| 最短 / 最长 / 平均镜头   | 0.119s / 2.377s / 0.46s    |
| <0.2s 短镜         | 32 个，全部保留并 `very_short` 标记 |
| 场景地点 UNKNOWN     | 203/203（无视觉证据不猜地点）         |
| 场景 NEEDS\_REVIEW | 7                          |
| 未绑定场景的镜头         | 0                          |

说明：`reverse_result.unknowns.unknownSceneCount = 0` 表示 “没有镜头找不到场景”，不是 “地点已知”；地点 / 时间 / 人物仍全部是 UNKNOWN。两者不可混读。

### 3.4 证据可回溯



* 每个镜头都有 `shotId`、`startSec/endSec`、`startFrame/endFrame`。

* 每个镜头有 `keyframeRels`，真实关键帧落在 `shots/`。

* `structure.json` 的 `validation` 通过：时间轴覆盖、无重叠、边界可回溯、短镜不丢、模糊边界声明。

* `scenes.json` 的 `validation` 通过：场景层级、时间连续、UNKNOWN 不强行命名、相邻误拆 / 跨景误并为 0。

* `reverse_result.json` 的三层校验通过：`shotStructure`、`sceneStructure`、`sceneMapComplete=true`。

## 四、自动调用与产品入口

### 4.1 已接入的位置

`server/reverse-lab.ts:3463`：反推作品保存后，动态导入 `runReverseSkillPipeline`，以该条目的真实 `videoPath` 执行技能链，并把 `reverseSkillRun` 引用写回条目。

设计要点：



* 动态导入，避免导演模块静态反向依赖反推主模块。

* 技能失败只记录失败引用，不删除已落盘作品。

* 失败时 `reverseSkillRun.status='FAILED'` 且有 `error`，不会伪装完成。

* 已有 `latest.json` 指针，不覆盖历史 run 目录。

### 4.2 新增只读 / 显式运行接口

`server.ts:3976`：



* `GET /api/reverse-lab/skills/official`

* `GET /api/reverse-lab/items/:id/skills/latest`

* `POST /api/reverse-lab/items/:id/skills/run`

隔离服务实测：



* `GET /api/reverse-lab/skills/official`：`count=9`，4 项 `implemented=true`，5 项 `disabled`。

* `GET /api/reverse-lab/items/P0C_S3/skills/latest`：`COMPLETED`，4 步全 `SUCCEEDED`，返回 4 个产物路径。

* `POST .../skills/run`：重新真实执行并返回 `COMPLETED`，生成新 run 目录，不覆盖旧证据。

### 4.3 未完成的端到端部分

`analyzeVideoIntoReverseLab` 本身必须先完成反推 AI 分析。当前模型账户额度不可用，真实 “上传视频 → 反推界面自动触发技能链” 无法执行。因此：



* 代码接入：已完成。

* API 显式运行：已实测通过。

* 真实上传端到端：**BLOCKED**，没有用 P0-B 缓存替代。

## 五、状态机与失败传播

复用 `SkillResult` 原状态机：

`NOT_FOUND / NOT_IMPLEMENTED / RUNNING / SUCCEEDED / FAILED / NEEDS_REVIEW / INSUFFICIENT_EVIDENCE`

失败探针（`P0C_FAIL`，不存在的视频）：



* 整体：`FAILED`

* 镜头技能：`FAILED`，原因明确为 “视频不存在或不属于当前作品”

* 下游：没有 `SUCCEEDED` 步骤

* 审计：仍写入 `_director_audit/P0C_FAIL/task-*.json`

说明：`NEEDS_REVIEW` 不会自动升级为成功；调度器会阻塞下游。场景技能对 7 个场景标 `NEEDS_REVIEW`，但结构本身完整，仍允许汇总；这些复核标记保留在结果中，不隐藏。

## 六、测试与回归



| 测试             | 结果                | 证据                                           |
| -------------- | ----------------- | -------------------------------------------- |
| P0-C 真实链路自动化   | 29/29 通过          | `docs/evidence/p0c/p0c_tests.json`           |
| 失败传播探针         | 通过                | `docs/evidence/p0c/p0c_failure_run.json`     |
| 导演读取反推结果       | 通过（323 镜 / 203 场） | `docs/evidence/p0c/p0c_director_read.json`   |
| 既有 Kernel 回归   | 15/15 通过          | 本轮命令输出                                       |
| 既有 Director 回归 | 23/23 通过          | 本轮命令输出                                       |
| `tsc --noEmit` | 2 个 P0-B 既有错误     | `server/p0b/shot-structure.ts:337/338`，非本轮引入 |

证据台账含每个 JSON 的 SHA-256：`docs/evidence/p0c/p0c_artifact_ledger.json`。

## 七、边界执行情况



| 边界               | 执行情况                                                            |
| ---------------- | --------------------------------------------------------------- |
| 不改四份冻结合同         | 未改                                                              |
| 不新增 Amendment    | 未新增                                                             |
| 不启动 B-03         | 未启动                                                             |
| 不改模型配置 / API Key | 未改                                                              |
| 不改正式剧库           | 未改，所有测试在 `.p0c_lab`                                             |
| 不覆盖历史证据          | 每次 run 新目录 + latest 指针；P0-B 证据未动                                |
| 不执行 Git 写操作      | `git status` 显示 HEAD 仍为 `e3fbc08`，未 add/commit/push/reset/clean |
| 不启动 P0-C 全面开发    | 只做首批结构技能 + 统一运行时                                                |
| 不新增页面 / 扩大工作台    | 未改 UI                                                           |
| 不安装新依赖           | 未安装                                                             |

## 八、下一阶段最小改造清单



1. **语义技能执行器**：在模型额度恢复后，为 5 个 disabled 技能逐个接 handler；没有证据时返回 `INSUFFICIENT_EVIDENCE`，不得直接输出结论。

2. **反推入口真实上传验证**：用独立账号 / 额度跑一次真实上传，确认 `reverseSkillRun` 自动出现在条目上；当前只能验证显式 API 与隔离 pipeline。

3. **导演读取接口**：让导演侧通过既有 `getReverseItem` / Kernel 读取 `reverseSkillRun.outputs.resultPath`，不复制第二套引擎。

4. **方法论文本接入**：沿用 P0-B 已定的最小方案，将 17 个 Markdown 作为 `DirectorMethod` 参考资料，而不是可执行技能；只在需要时注入 prompt，不冒充 `SkillManifest`。

5. **修掉 P0-B 两个类型错误**：单独小 patch，不与 P0-C 混在一起。

## 九、验收状态



| 项目                                                | 状态                                                                                                      |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 官方反推技能已注册                                         | PASS（9 项）                                                                                               |
| 技能可被发现                                            | PASS（`listByDomain('reverse-analysis')`）                                                                |
| 进入反推任务后自动调用                                       | 代码已接入；真实上传端到端 **BLOCKED**                                                                               |
| 总控组织多个子技能                                         | PASS                                                                                                    |
| 子技能真实执行                                           | PASS（FFmpeg 51.885s）                                                                                    |
| 技能间结构化结果传递                                        | PASS（`ctx.upstream`）                                                                                    |
| 保留镜头时间 / 帧位置 / 原视频证据                              | PASS                                                                                                    |
| UNKNOWN/NEEDS\_REVIEW/INSUFFICIENT\_EVIDENCE 状态有效 | PASS（状态机既有回归 + 失败探针）                                                                                    |
| 失败阻止错误结果冒充成功                                      | PASS（P0C\_FAIL 全链 FAILED）                                                                               |
| 反推结果可被 AI 导演读取                                    | PASS（`getDirectorWorkspaceForReverseItem` 已返回 `reverseSkillRun` + 323 镜完整结果，见 `p0c_director_read.json`） |

**总判定：PASS（最小闭环）；BLOCKED（真实上传端到端 + 5 个语义技能）。**

完成，停止，等待产品负责人验收。