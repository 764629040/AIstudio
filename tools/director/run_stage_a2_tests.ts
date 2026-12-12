/**
 * AIstudio V2 阶段 A2 离线自动化验收套件（A2-01 ~ A2-13）。
 *
 * 纪律：
 * - 0 真实大模型调用；
 * - 全部运行于系统临时目录（os.tmpdir），绝不读写正式剧库；
 * - 覆盖项目身份与中文目录、重命名不变、多作品隔离、剧本/反推双源统一适配、
 *   缺证据 UNKNOWN、视觉实例防升级、用户确认账本防覆写/更新/撤销、
 *   关键歧义门禁（首次<=3）、局部修改精准 scope、SHA256 来源版本追踪、A1/P0-C 兼容。
 *
 * 用法：GEMINI_API_KEY="" GOOGLE_API_KEY="" npx tsx tools/director/run_stage_a2_tests.ts
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DirectorKernel,
  MAX_PROACTIVE_CORE_AMBIGUITIES,
  ProjectFactsAdapter,
  ProjectIdentityError,
  ProjectIdentityResolver,
  ReverseFactsAdapter,
  SkillRegistry,
  UserConfirmationLedger,
  buildRegistry,
  buildWorkContext,
  canOverrideAuthority,
  compareAuthority,
  loadAuditTask,
  mergeScriptAndReverseEnvelopes,
  planTask,
  sha256File,
  succeedResult,
  type SkillManifest,
  type UnifiedStoryFactsEnvelope,
} from '../../server/director/index.ts';
import { KernelError } from '../../server/director/kernel.ts';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aistudio-stage-a2-'));
const checks: Array<[string, boolean, string]> = [];

function check(id: string, ok: boolean, detail: string): void {
  checks.push([id, ok, detail]);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} — ${detail}`);
}

function makeTestSkill(params: {
  skillId: string;
  capabilities: string[];
  dependsOn?: string[];
  evidenceRequirements?: string[];
  applicableConditions?: string[];
  handler: NonNullable<SkillManifest['handler']>;
}): SkillManifest {
  return {
    skillId: params.skillId,
    name: params.skillId,
    responsibility: `A2 离线测试技能：${params.skillId}`,
    version: '1.0.0',
    zone: 'executable',
    source: { kind: 'builtin', ref: 'stage_a2_test' },
    status: 'active',
    enabled: true,
    tags: [...params.capabilities],
    capabilities: params.capabilities,
    dependsOn: params.dependsOn ?? [],
    evidenceRequirements: params.evidenceRequirements ?? [],
    applicableConditions: params.applicableConditions ?? [],
    inputs: {},
    outputs: {},
    failurePolicy: {
      onFailure: 'FAILED',
      onInsufficientEvidence: 'INSUFFICIENT_EVIDENCE',
      onNeedsReview: 'NEEDS_REVIEW',
      maxRetries: 0,
    },
    handler: params.handler,
  };
}

// ---- A2-01 中文项目名称创建身份 + 路径安全拦截 -------------------------------

function testA2_01_ChineseIdentityAndPathSecurity(): void {
  const resolver = new ProjectIdentityResolver(tmpRoot);
  const w1Run1 = resolver.resolveWork({
    displayName: '《雨夜对峙》',
    workDisplayName: '第1集：茶馆旧案',
    workKind: 'original_script',
  });
  const w1Run2 = resolver.resolveWork({
    displayName: '《雨夜对峙》',
    workDisplayName: '第1集：茶馆旧案',
    workKind: 'original_script',
  });

  // 也验证经由 buildWorkContext 传入中文项目名
  const ctx = buildWorkContext({
    mode: 'guided',
    activeRoot: tmpRoot,
    subject: { kind: 'project', name: '《雨夜对峙》', workName: '第1集：茶馆旧案' },
  });

  // 严格路径穿越与非法字符必须被拒绝（绝不靠取消安全检查实现中文支持）
  const badNames = ['../逃逸项目', '正常/子路径', '非法\\反斜杠', '含\x00空字节', '..', 'CON'];
  let allRejected = true;
  for (const bad of badNames) {
    try {
      resolver.resolveProject({ displayName: bad });
      allRejected = false;
    } catch (e) {
      if (!(e instanceof ProjectIdentityError)) allRejected = false;
    }
  }
  let ctxBadRejected = false;
  try {
    buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: '../非法目录' } });
  } catch (e) {
    ctxBadRejected = e instanceof KernelError && e.code === 'INVALID_CONTEXT';
  }

  const markerExists = fs.existsSync(path.join(tmpRoot, '《雨夜对峙》', '.director_identity.json'));
  const ok =
    w1Run1.projectId.startsWith('prj_') &&
    w1Run1.workId.startsWith('wrk_') &&
    w1Run1.runId.startsWith('run_') &&
    w1Run1.projectId === w1Run2.projectId &&
    w1Run1.workId === w1Run2.workId &&
    w1Run1.runId !== w1Run2.runId &&
    ctx.identity?.projectId === w1Run1.projectId &&
    ctx.identity?.workId === w1Run1.workId &&
    /^[A-Za-z0-9_-]+$/.test(ctx.auditKey) &&
    markerExists &&
    allRejected &&
    ctxBadRejected;

  check(
    'A2-01 中文项目名称创建身份',
    ok,
    `projectId=${w1Run1.projectId}, workId=${w1Run1.workId}, run1!=run2=${w1Run1.runId !== w1Run2.runId}, pathTraversalBlocked=${allRejected && ctxBadRejected}`,
  );
}

// ---- A2-02 项目重命名（projectId 不变 + 外部重命名恢复 + 冲突拦截） ---------

function testA2_02_ProjectRenamePreservesId(): void {
  const resolver = new ProjectIdentityResolver(tmpRoot);
  const initial = resolver.resolveWork({
    displayName: '《夜色证词》',
    workDisplayName: '第1集',
  });

  // 1. 通过 API 正式重命名（含物理目录重命名）
  const renamed = resolver.renameProject(initial.projectId, '《旧城回响》', { renameDirectory: true });
  const afterApiRename = resolver.resolveWork({
    displayName: '《旧城回响》',
    workDisplayName: '第1集',
  });

  // 2. 模拟用户外部直接 mv 中文目录（通过目录内 .director_identity.json 恢复同一 projectId）
  fs.renameSync(path.join(tmpRoot, '《旧城回响》'), path.join(tmpRoot, '《雾港旧案》'));
  const afterDiskRename = resolver.resolveWork({
    displayName: '《雾港旧案》',
    workDisplayName: '第1集',
  });

  // 3. 模拟目录克隆造成的同 projectId 身份冲突检测
  const clonedDir = path.join(tmpRoot, '《雾港旧案_克隆》');
  fs.cpSync(path.join(tmpRoot, '《雾港旧案》'), clonedDir, { recursive: true });
  let collisionCaught = false;
  try {
    resolver.resolveProject({ displayName: '《雾港旧案_克隆》' });
  } catch (e) {
    collisionCaught = e instanceof ProjectIdentityError && e.code === 'IDENTITY_CONFLICT';
  }

  const ok =
    renamed.projectId === initial.projectId &&
    afterApiRename.projectId === initial.projectId &&
    afterApiRename.workId === initial.workId &&
    afterDiskRename.projectId === initial.projectId &&
    afterDiskRename.workId === initial.workId &&
    afterDiskRename.projectDisplayName === '《雾港旧案》' &&
    collisionCaught;

  check(
    'A2-02 项目重命名',
    ok,
    `projectId不变=${initial.projectId}, workId不变=${initial.workId}, 外部mv恢复=true, 冲突拦截=${collisionCaught}`,
  );
}

// ---- A2-03 不同作品数据隔离（无串读、无覆盖、拒绝跨项目访问） ---------------

function testA2_03_WorkDataIsolation(): void {
  const resolver = new ProjectIdentityResolver(tmpRoot);
  const workA = resolver.resolveWork({ displayName: '《双线迷局》', workDisplayName: '第1集' });
  const workB = resolver.resolveWork({ displayName: '《双线迷局》', workDisplayName: '第2集' });
  const otherProjWork = resolver.resolveWork({ displayName: '《另一部剧》', workDisplayName: '第1集' });

  const ledgerA = new UserConfirmationLedger(workA);
  const ledgerB = new UserConfirmationLedger(workB);
  ledgerA.confirm({
    key: 'plot:core_secret',
    category: 'plot_fact',
    value: '第1集秘密：账本藏在钟表里',
    scope: { level: 'work', scopeId: 'WORK' },
    changeReason: '用户确认第1集设定',
  });
  ledgerB.confirm({
    key: 'plot:core_secret',
    category: 'plot_fact',
    value: '第2集秘密：证人在码头失踪',
    scope: { level: 'work', scopeId: 'WORK' },
    changeReason: '用户确认第2集设定',
  });

  // 重新从磁盘读取，确认零串读、零覆盖
  const reloadA = new UserConfirmationLedger(workA).getActive('plot:core_secret')?.value;
  const reloadB = new UserConfirmationLedger(workB).getActive('plot:core_secret')?.value;
  const reloadOther = new UserConfirmationLedger(otherProjWork).getActive('plot:core_secret');

  // 尝试用 otherProjWork 的 projectId 访问 workA 的 workId，必须被 CROSS_WORK_ACCESS 拒绝
  let crossRejected = false;
  try {
    resolver.assertWorkOwnership(otherProjWork.projectId, workA.workId);
  } catch (e) {
    crossRejected = e instanceof ProjectIdentityError && e.code === 'CROSS_WORK_ACCESS';
  }

  let resolveCrossRejected = false;
  try {
    resolver.resolveWork({ projectId: otherProjWork.projectId, workId: workA.workId });
  } catch (e) {
    resolveCrossRejected = e instanceof ProjectIdentityError && e.code === 'CROSS_WORK_ACCESS';
  }

  const ok =
    workA.projectId === workB.projectId &&
    workA.workId !== workB.workId &&
    workA.workStorageDir !== workB.workStorageDir &&
    reloadA === '第1集秘密：账本藏在钟表里' &&
    reloadB === '第2集秘密：证人在码头失踪' &&
    reloadOther === null &&
    crossRejected &&
    resolveCrossRejected;

  check(
    'A2-03 不同作品数据隔离',
    ok,
    `sameProject=${workA.projectId === workB.projectId}, distinctWorkIds=${workA.workId !== workB.workId}, crossBlocked=${crossRejected && resolveCrossRejected}`,
  );
}

// ---- A2-04 原始剧本适配（经由 Adapter 与 DirectorKernel.executeGoal） -------

async function testA2_04_OriginalScriptAdapt(): Promise<void> {
  const ctx = buildWorkContext({
    mode: 'guided',
    activeRoot: tmpRoot,
    subject: { kind: 'project', name: '《雨夜法庭》', workName: '第1集剧本' },
  });
  const scriptDir = path.join(ctx.identity!.projectDirPath, '01_剧本');
  fs.mkdirSync(scriptDir, { recursive: true });
  const scriptPath = path.join(scriptDir, 'ep01.md');
  const scriptContent = [
    '人物：林晚（女主，辩护律师）、顾沉（男主，刑警队长）',
    '人物关系：林晚 -> 顾沉：前未婚夫妻（三年前旧案决裂）',
    '用户设定：视觉风格=冷峻写实悬疑',
    '',
    '第1场：老旧茶馆 · 雨夜',
    '△暴雨敲打窗棂，林晚把泛黄档案袋推过桌面。',
    '林晚（克制低声）：三年前那份物证，你一直压在抽屉里。',
    '顾沉（喉结滚动）：如果我交出去，你活不过今晚。',
    '事件：林晚当面质问顾沉隐瞒三年前物证',
    '',
    '第2场：警局走廊 · 深夜',
    '△顾沉转身离开，手紧握录音笔。',
    '顾沉：天亮前我会给你答案。',
  ].join('\n');
  fs.writeFileSync(scriptPath, scriptContent, 'utf8');

  let receivedEnvelope: UnifiedStoryFactsEnvelope | undefined;
  const s1 = makeTestSkill({
    skillId: 'test:a2-s1-story',
    capabilities: ['story.facts_adapt', 'story.understanding'],
    evidenceRequirements: ['script_text'],
    handler: async (execCtx) => {
      receivedEnvelope = execCtx.inputs.factsEnvelope as UnifiedStoryFactsEnvelope;
      return succeedResult(s1, {
        output: { sceneCount: receivedEnvelope.scenes.length, charCount: receivedEnvelope.characters.length },
        evidence: [],
        confidence: 0.95,
      });
    },
  });
  const reg = new SkillRegistry([s1]);

  const res = await DirectorKernel.executeGoal(
    ctx,
    {
      taskId: 'a2_04_script_adapt',
      goalType: 'UNDERSTAND_STORY',
      intent: '适配原始剧本并理解完整故事事实',
      inputType: 'original_script',
    },
    {
      registry: reg,
      scriptInput: {
        scriptFilePath: scriptPath,
        scriptVersion: 'v1.0',
      },
    },
  );

  const env = res.factsEnvelope!;
  const expectedSha = sha256File(scriptPath).sha256;
  const ok =
    res.finalStatus === 'COMPLETED' &&
    Boolean(receivedEnvelope) &&
    env.sourceSummary.primaryInputKind === 'original_script' &&
    env.sourceSummary.sources[0]?.sha256 === expectedSha &&
    env.scenes.length === 2 &&
    env.scenes[0].location === '老旧茶馆' &&
    env.scenes[0].timeOfDay === '雨夜' &&
    env.characters.length === 2 &&
    env.characterRelations.length === 1 &&
    env.characterRelations[0].isFormalRelation === true &&
    env.dialogues.length === 3 &&
    env.dialogues.every((d) => d.meta.authorityLevel === 'P3_ORIGINAL_SCRIPT_OR_OFFICIAL_ASSET' && d.meta.epistemicStatus === 'FACT') &&
    env.actions.length >= 2 &&
    env.events.length >= 2 &&
    env.explicitUserSettings.some((s) => s.key === '视觉风格') &&
    Object.values(env.integrityChecks).every(Boolean);

  check(
    'A2-04 原始剧本适配',
    ok,
    `scenes=${env.scenes.length}, chars=${env.characters.length}, rels=${env.characterRelations.length}, dlgs=${env.dialogues.length}, shaMatch=${env.sourceSummary.sources[0]?.sha256 === expectedSha}`,
  );
}

// ---- 创建隔离反推测试素材夹（合成 JSON，不碰正式剧库） ----------------------

function createSyntheticReverseFixture(itemId: string, opts: { hasAudio: boolean; withPlotUnderstanding: boolean }): {
  itemDir: string;
  analysisSha: string;
} {
  const itemDir = path.join(tmpRoot, '.director_reverse_lab', itemId);
  const runDir = path.join(itemDir, 'skills', 'run_synth_001');
  fs.mkdirSync(path.join(runDir, 'shot-boundary'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'scene-segmentation'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'dialogue-context'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'story-beats'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'character-continuity'), { recursive: true });
  if (opts.withPlotUnderstanding) {
    fs.mkdirSync(path.join(runDir, 'plot-event-understanding'), { recursive: true });
  }

  fs.writeFileSync(path.join(itemDir, 'source.mp4'), Buffer.from(`SYNTH_MP4_${itemId}`));
  const analysisPath = path.join(itemDir, 'analysis.json');
  fs.writeFileSync(
    analysisPath,
    JSON.stringify({ id: itemId, title: '合成反推片段', probe: { duration: 10.5, fps: 25, hasAudio: opts.hasAudio } }, null, 2),
  );
  fs.writeFileSync(
    path.join(runDir, '_skill_run.json'),
    JSON.stringify({ runId: 'run_synth_001', itemId, status: 'COMPLETED' }, null, 2),
  );
  fs.writeFileSync(
    path.join(itemDir, 'skills', '_latest_skill_run.json'),
    JSON.stringify({ runManifestPath: path.join(runDir, '_skill_run.json') }, null, 2),
  );

  fs.writeFileSync(
    path.join(runDir, 'shot-boundary', 'structure.json'),
    JSON.stringify({
      durationSec: 10.5,
      fps: 25,
      hasAudio: opts.hasAudio,
      shots: [
        { shotId: 'S01', shotIndex: 1, sceneId: 'SCN_01', startSec: 0, endSec: 5.2, durationSec: 5.2, frameRel: 'frames/S01.jpg', frameSha256: 'abc111' },
        { shotId: 'S02', shotIndex: 2, sceneId: 'SCN_01', startSec: 5.2, endSec: 10.5, durationSec: 5.3, frameRel: 'frames/S02.jpg', frameSha256: 'abc222' },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(runDir, 'scene-segmentation', 'scenes.json'),
    JSON.stringify({
      scenes: [{ sceneId: 'SCN_01', title: '雨夜走廊', shotIds: ['S01', 'S02'], startSec: 0, endSec: 10.5 }],
    }),
  );
  fs.writeFileSync(
    path.join(runDir, 'dialogue-context', 'dialogue_context.json'),
    JSON.stringify({
      hasAudio: opts.hasAudio,
      dialogues: opts.hasAudio
        ? [
            {
              dialogueId: 'DLG_01',
              startSec: 1.0,
              endSec: 4.1,
              text: '别再往前走了。',
              speakerId: null,
              speakerStatus: 'UNKNOWN',
              linkedShotIds: ['S01'],
              linkedSceneId: 'SCN_01',
              confidence: 0.88,
            },
          ]
        : [],
    }),
  );
  fs.writeFileSync(
    path.join(runDir, 'story-beats', 'story_beats.json'),
    JSON.stringify({
      events: [
        { eventId: 'SB_01', eventType: 'VISIBLE_ACTION', description: '镜头1人物停步回头', participants: ['VI_01'], sceneIds: ['SCN_01'], shotIds: ['S01'], startTime: 0, endTime: 5.2, confidence: 0.72 },
        { eventId: 'SB_02', eventType: 'VISIBLE_ACTION', description: '镜头2人物递出信封', participants: ['VI_01', 'VI_02'], sceneIds: ['SCN_01'], shotIds: ['S02'], startTime: 5.2, endTime: 10.5, confidence: 0.75 },
      ],
      relations: [
        { relationId: 'SR_01', sourceEventId: 'SB_01', targetEventId: 'SB_02', relationType: 'BEFORE', confidence: 0.99 },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(runDir, 'character-continuity', 'character_continuity.json'),
    JSON.stringify({
      instances: [
        { visualInstanceId: 'VI_01', shotId: 'S01', sceneId: 'SCN_01', timestamp: 2.0, frameRel: 'frames/S01.jpg', frameSha256: 'abc111', visibilityStatus: 'HUMAN_RECT_VISIBLE', confidence: 0.85 },
        { visualInstanceId: 'VI_02', shotId: 'S02', sceneId: 'SCN_01', timestamp: 7.0, frameRel: 'frames/S02.jpg', frameSha256: 'abc222', visibilityStatus: 'HUMAN_RECT_VISIBLE', confidence: 0.81 },
      ],
      identityCandidates: [
        { characterCandidateId: 'CC_01', visualInstanceIds: ['VI_01', 'VI_02'], status: 'CANDIDATE', confidence: 0.76 },
      ],
      continuityRelations: [
        { relationId: 'CR_01', sourceVisualInstanceId: 'VI_01', targetVisualInstanceId: 'VI_02', relationType: 'SAME_CHARACTER_CANDIDATE', confidence: 0.76 },
      ],
    }),
  );
  if (opts.withPlotUnderstanding) {
    fs.writeFileSync(
      path.join(runDir, 'plot-event-understanding', 'plot_understanding.json'),
      JSON.stringify({
        schemaVersion: 'plot_event_understanding.v1',
        events: [
          {
            eventId: 'PE_01',
            sceneId: 'SCN_01',
            shotIds: ['S02'],
            eventType: 'INTERACTION',
            summary: 'VI_01 在走廊尽头向 VI_02 递出白色信封',
            actors: [{ actorRef: 'VI_01', role: 'AGENT' }, { actorRef: 'VI_02', role: 'PATIENT' }],
            dialogueRefs: opts.hasAudio ? ['DLG_01'] : [],
            startSec: 5.2,
            endSec: 9.8,
            confidence: 0.79,
          },
        ],
      }),
    );
  }
  return { itemDir, analysisSha: sha256File(analysisPath).sha256 };
}

// ---- A2-05 反推视频适配 + 双源合并冲突保留 ----------------------------------

async function testA2_05_ReverseVideoAdaptAndDualSourceConflict(): Promise<void> {
  const itemId = 'rev_a2_synth_05';
  const { itemDir, analysisSha } = createSyntheticReverseFixture(itemId, {
    hasAudio: true,
    withPlotUnderstanding: true,
  });

  const ctx = buildWorkContext({
    mode: 'reverse',
    activeRoot: tmpRoot,
    subject: { kind: 'reverseItem', id: itemId, workDisplayName: '合成反推片段' },
  });

  const s1 = makeTestSkill({
    skillId: 'test:a2-rev-consumer',
    capabilities: ['story.facts_adapt', 'story.understanding'],
    evidenceRequirements: ['video_file', 'shot_structure'],
    handler: async (execCtx) => {
      const env = execCtx.inputs.factsEnvelope as UnifiedStoryFactsEnvelope;
      return succeedResult(s1, {
        output: { shots: env.timeline.shots.length, events: env.events.length },
        evidence: [],
        confidence: 0.9,
      });
    },
  });
  const reg = new SkillRegistry([s1]);

  const res = await DirectorKernel.executeGoal(
    ctx,
    {
      taskId: 'a2_05_reverse_adapt',
      goalType: 'UNDERSTAND_STORY',
      intent: '适配反推视频证据为统一事实包',
      inputType: 'reverse_video',
    },
    {
      registry: reg,
      reverseInput: { itemId },
    },
  );

  const env = res.factsEnvelope!;
  // 只读验证：analysis.json 字节指纹未变
  const analysisShaAfter = sha256File(path.join(itemDir, 'analysis.json')).sha256;
  // 验证 BEFORE 关系未被私自升级成 CAUSES
  const sb01 = env.events.find((e) => e.eventId === 'SB_01');
  const noFakeCausal = Boolean(sb01) && sb01!.causalRelations.every((c) => c.relationType === 'BEFORE');

  // 验证原始剧本 vs 反推冲突时保留双方来源且不覆盖 P3 原始剧本
  const scriptIdentity = new ProjectIdentityResolver(tmpRoot).resolveWork({
    displayName: '《双源冲突测试》',
    workDisplayName: '第1集',
  });
  const scriptEnv = ProjectFactsAdapter.adapt({
    identity: scriptIdentity,
    scriptText: '第1场：雨夜走廊 · 夜\n林晚：请你立刻停下。',
    persist: false,
  }).envelope;
  const merged = mergeScriptAndReverseEnvelopes(scriptEnv, env);
  const dlgConflict = merged.conflicts.find((c) => c.key === 'dialogue:DLG_01');
  const scriptNotOverwritten =
    merged.dialogues.find((d) => d.dialogueId === 'DLG_01')?.text === '请你立刻停下。' &&
    Boolean(dlgConflict) &&
    dlgConflict!.resolution === 'PRESERVED_BOTH_SOURCES' &&
    dlgConflict!.retainedSide.authorityLevel === 'P3_ORIGINAL_SCRIPT_OR_OFFICIAL_ASSET' &&
    dlgConflict!.conflictingSide.authorityLevel === 'P4_REVERSE_DIRECT_OBSERVATION';

  const ok =
    res.finalStatus === 'COMPLETED' &&
    analysisSha === analysisShaAfter &&
    env.timeline.hasVideo === true &&
    env.timeline.hasAudio === true &&
    env.timeline.shots.length === 2 &&
    env.scenes.length === 1 &&
    env.dialogues.length === 1 &&
    env.dialogues[0].speakerEpistemicStatus === 'UNKNOWN' &&
    env.events.some((e) => e.eventId === 'PE_01') &&
    env.sourceSummary.sources.length >= 7 &&
    env.sourceSummary.sources.every((s) => /^[a-f0-9]{64}$/.test(s.sha256)) &&
    noFakeCausal &&
    scriptNotOverwritten &&
    Object.values(env.integrityChecks).every(Boolean);

  check(
    'A2-05 反推视频适配',
    ok,
    `shots=${env.timeline.shots.length}, sourcesWithSha=${env.sourceSummary.sources.length}, noFakeCausal=${noFakeCausal}, dualSourceConflictPreserved=${scriptNotOverwritten}`,
  );
}

// ---- A2-06 缺失证据保持 UNKNOWN 且阻断依赖技能 ------------------------------

async function testA2_06_MissingEvidenceRemainsUnknown(): Promise<void> {
  const itemId = 'rev_a2_no_audio_06';
  createSyntheticReverseFixture(itemId, { hasAudio: false, withPlotUnderstanding: false });
  const ctx = buildWorkContext({
    mode: 'reverse',
    activeRoot: tmpRoot,
    subject: { kind: 'reverseItem', id: itemId },
  });

  let audioSkillRan = false;
  const audioSkill = makeTestSkill({
    skillId: 'test:a2-audio-prosody',
    capabilities: ['audio.prosody'],
    evidenceRequirements: ['audio_track'],
    applicableConditions: ['hasAudio=true'],
    handler: async () => {
      audioSkillRan = true;
      return succeedResult(audioSkill, { output: { ok: true }, evidence: [], confidence: 0.9 });
    },
  });
  const reg = new SkillRegistry([audioSkill]);

  const res = await DirectorKernel.executeGoal(
    ctx,
    {
      taskId: 'a2_06_missing_audio',
      goalType: 'CUSTOM',
      intent: '无音轨视频尝试执行音频韵律分析',
      inputType: 'reverse_video',
      requiredCapabilities: ['audio.prosody'],
    },
    {
      registry: reg,
      reverseInput: { itemId },
    },
  );

  const env = res.factsEnvelope!;
  const hasAudioUnknown = env.unknowns.some((u) => u.category === 'audio' && u.epistemicStatus === 'UNKNOWN');
  const hasPlotUnknown = env.unknowns.some((u) => u.category === 'plot_causality' && u.epistemicStatus === 'UNKNOWN');

  const ok =
    env.timeline.hasAudio === false &&
    env.dialogues.length === 0 &&
    hasAudioUnknown &&
    hasPlotUnknown &&
    !audioSkillRan &&
    res.finalStatus === 'BLOCKED' &&
    res.skippedSteps.some((s) => s.skillId === 'test:a2-audio-prosody' && s.status === 'BLOCKED');

  check(
    'A2-06 缺失证据',
    ok,
    `hasAudio=${env.timeline.hasAudio}, unknowns=${env.unknowns.length}, audioSkillRan=${audioSkillRan}, finalStatus=${res.finalStatus}`,
  );
}

// ---- A2-07 人物视觉实例不自动升级正式身份与正式关系 -------------------------

function testA2_07_VisualInstancesNeverAutoPromoted(): void {
  const itemId = 'rev_a2_vi_07';
  createSyntheticReverseFixture(itemId, { hasAudio: true, withPlotUnderstanding: true });
  const identity = new ProjectIdentityResolver(tmpRoot).resolveReverseItem(itemId);
  const { envelope } = ReverseFactsAdapter.adapt({
    identity,
    activeRoot: tmpRoot,
    itemId,
  });

  const ok =
    envelope.characters.length === 0 &&
    envelope.visualCharacterInstances.length === 2 &&
    envelope.visualCharacterInstances.every((v) => v.promotedToFormalCharacter === false) &&
    envelope.characterIdentityCandidates.length === 1 &&
    envelope.characterIdentityCandidates.every(
      (c) => c.boundFormalCharacterId === null && c.meta.epistemicStatus === 'CANDIDATE_INFERENCE',
    ) &&
    envelope.characterRelations.every((r) => r.isFormalRelation === false) &&
    envelope.integrityChecks.noVisualInstanceAutoPromoted === true &&
    envelope.integrityChecks.noCandidatePromotedToFormalRelation === true;

  check(
    'A2-07 人物视觉实例',
    ok,
    `formalChars=${envelope.characters.length}, VI=${envelope.visualCharacterInstances.length}, CC=${envelope.characterIdentityCandidates.length}, allNonFormalRel=${envelope.characterRelations.every((r) => !r.isFormalRelation)}`,
  );
}

// ---- A2-08 用户确认保护（后续推断不能覆盖，冲突可追溯，双维度分离） ----------

async function testA2_08_UserConfirmationProtectedFromModelOverwrite(): Promise<void> {
  const ctx = buildWorkContext({
    mode: 'guided',
    activeRoot: tmpRoot,
    subject: { kind: 'project', name: '《确认保护剧》', workName: '第1集' },
  });
  const ledger = DirectorKernel.getConfirmationLedger(ctx);

  // 用户通过 P2 确认人物关系、对白、情绪和剧情事实
  const relConfirm = ledger.confirm({
    key: 'relation:林晚->顾沉',
    category: 'character_relation',
    value: '卧底搭档（假装决裂）',
    scope: { level: 'character', scopeId: 'CHAR_REL_01' },
    changeReason: '用户确认隐藏真相为卧底搭档',
    epistemicStatus: 'FACT',
  });
  ledger.confirm({
    key: 'dialogue:DLG_01',
    category: 'dialogue',
    value: '按原计划行事，别回头。',
    scope: { level: 'dialogue', scopeId: 'DLG_01', sceneId: 'SCN_01' },
    changeReason: '用户锁定第1场关键台词',
  });
  ledger.confirm({
    key: 'emotion:SCN_01',
    category: 'emotion',
    value: '外冷内热、暗藏默契',
    scope: { level: 'scene', scopeId: 'SCN_01', sceneId: 'SCN_01' },
    changeReason: '用户确认第1场情绪基调',
  });

  const s1 = makeTestSkill({
    skillId: 'test:a2-s1-confirm-check',
    capabilities: ['story.facts_adapt', 'story.understanding'],
    handler: async (execCtx) => {
      const env = execCtx.inputs.factsEnvelope as UnifiedStoryFactsEnvelope;
      return succeedResult(s1, {
        output: {
          dlg01: env.dialogues.find((d) => d.dialogueId === 'DLG_01')?.text,
          rel: env.characterRelations.find((r) => r.fromRef === '林晚' && r.toRef === '顾沉')?.description,
        },
        evidence: [],
        confidence: 0.9,
      });
    },
  });
  const reg = new SkillRegistry([s1]);

  // 后续模型分析（P5 有证据推断 + P6 低证据猜测）企图静默覆盖已确认的人物关系与台词
  const res = await DirectorKernel.executeGoal(
    ctx,
    {
      taskId: 'a2_08_protect_confirm',
      goalType: 'UNDERSTAND_STORY',
      intent: '重新分析剧本但不允许静默覆盖用户确认',
      inputType: 'original_script',
    },
    {
      registry: reg,
      scriptInput: {
        scriptText: '第1场：茶馆 · 夜\n林晚：旧台词。\n顾沉：收到。',
      },
      incomingAnalysisFacts: [
        {
          key: 'relation:林晚->顾沉',
          value: '纯粹仇敌关系',
          authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
          epistemicStatus: 'CANDIDATE_INFERENCE',
          sourceType: 'ai_inference',
          sourceId: 'model_reanalysis_01',
          scope: { level: 'character', scopeId: 'CHAR_REL_01' },
        },
        {
          key: 'emotion:SCN_01',
          value: '纯粹愤怒敌意',
          authorityLevel: 'P6_LOW_EVIDENCE_GUESS',
          epistemicStatus: 'CANDIDATE_INFERENCE',
          sourceType: 'ai_inference',
          sourceId: 'model_guess_02',
          scope: { level: 'scene', scopeId: 'SCN_01', sceneId: 'SCN_01' },
        },
      ],
    },
  );

  const env = res.factsEnvelope!;
  const out = res.outputs['test:a2-s1-confirm-check'] as { dlg01: string; rel: string };
  const conflictsInLedger = new UserConfirmationLedger(ctx.identity!).listConflicts();

  // 权威等级与证据状态双维度校验
  const priorityValid =
    compareAuthority('P1_CURRENT_USER_INTENT', 'P2_USER_CONFIRMATION') < 0 &&
    compareAuthority('P2_USER_CONFIRMATION', 'P3_ORIGINAL_SCRIPT_OR_OFFICIAL_ASSET') < 0 &&
    compareAuthority('P3_ORIGINAL_SCRIPT_OR_OFFICIAL_ASSET', 'P4_REVERSE_DIRECT_OBSERVATION') < 0 &&
    compareAuthority('P4_REVERSE_DIRECT_OBSERVATION', 'P5_EVIDENCED_AI_INFERENCE') < 0 &&
    compareAuthority('P5_EVIDENCED_AI_INFERENCE', 'P6_LOW_EVIDENCE_GUESS') < 0 &&
    !canOverrideAuthority('P5_EVIDENCED_AI_INFERENCE', 'P2_USER_CONFIRMATION') &&
    !canOverrideAuthority('P4_REVERSE_DIRECT_OBSERVATION', 'P3_ORIGINAL_SCRIPT_OR_OFFICIAL_ASSET') &&
    canOverrideAuthority('P1_CURRENT_USER_INTENT', 'P2_USER_CONFIRMATION');

  const ok =
    priorityValid &&
    relConfirm.authorityLevel === 'P2_USER_CONFIRMATION' &&
    relConfirm.epistemicStatus === 'FACT' &&
    out.dlg01 === '按原计划行事，别回头。' &&
    out.rel === '卧底搭档（假装决裂）' &&
    env.confirmationsApplied.rejectedOverrideCount >= 2 &&
    conflictsInLedger.length >= 2 &&
    env.conflicts.some((c) => c.key === 'relation:林晚->顾沉' && c.resolution === 'BLOCKED_LOWER_AUTHORITY_OVERWRITE');

  check(
    'A2-08 用户确认保护',
    ok,
    `protectedRel=${out.rel}, protectedDlg=${out.dlg01}, blockedOverrides=${env.confirmationsApplied.rejectedOverrideCount}, ledgerConflicts=${conflictsInLedger.length}`,
  );
}

// ---- A2-09 最新用户指令正确更新旧确认 + 撤销保留完整历史 --------------------

function testA2_09_LatestUserIntentOverridesOldConfirmationAndRevoke(): void {
  const identity = new ProjectIdentityResolver(tmpRoot).resolveWork({
    displayName: '《意图更新剧》',
    workDisplayName: '第1集',
  });
  const ledger = new UserConfirmationLedger(identity);

  const v1 = ledger.confirm({
    key: 'emotion:SCN_02',
    category: 'emotion',
    value: '隐忍克制',
    scope: { level: 'scene', scopeId: 'SCN_02', sceneId: 'SCN_02' },
    changeReason: '初版情绪确认',
  });
  // 最新明确用户指令（P1）更新旧确认（P2）
  const v2 = ledger.applyUserIntent({
    key: 'emotion:SCN_02',
    category: 'emotion',
    value: '彻底爆发质问',
    scope: { level: 'scene', scopeId: 'SCN_02', sceneId: 'SCN_02' },
    changeReason: '用户最新明确指示改强冲突张力',
  });

  const activeAfterP1 = ledger.getActive('emotion:SCN_02');
  const historyAfterP1 = ledger.listHistory('emotion:SCN_02');

  // 撤销确认：保留完整历史并标记 REVOKED
  const revoked = ledger.revoke('emotion:SCN_02', '用户决定回到开放讨论状态');
  const activeAfterRevoke = ledger.getActive('emotion:SCN_02');
  const historyAfterRevoke = ledger.listHistory('emotion:SCN_02');

  const ok =
    v1.version === 1 &&
    v2.version === 2 &&
    v2.authorityLevel === 'P1_CURRENT_USER_INTENT' &&
    v2.previousRecordId === v1.recordId &&
    activeAfterP1?.value === '彻底爆发质问' &&
    historyAfterP1.find((r) => r.recordId === v1.recordId)?.status === 'SUPERSEDED' &&
    revoked.status === 'REVOKED' &&
    Boolean(revoked.revokedAt) &&
    revoked.revokeReason === '用户决定回到开放讨论状态' &&
    activeAfterRevoke === null &&
    historyAfterRevoke.length === 2;

  check(
    'A2-09 最新用户指令',
    ok,
    `v1=${v1.version}(SUPERSEDED) -> v2=${v2.version}(P1:${v2.value}) -> revoked=${revoked.status}, historyLen=${historyAfterRevoke.length}`,
  );
}

// ---- A2-10 关键剧情歧义阻断相关任务（首次最多提出 3 条 + 次要歧义暂存） ------

async function testA2_10_CoreAmbiguityBlocksUntilConfirmed(): Promise<void> {
  const ctx = buildWorkContext({
    mode: 'guided',
    activeRoot: tmpRoot,
    subject: { kind: 'project', name: '《关键歧义测试》', workName: '第1集' },
  });

  let s2Runs = 0;
  const s2 = makeTestSkill({
    skillId: 'test:a2-s2-emotion',
    capabilities: ['story.emotion_arc'],
    handler: async () => {
      s2Runs += 1;
      return succeedResult(s2, { output: { arc: 'done' }, evidence: [], confidence: 0.9 });
    },
  });
  const reg = new SkillRegistry([s2]);

  const ambiguities = [
    {
      ambiguityId: 'AMB_CORE_01',
      severity: 'CORE' as const,
      question: '林晚是否早已知晓顾沉的卧底身份？',
      reason: '直接决定全集情绪走向与对峙表演',
      affectedScopes: ['SCN_01', 'SCN_02'],
      blockingCapabilities: ['story.emotion_arc'],
      candidateOptions: ['早已知晓', '完全不知情'],
    },
    {
      ambiguityId: 'AMB_CORE_02',
      severity: 'CORE' as const,
      question: '三年前的目击者究竟是谁？',
      reason: '核心悬念前提未明',
      affectedScopes: ['WORK'],
      blockingCapabilities: ['story.emotion_arc'],
    },
    {
      ambiguityId: 'AMB_CORE_03',
      severity: 'CORE' as const,
      question: '第2场结局两人是决裂还是达成暗盟？',
      reason: '影响高潮表演设计',
      affectedScopes: ['SCN_02'],
      blockingCapabilities: ['story.emotion_arc'],
    },
    {
      ambiguityId: 'AMB_CORE_04',
      severity: 'CORE' as const,
      question: '第4条核心歧义：录音笔里是否为真证据？',
      reason: '测试每集首次生成最多集中提出 3 条，第 4 条排队仍阻断相关任务',
      affectedScopes: ['SCN_02'],
      blockingCapabilities: ['story.emotion_arc'],
    },
    {
      ambiguityId: 'AMB_SEC_01',
      severity: 'SECONDARY' as const,
      question: '茶馆桌面茶杯材质（陶瓷还是玻璃）？',
      reason: '不影响剧情与情绪分析，可暂存',
      affectedScopes: ['SCN_01'],
      blockingCapabilities: ['story.emotion_arc'],
    },
  ];

  // 第 1 次执行：4 条未确认 CORE 歧义 → 首次集中提出 <= 3 条，且必须阻断 S2（不猜测）
  const blockedRes = await DirectorKernel.executeGoal(
    ctx,
    {
      taskId: 'a2_10_blocked',
      goalType: 'ANALYZE_EMOTION',
      intent: '分析本集人物情绪曲线',
      inputType: 'original_script',
    },
    {
      registry: reg,
      isFirstEpisodeGeneration: true,
      scriptInput: {
        scriptText: '第1场：茶馆 · 夜\n林晚：你到底隐瞒了什么？',
        ambiguities,
      },
    },
  );

  // 用户在确认账本中确认全部 4 条核心歧义（次要歧义暂不处理）
  const ledger = DirectorKernel.getConfirmationLedger(ctx);
  for (const id of ['AMB_CORE_01', 'AMB_CORE_02', 'AMB_CORE_03', 'AMB_CORE_04']) {
    ledger.confirm({
      key: `ambiguity:${id}`,
      category: 'ambiguity_resolution',
      value: '用户已明确选定剧情走向',
      scope: { level: 'work', scopeId: 'WORK' },
      changeReason: `确认核心歧义 ${id}`,
    });
  }

  // 第 2 次执行：核心歧义已确认，次要歧义暂存不阻断 → S2 正常放行
  const unblockedRes = await DirectorKernel.executeGoal(
    ctx,
    {
      taskId: 'a2_10_unblocked',
      goalType: 'ANALYZE_EMOTION',
      intent: '用户确认核心歧义后重新分析情绪曲线',
      inputType: 'original_script',
    },
    {
      registry: reg,
      useFactsPipeline: true,
      isFirstEpisodeGeneration: false,
    },
  );

  const ok =
    blockedRes.finalStatus === 'BLOCKED' &&
    s2Runs === 1 && // 第 1 次 0 执行，第 2 次确认后执行 1 次
    blockedRes.ambiguityGate?.blocked === true &&
    blockedRes.ambiguityGate.promptedCoreAmbiguities.length === MAX_PROACTIVE_CORE_AMBIGUITIES &&
    blockedRes.ambiguityGate.queuedCoreAmbiguities.length === 1 &&
    blockedRes.ambiguityGate.deferredSecondaryAmbiguities.length === 1 &&
    unblockedRes.finalStatus === 'COMPLETED' &&
    unblockedRes.ambiguityGate?.blocked === false &&
    unblockedRes.ambiguityGate.deferredSecondaryAmbiguities.length === 1;

  check(
    'A2-10 关键剧情歧义',
    ok,
    `blockedStatus=${blockedRes.finalStatus}, promptedCap=${blockedRes.ambiguityGate?.promptedCoreAmbiguities.length}/${MAX_PROACTIVE_CORE_AMBIGUITIES}, queued=${blockedRes.ambiguityGate?.queuedCoreAmbiguities.length}, afterConfirm=${unblockedRes.finalStatus}`,
  );
}

// ---- A2-11 局部修改只影响必要 scope（SCN_01 保持 FRESH，仅重算 SCN_02） ------

async function testA2_11_LocalizedEditOnlyAffectsNecessaryScope(): Promise<void> {
  const ctx = buildWorkContext({
    mode: 'workbench',
    activeRoot: tmpRoot,
    subject: { kind: 'project', name: '《局部增量测试》', workName: '第1集' },
  });

  const scriptV1 = [
    '第1场：咖啡馆 · 日',
    '林晚：合同我已经看完了。',
    '顾沉：那就签字吧。',
    '',
    '第2场：地下车库 · 夜',
    '林晚：你为什么要销毁监控？',
    '顾沉：我没有选择。',
  ].join('\n');

  const scriptV2 = [
    '第1场：咖啡馆 · 日',
    '林晚：合同我已经看完了。',
    '顾沉：那就签字吧。',
    '',
    '第2场：地下车库 · 夜',
    '林晚：监控硬盘现在到底在谁手里？',
    '顾沉：我没有选择。',
  ].join('\n');

  let receivedTargetScopes: string[] = [];
  let receivedPreservedScopes: string[] = [];

  const perfSkill = makeTestSkill({
    skillId: 'test:a2-perf',
    capabilities: ['director.performance_design'],
    handler: async (execCtx) => {
      receivedTargetScopes = (execCtx.inputs.targetScopes as string[]) ?? [];
      receivedPreservedScopes = (execCtx.inputs.preservedFreshScopes as string[]) ?? [];
      return succeedResult(perfSkill, {
        output: { recomputed: receivedTargetScopes },
        evidence: [],
        confidence: 0.92,
      });
    },
  });
  const reg = new SkillRegistry([perfSkill]);

  // 先跑 v1 建立基线指纹
  const run1 = await DirectorKernel.executeGoal(
    ctx,
    {
      taskId: 'a2_11_v1',
      goalType: 'DESIGN_PERFORMANCE',
      intent: '首轮全量设计表演',
      inputType: 'original_script',
    },
    {
      registry: reg,
      scriptInput: { scriptText: scriptV1, scriptVersion: 'v1' },
    },
  );
  const v1Digests = run1.factsEnvelope!.scopeDigests;

  // 仅修改第 2 场台词，传入 v1 的各场工件指纹；Kernel 应自动识别 SCN_01=FRESH、SCN_02=STALE
  const run2 = await DirectorKernel.executeGoal(
    ctx,
    {
      taskId: 'a2_11_v2_scene2_only',
      goalType: 'DESIGN_PERFORMANCE',
      intent: '更新第2场对白后重新设计受影响场次表演',
      inputType: 'original_script',
      existingArtifacts: [
        { skillId: 'test:a2-perf', scopeKey: 'SCN_01', status: 'FRESH', hash: v1Digests.SCN_01, output: { scene: 'SCN_01_cached' } },
        { skillId: 'test:a2-perf', scopeKey: 'SCN_02', status: 'FRESH', hash: v1Digests.SCN_02, output: { scene: 'SCN_02_old' } },
      ],
    },
    {
      registry: reg,
      scriptInput: { scriptText: scriptV2, scriptVersion: 'v2' },
    },
  );

  const ok =
    run2.finalStatus === 'COMPLETED' &&
    JSON.stringify(run2.scopeDiff?.affectedScopes) === JSON.stringify(['SCN_02']) &&
    JSON.stringify(run2.scopeDiff?.unaffectedScopes) === JSON.stringify(['SCN_01']) &&
    JSON.stringify(receivedTargetScopes) === JSON.stringify(['SCN_02']) &&
    JSON.stringify(receivedPreservedScopes) === JSON.stringify(['SCN_01']);

  check(
    'A2-11 局部修改',
    ok,
    `diffAffected=${JSON.stringify(run2.scopeDiff?.affectedScopes)}, targetScopes=${JSON.stringify(receivedTargetScopes)}, preserved=${JSON.stringify(receivedPreservedScopes)}`,
  );
}

// ---- A2-12 来源及版本追踪（SHA256 + 历史版本留存不覆盖） --------------------

function testA2_12_SourceVersionAndSha256Lineage(): void {
  const identity = new ProjectIdentityResolver(tmpRoot).resolveWork({
    displayName: '《证据追踪测试》',
    workDisplayName: '第1集',
  });
  const resV1 = ProjectFactsAdapter.adapt({
    identity,
    scriptText: '第1场：书房 · 夜\n林晚：第一版台词。',
    scriptVersion: 'v1',
  });
  const identityRun2 = new ProjectIdentityResolver(tmpRoot).resolveWork({
    projectId: identity.projectId,
    workId: identity.workId,
  });
  const resV2 = ProjectFactsAdapter.adapt({
    identity: identityRun2,
    scriptText: '第1场：书房 · 夜\n林晚：第二版修改后的台词。',
    scriptVersion: 'v2',
  });

  const v1FileExists = Boolean(resV1.persisted?.versionedPath && fs.existsSync(resV1.persisted.versionedPath));
  const v2FileExists = Boolean(resV2.persisted?.versionedPath && fs.existsSync(resV2.persisted.versionedPath));
  const dlgV2 = resV2.envelope.dialogues[0];
  const hasFullMeta =
    Boolean(dlgV2?.meta.epistemicStatus) &&
    Boolean(dlgV2?.meta.authorityLevel) &&
    Boolean(dlgV2?.meta.sourceType) &&
    Boolean(dlgV2?.meta.sourceId) &&
    dlgV2.meta.version === 2 &&
    Boolean(dlgV2.meta.scope.scopeId) &&
    dlgV2.meta.evidenceRefs.length > 0 &&
    /^[a-f0-9]{64}$/.test(dlgV2.meta.evidenceRefs[0].sha256 || '');

  const ok =
    v1FileExists &&
    v2FileExists &&
    resV1.persisted!.versionedPath !== resV2.persisted!.versionedPath &&
    resV1.envelope.sourceSummary.sources[0].sha256 !== resV2.envelope.sourceSummary.sources[0].sha256 &&
    resV1.envelope.envelopeVersion === 1 &&
    resV2.envelope.envelopeVersion === 2 &&
    hasFullMeta;

  check(
    'A2-12 来源及版本追踪',
    ok,
    `v1File=${v1FileExists}, v2File=${v2FileExists}, shaChanged=${resV1.envelope.sourceSummary.sources[0].sha256 !== resV2.envelope.sourceSummary.sources[0].sha256}, fullMeta=${hasFullMeta}`,
  );
}

// ---- A2-13 A1 / P0-C 兼容性护栏 --------------------------------------------

async function testA2_13_A1AndP0CCompatibility(): Promise<void> {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const kernelSrc = fs.readFileSync(path.join(repoRoot, 'server/director/kernel.ts'), 'utf8');
  const kernelImportsSkills = /from\s+'\.\/skills\//.test(kernelSrc);

  // 默认反推 8 步链完全不变且未混入 plot-event
  const realRegistry = buildRegistry(tmpRoot);
  const reversePlan = planTask(realRegistry, {
    taskId: 'a2_13_p0c_compat',
    itemId: 'compat_item',
    taskType: 'reverse_full_analysis',
    intent: '兼容性检查',
    constraints: ['reverse-analysis', 'reverse-full-analysis'],
    inputs: { activeRoot: tmpRoot },
  });
  const ids = reversePlan.steps.map((s) => s.skillId);
  const plotInDefault = ids.includes('executable:reverse-plot-event-understanding');

  // A1 传统 ASCII project + 动态规划 + 审计落盘保持兼容
  const legacyCtx = buildWorkContext({
    mode: 'guided',
    activeRoot: tmpRoot,
    subject: { kind: 'project', name: 'legacy_ascii_proj' },
  });
  const s = makeTestSkill({
    skillId: 'test:a2-legacy-a1',
    capabilities: ['story.facts_adapt', 'story.understanding'],
    handler: async () => succeedResult(s, { output: { legacy: true }, evidence: [], confidence: 0.9 }),
  });
  const a1Res = await DirectorKernel.executeGoal(
    legacyCtx,
    {
      taskId: 'a2_13_legacy_a1',
      goalType: 'UNDERSTAND_STORY',
      intent: '验证 A1 旧路径兼容',
      inputType: 'original_script',
    },
    { registry: new SkillRegistry([s]) },
  );
  const audit = loadAuditTask(tmpRoot, 'legacy_ascii_proj', 'a2_13_legacy_a1');

  const ok =
    !kernelImportsSkills &&
    ids.length === 8 &&
    !plotInDefault &&
    a1Res.finalStatus === 'COMPLETED' &&
    audit.steps.length === 1 &&
    Boolean(audit.meta.planRationale);

  check(
    'A2-13 A1/P0-C 兼容性',
    ok,
    `k02Clean=${!kernelImportsSkills}, defaultReverseSteps=${ids.length}, plotInDefault=${plotInDefault}, legacyA1=${a1Res.finalStatus}`,
  );
}

async function main(): Promise<void> {
  testA2_01_ChineseIdentityAndPathSecurity();
  testA2_02_ProjectRenamePreservesId();
  testA2_03_WorkDataIsolation();
  await testA2_04_OriginalScriptAdapt();
  await testA2_05_ReverseVideoAdaptAndDualSourceConflict();
  await testA2_06_MissingEvidenceRemainsUnknown();
  testA2_07_VisualInstancesNeverAutoPromoted();
  await testA2_08_UserConfirmationProtectedFromModelOverwrite();
  testA2_09_LatestUserIntentOverridesOldConfirmationAndRevoke();
  await testA2_10_CoreAmbiguityBlocksUntilConfirmed();
  await testA2_11_LocalizedEditOnlyAffectsNecessaryScope();
  testA2_12_SourceVersionAndSha256Lineage();
  await testA2_13_A1AndP0CCompatibility();

  const failed = checks.filter(([, ok]) => !ok);
  console.log(`\nStage A2 离线测试汇总：共 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
  console.log(`临时证据目录（系统 tmp，不污染正式剧库）：${tmpRoot}`);
  if (failed.length > 0) {
    console.error('失败用例：', failed.map(([id]) => id).join('；'));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Stage A2 测试异常：', err);
  process.exit(1);
});
