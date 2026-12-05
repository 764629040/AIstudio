# 片型与逐镜自动技能路由表（含极化流派点将矩阵）

> **原则**：用户只负责表达戏感、情绪或画面效果，不需要点名任何技能；你必须先判断**场次的极端美学流派**，只激活对应的 `styles/*.md` 极化子卡 ＋ `styles/seedance-craft-core.md` 光学去平庸底座，严禁不同流派混用稀释风格。
> **防膨胀铁律**：同一槽位只认一个主技能与一个流派极化子卡；绝不让多套冲突的色彩/运镜体系互相打架。

---

## 一、极化流派点将表（读 S1/S3/S5 戏感自动切入对应流派，拒绝 6 分平庸模板）

| 剧情气质 / 美学极端 | 唯一激活的极化子技能卡（互不兑水） | 同步加载底座 | 核心视听签名 |
|---|---|---|---|
| **文艺极端 A｜潮湿霓虹抽帧暧昧**（都市深夜/错过/窥视） | `styles/art-neon-drift.md` | `styles/seedance-craft-core.md` | 35mm 复古定焦＋病态钠绿/暗红湿地面反射＋门框玻璃遮挡偷窥＋禁止平视对称 |
| **文艺极端 B｜冷峻诗意大空间吞噬**（荒野/宿命/无声悲剧） | `styles/art-cold-epic.md` | `styles/seedance-craft-core.md` | 16mm/24mm 超广角＋低饱和阴天散射＋环境占 5/6＋删光微表情与配乐 |
| **惊悚悬疑｜16mm 漂白窒息潜行**（诡异/监视/精神崩裂） | `styles/thriller-16mm.md` | `styles/seedance-craft-core.md` | bleach-bypass 银冷死黑＋斜构图不回正＋无缓动潜行推镜＋画外音移焦揭示 |
| **极端情绪 A｜克制隐忍与话轮拉扯**（分手/留白/延时泪） | `library/emotional-performance.md` | `styles/seedance-craft-core.md` | 抢话重叠 0.2s＋卡顿落转折词＋唇部防崩＋台词落后延时泪 |
| **极端情绪 B｜疯批癫狂与情绪暴走**（笑哭反差/掀桌/逼仄） | `styles/emotion-manic-burst.md` | `styles/seedance-craft-core.md` | 先低笑后骤僵＋静水 2s 一秒掀桌＋贴身压迫跟拍＋高压静默 |
| **动作轨 1｜写实武侠 / 现代搏击** | `library/action-vfx.md`（AV-01~09） | `~/.agents/skills/fight-scene-director/SKILL.md` | 空间六段换手＋起爆顿收四拍＋兵器独占锁＋严禁 UE5/CG 防假脸 |
| **动作轨 2｜修仙 / 玄幻 / 高燃国漫** | `library/action-vfx.md`（AV-09~10） | `~/.agents/skills/fight-scene-director/SKILL.md` | `0.8–2s` 瞬闪脉冲＋FPV 贴剑俯冲＋磁吸逆向压缩＋去水五律＋开屏爆音 |
| **动作轨 3｜科幻巨物 / 重工业机甲废土** | `styles/scifi-mecha-titan.md` | `styles/seedance-craft-core.md` | 模拟 IMAX 35mm 宽银幕＋低仰揭示升镜＋0.3s 重机械阻尼＋哑光战损 |
| **地方风情 / 写实烟火群像文旅** | `library/literary-aesthetics.md` | `~/.agents/skills/CINEDANCE提示词导演/SKILL.md` | 前中后三层纵深不断档＋实景主从冷暖光源＋环境底噪垫底 |

---

## 二、S1–S7 按步骤精准调度表

| 步骤 | 自动调度动作（读对应技能 `SKILL.md`） | 技能实体路径（如本地未装则自动降级到 `director-craft.md`） |
|---|---|---|
| **S1–S2 立项与骨架** | 先加载 `references/story-craft.md`（立项绿灯、前三集推进、四阶梯与反派动机建档），再配合 `微短剧创作` 定边界 | `references/story-craft.md`<br>`~/.agents/skills/微短剧创作/SKILL.md` |
| **S3 剧本与台词** | 写稿按 `微短剧创作` + `references/story-craft.md`（**避 AI 套名/清 AI 酸词/长剧四维防吃书账本**）；**强对手戏冲突**借用 `真实演技对话提示词` 话轮规律；**初稿完即过审**调 `红果审剧本` | `references/story-craft.md`<br>`~/.agents/skills/红果审剧本/SKILL.md`<br>`~/.agents/skills/真实演技对话提示词/SKILL.md` |
| **S4 资产设定与出图** | 角色/场景/道具资产盘点与生图提示词调 `AI图片资产生成`（要电影质感开其 Cinema DNA 模式）；若需极致电影光影单帧氛围参考 `cinema-dna-21x9x3`（画幅仍按 S1 不死写 21:9） | `~/.agents/skills/AI图片资产生成/SKILL.md`<br>`~/.agents/skills/cinema-dna-21x9x3/SKILL.md` |
| **S5 拆镜与生成组打包** | 镜头语言拆解调 `导演思维`（**一镜一动作**），再按 `references/director-craft.md` 打包成 4–15s 生成组（**打斗场**同步加载 `fight-scene-director` 排六段空间线） | `~/.agents/skills/导演思维/SKILL.md`<br>`~/.agents/skills/fight-scene-director/SKILL.md` |
| **S6 分镜首帧图** | 以 S4 已锁 `★采用` 资产为参考主图，调 `AI图片资产生成` 输出或修改分镜首帧；坚持“换景别/换角度即独立出首帧” | `~/.agents/skills/AI图片资产生成/SKILL.md` |
| **S7 视频生成提示词** | **先读本组 S5 动作与场次用途，再按下面「逐镜切刀规则」融合加载**，最终按导演台当前激活协议（`adapters/`）格式化输出 | 见下表「三、S7 逐镜切刀融合规则」 |

---

## 三、S7 逐镜切刀融合规则（同一部剧不同镜头自动换刀）

写每一条生成组（G01–G14）的提示词时，允许按组内包含的镜头特征动态组合：

1. **打斗 / 追逐 / 动作变招组**
   - **主技能**：`~/.agents/skills/fight-scene-director/SKILL.md`
   - **按子类型切轨**：①**写实武侠/搏击**加载 `library/action-vfx.md` `AV-01~09`（含兵器独占锁与重力滑退）；②**修仙/玄幻/高燃国漫**加载 `AV-09~10`（`0.8–2s` 瞬闪快切 + FPV 俯冲 + 逆向压缩去水五律 + 开屏爆音）。
2. **强情绪对白 / 哭戏 / 隐忍或疯批爆发组**
   - **主技能**：`~/.agents/skills/真实演技对话提示词/SKILL.md`
   - **按情绪极性切流派**：①克制隐忍加载 `library/emotional-performance.md`；②疯批癫狂/笑哭骤停加载 `styles/emotion-manic-burst.md`（必叠 `styles/seedance-craft-core.md` 拒绝磨皮）。
3. **大场景 / 极化文艺 / 心理惊悚 / 科幻巨物组**
   - **主技能**：`~/.agents/skills/CINEDANCE提示词导演/SKILL.md`
   - **按流派点将加载**：严禁全用同一种模板！按上面「一、极化流派点将表」精准挂接 `styles/art-neon-drift.md`、`styles/art-cold-epic.md`、`styles/thriller-16mm.md`、`styles/scifi-mecha-titan.md` 或 `library/literary-aesthetics.md`（每次写作必读 `styles/seedance-craft-core.md` 锁定模拟器材与去平庸规则）。

---

## 四、没有对应技能或想新装技能时怎么处理

1. 若本机缺少某个垂直品类技能（例如需要全新二次元特效、POV 运动等），先用本机已有的 `find-skills`（`~/.agents/skills/find-skills/SKILL.md`）查找或建议安装；
2. 安装后通过 `references/sample-absorb.md` 做小样实测：好用的保留为主技能或抽血入 `library/`，平庸的直接淘汰，不在流程里长期并存多个同类主技能。
