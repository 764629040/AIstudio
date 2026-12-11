# P0-C3 实施报告：人物身份与跨镜头连续性分析官方技能

**项目：** AIstudio

**任务：** P0-C3 / `executable:reverse-character-continuity-analysis`

**所属领域：** `reverse-analysis`

**报告日期：** 2026-12-11

**当前状态：** 阶段性交付，等待产品负责人验收；不自行进入下一阶段。

## 结论先行

本轮把 P0-C3 建成了一个**可真实执行、可回溯证据、但不宣称人物身份**的确定性分析层：



* 官方技能已注册并有真实 Handler，注册表为 **9 总 / 8 active / 1 disabled**；唯一 disabled 是 `audiovisual-language`。

* 真实调度链扩展为 **8 步**：镜头 → 场景 → 对白 → 声学 → 剧情事件 → **人物连续性** → 汇总 → 总控。

* 两个独立真实视频完成全链路：A（ATing 无音轨副本）**13 镜 / 4 场 / 13 帧 / 14 人物实例 / 1 身份候选 / 13 关系**；B（云南续集 15 秒片段）**4 镜 / 1 场 / 4 帧 / 15 人物实例 / 0 身份候选 / 8 关系**。

* 所有人物实例都有真实帧路径、SHA-256、镜头 / 时间归属和证据引用；两视频的 `frameEvidencePassRate=1`、`evidenceTraceable=true`、`identityNeverConfirmed=true`。

* **人物身份语义判断仍为&#x20;**`NOT_IMPLEMENTED`：没有真实人脸识别、姓名识别、社会关系、剧情角色、动机或情绪判断；身份候选最多 `CANDIDATE`。

* 自动化测试 **31/31 通过**；P0-C2 原有回归在当前 8 步链路上 **37/37 通过**。

* 当前能力边界：**确定性人物视觉证据与候选组织 PASS；人物身份识别 BLOCKED；完整人物语义理解 BLOCKED。**

因此，本轮可以按 “确定性工程闭环 + 阶段性能力交付” 接受，但不能认定 “人物身份与跨镜头连续性分析能力已经完整建成”。



***

## A. 代码实现

### A.1 新增文件



| 文件                                                                                                                                        | 作用                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/p0b/character-vision.swift`                                                                                                       | 本机 macOS Vision 检测器。读取图片列表，执行 `VNDetectHumanRectanglesRequest`、`VNDetectFaceRectanglesRequest`，并在人体 / 人脸裁剪上计算颜色直方图、均值 RGB、`VNGenerateImageFeaturePrintRequest` 特征打印距离。输出逐帧检测结果与全局 `featurePairs`。 |
| `server/p0b/character-vision.ts`                                                                                                          | Node 调用层。通过临时 JSON 调用本机 `swift`，解析输出；非 macOS、无 `swift`、进程失败时返回 `available:false` 与明确 reason，不生成假实例。                                                                                               |
| `server/director/skills/reverse-character-continuity-analysis.skill.ts`                                                                   | 真实技能 Handler + 纯函数 `associateCharacterInstances`、`validateCharacterContinuityGraph`、`createFeaturePairIndex`。负责实例、外观状态、身份候选、连续性关系的建立与校验。                                                          |
| `tools/p0c3/run_p0c3_tests.ts`                                                                                                            | P0-C3 自动化验收。覆盖真实 Handler、Dispatcher、Synthesis、持久化、真实素材与历史兼容。                                                                                                                                      |
| `tools/p0c3/probe.ts`、`tools/p0c3/registry_probe.ts`、`tools/p0c3/run_full_a.ts`、`tools/p0c3/run_full_b2.ts`、`tools/p0c3/dump_evidence.ts` | 独立 Handler 探针、注册表探针、真实视频全链运行与证据生成工具。                                                                                                                                                              |

### A.2 修改文件



| 文件                                                                | 修改内容                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/director/skills/reverse-official-catalog.ts`              | 移除 character-continuity 的 disabled 占位；保留 `audiovisual-language` 一个 disabled。                                                                                                                                                                                               |
| `server/director/register-builtin.ts`                             | 注册 `executable:reverse-character-continuity-analysis`；Manifest 为 `domain=reverse-analysis`、`source.kind=builtin`、`metadata.official=true`、`status=active`、`enabled=true`、真实 function handler。                                                                              |
| `server/director/skills/reverse-result-synthesis.skill.ts`        | `dependsOn` 增加 character；写入 `analysis.characterVisualInstances`、`characterIdentityCandidates`、`characterContinuityRelations`、`characterAppearanceStates`、`analysis.character` 摘要、`validation.characterContinuity`、`unknowns.characterContinuity`、`evidence.characterPath`。 |
| `server/director/reverse-skill-pipeline.ts`                       | outputs 增加 `characterPath / characterInstanceCount / characterIdentityCandidateCount / characterRelationCount`。                                                                                                                                                            |
| `server/director/skills/reverse-finished-video-analysis.skill.ts` | 总控要求 character 产物；增加 character 状态、counts、gaps 与最终状态判断。人物身份候选为零时，缺口文案明确为 “没有可靠身份候选，身份保持 UNKNOWN”。                                                                                                                                                                           |
| `server/reverse-lab.ts`                                           | `ReverseSkillRunRef.outputs` 增加 character 字段；导演工作区读取 `reverseResult` 时自动带出。                                                                                                                                                                                                |
| `tools/p0c2/run_p0c2_tests.ts`                                    | 只适配注册表计数 9/7/2→9/8/1、链路 7→8 步；未改变 P0-C2 业务逻辑。                                                                                                                                                                                                                              |

### A.3 关键实现选择



* 复用现有 `SkillRegistry / Dispatcher / Kernel / Audit`，没有新建第二套技能系统。

* 复用现有镜头结构、场景分段、关键帧 JPEG、P0-C2 story 产物；P0-C2 story 只读，前后 SHA-256 校验。

* 修正真实全链关键帧解析：`keyframeRels` 可能写成 `ITEM/shots/S01.jpg`，而实际文件在 `shot-boundary/shots/S01.jpg`。`resolveFramePath` 现在按 “作品目录、去掉 item 前缀、结构目录、结构目录 /shots、反推库目录” 依序解析，且只允许作品目录内路径。

* Vision 返回的人体框可能出现 `x+width>1` 或 `y+height>1`；标准化框裁剪到 `[0,1]` 后再校验，保留原始像素框转换，不补框。

* 身份候选只由 “人脸特征强相似 + 跨镜头 + 双方不是 TOO\_SMALL/UNKNOWN” 的 `SAME_CHARACTER_CANDIDATE` 连通分量产生；人体特征和颜色直方图不进入身份聚类。

* 过小人物即使人脸特征距离低，也只生成 `UNKNOWN` 关系，不进入身份候选。



***

## B. 能力真实性

### B.1 真实计算的部分

本轮使用的是**本机 macOS Vision 系统框架**，不是云端视觉 API，也不是语义模型：



* `VNDetectHumanRectanglesRequest`：真实人体矩形检测。

* `VNDetectFaceRectanglesRequest`：真实人脸矩形检测；人脸可见时记录 `faceBox` 与人脸捕获质量。

* `VNGenerateImageFeaturePrintRequest`：在人体 / 人脸裁剪区域计算特征打印；用于候选比较，不作为已知人脸库识别。

* 颜色直方图与均值 RGB：在裁剪区域计算，仅用于候选排序补充，不进入身份聚类。

* 帧证据：真实关键帧文件路径、SHA-256、镜头时间、标准化框、像素框。

这些能力在本机 macOS 上真实执行；两个视频的 13/4 张关键帧均得到实际 Vision 返回，没有固定样例、模拟框或硬编码人物数量。

### B.2 明确未实现的部分

以下能力在 `semantic.status` 中统一标记为 `NOT_IMPLEMENTED`：



* 真实人脸识别 / 已知人脸库比对。

* 人物姓名识别。

* 人物社会关系确认。

* 人物剧情角色判断。

* 人物动机、性格、情绪判断。

* 人物身份变化判断。

* 服装、发型、配饰、身体朝向、姿态的语义识别。

* 说话人与画面人物的自动绑定。

因此：



* `CharacterIdentityCandidate` 只是系统内部候选标识，不是真实人物身份。

* `SAME_CHARACTER_CANDIDATE` 只表示 “人脸特征打印距离低 + 跨镜头”，不是 “确认同一人”。

* 没有真实人脸识别或人工确认时，`CONFIRMED` 身份数量必须为 0。

* `CharacterAppearanceState.clothing/hairstyle/bodyOrientation/pose` 全部为 `UNKNOWN`；`accessories` 为空数组。

* `occlusionStatus` 只能标记 `PARTIAL_FRAME`（人体框接触画面边缘）或 `UNKNOWN`，不假装估计遮挡比例。

### B.3 当前能力边界



| 能力           | 状态                         | 说明                                |
| ------------ | -------------------------- | --------------------------------- |
| 人物 / 人脸检测    | PASS（本机 macOS）             | 真实 Vision 返回；Windows/Linux 没有该路径。 |
| 人物视觉实例       | PASS                       | 位置、大小、人脸可见性、边缘接触、框、帧证据。           |
| 视觉特征提取       | PASS                       | 颜色直方图、均值 RGB、特征打印距离。              |
| 跨镜头候选        | PASS                       | 人脸强相似、可能重现、位置连续、冲突。               |
| 身份语义         | BLOCKED / NOT\_IMPLEMENTED | 姓名、关系、角色、动机、身份变化均未判定。             |
| 服装 / 发型 / 姿态 | BLOCKED                    | 字段保留 UNKNOWN，不伪造观察。               |
| 说话人绑定        | BLOCKED（不在本任务范围）           | P0-C2 说话人仍为 UNKNOWN；不自动绑定人物实例。    |
| 云端视觉 API     | 未接入                        | 符合任务边界。                           |
| 语义模型         | 未接入                        | 符合任务边界。                           |



***

## C. 自动化测试

执行：



```
npx tsx tools/p0c3/run_p0c3_tests.ts
```

结果：**31/31 通过，0 失败**。证据：`docs/evidence/p0c3/p0c3_tests.json`。

测试覆盖真实 Handler、真实 Dispatcher、真实 Synthesis、真实持久化、真实素材和导演工作区读取；纯函数校验只作为补充。

### C.1 任务书 23 类覆盖映射



| #  | 要求                     | 对应检查                                                   | 结果                                          |
| -- | ---------------------- | ------------------------------------------------------ | ------------------------------------------- |
| 1  | 单镜头单人物                 | `p0c3.single_shot_single_person`                       | PASS                                        |
| 2  | 单镜头多人物                 | `p0c3.single_shot_multiple_people`                     | PASS                                        |
| 3  | 多镜头同一人物候选              | `p0c3.multi_shot_same_candidate`                       | PASS（CANDIDATE，非 CONFIRMED）                 |
| 4  | 外观相似但身份不同歧义            | `p0c3.similar_people_ambiguity`                        | PASS（单镜头人群不生成跨镜头身份）                         |
| 5  | 同一人物更换服装               | `p0c3.clothing_change_not_invented`                    | PARTIAL：自动化边界 PASS；真实换装识别 BLOCKED           |
| 6  | 同一人物更换发型 / 角度          | `p0c3.hair_angle_not_invented`                         | PARTIAL：发型 / 角度字段保持 UNKNOWN；真实识别 BLOCKED    |
| 7  | 人物被遮挡                  | `p0c3.occlusion_preserved`                             | PASS（PARTIAL\_FRAME=2）                      |
| 8  | 人物部分出画                 | `p0c3.partial_out_of_frame`                            | PASS（PARTIAL\_HUMAN\_RECT\_VISIBLE=1）       |
| 9  | 人物过小无法识别               | `p0c3.too_small_unknown`                               | PASS（TOO\_SMALL=1，且不进入身份候选）                 |
| 10 | 跨场景人物重新出现              | `p0c3.cross_scene_reappearance_candidate`              | PASS（A 的 CC01 跨 SC01/SC03）                  |
| 11 | 同一场景多个相似人物             | `p0c3.same_scene_crowd_no_confirmed`                   | PASS（不生成 CONFIRMED）                         |
| 12 | 帧文件不存在                 | `p0c3.frame_not_found`                                 | PASS（FRAME\_NOT\_FOUND）                     |
| 13 | 帧图像损坏                  | `p0c3.frame_decode_failed`                             | PASS（FRAME\_DECODE\_FAILED）                 |
| 14 | 人物检测能力不可用              | `p0c3.detector_unavailable_blocked`                    | PASS（BLOCKED\_CAPABILITY\_UNAVAILABLE，0 实例） |
| 15 | 无人物视频                  | `p0c3.no_people_empty_result`                          | PASS（空实例，合法输出）                              |
| 16 | 无音轨视频                  | `p0c3.no_audio_independent`                            | PASS（A 无音轨，character 仍 SUCCEEDED）           |
| 17 | 关联证据冲突                 | `p0c3.relation_conflict_preserved`                     | PASS（A 7 条 NEEDS\_REVIEW，身份未确认）             |
| 18 | 非法 visualInstanceId 引用 | `p0c3.invalid_instance_reference`                      | PASS（MISSING\_CANDIDATE\_INSTANCE）          |
| 19 | 非法时间范围                 | `p0c3.invalid_time_range`                              | PASS（TIME\_OUT\_OF\_BOUNDS）                 |
| 20 | 证据引用不可回溯               | `p0c3.evidence_not_traceable`                          | PASS（EVIDENCE\_FRAME\_NOT\_TRACEABLE）       |
| 21 | P0-C2 事件可读但不被修改        | `p0c3.story_readonly` / `P0C3_T09.story_readonly_hash` | PASS（前后 SHA 相同，storyReadOnly=true）          |
| 22 | Synthesis 正确汇总         | `p0c3.synthesis_persistence`                           | PASS（analysis/validation/unknowns 全写入）      |
| 23 | 历史反推结果兼容               | `p0c3.historical_result_compatible`                    | PASS（P0-C2 旧结果仍可读，无 character 字段不报错）        |

### C.2 额外链路检查



* `p0c3.registry.9.8.1`：9 总 / 8 active / 1 disabled。

* `p0c3.character.manifest`：官方、builtin、active、真实 handler、inputs/outputs/evidenceRequirements/failurePolicy 完整。

* `p0c3.dispatcher.order`：character 位于 story 之后、synthesis 之前；8 步顺序正确。

* `p0c3.full_chain.8steps`：A/B 两次真实全链均为 8 步。

* `p0c3.realA.character_succeeded` / `p0c3.realB.character_succeeded`：真实产物实例与证据可回溯。

* `p0c3.director_workspace_read`：导演工作区能读取 character 产物。

### C.3 P0-C2 回归

`npx tsx tools/p0c2/run_p0c2_tests.ts` 结果：**37/37 通过**。

证据：`docs/evidence/p0c3/p0c3_p0c2_regression.json`。

说明：仅将 P0-C2 原测试中的注册表计数 9/7/2、链路 7 步断言适配为 9/8/1、8 步；P0-C2 的故事事件逻辑、证据结构、无音轨降级和报告结论均未返工。



***

## D. 真实素材验证

两个独立真实视频副本均位于 `.p0c3_lab`，不写正式剧库。

### D.1 视频 A



| 项目                                  | 值                                                                                                        |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 来源                                  | P0-C2 无音轨真实副本（ATing 同源内容；有音轨原片 SHA 为 `d0bdff747c14e2216e00b526dd0826cbf09dabc13f058a568dc42eafbf9c2a8a`） |
| 视频 SHA-256                          | `d38154224d0c0fbf93d6234246550c4ea90eb0d9816896853530023e9837ac83`                                       |
| 大小 / 时长                             | 3,283,451 bytes / 32.666667s                                                                             |
| 音轨                                  | 无                                                                                                        |
| 镜头 / 场景                             | 13 镜 / 4 场                                                                                               |
| 关键帧处理                               | 13 张，全部解码并执行 Vision                                                                                      |
| 人物视觉实例                              | 14                                                                                                       |
| 身份候选                                | 1（`CC01`，`CANDIDATE`，confidence 0.59）                                                                    |
| 连续性关系                               | 13：SAME 1、POSSIBLE\_REAPPEARANCE 3、POSITION 2、IDENTITY\_CONFLICT 7                                       |
| 可见性分布                               | HUMAN\_RECT 2 / FACE\_ONLY 6 / PARTIAL\_HUMAN\_RECT 6                                                    |
| 无法识别实例                              | 0（按 TOO\_SMALL/UNKNOWN 计）                                                                                |
| 帧证据完整率                              | 1.0                                                                                                      |
| 身份确认数                               | 0                                                                                                        |
| `evidenceTraceable`                 | true                                                                                                     |
| 运行 ID                               | `p0c_1796991032385_umae40`                                                                               |
| 总控状态                                | NEEDS\_REVIEW（人物身份语义与剧情语义未完成）                                                                            |
| `character_continuity.json` SHA-256 | `52191ec08e647908c3249b6d3eba30c698d00ce8d0e6a701ba24cb652f1ec8f4`                                       |

A 的关键事实：



* S01 与 S10 各自检测到 2 个人物实例，满足 “多人物、多镜头、明显场景变化”。

* `CC01` 关联 `VI001`（S01/SC01）与 `VI010`（S10/SC03），人脸特征打印距离 0.2862，只到 `CANDIDATE`；unknowns 明确包含 `TRUE_IDENTITY / PERSON_NAME / SOCIAL_RELATION / STORY_ROLE / MOTIVE / FACE_RECOGNITION_UNAVAILABLE / MANUAL_CONFIRMATION_REQUIRED`。

* 7 条 `IDENTITY_CONFLICT` 保持 `NEEDS_REVIEW`；说明同场景邻镜位置接近但人脸差异大的情况没有被强行合并。

* 所有人物状态 `clothing/hairstyle/bodyOrientation/pose` 均为 `UNKNOWN`。

### D.2 视频 B



| 项目                                  | 值                                                                     |
| ----------------------------------- | --------------------------------------------------------------------- |
| 来源                                  | 云南续集 `01a23087-88fd-7476-9366-4db4463e5947.mp4`                       |
| 视频 SHA-256                          | `274f1fa18e4ed77101dbd75338618584a093d0338c018fad1b83b16538c8c172`    |
| 大小 / 时长                             | 18,115,469 bytes / 15.083333s                                         |
| 音轨                                  | 有                                                                     |
| 镜头 / 场景                             | 4 镜 / 1 场                                                             |
| 关键帧处理                               | 4 张，全部解码并执行 Vision                                                    |
| 人物视觉实例                              | 15                                                                    |
| 身份候选                                | 0                                                                     |
| 连续性关系                               | 8 条，全部 `POSITION_CONTINUITY / CANDIDATE`                              |
| 可见性分布                               | HUMAN\_RECT 11 / PARTIAL\_HUMAN\_RECT 1 / FACE\_ONLY 2 / TOO\_SMALL 1 |
| 无法识别实例                              | 1（TOO\_SMALL）                                                         |
| 帧证据完整率                              | 1.0                                                                   |
| 身份确认数                               | 0                                                                     |
| `evidenceTraceable`                 | true                                                                  |
| 运行 ID                               | `p0c_1796991051571_b0hfb4`                                            |
| 总控状态                                | NEEDS\_REVIEW（人物身份语义与剧情语义未完成）                                         |
| `character_continuity.json` SHA-256 | `6fd96b29595c8e369e6b40cf656d3a0b82d70ceeef189ff618358acbe02299bd`    |

B 的关键事实：



* 4 个镜头、15 个人物实例，S04 单帧出现 8 人，属于真实人群场景。

* 有 1 个 `TOO_SMALL` 人物、1 个 `PARTIAL_HUMAN_RECT_VISIBLE`、2 个 `FACE_ONLY_VISIBLE`；遮挡 / 部分出画 / 过小路径被真实触发。

* 该视频只分出 1 个场景，因此它**不能作为跨场景重新出现的证据**；跨场景由 A 的 `CC01`（SC01→SC03）覆盖。

* 由于没有可靠跨镜头人脸强相似，B 的身份候选为 0；8 条关系只是位置连续，不升级为身份。

* 过小人物即使人脸特征距离低，也被排除在身份候选之外；这是本轮修复的一个关键边界。

### D.3 证据文件

正式证据目录：`docs/evidence/p0c3/`

关键文件：



* `a/source_metadata.json`、`b/source_metadata.json`

* `a/character_continuity.json`、`b/character_continuity.json`

* `a/frame_evidence.json`、`b/frame_evidence.json`

* `a/frames/*.jpg`、`b/frames/*.jpg`

* `a/reverse_result.json`、`b/reverse_result.json`

* `a/finished_video_analysis.json`、`b/finished_video_analysis.json`

* `a/_skill_run.json`、`b/_skill_run.json`

* `p0c3_registry.json`

* `p0c3_director_read.json`

* `p0c3_business_closure.json`

* `p0c3_tests.json`

* `p0c3_p0c2_regression.json`

* `p0c3_artifact_ledger.json`



***

## E. 业务闭环

### E.1 真实 Dispatcher 调度

A/B 两次真实运行均完成 8 步：



1. `reverse-shot-boundary-analysis` — SUCCEEDED

2. `reverse-scene-segmentation` — SUCCEEDED

3. `reverse-dialogue-context-analysis` — A：INSUFFICIENT\_EVIDENCE（无音轨）；B：SUCCEEDED

4. `reverse-prosody-performance-analysis` — A：INSUFFICIENT\_EVIDENCE；B：SUCCEEDED

5. `reverse-story-beat-analysis` — SUCCEEDED

6. `reverse-character-continuity-analysis` — SUCCEEDED

7. `reverse-result-synthesis` — SUCCEEDED

8. `reverse-finished-video-analysis` — NEEDS\_REVIEW（语义缺口）

### E.2 审计



* A：`auditFileCount=5`。

* B：`auditFileCount=4`。

* 审计目录与文件清单见 `p0c3_business_closure.json`。

### E.3 Synthesis 汇总

A 的 `reverse_result.json` 已写入：



* `analysis.characterVisualInstances`：14

* `analysis.characterIdentityCandidates`：1

* `analysis.characterContinuityRelations`：13

* `analysis.characterAppearanceStates`：14

* `validation.characterContinuity`：含 `evidenceTraceable=true`、`identityNeverConfirmed=true`、`frameEvidencePassRate=1`

* `unknowns.characterContinuity`：`identitySemanticStatus=NOT_IMPLEMENTED`

* `evidence.characterPath`

B 的 `reverse_result.json` 同样写入 character 四类产物与 validation/unknowns，但身份候选为 0、关系为 8。

### E.4 导演工作区读取

`p0c3_director_read.json` 记录：



* A：14 实例 / 1 身份候选 / 13 关系 / 14 外观状态；`reverseSkillRun.outputs.characterPath` 可读。

* B：15 实例 / 0 身份候选 / 8 关系 / 15 外观状态；`reverseSkillRun.outputs.characterPath` 可读。

导演工作区读取的是真实 `reverse_result.json`，不是测试内存对象。



***

## F. 风险与遗留问题

### F.1 裁定



| 项目                    | 裁定                                   |
| --------------------- | ------------------------------------ |
| 官方技能注册与真实 Handler     | PASS                                 |
| 注册表 9/8/1 一致性         | PASS                                 |
| Dispatcher 8 步调度      | PASS                                 |
| 人物视觉实例                | PASS                                 |
| 身份候选 / 外观状态 / 连续性关系分离 | PASS                                 |
| 帧证据回溯                 | PASS                                 |
| 非法引用 / 时间 / 证据校验      | PASS                                 |
| 无人物、无关键帧、损坏帧、检测器不可用降级 | PASS                                 |
| 无音轨不影响人物分析            | PASS                                 |
| Synthesis 汇总与持久化      | PASS                                 |
| 导演工作区读取               | PASS                                 |
| 自动化测试                 | PASS（31/31）                          |
| P0-C2 回归              | PASS（37/37）                          |
| 真实视频 A                | PASS                                 |
| 真实视频 B                | PARTIAL：同场景多镜、遮挡、过小、人群已验证；未验证跨场景重新出现 |
| 人物身份语义                | BLOCKED / NOT\_IMPLEMENTED           |
| 服装 / 发型 / 姿态 / 遮挡程度   | BLOCKED                              |
| 说话人与人物绑定              | BLOCKED（不在本任务范围）                     |
| 在线 4000 实例            | UNVERIFIED（旧进程未重启）                   |
| TypeScript 类型检查       | PARTIAL：仅 P0-B 既有 2 个错误，P0-C3 无新增错误  |

### F.2 遗留问题



1. **本机 macOS Vision 是环境特定能力。** 当前在用户 Mac 上真实可用；如果生产服务迁到 Linux/Windows，人物检测路径会进入 `BLOCKED_CAPABILITY_UNAVAILABLE`，而不是自动降级为假结果。

2. **没有真实人脸识别。** `CC01` 只是特征打印距离 0.2862 的 `CANDIDATE`；不能把它说成 “确认同一人”。

3. **服装 / 发型 / 姿态没有识别能力。** 自动化只能验证 “不伪造”，不能验证 “同一人物换装后身份保持”。这是 P0-C3 的能力缺口，不是测试缺口。

4. **遮挡只到框级。** `PARTIAL_FRAME` 表示人体框接触画面边缘，不表示遮挡比例、遮挡物或遮挡关系。

5. **B 没有跨场景。** B 的镜头 / 场景结构为 4 镜 / 1 场，不能证明跨场景重新出现；A 的 CC01 已覆盖跨场景候选，但 A 是无音轨副本。

6. **P0-C2 画面行为缺口仍在。** 本轮只补人物视觉实例与连续性，不改变 P0-C2 的事件、关系、段落；有对白时画面行为事件缺口未修复。

7. **在线 4000 仍是旧进程。** PID 51019 未重启，HTTP 运行态与旧注册表状态仍为 UNVERIFIED。

8. **P0-C2 测试断言已适配。** 旧测试的 9/7/2、7 步断言改为 9/8/1、8 步；只改测试期望，不改 P0-C2 业务结果。

### F.3 边界遵守



* 未修改四份冻结合同。

* 未新增 Amendment。

* 未启动 B-03。

* 未修改正式剧库和正式作品。

* 未删除或覆盖历史证据。

* 未执行 Git add /commit/push /reset/clean；HEAD 仍为 `e3fbc0860b86c89c5ccd34d86220e58013615c08`。

* 未更改模型配置或 API Key。

* 未接入语义模型或云端视觉 API。

* 未重启 4000 端口服务。

* 未做 GUI 验收。

* 未扩展专业工作台或 DirectorKernel 自主规划。

* 未提前开发人物关系、动机、情绪或剧情身份识别。



***

## 最终回答

**系统能否从真实视频中发现人物视觉实例，谨慎地建立跨镜头人物连续性候选，并且让每一个判断都能回到原始画面证据？**

在当前 macOS 环境、当前两个真实视频上：**能发现真实人物视觉实例，能组织跨镜头候选，能回溯到原始帧证据，但没有确认任何人物身份。**

**P0-C3 的确定性工程闭环通过；人物身份语义与完整外观变化理解未通过。**

本轮按阶段性交付接受，等待产品负责人验收；不自行进入 P0-C4。