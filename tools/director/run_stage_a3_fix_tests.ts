/**
 * AIstudio V2 阶段 A3-Fix 离线真实响应 Fixture 回归与反空洞验收测试。
 *
 * 严格约束：
 * - 零真实模型调用（所有模型调用均由 A3-R 留存的原始 Gemini 响应 Fixture 驱动）
 * - 零正式剧库写操作（全部写入 os.tmpdir() 隔离临时目录）
 * - 绝不修改原始 Fixture 响应内容以迎合解析器
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  DirectorKernel,
  ProjectFactsAdapter,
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

const FIXTURE_ROOT = path.resolve(process.cwd(), 'tools/director/fixtures/a3r_raw');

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

function createFixtureReplayInvoker(runDirName: string): { invoker: WholeStoryModelInvoker; callCount: () => number } {
  const dir = path.join(FIXTURE_ROOT, runDirName);
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as {
      stage: string;
      chunkIndex?: number;
      engine: string;
      rawText: string;
    });

  let idx = 0;
  const invoker: WholeStoryModelInvoker = async (req) => {
    const rec = files[idx];
    assert.ok(rec, `Fixture ${runDirName} 缺少第 ${idx + 1} 次调用记录（stage=${req.stage}）`);
    assert.equal(rec.stage, req.stage, `Fixture ${runDirName} 第 ${idx + 1} 次调用阶段不匹配`);
    idx += 1;
    return {
      text: rec.rawText,
      engine: `${rec.engine} [fixture-replay]`,
    };
  };
  return { invoker, callCount: () => idx };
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
  return {
    skillId: 'executable:a3fix-s2-downstream-stub',
    name: 'S2 下游情绪阻断测试桩',
    version: '1.0.0',
    zone: 'executable',
    responsibility: '验证 S1 NEEDS_REVIEW 时下游 S2 被 Dispatcher 严格阻断',
    tags: ['a3fix-s2-stub'],
    capabilities: ['story.emotion_arc'],
    inputs: {},
    outputs: { ok: { type: 'boolean', required: true, description: 'ok' } },
    dependsOn: [WHOLE_STORY_UNDERSTANDING_SKILL_ID],
    status: 'active',
    enabled: true,
    source: { kind: 'builtin', ref: 'test-stub' },
    handler: async () => {
      counter.executed += 1;
      const manifest: SkillManifest = {
        skillId: 'executable:a3fix-s2-downstream-stub',
        name: 'S2 下游情绪阻断测试桩',
        version: '1.0.0',
        zone: 'executable',
        responsibility: 'stub',
        tags: ['a3fix-s2-stub'],
        capabilities: ['story.emotion_arc'],
        inputs: {},
        outputs: {},
        dependsOn: [WHOLE_STORY_UNDERSTANDING_SKILL_ID],
        status: 'active',
        enabled: true,
        source: { kind: 'builtin', ref: 'test-stub' },
      };
      return succeedResult(manifest, {
        output: { ok: true },
        evidence: ['stub'],
        confidence: 1,
        reason: 'stub executed',
      });
    },
  };
}

async function runTests(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aistudio-a3fix-tests-'));
  console.log(`[A3-Fix Tests] 隔离临时目录：${tmpRoot}`);

  let passed = 0;
  const check = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  };

  // =========================================================================
  // 1. BUG-5：ProjectFactsAdapter 动作主体归属回归（含 SCRIPT_A 全场 + 陌生角色泛化）
  // =========================================================================
  await check('BUG-5A: SCRIPT_A SCN_04..SCN_06 全部动作（ACT_07..ACT_12）主体/对象/提及角色精准归属', () => {
    const ctx = buildWorkContext({
      mode: 'guided',
      activeRoot: tmpRoot,
      subject: { kind: 'project', name: '《钟楼失档》BUG5校验', workName: '第1集' },
    });
    const { envelope: env } = ProjectFactsAdapter.adapt({
      identity: DirectorKernel.resolveContextIdentity(ctx),
      scriptText: SCRIPT_A_8_SCENES,
      scriptVersion: 'v1_bug5',
    });
    const nameById = new Map(env.characters.map((c) => [c.characterId, c.name]));
    const actById = new Map(env.actions.map((a) => [a.actionId, a]));
    const actorName = (id: string) => {
      const ref = actById.get(id)?.actorRef;
      return ref ? nameById.get(ref) ?? ref : null;
    };
    const targetName = (id: string) => {
      const ref = actById.get(id)?.targetRef;
      return ref ? nameById.get(ref) ?? ref : null;
    };
    const mentionedNames = (id: string) =>
      (actById.get(id)?.mentionedCharacterRefs ?? []).map((r) => nameById.get(r) ?? r);

    // 核心阻塞用例：ACT_07..ACT_12（原 A3-R 中全部错绑为林晚/周衡）
    assert.equal(actorName('ACT_07'), '苏晴', 'ACT_07 主体必须为苏晴（替周衡核对）');
    assert.equal(targetName('ACT_07'), '周衡', 'ACT_07 对象必须为周衡');

    assert.equal(actorName('ACT_08'), '顾沉', 'ACT_08 主体必须为顾沉（引号内林晚绝不可抢主语）');
    assert.equal(targetName('ACT_08'), null, 'ACT_08 引号内林晚不应被标为外层动作对象');
    assert.deepEqual(mentionedNames('ACT_08'), ['林晚'], 'ACT_08 引号内林晚应进入 mentionedCharacterRefs');

    assert.equal(actorName('ACT_09'), '顾沉', 'ACT_09 主体必须为顾沉');
    assert.equal(targetName('ACT_09'), '林晚', 'ACT_09 对象必须为林晚');

    assert.equal(actorName('ACT_10'), '顾沉', 'ACT_10 主体必须为顾沉');
    assert.equal(targetName('ACT_10'), '林晚', 'ACT_10 对象必须为林晚');

    assert.equal(actorName('ACT_11'), '苏晴', 'ACT_11 主体必须为苏晴');
    assert.equal(targetName('ACT_11'), '林晚', 'ACT_11 对象必须为林晚');
    assert.deepEqual(mentionedNames('ACT_11'), ['周衡'], 'ACT_11 迎面撞见的周衡应进入 mentionedCharacterRefs');

    assert.equal(actorName('ACT_12'), '顾沉', 'ACT_12 主体必须为顾沉');
    assert.equal(targetName('ACT_12'), '林晚', 'ACT_12 对象必须为林晚');

    // 集体主语与无人物主语必须标 UNKNOWN（不瞎猜）
    assert.equal(actById.get('ACT_06')?.actorEpistemicStatus, 'UNKNOWN', 'ACT_06 “两人不欢而散”应标 UNKNOWN');
    assert.equal(actById.get('ACT_13')?.actorEpistemicStatus, 'UNKNOWN', 'ACT_13 “三人在凌晨...”应标 UNKNOWN');
    assert.equal(actById.get('ACT_16')?.actorEpistemicStatus, 'UNKNOWN', 'ACT_16 “审讯记录就此中断...”应标 UNKNOWN');

    // 验证 SCN_04 参与者未被短信引号内的林晚污染
    const scn04Ev = env.events.find((e) => e.sceneId === 'SCN_04');
    const scn04Names = (scn04Ev?.participants ?? []).map((p) => nameById.get(p));
    assert.ok(!scn04Names.includes('林晚'), 'SCN_04 林晚仅出现在短信引语中，不应被污染进 SCN_04 在场参与者');
  });

  await check('BUG-5B: 全新陌生角色剧本泛化测试（证明无任何硬编码人名）', () => {
    const novelScript = [
      '人物：陈默（建筑师）、许清（记者）、赵启（馆长）',
      '第1场：旧展馆 · 夜',
      '△许清替赵启整理图纸时，把陈默的名字圈了出来。',
      '△走廊尽头，陈默接到一条语音：“许清已经把图纸交给赵启了。”',
      '△陈默被赵启拦在门外，两人沉默对峙。',
      '△一份泛黄的合同从赵启口袋滑落。',
    ].join('\n');
    const ctx = buildWorkContext({
      mode: 'guided',
      activeRoot: tmpRoot,
      subject: { kind: 'project', name: '陌生剧本泛化', workName: '第1集' },
    });
    const { envelope: env } = ProjectFactsAdapter.adapt({
      identity: DirectorKernel.resolveContextIdentity(ctx),
      scriptText: novelScript,
    });
    const nameById = new Map(env.characters.map((c) => [c.characterId, c.name]));
    const [a1, a2, a3, a4] = env.actions;
    assert.equal(nameById.get(a1.actorRef || ''), '许清');
    assert.equal(nameById.get(a1.targetRef || ''), '赵启');
    assert.equal(nameById.get(a2.actorRef || ''), '陈默');
    assert.deepEqual((a2.mentionedCharacterRefs ?? []).map((id) => nameById.get(id)).sort(), ['许清', '赵启'].sort());
    assert.equal(nameById.get(a3.actorRef || ''), '赵启', '被动句“陈默被赵启拦在门外”施事主体应为赵启');
    assert.equal(nameById.get(a3.targetRef || ''), '陈默', '被动句受事对象应为陈默');
    assert.equal(a4.actorRef, null, '“从赵启口袋滑落”非人物主语应标 UNKNOWN');
    assert.equal(a4.actorEpistemicStatus, 'UNKNOWN');
  });

  // =========================================================================
  // 2. F1：run1_scriptA 真实 Gemini 原始响应全链路回放（BUG-1 / BUG-2 / BUG-3.2）
  // =========================================================================
  let run1Graph!: StoryUnderstandingGraph;
  await check('F1: run1_scriptA 真实原始响应回放 -> 全量恢复 12 条关系、4 人物画像、潜台词、知识状态、关系演变与精准反转绑定', async () => {
    const ctx = buildWorkContext({
      mode: 'guided',
      activeRoot: tmpRoot,
      subject: { kind: 'project', name: '《钟楼失档》A3Fix回放', workName: '第1集_完整8场', runId: 'run_fix_scriptA' },
    });
    const replay = createFixtureReplayInvoker('run1_scriptA');
    const res = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: 'A3-Fix 回放 run1_scriptA 真实响应', inputType: 'original_script' },
      { scriptInput: { scriptText: SCRIPT_A_8_SCENES, scriptVersion: 'v1_a3r' }, modelInvoker: replay.invoker, maxScenesPerChunk: 3 },
    );

    assert.equal(replay.callCount(), 5, '应恰好回放 5 次真实响应（3 L2 + 1 L3 + 1 L4）');
    const s1Out = res.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as {
      storyUnderstandingGraph: StoryUnderstandingGraph;
      graphPath: string;
    };
    assert.ok(s1Out?.storyUnderstandingGraph, '必须产出 StoryUnderstandingGraph');
    run1Graph = s1Out.storyUnderstandingGraph;

    // 1) StoryEvents：8 条事件均不再退化为场景标题
    assert.equal(run1Graph.StoryEvents.length, 8);
    assert.equal(run1Graph.ValidationResults.semanticCompleteness?.checks.eventsNotAllSceneTitlesOk, true);
    const bareTitles = run1Graph.StoryEvents.filter((e) => e.whatHappened.includes('条对白）'));
    assert.equal(bareTitles.length, 0, '8 条事件均不应再退化为场景标题占位');

    // 2) EventRelations：原 A3-R 0 条 -> 修复后完整恢复 12 条！
    assert.equal(run1Graph.EventRelations.length, 12, '必须完整恢复 call_04 中的全部 12 条事件关系');

    // 3) CharacterProfiles：原 A3-R 全空 -> 修复后 4 位正式角色全部恢复目标/动机/冲突/真假态度
    assert.equal(run1Graph.CharacterProfiles.length, 4);
    for (const cp of run1Graph.CharacterProfiles) {
      assert.ok(cp.currentGoal.summary && cp.currentGoal.summary.length > 5, `${cp.displayName} 必须恢复 currentGoal`);
      assert.ok(cp.motives.length > 0, `${cp.displayName} 必须恢复 motives`);
      assert.ok(cp.coreConflicts.length > 0, `${cp.displayName} 必须恢复 coreConflicts`);
      assert.ok(cp.trueAttitudes.length > 0, `${cp.displayName} 必须恢复 trueAttitudes`);
    }

    // 4) DialogueSubtextAnalysis：原 A3-R 15/15 全 UNKNOWN -> 修复后恢复真实潜台词/欺骗/隐瞒
    const allSubtexts = run1Graph.NarrativeSegments.flatMap((s) => s.dialogueSubtexts);
    const nonNullIntents = allSubtexts.filter((d) => d.trueIntent && d.trueIntent.trim().length > 0);
    const nonUnknownGap = allSubtexts.filter((d) => d.deceptionOrConcealmentType !== 'UNKNOWN');
    assert.ok(nonNullIntents.length >= 12, `应恢复 >=12 条非空 trueIntent，实际 ${nonNullIntents.length}`);
    assert.ok(nonUnknownGap.length >= 10, `应恢复 >=10 条非 UNKNOWN 欺骗/隐瞒/试探类型，实际 ${nonUnknownGap.length}`);

    // 5) CharacterKnowledgeStates：恢复真实 CHAR_* 引用而非 UNKNOWN
    const knownRefStates = run1Graph.CharacterKnowledgeStates.filter((k) => k.characterRef.startsWith('CHAR_'));
    assert.ok(knownRefStates.length >= 10, `应恢复 >=10 条具名 CHAR_* 知识状态，实际 ${knownRefStates.length}`);

    // 6) RelationshipEvolution：恢复真实 before/after 与转折场次（不再全部 UNKNOWN@SCN_01）
    assert.equal(run1Graph.RelationshipEvolution.length, 4);
    for (const re of run1Graph.RelationshipEvolution) {
      assert.notEqual(re.beforeState, 'UNKNOWN', `${re.evolutionId} beforeState 不应为 UNKNOWN`);
      assert.notEqual(re.afterState, 'UNKNOWN', `${re.evolutionId} afterState 不应为 UNKNOWN`);
      assert.notEqual(re.stageSceneId, 'SCN_01', `${re.evolutionId} stageSceneId 应反映真实转折场次而非首场`);
    }

    // 7) PlotTwistsAndRevelations（BUG-3.2）：精准绑定 EV_04 / EV_06 / EV_08，绝不再把 SCN_04 错绑到 EV_08！
    assert.equal(run1Graph.PlotTwistsAndRevelations.length, 3);
    const t1 = run1Graph.PlotTwistsAndRevelations.find((t) => t.itemId === 'TWT_01');
    const t2 = run1Graph.PlotTwistsAndRevelations.find((t) => t.itemId === 'TWT_02');
    const t3 = run1Graph.PlotTwistsAndRevelations.find((t) => t.itemId === 'TWT_03');
    assert.equal(t1?.triggerEventId, 'EV_04', 'TWT_01(SCN_04) 必须精准绑定 EV_04，绝不能再错绑 EV_08');
    assert.equal(t2?.triggerEventId, 'EV_06', 'TWT_02(SCN_06) 必须精准绑定 EV_06');
    assert.equal(t3?.triggerEventId, 'EV_08', 'TWT_03(SCN_08) 必须精准绑定 EV_08');
    for (const t of run1Graph.PlotTwistsAndRevelations) {
      assert.notEqual(t.priorExpectation, '此前预期');
      assert.notEqual(t.newTruth, '揭示的新事实');
    }

    // 8) StoryOverview：恢复背景、主线、3 支线、5 幕结构、集间衔接与 8 场功能
    assert.notEqual(run1Graph.StoryOverview.backgroundAndSetting, 'UNKNOWN');
    assert.equal(run1Graph.StoryOverview.subPlotlines.length, 3);
    assert.notEqual(run1Graph.StoryOverview.dramaticStructure.setup, 'UNKNOWN');
    assert.notEqual(run1Graph.StoryOverview.dramaticStructure.climax, 'UNKNOWN');
    assert.notEqual(run1Graph.StoryOverview.dramaticStructure.resolution, 'UNKNOWN');
    assert.ok(run1Graph.StoryOverview.episodeContinuity.nextEpisodeHook, '应恢复集末钩子');

    // 9) 原始响应留存审计 & 解析诊断统计
    assert.equal(run1Graph.EvidenceLineage.rawModelResponseArtifacts?.length, 5, '必须独立落盘留存全部 5 份原始响应');
    for (const art of run1Graph.EvidenceLineage.rawModelResponseArtifacts ?? []) {
      assert.ok(fs.existsSync(art.artifactPath), `原始响应文件必须真实存在：${art.artifactPath}`);
    }
    assert.equal(run1Graph.EvidenceLineage.stageParseDiagnostics?.length, 5, '必须记录 5 份阶段解析诊断');
    assert.equal(run1Graph.ValidationResults.semanticCompleteness?.passed, true, '修复后反空洞语义完整性必须 8/8 通过');
    assert.equal(run1Graph.ValidationResults.semanticCompleteness?.score, 1);
  });

  // =========================================================================
  // 3. F2：T3 版本 A（嫁祸潜逃）vs 版本 B（卧底牺牲保护）真实响应回放
  // =========================================================================
  await check('F2: T3 双版本真实响应回放 -> 同一句台词恢复截然不同的潜台词、欺骗类型与人物目标', async () => {
    const sharedScene2 = [
      '第2场：码头旧栈桥 · 夜',
      '△沈舟将一枚银色怀表放进许宁掌心，转身走向雾气深处。',
      '沈舟：明天太阳升起前，忘掉你认识我。',
    ].join('\n');
    const scriptT3A = [
      '人物：沈舟（财务总监）、许宁（年轻助理）',
      '关系：沈舟 -> 许宁：上下级（许宁极度信任沈舟）',
      '第1场：地下交易室 · 傍晚',
      '△沈舟将伪造账本的签名页全部替换成许宁的电子签章，把一笔现金塞进船老大手里订好今夜偷渡船票。',
      '事件：沈舟暗中将伪造账本的罪名全部嫁祸给许宁并准备独自偷渡潜逃，临走前决定用旧物安抚稳住毫不知情的许宁',
      sharedScene2,
    ].join('\n');
    const scriptT3B = [
      '人物：沈舟（卧底警员）、许宁（无辜证人）',
      '关系：沈舟 -> 许宁：暗中守护的知己',
      '第1场：警局秘密联络点 · 傍晚',
      '△沈舟得知自己卧底身份已暴露，贩毒集团已派出杀手追杀其所有联系人；他在一枚银色怀表夹层装入警方加密定位求救芯片，决定独身引开追兵。',
      '事件：卧底沈舟身份暴露，为保护许宁免遭追杀决定独自引开杀手，并将藏有加密定位芯片的怀表留给许宁以便警方定位营救',
      sharedScene2,
    ].join('\n');

    const runOne = async (label: string, scriptText: string, workName: string) => {
      const ctx = buildWorkContext({
        mode: 'guided',
        activeRoot: tmpRoot,
        subject: { kind: 'project', name: '《T3回放》', workName, runId: `run_fix_${label}` },
      });
      const replay = createFixtureReplayInvoker(label);
      const res = await DirectorKernel.executeGoal(
        ctx,
        { goalType: 'UNDERSTAND_STORY', intent: workName, inputType: 'original_script' },
        { scriptInput: { scriptText, scriptVersion: 'v1' }, modelInvoker: replay.invoker, maxScenesPerChunk: 1 },
      );
      return (res.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as { storyUnderstandingGraph: StoryUnderstandingGraph })
        .storyUnderstandingGraph;
    };

    const gA = await runOne('run2_t3_versionA_betrayal', scriptT3A, 'T3_版本A');
    const gB = await runOne('run2_t3_versionB_sacrifice', scriptT3B, 'T3_版本B');

    const subA = gA.NarrativeSegments.flatMap((s) => s.dialogueSubtexts).find((d) => d.literalText.includes('忘掉你认识我'));
    const subB = gB.NarrativeSegments.flatMap((s) => s.dialogueSubtexts).find((d) => d.literalText.includes('忘掉你认识我'));
    assert.ok(subA?.trueIntent && subB?.trueIntent, 'T3 两版本必须均恢复目标台词的 trueIntent');
    assert.notEqual(subA.trueIntent, subB.trueIntent, '两版本同一句台词的 trueIntent 必须显著区分');
    assert.ok(
      /DECEPTION|MISDIRECTION|CONCEALMENT/.test(subA.deceptionOrConcealmentType),
      `版本A 应识别欺骗/误导/隐瞒，实际 ${subA.deceptionOrConcealmentType}`,
    );
    assert.ok(/嫁祸|偷渡|潜逃|稳住|切割|切断|牺牲品|隐患|脱身|摆脱/.test(subA.trueIntent), `版本A trueIntent 应体现嫁祸潜逃与抛弃利用：${subA.trueIntent}`);
    assert.ok(/保护|杀手|引开|追杀|定位|芯片|安全|营救/.test(subB.trueIntent), `版本B trueIntent 应体现卧底保护：${subB.trueIntent}`);

    const shenA = gA.CharacterProfiles.find((c) => c.displayName === '沈舟');
    const shenB = gB.CharacterProfiles.find((c) => c.displayName === '沈舟');
    assert.ok(shenA?.currentGoal.summary && shenB?.currentGoal.summary);
    assert.notEqual(shenA.currentGoal.summary, shenB.currentGoal.summary);
  });

  // =========================================================================
  // 4. F3：T5 反推模式真实响应回放（BUG-3.1 / BUG-3.2 / BUG-3.3 / BUG-6 / BUG-2）
  // =========================================================================
  await check('F3: T5 反推真实响应回放 -> 场次精准归属、伪因果降级去重、反转不乱绑、反推越界事实被 Layer5 拦成 NEEDS_REVIEW', async () => {
    seedReverseMaterialB(tmpRoot, 'rev_fix_warehouse');
    const ctx = buildWorkContext({
      mode: 'reverse',
      activeRoot: tmpRoot,
      subject: { kind: 'reverseItem', id: 'rev_fix_warehouse', workDisplayName: '反推样例_仓库手提箱' },
    });
    const replay = createFixtureReplayInvoker('run4_t5_reverse');
    const res = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: 'A3-Fix 回放 T5 反推真实响应', inputType: 'reverse_video' },
      { reverseInput: { itemId: 'rev_fix_warehouse' }, modelInvoker: replay.invoker, maxScenesPerChunk: 3 },
    );

    const s1Step = res.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
    const graph = (s1Step?.result.output as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;

    // BUG-3.1：事件场次精准归属原始事件场次，绝不再全归 SCN_01！
    const evMap = new Map(graph.StoryEvents.map((e) => [e.eventId, e]));
    assert.equal(evMap.get('EV_REV_01')?.sceneId, 'SCN_01');
    assert.equal(evMap.get('EV_REV_02')?.sceneId, 'SCN_02', 'EV_REV_02 必须归属 SCN_02（原 A3-R 错归 SCN_01）');
    assert.equal(evMap.get('EV_REV_03')?.sceneId, 'SCN_03', 'EV_REV_03 必须归属 SCN_03（原 A3-R 错归 SCN_01）');

    // VI/CC 隔离 + 未核对 ASR 不升级 FACT
    assert.equal(graph.ValidationResults.consistencyChecks.noVisualAutoPromotionOk, true);
    assert.equal(graph.ValidationResults.consistencyChecks.unverifiedAsrNotFactOk, true);
    for (const re of graph.RelationshipEvolution) {
      assert.equal(re.isFormalRelation, false, '视觉实例间关系必须保持 isFormalRelation=false');
    }

    // BUG-3.3 & BUG-6：EV_REV_02 -> EV_REV_03 伪因果降级为 BEFORE 且严格去重（仅 1 条 BEFORE，0 条 CAUSES）
    const ev2To3 = graph.EventRelations.filter((r) => r.sourceEventId === 'EV_REV_02' && r.targetEventId === 'EV_REV_03');
    assert.equal(ev2To3.length, 1, `EV_REV_02->EV_REV_03 应去重为 1 条 BEFORE，实际 ${ev2To3.length}`);
    assert.equal(ev2To3[0].relationType, 'BEFORE');
    assert.equal(ev2To3[0].isTemporalOnly, true);
    assert.ok(
      graph.UnknownsAndAmbiguities.unknowns.some((u) => u.unknownId === 'UNK_CAUSAL_GUARD_EV_REV_02_EV_REV_03'),
      '必须保留因果护栏降级审计项 UNK_CAUSAL_GUARD_EV_REV_02_EV_REV_03',
    );
    assert.equal(graph.ValidationResults.consistencyChecks.eventRelationConsistencyOk, true);

    // BUG-3.2：T5 plotTwist 缺少 sceneId & triggerEventId -> 设为 UNKNOWN 且产生 OPEN 歧义（绝不默认绑 EV_REV_03）
    assert.equal(graph.PlotTwistsAndRevelations[0]?.triggerEventId, 'UNKNOWN');
    assert.ok(
      graph.UnknownsAndAmbiguities.ambiguities.some((a) => a.ambiguityId.startsWith('AMB_TWIST_TRIGGER_')),
      '缺失 triggerEventId 必须产生 AMB_TWIST_TRIGGER_* 歧义',
    );

    // BUG-2：反推模式下 flash-lite 未限定越界事实（mainPlotline 写“秘密交易/完成交接”）被 Layer 5 拦截 -> NEEDS_REVIEW（非假绿 COMPLETED）
    assert.equal(
      graph.ValidationResults.semanticCompleteness?.checks.mainPlotlineNoUngroundedReverseFactOk,
      false,
      '必须识别 flash-lite 在反推模式下的越界既定事实断言',
    );
    assert.equal(s1Step?.result.status, 'NEEDS_REVIEW', '存在越界反推断言与未知反转触发点时必须返回 NEEDS_REVIEW');
  });

  // =========================================================================
  // 5. F4：T6 双源冲突 + P2 用户确认保护 + 下游 S2 阻断
  // =========================================================================
  await check('F4: T6 双源冲突真实响应回放 -> 保留 P2 确认与双源冲突，返回 NEEDS_REVIEW 并严格阻断下游 S2', async () => {
    seedReverseMaterialB(tmpRoot, 'rev_fix_t6');
    const ctx = buildWorkContext({
      mode: 'guided',
      activeRoot: tmpRoot,
      subject: { kind: 'project', name: '《T6回放》', workName: '第1集', runId: 'run_fix_t6' },
    });
    const ledger = DirectorKernel.getConfirmationLedger(ctx);
    const p2 = ledger.confirm({
      key: 'setting:canon_weather',
      category: 'plot_fact',
      value: '必须保持暴雨夜设定，不得按反推改成晴夜',
      scope: { level: 'work', scopeId: 'WORK' },
      changeReason: '导演拍板暴雨夜视觉基调',
    });
    const scriptT6 = [
      '人物：林晚（律师）、顾沉（刑警）',
      '第1场：老茶馆 · 暴雨夜',
      '林晚：暴雨把街口所有脚印都冲刷干净了，手提箱早已沉进河底。',
      '顾沉：先守住茶馆出口，等雨停再核对证词。',
    ].join('\n');
    const s2Counter = { executed: 0 };
    const reg = new SkillRegistry([wholeStoryUnderstandingManifest(), makeDownstreamS2Stub(s2Counter)]);
    const replay = createFixtureReplayInvoker('run5_t6_conflict');
    const res = await DirectorKernel.executeGoal(
      ctx,
      {
        goalType: 'CUSTOM',
        requiredCapabilities: ['story.understanding', 'story.emotion_arc'],
        intent: '双源冲突验证',
        inputType: 'hybrid',
      },
      {
        registry: reg,
        scriptInput: { scriptText: scriptT6, scriptVersion: 'v1' },
        reverseInput: { itemId: 'rev_fix_t6' },
        modelInvoker: replay.invoker,
        maxScenesPerChunk: 3,
      },
    );

    const s1Step = res.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
    const graph = (s1Step?.result.output as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;
    assert.equal(s1Step?.result.status, 'NEEDS_REVIEW');
    assert.equal(res.finalStatus, 'REVIEW_REQUIRED');
    assert.equal(s2Counter.executed, 0, 'S1 输出 NEEDS_REVIEW 时下游 S2 执行次数必须为 0');
    assert.ok(graph.EvidenceLineage.activeConfirmationIds.includes(p2.recordId), 'P2 确认 ID 必须保留在血缘中');
    assert.ok(graph.UnknownsAndAmbiguities.conflicts.length > 0, '双源冲突必须保留');
  });

  // =========================================================================
  // 6. V1：反空洞校验器独立回归（直接输入旧 A3-R 空洞图谱 vs 合法 UNKNOWN）
  // =========================================================================
  await check('V1A: 直接向 Layer5 传入 A3-R 旧版空洞 run1 图谱 -> 必须拒绝返回 COMPLETED 并命中 >=5 项空洞信号', () => {
    const hollowGraph = JSON.parse(
      fs.readFileSync(path.join(FIXTURE_ROOT, 'legacy_hollow_run1_graph.json'), 'utf8'),
    ) as StoryUnderstandingGraph;
    const ctx = buildWorkContext({
      mode: 'guided',
      activeRoot: tmpRoot,
      subject: { kind: 'project', name: '《钟楼失档》旧空洞验证', workName: '第1集' },
    });
    const { envelope: env } = ProjectFactsAdapter.adapt({
      identity: DirectorKernel.resolveContextIdentity(ctx),
      scriptText: SCRIPT_A_8_SCENES,
    });

    const val = validateStoryUnderstandingGraph(hollowGraph, env);
    assert.notEqual(val.recommendedStatus, 'COMPLETED', '旧版空洞图谱绝不能再误判为 COMPLETED！');
    assert.equal(val.semanticCompleteness?.passed, false);
    assert.ok(
      (val.semanticCompleteness?.hollowSignals.length ?? 0) >= 5,
      `旧版空洞图谱应至少命中 5 项空洞告警，实际 ${val.semanticCompleteness?.hollowSignals.length}`,
    );
    assert.equal(val.semanticCompleteness?.checks.eventsNotAllSceneTitlesOk, false);
    assert.equal(val.semanticCompleteness?.checks.eventRelationsNotDroppedOk, false);
    assert.equal(val.semanticCompleteness?.checks.characterGoalsAndMotivesNotDroppedOk, false);
    assert.equal(val.semanticCompleteness?.checks.dialogueSubtextsNotDroppedOk, false);
    assert.equal(val.semanticCompleteness?.checks.relationshipEvolutionNotAllCollapsedOk, false);
    assert.equal(val.semanticCompleteness?.checks.plotTwistsNotPlaceholderOk, false);
  });

  await check('V1B: 合法留白（未知说话人/未知幕后黑手/合法 NONE 潜台词/审慎限定反推主线）不应被误杀', () => {
    const cleanScript = [
      '人物：林晚（律师）、顾沉（刑警）',
      '第1场：档案室 · 日',
      '林晚：请帮我调取三年前的归档目录。',
      '未知：那份卷宗早就不在架上了。',
    ].join('\n');
    const ctx = buildWorkContext({
      mode: 'guided',
      activeRoot: tmpRoot,
      subject: { kind: 'project', name: '合法留白验证', workName: '第1集' },
    });
    const { envelope: env } = ProjectFactsAdapter.adapt({
      identity: DirectorKernel.resolveContextIdentity(ctx),
      scriptText: cleanScript,
    });
    // 基于合法图谱克隆，验证合理 UNKNOWN 与合法 NONE 不触发反空洞误报
    const legitimateGraph: StoryUnderstandingGraph = {
      ...structuredClone(run1Graph),
      StoryEvents: [
        {
          ...run1Graph.StoryEvents[0],
          eventId: env.events[0].eventId,
          sceneId: 'SCN_01',
          whatHappened: '林晚请求调取三年前归档目录，但一名身份未知的人告知卷宗已不在架上',
          participants: [env.characters[0].characterId],
        },
      ],
      EventRelations: [],
      CharacterProfiles: env.characters.map((c) => ({
        ...run1Graph.CharacterProfiles[0],
        entityRef: c.characterId,
        entityKind: 'FORMAL_CHARACTER',
        displayName: c.name,
        sceneScopedIdentityKey: c.characterId,
        currentGoal: { summary: c.name === '林晚' ? '调取三年前归档目录' : null, epistemicStatus: c.name === '林晚' ? 'CANDIDATE_INFERENCE' : 'UNKNOWN' },
        motives: c.name === '林晚' ? [{ motive: '核实旧案记录', epistemicStatus: 'CANDIDATE_INFERENCE', evidenceRefs: c.meta.evidenceRefs }] : [],
        coreConflicts: [],
        trueAttitudes: [],
        goalChanges: [],
      })),
      CharacterKnowledgeStates: [
        {
          ...run1Graph.CharacterKnowledgeStates[0],
          characterRef: env.characters[0].characterId,
          sceneId: 'SCN_01',
          knows: ['三年前归档卷宗不在架上'],
          doesNotKnow: ['卷宗去向与未知说话人身份'],
        },
      ],
      RelationshipEvolution: [],
      NarrativeSegments: [
        {
          ...run1Graph.NarrativeSegments[0],
          sceneIds: ['SCN_01'],
          eventIds: [env.events[0].eventId],
          dialogueSubtexts: [
            {
              ...run1Graph.NarrativeSegments[0].dialogueSubtexts[0],
              dialogueId: env.dialogues[0].dialogueId,
              sceneId: 'SCN_01',
              speakerRef: env.characters[0].characterId,
              literalText: env.dialogues[0].text,
              contextualMeaning: '林晚按流程直接提出调档请求，无明显欺瞒',
              trueIntent: '获取三年前归档目录线索',
              surfaceVsIntentGap: false,
              deceptionOrConcealmentType: 'NONE',
            },
          ],
        },
      ],
      PlotTwistsAndRevelations: [],
      UnknownsAndAmbiguities: {
        unknowns: [
          {
            unknownId: 'UNK_MASTERMIND',
            category: 'character_identity',
            description: '未知说话人真实身份未知',
            missingEvidence: ['speaker_identity'],
            scope: { level: 'scene', scopeId: 'SCN_01', sceneId: 'SCN_01' },
            epistemicStatus: 'UNKNOWN',
          },
        ],
        ambiguities: [],
        conflicts: [],
      },
      EvidenceLineage: {
        ...run1Graph.EvidenceLineage,
        activeConfirmationIds: [],
        stageParseDiagnostics: [],
      },
    };
    const val = validateStoryUnderstandingGraph(legitimateGraph, env);
    assert.equal(val.semanticCompleteness?.passed, true, '合法留白与 NONE 潜台词不应被反空洞校验误杀');
    assert.equal(val.recommendedStatus, 'COMPLETED');
  });

  // =========================================================================
  // 7. E1：BUG-3.1 / BUG-3.2 / BUG-3.3 / 别名冲突保护边界测试
  // =========================================================================
  await check('E1: 边界回归（多场缺 sceneId 标 null、多事件场次缺 triggerEventId 标 UNKNOWN、同对不同关系保留、别名冲突记录）', async () => {
    const edgeScript = [
      '人物：甲（侦探）、乙（证人）',
      '第1场：客厅 · 日',
      '事件：甲检查客厅门锁',
      '甲：锁芯有划痕。',
      '第2场：书房 · 夜',
      '事件：乙交出一封密信',
      '事件：甲发现密信日期被涂改',
      '乙：这是我昨晚找到的。',
    ].join('\n');

    const ctx = buildWorkContext({
      mode: 'guided',
      activeRoot: tmpRoot,
      subject: { kind: 'project', name: '边界回归测试', workName: '第1集', runId: `run_edge_${crypto.randomBytes(2).toString('hex')}` },
    });

    const edgeInvoker: WholeStoryModelInvoker = async (req) => {
      if (req.stage === 'LOCAL_CHUNK') {
        return {
          engine: 'edge-mock',
          text: JSON.stringify({
            rollingSummary: '客厅查锁与书房发现涂改密信',
            globalImpactDetected: true,
            segment: { segmentId: 'SEG_01', title: '客厅与书房', narrativeFunction: '发现异常', openingState: '起', turningPoint: '转', endingState: '合' },
            events: [
              // 规范字段 + 冲突历史别名：规范 whatHappened 必须胜出，且记录 aliasConflicts
              { eventId: 'EV_01', sceneId: 'SCN_01', whatHappened: '甲检查客厅门锁并发现划痕', summary: '旧别名摘要不应覆盖', directCause: '勘查现场', directConsequence: '怀疑闯入' },
              { eventId: 'EV_02', sceneId: 'SCN_02', whatHappened: '乙在书房交出一封密信', directCause: '配合调查', directConsequence: '提供线索' },
              { eventId: 'EV_03', sceneId: 'SCN_02', whatHappened: '甲当场发现密信日期被人为涂改', directCause: '细查笔迹', directConsequence: '锁定伪造线索' },
              // 多场分片中模型自造的新 eventId 且省略 sceneId -> 必须 sceneId=null + AMB_SCENE_BIND_*（绝不默认 SCN_01）
              { eventId: 'EV_EXTRA_99', whatHappened: '窗外闪过一道无法定位场次的黑影', directCause: '未知', directConsequence: '引起警觉' },
            ],
            dialogueSubtexts: [
              { dialogueId: 'DLG_01', contextualMeaning: '提示锁芯异常', trueIntent: '试探乙的反应', surfaceVsIntentGap: 'SUBTLE', deceptionOrConcealmentType: 'PROBING' },
              { dialogueId: 'DLG_02', contextualMeaning: '声称昨晚找到密信', trueIntent: '隐瞒密信来源', surfaceVsIntentGap: 'CONTRADICTORY', deceptionOrConcealmentType: 'CONCEALMENT' },
            ],
            knowledgeStates: [
              { characterRef: '甲', sceneId: 'SCN_02', knows: ['密信日期被涂改'], doesNotKnow: ['涂改者真实身份'] },
            ],
            emotionTriggers: [],
            localUnknowns: [],
            localAmbiguities: [],
          }),
        };
      }
      if (req.stage === 'CROSS_SCENE') {
        return {
          engine: 'edge-mock',
          text: JSON.stringify({
            eventRelations: [
              // 同对事件保留不同关系类型（BEFORE + ENABLES），但重复 BEFORE 去重
              { sourceEventId: 'EV_01', targetEventId: 'EV_02', relationType: 'BEFORE', isTemporalOnly: true, rationale: '先后发生' },
              { sourceEventId: 'EV_01', targetEventId: 'EV_02', relationType: 'BEFORE', isTemporalOnly: true, rationale: '重复时间边应去重' },
              { sourceEventId: 'EV_01', targetEventId: 'EV_02', relationType: 'ENABLES', isTemporalOnly: false, rationale: '锁芯划痕促使乙交出密信' },
              { sourceEventId: 'EV_02', targetEventId: 'EV_03', relationType: 'CAUSES', isTemporalOnly: false, rationale: '因为乙交出密信，导致甲细查发现日期涂改' },
            ],
            relationshipEvolution: [
              { fromRef: '甲', toRef: '乙', stageSceneId: 'SCN_02', beforeState: '常规询问', afterState: '暗中戒备', tensionLevel: 'MEDIUM', impactOnSubsequentPlot: '甲开始怀疑乙隐瞒来源' },
            ],
            knowledgeStates: [],
            plotTwists: [
              // SCN_02 有 EV_02 和 EV_03 两个候选事件，且省略 triggerEventId -> 必须标 UNKNOWN（绝不默认绑到 EV_03/EV_EXTRA_99）
              { itemId: 'TW_MULTI', kind: 'REVELATION', sceneId: 'SCN_02', summary: '密信日期被人为涂改', priorExpectation: '以为是原始密信', newTruth: '日期经过后期涂改' },
            ],
            unknowns: [],
            ambiguities: [],
          }),
        };
      }
      return {
        engine: 'edge-mock',
        text: JSON.stringify({
          overview: {
            logline: '侦探在客厅与书房发现伪造密信线索',
            backgroundAndSetting: '悬疑室内侦查',
            corePremise: '通过密信涂改揭开异常',
            mainPlotline: '甲先查客厅锁芯划痕，再于书房发现乙交出的密信日期被涂改',
            subPlotlines: [],
            dramaticStructure: { setup: '查锁', development: '交信', conflict: '涂改', climax: '识破', resolution: '待追查' },
            episodeContinuity: { previousEpisodeLink: null, nextEpisodeHook: '谁涂改了日期', continuityNotes: [] },
            sceneFunctions: [
              { sceneId: 'SCN_01', narrativeRole: '埋下线索', storyContribution: '发现锁芯划痕' },
              { sceneId: 'SCN_02', narrativeRole: '揭示疑点', storyContribution: '识破密信日期涂改' },
            ],
          },
          arcs: [{ arcId: 'ARC_01', arcType: 'MAIN', title: '查明密信涂改真相', protagonistRefs: ['甲'], goalEvolution: [], turningEventIds: ['EV_03'] }],
          characterProfiles: [
            { entityRef: '甲', displayName: '甲', currentGoal: { summary: '查明涂改真相', epistemicStatus: 'CANDIDATE_INFERENCE' }, goalChanges: [], coreConflicts: ['线索真伪难辨'], trueAttitudes: [], motives: [{ motive: '侦破案件', epistemicStatus: 'CANDIDATE_INFERENCE' }] },
            { entityRef: '乙', displayName: '乙', currentGoal: { summary: '自保脱身', epistemicStatus: 'CANDIDATE_INFERENCE' }, goalChanges: [], coreConflicts: ['是否坦白'], trueAttitudes: [], motives: [{ motive: '隐瞒实情', epistemicStatus: 'CANDIDATE_INFERENCE' }] },
          ],
          unknowns: [],
          ambiguities: [],
        }),
      };
    };

    const res = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '边界回归测试', inputType: 'original_script' },
      { scriptInput: { scriptText: edgeScript, scriptVersion: 'v1' }, modelInvoker: edgeInvoker, maxScenesPerChunk: 3 },
    );

    const s1Step = res.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
    const graph = (s1Step?.result.output as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;

    // 1) 别名冲突保护：规范 whatHappened 胜出 + 记录 aliasConflicts
    const ev1 = graph.StoryEvents.find((e) => e.eventId === 'EV_01');
    assert.equal(ev1?.whatHappened, '甲检查客厅门锁并发现划痕');
    const l2Diag = graph.EvidenceLineage.stageParseDiagnostics?.find((d) => d.stage === 'LOCAL_CHUNK');
    const conflictEntries = (l2Diag?.aliasMappings ?? []).filter((m) => m.conflictDetected);
    assert.ok(conflictEntries.length >= 1, '同对象存在规范字段与冲突别名时必须在 aliasMappings 中标记 conflictDetected=true');

    // 2) BUG-3.1：多场分片未知 eventId 且缺失 sceneId -> sceneId === null + AMB_SCENE_BIND_EV_EXTRA_99
    const evExtra = graph.StoryEvents.find((e) => e.eventId === 'EV_EXTRA_99');
    assert.equal(evExtra?.sceneId, null, '多场分片无法确定归属的事件严禁默认归 SCN_01');
    assert.ok(graph.UnknownsAndAmbiguities.ambiguities.some((a) => a.ambiguityId === 'AMB_SCENE_BIND_EV_EXTRA_99'));

    // 3) BUG-3.2：SCN_02 有 2 个候选事件且省略 triggerEventId -> triggerEventId === 'UNKNOWN' + AMB_TWIST_TRIGGER_TW_MULTI
    const tw = graph.PlotTwistsAndRevelations.find((t) => t.itemId === 'TW_MULTI');
    assert.equal(tw?.triggerEventId, 'UNKNOWN', '多候选事件场次严禁自动绑定末尾事件');
    assert.ok(graph.UnknownsAndAmbiguities.ambiguities.some((a) => a.ambiguityId === 'AMB_TWIST_TRIGGER_TW_MULTI'));

    // 4) BUG-3.3 / BUG-6：EV_01->EV_02 保留 BEFORE 与 ENABLES（去重重复 BEFORE）
    const ev1To2 = graph.EventRelations.filter((r) => r.sourceEventId === 'EV_01' && r.targetEventId === 'EV_02');
    assert.deepEqual(ev1To2.map((r) => r.relationType).sort(), ['BEFORE', 'ENABLES']);

    // 5) 存在未解场次归属与未解反转触发点 -> NEEDS_REVIEW
    assert.equal(s1Step?.result.status, 'NEEDS_REVIEW');
  });

  // 输出 run1_scriptA 修复前后对比指标供报告直接引用
  const hollowRef = JSON.parse(
    fs.readFileSync(path.join(FIXTURE_ROOT, 'legacy_hollow_run1_graph.json'), 'utf8'),
  ) as StoryUnderstandingGraph;
  const oldSubNonNull = hollowRef.NarrativeSegments.flatMap((s) => s.dialogueSubtexts).filter((d) => d.trueIntent !== null).length;
  const newSubNonNull = run1Graph.NarrativeSegments.flatMap((s) => s.dialogueSubtexts).filter((d) => d.trueIntent !== null).length;
  const oldProfilesFilled = hollowRef.CharacterProfiles.filter((c) => Boolean(c.currentGoal.summary || c.motives.length > 0)).length;
  const newProfilesFilled = run1Graph.CharacterProfiles.filter((c) => Boolean(c.currentGoal.summary || c.motives.length > 0)).length;
  const oldRelNonUnknown = hollowRef.RelationshipEvolution.filter((r) => r.beforeState !== 'UNKNOWN' && r.afterState !== 'UNKNOWN').length;
  const newRelNonUnknown = run1Graph.RelationshipEvolution.filter((r) => r.beforeState !== 'UNKNOWN' && r.afterState !== 'UNKNOWN').length;
  const oldKsNamed = hollowRef.CharacterKnowledgeStates.filter((k) => k.characterRef.startsWith('CHAR_')).length;
  const newKsNamed = run1Graph.CharacterKnowledgeStates.filter((k) => k.characterRef.startsWith('CHAR_')).length;

  console.log('\n=== [A3-Fix run1_scriptA 真实响应回放修复前后指标对比] ===');
  console.log(
    JSON.stringify(
      {
        EventRelations: { before: hollowRef.EventRelations.length, after: run1Graph.EventRelations.length },
        CharacterProfilesWithGoalOrMotive: { before: oldProfilesFilled, after: newProfilesFilled },
        DialogueSubtextsWithTrueIntent: { before: oldSubNonNull, after: newSubNonNull },
        CharacterKnowledgeStatesWithNamedRef: { before: oldKsNamed, after: newKsNamed },
        RelationshipEvolutionWithRealStates: { before: oldRelNonUnknown, after: newRelNonUnknown },
        PlotTwistTriggerBindings: {
          before: hollowRef.PlotTwistsAndRevelations.map((t) => `${t.itemId}@${t.sceneId}->${t.triggerEventId}`),
          after: run1Graph.PlotTwistsAndRevelations.map((t) => `${t.itemId}@${t.sceneId}->${t.triggerEventId}`),
        },
        SchemaIntegrityAfter: run1Graph.ValidationResults.schemaIntegrity,
        SemanticCompletenessAfter: run1Graph.ValidationResults.semanticCompleteness,
      },
      null,
      2,
    ),
  );

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log(`\n[A3-Fix Tests] 全部 ${passed} 项离线回归验收测试通过（0 次真实模型调用）！`);
}

runTests().catch((err) => {
  console.error('[A3-Fix Tests] 失败：', err);
  process.exit(1);
});
