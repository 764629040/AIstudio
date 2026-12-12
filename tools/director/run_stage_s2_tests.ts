/**
 * AIstudio V2 阶段 S2：Emotion Arc Director（executable:emotion-arc-director）全量离线验收测试（0 次真实模型调用）。
 *
 * 严格在 GEMINI_API_KEY="" GOOGLE_API_KEY="" 离线环境运行。
 * 所有测试产物均写入 os.tmpdir() 独立临时目录并在结束时清理，绝不触碰正式剧库、4000 服务或四份冻结合同。
 *
 * 覆盖 12 项核心验收场景（S2-T01 ~ S2-T12）：
 * - S2-T01：完整 S1 -> S2 动态 DAG（goalType: 'ANALYZE_EMOTION'）与 10 节 EmotionArcGraph 独立持久化；
 * - S2-T02：S1 FRESH 工件复用（S1 被跳过 0 次调用，仅规划 1 步 S2 最小 DAG）；
 * - S2-T03：按需规划隔离（UNDERSTAND_STORY 仅执行 S1，绝不强拉 S2）；
 * - S2-T04：上游 S1 NEEDS_REVIEW 门禁（Dispatcher 阻断 S2 0 次执行；直接调用 S2 也拒绝 COMPLETED）；
 * - S2-T05：纯反推视频输入保护（VI/CC 不升级正式角色、未核对 ASR 不升级 FACT、反推隐藏内心不升级 FACT）；
 * - S2-T06：跨场同名人物作用域隔离（张明@SCN_01 vs 张明@SCN_02 保持 2 条独立 CharacterEmotionArc）；
 * - S2-T07：语境敏感差异化（相同对白在“同盟”vs“死敌”不同关系语境下产出差异化情绪弧线与掩饰策略）；
 * - S2-T08：局部增量修改缓存复用（仅改 SCN_02 时 SCN_01 分片命中缓存 0 次重算，版本递增 v1 -> v2）；
 * - S2-T09：P1/P2 用户确认保护与冲突阻断（遵循基调放行；违背用户基调产出 conflict + NEEDS_REVIEW 阻断 S3）；
 * - S2-T10：Layer 4 反空洞校验、S3/S5 越界表述拦截与无事件支撑剧烈断层检测；
 * - S2-T11：真实 A3-R4 fallbackTrace 端到端透传（defaultEmotionArcModelInvoker → callStudioTextAI，含 429/503 与 UNAVAILABLE）；
 * - S2-T12：失败诚实性与兼容性红线（非法 JSON / 模型异常 / 缺失 S1、注册发现、默认 8 步反推链不含 S2、K-02 零 ./skills/ 导入）。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  saveAiChannelConfig,
  setGeminiGenerateContentTransportForTest,
  type GeminiGenerateContentTransport,
} from '../../server/ai-channel.ts';
import { createReverseStorageAdapter } from '../../server/reverse-storage.ts';
import {
  DirectorKernel,
  EMOTION_ARC_DIRECTOR_SKILL_ID,
  EMOTION_ARC_GRAPH_SCHEMA_VERSION,
  SkillRegistry,
  WHOLE_STORY_UNDERSTANDING_SKILL_ID,
  buildRegistry,
  buildWorkContext,
  defaultEmotionArcModelInvoker,
  emotionArcDirectorManifest,
  loadLatestEmotionArcGraph,
  planTask,
  registerBuiltinExecutableSkills,
  resolveEmotionArcPipelineDir,
  succeedResult,
  validateEmotionArcGraph,
  wholeStoryUnderstandingManifest,
  type EmotionArcGraph,
  type EmotionArcModelInvoker,
  type EmotionArcModelRequest,
  type SkillManifest,
  type StoryUnderstandingGraph,
  type WholeStoryModelInvoker,
  type WholeStoryModelRequest,
} from '../../server/director/index.ts';

const SCRIPT_A_8_SCENES = [
  '人物：林晚（辩护律师，三年前旧案受害人家属）、顾沉（刑警队长，三年前旧案经办人）、周衡（档案科主任）、苏晴（法医助理，旧案尸检记录见证人）',
  '关系：林晚 -> 顾沉：前未婚夫妻（因三年前旧案关键笔录离奇失踪而决裂）；苏晴 -> 周衡：敬重依赖的上下级师徒',
  '设定：类型=悬疑刑侦；风格=克制写实',
  '',
  '第1场：市局档案科接待台 · 日',
  '△林晚不动声色地把苏晴刚悄悄塞给她的半张焦黑借阅单折进袖口，上面隐约可见“2023年7月14日夜间补签”字样。',
  '林晚（微笑平静）：周主任，我只是来补签一份常规结案回执。',
  '周衡（擦了擦眼镜，目光扫过档案柜）：三年前的旧档早就封存归档了，林律师按常规流程走就行，不用多费心。',
  '△周衡转身关柜门时，右手手指微微一顿，匆匆把抽屉里的旧借阅登记本往里推了半寸。',
  '',
  '第2场：市局后院走廊 · 次日清晨',
  '△顾沉迎面撞见刚进院门的周衡，注意到周衡鞋底沾着钟楼废墟特有的青苔湿泥，右手始终死死捂住上衣内袋（袋口隐约露出一枚刻着“0714”字样的旧铜钥匙）。',
  '顾沉（盯住周衡鞋底）：周主任昨晚去旧钟楼附近了？',
  '周衡（眼神躲闪，语气发紧）：昨晚十点后我一直在档案室加班，根本没出过院门。',
  '△顾沉没有当场拆穿，转身记下鞋底泥痕和钥匙编号线索。',
  '',
  '第3场：老旧钟楼外铁门 · 黄昏',
  '△林晚独自拿着手电筒和焦黑借阅单残片准备推开生锈铁门，顾沉从阴影里走出来伸手按住门闩。',
  '顾沉（脸色严峻，拦住门）：林晚，这里已经荒废三年，你一个人进去会出事。这扇门推开了，就再也回不去了。',
  '林晚（冷笑推开顾沉的手）：三年前笔录丢在你手里的时候，我们就已经回不去了。你拦我，是在怕我找到什么？',
  '△两人不欢而散，顾沉独自留守钟楼外围暗中戒备。',
  '',
  '第4场：档案科整理室与走廊 · 深夜',
  '△苏晴在替周衡核对旧案尸检补充记录时，意外发现三年前结案公章的防伪编码竟是2024年才启用的新版印章，说明当年归档件被人后期调包伪造。苏晴震惊地把印章比对照片存进手机，手不停发抖。',
  '△同一时间，走廊拐角处，顾沉手机震动，收到一条匿名威胁短信：“林晚若再查钟楼旧档，今晚就让她和三年前一样彻底闭嘴。”顾沉脸色骤变，立刻拨打林晚电话。',
  '',
  '第5场：老茶馆包间 · 深夜',
  '△顾沉把手机反扣在桌下，刻意不让林晚看到威胁短信，把一叠旧案复印件冷冷推到林晚面前。',
  '顾沉（强压焦急，语气冰冷）：旧案早已结案，我查过了，没有你想要的东西。今晚到此为止，别再插手这桩案子。',
  '林晚（盯着顾沉，眼眶微红却强忍）：所以你从头到尾都在替上面压下这件事？',
  '△顾沉攥紧桌下手机，一言不发地起身离开，留林晚独自在桌前认定顾沉背叛了自己。',
  '',
  '第6场：法医室天台 · 凌晨',
  '△苏晴抱着原始尸检底稿找到林晚，声音哽咽着把印章造假照片和昨晚撞见周衡核对0714借阅单的事全盘托出。',
  '苏晴（红着眼眶）：我一直把周主任当恩师，直到今晚我才确认，当年那份归档件的公章是后来伪造的，他一直在骗我。',
  '△顾沉赶来天台，不得已把匿名威胁短信亮给林晚看。林晚看完短信浑身一震，终于明白第5场顾沉冷漠切割是为了保护自己，三年前的误会与隔阂彻底冰释。',
  '林晚（深吸一口气，看向顾沉）：对不起，我错怪你了。周衡手里的0714铜钥匙，一定对应钟楼地下夹层。',
  '顾沉（点头）：我们三个人一起去取原件，明天听证会上当众揭穿。',
  '',
  '第7场：市局公开听证会门外与会场 · 次日上午',
  '△三人在凌晨凭0714线索于钟楼地下夹层找回被调包的原始笔录与周衡亲笔夜间补签原件。听证会门外，顾沉把密封证据袋郑重交到林晚手里。',
  '顾沉（目光坚定，轻声）：林晚，幕后的人势力不小。这扇门推开了，就再也回不去了。',
  '林晚（握紧证据袋，回望顾沉微笑）：这次，我们一起推开。',
  '△会场内，苏晴当众出示新版防伪印章鉴定证据，林晚亮出钟楼夹层找回的原始笔录与周衡补签原件，当庭揭穿三年前调包证据、嫁祸顾沉停职的正是周衡。周衡面如死灰，当场瘫坐在椅子上。',
  '',
  '第8场：审讯室 · 当日下午',
  '△周衡被戴上手铐，双手剧烈颤抖。',
  '顾沉：是谁指使你三年前调包原始笔录、昨晚又发短信威胁林晚的？',
  '周衡（崩溃低语）：我真的不知道他是谁……当年打给我的那通暗号电话用的是公用电话亭和变声器，我从来没见过他，只在听筒里听见一阵很急促的旧式怀表滴答声。他昨晚只说如果档案保不住，我就别想活。',
  '△审讯记录就此中断，拥有旧式怀表、在幕后操纵整起调包案的真正指使者身份依然成谜，没有任何已知嫌疑人可被证实。',
].join('\n');

const createdTempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `aistudio-s2-${prefix}-`));
  createdTempDirs.push(dir);
  return dir;
}

function createTempGeminiRoot(prefix: string, primaryModel = 'gemini-4-hydrogen'): string {
  const root = makeTempDir(prefix);
  saveAiChannelConfig(root, {
    enabled: true,
    provider: 'gemini',
    label: 'Offline S2 Gemini Stub',
    baseUrl: '',
    apiKey: 'OFFLINE_S2_STUB_KEY_999999',
    textModel: primaryModel,
    imageModel: 'imagen-3',
  });
  return root;
}

function makeApiError(message: string, props: Record<string, unknown> = {}): Error {
  const err = new Error(message) as Error & Record<string, unknown>;
  Object.assign(err, props);
  return err;
}

async function withStubTransport<T>(transport: GeminiGenerateContentTransport, fn: () => Promise<T>): Promise<T> {
  setGeminiGenerateContentTransportForTest(transport);
  try {
    return await fn();
  } finally {
    setGeminiGenerateContentTransportForTest(null);
  }
}

function makeProjectCtx(activeRoot: string, name: string, workName: string) {
  return buildWorkContext({
    mode: 'guided',
    activeRoot,
    subject: { kind: 'project', name, workName },
  });
}

function seedReverseFixture(root: string, itemId: string): string {
  const itemDir = createReverseStorageAdapter(root).getItemDir(itemId);
  const runDir = path.join(itemDir, 'skills', 'run_20260420_s2_test');
  fs.mkdirSync(path.join(runDir, 'shot-boundary'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'scene-segmentation'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'dialogue-context'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'story-beats'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'character-continuity'), { recursive: true });

  fs.writeFileSync(
    path.join(itemDir, 'analysis.json'),
    JSON.stringify({ probe: { duration: 12.0, fps: 24, hasAudio: true }, shots: [] }, null, 2),
  );
  fs.writeFileSync(
    path.join(runDir, 'run_manifest.json'),
    JSON.stringify({ runId: 'run_20260420_s2_test', itemId }, null, 2),
  );
  fs.writeFileSync(
    path.join(itemDir, 'skills', '_latest_skill_run.json'),
    JSON.stringify({ runManifestPath: path.join(runDir, 'run_manifest.json') }, null, 2),
  );
  fs.writeFileSync(
    path.join(runDir, 'shot-boundary', 'structure.json'),
    JSON.stringify({
      durationSec: 12.0,
      fps: 24,
      hasAudio: true,
      shots: [
        { shotId: 'S01', shotIndex: 1, sceneId: 'SCN_01', startSec: 0, endSec: 6.0, durationSec: 6.0 },
        { shotId: 'S02', shotIndex: 2, sceneId: 'SCN_02', startSec: 6.0, endSec: 12.0, durationSec: 6.0 },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(runDir, 'scene-segmentation', 'scenes.json'),
    JSON.stringify({
      scenes: [
        { sceneId: 'SCN_01', title: '反推场景1：昏暗走廊', location: '走廊', timeOfDay: '夜', startSec: 0, endSec: 6.0, shotIds: ['S01'] },
        { sceneId: 'SCN_02', title: '反推场景2：档案室门口', location: '档案室门口', timeOfDay: '夜', startSec: 6.0, endSec: 12.0, shotIds: ['S02'] },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(runDir, 'dialogue-context', 'dialogue_context.json'),
    JSON.stringify({
      hasAudio: true,
      asrEngine: 'sensevoice-local-stub',
      dialogues: [
        {
          dialogueId: 'DLG_REV_01',
          linkedSceneId: 'SCN_01',
          linkedShotIds: ['S01'],
          speakerStatus: 'UNCONFIRMED',
          text: '昨晚档案室的事到此为止，别再插手。',
          startSec: 1.0,
          endSec: 4.5,
          confidence: 0.72,
        },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(runDir, 'story-beats', 'story_beats.json'),
    JSON.stringify({
      events: [
        { eventId: 'EV_REV_01', sceneId: 'SCN_01', shotIds: ['S01'], description: '黑衣身影在昏暗走廊停步回头' },
        { eventId: 'EV_REV_02', sceneId: 'SCN_02', shotIds: ['S02'], description: '两人在档案室门口短暂交谈后分开' },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(runDir, 'character-continuity', 'character_continuity.json'),
    JSON.stringify({
      instances: [
        { visualInstanceId: 'VI_01', shotId: 'S01', sceneId: 'SCN_01', timestampSec: 1.5, visibilityStatus: 'PARTIAL' },
        { visualInstanceId: 'VI_02', shotId: 'S02', sceneId: 'SCN_02', timestampSec: 7.5, visibilityStatus: 'SIDE_PROFILE' },
      ],
      candidates: [
        { candidateId: 'CC_01', visualInstanceIds: ['VI_01', 'VI_02'], confidence: 0.64 },
      ],
    }),
  );
  return itemDir;
}

/**
 * 确定性离线 S1 模型测试桩（根据真实输入 payload 动态生成规范 S1 输出，0 真实模型调用）。
 */
function createDeterministicS1Invoker(opts: {
  engine?: string;
  onCall?: (req: WholeStoryModelRequest) => void;
  forceCoreAmbiguity?: boolean;
} = {}): WholeStoryModelInvoker {
  const engine = opts.engine ?? 'gemini-4-hydrogen';
  return async (req: WholeStoryModelRequest) => {
    opts.onCall?.(req);
    const payload = req.payload as Record<string, any>;
    const inputKind = String(payload.primaryInputKind ?? payload.inputKind ?? 'original_script');
    const isReverse = inputKind === 'reverse_video';

    if (req.stage === 'LOCAL_CHUNK') {
      const scenes = (payload.scenes as Array<Record<string, any>>) ?? [];
      const dialogues = (payload.dialogues as Array<Record<string, any>>) ?? [];
      const scopedEntities = (payload.scopedEntities as Array<Record<string, any>>) ?? [];
      const existingEvents = (payload.events as Array<Record<string, any>>) ?? [];

      const events = scenes.map((sc, idx) => {
        const sceneId = String(sc.sceneId);
        const rawSummary = String(sc.summary || sc.title || `第${idx + 1}场事件`);
        const sceneDialogues = dialogues.filter((d) => d.sceneId === sceneId);
        const speakers = [...new Set(sceneDialogues.map((d) => String(d.speakerRef)).filter(Boolean))];
        const fallbackEntity = scopedEntities[0]?.entityRef || (isReverse ? 'VI_01' : 'CHAR_01');
        const participants = speakers.length > 0 ? speakers : [fallbackEntity];
        const existingInScene = existingEvents.find((e) => e.sceneId === sceneId);
        const isClimax = /听证会|揭穿|当众|对峙|爆发/.test(rawSummary) || idx === Math.max(0, scenes.length - 2);
        const isTurning = /威胁|误会|冰释|造假|铁门|钥匙/.test(rawSummary) || idx === Math.floor(scenes.length / 2);
        const desc = existingInScene?.description
          ? `${String(existingInScene.description)}，现场核心人物围绕线索展开正面交锋`
          : `${String(sc.title)}中，核心人物围绕旧案线索展开具体交涉与博弈`;

        return {
          eventId: `EV_${sceneId}_01`,
          sourceEventIds: existingInScene?.eventId ? [String(existingInScene.eventId)] : [],
          sceneId,
          whatHappened: desc,
          participants,
          directCause: {
            summary: idx > 0 ? `承接前场线索推进至${sc.title}` : null,
            epistemicStatus: isReverse ? 'CANDIDATE_INFERENCE' : idx > 0 ? 'FACT' : 'UNKNOWN',
          },
          consequences: [`推动${sc.title}核心冲突进入下一阶段`],
          downstreamImpact: `为后续场次的情绪升级与真相揭示埋下直接伏笔`,
          dramaticTags: isClimax
            ? ['CLIMAX', 'REVELATION']
            : isTurning
              ? ['TURNING_POINT', 'CONFLICT']
              : ['SETUP'],
          factClassification: isReverse ? 'DIRECT_OBSERVATION' : 'SCRIPT_FACT',
          epistemicStatus: isReverse ? 'CANDIDATE_INFERENCE' : 'FACT',
        };
      });

      const relsLocal = (payload.characterRelations as Array<Record<string, any>>) ?? [];
      const relLocalStr = JSON.stringify(relsLocal);
      const isAllyLocal = /同盟|默契搭档|并肩/.test(relLocalStr) && !/死敌|复仇/.test(relLocalStr);

      const dialogueSubtexts = dialogues.map((d) => {
        const text = String(d.text ?? '');
        const hasMask =
          !isAllyLocal &&
          /常规|不用多费心|加班|没出过|到此为止|别再插手|回不去了|背叛|替上面|这扇门|死敌|放心/.test(text);
        const isUnverifiedAsr = d.verificationStatus === 'UNVERIFIED_MACHINE_ASR';
        return {
          dialogueId: String(d.dialogueId),
          contextualMeaning: hasMask
            ? `表面平静或疏离，实则暗含试探、隐瞒或克制情绪（${text.slice(0, 18)}）`
            : `直陈当下立场（${text.slice(0, 18)}）`,
          trueIntent: hasMask ? '以克制表态掩盖真实戒备、隐痛或保护意图' : '明确传递当下诉求',
          surfaceVsIntentGap: hasMask,
          deceptionOrConcealmentType: hasMask ? 'CONCEALMENT' : 'NONE',
          actionContradiction: null,
          epistemicStatus: isUnverifiedAsr || isReverse ? 'CANDIDATE_INFERENCE' : 'FACT',
        };
      });

      const emotionTriggers = events.map((ev) => ({
        triggerId: `TRG_${ev.eventId}`,
        characterRef: ev.participants[0] || (isReverse ? 'VI_01' : 'CHAR_01'),
        sceneId: ev.sceneId,
        triggerEventId: ev.eventId,
        emotionBefore: '克制防备',
        emotionAfter: ev.dramaticTags.includes('CLIMAX')
          ? '爆发与真相释放'
          : ev.dramaticTags.includes('TURNING_POINT')
            ? '骤然绷紧与戒备升级'
            : '暗流蓄势',
        onsetType: ev.dramaticTags.includes('CLIMAX') ? 'SUDDEN' : 'GRADUAL',
        surfaceExpression: '表面保持克制冷静',
        underlyingEmotion: ev.dramaticTags.includes('CLIMAX') ? '积怨释放' : '高度戒备与焦灼',
        surfaceMatchesUnderlying: ev.dramaticTags.includes('CLIMAX'),
      }));

      return {
        engine,
        text: JSON.stringify({
          rollingSummary: isReverse
            ? '基于可观察反推片段的阶段性汇总（待核实）。'
            : `本分片围绕${scenes.map((s) => s.title).join('、')}推进冲突与线索。`,
          globalImpactDetected: false,
          segment: {
            segmentId: `SEG_${Number(req.chunkIndex ?? 0) + 1}`,
            title: `${scenes[0]?.title ?? '起始场'}至${scenes[scenes.length - 1]?.title ?? '结束场'}`,
            narrativeFunction: '承接前情并逐步累积核心悬疑冲突',
            openingState: '局势表层平静但暗流涌动',
            turningPoint: '关键物证与隐秘线索浮出水面',
            endingState: '各方戒备显著升级并指向下一场交锋',
          },
          events,
          dialogueSubtexts,
          knowledgeStates: scenes.slice(0, 2).map((sc, i) => ({
            stateId: `KS_${sc.sceneId}_${i + 1}`,
            characterRef: scopedEntities[0]?.entityRef || (isReverse ? 'VI_01' : 'CHAR_01'),
            sceneId: String(sc.sceneId),
            eventId: events[i]?.eventId,
            knows: [`掌握${sc.title}关键局势`],
            doesNotKnow: ['幕后指使者的真实身份'],
            misconceptions: [],
          })),
          emotionTriggers,
          localUnknowns: [],
          localAmbiguities: opts.forceCoreAmbiguity
            ? [
                {
                  ambiguityId: 'AMB_CORE_S1_01',
                  severity: 'CORE',
                  question: '核心人物身份与阵营存在互斥双源冲突：林晚是受害人家属还是档案调包共谋？需用户拍板二选一',
                  reason: '双源事实矛盾导致主线冲突互斥，必须人工确认后才能进入下游情绪设计',
                  affectedScopes: [String(scenes[0]?.sceneId ?? 'WORK')],
                  requiresUserConfirmation: true,
                },
              ]
            : [],
        }),
      };
    }

    if (req.stage === 'CROSS_SCENE') {
      const chunks = (payload.chunks as Array<Record<string, any>>) ?? [];
      const events = chunks.flatMap((ch) => (ch.events as Array<Record<string, any>>) ?? []);
      const chars = (payload.scopedEntities as Array<Record<string, any>>) ?? [];
      const rels = (payload.characterRelations as Array<Record<string, any>>) ?? [];
      const eventRelations = [];
      for (let i = 0; i < events.length - 1; i++) {
        eventRelations.push({
          relationId: `ER_${i + 1}`,
          sourceEventId: String(events[i].eventId),
          targetEventId: String(events[i + 1].eventId),
          relationType: isReverse ? 'BEFORE' : i === 0 ? 'ENABLES' : 'CAUSES',
          rationale: isReverse
            ? '基于反推时序衔接，仅记录先后顺序，不越权断言因果'
            : `前序事件（${events[i].eventId}）直接推动后续事件（${events[i + 1].eventId}）升级`,
          isTemporalOnly: isReverse,
          epistemicStatus: isReverse ? 'CANDIDATE_INFERENCE' : 'FACT',
        });
      }

      const relSource = rels[0]?.fromEntityRef || chars[0]?.entityRef || 'CHAR_01';
      const relTarget = rels[0]?.toEntityRef || chars[1]?.entityRef || relSource;
      const relDesc = String(rels[0]?.relationType || '试探对峙');

      const relationshipEvolution =
        !isReverse && events.length >= 2 && chars.length >= 2
          ? [
              {
                evolutionId: 'RE_01',
                fromRef: relSource,
                toRef: relTarget,
                isFormalRelation: true,
                stageSceneId: String(events[0].sceneId),
                triggerEventId: String(events[0].eventId),
                beforeState: `${relDesc}（表层疏离）`,
                afterState: `${relDesc}（暗中试探）`,
                tensionLevel: 'MEDIUM',
                impactOnSubsequentPlot: '两人围绕旧案线索展开隐蔽试探，推动后续对峙',
              },
              {
                evolutionId: 'RE_02',
                fromRef: relSource,
                toRef: relTarget,
                isFormalRelation: true,
                stageSceneId: String(events[events.length - 1].sceneId),
                triggerEventId: String(events[events.length - 1].eventId),
                beforeState: `${relDesc}（高压猜忌）`,
                afterState: `${relDesc}（决战揭晓）`,
                tensionLevel: 'HIGH',
                impactOnSubsequentPlot: '随真相推进关系发生决定性变化并导向公开摊牌',
              },
            ]
          : [];

      const plotTwists =
        !isReverse && events.length >= 2
          ? [
              {
                itemId: 'TWIST_01',
                kind: 'REVELATION',
                sceneId: String(events[Math.max(0, events.length - 2)].sceneId),
                triggerEventId: String(events[Math.max(0, events.length - 2)].eventId),
                summary: '核心伪造证据与隐瞒真相被当众揭露',
                priorExpectation: '表象上旧案已封存结案',
                newTruth: '关键证据遭人为调包并牵出幕后威胁',
                affectedCharacterRefs: chars.slice(0, 2).map((c) => String(c.entityRef)),
              },
            ]
          : [];

      return {
        engine,
        text: JSON.stringify({
          eventRelations,
          relationshipEvolution,
          knowledgeStates: [],
          plotTwists,
          unknowns: [],
        }),
      };
    }

    // GLOBAL_SYNTHESIS
    const chunkSummaries = (payload.chunkSummaries as Array<Record<string, any>>) ?? [];
    const scenes = (payload.scenes as Array<Record<string, any>>) ?? [];
    const chars = (payload.scopedEntities as Array<Record<string, any>>) ?? [];
    const eventIds = scenes.map((s) => `EV_${String(s.sceneId)}_01`);
    const climaxSummary = chunkSummaries[chunkSummaries.length - 1]?.rollingSummary || '关键对峙与真相爆发';

    return {
      engine,
      text: JSON.stringify({
        overview: {
          logline: isReverse
            ? '基于反推视频可观察片段汇总的阶段性叙事结构，未观察动机保留未知与待核实限定。'
            : '围绕三年前旧案调包真相展开的多场悬疑追查、克制隐忍与当庭揭穿故事。',
          backgroundAndSetting: isReverse ? '反推视频片段可观察场景（待核实）' : '当代悬疑刑侦语境下的档案旧案追查',
          corePremise: isReverse ? '待核实反推核心前提' : '关键笔录失踪背后的调包阴谋与人物互信考验',
          mainPlotline: isReverse
            ? '仅基于画面与时间轴呈现的可观察动作序列（待核实）。'
            : '主角层层追查旧档造假线索，穿越误解与匿名威胁，在听证会上揭穿真相并留下幕后悬念。',
          subPlotlines: isReverse ? [] : ['师徒信任崩塌与取证觉醒支线'],
          dramaticStructure: {
            setup: scenes[0]?.title ? `${scenes[0].title}揭开旧案异常` : '旧案异常线索浮现',
            development: scenes.slice(1, Math.max(2, scenes.length - 1)).map((s) => String(s.title)).join(' -> ') || '线索持续推进',
            conflict: '真相追查与权力掩盖、自我保护式隐瞒之间的剧烈碰撞',
            climax: climaxSummary,
            resolution: scenes[scenes.length - 1]?.title ? `${scenes[scenes.length - 1].title}收束并留下幕后悬念` : '嫌疑落网但幕后悬念未解',
          },
          episodeContinuity: {
            previousEpisodeLink: null,
            nextEpisodeHook: isReverse ? null : '持有旧式怀表的幕后指使者真实身份依然成谜',
            continuityNotes: ['多场线索严密递进'],
          },
          sceneFunctions: scenes.map((s) => ({
            sceneId: String(s.sceneId),
            narrativeRole: '推进主线冲突',
            storyContribution: `推进${String(s.title || s.sceneId)}阶段冲突与线索积累`,
          })),
        },
        arcs: [
          {
            arcId: 'ARC_MAIN',
            arcType: 'MAIN',
            title: isReverse ? '反推主线观察弧（待核实）' : '旧案追查与当庭揭穿主线',
            protagonistRefs: chars.slice(0, 2).map((c) => String(c.entityRef)),
            goalEvolution: scenes.slice(0, 2).map((s, idx) => ({
              sceneId: String(s.sceneId),
              goal: idx === 0 ? '暗中核查旧案疑点' : '查明真相并公开揭露',
              status: idx === 0 ? 'PURSUING' : 'ACHIEVED',
            })),
            turningEventIds: eventIds.slice(-2),
          },
        ],
        characterProfiles: chars.map((c) => ({
          entityRef: String(c.entityRef),
          sceneScopedIdentityKey: String(c.sceneScopedIdentityKey),
          currentGoal: {
            summary: c.entityKind === 'FORMAL_CHARACTER' ? '围绕核心线索推动真相揭晓或保全自身' : null,
            epistemicStatus: c.entityKind === 'FORMAL_CHARACTER' && !isReverse ? 'FACT' : 'UNKNOWN',
          },
          goalChanges: [],
          coreConflicts: c.entityKind === 'FORMAL_CHARACTER' ? ['公开立场与真实处境之间的撕裂'] : [],
          trueAttitudes: [],
          motives: c.entityKind === 'FORMAL_CHARACTER'
            ? [{ motive: '追查真相或隐藏旧案秘密', epistemicStatus: isReverse ? 'CANDIDATE_INFERENCE' : 'FACT' }]
            : [],
        })),
        unknowns: isReverse
          ? []
          : [
              {
                unknownId: 'UNK_WATCH_MASTERMIND',
                category: 'UNREVEALED_SUSPENSE',
                description: '持有旧式怀表的幕后指使者真实身份尚未揭示',
                missingEvidence: ['审讯中断，缺乏幕后指使者直接身份证据'],
              },
            ],
        ambiguities: [],
      }),
    };
  };
}

/**
 * 确定性离线 S2 情绪曲线导演模型测试桩（严格读取真实 S1 payload 动态生成规范 S2 输出，0 真实模型调用）。
 */
function createDeterministicS2Invoker(opts: {
  engine?: string;
  onCall?: (req: EmotionArcModelRequest) => void;
  overrideDominantTone?: string;
  forceFlatHollow?: boolean;
  injectS3Leakage?: boolean;
  injectUnmotivatedJump?: boolean;
  forgedReverseFact?: boolean;
  fallbackTraceByStage?: (req: EmotionArcModelRequest) => EmotionArcModelRequest extends never ? never : any;
} = {}): EmotionArcModelInvoker {
  const engine = opts.engine ?? 'gemini-4-hydrogen';
  return async (req: EmotionArcModelRequest) => {
    opts.onCall?.(req);
    const payload = req.payload as Record<string, any>;
    const inputKind = String(payload.inputKind ?? 'original_script');
    const isReverse = inputKind === 'reverse_video';

    if (req.stage === 'LOCAL_EMOTION_BEATS') {
      const scenes = (payload.scenes as Array<Record<string, any>>) ?? [];
      const events = (payload.events as Array<Record<string, any>>) ?? [];
      const subtexts = (payload.dialogueSubtexts as Array<Record<string, any>>) ?? [];
      const characters = (payload.characters as Array<Record<string, any>>) ?? [];
      const relEvos = (payload.relationshipEvolution as Array<Record<string, any>>) ?? [];
      const relText = JSON.stringify(relEvos) + JSON.stringify(scenes) + JSON.stringify(subtexts);
      const isEnemyContext = /死敌|背叛|敌对|威胁|复仇/.test(relText) && !/同盟|默契搭档|并肩/.test(relText);
      const isAllyContext = /同盟|默契搭档|并肩/.test(relText);

      const sceneBeats = scenes.map((sc, idx) => {
        const sceneId = String(sc.sceneId);
        const orderIndex = Number(sc.orderIndex ?? idx + 1);
        const scEvents = events.filter((e) => e.sceneId === sceneId);
        const isClimax = scEvents.some((e) => (e.dramaticTags || []).includes('CLIMAX'));
        const isTurning = scEvents.some((e) => (e.dramaticTags || []).includes('TURNING_POINT'));
        const tensionLevel = opts.forceFlatHollow
          ? 50
          : isClimax
            ? 92
            : isTurning
              ? 76
              : Math.min(85, 32 + orderIndex * 7 + (isEnemyContext ? 12 : isAllyContext ? -6 : 0));
        const tensionBand = opts.forceFlatHollow
          ? 'MEDIUM'
          : tensionLevel >= 88
            ? 'PEAK'
            : tensionLevel >= 70
              ? 'HIGH'
              : tensionLevel >= 45
                ? 'MEDIUM'
                : 'LOW';

        return {
          beatId: `BEAT_${sceneId}`,
          sceneId,
          entryEmotion: opts.forceFlatHollow ? '平静' : isEnemyContext ? '高度警觉与敌意' : isAllyContext ? '沉稳信任' : '审慎克制',
          peakEmotion: opts.forceFlatHollow
            ? '平静'
            : isClimax
              ? '积蓄爆发与痛快揭穿'
              : isTurning
                ? '震惊撕裂与紧绷对峙'
                : isEnemyContext
                  ? '冷峻杀意与压迫感'
                  : isAllyContext
                    ? '坚定默契与互信'
                    : '暗流涌动与暗中戒备',
          exitEmotion: opts.forceFlatHollow ? '平静' : isClimax ? '释然余震与未解悬疑' : '悬而未决的压抑张力',
          tensionLevel,
          tensionBand,
          rhythmTempo: isClimax ? 'RAPID_ESCALATION' : isTurning ? 'BREATH_HOLD' : 'SLOW_BURN',
          primaryConflictAxis: opts.injectS3Leakage
            ? '此处采用推近特写与85mm浅景深慢动作强化人物冲突'
            : isEnemyContext
              ? '旧恨未消的敌对试探与生死博弈'
              : isAllyContext
                ? '并肩应对外部风险的默契协作'
                : '表层礼貌克制与底层真相追查之间的暗流博弈',
          dramaticIronyGap: subtexts.some((d) => d.sceneId === sceneId && d.surfaceVsIntentGap)
            ? '观众察觉角色言辞背后的真实戒备与隐瞒'
            : null,
          keyEventIds: scEvents.map((e) => String(e.eventId)),
          featuredEntityRefs: [...new Set(scEvents.flatMap((e) => e.participants || []).map(String))],
          subtextTensionNotes: subtexts
            .filter((d) => d.sceneId === sceneId && d.surfaceVsIntentGap)
            .map((d) => `对白${d.dialogueId}存在明显表里落差，情绪受压制`),
          epistemicStatus: isReverse ? 'CANDIDATE_INFERENCE' : 'FACT',
        };
      });

      const characterPoints: Array<Record<string, unknown>> = [];
      for (const sc of scenes) {
        const sceneId = String(sc.sceneId);
        const orderIndex = Number(sc.orderIndex ?? 1);
        const scEvents = events.filter((e) => e.sceneId === sceneId);
        const scParticipants = new Set<string>(scEvents.flatMap((e) => (e.participants || []).map(String)));
        const scSubtexts = subtexts.filter((d) => d.sceneId === sceneId);
        const hasGapInScene = scSubtexts.some((d) => d.surfaceVsIntentGap === true);

        const activeChars = characters.filter(
          (c) => scParticipants.has(String(c.entityRef)) || characters.length <= 2,
        );
        const chosenChars = activeChars.length > 0 ? activeChars : characters.slice(0, 2);

        chosenChars.forEach((ch, cIdx) => {
          const isClimax = scEvents.some((e) => (e.dramaticTags || []).includes('CLIMAX'));
          const intensity = opts.forceFlatHollow
            ? 45
            : opts.injectUnmotivatedJump
              ? orderIndex === 1
                ? 15
                : 95
              : isClimax
                ? 90
                : Math.min(82, 34 + orderIndex * 8 + cIdx * 5 + (isEnemyContext ? 14 : isAllyContext ? -8 : 0));

          const masked = !opts.forceFlatHollow && (hasGapInScene || isEnemyContext);
          const surfaceEmotion = opts.forceFlatHollow
            ? '平静'
            : isClimax
              ? '坚定冷峻'
              : isEnemyContext
                ? '客套冷笑'
                : isAllyContext
                  ? '坦然笃定'
                  : masked
                    ? '克制微笑'
                    : '冷静专注';
          const underlyingEmotion = opts.forceFlatHollow
            ? '平静'
            : isClimax
              ? '积怨释放与正义决绝'
              : isEnemyContext
                ? '高度戒备与强烈敌意'
                : isAllyContext
                  ? '深度信任与并肩担当'
                  : masked
                    ? '内心翻涌的焦灼与怀疑'
                    : '审慎警惕';

          characterPoints.push({
            pointId: `PT_${sceneId}_${ch.entityRef}_${orderIndex}`,
            entityRef: String(ch.entityRef),
            sceneScopedIdentityKey: String(ch.sceneScopedIdentityKey),
            sceneId,
            eventId: scEvents[0]?.eventId ?? null,
            orderIndex,
            surfaceEmotion,
            underlyingEmotion,
            surfaceMatchesUnderlying: !masked,
            maskingStrategy: opts.forceFlatHollow
              ? 'NONE'
              : isEnemyContext
                ? 'FAKE_CALM'
                : isAllyContext
                  ? 'NONE'
                  : masked
                    ? 'SUPPRESSION'
                    : 'NONE',
            intensity,
            valence: isAllyContext ? 55 : isEnemyContext ? -65 : isClimax ? 25 : -20,
            arousal: Math.min(95, intensity + 4),
            shiftType: orderIndex === 1 ? 'BASELINE' : isClimax ? 'RELEASE' : 'GRADUAL_BUILD',
            motivationSummary: isReverse
              ? '基于可观察动作与节奏的候选情绪推断'
              : `${ch.displayName}在${sc.title}中围绕核心冲突推进情绪层次`,
            epistemicStatus: isReverse && !opts.forgedReverseFact ? 'CANDIDATE_INFERENCE' : 'FACT',
          });
        });
      }

      const dialogueCues = subtexts.map((d) => {
        const isUnverifiedAsr = d.verificationStatus === 'UNVERIFIED_MACHINE_ASR';
        const masked = Boolean(d.surfaceVsIntentGap) || isEnemyContext;
        return {
          cueId: `CUE_${d.dialogueId}`,
          dialogueId: String(d.dialogueId),
          sceneId: d.sceneId ? String(d.sceneId) : null,
          speakerRef: d.speakerRef ? String(d.speakerRef) : null,
          surfaceEmotionTone: isEnemyContext ? '礼貌疏离' : isAllyContext ? '坦诚沉稳' : '克制平稳',
          underlyingEmotionTone: isEnemyContext ? '戒备试探与敌意暗涌' : isAllyContext ? '并肩互信' : masked ? '强压焦灼与试探' : '审慎明确',
          surfaceVsUnderlyingGap: opts.forceFlatHollow ? false : masked,
          intensity: isEnemyContext ? 78 : isAllyContext ? 42 : masked ? 68 : 48,
          restraintLevel: masked ? 'HIGHLY_RESTRAINED' : 'CONTROLLED',
          epistemicStatus: isUnverifiedAsr || isReverse ? 'CANDIDATE_INFERENCE' : 'FACT',
        };
      });

      return {
        engine,
        ...(opts.fallbackTraceByStage ? { fallbackTrace: opts.fallbackTraceByStage(req) } : {}),
        text: JSON.stringify({
          sceneBeats,
          characterPoints,
          dialogueCues,
          localUnknowns: [],
          localAmbiguities: [],
        }),
      };
    }

    // GLOBAL_EMOTION_ARC
    const sceneBeats = (payload.sceneBeats as Array<Record<string, any>>) ?? [];
    const charSeeds = (payload.characters as Array<Record<string, any>>) ?? [];
    const events = (payload.storyEvents as Array<Record<string, any>>) ?? [];
    const twists = (payload.plotTwists as Array<Record<string, any>>) ?? [];
    const protectedDecisions = (payload.protectedUserDecisions as Array<Record<string, any>>) ?? [];

    const sortedBeats = [...sceneBeats].sort((a, b) => Number(a.orderIndex) - Number(b.orderIndex));
    const peakBeat = sortedBeats.reduce(
      (best, cur) => (Number(cur.tensionLevel) > Number(best?.tensionLevel ?? -1) ? cur : best),
      sortedBeats[0],
    );
    const climaxEventId =
      twists[0]?.triggerEventId ||
      peakBeat?.keyEventIds?.[0] ||
      events[Math.max(0, events.length - 2)]?.eventId ||
      events[0]?.eventId ||
      null;
    const climaxSceneId = peakBeat?.sceneId ?? sortedBeats[sortedBeats.length - 1]?.sceneId ?? null;

    const userToneHint = protectedDecisions.find((d) => /基调|风格|tone|style/i.test(String(d.key)));
    const positiveUserTone = userToneHint
      ? String(userToneHint.value).split(/[，,；;。](?:不得|禁止|切忌|不要)/)[0].trim()
      : '';
    const dominantTone =
      opts.overrideDominantTone ??
      (positiveUserTone
        ? `${positiveUserTone}（严格遵循用户确认情绪基调）`
        : isReverse
          ? '待核实反推悬疑张力（候选推断）'
          : '克制悬疑与暗流递进');

    const transitions = [];
    for (let i = 0; i < sortedBeats.length - 1; i++) {
      const fromBeat = sortedBeats[i];
      const toBeat = sortedBeats[i + 1];
      const delta = opts.injectUnmotivatedJump
        ? 80
        : Math.round(Number(toBeat.tensionLevel) - Number(fromBeat.tensionLevel));
      transitions.push({
        transitionId: `TR_${fromBeat.sceneId}_${toBeat.sceneId}`,
        fromSceneId: String(fromBeat.sceneId),
        toSceneId: String(toBeat.sceneId),
        entityRef: 'SCENE_GLOBAL',
        fromEmotion: String(fromBeat.exitEmotion),
        toEmotion: String(toBeat.entryEmotion),
        intensityDelta: delta,
        transitionKind: opts.injectUnmotivatedJump
          ? 'SUDDEN_BREAK_RISK'
          : Math.abs(delta) >= 20
            ? 'MOTIVATED_SHIFT'
            : 'CONTINUOUS_CARRY',
        bridgingEventId: opts.injectUnmotivatedJump ? null : (toBeat.keyEventIds?.[0] ?? null),
        continuityAssessment: opts.injectUnmotivatedJump ? 'UNMOTIVATED_JUMP_RISK' : 'SMOOTH',
        rationale: opts.injectUnmotivatedJump
          ? '缺乏桥接事件的突然跳跃'
          : `由 ${fromBeat.sceneId} 的情绪余波经核心事件自然衔接到 ${toBeat.sceneId}`,
      });
    }

    const turningPoints =
      opts.forceFlatHollow || opts.injectUnmotivatedJump
        ? []
        : [
            {
              turningPointId: 'TP_CLIMAX_01',
              sceneId: climaxSceneId,
              triggerEventId: climaxEventId,
              linkedTwistId: twists[0]?.itemId ?? null,
              kind: twists.length > 0 ? 'TRUTH_REVELATION_SHIFT' : 'ESCALATION',
              affectedEntityRefs: charSeeds.slice(0, 2).map((c) => String(c.entityRef)),
              emotionBefore: '隐忍压抑与试探戒备',
              emotionAfter: '真相揭晓与高压释放',
              intensityDelta: 34,
              onsetType: 'SUDDEN',
              dramaticFunction: '将前序多场积蓄的情绪暗流在关键证据揭晓瞬间推向顶点并完成情感翻转',
            },
          ];

    const audienceEmotionCurve = sortedBeats.map((b, idx) => ({
      nodeId: `AUD_${b.sceneId}`,
      sceneId: String(b.sceneId),
      primaryAudienceEmotion:
        b.sceneId === climaxSceneId ? '屏息震动与痛快释放' : idx === 0 ? '好奇警觉' : '悬念揪心与共情紧绷',
      empathyTargetRefs: charSeeds.slice(0, 1).map((c) => String(c.entityRef)),
      suspenseLevel: Math.min(96, 40 + idx * 8),
      tensionLevel: Number(b.tensionLevel ?? 50),
      catharsisLevel: b.sceneId === climaxSceneId ? 88 : 18,
      informationGapDriver: b.dramaticIronyGap ?? null,
    }));

    return {
      engine,
      ...(opts.fallbackTraceByStage ? { fallbackTrace: opts.fallbackTraceByStage(req) } : {}),
      text: JSON.stringify({
        overallEmotionArc: {
          dominantTone,
          arcPattern: 'MASKED_CONFLICT',
          emotionalPremise: '表层克制隐忍与底层真相执念之间的持续拉扯，最终在关键证据面前完成高张力释放。',
          openingBaselineEmotion: '审慎克制与隐蔽试探',
          climaxSceneId,
          climaxEventId,
          climaxEmotionPeak: '高压真相摊牌与积怨释放',
          closingResidualEmotion: '短暂释然后的深层悬念余震',
          pacingStrategy: '前段慢燃蓄势、中段借误解与威胁拉高窒息张力、高潮集中释放、结尾留白收束。',
        },
        characterArcSummaries: charSeeds.map((c) => ({
          entityRef: String(c.entityRef),
          sceneScopedIdentityKey: String(c.sceneScopedIdentityKey),
          overallTrajectorySummary: `${c.displayName}的情绪沿剧情线索完成从克制防备到关键节点释放的递进弧线`,
          dominantInnerConflict: `${c.displayName}面临表层克制与内在真相诉求/自保压力之间的持续拉扯`,
        })),
        turningPoints,
        transitions,
        audienceEmotionCurve,
        unknowns: [],
        ambiguities: [],
      }),
    };
  };
}

interface TestResult {
  id: string;
  name: string;
  passed: boolean;
  detail: string;
}

async function runTests(): Promise<void> {
  registerBuiltinExecutableSkills();
  const results: TestResult[] = [];

  async function runCase(id: string, name: string, fn: () => Promise<string>): Promise<void> {
    try {
      const detail = await fn();
      results.push({ id, name, passed: true, detail });
      console.log(`  [PASS] ${id} ${name} — ${detail}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ id, name, passed: false, detail: msg });
      console.error(`  [FAIL] ${id} ${name} — ${msg}`);
    }
  }

  console.log('\n=== AIstudio V2 阶段 S2 Emotion Arc Director 离线验收测试（0 真实模型调用） ===\n');

  // ---------------------------------------------------------------------------
  // S2-T01：完整 S1 -> S2 动态 DAG 与 10 节 EmotionArcGraph 独立持久化
  // ---------------------------------------------------------------------------
  await runCase('S2-T01', 'S1 -> S2 动态 DAG、10 节 EmotionArcGraph 与独立持久化', async () => {
    const activeRoot = makeTempDir('t01');
    const ctx = makeProjectCtx(activeRoot, '钟楼旧案', '第1集-完整情绪曲线');

    const s1Stages: string[] = [];
    const s2Stages: string[] = [];

    const out = await DirectorKernel.executeGoal(
      ctx,
      {
        goalType: 'ANALYZE_EMOTION',
        inputType: 'original_script',
        intent: '为《钟楼旧案》8 场完整剧本执行剧情理解并设计全剧情绪曲线与戏剧张力',
      },
      {
        scriptInput: {
          scriptText: SCRIPT_A_8_SCENES,
        },
        modelInvoker: createDeterministicS1Invoker({ onCall: (r) => s1Stages.push(r.stage) }),
        emotionModelInvoker: createDeterministicS2Invoker({ onCall: (r) => s2Stages.push(r.stage) }),
        maxScenesPerChunk: 4,
        maxScenesPerSegment: 4,
      },
    );

    assert.equal(out.finalStatus, 'COMPLETED', `期望 COMPLETED，实际 ${out.finalStatus}`);
    const stepIds = out.plan.steps.map((s) => s.skillId);
    assert.deepEqual(
      stepIds,
      [WHOLE_STORY_UNDERSTANDING_SKILL_ID, EMOTION_ARC_DIRECTOR_SKILL_ID],
      `期望最小 DAG 为 [S1, S2]，实际 ${JSON.stringify(stepIds)}`,
    );

    const s2Output = out.outputs[EMOTION_ARC_DIRECTOR_SKILL_ID] as {
      emotionArcGraph: EmotionArcGraph;
      emotionGraphPath: string;
      latestPath: string;
      pipelineDir: string;
    };
    assert.ok(s2Output?.emotionArcGraph, '应产出 emotionArcGraph');
    const g = s2Output.emotionArcGraph;
    assert.equal(g.schemaVersion, EMOTION_ARC_GRAPH_SCHEMA_VERSION);
    assert.equal(g.SceneEmotionBeats.length, 8, '8 场剧本应全部覆盖 SceneEmotionBeats');
    assert.ok(g.CharacterEmotionArcs.length >= 4, '应覆盖全部 4 位核心角色情绪弧线');
    assert.ok(g.EmotionTurningPoints.length >= 1, '应至少识别 1 个核心情绪拐点');
    assert.equal(g.EmotionTransitions.length, 7, '8 场应有 7 条场间情绪过渡');
    assert.equal(g.AudienceEmotionCurve.length, 8, '应覆盖 8 场观众共情与张力曲线');
    assert.ok(g.DialogueEmotionCues.length > 0, '应提取对白情绪线索');
    assert.ok(
      g.CharacterEmotionArcs.some((a) =>
        a.points.some((p) => p.surfaceMatchesUnderlying === false && p.maskingStrategy !== 'NONE'),
      ),
      '应体现表层情绪与底层情绪落差及掩饰策略',
    );
    assert.equal(g.ValidationResults.passed, true);
    assert.equal(g.ValidationResults.recommendedStatus, 'COMPLETED');
    assert.equal(g.ValidationResults.consistencyChecks.s3BoundaryCleanOk, true);
    assert.equal(g.ValidationResults.semanticCompleteness.passed, true);

    // 独立持久化目录验证（严格隔离于 S1 与 E1-C publish/runs）
    assert.ok(fs.existsSync(s2Output.emotionGraphPath), '版本化快照文件应存在');
    assert.ok(fs.existsSync(s2Output.latestPath), 'latest 指针文件应存在');
    assert.ok(
      s2Output.pipelineDir.includes(path.join('_director_kernel', out.identity!.workId, 'director_pipeline', 'emotion_arc')),
      '持久化路径必须位于 _director_kernel/<workId>/director_pipeline/emotion_arc',
    );
    assert.ok(!s2Output.emotionGraphPath.includes('/publish/'), '严禁写入 E1-C publish 目录');
    const reloaded = loadLatestEmotionArcGraph(activeRoot, out.identity!.workId);
    assert.equal(reloaded?.emotionGraphId, g.emotionGraphId);

    return `DAG=[S1->S2], S1=${s1Stages.length}次, S2=${s2Stages.length}次, 8场/4角色/7过渡, 落盘校验通过`;
  });

  // ---------------------------------------------------------------------------
  // S2-T02：S1 FRESH 工件跳过，最小 1 步 DAG 直接执行 S2
  // ---------------------------------------------------------------------------
  await runCase('S2-T02', 'S1 FRESH 工件跳过并直接复用上游图谱执行 S2', async () => {
    const activeRoot = makeTempDir('t02');
    const ctx = makeProjectCtx(activeRoot, '钟楼旧案', '第1集-复用S1');

    // 第一轮仅跑 S1
    const s1Run = await DirectorKernel.executeGoal(
      ctx,
      {
        goalType: 'UNDERSTAND_STORY',
        inputType: 'original_script',
        intent: '先运行 S1 完整剧情理解',
      },
      {
        scriptInput: { title: '钟楼旧案', rawText: SCRIPT_A_8_SCENES },
        modelInvoker: createDeterministicS1Invoker(),
      },
    );
    assert.equal(s1Run.finalStatus, 'COMPLETED');
    const s1Output = s1Run.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as {
      storyUnderstandingGraph: StoryUnderstandingGraph;
    };

    // 第二轮以 FRESH 工件执行 ANALYZE_EMOTION，验证 S1 0 次调用
    let s1CallsSecondRun = 0;
    let s2CallsSecondRun = 0;
    const s2Run = await DirectorKernel.executeGoal(
      ctx,
      {
        goalType: 'ANALYZE_EMOTION',
        inputType: 'original_script',
        intent: '复用已有 FRESH S1 图谱直接设计情绪曲线',
        existingArtifacts: [
          {
            skillId: WHOLE_STORY_UNDERSTANDING_SKILL_ID,
            capability: 'story.understanding',
            status: 'FRESH',
            hash: s1Run.factsEnvelope!.scopeDigests.WORK,
            output: s1Output,
          },
        ],
      },
      {
        factsEnvelope: s1Run.factsEnvelope,
        modelInvoker: createDeterministicS1Invoker({ onCall: () => { s1CallsSecondRun += 1; } }),
        emotionModelInvoker: createDeterministicS2Invoker({ onCall: () => { s2CallsSecondRun += 1; } }),
      },
    );

    assert.equal(s2Run.finalStatus, 'COMPLETED');
    assert.equal(s1CallsSecondRun, 0, 'S1 处于 FRESH 时应 0 次调用');
    assert.ok(s2CallsSecondRun >= 2, 'S2 应执行局部+全局调用');
    assert.deepEqual(
      s2Run.plan.steps.map((s) => s.skillId),
      [EMOTION_ARC_DIRECTOR_SKILL_ID],
      '最小 DAG 应仅包含 S2',
    );
    assert.ok(
      s2Run.skippedSteps.some((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID),
      'skippedSteps 应记录跳过的 S1',
    );
    return `S1跳过(0次调用), 最小DAG=[S2], S2调用=${s2CallsSecondRun}次`;
  });

  // ---------------------------------------------------------------------------
  // S2-T03：按需规划隔离（UNDERSTAND_STORY 不拉起 S2）
  // ---------------------------------------------------------------------------
  await runCase('S2-T03', 'UNDERSTAND_STORY 按需规划绝不强拉 S2', async () => {
    const activeRoot = makeTempDir('t03');
    const ctx = makeProjectCtx(activeRoot, '按需隔离验证', '仅S1目标');
    let s2Calls = 0;
    const out = await DirectorKernel.executeGoal(
      ctx,
      {
        goalType: 'UNDERSTAND_STORY',
        inputType: 'original_script',
        intent: '仅执行完整剧情理解',
      },
      {
        scriptInput: { title: '按需验证', rawText: SCRIPT_A_8_SCENES },
        modelInvoker: createDeterministicS1Invoker(),
        emotionModelInvoker: createDeterministicS2Invoker({ onCall: () => { s2Calls += 1; } }),
      },
    );
    assert.equal(out.finalStatus, 'COMPLETED');
    assert.deepEqual(out.plan.steps.map((s) => s.skillId), [WHOLE_STORY_UNDERSTANDING_SKILL_ID]);
    assert.equal(s2Calls, 0);
    return 'UNDERSTAND_STORY 仅规划并执行 S1，S2 调用=0';
  });

  // ---------------------------------------------------------------------------
  // S2-T04：上游 S1 NEEDS_REVIEW 严格阻断 S2（调度层 + S2 自身双保险）
  // ---------------------------------------------------------------------------
  await runCase('S2-T04', '上游 S1 NEEDS_REVIEW 阻断 S2（Kernel + S2 双门禁）', async () => {
    const activeRoot = makeTempDir('t04');
    const ctx = makeProjectCtx(activeRoot, '门禁阻断验证', 'S1待复核');

    let s2CallsViaKernel = 0;
    const kernelOut = await DirectorKernel.executeGoal(
      ctx,
      {
        goalType: 'ANALYZE_EMOTION',
        inputType: 'original_script',
        intent: '上游 S1 存在未确认核心歧义时应阻断 S2',
      },
      {
        scriptInput: { title: 'S1歧义阻断', rawText: SCRIPT_A_8_SCENES },
        modelInvoker: createDeterministicS1Invoker({ forceCoreAmbiguity: true }),
        emotionModelInvoker: createDeterministicS2Invoker({ onCall: () => { s2CallsViaKernel += 1; } }),
      },
    );
    assert.equal(kernelOut.finalStatus, 'REVIEW_REQUIRED', 'S1 NEEDS_REVIEW 应使整轮终止于 REVIEW_REQUIRED');
    assert.equal(s2CallsViaKernel, 0, 'Dispatcher 必须阻断 S2，S2 应为 0 次调用');

    // 再验证直接向 S2 传入一个 NEEDS_REVIEW 的 S1 图谱：S2 自身也绝不放行 COMPLETED
    const s1StepOut = (kernelOut.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID)?.result
      .output ?? kernelOut.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID]) as {
      storyUnderstandingGraph: StoryUnderstandingGraph;
    };
    assert.ok(s1StepOut?.storyUnderstandingGraph, '应可从 S1 步骤结果读取 NEEDS_REVIEW 图谱');
    assert.equal(s1StepOut.storyUnderstandingGraph.ValidationResults.recommendedStatus, 'NEEDS_REVIEW');

    let s2ModelCallsDirect = 0;
    const directRes = await emotionArcDirectorManifest().handler({
      taskId: 'direct_gate_check',
      itemId: kernelOut.identity!.workId,
      activeRoot,
      inputs: {
        workIdentity: kernelOut.identity,
        storyUnderstandingGraph: s1StepOut.storyUnderstandingGraph,
        factsEnvelope: kernelOut.factsEnvelope,
        emotionModelInvoker: createDeterministicS2Invoker({ onCall: () => { s2ModelCallsDirect += 1; } }),
      },
      upstream: {},
    });
    assert.equal(directRes.status, 'NEEDS_REVIEW', 'S2 直接入口也必须拒绝绕过 S1 NEEDS_REVIEW');
    assert.equal(s2ModelCallsDirect, 0, 'S2 在门禁拦截前不应调用模型');

    return 'Kernel 阻断 S2(0次调用) + S2 直接入口门禁返回 NEEDS_REVIEW(0次模型调用)';
  });

  // ---------------------------------------------------------------------------
  // S2-T05：纯反推视频输入保护（VI/CC 隔离 + 未核对 ASR + 反推内心非 FACT）
  // ---------------------------------------------------------------------------
  await runCase('S2-T05', '纯反推输入：VI/CC 隔离、未核对 ASR 与反推内心非 FACT 守护', async () => {
    const activeRoot = makeTempDir('t05');
    seedReverseFixture(activeRoot, 'rev_s2_t05');
    const ctx = buildWorkContext({
      mode: 'reverse',
      activeRoot,
      subject: {
        kind: 'reverseItem',
        id: 'rev_s2_t05',
        workDisplayName: '反推片断-情绪隔离验证',
      },
    });

    const out = await DirectorKernel.executeGoal(
      ctx,
      {
        goalType: 'ANALYZE_EMOTION',
        inputType: 'reverse_video',
        intent: '基于纯反推视频证据生成保守情绪曲线',
      },
      {
        reverseInput: { itemId: 'rev_s2_t05' },
        modelInvoker: createDeterministicS1Invoker(),
        emotionModelInvoker: createDeterministicS2Invoker(),
      },
    );

    assert.equal(out.finalStatus, 'COMPLETED', `纯反推保守输出应 COMPLETED，实际 ${out.finalStatus}`);
    const s2Out = out.outputs[EMOTION_ARC_DIRECTOR_SKILL_ID] as { emotionArcGraph: EmotionArcGraph };
    const s1Out = out.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as {
      storyUnderstandingGraph: StoryUnderstandingGraph;
    };
    const g = s2Out.emotionArcGraph;

    // 1) VI / CC 严禁升级为 FORMAL_CHARACTER
    assert.ok(
      g.CharacterEmotionArcs.every((a) => a.entityKind !== 'FORMAL_CHARACTER'),
      '纯反推 VI/CC 绝不可升级为 FORMAL_CHARACTER',
    );
    // 2) 未核对 ASR 对白情绪线索绝不可标为 FACT
    assert.ok(
      g.DialogueEmotionCues.every((c) => c.trace.epistemicStatus !== 'FACT'),
      'UNVERIFIED_MACHINE_ASR 对白情绪线索严禁标为 FACT',
    );
    // 3) 反推人物隐藏内心情绪严禁标为 FACT
    assert.ok(
      g.CharacterEmotionArcs.flatMap((a) => a.points).every((p) => p.trace.epistemicStatus !== 'FACT'),
      '纯反推人物内心情绪严禁标为 FACT',
    );
    assert.equal(g.ValidationResults.consistencyChecks.noVisualAutoPromotionOk, true);
    assert.equal(g.ValidationResults.consistencyChecks.unverifiedAsrNotFactOk, true);
    assert.equal(g.ValidationResults.consistencyChecks.reverseInnerEmotionUncertaintyOk, true);

    // 反向负测：若强行伪造反推内心为 FACT 或将 VI 升级为 FORMAL_CHARACTER，validateEmotionArcGraph 必须报错拦下
    const forgedGraph: EmotionArcGraph = JSON.parse(JSON.stringify(g));
    if (forgedGraph.CharacterEmotionArcs[0]) {
      forgedGraph.CharacterEmotionArcs[0].entityKind = 'FORMAL_CHARACTER';
      if (forgedGraph.CharacterEmotionArcs[0].points[0]) {
        forgedGraph.CharacterEmotionArcs[0].points[0].surfaceMatchesUnderlying = false;
        forgedGraph.CharacterEmotionArcs[0].points[0].trace.epistemicStatus = 'FACT';
      }
    }
    if (forgedGraph.DialogueEmotionCues[0]) {
      forgedGraph.DialogueEmotionCues[0].trace.epistemicStatus = 'FACT';
    }
    const forgedVal = validateEmotionArcGraph(
      forgedGraph,
      s1Out.storyUnderstandingGraph,
      out.factsEnvelope!,
      forgedGraph.EvidenceLineage.stageParseDiagnostics,
    );
    assert.equal(forgedVal.recommendedStatus, 'FAILED');
    assert.equal(forgedVal.consistencyChecks.noVisualAutoPromotionOk, false);
    assert.equal(forgedVal.consistencyChecks.unverifiedAsrNotFactOk, false);
    assert.equal(forgedVal.consistencyChecks.reverseInnerEmotionUncertaintyOk, false);

    return 'VI/CC隔离 + ASR非FACT + 反推内心非FACT 全部通过（且伪造违规100%拦截）';
  });

  // ---------------------------------------------------------------------------
  // S2-T06：跨场同名人物作用域隔离（绝不误合并）
  // ---------------------------------------------------------------------------
  await runCase('S2-T06', '跨场同名人物作用域隔离（张明@SCN_01 vs 张明@SCN_02）', async () => {
    const activeRoot = makeTempDir('t06');
    const ctx = makeProjectCtx(activeRoot, '同名隔离剧', '双张明测试');

    const scriptSameName = [
      '第1场：律师事务所 · 日',
      '张明（冷静审视）：这份合同的签名日期明显不对，我必须追查到底。',
      '第2场：海边旧仓库 · 夜',
      '张明（惶恐颤抖）：我只是个看门保安，别把这批货算在我头上！',
    ].join('\n');

    const out = await DirectorKernel.executeGoal(
      ctx,
      {
        goalType: 'ANALYZE_EMOTION',
        inputType: 'original_script',
        intent: '验证跨场同名人物情绪弧线严格按 S1 sceneScopedIdentityKey 隔离',
      },
      {
        scriptInput: { title: '双张明测试', rawText: scriptSameName },
        modelInvoker: createDeterministicS1Invoker(),
        emotionModelInvoker: createDeterministicS2Invoker(),
      },
    );

    assert.equal(out.finalStatus, 'COMPLETED');
    const s2Out = out.outputs[EMOTION_ARC_DIRECTOR_SKILL_ID] as { emotionArcGraph: EmotionArcGraph };
    const zhangMingArcs = s2Out.emotionArcGraph.CharacterEmotionArcs.filter((a) => a.displayName === '张明');
    assert.equal(zhangMingArcs.length, 2, `期望 2 条独立张明情绪弧线，实际 ${zhangMingArcs.length}`);
    assert.notEqual(
      zhangMingArcs[0].sceneScopedIdentityKey,
      zhangMingArcs[1].sceneScopedIdentityKey,
      '两条同名人物弧线必须持有不同的 sceneScopedIdentityKey',
    );
    assert.equal(s2Out.emotionArcGraph.ValidationResults.consistencyChecks.characterScopeIsolationOk, true);

    return `张明保持 2 条独立弧线（${zhangMingArcs.map((a) => a.sceneScopedIdentityKey).join(' vs ')}）`;
  });

  // ---------------------------------------------------------------------------
  // S2-T07：语境敏感差异化（相同对白，同盟 vs 死敌产出不同情绪与掩饰）
  // ---------------------------------------------------------------------------
  await runCase('S2-T07', '语境敏感性：相同对白在不同人物关系下产出差异化情绪弧线', async () => {
    const rootAlly = makeTempDir('t07-ally');
    const rootEnemy = makeTempDir('t07-enemy');

    const sharedDialogue = [
      '第1场：旧码头仓库 · 夜',
      '陈野：放心，门锁我已经替你关好了。',
      '第2场：码头灯塔 · 凌晨',
      '陈野：明天太阳出来之前，我们谁也别离开这里。',
    ].join('\n');

    const allyScript = ['人物：陈野、沈青', '关系：陈野 -> 沈青：出生入死的并肩同盟与默契搭档', '', sharedDialogue].join('\n');
    const enemyScript = ['人物：陈野、沈青', '关系：陈野 -> 沈青：血海深仇的死敌（互相戒备随时复仇）', '', sharedDialogue].join('\n');

    const ctxAlly = makeProjectCtx(rootAlly, '码头测试', '同盟版');
    const ctxEnemy = makeProjectCtx(rootEnemy, '码头测试', '死敌版');

    const allyOut = await DirectorKernel.executeGoal(
      ctxAlly,
      { goalType: 'ANALYZE_EMOTION', inputType: 'original_script', intent: '同盟版情绪弧线' },
      {
        scriptInput: { title: '同盟版', rawText: allyScript },
        modelInvoker: createDeterministicS1Invoker(),
        emotionModelInvoker: createDeterministicS2Invoker(),
      },
    );
    const enemyOut = await DirectorKernel.executeGoal(
      ctxEnemy,
      { goalType: 'ANALYZE_EMOTION', inputType: 'original_script', intent: '死敌版情绪弧线' },
      {
        scriptInput: { title: '死敌版', rawText: enemyScript },
        modelInvoker: createDeterministicS1Invoker(),
        emotionModelInvoker: createDeterministicS2Invoker(),
      },
    );

    assert.equal(
      allyOut.finalStatus,
      'COMPLETED',
      `T07 ally 期望 COMPLETED，实际 ${allyOut.finalStatus}: ${allyOut.run.steps.map((s) => `${s.skillId}:${s.result.status}:${s.result.reason}`).join(' | ')}`,
    );
    assert.equal(
      enemyOut.finalStatus,
      'COMPLETED',
      `T07 enemy 期望 COMPLETED，实际 ${enemyOut.finalStatus}: ${enemyOut.run.steps.map((s) => `${s.skillId}:${s.result.status}:${s.result.reason}`).join(' | ')}`,
    );

    const allyGraph = (allyOut.outputs[EMOTION_ARC_DIRECTOR_SKILL_ID] as { emotionArcGraph: EmotionArcGraph }).emotionArcGraph;
    const enemyGraph = (enemyOut.outputs[EMOTION_ARC_DIRECTOR_SKILL_ID] as { emotionArcGraph: EmotionArcGraph }).emotionArcGraph;

    const allyChenPoint = allyGraph.CharacterEmotionArcs.find((a) => a.displayName === '陈野')?.points[0];
    const enemyChenPoint = enemyGraph.CharacterEmotionArcs.find((a) => a.displayName === '陈野')?.points[0];
    assert.ok(allyChenPoint && enemyChenPoint, '两个版本都应存在陈野的情绪节点');
    assert.notEqual(allyChenPoint.underlyingEmotion, enemyChenPoint.underlyingEmotion, '底层情绪必须随关系语境变化');
    assert.notEqual(allyChenPoint.maskingStrategy, enemyChenPoint.maskingStrategy, '掩饰策略必须随关系语境变化');
    assert.ok(enemyChenPoint.valence < allyChenPoint.valence, '死敌语境效价应显著低于同盟语境');
    assert.ok(
      enemyGraph.SceneEmotionBeats[0].tensionLevel > allyGraph.SceneEmotionBeats[0].tensionLevel,
      '死敌语境场次张力应高于同盟语境',
    );

    return `同盟(${allyChenPoint.maskingStrategy}, valence=${allyChenPoint.valence}) vs 死敌(${enemyChenPoint.maskingStrategy}, valence=${enemyChenPoint.valence})`;
  });

  // ---------------------------------------------------------------------------
  // S2-T08：局部增量修改与分片缓存复用（v1 -> v2）
  // ---------------------------------------------------------------------------
  await runCase('S2-T08', '局部增量修改仅重算受影响场次分片，未改动分片命中缓存且版本 v1->v2', async () => {
    const activeRoot = makeTempDir('t08');
    const ctx = makeProjectCtx(activeRoot, '增量缓存剧', '第1集-局部修改');

    const scriptV1 = [
      '人物：林晚、顾沉',
      '关系：林晚 -> 顾沉：旧案搭档',
      '',
      '第1场：档案室 · 日',
      '林晚（平静）：先查第一份借阅单。',
      '',
      '第2场：走廊 · 暮',
      '顾沉（严肃）：走廊监控昨晚被人剪断了。',
    ].join('\n');

    const scriptV2 = [
      '人物：林晚、顾沉',
      '关系：林晚 -> 顾沉：旧案搭档',
      '',
      '第1场：档案室 · 日',
      '林晚（平静）：先查第一份借阅单。',
      '',
      '第2场：走廊 · 暮',
      '顾沉（骤然震惊，压低声音）：不仅监控被剪断，档案柜里的原始笔录也被替换成了伪造件！',
    ].join('\n');

    const v1Out = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'ANALYZE_EMOTION', inputType: 'original_script', intent: '首轮全量情绪分析' },
      {
        scriptInput: { title: '增量测试v1', rawText: scriptV1 },
        modelInvoker: createDeterministicS1Invoker(),
        emotionModelInvoker: createDeterministicS2Invoker(),
        maxScenesPerChunk: 1,
        maxScenesPerSegment: 1,
      },
    );
    assert.equal(v1Out.finalStatus, 'COMPLETED');
    const v1S2 = v1Out.outputs[EMOTION_ARC_DIRECTOR_SKILL_ID] as {
      emotionArcGraph: EmotionArcGraph;
      statusSummary: { emotionGraphVersion: number; freshSegmentsComputed: number; reusedCachedSegments: number };
    };
    assert.equal(v1S2.statusSummary.emotionGraphVersion, 1);
    assert.equal(v1S2.statusSummary.freshSegmentsComputed, 2);

    // 第 2 轮仅修改第 2 场：第 1 场分片应命中缓存（0 次 LOCAL_EMOTION_BEATS 模型调用）
    const recomputedLocalSceneIds: string[] = [];
    const v2Out = await DirectorKernel.executeGoal(
      ctx,
      {
        goalType: 'ANALYZE_EMOTION',
        inputType: 'original_script',
        intent: '仅修改第2场后的局部情绪重算',
        affectedScopes: ['SCN_02'],
      },
      {
        scriptInput: { title: '增量测试v2', rawText: scriptV2 },
        previousEnvelope: v1Out.factsEnvelope,
        modelInvoker: createDeterministicS1Invoker(),
        emotionModelInvoker: createDeterministicS2Invoker({
          onCall: (req) => {
            if (req.stage === 'LOCAL_EMOTION_BEATS' && req.sceneIds) {
              recomputedLocalSceneIds.push(...req.sceneIds);
            }
          },
        }),
        maxScenesPerChunk: 1,
        maxScenesPerSegment: 1,
      },
    );

    assert.equal(v2Out.finalStatus, 'COMPLETED');
    const v2S2 = v2Out.outputs[EMOTION_ARC_DIRECTOR_SKILL_ID] as {
      emotionArcGraph: EmotionArcGraph;
      statusSummary: { emotionGraphVersion: number; freshSegmentsComputed: number; reusedCachedSegments: number };
    };
    assert.equal(v2S2.statusSummary.emotionGraphVersion, 2, '版本应递增为 v2');
    assert.equal(v2S2.statusSummary.reusedCachedSegments, 1, '未改动 SCN_01 分片应复用缓存');
    assert.equal(v2S2.statusSummary.freshSegmentsComputed, 1, '应仅重算 1 个受影响分片');
    assert.deepEqual(recomputedLocalSceneIds, ['SCN_02'], 'Layer 2 仅应调用 SCN_02，不得重算 SCN_01');

    return `v1->v2 递增成功，复用分片=${v2S2.statusSummary.reusedCachedSegments}，重算分片=[${recomputedLocalSceneIds.join(',')}]`;
  });

  // ---------------------------------------------------------------------------
  // S2-T09：P1/P2 用户确认保护与冲突阻断下游 S3
  // ---------------------------------------------------------------------------
  await runCase('S2-T09', 'P1/P2 用户确认情绪基调保护与冲突阻断下游 S3', async () => {
    const activeRoot = makeTempDir('t09');
    const ctx = makeProjectCtx(activeRoot, '用户意图保护剧', '基调锁定');

    // 写入一条 P2 用户确认：全剧情绪基调锁定为“克制悬疑”，禁止改为搞笑喜剧
    const ledger = DirectorKernel.getConfirmationLedger(ctx);
    const conf = ledger.confirm({
      key: 'overall_emotion_tone',
      category: 'style_preference',
      scope: { level: 'work', scopeId: 'WORK' },
      authorityLevel: 'P2_USER_CONFIRMATION',
      value: '克制悬疑，不得改为搞笑喜剧',
      changeReason: '导演确认全剧维持克制悬疑基调',
    });

    // 场景 A：模型遵循用户确认 → 正常通过并继承确认 ID
    const okOut = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'ANALYZE_EMOTION', inputType: 'original_script', intent: '遵循用户基调确认生成情绪曲线' },
      {
        scriptInput: { title: '基调保护-正常', rawText: SCRIPT_A_8_SCENES },
        modelInvoker: createDeterministicS1Invoker(),
        emotionModelInvoker: createDeterministicS2Invoker(),
      },
    );
    assert.equal(okOut.finalStatus, 'COMPLETED');
    const okGraph = (okOut.outputs[EMOTION_ARC_DIRECTOR_SKILL_ID] as { emotionArcGraph: EmotionArcGraph }).emotionArcGraph;
    assert.ok(okGraph.EvidenceLineage.activeConfirmationIds.includes(conf.recordId));
    assert.equal(okGraph.UnknownsAndAmbiguities.conflicts.length, 0);

    // 场景 B：模型违背 P2 确认输出“轻松搞笑喜剧”，同时挂接下游 S3 测试桩，必须 NEEDS_REVIEW 且 S3=0 次调用
    let s3StubCalls = 0;
    const s3StubManifest: SkillManifest = {
      skillId: 'executable:test-s3-performance-stub',
      name: 'S3 表演调度测试桩',
      version: '0.1.0',
      zone: 'executable',
      domain: 'director-performance',
      responsibility: '测试 S2 NEEDS_REVIEW 阻断下游 S3',
      tags: ['test-s3'],
      capabilities: ['director.performance_design'],
      applicableConditions: [],
      executionMethod: ['stub'],
      evidenceRequirements: [],
      inputs: {},
      outputs: {},
      dependsOn: [EMOTION_ARC_DIRECTOR_SKILL_ID],
      status: 'active',
      enabled: true,
      source: { kind: 'builtin', ref: 'test-stub' },
      failurePolicy: { onFailure: 'FAILED', onInsufficientEvidence: 'INSUFFICIENT_EVIDENCE', onNeedsReview: 'NEEDS_REVIEW', maxRetries: 0, allowSkipOnFailure: false },
      handler: async () => {
        s3StubCalls += 1;
        return succeedResult(s3StubManifest, { output: { ok: true }, reason: 'stub' });
      },
    };
    const customRegistry = new SkillRegistry([
      wholeStoryUnderstandingManifest(),
      emotionArcDirectorManifest(),
      s3StubManifest,
    ]);

    const conflictOut = await DirectorKernel.executeGoal(
      ctx,
      {
        goalType: 'UPDATE_CHARACTER_RELATION',
        inputType: 'original_script',
        intent: '验证 S2 触犯 P2 确认基调时阻断下游 S3',
      },
      {
        registry: customRegistry,
        scriptInput: { title: '基调保护-冲突', rawText: SCRIPT_A_8_SCENES },
        modelInvoker: createDeterministicS1Invoker(),
        emotionModelInvoker: createDeterministicS2Invoker({ overrideDominantTone: '轻松搞笑喜剧风' }),
        forceGlobalReeval: true,
      },
    );

    assert.equal(conflictOut.finalStatus, 'REVIEW_REQUIRED', '触犯 P2 用户基调必须输出 REVIEW_REQUIRED');
    assert.equal(s3StubCalls, 0, 'S2 NEEDS_REVIEW 必须阻断下游 S3（0 次调用）');
    const conflictGraph = (conflictOut.outputs[EMOTION_ARC_DIRECTOR_SKILL_ID] as { emotionArcGraph: EmotionArcGraph })
      .emotionArcGraph;
    assert.ok(conflictGraph.UnknownsAndAmbiguities.conflicts.length >= 1, '应记录用户确认冲突项');
    assert.equal(conflictGraph.UnknownsAndAmbiguities.conflicts[0].retainedAuthority, 'P2_USER_CONFIRMATION');

    return `正常路径继承确认 ${conf.recordId}；冲突路径记录 ${conflictGraph.UnknownsAndAmbiguities.conflicts.length} 条冲突并阻断下游 S3(0次调用)`;
  });

  // ---------------------------------------------------------------------------
  // S2-T10：反空洞检验 + S3/S5 越界拦截 + 无事件剧烈断层检测
  // ---------------------------------------------------------------------------
  await runCase('S2-T10', 'Layer 4 反空洞、S3/S5 越界表述与无事件剧烈断层拦截', async () => {
    // 1) 扁平空洞模型输出
    const rootFlat = makeTempDir('t10-flat');
    const ctxFlat = makeProjectCtx(rootFlat, '质检剧', '扁平空洞');
    const flatOut = await DirectorKernel.executeGoal(
      ctxFlat,
      { goalType: 'ANALYZE_EMOTION', inputType: 'original_script', intent: '验证扁平空洞拦截' },
      {
        scriptInput: { title: '扁平测试', rawText: SCRIPT_A_8_SCENES },
        modelInvoker: createDeterministicS1Invoker(),
        emotionModelInvoker: createDeterministicS2Invoker({ forceFlatHollow: true }),
      },
    );
    assert.notEqual(flatOut.finalStatus, 'COMPLETED', '扁平空洞输出绝不可返回 COMPLETED');
    const flatGraph = (flatOut.outputs[EMOTION_ARC_DIRECTOR_SKILL_ID] as { emotionArcGraph: EmotionArcGraph }).emotionArcGraph;
    assert.equal(flatGraph.ValidationResults.semanticCompleteness.passed, false);
    assert.equal(flatGraph.ValidationResults.semanticCompleteness.checks.sceneBeatsNotFlatOk, false);

    // 2) S3 机位/景别/焦段越界表述
    const rootS3 = makeTempDir('t10-s3leak');
    const ctxS3 = makeProjectCtx(rootS3, '质检剧', 'S3越界');
    const leakOut = await DirectorKernel.executeGoal(
      ctxS3,
      { goalType: 'ANALYZE_EMOTION', inputType: 'original_script', intent: '验证 S3/S5 越界拦截' },
      {
        scriptInput: { title: '越界测试', rawText: SCRIPT_A_8_SCENES },
        modelInvoker: createDeterministicS1Invoker(),
        emotionModelInvoker: createDeterministicS2Invoker({ injectS3Leakage: true }),
      },
    );
    assert.equal(leakOut.finalStatus, 'NEEDS_REVIEW', 'S3 越界输出应拦在 NEEDS_REVIEW');
    const leakGraph = (leakOut.outputs[EMOTION_ARC_DIRECTOR_SKILL_ID] as { emotionArcGraph: EmotionArcGraph }).emotionArcGraph;
    assert.equal(leakGraph.ValidationResults.consistencyChecks.s3BoundaryCleanOk, false);

    // 3) 无事件支撑的剧烈断层（|delta| >= 65 且无 bridgingEventId）
    const rootJump = makeTempDir('t10-jump');
    const ctxJump = makeProjectCtx(rootJump, '质检剧', '情绪断层');
    const jumpOut = await DirectorKernel.executeGoal(
      ctxJump,
      { goalType: 'ANALYZE_EMOTION', inputType: 'original_script', intent: '验证无支撑剧烈断层拦截' },
      {
        scriptInput: { title: '断层测试', rawText: SCRIPT_A_8_SCENES },
        modelInvoker: createDeterministicS1Invoker(),
        emotionModelInvoker: createDeterministicS2Invoker({ injectUnmotivatedJump: true }),
      },
    );
    assert.equal(jumpOut.finalStatus, 'NEEDS_REVIEW', '无事件支撑断层应触发 NEEDS_REVIEW');
    const jumpGraph = (jumpOut.outputs[EMOTION_ARC_DIRECTOR_SKILL_ID] as { emotionArcGraph: EmotionArcGraph }).emotionArcGraph;
    assert.equal(jumpGraph.ValidationResults.consistencyChecks.curveContinuityOk, false);

    return `扁平(${flatOut.finalStatus}) + S3越界(${leakOut.finalStatus}) + 无支撑断层(${jumpOut.finalStatus}) 全部成功拦截`;
  });

  // ---------------------------------------------------------------------------
  // S2-T11：真实 A3-R4 fallbackTrace 端到端透传（defaultEmotionArcModelInvoker → callStudioTextAI）
  // ---------------------------------------------------------------------------
  await runCase('S2-T11', '真实 A3-R4 fallbackTrace 端到端透传（429/503 降级 + UNAVAILABLE 诚实降级）', async () => {
    const activeRoot = createTempGeminiRoot('t11', 'gemini-4-hydrogen');
    const ctx = makeProjectCtx(activeRoot, '降级观测剧', 'R4透传验证');

    // 先离线生成就绪的 S1 图谱
    const s1Run = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', inputType: 'original_script', intent: '预生成 S1' },
      {
        scriptInput: { title: 'R4透传', rawText: SCRIPT_A_8_SCENES },
        modelInvoker: createDeterministicS1Invoker(),
      },
    );
    assert.equal(s1Run.finalStatus, 'COMPLETED');
    const s1Out = s1Run.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as {
      storyUnderstandingGraph: StoryUnderstandingGraph;
    };

    // 通过真实 defaultEmotionArcModelInvoker -> callStudioTextAI -> generateGeminiContentWithResilience 跑 S2
    // 局部阶段主模型 429 降级至 gemini-2.5-flash；全局阶段主模型 503 降级至 gemini-2.5-flash
    const helperInvoker = createDeterministicS2Invoker({ engine: 'gemini-2.5-flash' });
    let transportStageCalls = 0;

    const s2Run = await withStubTransport(
      async ({ model, contents }) => {
        const promptText = String(contents);
        const isGlobal = promptText.includes('全局情绪曲线');
        if (model === 'gemini-4-hydrogen') {
          if (isGlobal) {
            throw makeApiError('Service temporarily unavailable for project?key=AIzaSySecretTestKey1234567890', {
              status: 503,
            });
          }
          throw makeApiError('Resource exhausted: quota rate limit reached', { status: 429 });
        }
        transportStageCalls += 1;
        // 解析 prompt 中的 JSON payload 交给确定性生成器输出真实规范 JSON
        const jsonStart = promptText.indexOf('{');
        const parsedPayload = JSON.parse(promptText.slice(jsonStart)) as Record<string, unknown>;
        const fakeResp = await helperInvoker({
          stage: isGlobal ? 'GLOBAL_EMOTION_ARC' : 'LOCAL_EMOTION_BEATS',
          activeRoot,
          workId: s1Run.identity!.workId,
          systemInstruction: '',
          prompt: promptText,
          jsonMode: true,
          payload: parsedPayload,
        });
        return { text: fakeResp.text };
      },
      () =>
        DirectorKernel.executeGoal(
          ctx,
          {
            goalType: 'ANALYZE_EMOTION',
            inputType: 'original_script',
            intent: '验证真实 defaultEmotionArcModelInvoker 透传 A3-R4 fallbackTrace',
            existingArtifacts: [
              {
                skillId: WHOLE_STORY_UNDERSTANDING_SKILL_ID,
                capability: 'story.understanding',
                status: 'FRESH',
                hash: s1Run.factsEnvelope!.scopeDigests.WORK,
                output: s1Out,
              },
            ],
          },
          {
            factsEnvelope: s1Run.factsEnvelope,
            emotionModelInvoker: defaultEmotionArcModelInvoker,
            maxScenesPerSegment: 8,
          },
        ),
    );

    assert.ok(transportStageCalls >= 2, '应真实穿过底层 Gemini transport（局部+全局）');
    const g = (s2Run.outputs[EMOTION_ARC_DIRECTOR_SKILL_ID] as { emotionArcGraph: EmotionArcGraph }).emotionArcGraph;
    const telemetry = g.EvidenceLineage.modelExecutionTelemetry;
    assert.equal(telemetry.degradedFromPrimaryModel, true);
    assert.equal(telemetry.highWeightStageDegraded, true);
    assert.equal(telemetry.telemetryAvailability, 'AVAILABLE');
    assert.equal(telemetry.stageExecutions.length, 2, '应独立记录局部与全局 2 个阶段的 fallbackTrace');

    const localStage = telemetry.stageExecutions[0];
    const globalStage = telemetry.stageExecutions[1];
    assert.equal(localStage.fallbackTrace?.primaryModel, 'gemini-4-hydrogen');
    assert.equal(localStage.fallbackTrace?.usedModel, 'gemini-2.5-flash');
    assert.equal(localStage.fallbackTrace?.attempts[0]?.errorCategory, 'RATE_LIMITED');
    assert.equal(localStage.fallbackTrace?.attempts[0]?.statusCode, 429);

    assert.equal(globalStage.fallbackTrace?.attempts[0]?.errorCategory, 'SERVICE_UNAVAILABLE');
    assert.equal(globalStage.fallbackTrace?.attempts[0]?.statusCode, 503);
    // 确认敏感 key 已脱敏
    assert.ok(!JSON.stringify(globalStage.fallbackTrace).includes('AIzaSySecretTestKey1234567890'), 'API key 必须被脱敏');
    assert.ok(
      g.ValidationResults.checks.some((c) => c.code === 'MODEL_DEGRADATION_HIGH_WEIGHT_WARNING'),
      '高权重降级应保留 MODEL_DEGRADATION_HIGH_WEIGHT_WARNING 质量告警',
    );

    // 再验证未携带 fallbackTrace 时诚实标记 UNAVAILABLE
    const rootNoTrace = makeTempDir('t11-notrace');
    const ctxNoTrace = makeProjectCtx(rootNoTrace, '无Trace验证', '轻模型无Trace');
    const noTraceOut = await DirectorKernel.executeGoal(
      ctxNoTrace,
      { goalType: 'ANALYZE_EMOTION', inputType: 'original_script', intent: '验证缺失 fallbackTrace 诚实标为 UNAVAILABLE' },
      {
        scriptInput: { scriptText: SCRIPT_A_8_SCENES },
        modelInvoker: createDeterministicS1Invoker(),
        emotionModelInvoker: createDeterministicS2Invoker({ engine: 'gemini-2.5-flash' }),
      },
    );
    const noTraceGraph = (noTraceOut.outputs[EMOTION_ARC_DIRECTOR_SKILL_ID] as { emotionArcGraph: EmotionArcGraph })
      .emotionArcGraph;
    assert.equal(noTraceGraph.EvidenceLineage.modelExecutionTelemetry.telemetryAvailability, 'UNAVAILABLE');
    assert.equal(noTraceGraph.EvidenceLineage.modelExecutionTelemetry.degradedFromPrimaryModel, true);

    return '局部429/全局503 fallbackTrace 完整透传且脱敏；无 trace 时诚实标为 UNAVAILABLE';
  });

  // ---------------------------------------------------------------------------
  // S2-T12：失败诚实性、全局注册发现、默认 8 步反推链隔离与 K-02 红线检查
  // ---------------------------------------------------------------------------
  await runCase('S2-T12', '失败诚实性 + 注册发现 + 默认 8 步反推链不含 S2 + K-02 红线', async () => {
    const activeRoot = makeTempDir('t12');

    // 1) 缺失上游 S1 图谱 → INSUFFICIENT_EVIDENCE
    const missingS1Res = await emotionArcDirectorManifest().handler({
      taskId: 't12_missing_s1',
      itemId: 'nonexistent_work_s2',
      activeRoot,
      inputs: {},
      upstream: {},
    });
    assert.equal(missingS1Res.status, 'INSUFFICIENT_EVIDENCE');

    // 2) 非法 JSON 返回 → FAILED（MODEL_INVALID_JSON）
    const ctxBad = makeProjectCtx(activeRoot, '失败诚实性', '坏JSON');
    const badJsonOut = await DirectorKernel.executeGoal(
      ctxBad,
      { goalType: 'ANALYZE_EMOTION', inputType: 'original_script', intent: '验证非法 JSON 诚实失败' },
      {
        scriptInput: { scriptText: SCRIPT_A_8_SCENES },
        modelInvoker: createDeterministicS1Invoker(),
        emotionModelInvoker: async () => ({ engine: 'gemini-4-hydrogen', text: 'NOT_VALID_JSON_AT_ALL' }),
        maxRetriesPerStep: 0,
      },
    );
    assert.equal(badJsonOut.finalStatus, 'FAILED');
    const s2Step = badJsonOut.run.steps.find((s) => s.skillId === EMOTION_ARC_DIRECTOR_SKILL_ID);
    assert.equal(s2Step?.result.error?.code, 'MODEL_INVALID_JSON');

    // 3) 全局 buildRegistry() 发现 S2
    const globalReg = buildRegistry(activeRoot);
    const s2Manifest = globalReg.get(EMOTION_ARC_DIRECTOR_SKILL_ID);
    assert.ok(s2Manifest, 'buildRegistry() 必须自动注册发现 executable:emotion-arc-director');
    assert.ok(s2Manifest.capabilities?.includes('story.emotion_arc'));
    assert.deepEqual(s2Manifest.dependsOn, [WHOLE_STORY_UNDERSTANDING_SKILL_ID]);

    // 4) 默认 8 步反推链严禁包含 S2（且仍保持 8 步）
    const reversePlan = planTask(globalReg, {
      taskId: 't12_reverse_compat',
      itemId: 'rev_compat_item',
      taskType: 'reverse_full_analysis',
      intent: '默认反推全链兼容性检查',
      constraints: ['reverse-analysis', 'reverse-full-analysis'],
      inputs: { activeRoot },
    });
    assert.equal(reversePlan.steps.length, 8, `默认反推链必须保持 8 步，实际 ${reversePlan.steps.length}`);
    assert.ok(
      !reversePlan.steps.some((s) => s.skillId === EMOTION_ARC_DIRECTOR_SKILL_ID),
      '默认 8 步反推链严禁包含 S2',
    );
    assert.ok(
      !reversePlan.steps.some((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID),
      '默认 8 步反推链严禁包含 S1',
    );

    // 5) K-02 红线：server/director/kernel.ts 必须 0 处直接 import ./skills/
    const kernelSource = fs.readFileSync(path.resolve(process.cwd(), 'server/director/kernel.ts'), 'utf8');
    assert.ok(!/from\s+['"]\.\/skills\//.test(kernelSource), 'K-02 违规：kernel.ts 不得直接 import ./skills/');

    // 6) 确认独立的 S2 持久化目录与 S1 目录分离
    const s2Dir = resolveEmotionArcPipelineDir(activeRoot, 'demo_work');
    assert.ok(s2Dir.endsWith(path.join('director_pipeline', 'emotion_arc')));

    return '缺失S1=INSUFFICIENT_EVIDENCE, 坏JSON=FAILED, 注册发现OK, 默认8步反推链隔离OK, K-02=0 import';
  });

  // 清理全部临时目录
  for (const dir of createdTempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const passedCount = results.filter((r) => r.passed).length;
  console.log(`\n=== 阶段 S2 验收结果：${passedCount}/${results.length} PASS ===\n`);
  if (passedCount !== results.length) {
    process.exitCode = 1;
  }
}

runTests().catch((err) => {
  console.error('S2 验收测试未捕获异常：', err);
  for (const dir of createdTempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
  process.exitCode = 1;
});
