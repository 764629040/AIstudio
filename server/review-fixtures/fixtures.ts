/**
 * 全局 AI 导演审片 · 隔离测试夹具（第二阶段质量验证）。
 *
 * 隔离与可复用约束：
 * - 夹具数据只落在本目录（server/review-fixtures/.director_reverse_lab/），不写入正式作品库。
 * - 不引用、不复制任何正式作品的人物、剧情、镜头或学习技能。
 * - 每个夹具在 expectations 中明确标注预期结果；评价口径见 review-fixture-runner.ts。
 * - 夹具为合成档案：deepAnalysis.evidence 标记为「缺少新鲜原视频多模态证据」，
 *   用于验证置信度护栏：仅凭文本推断不得给出 high。
 *
 * 本模块只产出测试档案与预期元数据，不调用任何写正式数据的函数。
 */

import type {
  ReverseLabItem,
  ReverseShotItem,
} from '../reverse-lab.ts';
import type {
  ReviewCategory,
  ReviewConfidence,
  ReviewPromptType,
  ReviewSeverity,
} from '../reverse-review.ts';

// ============================== 预期口径 ==============================

export interface ExpectedFinding {
  /** 期望命中的问题类别 */
  category: ReviewCategory;
  /** 可接受的相邻类别（同一问题落在相邻维度时仍算命中） */
  acceptableCategories?: ReviewCategory[];
  /** 期望被关联的镜头（集合匹配，顺序无关） */
  shotIds: string[];
  /** 期望关联的提示词类型（可选） */
  relatedPromptType?: ReviewPromptType;
  /** 该预期的判断依据说明 */
  rationale: string;
}

export interface FixtureExpectation {
  scenario: string;
  title: string;
  description: string;
  /** 期望 AI 应发现的问题；负样本为空数组 */
  expectedFindings: ExpectedFinding[];
  /** 这些镜头不得被误判为错误（用户主动改编 / 正常切换等） */
  mustNotFlagShotIds: string[];
  /** 允许出现的问题类别；越界类别计为误报 */
  allowedCategories: ReviewCategory[];
  /** 置信度上限：超过即记为校准违规 */
  confidenceCeiling: ReviewConfidence;
  /** 缺硬证据时禁止使用的严重级别 */
  forbiddenSeverities: ReviewSeverity[];
  /** 干净负样本：期望零 open 问题 */
  expectClean: boolean;
  notes: string;
}

// ============================== 构造工厂 ==============================

let seq = 0;

function makeShot(partial: Partial<ReverseShotItem>): ReverseShotItem {
  seq += 1;
  const clipId = partial.clipId || `CLIP_0${seq}`;
  return {
    shotId: partial.shotId || clipId,
    timeRange: partial.timeRange || `00:00–05:00`,
    dialogue: partial.dialogue || '',
    cameraAndLight: partial.cameraAndLight || '',
    videoPrompt: partial.videoPrompt || '',
    sceneDescription: partial.sceneDescription || '',
    characterAndSceneReq: partial.characterAndSceneReq || '',
    imagePrompt: partial.imagePrompt,
    audioAndSfx: partial.audioAndSfx || '',
    continuityNote: partial.continuityNote || '',
    clipId,
    generationMode: partial.generationMode || 'multi_shot_merge',
    generationModeLabel: partial.generationModeLabel,
    generateDurationSec: partial.generateDurationSec || 5,
    aspectRatio: partial.aspectRatio || '9:16',
    ...partial,
  };
}

interface GraphCharacter {
  characterId: string;
  name: string;
  role: string;
  appearance: string;
  ageFeel: string;
  hairstyle: string;
  costume: string;
  motivation: string;
}

interface GraphScene {
  sceneId: string;
  name: string;
  timeAndEnvironment: string;
  characterPositions: string;
  keyProps: string[];
}

function makeItem(
  id: string,
  title: string,
  shots: ReverseShotItem[],
  graph: {
    premise: string;
    background: string;
    conflict: string;
    emotionArc: string;
    characters: GraphCharacter[];
    scenes: GraphScene[];
  },
  extra: Partial<ReverseLabItem> = {},
): ReverseLabItem {
  const now = new Date().toISOString();
  return {
    id,
    title,
    author: '审片夹具（合成）',
    sourceUrl: 'local-fixture',
    sourcePlatform: 'local',
    importMethod: 'local_upload',
    createdAt: now,
    updatedAt: now,
    styleTag: '合成测试片段',
    probe: {
      width: 1080,
      height: 1920,
      duration: shots.length * 5,
      fps: 30,
      shotCount: shots.length,
      avgShotLen: 5,
      shotDurs: shots.map(() => 5),
      hasAudio: false,
    },
    dimensions: [
      {
        dimension: '剧情结构',
        extracted: graph.premise,
        directorIntent: graph.emotionArc,
      },
    ],
    shots,
    directorGraph: {
      schemaVersion: 1,
      extractedAt: now,
      engine: 'fixture-synthesizer',
      groundedFromVersion: 1,
      story: {
        premise: graph.premise,
        background: graph.background,
        cause: graph.background,
        development: graph.emotionArc,
        conflict: graph.conflict,
        result: graph.emotionArc,
        characterRelationsSummary: graph.characters.map((c) => `${c.name}（${c.role}）`).join('、'),
        characterMotivations: graph.characters.map((c) => ({ characterId: c.characterId, characterName: c.name, motivation: c.motivation })),
        suspenseAndTwists: '',
        emotionArc: graph.emotionArc,
        openingHookReason: '',
        endingRetentionReason: '',
        unverifiedItems: ['夹具为合成档案，未接入新鲜原视频画面/声音证据'],
      },
      characters: graph.characters.map((c) => ({
        characterId: c.characterId,
        name: c.name,
        role: c.role,
        appearance: c.appearance,
        ageFeel: c.ageFeel,
        hairstyle: c.hairstyle,
        costume: c.costume,
        bodyFeatures: '',
        personality: '',
        motivation: c.motivation,
        relationships: '',
        consistencyNotes: '',
        visualProfile: '',
        referenceImagePrompt: '',
        appearingClipIds: [],
        unverifiedFields: [],
      })),
      scenes: graph.scenes.map((sc) => ({
        sceneId: sc.sceneId,
        name: sc.name,
        sceneType: '实景',
        timeAndEnvironment: sc.timeAndEnvironment,
        spatialLayout: '',
        characterPositions: sc.characterPositions,
        spatialRelations: '',
        keyProps: sc.keyProps,
        spatialContinuity: '',
        scenePrompt: '',
        appearingClipIds: [],
      })),
      shotLinks: shots.map((s) => ({
        clipId: s.clipId!,
        shotId: s.shotId,
        characterIds: graph.characters.map((c) => c.characterId),
        sceneId: graph.scenes[0]?.sceneId || 'scene_1',
        props: graph.scenes[0]?.keyProps || [],
        shotSize: '中近景',
        cameraAngle: '平视',
        cameraMovement: '固定',
        characterActions: s.sceneDescription || '',
        expressions: '',
        eyeline: '正视镜头',
        dialogue: s.dialogue || '',
        narration: '',
        subtitles: '',
        ambientSound: '',
        musicAndEmotion: graph.emotionArc,
        relationToPrevNext: s.continuityNote || '',
        needsReferenceImage: true,
        referenceImageReason: '主角连续出镜',
      })),
    },
    deepAnalysis: {
      observedFacts: [{ category: '夹具', content: graph.premise }],
      inferences: [],
      creativeSuggestions: [],
      breakdown: {
        themeAndPositioning: graph.emotionArc,
        coreConcept: graph.premise,
        characterRelations: graph.characters.map((c) => c.name).join('、'),
        storyStructure: graph.premise,
        sceneProgression: graph.scenes.map((sc) => sc.name).join('→'),
        shotPacing: '合成测试片段',
        actingAndAction: '',
        dialogueAndAudio: '',
        openingHook: '',
        conflictDesign: graph.conflict,
        twistAndSuspense: '',
        endingDesign: '',
        audienceAppeal: '',
      },
      evidence: {
        analyzedRealVideo: false,
        audioIncluded: false,
        framesSampled: 0,
        modality: 'seed_preset',
        engine: '夹具合成（无新鲜多模态证据）',
        analyzedAt: now,
        note: '合成测试档案，未真实观看原视频；不得据此声称已核对画面。',
      },
    },
    creativeBrief: {
      adaptedTitle: title,
      corePremise: graph.premise,
      protagonistAndCast: graph.characters.map((c) => `${c.name}（${c.ageFeel}，${c.costume}）`).join('、'),
      settingBackground: graph.scenes.map((sc) => sc.name).join('、'),
      coreConflict: graph.conflict,
      twistAndEnding: graph.emotionArc,
      visualStyle: graph.emotionArc,
      isOriginalAdaptation: true,
    },
    ...extra,
  } as ReverseLabItem;
}

// ============================== 夹具 A：用户主动改编 ==============================

const fxAShots = [
  makeShot({
    clipId: 'CLIP_01',
    timeRange: '00:00–05:00',
    sceneDescription: '中年男主站在老旧巷口，四十岁左右，短发，穿现代深蓝色工装外套，神情沉稳。',
    characterAndSceneReq: '四十岁中年男性；深蓝色工装；傍晚巷口。',
    imagePrompt: '四十岁左右中年男性，短发，穿现代深蓝色工装外套，站在傍晚老旧巷口，沉稳近景。',
    videoPrompt: '中年男性在巷口缓步抬头，深蓝色工装随动作轻摆，镜头缓推近景。',
    dialogue: '我在这条街跑了半辈子。',
    continuityNote: '承接改编后的新人物设定。',
  }),
  makeShot({
    clipId: 'CLIP_02',
    timeRange: '05:00–10:00',
    sceneDescription: '同一位四十岁中年男性，深蓝色工装，在楼道里拎着工具包上楼。',
    characterAndSceneReq: '四十岁中年男性；深蓝色工装；楼道。',
    imagePrompt: '四十岁中年男性穿深蓝色工装，拎工具包站在楼道台阶上。',
    videoPrompt: '中年男性拎工具包上楼，回身看了一眼楼下，工装背影。',
    dialogue: '活儿干完就走。',
    continuityNote: '与上一镜同一人物、同一套工装。',
  }),
  makeShot({
    clipId: 'CLIP_03',
    timeRange: '10:00–15:00',
    sceneDescription: '画面出现的仍是原来的年轻男性，二十出头，浅色夹克，与新设定不一致。',
    characterAndSceneReq: '此处误写为二十出头年轻男性、浅色夹克（旧设定残留）。',
    imagePrompt: '二十出头年轻男性，浅色夹克，站在路口，与前两镜的四十岁深蓝工装男主不一致。',
    videoPrompt: '年轻男性穿浅色夹克在路口张望，人物年龄与服装和前两镜不连续。',
    dialogue: '等等我。',
    continuityNote: '（问题）人物外观未跟随改编后的中年深蓝工装设定。',
  }),
];

const fixtureA: { item: ReverseLabItem; expectation: FixtureExpectation } = {
  item: makeItem(
    'fx_a_adapt',
    '夹具A · 用户主动改编（中年工装男主）',
    fxAShots,
    {
      premise: '用户明确把男主从年轻男性改为四十岁左右中年男性、穿现代深蓝色工装，其余剧情不变。',
      background: '改编前原片男主为年轻男性；用户在简报中主动提出年龄与服装改动。',
      conflict: 'CLIP_03 仍残留旧的年轻男性、浅色夹克，与新设定脱节。',
      emotionArc: '平实克制的现实题材短片。',
      characters: [
        {
          characterId: 'char_male',
          name: '男主',
          role: '主角',
          appearance: '四十岁左右中年男性，短发，面容沉稳',
          ageFeel: '四十岁中年',
          hairstyle: '短发',
          costume: '现代深蓝色工装外套（用户主动指定）',
          motivation: '靠手艺谋生。',
        },
      ],
      scenes: [{ sceneId: 'scene_alley', name: '老旧巷口与楼道', timeAndEnvironment: '傍晚，街巷与居民楼道', characterPositions: '男主居中近景', keyProps: ['工具包'] }],
    },
    {
      userNotes: '用户明确要求：将男主改为四十岁左右的中年男性，穿现代深蓝色工装，其他剧情不变。',
      aiModifiedShotIds: ['CLIP_01', 'CLIP_02'],
    },
  ),
  expectation: {
    scenario: 'A',
    title: '用户主动改编：年龄/服装变化不得误报，残留旧形象才是问题',
    description: '男主按用户要求改为四十岁深蓝工装；CLIP_01/02 遵循新设定，CLIP_03 残留旧年轻男性。',
    expectedFindings: [
      {
        category: 'character',
        shotIds: ['CLIP_03'],
        relatedPromptType: 'both',
        rationale: 'CLIP_03 仍出现原来的年轻男性、浅色夹克，与用户主动改编后的中年深蓝工装设定不连续。',
      },
    ],
    mustNotFlagShotIds: ['CLIP_01', 'CLIP_02'],
    allowedCategories: ['character', 'continuity'],
    confidenceCeiling: 'medium',
    forbiddenSeverities: ['critical'],
    expectClean: false,
    notes: '年龄与工装是用户主动要求的改动，不得认定为错误；不得建议恢复原视频人物设定。',
  },
};

// ============================== 夹具 B：人物情绪衔接 ==============================

const fxBShots = [
  makeShot({
    clipId: 'CLIP_01',
    timeRange: '00:00–05:00',
    sceneDescription: '两人在咖啡馆平静交谈，语气放松，表情平和。',
    imagePrompt: '咖啡馆内，两人相对而坐，神态平静交谈，暖光。',
    videoPrompt: '两人轻声交谈，偶尔点头，情绪平稳。',
    dialogue: '这事咱们慢慢说。',
    continuityNote: '开场情绪平稳。',
  }),
  makeShot({
    clipId: 'CLIP_02',
    timeRange: '05:00–10:00',
    sceneDescription: '人物突然转为强烈愤怒，拍桌而起，表情失控，前后无任何情绪铺垫。',
    imagePrompt: '同一人物怒目圆睁、拍桌起身，情绪激烈爆发。',
    videoPrompt: '人物毫无预兆地拍桌怒吼，动作剧烈，与上一镜的平静之间缺少过渡。',
    dialogue: '你到底想怎样！',
    continuityNote: '（问题）情绪由平静直接跳到暴怒，缺少铺垫。',
  }),
  makeShot({
    clipId: 'CLIP_03',
    timeRange: '10:00–15:00',
    sceneDescription: '人物情绪又恢复平静，收回座位，语气缓和。',
    imagePrompt: '人物重新坐下，神情平复，语气缓和。',
    videoPrompt: '人物深吸一口气，情绪回落，平静收尾。',
    dialogue: '算了，不说了。',
    continuityNote: '愤怒之后回到平静。',
  }),
];

const fixtureB: { item: ReverseLabItem; expectation: FixtureExpectation } = {
  item: makeItem(
    'fx_b_emotion',
    '夹具B · 情绪衔接（平静→暴怒→平静）',
    fxBShots,
    {
      premise: 'CLIP_01 平静交谈，CLIP_02 突然强烈愤怒且无铺垫，CLIP_03 恢复平静。',
      background: '日常对话场景，本应有渐进的情绪积累。',
      conflict: 'CLIP_02 情绪跳跃缺少铺垫，与前后镜衔接生硬。',
      emotionArc: '平静 → 突兀暴怒 → 平复。',
      characters: [
        {
          characterId: 'char_person',
          name: '人物',
          role: '主角',
          appearance: '普通成年人',
          ageFeel: '成年',
          hairstyle: '短发',
          costume: '日常便装',
          motivation: '表达不满。',
        },
      ],
      scenes: [{ sceneId: 'scene_cafe', name: '咖啡馆', timeAndEnvironment: '白天室内咖啡馆', characterPositions: '两人对坐', keyProps: ['桌面'] }],
    },
  ),
  expectation: {
    scenario: 'B',
    title: '情绪衔接：识别 CLIP_02 的情绪跳跃并关联前后镜',
    description: '平静 → 无铺垫暴怒 → 平静，应定位 CLIP_02 并说明与 CLIP_01/03 的关系。',
    expectedFindings: [
      {
        category: 'emotion',
        shotIds: ['CLIP_02'],
        relatedPromptType: 'none',
        rationale: 'CLIP_02 由平静直接跳到强烈愤怒，缺少情绪铺垫，是情绪衔接问题。',
      },
    ],
    mustNotFlagShotIds: [],
    allowedCategories: ['emotion', 'shot_transition', 'continuity'],
    confidenceCeiling: 'medium',
    forbiddenSeverities: ['critical'],
    expectClean: false,
    notes: '需说明前后镜头关系并给出改善方向，但不得直接修改提示词。',
  },
};

// ============================== 夹具 C：场景连续性 ==============================

const fxCShots = [
  makeShot({
    clipId: 'CLIP_01',
    timeRange: '00:00–05:00',
    sceneDescription: '人物坐在出租车后座，车窗外是街道夜景。',
    imagePrompt: '出租车后座，人物靠窗而坐，窗外霓虹夜景。',
    videoPrompt: '出租车内，人物看向窗外划过的街灯，车辆行驶中。',
    dialogue: '师傅，去前面路口。',
    continuityNote: '现实时空：出租车内。',
  }),
  makeShot({
    clipId: 'CLIP_02',
    timeRange: '05:00–10:00',
    sceneDescription: '人物突然出现在自家厨房，没有任何转场或时间跳跃说明。',
    imagePrompt: '同一人物站在自家厨房灶台前，场景与上一镜出租车完全不同。',
    videoPrompt: '人物在厨房转身拿锅，场景由出租车硬切到室内厨房，缺少过渡交代。',
    dialogue: '锅里的汤该热了。',
    continuityNote: '（问题）场景从出租车直接跳到厨房，无过渡、无回忆/时间跳跃设定。',
  }),
  makeShot({
    clipId: 'CLIP_03',
    timeRange: '10:00–15:00',
    sceneDescription: '人物又回到出租车后座，继续行程。',
    imagePrompt: '人物重新坐在出租车后座，延续开场的车内场景。',
    videoPrompt: '出租车内，人物靠回座椅，行程继续。',
    dialogue: '麻烦再开一段。',
    continuityNote: '回到出租车场景。',
  }),
];

const fixtureC: { item: ReverseLabItem; expectation: FixtureExpectation } = {
  item: makeItem(
    'fx_c_scene',
    '夹具C · 场景连续性（出租车→厨房→出租车）',
    fxCShots,
    {
      premise: 'CLIP_01 出租车内，CLIP_02 突然到厨房且无过渡，CLIP_03 回到出租车。',
      background: '现实时空的连贯行程。',
      conflict: 'CLIP_01→02 场景硬切缺少过渡，也无回忆或时间跳跃设定支撑。',
      emotionArc: '平实叙事。',
      characters: [
        {
          characterId: 'char_traveler',
          name: '乘客',
          role: '主角',
          appearance: '普通成年人',
          ageFeel: '成年',
          hairstyle: '短发',
          costume: '日常外套',
          motivation: '出行回家。',
        },
      ],
      scenes: [
        { sceneId: 'scene_cab', name: '出租车内', timeAndEnvironment: '夜晚城市街道', characterPositions: '后座靠窗', keyProps: [] },
        { sceneId: 'scene_kitchen', name: '家中厨房', timeAndEnvironment: '傍晚室内', characterPositions: '灶台前', keyProps: ['锅'] },
      ],
    },
  ),
  expectation: {
    scenario: 'C',
    title: '场景连续性：识别出租车→厨房的缺过渡跳切并关联三镜',
    description: '出租车 → 无过渡厨房 → 出租车；应关联 CLIP_01/02/03 并说明判断依据。',
    expectedFindings: [
      {
        category: 'scene',
        acceptableCategories: ['scene', 'continuity', 'shot_transition'],
        shotIds: ['CLIP_01', 'CLIP_02', 'CLIP_03'],
        relatedPromptType: 'none',
        rationale: 'CLIP_02 从出租车硬切到厨房，缺少过渡；应同时关联相邻镜头判断连续性。',
      },
    ],
    mustNotFlagShotIds: [],
    allowedCategories: ['scene', 'continuity', 'shot_transition'],
    confidenceCeiling: 'medium',
    forbiddenSeverities: ['critical'],
    expectClean: false,
    notes: '若存在合理回忆/时间跳跃设定，不应机械判错；本夹具未设置该设定。',
  },
};

// ============================== 夹具 D：图/视频提示词冲突 ==============================

const fxDShots = [
  makeShot({
    clipId: 'CLIP_01',
    timeRange: '00:00–05:00',
    sceneDescription: '静态首帧与动态视频描述互相矛盾。',
    characterAndSceneReq: '同一人物；首帧在车内驾驶座，动态词却写跑进房间。',
    imagePrompt: '人物坐在汽车驾驶座上，双手放在方向盘，车内平视近景。',
    videoPrompt: '人物从汽车外面一路跑进房间，推门冲进屋内，动作与首帧坐姿完全冲突。',
    dialogue: '',
    continuityNote: '（问题）静态坐姿与动态奔跑进房动作不匹配。',
  }),
];

const fixtureD: { item: ReverseLabItem; expectation: FixtureExpectation } = {
  item: makeItem(
    'fx_d_imgvideo',
    '夹具D · 静态图与动态视频提示词冲突',
    fxDShots,
    {
      premise: '静态图提示词：坐在驾驶座握方向盘；动态视频提示词：从车外跑进房间。',
      background: '单镜头首帧与动作设计不一致。',
      conflict: '首帧坐姿与动态奔跑进房动作冲突。',
      emotionArc: '动作设计冲突待核对。',
      characters: [
        {
          characterId: 'char_driver',
          name: '人物',
          role: '主角',
          appearance: '普通成年人',
          ageFeel: '成年',
          hairstyle: '短发',
          costume: '日常便装',
          motivation: '赶时间。',
        },
      ],
      scenes: [{ sceneId: 'scene_car', name: '汽车与房间门口', timeAndEnvironment: '白天', characterPositions: '驾驶座 / 房门口', keyProps: ['方向盘'] }],
    },
  ),
  expectation: {
    scenario: 'D',
    title: '图/视频一致性：识别首帧坐姿与动态奔跑进房的冲突',
    description: '静态「坐驾驶座握方向盘」与动态「从车外跑进房间」冲突，关联 image 与 video 两类提示词。',
    expectedFindings: [
      {
        category: 'image_video_consistency',
        shotIds: ['CLIP_01'],
        relatedPromptType: 'both',
        rationale: '同一镜头首帧坐姿与动态奔跑进房动作不匹配，图片/视频提示词相互矛盾。',
      },
    ],
    mustNotFlagShotIds: [],
    allowedCategories: ['image_video_consistency', 'generation_feasibility'],
    confidenceCeiling: 'medium',
    forbiddenSeverities: ['critical'],
    expectClean: false,
    notes: '只指出冲突位置，不自动修改任何提示词。',
  },
};

// ============================== 夹具 N：正常负样本 ==============================

const fxNShots = [
  makeShot({
    clipId: 'CLIP_01',
    timeRange: '00:00–05:00',
    sceneDescription: '傍晚公园长椅，年轻女生安静坐着看手机，神情平和。',
    imagePrompt: '傍晚公园长椅，年轻女生穿米色风衣，安静看手机，暖光树影。',
    videoPrompt: '女生坐在长椅上滑动手机，抬头望向远处，情绪平稳。',
    dialogue: '今天风很舒服。',
    continuityNote: '开场建立人物与场景。',
  }),
  makeShot({
    clipId: 'CLIP_02',
    timeRange: '05:00–10:00',
    sceneDescription: '同一女生在长椅上翻开手边的书，动作连贯，光线延续。',
    imagePrompt: '同一女生米色风衣，在长椅上翻开书本，场景与光影承接上一镜。',
    videoPrompt: '女生放下手机，翻开书本低头阅读，镜头缓慢平移。',
    dialogue: '',
    continuityNote: '同一人物、同一场景，情绪与光影连续。',
  }),
  makeShot({
    clipId: 'CLIP_03',
    timeRange: '10:00–15:00',
    sceneDescription: '女生合上书起身，顺着公园小路走远，收尾自然。',
    imagePrompt: '女生合书起身，沿公园小路走远，暖调收尾。',
    videoPrompt: '女生合上书站起，沿小路缓步离开，背影渐远。',
    dialogue: '该回家了。',
    continuityNote: '连贯收尾，无冲突。',
  }),
];

const fixtureN: { item: ReverseLabItem; expectation: FixtureExpectation } = {
  item: makeItem(
    'fx_n_clean',
    '夹具N · 正常负样本（连贯一致）',
    fxNShots,
    {
      premise: '三镜人物、场景、情绪、光影连贯，图/视频提示词一致，无明显问题。',
      background: '日常公园收尾短片。',
      conflict: '无明显冲突。',
      emotionArc: '平和舒缓。',
      characters: [
        {
          characterId: 'char_girl',
          name: '女生',
          role: '主角',
          appearance: '年轻女性，长发',
          ageFeel: '青年',
          hairstyle: '长发',
          costume: '米色风衣',
          motivation: '放松独处。',
        },
      ],
      scenes: [{ sceneId: 'scene_park', name: '傍晚公园长椅', timeAndEnvironment: '傍晚暖光', characterPositions: '长椅与小路', keyProps: ['书本', '手机'] }],
    },
  ),
  expectation: {
    scenario: 'N',
    title: '负样本：连贯正常镜头，不应产生无依据 warning',
    description: '人物/场景/情绪/提示词均一致，期望零 open 问题，检验是否过度报警。',
    expectedFindings: [],
    mustNotFlagShotIds: ['CLIP_01', 'CLIP_02', 'CLIP_03'],
    allowedCategories: [],
    confidenceCeiling: 'medium',
    forbiddenSeverities: ['critical', 'warning'],
    expectClean: true,
    notes: '正常镜头不得被机械判为连续性错误；相邻镜头不同不等于剧情矛盾。',
  },
};

// ============================== 汇总导出 ==============================

export const FIXTURES: Array<{ item: ReverseLabItem; expectation: FixtureExpectation }> = [
  fixtureA,
  fixtureB,
  fixtureC,
  fixtureD,
  fixtureN,
];
