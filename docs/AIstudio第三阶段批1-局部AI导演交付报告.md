# AIstudio 第三阶段第一批 · 局部 AI 导演交付报告

> 批次范围：爆款反推工作台每个镜头的静态提示词 / 动态提示词旁接入局部 AI 导演。
> 本批**只交付局部导演**，未开发全局审片助手；未提交 git（按禁令未执行 commit/push/reset/clean）。
> 验收日期：2026-12-10。运行环境：macOS，Node v22.23.2，tsx，前端 Vite。

## 0. 结论速览

| 验收项 | 结论 | 说明 |
| --- | --- | --- |
| A. 基础交互（入口 / 目标区分 / 自然语言 / 当前镜头结果） | **PASS** | 浏览器实测两个入口均可打开，动态/静态标签正确区分；提交意图后返回与当前镜头相关的状态 |
| B. 修改准确性（表情/背景/动作/对白/情绪/关联修改/保留项） | **BLOCKED** | AI 通道不可用，无法对真实模型跑通 7 类修订场景；未用模拟回复冒充 |
| C. 人工确认 / 拒绝 / 版本恢复 | **机制 PASS，端到端应用 BLOCKED** | 未确认不写盘（已实证档案未被改动）；确认/拒绝/快照/恢复复用既有版本机制；真实 AI 方案驱动的落盘待通道恢复后复验 |
| D. Skills 真实调用与审计 | **调度/审计 PASS，AI 生成 BLOCKED** | 修订技能经第二阶段统一调度器真实选中、执行并落审计；通道失败如实记 `INSUFFICIENT_EVIDENCE` |
| E. 作品隔离 | **PASS** | 后端按 `itemId` 单读档案，审计按作品分目录；未读取其他作品剧情 |
| F. GUI 实测 | **PASS** | 最新构建经内置浏览器点击验收，证据截图见 §6 |
| TypeScript（`npm run lint`） | **PASS** | `tsc --noEmit` 退出码 0 |
| 导演离线测试（`npm run test:director`） | **PASS** | 23/23 通过 |
| 生产构建（`npm run build`） | **PASS** | Vite 构建成功（仅既有 chunk 体积告警） |
| AI 通道 | **BLOCKED** | `connect ECONNREFUSED 127.0.0.1:18766`，无 `GEMINI_API_KEY`；未新增付费 API/密钥 |

---

## 1. 修改文件清单

### 1.1 本批新增

| 文件 | 职责 |
| --- | --- |
| `server/director/skills/shot-revision.skill.ts` | 局部修订可执行技能：组装作品/邻镜/当前镜头上下文，经既有文本通道产出 JSON 方案（`revisedPrompt / preserved / changeNotes / risks`）；通道抛错返回 `INSUFFICIENT_EVIDENCE`，不伪造成功；输出带 `humanReview.required=true, state=pending` |
| `server/director/local-shot-director.ts` | 编排模块：`proposeShotRevision`（只读加载作品→定位镜头→取邻镜与创作设定→构造 `DirectorTask`→`runDirectorTask`→汇总方案与技能记录）；`applyShotRevision`（确认后只写目标字段，复用既有版本快照） |
| `src/components/LocalShotDirector.tsx` | 局部导演面板组件：折叠入口 → 局部对话区 → 修改前后对比 / 保留项 / 风险提示 → 「确认应用 / 放弃保留原文」；BLOCKED/FAILED 展示人话原因；内部技能记录不向普通用户展示 |
| `tools/director/run_local_director_check.ts` | 离线链路核验脚本（只读档案，不落盘），输出 `tools/director/output/stage3_local_director_check.json` |

### 1.2 本批修改

| 文件 | 改动 |
| --- | --- |
| `server/director/register-builtin.ts` | 内置注册清单并入 `shotRevisionManifest()` |
| `server.ts` | 新增两个路由：`POST /api/reverse-lab/items/:id/director/local/propose`、`POST /api/reverse-lab/items/:id/director/local/apply`；导入 `proposeShotRevision / applyShotRevision`。路由前缀刻意加 `local/`，避免与既有改编导演 `/director/propose` 冲突（已实测旧路由仍命中，返回 500 而非 404） |
| `src/api.ts` | 两个导演 API 封装与视图类型 `DirectorProposeResultView / DirectorSkillRecordView`（含 `blockedReasonText`） |
| `src/components/ReverseLabView.tsx` | 导入并在动态提示词块（`target="dynamic"`）与静态首帧提示词块（`target="static"`）各挂载一个 `LocalShotDirector` 实例 |

> 说明：`server/reverse-lab.ts`、`server/director/` 其他既有文件、L2 引擎、media-parser、正式短剧工作台、历史分析/审片数据均**未在本批改写**。`git status` 中其余改动来自前两阶段，不在本批范围内。

## 2. 实际业务调用链

### 2.1 生成方案（不写盘）

```
用户在某镜头的静态/动态提示词旁点击「AI 导演」
→ LocalShotDirector 输入自然语言要求
→ POST /api/reverse-lab/items/:id/director/local/propose
→ proposeShotRevision(activeRoot, {itemId, shotKey, target, requestText})
    ├─ getReverseItem(activeRoot, itemId)          // 只读当前作品
    ├─ findShot(item, shotKey)                     // 定位当前镜头
    ├─ 取前后邻镜 + 创作设定（标题/前史/人物/背景/冲突/风格）
    ├─ detectAspects(requestText)                  // 粗提取关注维度，仅用于审计标注
    └─ runDirectorTask(DirectorTask)               // 复用第二阶段统一调度器
          ├─ 注册表按 taskType=shot_revision 选中 executable:shot-prompt-revision
          ├─ 技能处理器组装上下文 → callStudioTextAI(...)
          │     ├─ 成功：parseLooseJson 解析方案
          │     └─ 通道抛错：返回 INSUFFICIENT_EVIDENCE（人话原因）
          └─ 审计自动落盘到作品专属 _director_audit/<itemId>/
→ 前端收到 {status, proposal, invokedSkills, blockedReasonText, planRationale}
→ 有方案：展示修改前/修改后/保留项/风险，等待人工确认
→ 无方案：展示 BLOCKED/FAILED 原因，不出现应用按钮
```

### 2.2 确认应用（复用既有版本机制）

```
用户点击「确认应用」
→ POST /api/reverse-lab/items/:id/director/local/apply
→ applyShotRevision(activeRoot, {itemId, shotKey, target, revisedPrompt})
    ├─ 重新定位镜头（防漂移）
    ├─ 构造补丁：
    │    static  → imagePrompt = 修订文本；copyReadyPrompt 传空串兜底（合并逻辑回退原值）；不动 videoPrompt
    │    dynamic → copyReadyPrompt = videoPrompt = 修订文本；不动 imagePrompt
    └─ applyUpdatedShotsToReverseItem(...)   // 既有补丁合并 + 自动留存版本快照（source: ai_apply）
→ 前端 replaceActiveItemInList(updatedItem) 刷新展示
→ 历史版本走既有「历史版本 / restoreReverseItemVersion」恢复链路
```

### 2.3 调度复用边界

- 未另建 AI 调度器；注册、发现、执行状态机、调度、审计、画像、规划全部复用第二阶段 `server/director/`。
- 未重写 L2 剧情理解引擎；未恢复 L2 独立普通页面；未接图片/视频生成 API。

## 3. 静态 / 动态提示词职责区分

技能内 `PROMPT_RESPONSIBILITY` 按目标类型下发不同职责约束，系统提示词中明确禁止混写：

- **静态首帧提示词**：人物身份与外观、服装、场景环境、构图、光线、色彩、视觉风格等需要稳定保持的参考信息；不写动作过程、表情变化、镜头运动、对白节奏。
- **完整动态视频提示词**：人物动作、表情变化、镜头运动、动作节奏、情绪变化、人物与环境互动、对白及其完整性、镜头内部时间关系；不重复堆砌静态外观设定。

上下文组装时同时把两类提示词都读入供导演理解，但产出只面向当前选中的那一类。

## 4. 修改范围与保护规则落地

| 规则 | 落地位置 |
| --- | --- |
| 默认只改当前一类提示词 | `applyShotRevision` 补丁按 `target` 只写目标字段；静态补丁不碰动态字段，动态补丁不碰静态字段（§2.2） |
| 保护未授权内容 | 技能系统提示词第 2 条：用户明确要求不变的要素必须原样保留；方案 `preserved` 字段逐条列出保留项 |
| 关联修改只提示不越权 | 跨镜头/邻镜连续性影响只写入方案 `risks`，不修改其他镜头；后端编排也只定位当前镜头 |
| 人工确认 | 方案未落盘；前端只有「确认应用」才调 apply；「放弃，保留原文」仅关面板、零写操作 |
| 版本可恢复 | 应用复用 `applyUpdatedShotsToReverseItem` 自动快照；恢复走既有 `restoreReverseItemVersion` |
| 不伪造结果 | 通道失败 → `INSUFFICIENT_EVIDENCE / BLOCKED`，`proposal=null`；离线核验脚本断言不得出现方案或伪成功 |

## 5. Skills 实际调用与审计记录

### 5.1 离线核验（真实调度，非拼接 Markdown）

`tools/director/run_local_director_check.ts` 对两个真实反推作品各发起一次 `proposeShotRevision`：

```
PASS：通道不可用时如实 BLOCKED，调度链路与技能记录真实，未伪造 AI 结果

rev_mxc6w832_tche        BLOCKED  INSUFFICIENT_EVIDENCE  proposal=false
rui_jiaqian_7716087347271933311  BLOCKED  INSUFFICIENT_EVIDENCE  proposal=false
```

- 选中技能：`executable:shot-prompt-revision`（标签 `shot_revision/static/dynamic/...` 命中调度规划）。
- 技能状态：`INSUFFICIENT_EVIDENCE`；原因：`AI 通道当前不可用，无法生成真实修订方案：connect ECONNREFUSED 127.0.0.1:18766`。
- 未执行成功的技能不会被记为已使用：审计 `steps` 中只有真实被调度的这一项，状态与原因如实落盘。

### 5.2 审计落盘位置（作品隔离目录）

- `…/.director_reverse_lab/_director_audit/rui_jiaqian_7716087347271933311/task-shot-rev-…CLIP_01-*.json`
- `…/.director_reverse_lab/_director_audit/rev_mxc6w832_tche/task-shot-rev-…CLIP_01-*.json`

审计记录字段：`meta.taskType=shot_revision`、`meta.finalStatus=BLOCKED`、`steps[].skillId / result.status / result.reason`。

### 5.3 通道状态复核（BLOCKED 证据）

- `127.0.0.1:18766 / 18765` 无进程监听，HTTP 探测 000，直连自测 `ECONNREFUSED`。
- 环境无 `GEMINI_API_KEY`；未引入新的付费模型或 API Key。
- 本批未配置新的模型通道；通道恢复后，真实 AI 修订方案与端到端落盘再复验。

## 6. GUI 实测证据（内置浏览器，最新构建）

后端以 `PORT=4000` 启动最新代码，内置浏览器打开 `http://localhost:4000/` → 爆款反推工作台。

| 证据 | 路径 | 观察到的结果 |
| --- | --- | --- |
| 动态提示词局部导演面板 | `docs/evidence/stage3_batch1/01_动态词导演面板.png` | 动态词块下出现「AI 导演」入口；展开后标题「局部 AI 导演 · 修改动态视频提示词」，含输入框与「生成修改建议」 |
| 动态词 BLOCKED 状态 | `docs/evidence/stage3_batch1/02_动态词BLOCKED状态.png` | 输入「人物表情再压抑一点，人物身份、服装和剧情都不变。」后，红色提示「本次没能生成真实修改方案」，展示通道不可用人话原因；无应用按钮 |
| 静态提示词局部导演面板 | `docs/evidence/stage3_batch1/03_静态词导演面板.png` | 静态首帧词块下入口展开后标题「局部 AI 导演 · 修改静态首帧提示词」，与动态标签正确区分 |

补充实测：
- 两个入口分别挂在动态块与静态块下，展开互不串扰；面板内只展示用户输入、AI 分析/建议、前后对比、确认操作，未展示技能注册表、状态机或调度日志。
- HTTP 直测 `…/director/local/propose`（static，请求「只改背景，人物和服装不变」）返回 `status=BLOCKED`、`blockedReasonText=AI 通道当前不可用…ECONNREFUSED 127.0.0.1:18766`、技能记录 `INSUFFICIENT_EVIDENCE`。

## 7. 修改前后 Diff 与确认/拒绝/恢复测试

### 7.1 代码级 Diff 要点

- 新增技能清单：`tags: ['shot_revision','static','dynamic','static_prompt','dynamic_prompt']`，`dependsOn: []`，处理器 `handleRevision`。
- 编排 `proposeShotRevision`：约束 `constraints: [target]`，关注维度放入 `inputs.constraints`（不与既有技能标签撞库误选）。
- 补丁隔离：
  - static：`{ imagePrompt: revisedPrompt, copyReadyPrompt: '' }`，合并 `patch.x || shot.x` 回退原值；`videoPrompt` 不在补丁内。
  - dynamic：`{ copyReadyPrompt: revisedPrompt, videoPrompt: revisedPrompt }`；`imagePrompt` 不在补丁内。
- 前端面板：无方案时不渲染对比与应用按钮；`handleReject` 仅重置本地状态；`handleApply` 仅在 `result.proposal` 存在时发起。

### 7.2 确认 / 拒绝 / 恢复

| 场景 | 状态 | 证据 |
| --- | --- | --- |
| 未确认时原提示词不变 | **PASS** | propose 为只读；实测前后两个作品 `analysis.json` 未被本批运行改写，`snapshots/` 仍只有 `ver_1_initial.json` |
| 拒绝后保留原文 | **PASS（机制）** | 前端「放弃，保留原文」/「关闭」不调用任何写接口；后端无方案也不暴露 apply 触发路径 |
| 确认后才应用 | **BLOCKED（待通道）** | apply 接口与补丁隔离代码已就绪；因无真实 AI 方案，端到端落盘未能在本批点击走通 |
| 版本恢复 | **PASS（复用既有机制）** | 应用走 `applyUpdatedShotsToReverseItem` 自动快照；恢复走既有 `restoreReverseItemVersion`（历史版本面板 + 按 `versionId` 还原，本批未改动） |

### 7.3 七类修订场景（验收标准 B）

| 场景 | 状态 | 说明 |
| --- | --- | --- |
| 只修改人物表情 | **BLOCKED** | 依赖真实通道生成；技能上下文已含表情/情绪维度标注与人物保留约束 |
| 只修改场景背景 | **BLOCKED** | 同上；静态目标下场景维度已纳入上下文 |
| 只修改动态动作 | **BLOCKED** | 动态职责约束已下发；动作维度可被标注 |
| 修改对白且语义完整 | **BLOCKED** | 对白完整性由技能系统提示词约束；待通道验证 |
| 修改情绪且身份/剧情不变 | **BLOCKED** | 保留项由 `preserved` 回传；待通道验证 |
| 关联修改识别影响范围 | **BLOCKED** | 影响只进 `risks`，不越权改邻镜；待通道验证 |
| 用户要求不变的内容确实未改 | **BLOCKED** | 纪律已写入技能提示词；端到端保真度待通道恢复后对照 Diff 核验 |

## 8. 作品隔离测试

- **后端单作品读取**：`proposeShotRevision / applyShotRevision` 入参仅 `itemId`，`getReverseItem` 按 id 定位唯一档案；编排上下文（邻镜、创作设定）全部来自该档案，未读取其他反推作品。
- **审计分目录**：两个作品的审计记录分别落在各自 `_director_audit/<itemId>/` 下（§5.2）。
- **离线双作品核验**：`stage3_local_director_check.json` 对两个作品分别调用，各自返回本作品镜头 key，未交叉回传剧情。
- **数据保护**：本批 propose 全链路只读；未删除、迁移或覆盖正式作品数据；未修改正式短剧工作台与其他作品历史分析结果。
- 前端切换作品复用既有列表选中与 `replaceActiveItemInList` 刷新机制；局部导演实例以当前 `activeItem.id` 与镜头 `shotKey` 绑定。

## 9. 自动化与构建结果

| 命令 | 结果 |
| --- | --- |
| `npm run lint`（`tsc --noEmit`） | **PASS**，退出码 0，无类型错误 |
| `npm run test:director` | **PASS**，合计 23 项，通过 23，失败 0 |
| `npm run build`（Vite） | **PASS**，构建成功；仅既有 chunk >500kB 体积告警 |
| `tools/director/run_local_director_check.ts` | **PASS**，结论：通道不可用时如实 BLOCKED，链路与记录真实，未伪造结果 |

产物：
- `tools/director/output/stage3_local_director_check.json`（离线核验明细）
- `tools/director/output/stage3_batch1_acceptance.json`（本批验收状态汇总）

## 10. 明确未做的事项（对照禁令）

1. 未重写第二阶段 Skills 调度系统；2. 未重写 L2 剧情理解引擎；3. 未恢复 L2 独立普通页面；4. 未重复开发 media-parser / 下载器 / 多模态解析链路；5. 未重做作品上下文隔离；6. 未重复开发持久化/版本/备份/复制；7. 未接入图片或视频生成 API；8. 未修改正式短剧工作台；9. 未擅自修改其他镜头提示词；10. 未自动覆盖原提示词；11. 未伪造 AI 回复、技能执行记录或成功状态；12. 未执行 git commit/push/reset/clean；13. 未删除、迁移或覆盖正式作品数据。

## 11. 待通道恢复后的复验清单（本批不实现）

- 七类修订场景的真实前后 Diff 与保留项保真度核验。
- 确认应用 → 快照生成 → 历史版本恢复的端到端 GUI 走通。
- 第二个作品切换后局部导演上下文随作品刷新的人工复核。
- 全局 AI 审片助手：本批仅保证架构可后续接入，**未开发**。
