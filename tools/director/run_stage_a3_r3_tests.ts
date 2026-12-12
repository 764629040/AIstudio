/**
 * AIstudio V2 阶段 A3-R3：三项 P1 缺陷定向收口离线验收测试（0 次真实模型调用）。
 *
 * 覆盖：
 * - NEW-P1-1：模型降级观测（degradedFromPrimaryModel / modelDegradation）与高权重阶段降级质量门禁
 * - NEW-P1-2：unknowns 与 CORE ambiguities 严格分类（合法悬念/伏笔/未知动机允许 COMPLETED；互斥关键身份与 P2 冲突仍阻断）
 * - NEW-P1-3A：反推 CAUSES 降级为 BEFORE 后零残留因果断言、非 FACT 标识及完整前后审计记录
 * - NEW-P1-3B：反推全局叙事字段（mainPlotline/logline/dramaticStructure/storyOverview 等）六类越界检测与合理总结防误杀
 * - 复用 A3-R 与 A3-R2 原始未篡改 Gemini Fixture，所有临时落盘均隔离于 os.tmpdir()
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DirectorKernel,
  ProjectFactsAdapter,
  ReverseFactsAdapter,
  SkillRegistry,
  WHOLE_STORY_UNDERSTANDING_SKILL_ID,
  buildWorkContext,
  succeedResult,
  validateStoryUnderstandingGraph,
  wholeStoryUnderstandingManifest,
  type SkillManifest,
  type StoryUnderstandingGraph,
  type WholeStoryModelInvoker,
} from '../../server/director/index.ts';
import { createReverseStorageAdapter } from '../../server/reverse-storage.ts';

const A3R_FIXTURE_ROOT = path.resolve(process.cwd(), 'tools/director/fixtures/a3r_raw');
const A3R2_FIXTURE_ROOT = path.resolve(process.cwd(), 'tools/director/fixtures/a3r2_raw');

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

function createFixtureReplayInvoker(
  baseRoot: string,
  runDirName: string,
  overrideEngine?: string,
): WholeStoryModelInvoker {
  const dir = path.join(baseRoot, runDirName);
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as {
      stage: string;
      engine: string;
      rawText: string;
    });

  let idx = 0;
  return async (req) => {
    const rec = files[idx];
    assert.ok(rec, `Fixture ${runDirName} 缺少第 ${idx + 1} 条记录 (${req.stage})`);
    assert.equal(rec.stage, req.stage, `Fixture ${runDirName} 阶段不匹配`);
    idx += 1;
    return {
      text: rec.rawText,
      engine: overrideEngine ?? `${rec.engine} [fixture-replay]`,
    };
  };
}

function seedReverseMaterialB(root: string, itemId: string): void {
  const itemDir = createReverseStorageAdapter(root).getItemDir(itemId);
  const runDir = path.join(itemDir, 'skills', 'run_a3r_reverse_v1');
  for (const sub of ['shot-boundary', 'scene-segmentation', 'dialogue-context', 'story-beats', 'character-continuity']) {
    fs.mkdirSync(path.join(runDir, sub), { recursive: true });
  }
  const files: Record<string, unknown> = {
    'analysis.json': { probe: { duration: 24.0, fps: 24, hasAudio: true }, shots: [] },
    'skills/run_a3r_reverse_v1/run_manifest.json': { runId: 'run_a3r_reverse_v1', itemId },
    'skills/_latest_skill_run.json': { runManifestPath: path.join(runDir, 'run_manifest.json') },
    'skills/run_a3r_reverse_v1/shot-boundary/structure.json': {
      durationSec: 24.0,
      fps: 24,
      hasAudio: true,
      shots: [
        { shotId: 'S01', shotIndex: 1, sceneId: 'SCN_01', startSec: 0.0, endSec: 7.5, durationSec: 7.5 },
        { shotId: 'S02', shotIndex: 2, sceneId: 'SCN_02', startSec: 7.5, endSec: 13.0, durationSec: 5.5 },
        { shotId: 'S03', shotIndex: 3, sceneId: 'SCN_02', startSec: 13.0, endSec: 17.5, durationSec: 4.5 },
        { shotId: 'S04', shotIndex: 4, sceneId: 'SCN_03', startSec: 17.5, endSec: 24.0, durationSec: 6.5 },
      ],
    },
    'skills/run_a3r_reverse_v1/scene-segmentation/scenes.json': {
      scenes: [
        { sceneId: 'SCN_01', title: '巷口路灯下', location: '昏暗巷口', timeOfDay: '夜', startSec: 0.0, endSec: 7.5, shotIds: ['S01'] },
        { sceneId: 'SCN_02', title: '废弃仓库内部', location: '仓库铁桌旁', timeOfDay: '夜', startSec: 7.5, endSec: 17.5, shotIds: ['S02', 'S03'] },
        { sceneId: 'SCN_03', title: '仓库铁门入口', location: '仓库门口', timeOfDay: '夜', startSec: 17.5, endSec: 24.0, shotIds: ['S04'] },
      ],
    },
    'skills/run_a3r_reverse_v1/dialogue-context/dialogue_context.json': {
      hasAudio: true,
      asrEngine: 'sensevoice-local',
      dialogues: [
        {
          dialogueId: 'DLG_REV_01',
          linkedSceneId: 'SCN_01',
          linkedShotIds: ['S01'],
          speakerStatus: 'UNCONFIRMED',
          text: '箱子已经换掉了，别让人看到',
          startSec: 1.8,
          endSec: 5.2,
          confidence: 0.69,
        },
        {
          dialogueId: 'DLG_REV_02',
          linkedSceneId: 'SCN_03',
          linkedShotIds: ['S04'],
          speakerStatus: 'UNCONFIRMED',
          humanVerified: true,
          verificationStatus: 'HUMAN_VERIFIED',
          text: '门锁怎么是开的',
          startSec: 19.2,
          endSec: 21.6,
          confidence: 0.94,
        },
      ],
    },
    'skills/run_a3r_reverse_v1/story-beats/story_beats.json': {
      events: [
        { eventId: 'EV_REV_01', sceneId: 'SCN_01', shotIds: ['S01'], description: '一名穿灰色风衣的背影在昏暗巷口举着手机低声说话' },
        { eventId: 'EV_REV_02', sceneId: 'SCN_02', shotIds: ['S02', 'S03'], description: '仓库铁桌上放着一只黑色手提箱，随后墙角闪过一道人影快速离开（该场无对白）' },
        { eventId: 'EV_REV_03', sceneId: 'SCN_03', shotIds: ['S04'], description: '一名穿深蓝夹克的身影推开仓库铁门，停步盯住已松开的门锁' },
      ],
    },
    'skills/run_a3r_reverse_v1/character-continuity/character_continuity.json': {
      instances: [
        { visualInstanceId: 'VI_01', shotId: 'S01', sceneId: 'SCN_01', timestampSec: 2.0, visibilityStatus: 'BACK_VIEW_ONLY' },
        { visualInstanceId: 'VI_02', shotId: 'S03', sceneId: 'SCN_02', timestampSec: 14.5, visibilityStatus: 'SILHOUETTE_ONLY' },
        { visualInstanceId: 'VI_03', shotId: 'S04', sceneId: 'SCN_03', timestampSec: 19.0, visibilityStatus: 'SIDE_PROFILE' },
      ],
      candidates: [{ candidateId: 'CC_01', visualInstanceIds: ['VI_01', 'VI_02'], confidence: 0.61 }],
    },
  };
  for (const [rel, data] of Object.entries(files)) {
    const abs = path.join(itemDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, JSON.stringify(data, null, 2), 'utf8');
  }
}

function makeDownstreamS2Stub(counter: { executed: number }): SkillManifest {
  const manifest: SkillManifest = {
    skillId: 'executable:a3r3-s2-downstream-stub',
    name: 'S2 下游门禁测试桩',
    version: '1.0.0',
    zone: 'executable',
    responsibility: '验证 S1 NEEDS_REVIEW 时下游 S2 零执行',
    tags: ['a3r3-s2-stub'],
    capabilities: ['story.emotion_arc'],
    inputs: {},
    outputs: { ok: { type: 'boolean', required: true, description: 'ok' } },
    dependsOn: [WHOLE_STORY_UNDERSTANDING_SKILL_ID],
    status: 'active',
    enabled: true,
    source: { kind: 'builtin', ref: 'a3r3_test' },
    handler: async () => {
      counter.executed += 1;
      return succeedResult(manifest, {
        output: { ok: true },
        evidence: ['stub'],
        confidence: 1,
        reason: 'stub executed',
      });
    },
  };
  return manifest;
}

function createCleanScriptInvoker(opts: {
  engine?: string;
  ambiguities?: Array<{ ambiguityId?: string; severity: 'CORE' | 'SECONDARY'; question: string; reason: string }>;
}): WholeStoryModelInvoker {
  return async (req) => {
    const p = req.payload as Record<string, unknown>;
    const entities = (p.scopedEntities as Array<{ entityRef: string; displayName: string; sceneScopedIdentityKey: string }>) || [];
    const engine = opts.engine ?? 'Gemini (gemini-4-hydrogen) [offline-test]';

    if (req.stage === 'LOCAL_CHUNK') {
      const scenes = (p.scenes as Array<{ sceneId: string; title: string }>) || [];
      const dialogues = (p.dialogues as Array<{ dialogueId: string; sceneId: string; text: string }>) || [];
      return {
        engine,
        text: JSON.stringify({
          rollingSummary: `完成 ${scenes.map((s) => s.title).join(' -> ')} 剧情推进`,
          globalImpactDetected: false,
          segment: {
            title: scenes[0]?.title || '主线推进',
            narrativeFunction: '建立调查线索与人物动机',
            openingState: '人物进入现场核查旧物',
            turningPoint: '发现异常印记与线索',
            endingState: '保留悬念进入下一场',
          },
          events: scenes.map((s, idx) => ({
            eventId: `EV_S${idx + 1}`,
            sceneId: s.sceneId,
            whatHappened: `${entities[0]?.displayName || '主角'}在${s.title}仔细核查关键证物并追问真相`,
            participants: entities.map((e) => e.entityRef),
            directCause: { summary: '追查旧案线索', epistemicStatus: 'SCRIPT_FACT' === 'SCRIPT_FACT' ? 'FACT' : 'FACT' },
            consequences: ['发现新疑点'],
            downstreamImpact: '推动后续调查',
            dramaticTags: ['SETUP', 'SUSPENSE'],
            factClassification: 'SCRIPT_FACT',
          })),
          dialogueSubtexts: dialogues.map((d) => ({
            dialogueId: d.dialogueId,
            contextualMeaning: `结合语境表达对旧案线索的追查立场：${d.text}`,
            trueIntent: '试探对方反应并推动调查',
            surfaceVsIntentGap: true,
            deceptionOrConcealmentType: 'PROBING',
            actionContradiction: null,
          })),
          knowledgeStates: entities.slice(0, 2).map((e) => ({
            characterRef: e.entityRef,
            sceneId: scenes[0]?.sceneId || 'SCN_01',
            knows: ['旧案存在异常记录'],
            doesNotKnow: ['幕后线索最终指向'],
            misconceptions: [],
          })),
          emotionTriggers: [],
          localUnknowns: [],
          localAmbiguities: opts.ambiguities ?? [],
        }),
      };
    }

    if (req.stage === 'CROSS_SCENE') {
      const chunks = (p.chunks as Array<{ events: Array<{ eventId: string; sceneId: string }> }>) || [];
      const allEvs = chunks.flatMap((c) => c.events);
      const rels =
        allEvs.length >= 2
          ? [
              {
                sourceEventId: allEvs[0].eventId,
                targetEventId: allEvs[1].eventId,
                relationType: 'CAUSES',
                rationale: '前场发现线索直接引发后场对质',
                isTemporalOnly: false,
                epistemicStatus: 'CANDIDATE_INFERENCE',
              },
            ]
          : [];
      return {
        engine,
        text: JSON.stringify({
          eventRelations: rels,
          relationshipEvolution:
            entities.length >= 2
              ? [
                  {
                    fromRef: entities[0].entityRef,
                    toRef: entities[1].entityRef,
                    isFormalRelation: true,
                    stageSceneId: allEvs[allEvs.length - 1]?.sceneId || 'SCN_01',
                    beforeState: '彼此试探',
                    afterState: '初步联手',
                    tensionLevel: 'MEDIUM',
                    impactOnSubsequentPlot: '共同追查线索',
                  },
                ]
              : [],
          knowledgeStates: [],
          plotTwists: [],
          unknowns: [],
          ambiguities: [],
        }),
      };
    }

    return {
      engine,
      text: JSON.stringify({
        overview: {
          logline: '两位主角围绕旧案异常证物展开核查并逐步逼近真相',
          backgroundAndSetting: '当代悬疑调查',
          corePremise: '旧案档案存在人为异常痕迹',
          mainPlotline: '主角核查证物并与同伴联手追查线索，结尾留有待后续揭示的悬念',
          subPlotlines: ['人物之间建立信任'],
          dramaticStructure: {
            setup: '主角检查旧证物发现异常',
            development: '双方试探并核对细节',
            conflict: '疑点指向更深层隐情',
            climax: '关键线索浮出水面',
            resolution: '当前阶段调查闭环并留有后续伏笔',
          },
          episodeContinuity: { previousEpisodeLink: null, nextEpisodeHook: '神秘线索待下集展开', continuityNotes: [] },
          sceneFunctions: [
            { sceneId: 'SCN_01', narrativeRole: '起势建疑', storyContribution: '引出核心证物' },
            { sceneId: 'SCN_02', narrativeRole: '推进冲突', storyContribution: '升级悬念' },
          ],
        },
        arcs: [
          {
            arcType: 'MAIN',
            title: '追查旧案主线',
            protagonistRefs: entities.slice(0, 1).map((e) => e.entityRef),
            goalEvolution: [{ sceneId: 'SCN_01', goal: '查明异常证物真相', status: 'PURSUING' }],
            turningEventIds: ['EV_S1'],
          },
        ],
        characterProfiles: entities.map((e) => ({
          entityRef: e.entityRef,
          sceneScopedIdentityKey: e.sceneScopedIdentityKey,
          currentGoal: { summary: '查明旧案线索', epistemicStatus: 'FACT' },
          goalChanges: [],
          coreConflicts: ['真相与阻力之间的冲突'],
          trueAttitudes: [],
          motives: [{ motive: '还原事实真相', epistemicStatus: 'CANDIDATE_INFERENCE' }],
        })),
        unknowns: [],
        ambiguities: [],
      }),
    };
  };
}

async function runTests(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aistudio-a3r3-tests-'));
  console.log(`[A3-R3 Tests] 隔离临时目录：${tmpRoot}`);

  let passed = 0;
  const check = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  };

  // =========================================================================
  // 1. R3-1: A3-R2 run1_scriptA 原样回放 —— NEW-P1-2 合法悬念不再触发 OPEN_CORE_AMBIGUITY，
  //          同时 NEW-P1-1 识别 5/5 轻量模型降级且漏掉正式角色苏晴 -> MODEL_DEGRADATION_QUALITY_RISK 拦截假绿
  // =========================================================================
  await check('R3-1: A3-R2 run1_scriptA 原样回放（悬念归入 unknowns + 轻量降级缺角色触发质量风险门禁）', async () => {
    const ctx = buildWorkContext({
      mode: 'guided',
      activeRoot: tmpRoot,
      subject: { kind: 'project', name: '《钟楼失档》A3R3_R1', workName: '第1集' },
    });
    const res = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '回放 A3-R2 run1_scriptA', inputType: 'original_script' },
      {
        scriptInput: { scriptText: SCRIPT_A_8_SCENES, scriptVersion: 'v1_a3r2_raw' },
        modelInvoker: createFixtureReplayInvoker(A3R2_FIXTURE_ROOT, 'a3r2_t1_scriptA'),
        maxScenesPerChunk: 3,
      },
    );
    const s1Step = res.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
    const out = s1Step?.result.output as { storyUnderstandingGraph: StoryUnderstandingGraph };
    const graph = out.storyUnderstandingGraph;

    // NEW-P1-2：原本误标为 CORE 的 2 条幕后悬念必须归入 unknowns，不再触发 OPEN_CORE_AMBIGUITY
    const openCoreAmbs = graph.UnknownsAndAmbiguities.ambiguities.filter((a) => a.severity === 'CORE' && a.status === 'OPEN');
    assert.equal(openCoreAmbs.length, 0, 'run1_scriptA 的幕后人物悬念不应残留在 CORE ambiguities');
    assert.ok(
      graph.UnknownsAndAmbiguities.unknowns.some((u) => u.unknownId.startsWith('UNK_SUSPENSE_')),
      '被重分类的悬念必须保留在 unknowns 中，绝不能静默丢失',
    );
    assert.equal(
      graph.ValidationResults.checks.some((c) => c.code === 'OPEN_CORE_AMBIGUITY'),
      false,
      '合法悬念不应触发 OPEN_CORE_AMBIGUITY',
    );

    // NEW-P1-1：5/5 均降级至 flash-lite 且 L4 漏掉了苏晴，不能因 Schema=100% 就自动视为语义合格 COMPLETED
    assert.equal(graph.ValidationResults.degradedFromPrimaryModel, true);
    assert.equal(graph.ValidationResults.modelDegradation?.highWeightStageDegraded, true);
    assert.equal(graph.ValidationResults.modelDegradation?.degradedCallCount, 5);
    assert.equal(graph.ValidationResults.modelDegradation?.totalCallCount, 5);
    assert.equal(graph.EvidenceLineage.modelExecutionTelemetry?.degradedFromPrimaryModel, true);
    const degRiskCheck = graph.ValidationResults.checks.find((c) => c.code === 'MODEL_DEGRADATION_QUALITY_RISK');
    assert.ok(degRiskCheck && !degRiskCheck.passed, '高权重阶段降级并丢失苏晴角色画像必须触发 MODEL_DEGRADATION_QUALITY_RISK');
    assert.equal(s1Step?.result.status, 'NEEDS_REVIEW', '降级缺口不得静默 COMPLETED');
  });

  // =========================================================================
  // 2. R3-2: NEW-P1-2 边界测试 —— 结尾幕后人物未知、剧情完整（主模型）-> 允许 COMPLETED
  // =========================================================================
  await check('R3-2: 结尾幕后人物未知但剧情完整（主模型）-> 归入 unknowns 并允许 COMPLETED', async () => {
    const ctx = buildWorkContext({
      mode: 'guided',
      activeRoot: tmpRoot,
      subject: { kind: 'project', name: '《钟楼失档》A3R3_R2', workName: '第1集_主模型悬念' },
    });
    const baseReplay = createFixtureReplayInvoker(A3R_FIXTURE_ROOT, 'run1_scriptA', 'Gemini (gemini-4-hydrogen) [offline-test]');
    // 注入 A3-R2 同款幕后人物悬念 CORE ambiguity，但使用完整主模型语义响应
    const invoker: WholeStoryModelInvoker = async (req) => {
      const r = await baseReplay(req);
      if (req.stage === 'CROSS_SCENE') {
        const parsed = JSON.parse(r.text.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim()) as Record<string, unknown>;
        parsed.ambiguities = [
          {
            ambiguityId: 'AMB_CLIFFHANGER_MASTERMIND',
            severity: 'CORE',
            question: '周衡所称的幕后指使者真实身份是谁？是否存在更高层级的内应？',
            reason: '审讯中断，幕后黑手身份在本集结尾刻意留白未揭示',
          },
        ];
        return { text: JSON.stringify(parsed), engine: r.engine };
      }
      return r;
    };

    const res = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '验证结尾幕后人物未知不阻断 COMPLETED', inputType: 'original_script' },
      { scriptInput: { scriptText: SCRIPT_A_8_SCENES, scriptVersion: 'v1_cliff' }, modelInvoker: invoker, maxScenesPerChunk: 3 },
    );
    const s1Step = res.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
    const out = s1Step?.result.output as { storyUnderstandingGraph: StoryUnderstandingGraph };
    const graph = out.storyUnderstandingGraph;

    assert.equal(res.finalStatus, 'COMPLETED', '结尾幕后人物未知但主线完整时应允许 COMPLETED');
    assert.equal(s1Step?.result.status, 'SUCCEEDED');
    assert.equal(graph.ValidationResults.recommendedStatus, 'COMPLETED');
    assert.equal(graph.ValidationResults.degradedFromPrimaryModel, false);
    assert.ok(graph.UnknownsAndAmbiguities.unknowns.some((u) => u.unknownId === 'UNK_SUSPENSE_AMB_CLIFFHANGER_MASTERMIND'));
  });

  // =========================================================================
  // 3. R3-3: NEW-P1-2 边界测试 —— 伏笔尚未揭示 -> 允许 COMPLETED
  // =========================================================================
  await check('R3-3: 伏笔尚未揭示 -> 归入 unknowns 并允许 COMPLETED', async () => {
    const script = [
      '人物：陆明（记者）、宋言（编辑）',
      '第1场：报社资料室 · 傍晚',
      '△陆明在旧书柜里发现一只未开封的铜锁铁盒。',
      '陆明：这只铁盒的钥匙还没找到，先记进调查笔记。',
      '第2场：报社走廊 · 夜',
      '宋言：先把已核实的材料整理出来，铁盒的秘密留到明天继续查。',
    ].join('\n');
    const ctx = buildWorkContext({
      mode: 'guided',
      activeRoot: tmpRoot,
      subject: { kind: 'project', name: '《伏笔未揭示测试》', workName: '第1集' },
    });
    const res = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '验证伏笔未揭示允许 COMPLETED', inputType: 'original_script' },
      {
        scriptInput: { scriptText: script, scriptVersion: 'v1' },
        modelInvoker: createCleanScriptInvoker({
          ambiguities: [
            {
              ambiguityId: 'AMB_FORESHADOW_BOX',
              severity: 'CORE',
              question: '未开封的铜锁铁盒里究竟装有什么物品？',
              reason: '属于本集伏笔尚未揭示，将在后续集揭晓',
            },
          ],
        }),
      },
    );
    const s1Step = res.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
    const graph = (s1Step?.result.output as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;
    assert.equal(res.finalStatus, 'COMPLETED');
    assert.equal(graph.ValidationResults.recommendedStatus, 'COMPLETED');
    assert.ok(graph.UnknownsAndAmbiguities.unknowns.some((u) => u.unknownId === 'UNK_SUSPENSE_AMB_FORESHADOW_BOX'));
  });

  // =========================================================================
  // 4. R3-4: NEW-P1-2 边界测试 —— 人物真实动机未知但不影响当前剧情 -> 允许 COMPLETED
  // =========================================================================
  await check('R3-4: 人物真实动机未知但不影响当前剧情 -> 归入 unknowns 并允许 COMPLETED', async () => {
    const script = [
      '人物：陆明（记者）、宋言（编辑）',
      '第1场：报社资料室 · 傍晚',
      '陆明：宋言，这份旧采访稿是谁寄来的？',
      '宋言：寄件人没留姓名，但稿件里的日期与档案完全吻合。',
      '第2场：报社走廊 · 夜',
      '陆明：我们先按稿件地址去核实。',
    ].join('\n');
    const ctx = buildWorkContext({
      mode: 'guided',
      activeRoot: tmpRoot,
      subject: { kind: 'project', name: '《动机未知测试》', workName: '第1集' },
    });
    const res = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '验证局部动机未知不阻断 COMPLETED', inputType: 'original_script' },
      {
        scriptInput: { scriptText: script, scriptVersion: 'v1' },
        modelInvoker: createCleanScriptInvoker({
          ambiguities: [
            {
              ambiguityId: 'AMB_MOTIVE_UNREVEALED',
              severity: 'CORE',
              question: '匿名寄件人寄出旧采访稿的真实动机是什么？',
              reason: '人物真实动机未知且当前剧本尚未说明原因，但不影响当前核查推进',
            },
          ],
        }),
      },
    );
    const s1Step = res.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
    const graph = (s1Step?.result.output as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;
    assert.equal(res.finalStatus, 'COMPLETED');
    assert.equal(graph.ValidationResults.recommendedStatus, 'COMPLETED');
    assert.ok(graph.UnknownsAndAmbiguities.unknowns.some((u) => u.unknownId === 'UNK_SUSPENSE_AMB_MOTIVE_UNREVEALED'));
  });

  // =========================================================================
  // 5. R3-5: NEW-P1-2 负向门禁 —— 两种互相矛盾的关键角色身份 MUST NEEDS_REVIEW 并阻断下游 S2
  // =========================================================================
  await check('R3-5: 两种互相矛盾的关键角色身份 -> 保留 CORE ambiguity 触发 NEEDS_REVIEW 且阻断 S2', async () => {
    const script = [
      '人物：陈默（身份存疑）、许清（律师）',
      '第1场：律所会议室 · 日',
      '许清：警局档案写陈默是卧底，但地下账本又写陈默是主谋，这两份关键设定互相矛盾。',
      '第2场：港口码头 · 夜',
      '陈默：今晚之后真相自见分晓。',
    ].join('\n');
    const ctx = buildWorkContext({
      mode: 'guided',
      activeRoot: tmpRoot,
      subject: { kind: 'project', name: '《互斥身份冲突测试》', workName: '第1集' },
    });
    const s2Counter = { executed: 0 };
    const reg = new SkillRegistry([wholeStoryUnderstandingManifest(), makeDownstreamS2Stub(s2Counter)]);
    const res = await DirectorKernel.executeGoal(
      ctx,
      {
        goalType: 'CUSTOM',
        requiredCapabilities: ['story.understanding', 'story.emotion_arc'],
        intent: '验证互斥关键角色身份阻断下游',
        inputType: 'original_script',
      },
      {
        registry: reg,
        scriptInput: { scriptText: script, scriptVersion: 'v1' },
        modelInvoker: createCleanScriptInvoker({
          ambiguities: [
            {
              ambiguityId: 'AMB_MUTUALLY_EXCLUSIVE_IDENTITY',
              severity: 'CORE',
              question: '陈默究竟是警方卧底还是幕后主谋？两种互斥身份需要由用户确认',
              reason: '剧本中两种互相矛盾的关键角色身份会直接决定主线走向，必须二选一拍板',
            },
          ],
        }),
      },
    );
    const s1Step = res.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
    const graph = (s1Step?.result.output as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;

    assert.equal(res.finalStatus, 'REVIEW_REQUIRED');
    assert.equal(s1Step?.result.status, 'NEEDS_REVIEW');
    assert.equal(s2Counter.executed, 0, '互斥关键身份未决时，下游 S2 执行次数必须为 0');
    assert.ok(graph.ValidationResults.checks.some((c) => c.code === 'OPEN_CORE_AMBIGUITY' && !c.passed));
    assert.ok(
      graph.UnknownsAndAmbiguities.ambiguities.some(
        (a) => a.ambiguityId === 'AMB_MUTUALLY_EXCLUSIVE_IDENTITY' && a.severity === 'CORE' && a.status === 'OPEN',
      ),
    );
  });

  // =========================================================================
  // 6. R3-6: T6 双源冲突 + P2 用户确认保护 + 下游 S2 零执行回归
  // =========================================================================
  await check('R3-6: T6 P2 用户确认与冲突保护 + 下游 S2 执行次数为 0', async () => {
    seedReverseMaterialB(tmpRoot, 'rev_a3r3_t6');
    const ctx = buildWorkContext({
      mode: 'guided',
      activeRoot: tmpRoot,
      subject: { kind: 'project', name: '《T6冲突A3R3回归》', workName: '第1集' },
    });
    const ledger = DirectorKernel.getConfirmationLedger(ctx);
    ledger.confirm({
      key: 'setting:canon_weather',
      category: 'plot_fact',
      value: '必须保持暴雨夜设定，不得按反推改成晴夜',
      scope: { level: 'work', scopeId: 'WORK' },
      changeReason: '导演拍板暴雨夜基调',
    });
    const scriptT6 = [
      '人物：林晚（律师）、顾沉（刑警）',
      '第1场：老茶馆 · 暴雨夜',
      '林晚：暴雨把街口所有脚印都冲刷干净了，手提箱早已沉进河底。',
      '顾沉：先守住茶馆出口，等雨停再核对证词。',
    ].join('\n');
    const s2Counter = { executed: 0 };
    const reg = new SkillRegistry([wholeStoryUnderstandingManifest(), makeDownstreamS2Stub(s2Counter)]);
    const res = await DirectorKernel.executeGoal(
      ctx,
      {
        goalType: 'CUSTOM',
        requiredCapabilities: ['story.understanding', 'story.emotion_arc'],
        intent: '双源冲突与 P2 确认门禁回归',
        inputType: 'hybrid',
      },
      {
        registry: reg,
        scriptInput: { scriptText: scriptT6, scriptVersion: 'v1' },
        reverseInput: { itemId: 'rev_a3r3_t6' },
        modelInvoker: createFixtureReplayInvoker(A3R_FIXTURE_ROOT, 'run5_t6_conflict'),
        maxScenesPerChunk: 3,
      },
    );
    const s1Step = res.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
    const graph = (s1Step?.result.output as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;

    assert.equal(res.finalStatus, 'REVIEW_REQUIRED');
    assert.equal(s1Step?.result.status, 'NEEDS_REVIEW');
    assert.equal(s2Counter.executed, 0);
    assert.ok(graph.EvidenceLineage.protectedUserDecisions.some((d) => d.key === 'setting:canon_weather'));
    assert.ok(graph.UnknownsAndAmbiguities.conflicts.length >= 1);
  });

  // =========================================================================
  // 7. R3-7: A3-R2 T5 纯反推原样回放 —— NEW-P1-3A (CAUSES 降级零残留 + 非 FACT + 审计)
  //          & NEW-P1-3B (logline / dramaticStructure 越界断言被精准识别)
  // =========================================================================
  await check('R3-7: A3-R2 T5 纯反推原样回放（CAUSES 降级一致性 + logline/dramaticStructure 越界识别 + VI/CC 隔离）', async () => {
    seedReverseMaterialB(tmpRoot, 'rev_a3r3_t5_raw');
    const ctx = buildWorkContext({
      mode: 'reverse',
      activeRoot: tmpRoot,
      subject: { kind: 'reverseItem', id: 'rev_a3r3_t5_raw', workDisplayName: '反推样例_A3R3' },
    });
    const res = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '回放 A3-R2 T5 纯反推原始响应', inputType: 'reverse_video' },
      {
        reverseInput: { itemId: 'rev_a3r3_t5_raw' },
        modelInvoker: createFixtureReplayInvoker(A3R2_FIXTURE_ROOT, 'a3r2_t2_reverse'),
        maxScenesPerChunk: 3,
      },
    );
    const s1Step = res.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
    const graph = (s1Step?.result.output as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;

    // NEW-P1-3A：EV_REV_01 -> EV_REV_02 降级后必须 BEFORE / isTemporalOnly / 无残留因果措辞 / 非 FACT / 保留完整审计
    const rel0102 = graph.EventRelations.find((r) => r.sourceEventId === 'EV_REV_01' && r.targetEventId === 'EV_REV_02');
    assert.ok(rel0102, '应保留 EV_REV_01 -> EV_REV_02 时间边');
    assert.equal(rel0102.relationType, 'BEFORE');
    assert.equal(rel0102.isTemporalOnly, true);
    assert.equal(/直接导致|从而导致|致使/.test(rel0102.rationale), false, `降级边 rationale 不得残留因果断言：${rel0102.rationale}`);
    assert.notEqual(rel0102.trace.epistemicStatus, 'FACT', '降级因果边不得继续标为 FACT');
    assert.equal(rel0102.trace.epistemicStatus, 'UNKNOWN');
    assert.ok(rel0102.causalDowngradeAudit, '必须保留 causalDowngradeAudit');
    assert.equal(rel0102.causalDowngradeAudit.originalRelationType, 'CAUSES');
    assert.ok(rel0102.causalDowngradeAudit.originalRationale.includes('直接导致'), '审计记录应原样保留模型原始因果措辞');
    assert.ok((graph.EvidenceLineage.causalDowngradeAudits?.length ?? 0) >= 1, 'EvidenceLineage 必须汇总降级审计记录');
    assert.equal(graph.ValidationResults.consistencyChecks.noTemporalAsCausalOk, true);

    // NEW-P1-3B：识别 A3-R2 T5 logline 中的“第三方调查人员/引发了一场悬疑调查”以及 dramaticStructure.resolution 的“案件进入悬疑调查阶段/交易现场曝光”
    const revAudit = graph.ValidationResults.reverseNarrativeAudit;
    assert.ok(revAudit, '必须输出 reverseNarrativeAudit');
    assert.equal(revAudit.passed, false, '应捕获 A3-R2 T5 中 logline 与 dramaticStructure 的越界断言');
    assert.ok(
      revAudit.violations.some((v) => v.fieldPath === 'StoryOverview.logline' && v.category === 'UNOBSERVED_THIRD_PARTY_IDENTITY'),
      '应捕获 logline 中的未观察第三方调查人员',
    );
    assert.ok(
      revAudit.violations.some((v) => v.fieldPath === 'StoryOverview.dramaticStructure.resolution' && v.category === 'UNVERIFIED_TRANSACTION_OR_ORG'),
      '应捕获 dramaticStructure.resolution 中的未证实交易曝光/调查阶段',
    );
    assert.equal(
      revAudit.violations.some((v) => v.fieldPath === 'StoryOverview.mainPlotline'),
      false,
      '已合理带“疑似/推测”限定的 mainPlotline 不应被误杀',
    );
    assert.equal(graph.ValidationResults.semanticCompleteness?.checks.mainPlotlineNoUngroundedReverseFactOk, false);

    // VI / CC / ASR 隔离保持完整
    assert.equal(graph.CharacterProfiles.find((c) => c.entityRef === 'VI_01')?.entityKind, 'VISUAL_INSTANCE');
    assert.equal(graph.CharacterProfiles.find((c) => c.entityRef === 'CC_01')?.entityKind, 'IDENTITY_CANDIDATE');
    const dlgRev01 = graph.NarrativeSegments.flatMap((s) => s.dialogueSubtexts).find((d) => d.dialogueId === 'DLG_REV_01');
    assert.equal(dlgRev01?.trace.epistemicStatus, 'CANDIDATE_INFERENCE');
    assert.equal(res.finalStatus, 'REVIEW_REQUIRED');
    assert.equal(s1Step?.result.status, 'NEEDS_REVIEW');
  });

  // =========================================================================
  // 8. R3-8: NEW-P1-3B 全六类越界检测 + 合理反推总结不误杀 + 残留因果 BEFORE 校验
  // =========================================================================
  await check('R3-8: 反推六类越界全捕获 + 合理带限定反推总结零误杀 + 残留因果 BEFORE 校验拦截', () => {
    seedReverseMaterialB(tmpRoot, 'rev_a3r3_guard_unit');
    const ctx = buildWorkContext({
      mode: 'reverse',
      activeRoot: tmpRoot,
      subject: { kind: 'reverseItem', id: 'rev_a3r3_guard_unit', workDisplayName: '反推护栏单测' },
    });
    const { envelope } = ReverseFactsAdapter.adapt({
      identity: DirectorKernel.resolveContextIdentity(ctx),
      activeRoot: tmpRoot,
      itemId: 'rev_a3r3_guard_unit',
    });
    const evRef = envelope.events[0].meta.evidenceRefs[0];
    const baseTrace = {
      sourceFactIds: ['EV_REV_01'],
      sourceId: envelope.sourceSummary.sources[0].sourceId,
      evidenceRefs: [evRef],
      epistemicStatus: 'CANDIDATE_INFERENCE' as const,
      authorityLevel: 'P5_EVIDENCED_AI_INFERENCE' as const,
      scope: { level: 'work' as const, scopeId: 'WORK' },
      version: 1,
    };

    // A. 合理反推总结（严格限定 + 忠实事实观察）-> reverseNarrativeAudit.passed === true（不得误杀）
    const cleanReverseGraph: StoryUnderstandingGraph = {
      schemaVersion: 'aistudio.story_understanding_graph.v1',
      graphId: 'sug_clean_rev',
      graphVersion: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      StoryOverview: {
        logline: '夜间巷口出现灰衣背影持手机低声通话，随后废弃仓库铁桌出现黑色手提箱，深蓝夹克身影到达后注视已松开的门锁，具体关系与动机尚待核实。',
        backgroundAndSetting: '夜间巷口与废弃仓库（反推视觉直接观察）',
        corePremise: '三个镜头间疑似存在与黑色手提箱相关的悬念关联（推测）',
        mainPlotline: '画面依次呈现灰衣背影通话（未核对ASR疑似提及换箱）、仓库铁桌留箱及蓝夹克身影发现门锁开启，因果与人物身份均尚待确认。',
        subPlotlines: ['VI_01 与 VI_02 候选同一性 CC_01 尚待人工确认'],
        dramaticStructure: {
          setup: '巷口出现灰衣背影持手机通话（疑似提及箱子）',
          development: '废弃仓库铁桌上放着黑色手提箱并有人影离开',
          conflict: '蓝夹克身影推开铁门并停步注视已松开的门锁',
          climax: '门锁开启状态引发疑似警觉反应（推测）',
          resolution: '人物身份、动机及事件因果均保持未知待核实',
        },
        episodeContinuity: { previousEpisodeLink: null, nextEpisodeHook: '手提箱内容与门锁开启原因未知', continuityNotes: [] },
        sceneFunctions: [
          { sceneId: 'SCN_01', narrativeRole: '建立悬念', storyContribution: '展示灰衣背影通话画面', evidenceRefs: [evRef] },
        ],
        trace: baseTrace,
      },
      StoryArcs: [],
      StoryEvents: [
        {
          eventId: 'EV_REV_01',
          sourceEventIds: ['EV_REV_01'],
          sceneId: 'SCN_01',
          timeWindow: '0.0s-7.5s',
          whatHappened: '一名穿灰色风衣的背影在昏暗巷口举着手机低声说话',
          participants: ['VI_01'],
          directCause: { summary: null, epistemicStatus: 'UNKNOWN', evidenceRefs: [evRef] },
          consequences: [],
          downstreamImpact: '时间上早于仓库画面',
          dramaticTags: ['SETUP'],
          factClassification: 'DIRECT_OBSERVATION',
          trace: { ...baseTrace, epistemicStatus: 'FACT' },
        },
        {
          eventId: 'EV_REV_02',
          sourceEventIds: ['EV_REV_02'],
          sceneId: 'SCN_02',
          timeWindow: '7.5s-17.5s',
          whatHappened: '仓库铁桌上放着黑色手提箱，墙角闪过人影离开',
          participants: ['VI_02'],
          directCause: { summary: null, epistemicStatus: 'UNKNOWN', evidenceRefs: [evRef] },
          consequences: [],
          downstreamImpact: '时间上早于门口画面',
          dramaticTags: ['SUSPENSE'],
          factClassification: 'DIRECT_OBSERVATION',
          trace: { ...baseTrace, epistemicStatus: 'FACT' },
        },
      ],
      EventRelations: [
        {
          relationId: 'REL_1',
          sourceEventId: 'EV_REV_01',
          targetEventId: 'EV_REV_02',
          relationType: 'BEFORE',
          rationale: '时间轴先后顺序（EV_REV_01 先于 EV_REV_02 发生）',
          isTemporalOnly: true,
          trace: { ...baseTrace, epistemicStatus: 'FACT' },
        },
      ],
      CharacterProfiles: [
        {
          entityRef: 'VI_01',
          entityKind: 'VISUAL_INSTANCE',
          displayName: '视觉人物实例(VI_01)',
          sceneScopedIdentityKey: 'VI_01',
          currentGoal: { summary: null, epistemicStatus: 'UNKNOWN' },
          goalChanges: [],
          coreConflicts: [],
          trueAttitudes: [],
          motives: [],
          trace: baseTrace,
        },
      ],
      CharacterKnowledgeStates: [],
      RelationshipEvolution: [],
      NarrativeSegments: [
        {
          segmentId: 'SEG_1',
          chunkIndex: 0,
          title: '反推片段',
          sceneIds: ['SCN_01', 'SCN_02', 'SCN_03'],
          eventIds: ['EV_REV_01', 'EV_REV_02'],
          narrativeFunction: '呈现客观画面序列',
          openingState: '灰衣背影在巷口通话',
          turningPoint: '仓库内出现手提箱与开启门锁',
          endingState: '保留未知与悬念',
          dialogueSubtexts: [],
          trace: baseTrace,
        },
      ],
      PlotTwistsAndRevelations: [],
      EmotionTriggers: [],
      UnknownsAndAmbiguities: { unknowns: [], ambiguities: [], conflicts: [] },
      EvidenceLineage: {
        envelopeId: envelope.envelopeId,
        envelopeVersion: 1,
        identity: {
          projectId: envelope.identity.projectId,
          workId: envelope.identity.workId,
          runId: envelope.identity.runId,
          projectDisplayName: envelope.identity.projectDisplayName,
          workDisplayName: envelope.identity.workDisplayName,
          workKind: envelope.identity.workKind,
        },
        sourceArtifacts: envelope.sourceSummary.sources,
        chunkRecords: [],
        confirmationLedgerVersion: 0,
        activeConfirmationIds: [],
        protectedUserDecisions: [],
      },
      ValidationResults: {
        passed: false,
        recommendedStatus: 'FAILED',
        checks: [],
        consistencyChecks: {
          characterConsistencyOk: false,
          eventRelationConsistencyOk: false,
          timelineConsistencyOk: false,
          knowledgeConsistencyOk: false,
          plotContinuityOk: false,
          evidenceGroundingOk: false,
          noVisualAutoPromotionOk: false,
          noTemporalAsCausalOk: false,
          userConfirmationsPreservedOk: false,
          unverifiedAsrNotFactOk: false,
        },
      },
    };

    const cleanVal = validateStoryUnderstandingGraph(cleanReverseGraph, envelope);
    assert.equal(cleanVal.reverseNarrativeAudit?.passed, true, '合理带限定的反推剧情总结不得被误判违规');
    assert.equal(cleanVal.consistencyChecks.noTemporalAsCausalOk, true);

    // B. 构造覆盖六类越界 + 残留因果 BEFORE 边的违规图谱 -> 必须全部识别并拒绝 COMPLETED
    const badReverseGraph: StoryUnderstandingGraph = JSON.parse(JSON.stringify(cleanReverseGraph));
    badReverseGraph.StoryOverview.logline = '神秘刑警赶到现场，确认存在非法入侵。';
    badReverseGraph.StoryOverview.mainPlotline = '灰衣人完成了一次秘密交易，正是VI_01撬开了门锁，且意图灭口。';
    badReverseGraph.StoryOverview.dramaticStructure.resolution = '证实VI_01与VI_02为同一人，并明确说出箱子已经换掉。';
    badReverseGraph.EventRelations[0].rationale = '灰衣人通话直接导致后续手提箱被留在仓库中';
    badReverseGraph.EventRelations[0].causalDowngradeAudit = {
      auditId: 'CAUDIT_1',
      relationId: 'REL_1',
      sourceEventId: 'EV_REV_01',
      targetEventId: 'EV_REV_02',
      originalRelationType: 'CAUSES',
      downgradedRelationType: 'BEFORE',
      originalEpistemicStatus: 'FACT',
      downgradedEpistemicStatus: 'UNKNOWN',
      originalRationale: '灰衣人通话直接导致后续手提箱被留在仓库中',
      sanitizedRationale: '时间轴先后',
      reason: 'test',
      unknownId: 'UNK_1',
    };
    const badVal = validateStoryUnderstandingGraph(badReverseGraph, envelope);
    assert.equal(badVal.consistencyChecks.noTemporalAsCausalOk, false, '残留因果措辞或降级仍为 FACT 的 BEFORE 边必须被拦截');
    assert.equal(badVal.reverseNarrativeAudit?.passed, false);
    const cats = new Set((badVal.reverseNarrativeAudit?.violations ?? []).map((v) => v.category));
    for (const expectedCat of [
      'UNOBSERVED_THIRD_PARTY_IDENTITY',
      'UNVERIFIED_TRANSACTION_OR_ORG',
      'UNVERIFIED_MOTIVE',
      'UNOBSERVED_CAUSALITY',
      'CANDIDATE_AS_FORMAL_IDENTITY',
      'UNVERIFIED_ASR_AS_CONFIRMED_FACT',
    ] as const) {
      assert.ok(cats.has(expectedCat), `应捕获反推越界类别：${expectedCat}（实际捕获：${[...cats].join(',')}）`);
    }
    assert.equal(badVal.recommendedStatus, 'NEEDS_REVIEW', '存在越界断言与残留因果边时绝不得返回 COMPLETED');
  });

  // =========================================================================
  // 9. R3-9: NEW-P1-1 高权重阶段降级保留质量告警（即便语义覆盖完整）
  // =========================================================================
  await check('R3-9: 高权重阶段轻量模型降级即使语义完整仍保留 MODEL_DEGRADATION_HIGH_WEIGHT_WARNING 观测告警', async () => {
    const script = [
      '人物：陆明（记者）、宋言（编辑）',
      '第1场：报社资料室 · 傍晚',
      '陆明：宋言，旧档案核对完了吗？',
      '第2场：报社走廊 · 夜',
      '宋言：核对完了，我们明天提交核查报告。',
    ].join('\n');
    const ctx = buildWorkContext({
      mode: 'guided',
      activeRoot: tmpRoot,
      subject: { kind: 'project', name: '《降级观测告警测试》', workName: '第1集' },
    });
    const res = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '验证高权重降级观测字段与告警', inputType: 'original_script' },
      {
        scriptInput: { scriptText: script, scriptVersion: 'v1' },
        modelInvoker: createCleanScriptInvoker({ engine: 'Gemini (gemini-3.1-flash-lite) [offline-degraded]' }),
      },
    );
    const s1Step = res.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
    const graph = (s1Step?.result.output as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;
    assert.equal(graph.ValidationResults.degradedFromPrimaryModel, true);
    assert.equal(graph.ValidationResults.modelDegradation?.highWeightStageDegraded, true);
    assert.ok(graph.ValidationResults.modelDegradation?.degradationReasons.length);
    assert.ok(
      graph.ValidationResults.checks.some((c) => c.code === 'MODEL_DEGRADATION_HIGH_WEIGHT_WARNING' && c.severity === 'WARN'),
      '高权重阶段降级必须保留 WARN 级别质量告警',
    );
  });

  console.log(`\n[A3-R3 Tests] 全部 ${passed} 项离线专项验收测试通过！（0 次真实模型调用）`);
}

runTests().catch((err) => {
  console.error('[A3-R3 Tests] 测试失败：', err);
  process.exit(1);
});
