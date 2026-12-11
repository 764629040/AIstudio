# P0-A・本地 ASR 接入报告（只读之外的一次受控改动）

日期：2026-12-11　项目：`/Volumes/SD/VSCode/豆包/AIstudio`　HEAD 仍为 `e3fbc08`（未做任何 Git 写）

性质：按 P0-A 任务书实施；未改四份冻结合同、未启动 B-03、未动专业工作台、未换反推结构化强模型、未让 4B 承担严格 JSON、未删改历史反推档案。



***

## 0. 结论

**音频理解链路已从 "Gemini-only + 静默降级" 改成 "本地 SenseVoice 优先 + Gemini 备用 + fail-closed"，并在一条新下载的真实视频上跑出 15 段时间戳级对白，3 处声画抽帧核对全部吻合。**

唯一未达成项：验收第 5 条（`audioIncluded=true` 的**整条流水线产物**）。原因是当前环境没有可用的强多模态模型，4B 网关在反推结构化阶段返回 HTTP 500 / 超时。**该项标记 BLOCKED，不以听音层已通冒充产物已通。**



***

## 1. 修改文件与具体改动

### 1.1 `server/ai-channel.ts`（核心）



| 改动          | 位置                                                                                                               | 说明                                                                                                                                                               |
| ----------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 新增依赖        | 文件头                                                                                                              | `node:os`、`node:crypto`、`execFile/promisify`、`FFMPEG_BIN`（可用 `FFMPEG_PATH` 覆盖）                                                                                   |
| 新增类型        | `StudioAudioTimestampSource` / `StudioAudioRef` / `StudioAudioAttempt` / `StudioAudioTranscriptUnavailableError` | 时间戳来源、音轨可追溯标识、候选引擎尝试记录、fail-closed 异常                                                                                                                            |
| 结果结构扩展      | `StudioAudioTranscriptResult`                                                                                    | 增加 `timestampSource`、`audioRef{relPath,sha256,bytes,durationSec}`、`attempts[]`；原有 `rawTranscript/segments/audioSummary/engine/verifiedAt` 保持不变                   |
| 文本清洗        | `stripAsrNoiseText()`                                                                                            | 去掉 SenseVoice 的 `🎼😡[音乐]` 等情感 / 事件标记，只保留字面                                                                                                                      |
| 静音解析        | `parseSilenceIntervals()`                                                                                        | 解析 ffmpeg `silencedetect` 的 `silence_start/end`                                                                                                                  |
| 切片规划        | `planAudioWindows()`                                                                                             | 语音区间 = 全程减静音；间隙 <0.3s 合并、<0.6s 丢弃；单段> 15s 强制再切；无静音退化为等长窗口（8s / 段）；尾段 < 2s 并入前段；窗口上限 24                                                                           |
| 阈值择优        | `detectSilenceCandidates()` + `pickBestAudioPlan()`                                                              | -30/-26/-22/-18 dB 四档各跑一次，按 "最大窗口长度最小 → 优先静音边界 → 窗口数最少" 选最优                                                                                                      |
| 本地转写        | `transcribeAudioWithLocalAsr()`                                                                                  | 逐窗 ffmpeg 切 16k 单声道 wav → `POST /v1/audio/transcriptions`（`model=sensevoice`、`language=zh`）→ 每窗最多 2 次尝试，失败列原因                                                    |
| 入口重写        | `callStudioAudioTranscribeAI()`                                                                                  | 顺序：本地 SenseVoice → Gemini 备用 → 抛 `StudioAudioTranscriptUnavailableError`（带两次尝试原因）。**不再存在 "失败后假装聆听" 的分支**                                                         |
| 原 Gemini 实现 | 重命名 `transcribeAudioWithGemini()`                                                                                | 逻辑原样保留，仅收窄为备用路径并补 `timestampSource='model-estimate'`                                                                                                             |
| 可配置项        | 环境变量                                                                                                             | `STUDIO_ASR_MODEL`、`STUDIO_ASR_LANGUAGE`、`STUDIO_ASR_WINDOW_SEC`、`STUDIO_ASR_MAX_WINDOW_SEC`、`STUDIO_ASR_MAX_WINDOWS`、`STUDIO_MULTIMODAL_TIMEOUT_MS`（默认值全部保持原行为） |

### 1.2 `server/reverse-lab.ts`（链路接入）



| 改动     | 位置                                        | 说明                                                                                                                                                    |
| ------ | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 证据类型扩展 | `ReverseAnalysisEvidence`                 | 增加 `audioIncludedReason`、`audioUnderstanding{status,engine,timestampSource,segmentCount,audioSha256,audioBytes,audioTrackRel,failureReason,attempts}` |
| 转写调用   | 音轨阶段（原 `callStudioAudioTranscribeAI` 调用点） | 传入 `audioLocalPath`（直接复用已抽好的 `audio_track.mp3`，不重复写临时文件）、`audioRelPath`、`audioSha256`（`crypto` 现场计算）、`audioBytes`                                     |
| 失败处理   | 同上                                        | `audioFailure` 记录原因与引擎尝试；trace 文案改为 **“音频理解失败：… 本次分析仅基于画面，音轨未被理解（audioIncluded=false），台词不得臆造”**（原文案谎称 “由多模态主模型直接聆听原音轨”）                               |
| 提示词块   | `audioTranscriptBlock`                    | 已听音时标注 `音频理解状态：已真实听音` + 引擎 + 时间戳来源 + 音轨 sha256；失败时写 `音频理解状态：失败 —— 本次没有听到任何声音`，并强制 `dialogue/audioAndSfx` 只能写 “音轨未解析，无法确认台词与音色”                        |
| 证据赋值   | `evidence`                                | \`audioIncluded = probe.hasAudio && (audioTranscript                                                                                                  |

### 1.3 新增测试与工具（未改动既有测试）



* `tools/reverse/run_audio_asr_tests.ts`（11 项离线验收，含本地假服务真实 multipart 上传）

* `tools/reverse/run_p0a_e2e.ts`（端到端取证脚本，独立测试根，不写正式剧库）

* 证据落盘 `docs/evidence/p0a/`



***

## 2. 真实调用证据

**网关能力核实（结论先给）**：`/v1/audio/transcriptions` 只接受 `file`（binary）、`model`（默认 `sensevoice`）、`language`（默认 `zh`）三个表单字段，**不支持&#x20;**`response_format`**、不返回词级时间戳**，响应只有 `{text, seconds, model}`。因此本实现的 `startSec/endSec` **不是模型自报，而是由真实音频切片边界推导**，并在结果里显式标注 `timestampSource: 'vad-window'`。

**直连调用记录**（`docs/evidence/p0a/asr_call_log.txt`）：



```
POST http://192.168.3.17:10110/v1/audio/transcriptions
file=rec_w0.wav(audio/wav) model=sensevoice language=zh
音轨: audio_track.mp3  sha256=e26df65d361fcea0fcc4a7b4fe0a26bf7640c539b8e671667793e7ded002083f  489515B  61.05s
→ HTTP=200 total=3.10s
{"text":"🎼你根本不是我爸，我爸海鲜过敏。😡","seconds":0.31,"model":"sensevoice"}
```

**流水线内真实转写**（`docs/evidence/p0a/p0a_e2e_audio.json`）：



| 项     | 值                                                             |
| ----- | ------------------------------------------------------------- |
| 视频    | `/tmp/p0a/short_src.mp4`（B 站新下载，854×480 / AV1 / 61.05s / 有音轨） |
| 音轨    | `audio_track.mp3`，489,515 B，61.05s，`sha256=e26df65d…083f`     |
| 引擎    | `SenseVoice 本地网关 (sensevoice) · 19 窗口`                        |
| 时间戳来源 | `vad-window`                                                  |
| 段落数   | 15                                                            |
| 总耗时   | 70.2s（≈0.87× 实时）                                              |

真实对白摘录（完整 15 段见证据文件）：



```
00:00.0-00:02.9 你根本不是我爸，我爸海鲜过敏。
00:03.4-00:04.4 你到底是谁？
00:05.0-00:06.4 我真的是你爸爸。
00:07.6-00:11.9 你怎么就是不相信？
00:16.8-00:22.4 儿子三年前已经死在那场火里了。
00:25.5-00:30.6 喂，闺女妈怎么还不回来？我跟你爸在楼下买东西呢，马上回来。
00:41.7-00:44.0 楼下的超市3年前早就被大火烧了。
```

**声画对应核对**（按时间戳回抽画面，`docs/evidence/p0a/frames/chk_*.jpg`）：



| 时间点   | 画面字幕           | ASR 对应段落        | 结论 |
| ----- | -------------- | --------------- | -- |
| 1.5s  | 你根本不是我爸        | 00:00.0-00:02.9 | 吻合 |
| 19.0s | 儿子三年前已经死在那场火里了 | 00:16.8-00:22.4 | 吻合 |
| 37.0s | 你在哪妈           | 00:34.7-00:37.6 | 吻合 |

**流水线内的音频阶段日志**（证明接入点真的在跑）：



```
audio_transcribe_start  [info] 开始独立转写提取音轨 audio_track.mp3（时长 61.05s，sha256 e26df65d361fcea0…）
audio_transcribe_done   [ok]   独立音轨转写完成（SenseVoice 本地网关 (sensevoice) · 19 窗口，时间戳来源 vad-window，
                              音轨 sha256 e26df65d361fcea0…），校验到 15 段声画时间轴记录
```



***

## 3. 自动化测试结果



| 套件                                         | 结果             | 证据                                           |
| ------------------------------------------ | -------------- | -------------------------------------------- |
| `tools/reverse/run_audio_asr_tests.ts`     | **11/11 PASS** | `docs/evidence/p0a/p0a_audio_asr_tests.json` |
| `tools/director/run_kernel_tests.ts`（回归）   | **15/15 PASS** | 控制台输出                                        |
| `tools/director/run_boundary_tests.ts`（回归） | **40/40 PASS** | 控制台输出                                        |
| `npx tsc --noEmit`                         | **0 error**    | —                                            |

单测覆盖点：ASR 文本清洗、静音区间解析、静音边界切片、过长语音段再切（44s 不得成为单段）、无静音等长切片与全程覆盖、尾窗口合并、窗口上限、**本地优先走真实 multipart 上传（本地假服务验证&#x20;**`file/model/language`**&#x20;三个字段与返回解析）**、`audioRef.sha256` 与音轨文件一致、输出无 emoji、**无可用 ASR 时 fail-closed（抛&#x20;**`StudioAudioTranscriptUnavailableError`**&#x20;且记录本地 ✗ / Gemini ✗ 两次尝试）**。



***

## 4. 新视频真实端到端结果

**已成立**：抽轨 → 本地 ASR 转写 → 时间戳 → 提示词注入 → 失败 / 成功状态如实落账，全部在真实视频上跑通（第 2 节证据）。

**未成立**：整条流水线没有产出 `analysis.json`，因此没有 `audioIncluded=true` 的成品档案。

`docs/evidence/p0a/p0a_e2e_pipeline.json`：



```
{ "ok": false, "error": "真实视频已下载就绪，但多模态 AI 分析阶段失败：视觉网关 HTTP 500: Internal Server Error" }
```

前一轮同位置失败为 `请求超时（>210s）`；把测试根模型显式切到 `chat`、超时放宽到 900s 后，约 11.5 分钟后网关直接 500。



***

## 5. 未通过项与原因



| 验收项                                           | 状态          | 原因                                                                                               |
| --------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------ |
| 1 ASR 调用记录及引擎信息                               | 通过          | `asr_call_log.txt` + `p0a_e2e_audio.json.attempts`                                               |
| 2 音轨信息与 SHA256                                | 通过          | 489515 B / 61.05s / `e26df65d…083f`                                                              |
| 3 至少一段真实对白及时间戳                                | 通过          | 15 段，见上表                                                                                         |
| 4 时间戳与画面对应验证                                  | 通过          | 3 处抽帧字幕核对全部吻合                                                                                    |
| **5&#x20;**`audioIncluded=true`**&#x20;真实产物** | **BLOCKED** | 没有可用的强多模态模型；4B 网关在反推结构化阶段 210s 超时 / 900s 后 HTTP 500。**这不是本次改动引入的问题**（改造前同样无法完成，只是过去会被 "静默降级" 掩盖） |
| 6 本地失败时 Gemini 备用路径                           | **未验证**     | 环境无 `GEMINI_API_KEY`；按任务书允许 "明确标记未验证"，代码路径已保留且单测验证了 "备用不可用时如实记 ✗"                                |
| 7 无可用 ASR 时 fail-closed                       | 通过          | 单测 A-09；流水线 trace 同步改为 "音轨未被理解（audioIncluded=false）"                                             |
| 8 既有反推能力回归                                    | 通过          | kernel 15/15、boundary 40/40、tsc 0 error                                                          |



***

## 6. 是否需要人工干预

**需要，且只卡一件事**：为反推结构化分析配一个**强多模态模型**（Gemini key，或一台能跑 7B 以上视觉模型的网关）。这一步按任务书我不能自己换强模型，需要你拍板选哪个。

配好之后，只需重跑 `npx tsx tools/reverse/run_p0a_e2e.ts /tmp/p0a/short_src.mp4`，第 5 条即可闭环；音频侧不再需要任何改动。

其它说明：



* 当前一键通道仍是「AI Hub（仅文本）」，`imageModel: none`，未改动。

* 应用已重启（PORT 4000，1 个进程，HTTP 200），线上已加载本次代码；`media-parser` 仍因缺 `flask` 降级到 yt-dlp 兜底（与本次改动无关）。

* 正式剧库只读：`.director_reverse_lab` 目录 mtime 仍为 12-11 00:41，未新增任何文件；所有验证产物都在 `/var/folders/.../T/p0a-test-root` 与 `docs/evidence/p0a/`。

* 未执行 `git add/commit/push/reset/clean`；HEAD 未变，工作区改动仅为 `server/ai-channel.ts`、`server/reverse-lab.ts` 与新增 `tools/reverse/*`、`docs/evidence/p0a/*`。

* 已停止在 P0-A，未启动 P0-B。