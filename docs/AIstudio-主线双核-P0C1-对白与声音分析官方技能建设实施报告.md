# AIstudio・P0-C1：对白与声音分析官方技能建设实施报告

**项目：** `/Volumes/SD/VSCode/豆包/AIstudio`

**阶段：** P0-C1（P0-C 后续实施）

**完成时间：** 2026-12-11

**结论：** **PASS（注册 / 调度 / 真实 ASR / 真实声学 / 结构化回传 / 失败分支）**

**同时明确：** `REVIEW_REQUIRED`（说话人未识别、语义未推断）、`PARTIAL`（时间窗越界与空 ASR 未单独强迫）、`UNVERIFIED`（GUI 上传端到端未做）



***

## 一、本阶段实际交付

### 1. 两个官方内置技能已正式注册为可执行技能



| 项目                | dialogue-context-analysis                                 | prosody-performance-analysis                      |
| ----------------- | --------------------------------------------------------- | ------------------------------------------------- |
| skillId           | `executable:reverse-dialogue-context-analysis`            | `executable:reverse-prosody-performance-analysis` |
| domain            | `reverse-analysis`                                        | `reverse-analysis`                                |
| source.kind       | `builtin`                                                 | `builtin`                                         |
| metadata.official | `true`                                                    | `true`                                            |
| status / enabled  | `active` / `true`                                         | `active` / `true`                                 |
| handler           | 真实函数                                                      | 真实函数                                              |
| dependsOn         | shot-boundary、scene-segmentation                          | shot-boundary                                     |
| 真实执行              | FFmpeg 抽轨 + SenseVoice ASR + 镜头 / 场景映射                    | PCM RMS/F0 / 静音 / 语速 / 趋势 + 镜头 / 对白对齐             |
| 输出                | `dialogue_context.json`、`audio_evidence.json`、音轨与 SHA-256 | `prosody_performance.json`、音轨与 SHA-256            |

注册表实测：**官方反推技能 9 项 = 6 项 active + 3 项 disabled**。

从 P0-C 的 `reverse-official-catalog.ts` 中移除了 dialogue/prosody 两条 disabled 占位，保留 story-beat、character-continuity、audiovisual-language 三条 disabled。

### 2. 统一基础设施的最小扩展



* `server/director/skill-types.ts`：新增 `consumes?: string[]`。

  含义：需要读取其输出、但不把下游绑死在上游失败上的 “排序依赖”。

* `server/director/skills/reverse-skill-common.ts`：`manifestBase` 支持 `consumes`。

* `server/director/dispatcher.ts`：拓扑排序支持 `consumes`，只排序、不阻塞。

* `server/director/register-builtin.ts`：按默认拓扑顺序注册 shot → scene → dialogue → prosody → synthesis → controller。

* `server/director/skills/reverse-result-synthesis.skill.ts`：


  * `consumes` 声明 dialogue/prosody；

  * 真实读取两份产物；

  * 校验对白镜头映射、时间窗、声学真实信号、情绪未宣称；

  * 写入 `analysis.dialogue`、`analysis.prosody`、`validation.*`、`unknowns`。

* `server/director/skills/reverse-finished-video-analysis.skill.ts`：


  * 依赖并校验 dialogue/prosody；

  * 汇总对白数、说话人未知数、语义阻塞数、声学镜头数；

  * 有缺口时返回 `NEEDS_REVIEW`，不伪装整体成功。

* `server/director/reverse-skill-pipeline.ts`、`server/reverse-lab.ts`：


  * 运行摘要扩展 `dialoguePath`、`prosodyPath`、`audioSha256`，供反推条目与导演读取。

### 3. 新增真实 handler



* `server/director/skills/reverse-audio-common.ts`


  * ASR 通道根解析：`STUDIO_ASR_CHANNEL_ROOT` → 当前作品根配置 → 正式剧库配置根；

  * 视频必须属于当前作品目录；

  * 镜头结构读取与输出目录解析。

* `server/director/skills/reverse-dialogue-context.skill.ts`


  * 复用 `buildAudioEvidence` 抽 `audio_track.mp3`、`audio_track_16k.wav`；

  * 调用 SenseVoice 本地网关，获得 VAD 窗口时间戳；

  * 逐段映射 `linkedShotIds`、`linkedSceneId`；

  * `speakerId=null`、`speakerStatus=UNKNOWN`、`speakerConfidence=0`；

  * `contextualMeaning=null`、`inferredSubtext=null`，状态 `BLOCKED_SEMANTIC_MODEL`；

  * 相邻对白 gap ≤1.5s 标记 `ADJACENT_DIALOGUE`；

  * 每条记录状态 `NEEDS_REVIEW`，不把 “ASR 成功” 写成 “语境分析完成”。

* `server/director/skills/reverse-prosody-performance.skill.ts`


  * 复用 `computeShotProsody`、`readWavPcm`、`analyzePcmRange`；

  * 计算逐镜头与逐对白的 RMS dB、F0 中位数 / 标准差、voicedRatio、silenceRatio、停顿、语速、音高 / 音量趋势；

  * 三层证据声明：`acousticSignal=REAL`、`performanceInterpretation=DERIVED_FROM_SIGNAL`、`emotionInference=NOT_CLAIMED`；

  * 不输出任何情绪标签。

* `server/p0b/audio-evidence.ts`


  * 导出 `PcmData`、`readWavPcm`；

  * 新增 `RangeVs`、`analyzePcmRange`，供对白区间和整体声学分析复用。



***

## 二、真实素材与隔离路径

**测试素材（只读复制，不修改正式剧库）：**



* 原始文件：`/Volumes/SD/VSCode/豆包/AI 短剧/.director_reverse_lab/rev_mxhfdaal_r091/2026-11-25_ATing微电影_当时的我意气风发听不见劝阻， 命运真是待我不薄，错过也是命运_7712040941637859688.mp4`

* 独立副本：`/Volumes/SD/VSCode/豆包/AIstudio/.p0c1_lab/.director_reverse_lab/P0C1_CN/source.mp4`

* 时长：32.669002s；中文清晰对白；3.3MB。

* 没有复制或修改正式剧库的任何条目、证据或配置；ASR 配置仅只读回落到正式剧库根。

**隔离运行目录：**



* Lab：`/Volumes/SD/VSCode/豆包/AIstudio/.p0c1_lab`

* 主运行：`p0c_1796987827933_dz0eaq`

* 任务：`p0c_reverse_skills_P0C1_CN_1796987827938`

* 产物目录：`.p0c1_lab/.director_reverse_lab/P0C1_CN/skills/run_p0c_1796987827933_dz0eaq`

* 审计目录：`.p0c1_lab/.director_reverse_lab/_director_audit/P0C1_CN`



***

## 三、真实执行链与结果

### 1. Dispatcher 实际调用顺序



```
executable:reverse-shot-boundary-analysis
→ executable:reverse-scene-segmentation
→ executable:reverse-dialogue-context-analysis
→ executable:reverse-prosody-performance-analysis
→ executable:reverse-result-synthesis
→ executable:reverse-finished-video-analysis
```

这不是提示词拼接，也不是关键词匹配：Dispatcher 按 manifest `tags` 命中，按 `dependsOn` / `consumes` 拓扑排序，逐步调用 handler，上游成功输出写入 `upstream`，下游真实读取。

### 2. 各技能状态



| 技能                      | 状态            | 耗时      | 实际结果                              |
| ----------------------- | ------------- | ------- | --------------------------------- |
| shot-boundary           | SUCCEEDED     | 13071ms | 13 个镜头，覆盖 32.669/32.669002s       |
| scene-segmentation      | SUCCEEDED     | 4ms     | 4 个场景，0 UNKNOWN / 0 NEEDS\_REVIEW |
| dialogue-context        | SUCCEEDED     | 19731ms | SenseVoice 5 窗口，5 段对白             |
| prosody-performance     | SUCCEEDED     | 3622ms  | 13 镜头 + 5 段对白声学特征                 |
| result-synthesis        | SUCCEEDED     | 4ms     | 13 镜 / 4 场 / 5 段对白汇总              |
| finished-video-analysis | NEEDS\_REVIEW | 2ms     | 总控完成，3 项缺口待人工确认                   |

流水线整体状态：`REVIEW_REQUIRED`。

这不是失败：确定性执行全部完成；`REVIEW_REQUIRED` 来自说话人未知与语义未推断，且总控明确列出了缺口。

### 3. 对白结构化结果

ASR 引擎：`SenseVoice 本地网关 (sensevoice) · 5 窗口`

时间戳来源：`vad-window`

音轨 SHA-256：`c5b4981c456c24d0d81842eff470e608b3e70dd58431e795b313a7f19766da82`

音频字节：523904



| ID  | 时间窗           | 原始转写                                | 镜头              | 场景        | 状态            |
| --- | ------------- | ----------------------------------- | --------------- | --------- | ------------- |
| D01 | 0–6.53s       | 你还愿意嫁给我吗？我曾经做梦都想嫁给你，就算我知道嫁给你会过得很委屈。 | S01,S02,S03     | SC01      | NEEDS\_REVIEW |
| D02 | 6.53–13.07s   | 这句我还是很想嫁给你，可在我最冲动的时候，你犹豫了，还好你犹豫了。   | S03,S04,S05,S06 | null（跨场景） | NEEDS\_REVIEW |
| D03 | 13.07–19.6s   | 幸好当时你不想娶我，幸好你权衡利弊后没有选择我上天。          | S06,S07,S08,S09 | null（跨场景） | NEEDS\_REVIEW |
| D04 | 19.6–26.14s   | 真是待我不薄，将我们的缘分高高举起，又轻轻放下，让我浅尝辄止。     | S09,S10,S11,S12 | null（跨场景） | NEEDS\_REVIEW |
| D05 | 26.14–32.669s | 又不叫我为你蹉跎，嗯，我们结束了，么说。                | S12,S13         | SC04      | NEEDS\_REVIEW |

说明：



* 转写是 ASR 原始结果，没有人工改写；D02/D05 存在识别误差，但保留原样，便于回溯。

* 5 段对白的 `speakerId` 全部为 `null`，`speakerConfidence=0`，`speakerStatus=UNKNOWN`。

* 5 段对白的 `contextualMeaning`、`inferredSubtext` 全部为 `null`，语义状态 `BLOCKED_SEMANTIC_MODEL`。

* 全部 `timeBounds=IN_BOUNDS`，`linkedShotIds` 均可回溯到真实镜头。

### 4. 声学结果



| 指标               | 实测值               |
| ---------------- | ----------------- |
| RMS              | -14.1 dB          |
| F0 中位数           | 173.9 Hz          |
| F0 标准差           | 52.6 Hz           |
| voicedRatio      | 0.556             |
| silenceRatio     | 0.559             |
| 停顿数              | 6                 |
| 整体语速             | 3.92 字 / 秒        |
| 音高趋势             | STABLE，Δ -11.6 Hz |
| 音量趋势             | STABLE，Δ -0.6 dB  |
| 逐镜头声学            | 13/13             |
| 逐对白 REAL\_SIGNAL | 5/5               |

三层边界：



* A 声学信号：`REAL`；

* B 表演特征：`DERIVED_FROM_SIGNAL`；

* C 情绪推断：`NOT_CLAIMED`，没有输出任何情绪标签。

### 5. 汇总与导演读取

`reverse_result.json` 新增：



* `analysis.dialogue.count=5`、`speakerUnknownCount=5`、`semanticBlockedCount=5`、`audioSha256`、`asrEngine`；

* `analysis.prosody.shotCount=13`、`dialogueCount=5`、`emotionInference=NOT_CLAIMED`；

* `validation.dialogueShotMapComplete=true`、`dialogueTimeInBounds=true`、`prosodySignalReal=true`、`emotionNotClaimed=true`；

* `unknowns.dialogueCount=5`、`speakerUnknownCount=5`、`semanticBlockedCount=5`。

`finished_video_analysis.json`：



* 状态 `NEEDS_REVIEW`；

* counts：13 镜 / 4 场 / 5 对白 / 5 说话人未知 / 5 语义阻塞 / 13 声学镜头；

* 明确 3 项 gaps。

导演读取测试：`p0c1_director_read.json` 通过，导演工作区读取到 13 镜、4 场景、5 对白、13 声学镜头、情绪 `NOT_CLAIMED`。



***

## 四、失败与证据不足的真实测试



| 场景         | 测试条目                                  | 真实结果                                                                                          | 结论           |
| ---------- | ------------------------------------- | --------------------------------------------------------------------------------------------- | ------------ |
| 视频无音轨      | `P0C1_NOAUDIO`                        | dialogue `INSUFFICIENT_EVIDENCE` / `NO_AUDIO`；synthesis `INSUFFICIENT_EVIDENCE`；流水线 `BLOCKED` | PASS         |
| ASR 不可用    | `P0C1_ASRDN`，临时配置指向 `127.0.0.1:18765` | dialogue `INSUFFICIENT_EVIDENCE` / `ASR_UNAVAILABLE_OR_EMPTY`，真实 HTTP 400；流水线 `BLOCKED`       | PASS         |
| 16k WAV 损坏 | `P0C1_BADWAV`，严格走 Dispatcher          | prosody `FAILED` / `WAV_DECODE_FAILED`；调度 `FAILED`                                            | PASS         |
| 说话人无法识别    | 主运行 5 段对白                             | `speakerId=null`、`UNKNOWN`、`NEEDS_REVIEW`                                                     | PASS（保留不确定性） |
| 情绪无法可靠判断   | 主运行                                   | `NOT_CLAIMED`，无情绪标签                                                                           | PASS         |
| 时间窗越界      | 代码有 clamp + `OUT_OF_BOUNDS` 标记        | 本轮没有构造出越界 ASR 段，**未单独强迫**                                                                     | PARTIAL      |
| ASR 返回空结果  | 与 ASR 不可用共用分支                         | 仅真实测试了不可用，空结果未单独构造                                                                            | PARTIAL      |

没有把部分成功写成整体成功：主运行最后一个技能是 `NEEDS_REVIEW`，流水线是 `REVIEW_REQUIRED`，失败分支是 `BLOCKED` / `FAILED`。



***

## 五、自动化测试

命令：



```
cd /Volumes/SD/VSCode/豆包/AIstudio
P0C1_LAB="$PWD/.p0c1_lab" npx tsx tools/p0c1/run_p0c1_tests.ts
P0C1_LAB="$PWD/.p0c1_lab" npx tsx tools/p0c1/run_p0c1_director_read_test.ts
P0C1_LAB="$PWD/.p0c1_lab" npx tsx tools/p0c1/dump_registry.ts
```

结果：**51/51 通过**。覆盖：



* 注册表 9 项、6 active / 3 disabled；

* 两项技能的 domain /builtin/official /handler/enabled / 契约；

* 调度顺序，dialogue/prosody 在 synthesis 之前；

* 6 步真实执行；

* 真实 ASR 段数、音频 SHA-256；

* 对白镜头映射、时间窗；

* 说话人未知不编造；

* 潜台词阻塞不编造；

* 声学三层边界与 F0/RMS/ 静音 / 语速；

* synthesis 消费与 validation；

* controller counts 与 gaps；

* 审计 6 步；

* 无音轨、ASR 不可用、WAV 损坏三个失败分支。

类型检查：



```
npx tsc --noEmit
```

结果：只剩 P0-B 既有的 2 个错误：



```
server/p0b/shot-structure.ts(337,7)
server/p0b/shot-structure.ts(338,7)
```

P0-C1 新增代码没有引入新的 TypeScript 错误。



***

## 六、PASS / FAIL / BLOCKED 清单

### PASS



1. 两个技能正式注册，`domain=reverse-analysis`、`source.kind=builtin`、`metadata.official=true`。

2. Registry 可发现，Dispatcher 可调度，handler 真实执行。

3. 总控技能按依赖组织 6 个技能。

4. 真实音轨抽取、真实 SenseVoice ASR、真实时间窗。

5. 对白映射到 13 个真实镜头，时间窗全部在边界内。

6. 声学 F0/RMS/ 静音 / 语速 / 趋势真实计算。

7. synthesis 真实消费 dialogue/prosody，controller 真实汇总。

8. 导演工作区可读取包含对白 / 声学的反推结果。

9. 审计记录完整，6 步。

10. 无音轨、ASR 不可用、WAV 损坏分支有真实证据。

11. 说话人未知、潜台词未推断、情绪未宣称，均未被伪装成成功。

### FAIL

无。

### BLOCKED / REVIEW\_REQUIRED / PARTIAL



1. **BLOCKED：说话人身份。** 当前没有 diarization、人脸或声纹证据，5 段对白全部保留 `UNKNOWN`。

2. **BLOCKED：上下文含义与潜台词。** 语义模型不可依赖，5 段对白保持 `null`，状态 `BLOCKED_SEMANTIC_MODEL`。

3. **NOT\_CLAIMED：情绪。** 只输出声学信号和表演特征，不输出情绪标签。

4. **PARTIAL：时间窗越界。** 代码有 clamp 与 `OUT_OF_BOUNDS`，但本轮没有构造出真实越界 ASR 段。

5. **PARTIAL：ASR 空结果。** 与不可用共用分支，未单独强迫空结果。

6. **UNVERIFIED：GUI 上传端到端。** 本轮验证的是统一 pipeline 和临时 4010 HTTP 注册发现；没有重启用户正在运行的 4000 服务，也没有重新走浏览器上传。4000 旧进程的官方目录仍显示 dialogue/prosody disabled，需要重启后才会使用新技能。自动保存后触发 pipeline 的代码入口仍为 P0-C 已接线路径。



***

## 七、边界遵守



* 未修改四份冻结合同，未新增 Amendment。

* 未启动 B-03。

* 未修改正式剧库、正式作品、P0-B / P0-C 历史证据。

* 未执行 Git add /commit/push /reset/clean。

* 未修改模型配置与 API Key；ASR 只读回落正式剧库配置。

* 未重做反推 UI，未开发专业工作台新功能，未提前改造 AI 导演小白主页。

* 未安装新的外部依赖。

* 所有测试在 `.p0c1_lab` 独立目录完成。



***

## 八、证据索引

目录：`/Volumes/SD/VSCode/豆包/AIstudio/docs/evidence/p0c1`



* `p0c1_registry.json`：9 项官方技能注册清单与契约字段。

* `p0c1_tests.json`：51 项自动化测试明细。

* `p0c1_run_summary.json`：主运行摘要。

* `p0c1_director_read.json`：导演读取验证。

* `p0c1_http_catalog.json`：临时 4010 服务返回的官方技能目录（6 active / 3 disabled）。

* `p0c1_tsc.txt`：类型检查原始输出。

* `p0c1_artifact_ledger.json`：26 个证据文件的 SHA-256 与字节数。

* `success/_skill_run.json`：6 步运行清单。

* `success/audit_task.json`：审计记录。

* `success/structure.json`：13 镜。

* `success/scenes.json`：4 场。

* `success/dialogue_context.json`：5 段对白。

* `success/audio_evidence.json`：ASR 原始证据。

* `success/audio_track.mp3`、`success/audio_track_16k.wav`：真实音轨。

* `success/prosody_performance.json`：声学结果。

* `success/reverse_result.json`：综合结果。

* `success/finished_video_analysis.json`：总控结果。

* `success/source.mp4`：测试素材副本。

* `failure_no_audio/`：无音轨证据。

* `failure_asr_unavailable/`：ASR 不可用证据。

* `failure_bad_wav/`：WAV 损坏证据。



***

## 九、下一阶段建议



1. 接入说话人分离（diarization）或人脸 / 声纹证据；没有证据时仍保留 `UNKNOWN`，不能为了 “完整” 强行归属。

2. 在语义模型可用后，再实现 `contextualMeaning` / `inferredSubtext`，并要求每条推断绑定对白与镜头证据。

3. 增加 “时间窗越界” 和 “ASR 空结果” 的独立强迫测试，补齐当前两个 PARTIAL。

4. 明确无声视频的产品策略：结构分析是否应继续，还是把音频分析标为 `OPTIONAL_BLOCKED`，避免一段无音轨素材阻断镜头 / 场景结果。

5. 在用户允许重启开发服务后，走一次真实 GUI 上传端到端，验证保存反推条目后自动调度 6 技能。

6. 把对白 / 声学结果接入 AI 导演主页的读取接口，但不在本阶段扩大改造范围。



***

**本阶段完成，停止，等待产品负责人验收。**