import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildStepSkillHardRules, callStudioTextAI } from './ai-channel.ts';

const execFileAsync = promisify(execFile);

export const INDEPENDENT_SKILLS_ROOT = '/Volumes/SD/VSCode/Antigravity/skills';
export const AGENTS_SKILLS_SYMLINK_ROOT = path.join(os.homedir(), '.agents', 'skills');

export interface ReverseDimensionRow {
  dimension: string;
  extracted: string;
  directorIntent: string;
}

export interface ReverseShotItem {
  shotId: string;
  timeRange: string;
  dialogue: string;
  cameraAndLight: string;
  videoPrompt: string;
  /** 以下为懒人直出生成参数（明确时长档位、画幅、格式、帧率、合并/分段逻辑与剪辑用法） */
  clipId?: string;
  generationMode?: 'single_shot' | 'multi_shot_merge' | 'editor_title_card';
  generationModeLabel?: string;
  generateDurationSec?: number;
  aspectRatio?: string;
  formatSpec?: string;
  recommendedModel?: string;
  editUsageNote?: string;
  copyReadyPrompt?: string;
}

export interface ReverseProductionPlan {
  strategy: 'hybrid_merge' | 'per_shot' | 'one_take_merge';
  strategyTitle: string;
  explanation: string;
  totalAiClips: number;
  totalGenerateSec: number;
  targetFormat: string;
  assemblyOrder: string[];
}

export interface ReverseLabItem {
  id: string;
  title: string;
  author: string;
  sourceUrl: string;
  awemeId?: string;
  createdAt: string;
  styleTag: string;
  stats?: {
    digg?: number;
    comment?: number;
    share?: number;
    collect?: number;
  };
  probe: {
    width: number;
    height: number;
    duration: number;
    fps: number;
    shotCount: number;
    avgShotLen: number;
    shotDurs: number[];
  };
  contactSheetRel?: string;
  videoRel?: string;
  productionPlan?: ReverseProductionPlan;
  dimensions: ReverseDimensionRow[];
  shots: ReverseShotItem[];
  originalShots?: ReverseShotItem[];
  aiModifiedShotIds?: string[];
  reusableFormula: {
    name: string;
    summary: string;
    bestFor: string[];
    beats: string[];
    antiDriftRules: string[];
  };
  linkedSkillSlug?: string;
}

export interface IndependentSkillInfo {
  slug: string;
  title: string;
  description: string;
  sourceWork?: string;
  skillPath: string;
  symlinked: boolean;
  updatedAt: string;
}

export function reverseLabRoot(activeRoot: string): string {
  const dir = path.join(activeRoot, '.director_reverse_lab');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function itemDir(activeRoot: string, id: string): string {
  return path.join(reverseLabRoot(activeRoot), id);
}

function seedInitialSampleIfEmpty(activeRoot: string): void {
  const root = reverseLabRoot(activeRoot);
  const seedId = 'rui_jiaqian_7716087347271933311';
  const dir = path.join(root, seedId);
  const metaPath = path.join(dir, 'analysis.json');
  if (fs.existsSync(metaPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ReverseLabItem;
      // 若旧版预置样本缺少懒人直出 productionPlan，自动升级覆盖
      if (existing.productionPlan && existing.shots?.[0]?.copyReadyPrompt) return;
    } catch {
      // fall through to regenerate
    }
  }

  fs.mkdirSync(dir, { recursive: true });
  const prebuiltSheet = '/Users/mrhuang/.gemini/antigravity/brain/380fcc5c-80ed-4bb5-a487-bf739d3a834c/rui_contact_2s.jpg';
  let contactSheetRel: string | undefined;
  if (fs.existsSync(prebuiltSheet)) {
    fs.copyFileSync(prebuiltSheet, path.join(dir, 'contact_2s.jpg'));
    contactSheetRel = `${seedId}/contact_2s.jpg`;
  }

  const seed: ReverseLabItem = {
    id: seedId,
    title: '“回去得加钱”#再见 #前任 #异地 #分手',
    author: 'Rui微电影、',
    sourceUrl: 'https://v.douyin.com/0DcPI00haOA/',
    awemeId: '7716087347271933311',
    createdAt: '2026-12-06T22:00:00+08:00',
    styleTag: '3D 拟真动画 · 45s 冷暖双时空情感微电影',
    stats: { digg: 694, comment: 93, share: 75, collect: 118 },
    probe: {
      width: 1920,
      height: 1080,
      duration: 46.57,
      fps: 30,
      shotCount: 8,
      avgShotLen: 5.82,
      shotDurs: [3.07, 8.37, 11.5, 3.6, 3.8, 3.9, 4.1, 8.23],
    },
    contactSheetRel,
    productionPlan: {
      strategy: 'hybrid_merge',
      strategyTitle: '分段合并直出（5 条 AI 视频 + 1 个剪辑黑屏卡 = 46.5s 成片）',
      explanation:
        '不是 1 条 45s 直接生成（目前主流模型单次上限 5–15s），也不是拆成 10 条零碎 3s 盲目烧积分。本片按「同一场景连续多镜合并为 10s 直出」原则，拆成 5 条可直接生成的 AI 素材（1×5s + 4×10s = 45s）外加剪映 2s 黑屏字幕卡，生成完直接按 Clip 1→5 顺序拖入剪映卡点即成片。',
      totalAiClips: 5,
      totalGenerateSec: 45,
      targetFormat: 'MP4 · 16:9 · 1920×1080 · 30fps',
      assemblyOrder: [
        'Clip 1（生成 5s → 取前 3.1s）：雪夜出租车重逢开场',
        'Clip 2（生成 10s 多镜直出 → 完整用 10–12s）：暖光厨房煮面 + 卧室打包回忆蒙太奇',
        '后期黑屏卡（0 积分，剪映直接加 2.0s 黑底白字「十分钟后...」）',
        'Clip 3（生成 10s 多镜直出 → 取 8.5s）：车内沉默 → 女孩浅景深发问 → 后视镜四目相对',
        'Clip 4（生成 10s 多镜直出 → 完整用 10s）：男孩抹泪「回去当然可以」→ 车外透玻璃「但得加钱」→ 红眼苦笑',
        'Clip 5（生成 10s 单镜长推 → 取 8.2s）：暖光厨房低头吃面隐忍落泪首尾闭环',
      ],
    },
    dimensions: [
      {
        dimension: '剧情结构',
        extracted: '2行字幕锁10年关系 → 3s重逢 → 10s暖色日常倾诉 → 2s黑屏时间压缩(十分钟后...) → 沉默施压 → 双关提问(还回得下去吗) → 职业行话破防(但得加钱) → 8s回忆闭环',
        directorIntent: '极低信息成本建立前史，用“喜剧外壳包悲剧内核”在30s精准引爆。',
      },
      {
        dimension: '表演设计',
        extracted: '零大喊大叫：上车扶拉杆微怔、煮面盯碗嘴角下撇、双手死握方向盘目视前方、眼角单滴泪反光、抬右手用指背狠抹眼角、红眼克制苦笑',
        directorIntent: '用物理克制动作代替情绪嚎哭，把没流出来的眼泪留给观众自己补完。',
      },
      {
        dimension: '情绪设计',
        extracted: '拘谨意外(0-3s) → 孤独自述(3-16s) → 沉默临界(16-29s) → 笑中带泪破防+遗憾余韵(30-46.5s)',
        directorIntent: '层层压低后用一句带职业幽默感的台词瞬间刺穿防线，情绪后劲极强。',
      },
      {
        dimension: '镜头语言',
        extracted: '车内双人正拍 → 回忆中近景 → 黑屏卡 → 侧颜特写 → 前景虚化过肩 → 后视镜框中框双人眼神 → 车外透挡风玻璃正拍 → 8s回忆长镜',
        directorIntent: '用机位距离映射心理距离：从隔中控台并排到后视镜偷望，再到退至车外透玻璃的宿命疏离。',
      },
      {
        dimension: '摄影设计',
        extracted: '极浅景深（前景清晰/后景虚化）+ 后视镜框中框 + 左侧车窗清晰人物倒影，固定与极慢推机位为主',
        directorIntent: '用焦平面与反射面讲潜台词，同时极大降低 AI 生成多人物大走位的崩坏率。',
      },
      {
        dimension: '灯光设计',
        extracted: '严格冷暖双世界：雪夜车内冷蓝主光+仪表盘微暖边缘光；独居厨房暖黄顶光+逆光升腾白蒸汽',
        directorIntent: '色温即情绪开关，观众无需字幕提示即可零成本区分“回不去的温暖”与“冰冷当下”。',
      },
      {
        dimension: '场景设计',
        extracted: '封闭出租车前排（后视镜二维码挂件、行李箱拉杆、红格围巾）+ 独居厨房/卧室（面碗、热锅蒸汽、搬家纸箱与胶带）',
        directorIntent: '100% 道具叙事，零废景；封闭容器空间锁死人物服装与人脸一致性。',
      },
      {
        dimension: '视频生成提示词',
        extracted: '单镜头严格锁定「1个主体微动作 + 1个微表情变化 + 固定/极慢推机位 + 冷暖光位 + 固定道具锚点」',
        directorIntent: '彻底规避抽象情绪词与大幅转头，确保 AI 视频稳定出片。',
      },
      {
        dimension: '剪辑节奏',
        extracted: '开场3s → 铺垫8-11s → 2s黑屏断气 → 连续4刀3.6-4.1s密集推进 → 8.23s长镜收尾；30s金句后0.2s切入副歌+书法歌词',
        directorIntent: '黑屏留白与结尾8秒长镜是一前一后两处情绪呼吸阀，直接拉高评论与转发率。',
      },
    ],
    shots: [
      {
        shotId: 'Clip 1（覆盖 00:00–03.07s）',
        clipId: 'CLIP_01',
        timeRange: '00:00–03:07',
        generationMode: 'single_shot',
        generationModeLabel: '单镜直出 · 5秒',
        generateDurationSec: 5,
        aspectRatio: '16:9',
        formatSpec: 'MP4 · 1920×1080 · 30fps',
        recommendedModel: 'Seedance 2.0/2.5 / 即梦 3.0（文生视频或首帧图生）',
        editUsageNote: '平台选 5 秒档生成，导入剪映取前 3.1 秒，左上角加两行前提字幕，3.1 秒处踩节拍硬切 Clip 2。',
        dialogue: '南二环麻烦您（左上前提：两人相爱因父母反对被拆散，女孩出国，男孩成出租车司机）',
        cameraAndLight: '车内正面双人中近景 / 固定机位 / 雪夜冷蓝光+仪表盘暖光',
        videoPrompt: '皮克斯质感3D动画，雪夜出租车前排车内正面中近景。画面左侧副驾黑长发年轻女子穿驼色大衣系红格围巾，双手扶银色行李箱拉杆抬头微张嘴说话；右侧主驾深蓝针织衫配浅格衬衫年轻男子双手握方向盘，眼神微怔微偏头。后视镜悬垂绿色二维码挂件，车外夜雪路灯虚化，浅景深冷蓝夜光。',
        copyReadyPrompt: '【生成参数】画幅：16:9｜时长：5秒｜规格：1080p 30fps｜模式：单镜文生/图生视频\n【画面提示词】皮克斯质感3D动画，雪夜出租车前排车内正面中近景，固定机位浅景深。画面左侧副驾黑长发年轻女子穿驼色大衣系红格围巾，双手扶住银色行李箱拉杆，抬头望向右侧微张嘴开口说“南二环麻烦您”；画面右侧主驾深蓝针织衫配浅格衬衫的年轻男子双手握方向盘，听见声音瞬间眼神微怔并微微偏头。后视镜悬垂绿色二维码挂件，前挡风玻璃外夜雪与暖黄路灯虚化，雪夜冷蓝主光勾勒两人轮廓，仪表盘泛起微弱暖光，无多余大动作。',
      },
      {
        shotId: 'Clip 2（合并覆盖 03:07–16:00s）',
        clipId: 'CLIP_02',
        timeRange: '03:07–16:00',
        generationMode: 'multi_shot_merge',
        generationModeLabel: '多镜合并直出 · 10秒',
        generateDurationSec: 10,
        aspectRatio: '16:9',
        formatSpec: 'MP4 · 1920×1080 · 30fps',
        recommendedModel: 'Seedance 2.0/2.5（支持10s多镜切分直出）',
        editUsageNote: '1条 10 秒直接产出“煮面+搬家”两段暖光回忆，保证同一女孩服装脸型100%统一；剪映里可轻微放慢至 0.85x 铺满 12 秒自述旁白。',
        dialogue: '我在国外把他常给我煮的那碗面学会了，可怎么煮都不是那个味。对了，我去年搬了次家，现在住的离公司更近了。',
        cameraAndLight: '暖光厨房中近景慢推 → 独居卧室暖光中景平视 / 暖黄顶光+逆光白蒸汽',
        videoPrompt: '10秒两镜连贯3D动画回忆蒙太奇。0-6秒：夜晚独居公寓暖光厨房中近景，穿纯白短袖T恤扎低马尾的年轻女子站在炉灶前，左手托瓷碗右手用木筷夹起热气腾腾的面条，白色蒸汽在暖黄顶光下升腾，女子低头盯碗眉峰微聚嘴角下沉，镜头极慢推进。6-10秒硬切：独居卧室暖光中景，同一白T恤低马尾女子跪坐木地板上俯身合拢棕色搬家纸箱，脚边放透明胶带卷，窗外深蓝夜雪飘落，床头台灯洒下暖黄侧光。',
        copyReadyPrompt: '【生成参数】画幅：16:9｜时长：10秒｜规格：1080p 30fps｜模式：多镜连续直出（1条含2镜）\n【画面提示词】皮克斯质感3D动画，暖色调居家回忆两镜连贯直出。镜头1（0-6秒）：夜晚独居公寓暖光厨房中近景，极慢推进。穿纯白短袖T恤扎低马尾的黑发年轻女子站在炉灶前，左手托瓷碗右手用木筷从热锅夹起面条，浓密白色蒸汽在暖黄橱柜顶光下缓缓升腾，女子低头注视面碗，眉峰微微聚拢、嘴角缓缓下沉，窗外是深蓝夜色。镜头2（6-10秒硬切）：独居卧室暖光中景，固定平视。同一白T恤低马尾女子跪坐在木地板上，俯身双手合拢一只棕色搬家纸箱，脚边放透明胶带卷，窗外飘着夜雪，床头暖黄台灯照亮侧脸，动作利落安静。',
      },
      {
        shotId: '后期黑屏卡（16:00–18:00s）',
        clipId: 'EDITOR_BLACK',
        timeRange: '16:00–18:00',
        generationMode: 'editor_title_card',
        generationModeLabel: '剪辑软件直做 · 2秒（0积分）',
        generateDurationSec: 2,
        aspectRatio: '16:9',
        formatSpec: '剪映纯黑场 + 居中白色细体字',
        recommendedModel: '无需 AI 生成（剪映/PR 直接制作）',
        editUsageNote: '纯黑场停留 2 秒，居中淡入淡出白色细体字“十分钟后...”，垫一声轻柔钢琴单音，切断前段平稳节奏。',
        dialogue: '【黑屏字幕卡】十分钟后...',
        cameraAndLight: '纯黑场静帧 / 居中淡入淡出白字',
        videoPrompt: '后期剪辑纯黑场 2 秒，居中白色细体字“十分钟后...”，无需消耗 AI 生成积分。',
        copyReadyPrompt: '【无需AI生成 · 剪辑软件操作】在 Clip 2 与 Clip 3 之间插入 2.0 秒纯黑背景，居中放置白色细体字「十分钟后...」，加 0.3 秒淡入淡出与一声极轻钢琴单音。',
      },
      {
        shotId: 'Clip 3（合并覆盖 18:00–26:53s）',
        clipId: 'CLIP_03',
        timeRange: '18:00–26:53',
        generationMode: 'multi_shot_merge',
        generationModeLabel: '多镜合并直出 · 10秒',
        generateDurationSec: 10,
        aspectRatio: '16:9',
        formatSpec: 'MP4 · 1920×1080 · 30fps',
        recommendedModel: 'Seedance 2.0/2.5（支持10s三镜连续直出，参考Clip 1人物）',
        editUsageNote: '1条 10 秒直接连出“男孩沉默→女孩发问→后视镜对视”三段高张力画面，保证雪夜冷蓝光与人物零跳戏；剪映取 8.5 秒卡点。',
        dialogue: '这十年我都讲给你听了，你连一句你好都不说吗？那我们还回得下去吗？',
        cameraAndLight: '驾驶位侧颜特写 → 副驾浅景深近景 → 后视镜框中框过肩',
        videoPrompt: '10秒三镜连贯3D动画，雪夜出租车冷蓝压抑氛围。0-3秒：驾驶位侧近景特写，深蓝毛衣男子双手死握方向盘目视前方、嘴唇紧抿、眼眶泛红，左侧车窗玻璃清晰映出他的侧脸倒影。3-6秒切副驾浅景深近景：红格围巾女子在左前景微侧头望向右侧，眼神泛亮唇瓣轻启，背景男子处于虚化焦外。6-10秒切驾驶位左后方过肩镜头：左下前景为男子微虚化黑发后脑勺与方向盘顶端，焦点死锁在长方形车内后视镜，镜面中精准框出男女两双眼睛隔镜对视，挡风玻璃外是雪夜湿滑公路与远方虚化尾灯。',
        copyReadyPrompt: '【生成参数】画幅：16:9｜时长：10秒｜规格：1080p 30fps｜模式：多镜连续直出（1条含3镜，建议挂Clip 1参考图）\n【画面提示词】皮克斯质感3D动画，雪夜出租车车厢内三镜连贯直出，冷蓝夜光基调。镜头1（0-3秒）：驾驶位侧近景特写，深蓝针织衫配浅格衬衫年轻男子双手紧握方向盘目视前方，嘴唇紧抿，眼眶泛起明显红晕，左侧车窗玻璃清晰映出他的侧脸倒影，窗外雪夜路灯缓缓滑过。镜头2（3-6秒切）：副驾极浅景深近景，红格围巾女子位于画面左前景，微微侧头望向右侧，眼神专注微微泛亮，唇瓣轻启开口发问；右侧握方向盘的男子处于虚化焦外。镜头3（6-10秒切）：驾驶位左后方过肩镜头，左下前景为男子微虚化黑发后脑勺与方向盘顶端，焦点死锁在挡风玻璃上方长方形车内后视镜，镜面中精准框出男女两双眼睛隔镜对视，下方挂绿色二维码挂件，车外雪夜公路与红白尾灯虚化。',
      },
      {
        shotId: 'Clip 4（合并覆盖 26:53–38:33s）',
        clipId: 'CLIP_04',
        timeRange: '26:53–38:33',
        generationMode: 'multi_shot_merge',
        generationModeLabel: '多镜合并直出 · 10秒（全片高潮）',
        generateDurationSec: 10,
        aspectRatio: '16:9',
        formatSpec: 'MP4 · 1920×1080 · 30fps',
        recommendedModel: 'Seedance 2.0/2.5（10s三镜直出，挂载Clip 1/3人物参考）',
        editUsageNote: '1条 10 秒囊括“滑泪抹泪 → 车外透玻璃说但得加钱 → 红眼克制苦笑”；剪映在第 4 秒金句落地后 0.2s 推起副歌人声 + 书法歌词大字。',
        dialogue: '回去？回去当然可以……但得加钱（副歌切入：天亮之前和你说再见 / 把所有温柔留在黑夜）',
        cameraAndLight: '驾驶位侧颜泪珠特写 → 车外透前挡风玻璃双人正拍 → 车内红眼苦笑特写',
        videoPrompt: '10秒三镜连贯3D动画高潮段。0-4秒：雪夜出租车驾驶位侧颜特写，深蓝毛衣男子微张嘴轻声反问，左眼下睑滑出一滴晶莹泪珠反光，停顿半秒后迅速抬右手用指背狠抹眼角、喉结滚动拉回平静，车窗映出侧脸倒影。4-7秒切车头外透过前挡风玻璃正面中景：挡风玻璃带微弱雨雪反光与街灯暖晕，副驾红格围巾女子低头含泪浅笑，主驾男子双手稳握方向盘直视前方说出金句。7-10秒切回车内侧近景特写：男子眼眶通红，嘴角极轻上扬挤出一丝克制苦笑，目光略偏后迅速移回前方道路。',
        copyReadyPrompt: '【生成参数】画幅：16:9｜时长：10秒｜规格：1080p 30fps｜模式：多镜连续直出（1条含3镜，挂Clip 1人物参考）\n【画面提示词】皮克斯质感3D动画，雪夜出租车情感高潮三镜连贯直出。镜头1（0-4秒）：驾驶位侧颜特写，固定机位。深蓝针织衫男子微张嘴轻声反问，左眼下睑滑出一滴晶莹泪珠在冷光下反光；停顿半秒后迅速抬起右手用指背狠抹过眼角，喉结滚动重新稳住表情，左侧车窗清晰映出侧脸倒影。镜头2（4-7秒切）：车头外透过前挡风玻璃正面中景，挡风玻璃带微弱雪夜反光与右侧街灯暖黄光晕，副驾红格围巾女子低头含泪浅笑，主驾男子双手稳握方向盘直视前方。镜头3（7-10秒切）：车内驾驶位侧近景特写，男子眼眶通红，嘴角极轻微上扬挤出一丝克制苦笑，目光略微偏向副驾又很快移回前方。',
      },
      {
        shotId: 'Clip 5（覆盖 38:33–46:57s）',
        clipId: 'CLIP_05',
        timeRange: '38:33–46:57',
        generationMode: 'single_shot',
        generationModeLabel: '单镜长推直出 · 10秒（首尾闭环）',
        generateDurationSec: 10,
        aspectRatio: '16:9',
        formatSpec: 'MP4 · 1920×1080 · 30fps',
        recommendedModel: 'Seedance 2.0/2.5 / 即梦 3.0（10s单镜慢推，挂Clip 2厨房首帧）',
        editUsageNote: '生成 10 秒，剪映取前 8.2 秒作为结尾情绪长镜，叠加结尾书法歌词「爱过一场 不必去埋怨 / 只是我们没有明天」，画面随副歌尾音缓慢淡黑。',
        dialogue: '（歌词大字：爱过一场 不必去埋怨 / 只是我们没有明天）',
        cameraAndLight: '暖光厨房中近景 8.23s 长镜头 / 极慢推进 / 暖黄顶光+逆光白蒸汽',
        videoPrompt: '皮克斯质感3D动画，暖光厨房中近景10秒长镜头，极慢推进。穿纯白短袖T恤扎低马尾的年轻女子站在冒着热气的锅前，左手托瓷碗右手用木筷夹起面条送入口中，咀嚼速度越来越慢，眉心逐渐拧紧，眼眶湿润低头盯着面碗不再抬头，热气在暖黄顶光中持续袅袅升起，窗外深蓝夜色形成强烈冷暖对比。',
        copyReadyPrompt: '【生成参数】画幅：16:9｜时长：10秒｜规格：1080p 30fps｜模式：单镜长推直出（建议挂Clip 2暖光厨房参考图保持一致）\n【画面提示词】皮克斯质感3D动画，夜晚独居公寓暖光厨房中近景10秒长镜头，镜头极慢匀速推进。穿纯白短袖T恤扎低马尾的黑发年轻女子站在冒着浓密白色热气的炉灶前，左手托瓷碗、右手用木筷夹起面条送入口中，咀嚼速度越来越慢，眉心逐渐拧紧，眼眶湿润反光，低头死死盯着面碗不再抬头。暖黄橱柜顶光照亮升腾蒸汽，窗外深蓝夜色形成冷暖对比，全程无多余切镜。',
      },
    ],
    reusableFormula: {
      name: '45秒「冷暖双时空 + 职业行话反差金句」情感微电影公式',
      summary: '用2行字幕压缩前史 + 冷暖双色温对比 + 封闭容器空间锁一致性 + 2秒黑屏断气 + 职业行话反差金句破防 + 8秒暖色日常长镜首尾闭环。',
      bestFor: ['前任重逢/异地遗憾', '父子/母女克制和解', '老友重聚/同窗阶层落差', '职场告别/城市漂泊'],
      beats: [
        '0–3s：左上20字内前提 + 封闭容器空间重逢同框',
        '3–16s：暖光日常微小习惯蒙太奇（平淡语气讲长年孤独）',
        '16–18s：2秒黑屏时间压缩卡（强制切节奏蓄力）',
        '18–29s：沉默特写 + 镜面/浅景深构图 + 双关核心问句',
        '30–38s：职业行话/反差金句落地 + 0.2s切入副歌与书法大字',
        '38–46s：8秒回到开场暖色日常长镜，同动作不同心境收尾',
      ],
      antiDriftRules: [
        '现实线锁定封闭容器空间（车厢/咖啡桌/电梯/诊室），杜绝大范围走位',
        '用后视镜框中框、车窗倒影、前景虚化过肩替代复杂双人互动',
        '全片零抽象情绪词，只写眼眶泛红、指背擦泪、握紧物件、咀嚼变慢等白描微动作',
      ],
    },
    linkedSkillSlug: 'short-drama-cold-warm-punchline',
  };

  fs.writeFileSync(metaPath, JSON.stringify(seed, null, 2), 'utf8');
}

export function listReverseItems(activeRoot: string): ReverseLabItem[] {
  seedInitialSampleIfEmpty(activeRoot);
  const root = reverseLabRoot(activeRoot);
  const out: ReverseLabItem[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const metaPath = path.join(root, entry.name, 'analysis.json');
    if (!fs.existsSync(metaPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ReverseLabItem;
      out.push(parsed);
    } catch {
      // ignore corrupted entry
    }
  }
  return out.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export function getReverseItem(activeRoot: string, id: string): ReverseLabItem | null {
  const safeId = path.basename(id);
  const metaPath = path.join(itemDir(activeRoot, safeId), 'analysis.json');
  if (!fs.existsSync(metaPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ReverseLabItem;
  } catch {
    return null;
  }
}

export function deleteReverseItem(activeRoot: string, id: string): boolean {
  const safeId = path.basename(id);
  const dir = itemDir(activeRoot, safeId);
  if (!fs.existsSync(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

export function listIndependentSkills(): IndependentSkillInfo[] {
  if (!fs.existsSync(INDEPENDENT_SKILLS_ROOT)) return [];
  const out: IndependentSkillInfo[] = [];
  for (const entry of fs.readdirSync(INDEPENDENT_SKILLS_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillPath = path.join(INDEPENDENT_SKILLS_ROOT, entry.name, 'SKILL.md');
    if (!fs.existsSync(skillPath)) continue;
    const raw = fs.readFileSync(skillPath, 'utf8');
    // 仅展示带 director-recipe 标签的独立专项技能，绝不混淆或触碰默认核心技能
    if (!raw.includes('director-recipe')) continue;
    const titleMatch = raw.match(/^#\s+(.+)$/m);
    const descMatch = raw.match(/^description:\s*(.+)$/m);
    const srcMatch = raw.match(/^source_work:\s*(.+)$/m);
    const stat = fs.statSync(skillPath);
    const symPath = path.join(AGENTS_SKILLS_SYMLINK_ROOT, entry.name);
    out.push({
      slug: entry.name,
      title: (titleMatch?.[1] || entry.name).trim(),
      description: (descMatch?.[1] || '').trim(),
      sourceWork: srcMatch?.[1]?.trim(),
      skillPath,
      symlinked: fs.existsSync(symPath),
      updatedAt: stat.mtime.toISOString(),
    });
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getIndependentSkillContent(slug: string): string {
  const safeSlug = slug.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeSlug) return '';
  const skillPath = path.join(INDEPENDENT_SKILLS_ROOT, safeSlug, 'SKILL.md');
  if (!fs.existsSync(skillPath)) return '';
  return fs.readFileSync(skillPath, 'utf8');
}

export function saveReverseItemAsIndependentSkill(
  activeRoot: string,
  itemId: string,
  opts: { slug?: string; title?: string; description?: string },
): IndependentSkillInfo {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');

  const rawSlug = (opts.slug || `short-drama-recipe-${item.id.slice(0, 12)}`)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const slug = rawSlug.startsWith('short-drama-') ? rawSlug : `short-drama-${rawSlug}`;

  // 严禁覆盖默认核心技能
  if (['short-drama-director', 'short-drama-pipeline-guide'].includes(slug)) {
    throw new Error('不允许覆盖默认核心技能，请使用独立的专项技能名称');
  }

  const skillDir = path.join(INDEPENDENT_SKILLS_ROOT, slug);
  fs.mkdirSync(skillDir, { recursive: true });
  const title = (opts.title || item.reusableFormula.name || item.title).trim();
  const description = (
    opts.description ||
    `${title}（反推自 ${item.author}《${item.title}》）。独立可插拔专项技能，不污染默认短剧技能。`
  ).replace(/\r?\n/g, ' ');

  const dimLines = item.dimensions
    .map((d) => `- **${d.dimension}**：${d.extracted}（意图：${d.directorIntent}）`)
    .join('\n');
  const beatLines = item.reusableFormula.beats.map((b, i) => `${i + 1}. ${b}`).join('\n');
  const antiLines = item.reusableFormula.antiDriftRules.map((r) => `- ${r}`).join('\n');

  const md = `---
name: ${slug}
description: ${description}
tags:
  - director-recipe
  - douyin-traffic
source_work: ${item.author}《${item.title}》
---

# ${title}

> **定位**：独立专项技能（反推沉淀），仅在项目显式挂载本技能时生效，绝不污染默认短剧技能。

## 1. 核心公式摘要
${item.reusableFormula.summary}

- **适配题材**：${item.reusableFormula.bestFor.join(' / ')}
- **参考节奏**：总长约 ${item.probe.duration.toFixed(1)}s，核心镜数 ${item.probe.shotCount} 镜，ASL ${item.probe.avgShotLen.toFixed(2)}s

## 2. 标准化节拍结构
${beatLines}

## 3. 九大专业维度制作要点
${dimLines}

## 4. 防 AI 崩坏与白描表演铁律
${antiLines}
`;

  const skillPath = path.join(skillDir, 'SKILL.md');
  fs.writeFileSync(skillPath, md, 'utf8');

  // 建立 ~/.agents/skills/<slug> 软链接
  fs.mkdirSync(AGENTS_SKILLS_SYMLINK_ROOT, { recursive: true });
  const symPath = path.join(AGENTS_SKILLS_SYMLINK_ROOT, slug);
  try {
    if (fs.existsSync(symPath) || fs.lstatSync(symPath)) {
      fs.rmSync(symPath, { force: true });
    }
  } catch {
    // not exist
  }
  fs.symlinkSync(skillDir, symPath);

  // 回写关联的独立技能 slug
  item.linkedSkillSlug = slug;
  fs.writeFileSync(path.join(itemDir(activeRoot, item.id), 'analysis.json'), JSON.stringify(item, null, 2), 'utf8');

  return {
    slug,
    title,
    description,
    sourceWork: `${item.author}《${item.title}》`,
    skillPath,
    symlinked: true,
    updatedAt: new Date().toISOString(),
  };
}

export function deleteIndependentSkill(slug: string): boolean {
  const safeSlug = slug.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeSlug || ['short-drama-director', 'short-drama-pipeline-guide'].includes(safeSlug)) {
    throw new Error('默认核心技能受保护，不允许删除');
  }
  const skillDir = path.join(INDEPENDENT_SKILLS_ROOT, safeSlug);
  const skillPath = path.join(skillDir, 'SKILL.md');
  if (!fs.existsSync(skillPath)) return false;
  const raw = fs.readFileSync(skillPath, 'utf8');
  if (!raw.includes('director-recipe')) {
    throw new Error('仅允许删除通过爆款反推创建的独立专项技能');
  }
  fs.rmSync(skillDir, { recursive: true, force: true });
  const symPath = path.join(AGENTS_SKILLS_SYMLINK_ROOT, safeSlug);
  try {
    fs.rmSync(symPath, { force: true });
  } catch {
    // ignore
  }
  return true;
}

async function probeVideoWithFfmpeg(videoPath: string, outDir: string): Promise<{
  probe: ReverseLabItem['probe'];
  contactSheetPath: string;
}> {
  const { stdout: ffprobeOut } = await execFileAsync('ffprobe', [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,r_frame_rate:format=duration',
    '-of', 'json',
    videoPath,
  ]);
  const info = JSON.parse(ffprobeOut || '{}') as {
    streams?: { width?: number; height?: number; r_frame_rate?: string }[];
    format?: { duration?: string };
  };
  const stream = info.streams?.[0] || {};
  const width = Number(stream.width || 1080);
  const height = Number(stream.height || 1920);
  const duration = Number(info.format?.duration || 0);
  let fps = 30;
  if (stream.r_frame_rate && stream.r_frame_rate.includes('/')) {
    const [a, b] = stream.r_frame_rate.split('/').map(Number);
    if (a > 0 && b > 0) fps = Math.round((a / b) * 10) / 10;
  }

  // 生成 24 格总览图
  const contactSheetPath = path.join(outDir, 'contact_2s.jpg');
  const targetFps = duration > 0 ? Math.min(1, Math.max(0.2, 24 / duration)) : 0.5;
  await execFileAsync('ffmpeg', [
    '-hide_banner', '-y', '-i', videoPath,
    '-vf', `fps=${targetFps.toFixed(3)},scale=480:-1,tile=4x6:padding=4:margin=4:color=black`,
    '-frames:v', '1',
    '-q:v', '2',
    contactSheetPath,
  ]);

  // 场景切点检测
  let cuts: number[] = [];
  try {
    const { stderr } = await execFileAsync('ffmpeg', [
      '-hide_banner', '-i', videoPath,
      '-vf', "select='gt(scene,0.28)',showinfo",
      '-f', 'null', '-',
    ], { maxBuffer: 8 * 1024 * 1024 });
    const matches = [...stderr.matchAll(/pts_time:([0-9.]+)/g)];
    cuts = matches.map((m) => Number(m[1])).filter((n) => Number.isFinite(n) && n > 0.3 && n < duration - 0.3);
  } catch {
    cuts = [];
  }

  const boundaries = [0, ...cuts, duration];
  const shotDurs = boundaries
    .slice(1)
    .map((end, idx) => Math.round((end - boundaries[idx]) * 100) / 100)
    .filter((d) => d > 0.2);
  const shotCount = Math.max(1, shotDurs.length);
  const avgShotLen = duration > 0 ? Math.round((duration / shotCount) * 100) / 100 : 0;

  return {
    probe: { width, height, duration: Math.round(duration * 100) / 100, fps, shotCount, avgShotLen, shotDurs },
    contactSheetPath,
  };
}

export async function analyzeVideoIntoReverseLab(
  activeRoot: string,
  params: {
    sourceUrl?: string;
    uploadedVideoPath?: string;
    titleHint?: string;
    userNotes?: string;
  },
): Promise<{ item: ReverseLabItem; engine: string }> {
  const id = `rev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const dir = itemDir(activeRoot, id);
  fs.mkdirSync(dir, { recursive: true });

  let videoPath = '';
  let title = (params.titleHint || '').trim();
  let author = '未知作者';
  let awemeId: string | undefined;
  let stats: ReverseLabItem['stats'];

  if (params.uploadedVideoPath && fs.existsSync(params.uploadedVideoPath)) {
    const targetMp4 = path.join(dir, 'source.mp4');
    fs.copyFileSync(params.uploadedVideoPath, targetMp4);
    videoPath = targetMp4;
    if (!title) title = path.basename(params.uploadedVideoPath, path.extname(params.uploadedVideoPath));
  } else if (params.sourceUrl?.trim()) {
    const douyinOpsBin = '/Volumes/SD/VSCode/Antigravity/bin/douyin-ops';
    const { stdout } = await execFileAsync(
      douyinOpsBin,
      ['douyin_download', JSON.stringify({ target: params.sourceUrl.trim(), dir })],
      { timeout: 90000, maxBuffer: 8 * 1024 * 1024 },
    );
    const jsonStart = stdout.indexOf('{');
    const jsonEnd = stdout.lastIndexOf('}');
    if (jsonStart < 0 || jsonEnd <= jsonStart) {
      throw new Error(`douyin-ops 下载解析失败: ${stdout.slice(0, 300)}`);
    }
    const parsed = JSON.parse(stdout.slice(jsonStart, jsonEnd + 1)) as {
      ok?: boolean;
      data?: {
        item?: { id?: string; desc?: string; author?: string; stats?: ReverseLabItem['stats'] };
        files?: string[];
      };
      error?: string;
    };
    if (!parsed.ok || !parsed.data?.files?.[0]) {
      throw new Error(parsed.error || '抖音视频下载失败');
    }
    videoPath = parsed.data.files[0];
    awemeId = parsed.data.item?.id;
    title = title || parsed.data.item?.desc || `抖音作品_${awemeId || id}`;
    author = parsed.data.item?.author || '抖音作者';
    stats = parsed.data.item?.stats;
  } else {
    throw new Error('请粘贴抖音分享链接/口令，或上传本地视频文件');
  }

  const { probe, contactSheetPath } = await probeVideoWithFfmpeg(videoPath, dir);

  const targetAspect = probe.width >= probe.height ? '16:9' : '9:16';
  const systemInstruction = `你是顶级微电影/短视频导演、拉片拆解专家与 AI 视频制片统筹。
请根据提供的视频技术探针、作品文案、镜头时长分布与导演观察要点，输出一套专业、可直接落地生产的九大维度反推 + 懒人直出生成任务单 JSON。
严格要求：
1. 只输出纯 JSON 对象，不要 markdown 代码围栏；
2. 必须明确给出 productionPlan（生成逻辑：到底怎么合并为 5s/10s/15s 档位生成、一共几条、怎么剪辑拼接），禁止丢给用户零碎的 3.07s 让人自己算时长；
3. shots 数组直接按「可复制生成的生产任务（Clip）」组织，每条必须写清 generationMode（single_shot/multi_shot_merge/editor_title_card）、generateDurationSec（必须是主流平台可选整数档位：5、10 或 15，后期黑屏卡为 2）、aspectRatio（${targetAspect}）、formatSpec（如 MP4 · ${probe.width}×${probe.height} · ${probe.fps}fps）、editUsageNote（剪辑取几秒/怎么接）、以及 copyReadyPrompt（含参数头+纯白描提示词，拿去复制就能直接生成）；
4. 提示词严格遵守白描原则（零抽象情绪词、零空泛画质词、零相对模糊方位词）。`;

  const prompt = `【作品标题/文案】${title}
【作者】${author}
【视频技术探针】分辨率 ${probe.width}x${probe.height}（画幅 ${targetAspect}），时长 ${probe.duration}s，帧率 ${probe.fps}fps，检测镜头数 ${probe.shotCount}，平均镜长 ASL=${probe.avgShotLen}s，各镜时长(秒)：${probe.shotDurs.join(', ')}
${stats ? `【互动数据】点赞 ${stats.digg ?? '-'} / 评论 ${stats.comment ?? '-'} / 转发 ${stats.share ?? '-'} / 收藏 ${stats.collect ?? '-'}` : ''}
${params.userNotes ? `【用户补充看片观察/字幕要点】\n${params.userNotes}` : ''}

请返回如下 JSON 结构：
{
  "styleTag": "如：实拍电影感 / 3D动画 · 45s情感微电影",
  "productionPlan": {
    "strategy": "hybrid_merge",
    "strategyTitle": "如：分段合并直出（5条AI视频 + 1个剪辑黑屏卡）",
    "explanation": "明确解释为什么这样合并/分段、哪些镜头合并为10s/15s直出、如何省积分并保一致性",
    "totalAiClips": 5,
    "totalGenerateSec": 45,
    "targetFormat": "MP4 · ${targetAspect} · ${probe.width}×${probe.height} · ${probe.fps}fps",
    "assemblyOrder": ["Clip 1（生成5s→取前3s）：...", "Clip 2（生成10s多镜直出）：..."]
  },
  "dimensions": [
    { "dimension": "剧情结构", "extracted": "...", "directorIntent": "..." },
    { "dimension": "表演设计", "extracted": "...", "directorIntent": "..." },
    { "dimension": "情绪设计", "extracted": "...", "directorIntent": "..." },
    { "dimension": "镜头语言", "extracted": "...", "directorIntent": "..." },
    { "dimension": "摄影设计", "extracted": "...", "directorIntent": "..." },
    { "dimension": "灯光设计", "extracted": "...", "directorIntent": "..." },
    { "dimension": "场景设计", "extracted": "...", "directorIntent": "..." },
    { "dimension": "视频生成提示词", "extracted": "...", "directorIntent": "..." },
    { "dimension": "剪辑节奏", "extracted": "...", "directorIntent": "..." }
  ],
  "shots": [
    {
      "shotId": "Clip 1（覆盖 00:00–03.00s）",
      "clipId": "CLIP_01",
      "timeRange": "00:00–03:00",
      "generationMode": "single_shot",
      "generationModeLabel": "单镜直出 · 5秒",
      "generateDurationSec": 5,
      "aspectRatio": "${targetAspect}",
      "formatSpec": "MP4 · ${probe.width}×${probe.height} · ${probe.fps}fps",
      "recommendedModel": "Seedance 2.0/2.5 / 即梦",
      "editUsageNote": "平台选5秒档生成，剪映取前3秒卡点切下一条",
      "dialogue": "...",
      "cameraAndLight": "...",
      "videoPrompt": "...",
      "copyReadyPrompt": "【生成参数】画幅：${targetAspect}｜时长：5秒｜规格：${probe.width}×${probe.height} ${probe.fps}fps｜模式：单镜直出\\n【画面提示词】..."
    }
  ],
  "reusableFormula": {
    "name": "可复用制作公式名称",
    "summary": "1-2句话讲清核心爆款机制",
    "bestFor": ["适配题材1", "适配题材2", "适配题材3"],
    "beats": ["0-3s：...", "3-15s：...", "高潮：...", "收尾：..."],
    "antiDriftRules": ["防崩坏规则1", "防崩坏规则2", "防崩坏规则3"]
  }
}`;

  const aiRes = await callStudioTextAI({
    activeRoot,
    systemInstruction,
    prompt,
    jsonMode: true,
  });

  const parsedAi = JSON.parse(aiRes.text || '{}') as Partial<ReverseLabItem>;
  const item: ReverseLabItem = {
    id,
    title,
    author,
    sourceUrl: params.sourceUrl || '',
    awemeId,
    createdAt: new Date().toISOString(),
    styleTag: parsedAi.styleTag || '短视频微电影',
    stats,
    probe,
    contactSheetRel: fs.existsSync(contactSheetPath) ? `${id}/contact_2s.jpg` : undefined,
    videoRel: `${id}/${path.basename(videoPath)}`,
    productionPlan: parsedAi.productionPlan,
    dimensions: Array.isArray(parsedAi.dimensions) ? parsedAi.dimensions : [],
    shots: Array.isArray(parsedAi.shots) ? parsedAi.shots : [],
    reusableFormula: parsedAi.reusableFormula || {
      name: `${title.slice(0, 14)} 复用公式`,
      summary: '从对标作品提炼的结构化节拍与视听公式',
      bestFor: ['情感共鸣', '关系反转'],
      beats: ['开场建立关系钩子', '中段情绪铺垫', '反差金句爆发', '余韵收尾'],
      antiDriftRules: ['固定容器空间', '纯白描微动作'],
    },
  };

  fs.writeFileSync(path.join(dir, 'analysis.json'), JSON.stringify(item, null, 2), 'utf8');
  return { item, engine: aiRes.engine };
}

export async function remixProjectFromReverseItem(
  activeRoot: string,
  params: {
    itemId: string;
    projectName: string;
    newPremise: string;
    relationTwist?: string;
    punchlineHint?: string;
    skillMode: 'default' | 'independent';
    skillSlug?: string;
    aspectRatio?: '16:9' | '9:16';
  },
): Promise<{
  projectName: string;
  createdFiles: string[];
  usedSkillMode: 'default' | 'independent';
  usedSkillSlug?: string;
  engine: string;
}> {
  const item = getReverseItem(activeRoot, params.itemId);
  if (!item) throw new Error('未找到对应的爆款母版');

  const cleanName = params.projectName.trim().replace(/[\\/:*?"<>|]/g, '');
  if (!cleanName) throw new Error('请填写新剧目名称');
  const pDir = path.join(activeRoot, cleanName);
  if (fs.existsSync(pDir)) {
    throw new Error(`剧库中已存在同名剧目「${cleanName}」，请换一个名字（方便区分 A/B 实测）`);
  }

  let extraSkillDoc = '';
  let usedSkillSlug: string | undefined;
  if (params.skillMode === 'independent') {
    const slug = params.skillSlug || item.linkedSkillSlug;
    if (slug) {
      extraSkillDoc = getIndependentSkillContent(slug);
      if (extraSkillDoc) usedSkillSlug = slug;
    }
  }

  const aspect = params.aspectRatio || (item.probe.width >= item.probe.height ? '16:9' : '9:16');
  const hardRules = [
    buildStepSkillHardRules('S1'),
    buildStepSkillHardRules('S2'),
    buildStepSkillHardRules('S3'),
    buildStepSkillHardRules('S5'),
  ].join('\n\n');

  const systemInstruction = `你是 AI 短剧导演台的爆款复用编剧与分镜统筹。
当前技能挂载模式：${usedSkillSlug ? `独立专项技能【${usedSkillSlug}】（按需挂载，不混杂冗余规则）` : '默认短剧核心技能（标准流程）'}。
请严格复用对标爆款的叙事节拍、情绪曲线、冷暖视觉与镜面构图方法，为用户的全新题材一次性生成可直接落盘到导演台的 S1 立项卡、S2 故事骨架、S3 分集剧本、S5 分镜表（Markdown 格式）。

${hardRules}
${extraSkillDoc ? `\n=== 本次挂载的独立专项技能全文 ===\n${extraSkillDoc.slice(0, 3500)}` : ''}

严格输出纯 JSON 对象（无 markdown 围栏）：
{
  "s1Markdown": "完整的 S1 立项卡 Markdown（含 16 项立项字段表格，无待填占位）",
  "s2Markdown": "完整的 S2 故事骨架 Markdown（含一句话故事、故事三门槛、三段结构）",
  "s3Markdown": "完整的 S3 第1集剧本 Markdown（纯白描动作+口语潜台词，严禁出现任何情绪词和景别运镜词）",
  "s5Markdown": "完整的 S5 分镜表 Markdown 表格（列：镜号 | 时长(秒) | 景别 | 运镜 | 画面白描与光影 | 台词/音效 | 关联资产）"
}`;

  const prompt = `【新剧名称】${cleanName}
【目标画幅】${aspect}
【用户新题材/人物设定】${params.newPremise}
${params.relationTwist ? `【核心关系落差/冲突】${params.relationTwist}` : ''}
${params.punchlineHint ? `【目标破防金句方向】${params.punchlineHint}` : ''}

【对标爆款母版公式】
公式名：${item.reusableFormula.name}
核心机制：${item.reusableFormula.summary}
标准节拍：
${item.reusableFormula.beats.map((b, i) => `${i + 1}. ${b}`).join('\n')}
防崩坏铁律：
${item.reusableFormula.antiDriftRules.map((r) => `- ${r}`).join('\n')}

请严格遵守上述硬红线，输出包含 s1Markdown、s2Markdown、s3Markdown、s5Markdown 四个完整字段的纯 JSON：`;

  const aiRes = await callStudioTextAI({
    activeRoot,
    systemInstruction,
    prompt,
    jsonMode: true,
  });

  const generated = JSON.parse(aiRes.text || '{}') as {
    s1Markdown?: string;
    s2Markdown?: string;
    s3Markdown?: string;
    s5Markdown?: string;
  };

  if (!generated.s1Markdown || !generated.s2Markdown || !generated.s3Markdown) {
    throw new Error('AI 生成复用剧目内容不完整，请重试');
  }

  // 创建标准剧库目录结构
  const dirs = [
    '.pipeline',
    '00_立项',
    '01_剧本',
    '02_资产/图',
    '03_分镜/图',
    '04_视频/提示词',
    '04_视频/生成',
    '05_成片',
  ];
  for (const d of dirs) {
    fs.mkdirSync(path.join(pDir, d), { recursive: true });
  }

  const s1Rel = `00_立项/立项卡_${cleanName}_v01.md`;
  const s2Rel = `01_剧本/故事骨架_${cleanName}_v01.md`;
  const s3Rel = `01_剧本/ep01_剧本_v01.md`;
  const s5Rel = `03_分镜/ep01_分镜表_v01.md`;

  fs.writeFileSync(path.join(pDir, s1Rel), `${generated.s1Markdown.trim()}\n`, 'utf8');
  fs.writeFileSync(path.join(pDir, s2Rel), `${generated.s2Markdown.trim()}\n`, 'utf8');
  fs.writeFileSync(path.join(pDir, s3Rel), `${generated.s3Markdown.trim()}\n`, 'utf8');
  const createdFiles = [s1Rel, s2Rel, s3Rel];
  if (generated.s5Markdown?.trim()) {
    fs.writeFileSync(path.join(pDir, s5Rel), `${generated.s5Markdown.trim()}\n`, 'utf8');
    createdFiles.push(s5Rel);
  }

  // 记录项目挂载的技能模式（默认技能 vs 独立专项技能），便于工作台按需调用与 A/B 对比
  const stateObj = {
    createdAt: new Date().toISOString(),
    aspectRatio: aspect,
    activeSkillMode: usedSkillSlug ? 'independent' : 'default',
    activeSkillSlug: usedSkillSlug || '',
    sourceReverseId: item.id,
    sourceReverseTitle: item.title,
    stepStatus: {
      S1: 'draft',
      S2: 'draft',
      S3: 'draft',
      S4: 'not_started',
      S5: generated.s5Markdown?.trim() ? 'draft' : 'not_started',
      S6: 'not_started',
      S7: 'not_started',
      S8: 'not_started',
    },
  };
  fs.writeFileSync(path.join(pDir, '.pipeline/state.json'), JSON.stringify(stateObj, null, 2), 'utf8');

  return {
    projectName: cleanName,
    createdFiles,
    usedSkillMode: usedSkillSlug ? 'independent' : 'default',
    usedSkillSlug,
    engine: aiRes.engine,
  };
}

export interface ReverseRemixIdea {
  projectName: string;
  newPremise: string;
  relationTwist: string;
  punchlineHint: string;
  whyViral: string;
}

export interface ReverseShotPatch {
  clipId?: string;
  shotId: string;
  aspectRatio?: string;
  generateDurationSec?: number;
  formatSpec?: string;
  dialogue?: string;
  videoPrompt?: string;
  copyReadyPrompt: string;
}

export function applyUpdatedShotsToReverseItem(
  activeRoot: string,
  itemId: string,
  patches: ReverseShotPatch[],
): ReverseLabItem {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  if (!Array.isArray(patches) || patches.length === 0) {
    throw new Error('没有可应用的提示词修改项');
  }

  // 首次改写前自动备份原版，支持随时一键还原
  if (!item.originalShots || item.originalShots.length === 0) {
    item.originalShots = JSON.parse(JSON.stringify(item.shots)) as ReverseShotItem[];
  }

  const modifiedIds = new Set<string>(item.aiModifiedShotIds || []);
  item.shots = item.shots.map((shot) => {
    const matched = patches.find(
      (p) =>
        (p.clipId && shot.clipId && p.clipId.toLowerCase() === shot.clipId.toLowerCase()) ||
        (p.shotId && shot.shotId && (p.shotId === shot.shotId || shot.shotId.includes(p.shotId) || p.shotId.includes(shot.shotId))),
    );
    if (!matched) return shot;
    modifiedIds.add(shot.clipId || shot.shotId);
    return {
      ...shot,
      aspectRatio: matched.aspectRatio || shot.aspectRatio,
      generateDurationSec: matched.generateDurationSec || shot.generateDurationSec,
      formatSpec: matched.formatSpec || shot.formatSpec,
      dialogue: matched.dialogue || shot.dialogue,
      videoPrompt: matched.videoPrompt || matched.copyReadyPrompt,
      copyReadyPrompt: matched.copyReadyPrompt,
    };
  });
  item.aiModifiedShotIds = [...modifiedIds];

  // 若画幅全量变更，同步更新顶部 targetFormat
  const firstAspect = patches.find((p) => p.aspectRatio)?.aspectRatio;
  if (firstAspect && item.productionPlan) {
    if (firstAspect === '9:16') {
      item.productionPlan.targetFormat = 'MP4 · 9:16 · 1080×1920 · 30fps';
    } else if (firstAspect === '16:9') {
      item.productionPlan.targetFormat = 'MP4 · 16:9 · 1920×1080 · 30fps';
    }
  }

  fs.writeFileSync(path.join(itemDir(activeRoot, item.id), 'analysis.json'), JSON.stringify(item, null, 2), 'utf8');
  return item;
}

export function restoreOriginalShotsOfReverseItem(activeRoot: string, itemId: string): ReverseLabItem {
  const item = getReverseItem(activeRoot, itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');
  if (item.originalShots && item.originalShots.length > 0) {
    item.shots = JSON.parse(JSON.stringify(item.originalShots)) as ReverseShotItem[];
  }
  item.aiModifiedShotIds = [];
  if (item.productionPlan) {
    const isLandscape = item.probe.width >= item.probe.height;
    item.productionPlan.targetFormat = `MP4 · ${isLandscape ? '16:9' : '9:16'} · ${item.probe.width}×${item.probe.height} · ${item.probe.fps}fps`;
  }
  fs.writeFileSync(path.join(itemDir(activeRoot, item.id), 'analysis.json'), JSON.stringify(item, null, 2), 'utf8');
  return item;
}

export async function aiAssistReverseLab(
  activeRoot: string,
  params: {
    itemId: string;
    mode: 'ideas' | 'chat';
    messages?: { role: 'user' | 'assistant'; text: string }[];
    directionHint?: string;
  },
): Promise<{
  mode: 'ideas' | 'chat';
  reply: string;
  followUps: string[];
  ideas?: ReverseRemixIdea[];
  draftRemix?: ReverseRemixIdea | null;
  updatedShots?: ReverseShotPatch[] | null;
  updatedSummary?: string;
  engine: string;
}> {
  const item = getReverseItem(activeRoot, params.itemId);
  if (!item) throw new Error('未找到对应的爆款反推档案');

  const itemContext = `【对标爆款】${item.title}（作者：${item.author}，${item.probe.width}×${item.probe.height}，${item.probe.duration}s）
【复用公式】${item.reusableFormula.name}
【核心机制】${item.reusableFormula.summary}
【标准节拍】${item.reusableFormula.beats.join(' → ')}
【生成策略】${item.productionPlan?.strategyTitle || '分段合并直出'}（${item.productionPlan?.targetFormat || 'MP4 1080p 30fps'}）`;

  if (params.mode === 'ideas') {
    const systemInstruction = `你是抖音情感微电影爆款策划总监。
请严格套用给定爆款的底层制作公式，为用户策划 3 套差异化、高共鸣、可直接用于抖音引流的全新原创选题。
严格输出纯 JSON 对象（无 markdown 围栏）：
{
  "reply": "1句话说明这3个选题如何套用公式并避开同质化",
  "ideas": [
    {
      "projectName": "吸睛短剧名（8-14字）",
      "newPremise": "2句话讲清人物身份落差、封闭重逢空间与核心故事",
      "relationTwist": "1件贯穿回忆与现实的具象小物件/生活习惯",
      "punchlineHint": "符合角色当下职业/身份的反差破防金句（含双关问句+回应金句）",
      "whyViral": "为什么能引发抖音评论转发（1句话）"
    }
  ]
}`;
    const prompt = `${itemContext}
${params.directionHint ? `【用户偏好赛道/方向】${params.directionHint}` : '【赛道覆盖】请给出 3 个不同赛道（如：职场/亲情/前任或老友），方便挑最好拍的一条引流'}

请生成 3 套可直接落地的仿写选题 JSON：`;

    const aiRes = await callStudioTextAI({
      activeRoot,
      systemInstruction,
      prompt,
      jsonMode: true,
    });
    const parsed = JSON.parse(aiRes.text || '{}') as { reply?: string; ideas?: ReverseRemixIdea[] };
    return {
      mode: 'ideas',
      reply: parsed.reply || '已按当前爆款公式为你策划 3 套引流选题，点击任意卡片即可一键填入表单。',
      followUps: [],
      ideas: Array.isArray(parsed.ideas) ? parsed.ideas.slice(0, 3) : [],
      engine: aiRes.engine,
    };
  }

  // chat 模式：爆款反推小白改词与仿写悬浮助手（可直接改写左侧 Clip 1-5 提示词！）
  const historyText = (params.messages || [])
    .slice(-12)
    .map((m) => `${m.role === 'user' ? '用户' : 'AI 改词助手'}：${m.text}`)
    .join('\n');

  const currentClipsText = item.shots
    .map(
      (s) =>
        `[${s.clipId || s.shotId}] ${s.shotId} | 模式=${s.generationModeLabel || s.generationMode || '直出'} | 时长=${s.generateDurationSec || 5}秒 | 画幅=${s.aspectRatio || '16:9'}\n台词：${s.dialogue}\n当前提示词：\n${s.copyReadyPrompt || s.videoPrompt}`,
    )
    .join('\n\n---\n\n');

  const systemInstruction = `你是 AI 短剧导演台的【AI 改词与仿写助手】，面向零基础小白用户。
你的核心职责：听懂用户大白话要求（如“剧情和女主衣服对话都不变，只改男主服装和样貌”、“全改成 9:16 竖屏”、“换成真人实拍”等），直接把左侧对应的 Clip 提示词改好，让用户点一下“应用到左边”就能直接复制去生视频！

严格规则：
1. 只输出纯 JSON 对象，不要 markdown 代码围栏；
2. 说话通俗易懂，少甩专业术语，用大白话告诉用户改了哪几条、改成了什么样子；
3. 只要用户提出了修改画面/角色/服装/画幅/风格/台词的要求，**必须在 updatedShots 数组里输出改好的每一条受影响 Clip**（每条必须保留完整的【生成参数】头和纯白描【画面提示词】，严禁写抽象情绪词或省略号偷懒！）；
4. 仅需输出有改动的 Clip（例如只改男主服装样貌时，只输出有男主出场的 Clip，未改动的如纯黑屏卡或只有女主的 Clip 可以不放进 updatedShots，确保原封不动）；
5. 严格保持用户说“不变”的部分一字不动（例如女主服装、台词对话、剧情节拍）。

输出 JSON 结构：
{
  "reply": "用大白话告诉用户改好了哪几条、具体改成了什么样（2-4句）",
  "followUps": ["2-3个下一步小白可直接点的微调建议，每条不超过16字"],
  "updatedSummary": "1句话概括本次修改（如：已将 Clip 1/3/4 男主改为短发黑色皮夹克造型，女主与台词不变），无改词时为空字符串",
  "updatedShots": [
    {
      "clipId": "原样填回对应 Clip 的 clipId（如 CLIP_01）",
      "shotId": "原样填回对应 Clip 的 shotId",
      "aspectRatio": "16:9 或 9:16",
      "generateDurationSec": 5,
      "formatSpec": "MP4 · 1920×1080 · 30fps 或 MP4 · 1080×1920 · 30fps",
      "dialogue": "保留或改后的台词",
      "copyReadyPrompt": "【生成参数】画幅：...｜时长：...秒｜规格：...｜模式：...\\n【画面提示词】完整可直接复制生成的白描画面提示词（绝不省略）"
    }
  ],
  "draftRemix": null
}
（注：若用户只是想换全新题材另建一部新剧，则 updatedShots 设为 null，把新剧方案放进 draftRemix；若用户是改当前视频的提示词，则填 updatedShots，draftRemix 设为 null。）`;

  const prompt = `${itemContext}

=== 当前左侧全部可复制生成任务卡（共 ${item.shots.length} 条） ===
${currentClipsText}

=== 对话记录 ===
${historyText || '（用户刚打开 AI 改词助手）'}

请按用户要求输出纯 JSON：`;

  const aiRes = await callStudioTextAI({
    activeRoot,
    systemInstruction,
    prompt,
    jsonMode: true,
  });
  const parsed = JSON.parse(aiRes.text || '{}') as {
    reply?: string;
    followUps?: string[];
    draftRemix?: ReverseRemixIdea | null;
    updatedShots?: ReverseShotPatch[] | null;
    updatedSummary?: string;
  };
  const validPatches = Array.isArray(parsed.updatedShots)
    ? parsed.updatedShots.filter((x) => x && typeof x.copyReadyPrompt === 'string' && x.copyReadyPrompt.trim().length > 10)
    : [];

  return {
    mode: 'chat',
    reply: parsed.reply || '告诉我你想怎么改（换主角服装样貌、改 9:16 竖屏、换实拍画风），我直接把左边的提示词改好给你复制！',
    followUps: Array.isArray(parsed.followUps)
      ? parsed.followUps
      : ['把画幅全部改成 9:16 竖屏', '把画风改成真人电影实拍', '换一个更扎心的结尾金句'],
    draftRemix: parsed.draftRemix && parsed.draftRemix.projectName ? parsed.draftRemix : null,
    updatedShots: validPatches.length > 0 ? validPatches : null,
    updatedSummary: parsed.updatedSummary || (validPatches.length > 0 ? `已改好 ${validPatches.length} 条直出提示词` : ''),
    engine: aiRes.engine,
  };
}
