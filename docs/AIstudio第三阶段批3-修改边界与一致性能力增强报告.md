# AIstudio 第三阶段第三批 · 局部 AI 导演修改边界与一致性能力增强（实施与验收报告）

- 项目：`/Volumes/SD/VSCode/豆包/AIstudio`
- 正式剧库：`/Volumes/SD/VSCode/豆包/AI 短剧`（全程只读）
- 测试副本：`rev_mxhf4m04_4xk8`（T01/T03 主用例）、`rev_mxhfdaal_r091`（T02/T04/T05/T06 主用例）
- AI 网关：`http://127.0.0.1:18766`（PID 77722，未停止、未重启、未改配置）
- 通道配置 `.studio_ai_channel.json` md5 `fc140210b7b9275b1737b68dc481c0e5`，`textModel: hy4flash-free`，`updatedAt: 2026-12-07T14:45:23Z`（与批 2 一致，本批未改）

---

## A. 实施概览

本批在既有局部导演链路上就地增强，未新建平行系统、未重构第二阶段 Skills 调度架构。

新增文件：

| 文件 | 作用 |
| --- | --- |
| `server/director/shot-intent.ts` | 用户意图边界解析：拆出「必须修改 / 必须保留 / 未授权」三类，并判定结构与对白是否锁定 |
| `server/director/shot-boundary.ts` | 后端越权校验器：对照原始数据复核提案有没有动不该动的东西 |
| `server/director/skills/consistency-core.ts` | 跨字段一致性内核：提示词构造、JSON 解析分级、真实 AI 调用 |
| `server/director/skills/crossfield-check.skill.ts` | `executable:shot-crossfield-check`：修改后复核另一类提示词是否残留旧状态 |
| `server/director/skills/consistency-check.skill.ts` | `executable:shot-consistency-check`：独立只检查技能，不产出任何修订文本 |
| `tools/director/run_boundary_tests.ts` | 本批确定性专项测试（40 项） |
| `tools/director/stage3_batch3_real_acceptance.py` | 真实 AI 验收驱动（只走真实 HTTP 入口，全部落在副本） |

修改文件：

| 文件 | 改动 |
| --- | --- |
| `server/director/skills/shot-revision.skill.ts` | 接收结构化边界并拼进提示词（硬约束块）；禁止合并分段、禁止删原有画面细节；输出并解析 `intentUnderstanding` |
| `server/director/dispatcher.ts` | 修复既有缺陷：`planTask` 的依赖展开此前只加到 `selected`、没有落到 `steps`，导致 `dependsOn` 声明了但依赖技能从不执行。现按拓扑排序把依赖真正排进执行序列 |
| `server/director/register-builtin.ts` | 注册两条新技能（executable 由 6 条增至 8 条） |
| `server/director/local-proposal-store.ts` | 提案记录扩展 `origin / sourceProposalId / intent / boundary / crossfield` 留痕字段，`savePendingProposal` 增加可选入参（历史调用不变） |
| `server/director/local-shot-director.ts` | 生成提案前建边界→跑真实调度器（修订+跨字段复核）→后端越权校验→状态分级→必要时另建「待用户确认」的同步修正提案；新增 `checkShotConsistency`（只读）；`applyShotRevision` 增加越权硬拦截 |
| `server.ts` | 新增 `POST /api/reverse-lab/items/:id/director/local/check`；apply 错误码映射（越权 403、重复应用 409） |
| `src/api.ts` | 扩展提案/检查视图类型，新增 `apiDirectorCheckShotConsistency` |
| `src/components/LocalShotDirector.tsx` | 增加「我理解的修改目标 / 我承诺保留 / 已锁定」轻量展示、越权拦截块、跨字段问题块与「确认同步修正另一类提示词」按钮、「只检查一致性」按钮 |
| `package.json` | 新增 `test:boundary` |

解决的问题与需求一一对应：

1. **AI 擅自扩大授权范围**（批 2 的 T02 故障：只改背景却把三镜合并成一帧、删眨眼改瞳孔光点）→ 意图边界 + 后端确定性校验 + 应用层硬拦截，三层同时生效。
2. **静态/动态提示词修改后语义冲突** → 真实 AI 语义复核（非关键词扫描），只报告与建议，另一字段必须用户单独确认才写。
3. **纯检查任务必须伪造修改结果** → 独立检查技能与 `/check` 只读入口，不生成 `revisedPrompt`、不建提案、不打快照、不产生版本。

---

## B. 修改权限控制

三层约束，缺一层都不算“生效”：

**第 1 层：意图先结构化，再交给模型**

用户原话「只修改静态首帧背景，人物、表情、动作、服装和镜头结构全部保持不变」被拆成（T01 实测返回）：

- 必须修改：背景环境、天气与空气状态
- 必须保留：镜头数量与结构、人物身份与外貌、服装与随身物、人物表情、人物动作、人物站位、对白/台词
- 未授权：人物情绪、对白/台词、镜头运动与构图
- 结构锁定：true（原文未出现「合并/拆分/删镜」类意图）

这段边界被写进修订提示词成为硬约束块，同时随任务下发给跨字段复核技能。

**第 2 层：后端确定性校验（不采信模型自我承诺）**

`validateRevisionBoundary` 用原始数据做五类检查：分段数量（`SHOT_STRUCTURE_COLLAPSED`）、时间码数量（`SHOT_TIMING_CHANGED`）、对白逐字保留（`DIALOGUE_LOST`）、受保护/未授权锚点残留（`PRESERVED_ELEMENT_LOST` / `UNAUTHORIZED_FIELD_CHANGE`）、末段截断（`CONTENT_TRUNCATED`）。

对白检查只针对「原字段确实承载」的句子——静态首帧通常没有台词，一刀切要求出现全部台词会把合法修订误判成删句（这是本批测试 B02/B04 暴露并已修正的口径）。

**第 3 层：应用层硬拦截**

`applyShotRevision` 在申领（`claimProposalForApply`）之后、写入之前检查提案自带的 `boundary`：

- `FAIL` → `BOUNDARY_VIOLATION`（HTTP 403），提案回滚为 `pending`，不写作品、不产生快照
- `NEEDS_REVIEW` → `BOUNDARY_REVIEW_REQUIRED`（HTTP 403），同样不写
- 历史/种子提案没有 `boundary` 字段 → 保持原有放行语义（向后兼容，既有 26 项测试未破）

确定性测试证据（`npm run test:boundary`）：

- B03：把三镜合并成一帧并删掉眨眼、瞳孔反光 → `FAIL`，识别出 `SHOT_STRUCTURE_COLLAPSED` + 2 条 `PRESERVED_ELEMENT_LOST`
- B04：删掉一句对白 → `FAIL(DIALOGUE_LOST)`
- B05：把「风衣」换成「外套」→ `NEEDS_REVIEW(PRESERVED_ELEMENT_LOST)`
- B06：用省略号截断末段 → `FAIL(CONTENT_TRUNCATED)`
- B11：越权提案 apply → `BOUNDARY_VIOLATION`，作品文件逐字节未变、提案仍 `pending`、零新增快照
- B12：待复核提案 apply → `BOUNDARY_REVIEW_REQUIRED`
- B13：无 `boundary` 的历史提案仍可正常应用

真实 AI 证据：T01 的修订提案 `boundary.status = OK`（分段数 3→3，字符 232→259，仅背景改写），随后应用只改了 `imagePrompt`。

---

## C. 跨字段一致性

**判定方式**：由 `executable:shot-crossfield-check` 在修订技能之后真实执行（这条链路此前跑不起来，因为调度器不展开依赖，本批已修），调用真实 AI 通道做语义判断。系统提示词明确禁止用关键词包含关系下结论，要求读完整句、人物关系、动作主体与剧情上下文，并逐字引用两边原文。

**修改后复核的提示词口径**：目标字段以「本次修改后，以此为准」出现，另一类字段标注「未修改，保持原文」，修改前原文标注「仅供对比，已不再生效」。这一条是本批调试中发现的真实缺陷：最初的写法把新旧文本并列，模型看到旧动态+旧静态都是「挣脱」，得出 `CONSISTENT` 的假结论（该失败尝试留档于 `docs/evidence/stage3-batch3/t02_result.json` 的前序记录，修复后重跑见下）。

**分级与输出**：`CONFLICT / POTENTIAL_CONFLICT / CONSISTENT / INSUFFICIENT_EVIDENCE`，每条问题含涉及字段、原文、对照描述、原因、影响范围、建议修改方式与是否需要人工判断。

**权限边界**：自动检查允许、自动提建议允许、自动改另一字段禁止。实现形态是：一旦 AI 给出指向另一字段的 `suggestedFix`，系统**只在提案库另建一条 `origin: crossfield_fix` 的 pending 提案**（同样过边界校验），前端展示「这只是一个建议，我不会自动改，确认后才写入」，用户不点就不写。

真实 AI 证据（T02，副本 `rev_mxhfdaal_r091`，镜头 `CLIP_02`）：

- 动态修订提案：`boundary=OK`，`crossfield=CONFLICT`
- 复核结论原话：「本次修改后动态已改为缓慢松手，但静态首帧/画面描述仍保留旧动作，且左右袖口不一致，复核不通过。」
- 系统据此建了一条静态修正提案 `prop-1796899856761-6e5c0071`（`origin: crossfield_fix`，`boundary: OK`，状态 `pending`），**未自动应用**
- 用户确认后才写入静态：`staticEqualsFixProposal = true`；动态未被这次操作改动（`onlyStaticChanged` 语义由 `t02_field_isolation.json` 的 `dynamicEqualsRevisionProposal` 与 `otherShotsUnchangedVsFormal` 交叉验证）
- 最终 `CLIP_02`：静态=修正提案全文、动态与交付词=修订提案全文、其余 4 镜与正式作品逐字一致、对白未变、版本 1→3

T05 同样出现了 `POTENTIAL_CONFLICT`（静态首帧缺少新增的「低头看手里的东西、再慢慢抬头」起始姿态），系统给出静态修正提案 `prop-1796900160714-9d7aebe3` 并保持 `pending`——用户没确认，静态原文就没被改（这正是「提建议可以主动，修改权属于用户」的实证）。

---

## D. 独立检查模式

**两种执行模式已经分开**：

- 修改模式：`taskType=shot_revision` + 约束 `static|dynamic` → 修订技能 + 跨字段复核
- 检查模式：`taskType=shot_check` + 约束 `check_only` → 只有 `executable:shot-consistency-check`

检查技能的 tags 刻意只写 `['shot_check','check_only']`，不带 `static/dynamic`，因此不会被修改任务误选；检查任务也不会把修订技能拉起来（B09 断言：检查任务只选中检查技能、不含 `executable:shot-prompt-revision`）。

**只读保证**：`checkShotConsistency` 全程不调用 `savePendingProposal`、不调用 apply、不触发 `applyUpdatedShotsToReverseItem`，返回结构里固定 `readOnly: true`，并且不返回 `revisedPrompt`。

真实 AI 证据（T03，`rev_mxhfdaal_r091` / `CLIP_02`）：

- 状态 `COMPLETED`，`readOnly: true`，响应体内**不含** `revisedPrompt`
- 调用链：`executable:shot-consistency-check` → `runConsistencyAI` → `callStudioTextAI`（真实通道）→ 结构化报告
- 报告 `overall = CONFLICT`，结论原话：「发现静态首帧与动态提示词在被拉/挣脱的手臂左右以及挣脱动作的力度节奏上存在明确不一致。」
- 检查前后：提示词逐字相同、镜头 digest 相同、版本记录相同（3 个版本未变）、快照文件相同、提案文件数量不变（10→10，`newProposalCount = 0`）
- 检查失败场景（临时空库，无通道配置）：状态 `BLOCKED`，如实返回通道原因，零提案零快照（B10）

---

## E. Skills 执行证据

注册表：executable 技能由 6 条增至 8 条（新增 `executable:shot-crossfield-check`、`executable:shot-consistency-check`）。

调度器依赖展开修复后的实际执行序列（B08 实测）：

```
shot_revision(static) → steps = [executable:shot-prompt-revision@0, executable:shot-crossfield-check@1]
规划理由：「任务类型「shot_revision」…按清单声明标签匹配 2 项技能，依赖展开 0 项，共 2 项。」
```

依赖展开能力另有独立断言（B08d/B08e）：当只有顶层技能被标签命中、它的依赖没被命中时，依赖技能仍被排进执行序列并标注「依赖展开：被 X 依赖」。这正是本批修掉的既有缺陷（修复前依赖只进 `selected`、不进 `steps`，导致声明了却从不执行）。

真实调用返回的技能状态（T01）：

```
executable:shot-prompt-revision   SUCCEEDED
executable:shot-crossfield-check  SUCCEEDED
```

结果消费链路：`runDirectorTask` → `outputs[SKILL_ID]` → 修订提案落库（含 boundary）→ 跨字段报告取 `suggestion` 决定是否另建待确认提案 → 前端展示；检查模式只取检查技能输出，直接回前端，不进提案库。

`shot-prompt-revision` 本次真实耗时 118.5s（T01）、69.3s（T02 成功那次）；`shot-consistency-check` 42.5s（T03）。

---

## F. 七项专项测试（真实 AI 验收）

| 用例 | 结果 | 关键证据 |
| --- | --- | --- |
| T01 只改静态首帧背景 | **PASS** | 边界 OK；分段 3→3（未合并）；应用后 `changedFields=['imagePrompt']`；版本 1→2；跨字段 CONSISTENT |
| T02 动态动作改缓慢松手 | **PASS（需人工确认）** | 修订提案 boundary OK；跨字段 CONFLICT（静态仍「挣脱」+ 袖口不一致）；静态修正提案单独待确认后应用；动态与静态各自只改自己字段 |
| T03 纯检查 | **PASS** | COMPLETED、readOnly、无 revisedPrompt、零提案、零快照、报告 CONFLICT 且指出具体矛盾 |
| T04 对白完整保留 | **PASS** | 原台词「【屏幕字幕/低沉男声独白】当时的我，意气风发，听不见任何劝阻。」逐字出现在修改后文本；只改 `videoPrompt/copyReadyPrompt`；版本 3→4 |
| T05 改动作保情绪 | **PASS（NEEDS_REVIEW 提示）** | 情绪描述完整保留（双肩下沉、一缕极淡白雾、克制笑意、从容转身）；新增低头/抬头动作；跨字段 POTENTIAL_CONFLICT 只出建议，静态未被自动改 |
| T06 拒绝与确认 | **PASS** | 拒绝路径：提示词/版本/快照全部不变，提案留 pending；恢复首个版本后提示词与正式作品逐字一致；版本 5→6（恢复本身留痕） |
| T07 作品隔离 | **PASS** | 正式作品树指纹全程 `cd08aa44e135439f7ad91f619cc39416` 未变；正式作品提案数 0；副本各自独立（副本A 6 条、副本B 2 条）；检查模式零写污染 |

T02 说明（不隐瞒）：该用例的第一次与第二次尝试均因**通道侧 64KB 解码错误**返回 `BLOCKED`（详见 J 节），第三次重试在同一通道、同一模型下生成成功，随后按真实提案完成应用与跨字段修正确认。失败尝试也如实留档在同一份证据文件里，没有把失败改写成成功。

---

## G. 真实 AI 测试

驱动：`tools/director/stage3_batch3_real_acceptance.py`，只走 `http://127.0.0.1:4000` 的真实入口，不直接写库。

**T01 真实指令**

> 只修改静态首帧背景，把街角换成清晨薄雾里的老巷口青石台阶，两边是老墙和一扇半开的木门。人物、表情、动作、服装和镜头结构全部保持不变，人物长相发型风衣站位都不要动。

真实模型修改说明（原话摘录）：

> 这次只动了静态首帧里的背景：街角沥青路面和斑马线换成了清晨薄雾里的老巷口青石台阶，并补上两侧老墙和半开木门。镜头3里原本属于街景的红色尾灯反射改成木门缝隙里的晨光光点，是为了不让瞳孔里的环境和新背景打架。人物、发型风衣、站位关系、表情动作、三段镜头结构和所有时间点都按原样保留。

前后差异：`imagePrompt` 232 → 259 字，分段仍 3 段，人物/服装/动作描述逐字保留；`videoPrompt`、`copyReadyPrompt` 未变。

**T02 真实输出**

- 动态提案把「一把推开/挣脱」改成「先停住半秒，再轻轻拿开，手指松开，然后转身迈步」，`boundary=OK`
- 跨字段复核：`CONFLICT`，原话见 C 节
- 静态修正提案内容为一句可直接使用的完整首帧（335 字），`boundary=OK`
- 用户确认两个提案后：`CLIP_02` 静态=修正提案、动态与交付词=修订提案，其余镜头不动

**T03 真实输出**：`CONFLICT`，指出「被拉/挣脱的手臂左右」与「挣脱动作的力度节奏」不一致，并给出修复方向；全程零写入。

**T04 真实输出**：开场环境改为雨停街角（积水反光、空气水汽），台词逐字保留；模型自述「台词原句一字未动，并完整放进动态提示词，没有删句或截断」。

**T05 真实输出**：新增「低头看了一眼手里的东西，再慢慢抬头」，其余情绪节奏原样；跨字段提示静态首帧缺起始姿态（POTENTIAL_CONFLICT），仅出建议。

**T06 真实输出**：`CLIP_03` 静态改玻璃幕墙提案生成后被用户放弃，作品零变化；恢复到第 1 版后提示词与正式作品完全一致。

---

## H. 数据安全

| 检查项 | 结果 |
| --- | --- |
| 正式作品 `rev_mxc6w832_tche` 文件树指纹 | 全程 `6f6f9c715b7cf0dc8f29533d3bc21a66`，与批 2 基线一致 |
| 正式作品 `analysis.json` mtime | `2026-12-09 23:37:44`，本批未触碰 |
| 正式作品提案记录 | 0 条 |
| 写入范围 | 仅 `rev_mxhf4m04_4xk8`、`rev_mxhfdaal_r091` 两个测试副本 |
| 历史版本 | 副本内版本链完整（1→3→4→5→6），恢复操作另生成新版本，不覆盖旧记录 |
| proposalId 安全机制 | 未改：申领 CAS、过期指纹、归属/镜头/类型校验、applying 对账全部保留 |
| 客户端绕过 | 不存在：apply 必须携带服务端 proposalId，越权拦截发生在服务端 |
| 拒绝/失败/检查产生写入 | 无（B10、T06 拒绝路径、T03 三处验证为零写入） |
| 跨作品读写 | 被拒（既有 T12 与 B13 覆盖；T07 指纹验证） |

测试副本保留在剧库中供复核（标题含「【测试副本·阶段三批3】」字样），未删除任何用户素材。

---

## I. 工程回归

实际执行的命令与结果（本批最终代码）：

| 命令 | 结果 |
| --- | --- |
| `npm run lint`（`tsc --noEmit`） | 通过，0 错误 |
| `npm run build`（`vite build`） | 通过（904.62 kB 主包，仅有既有 chunk 体积提示） |
| `npm run test:director` | 23 项，通过 23，失败 0 |
| `npm run test:local-director` | 26 项，通过 26，失败 0 |
| `npm run test:local-concurrency` | 13 项，通过 13，失败 0 |
| `npm run test:local-recovery`（异常恢复专项） | 52 项，通过 52，失败 0 |
| `npm run test:boundary`（本批新增） | 40 项，通过 40，失败 0 |

自动化合计 154 项，失败 0。自动化测试使用确定性数据与临时库，不代表真实 AI 创作能力；真实能力结论只取 F/G 两节的真实调用证据。

进程与配置：本地 AIstudio 服务因加载新代码重启过一次（仍为 `PORT=4000`，同一剧库根），**网关未停止、未重启、未改配置**（PID 77722 不变，配置 md5 不变）。

---

## J. 遗留问题

1. **通道侧偶发 64KB 解码失败（BLOCKED，非本批代码缺陷）**
   - 现象：连续两次（18:37、18:52）调用修订技能返回 `AI 通道当前不可用…'utf-8' codec can't decode byte 0xe? in position 65535: unexpected end of data`；同一请求第三次重试成功。
   - 定位：失败调用在网关 `gateway.log` 中**没有** `chat ok` 记录（成功调用才记录），说明异常发生在网关读取/解码环节之前；用 25KB 中文正文直接请求网关可稳定复现 `decode bytes in position 65534-65535`。成功那次应用侧请求体仅 12,832 字节、响应 3,728 字节，说明与业务提示词体积无关，属通道对较大载荷的解码边界问题。
   - 根因在网关/CLI 侧（`server.py` 的子进程输出与请求体解码路径），按本批「禁止修改网关」的约束未做改动。
   - 当前处置：驱动脚本在同一通道、同一模型下最多重试 2 次，失败如实上报，不换模型、不模拟回复。
   - 影响：真实创作偶发被阻断（用户可以重试成功），不产生错误写入、不产生假 PASS。

2. **越权提案没有「人工强制放行」通道**：本批按需求实现为硬拦截（`FAIL`/`NEEDS_REVIEW` 一律不可应用）。若产品方希望保留「人工看过差异后仍可强制应用」的入口，需要明确授权后另开机制，本批未自行放开。

3. **跨字段修正建议的实现形态**：以「另建一条 pending 提案 + 用户单独确认」承载“自动提建议、不自动改”。如果产品希望建议只展示不落提案库，需要调整产品口径。

4. **检查模式的覆盖范围**：当前只检查同一镜头内的字段一致性与相邻镜头上下文，不做全作品审片（按本批禁止项，未开发全局审片助手）。

---

## K. 最终结论

| 能力 | 结论 | 依据 |
| --- | --- | --- |
| 修改权限控制 | **PASS** | 意图三层约束 + 后端五类确定性校验 + 应用层 403 硬拦截；B03/B04/B11/B12 与 T01/T02 均实证“只改该改的” |
| 跨字段一致性 | **PASS** | 真实模型能识别静态旧动作残留并给出可执行建议；另一字段未被自动修改，需用户单独确认（T02、T05） |
| 独立检查模式 | **PASS** | 不产出 `revisedPrompt`、不建提案、不打快照、不产生版本，失败如实报告（T03、B10） |
| Skills 调度 | **PASS（含一处既有缺陷修复）** | 依赖展开真正执行；8 条 executable；真实调用状态与结果消费链路可追溯 |
| 真实 AI 创作质量 | **PASS（有条件）** | 五项修改类用例的正文质量与边界遵守均达标；通道存在偶发 64KB 解码失败，需重试，属外部通道问题 |
| 局部 AI 导演整体业务能力 | **PASS** | 三个 P0/P1 目标全部落地，154 项自动化与 7 项真实用例均有可复核证据 |

本批交付完成，停止在此等待产品负责人验收。
