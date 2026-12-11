# AIstudio 第三阶段批 1 · 局部 AI 导演补验收报告

- 验收轮次：第三阶段第一批「局部 AI 导演」补验收（不重新开发功能，只做核查、必要加固、专项测试与回归）
- 验收时间：2026-12-10
- 工程根：`/Volumes/SD/VSCode/豆包/AIstudio`；剧库根：`/Volumes/SD/VSCode/豆包/AI 短剧`
- 运行实例：`PORT=4000`，最新代码 tsx 实例（PID 7257，日志 `/tmp/aistudio_dev2.log`）
- 说明：本轮所有写入测试均落在 `mkdtemp` 临时目录；正式作品全程只读。工程测试通过不等于真实 AI 业务通过。

---

## A. 字段一致性

### A.1 三个提示词字段的真实语义（按代码与调用链确认，不按字段名推测）

| 字段 | 真实语义 | 派生/同步关系 |
| --- | --- | --- |
| `imagePrompt` | **静态首帧/关键帧生图提示词**。给生图模型使用，描述 16:9（或 9:16）静态首帧关键帧画面。 | 落库缺省时由 `enrichShotFields` 用 `sceneDescription` 拼装默认值（reverse-lab.ts:847–851）。 |
| `videoPrompt` | **动态画面正文**。白描动作、机位、光影的视频画面正文。 | 读取时 `videoPrompt = shot.videoPrompt || shot.copyReadyPrompt`（reverse-lab.ts:831）。 |
| `copyReadyPrompt` | **最终交付/复制使用的动态提示词**。含【生成参数】头 + 【画面提示词】正文，直接供豆包/即梦直出复制。 | 读取时 `copyReadyPrompt = shot.copyReadyPrompt || 由 videoPrompt 拼装的默认头+正文`（reverse-lab.ts:834–838）；前端手动编辑动态词时同时写 `copyReadyPrompt` 与 `videoPrompt`（ReverseLabView.tsx:3710–3711，既有约定）。 |

读取/写入位置清单：

- 服务端补全：`server/reverse-lab.ts` `enrichShotFields`（828–863）。
- 前端展示：动态可见文本 `copyText = s.copyReadyPrompt || s.videoPrompt`（ReverseLabView.tsx:3209）；全套复制 158–159 行。
- 前端手动编辑：静态词 `imagePrompt`（3697–3698）；动态词双写 `copyReadyPrompt`/`videoPrompt`（3706–3711）。
- 局部导演后端：`server/director/local-shot-director.ts` `targetPromptOf`（56–58）；补丁构造（220–237）。
- 前端面板：`src/components/LocalShotDirector.tsx`；挂载点 `src/components/ReverseLabView.tsx` 动态块、静态块各一处。

### A.2 静态 / 动态修改前后字段对照

| 操作 | `imagePrompt` | `videoPrompt` | `copyReadyPrompt` |
| --- | --- | --- | --- |
| 仅静态修改后 | 改为提案新文本 | 保持原值 | 保持原值（补丁显式带回 `shot.copyReadyPrompt ?? ''`，不再依赖 falsy 回退隐式兜底） |
| 仅动态修改后 | 保持原值 | 改为提案新文本 | 同步改为提案新文本（与既有手动编辑双写约定一致） |

### A.3 发现并修复的字段污染风险

- 初版静态补丁曾写 `copyReadyPrompt: ''`，靠合并层 `||`  falsy 回退保留原值，属脆弱写法；本轮已改为**显式保留** `shot.copyReadyPrompt ?? ''`、`videoPrompt: shot.videoPrompt`，空字符串/默认值/回退逻辑都不会清空另一类字段。
- 动态补丁双写 `videoPrompt + copyReadyPrompt` 与既有手动编辑约定一致，予以保留。
- 字段隔离由专项测试 T01–T04、T11 断言锁定（见 C 节）。

---

## B. 后端安全

端点：

- `POST /api/reverse-lab/items/:id/director/local/propose`（只读生成提案）
- `POST /api/reverse-lab/items/:id/director/local/apply`（凭 `proposalId` 确认应用；不再接收客户端 `revisedPrompt/summary`）

### B.1 提案真实性

- 提案成功落盘：`savePendingProposal` 记录 `itemId / shotKey / target / originalFingerprint / originalPrompt / proposal / status / createdAt`。
- 应用时必须凭 `proposalId` 回服务端记录取回方案；客户端自填 `revisedPrompt` 无法直写正式作品。
- 归属校验：`itemId`、`shotKey`、`target` 逐项比对，不符分别抛 `ITEM_MISMATCH / SHOT_MISMATCH / TARGET_MISMATCH`。

### B.2 人工确认

- 提案生成阶段只读：`proposeShotRevision` 不回写作品（T05/T05b 断言作品指纹前后一致）。
- 仅 `pending` 状态可应用；`applied`→409 `ALREADY_APPLIED`；`rejected`→`REJECTED_PROPOSAL`；其余非 pending（含 `blocked / failed / insufficient_evidence`）→ `INVALID_PROPOSAL`。
- BLOCKED、FAILED、INSUFFICIENT_EVIDENCE 结果不落提案记录；伪造 `proposalId` 应用返回 `PROPOSAL_NOT_FOUND`（400）。

### B.3 过期提案保护

- 落盘时记录目标提示词归一化后 SHA-256 指纹（`fingerprintPrompt`，空白折叠 + trim）。
- 应用前比对当前指纹；原文已被用户或其他操作改动 → `STALE_PROPOSAL` 拒绝，不静默覆盖新内容（T09/T09b/T15/T15b）。

### B.4 越权保护

- 只能改当前作品、当前镜头、提案指定类型的字段；跨作品 `ITEM_MISMATCH`、跨镜头 `SHOT_MISMATCH`、跨类型 `TARGET_MISMATCH` 拦截（T12/T12b/T11b/T11c）。
- 请求参数无法扩大修改范围：补丁只由服务端按 `target` 生成，前端传参不参与字段写入。

### B.5 重复提交保护

- 首次应用成功后提案置 `applied`；二次提交返回 409 `ALREADY_APPLIED`，不产生重复快照、不重复写入（T10/T10b/T10c）。

### B.6 审计

- 提案记录含：提案 ID、作品 ID、镜头 ID、修改目标、原始提示词指纹与原文、方案内容、状态、应用结果（命中镜头/跳过确认镜头）、应用时间、失败原因。
- 成功状态由服务端 `markProposalApplied` 写入，不采信客户端回传的成功状态。
- 提案文件按作品目录隔离存放于 `<labRoot>/_director_proposals/<proposalId>.json`。

### B.7 路由避让

- 局部导演使用 `/local/` 前缀；既有改编导演路由 `/director/propose`、`/director/proposals/:id/apply` 未被影子，回归实测旧路由仍命中。

---

## C. 专项测试

### C.1 测试文件与运行命令

| 项 | 路径 / 命令 |
| --- | --- |
| 局部导演专项测试 | `tools/director/run_local_director_tests.ts`，运行 `npx tsx tools/director/run_local_director_tests.ts` |
| 既有导演回归 | `npm run test:director`（23 项） |
| 离线诚实性核验 | `npx tsx tools/director/run_local_director_check.ts` |
| 类型检查 | `npm run lint`（`tsc --noEmit`，无报错） |
| 生产构建 | `npm run build`（vite，✓ built in 634ms，仅 chunk 体积告警） |

测试隔离：全部写入在 `os.mkdtempSync` 临时目录，合成 `item-alpha / item-beta` 两个作品、`CLIP_01 / CLIP_02` 两个镜头；直接调用真实后端编排函数与真实持久化链路，不测试前端按钮隐藏与否。种子提案由测试直接写服务端记录，明确标记为工程测试，不冒充真实 AI 修订。

### C.2 T01–T15 结果

| 编号 | 测试内容 | 结果 | 对应断言 / 证据 |
| --- | --- | --- | --- |
| T01 | 静态提示词修改只改变静态目标字段 | PASS | `imagePrompt` 变为新文本，其余字段不动 |
| T02 | 动态提示词修改只改变动态目标字段 | PASS | `videoPrompt` 与 `copyReadyPrompt` 同步更新 |
| T03 | 静态修改保护动态字段 | PASS | `videoPrompt`/`copyReadyPrompt` 仍为原始动态正文 |
| T04 | 动态修改保护静态字段 | PASS | `imagePrompt` 保持上一版静态词 |
| T05 | 提案生成不写入正式作品 | PASS | 作品指纹前后一致；通道不可用时 `proposalId=null` |
| T06 | 拒绝提案不发生任何写入 | PASS | `REJECTED_PROPOSAL`，目标镜头内容未变 |
| T07 | 无效提案应用被后端拒绝 | PASS | 空内容 → `INVALID_PROPOSAL` |
| T08 | BLOCKED 状态提案应用被后端拒绝 | PASS | 非 pending 记录 → `INVALID_PROPOSAL`；不存在提案 → `PROPOSAL_NOT_FOUND` |
| T09 | 过期提案应用被后端拒绝 | PASS | `STALE_PROPOSAL`，新内容未被覆盖 |
| T10 | 重复应用不重复写入 | PASS | 二次 → 409 `ALREADY_APPLIED`，快照数不增加，首次确实落盘 |
| T11 | 修改其他镜头被后端拒绝 | PASS | 跨镜头 `SHOT_MISMATCH`；跨类型 `TARGET_MISMATCH`；同作品其他镜头未被改动 |
| T12 | 修改其他作品被后端拒绝 | PASS | 跨作品 `ITEM_MISMATCH`，目标作品内容未变 |
| T13 | 历史快照完整保留修改前数据 | PASS | 初始快照存在，保存了修改前静态词 |
| T14 | 版本可恢复到修改前内容 | PASS | 恢复后静态词、动态词均回到修改前 |
| T15 | 并发修改不覆盖其他操作新数据 | PASS | 外部并发写入后旧提案过期拒绝，外部写入被保留 |

### C.3 实际测试结果汇总

- 局部专项：**26 项断言，通过 26，失败 0**。
- 既有导演回归：**23 项，通过 23，失败 0**。
- 离线诚实性核验：**PASS**（通道不可用时如实 BLOCKED，调度链路与技能记录真实，未伪造 AI 结果）。
- 本轮新增/加固后未出现 FAIL 项；首轮 T15 误判（测试把并发改动打在静态字段）已修正为改动态字段后通过。

---

## D. 数据保护

- 正式作品提示词：本轮未做任何修改测试；两个正式反推作品 `analysis.json` mtime 仍为 12-09 23:38 / 23:37，今日无改动。
- 提案目录：正式库 `_director_proposals/` 提案文件数 **0**（仅测试临时目录产生提案）。
- 历史快照：`rui_jiaqian_.../snapshots/ver_1_initial.json` 完好；未删除、未迁移、未覆盖任何正式档案。
- 未授权写入：0。未触碰其他镜头、未改正式短剧工作台、未改 L1 算法 / L2 引擎、未改第二阶段调度架构。
- 禁令遵守：未接新付费模型或 API、未配置 Gemini Key、未执行 git commit/push/reset/clean。

---

## E. GUI 回归

- 最新构建：后端以最新代码在 4000 端口重启（旧实例已 kill）；前端经 Vite 服务加载，页面 `/` 正常进入。
- 工作台入口：爆款反推列表两个作品、CLIP_01~05 镜头列表正常渲染。
- 两个局部导演入口：
  - 动态块下「AI 导演」展开标题为「动态视频提示词」；
  - 静态块下「AI 导演」展开标题为「静态首帧提示词」；
  - 两入口标签与目标类型各自独立，未观察到串扰。
- BLOCKED 状态：提交意图后显示「本次没能生成真实修改方案 · AI 通道当前不可用，connect ECONNREFUSED 127.0.0.1:18766」，**界面上不出现可用的确认应用按钮**。
- 既有功能复核：提示词展示、复制视频词/图片词、手动微调入口、历史版本面板（v1 原版反推 · 当前 · 初始反推落盘版本，6 段，12-06 22:00）均正常；反推工作台其他功能未观察到回归。
- 证据截图（本轮最新实例拍摄，未沿用初版截图）：
  - `docs/evidence/stage3_batch1_recheck/01_动态词BLOCKED无应用按钮.png`
  - `docs/evidence/stage3_batch1_recheck/02_静态词导演面板.png`
  - `docs/evidence/stage3_batch1_recheck/03_历史版本面板正常.png`

---

## F. AI 通道

- 127.0.0.1:18766：**REFUSED**；127.0.0.1:18765：**REFUSED**；`GEMINI_API_KEY`：未配置。
- 通道**未恢复**，状态保持 **BLOCKED**。
- 本轮未更换模型、未改端口、未购买密钥、未接新付费 API；未用模拟回复冒充真实结果。
- 遗留：真实模型修改质量、七类修订场景、端到端 AI 应用，留待通道恢复后验收。

---

## G. 最终结论

| 维度 | 结论 | 说明 |
| --- | --- | --- |
| 工程实现 | **PASS** | 字段隔离、提案落盘与归属/状态/指纹校验、非 pending 守卫、路由隔离、版本快照链路均落地；类型检查与构建通过。 |
| 数据安全 | **PASS** | 正式作品只读访问，0 提案落盘，历史快照完整，无未授权写入。 |
| 专项测试 | **PASS** | T01–T15 全覆盖；局部专项 26 断言、既有导演 23 项全部通过，临时目录隔离。 |
| GUI 回归 | **PASS** | 最新实例下两入口不串扰，BLOCKED 无应用按钮，展示/复制/编辑/历史版本正常，无可见回归。 |
| 真实 AI 修改 | **BLOCKED** | AI 通道仍 ECONNREFUSED，无可用密钥；本轮工程测试结果不代表真实 AI 业务验收。 |

### 调用链复核结论

- 方案生成：`proposeShotRevision` 构造 `DirectorTask` 后调用第二阶段统一调度器 `runDirectorTask`，注册表/状态机/审计留痕全部复用，未另建调度器。
- 技能记录：返回结果中的 `invokedSkills` 由调度步骤记录映射，技能执行状态与实际调度一致；离线诚实性核验确认未伪造技能成功记录。
- 提案来源：技能输出 `revisionOutput.revisedPrompt` 非空才落盘为 pending 提案；未成功时 `proposal=null / proposalId=null`，不进入应用流程。
- 应用与快照：确认应用经服务端校验后复用 `applyUpdatedShotsToReverseItem` 自动快照；历史版本可恢复。

本轮补验收到此停止，等待产品负责人验收；未开发全局 AI 导演、全局审片、问题标记系统等新功能。
