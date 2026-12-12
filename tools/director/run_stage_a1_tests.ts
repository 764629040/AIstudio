/**
 * AIstudio V2 阶段 A1 · 强制离线自动化验收测试（0 真实模型调用）。
 *
 * 覆盖全部 8 项必检场景 + 兼容性护栏：
 *  1. 用户只要求理解剧本 → 仅执行事实适配和 S1 剧情理解，不运行 S2–S5
 *  2. 用户只修改第二场对白 → 不触发无关场景（SCN_01）与 FRESH 上游重新执行
 *  3. 缺少音轨时 → 音频依赖技能在规划期即被阻断，绝不假成功
 *  4. S1 返回 NEEDS_REVIEW → S2/S3 下游立即阻断，绝不继续执行
 *  5. S5 润色失败 → 按 failurePolicy 有限重试并降级到确定性编译路径
 *  6. 重规划次数硬上限绝不超过 5（即便调用方传参更大或持续触发重规划）
 *  7. 依赖图重排正确：乱序追加自动重排、依赖环被拦截、已成功步骤绝不重复执行
 *  8. 审计文件完整保留 plan.rationale / selectionReason / stepSeq / replannedFrom / replans
 *  9. 兼容护栏：默认反推 8 步链未改变、未擅自混入剧情事件理解 Skill、kernel 不引用 ./skills/
 *
 * 运行：npx tsx tools/director/run_stage_a1_tests.ts
 * 本测试完全在独立临时目录执行，不触碰正式剧库、不调用真实模型、不重启 4000。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aistudio-stage-a1-'));
process.env.REVERSE_LAB_DATA_DIR = tmpRoot;

import {
  DirectorKernel,
  MAX_REPLAN_COUNT,
  SkillRegistry,
  buildRegistry,
  buildWorkContext,
  loadAuditTask,
  planTask,
  runDirectorTask,
  sortPlanSteps,
  succeedResult,
  type SkillManifest,
} from '../../server/director/index.ts';
import { failResult, needsReviewResult } from '../../server/director/skill-runtime.ts';

const checks: Array<[string, boolean, string]> = [];
function check(name: string, ok: boolean, detail = ''): void {
  checks.push([name, ok, detail]);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

function makeSkill(partial: Partial<SkillManifest> & Pick<SkillManifest, 'skillId' | 'name' | 'handler'>): SkillManifest {
  return {
    version: '1.0.0',
    zone: 'executable',
    responsibility: partial.name,
    tags: [],
    inputs: {},
    outputs: {},
    dependsOn: [],
    status: 'active',
    enabled: true,
    source: { kind: 'builtin', ref: `test://${partial.skillId}` },
    ...partial,
  };
}

/** 构造模拟的 S1–S5 + 事实适配 + 确定性降级 + 音轨分析注册表（纯离线，0 模型调用）。 */
function buildMockDirectorRegistry(hooks: {
  onRun?: (skillId: string, inputs: Record<string, unknown>, upstream: Record<string, unknown>) => void;
  s1Status?: 'SUCCEEDED' | 'NEEDS_REVIEW';
  s5PolishFailuresBeforeSuccess?: number;
} = {}): { registry: SkillRegistry; runCounts: Map<string, number>; recordedInputs: Map<string, Record<string, unknown>[]> } {
  const runCounts = new Map<string, number>();
  const recordedInputs = new Map<string, Record<string, unknown>[]>();
  const track = (id: string, inputs: Record<string, unknown>, upstream: Record<string, unknown>): number => {
    const n = (runCounts.get(id) ?? 0) + 1;
    runCounts.set(id, n);
    const list = recordedInputs.get(id) ?? [];
    list.push({ ...inputs });
    recordedInputs.set(id, list);
    hooks.onRun?.(id, inputs, upstream);
    return n;
  };

  const factsSkill = makeSkill({
    skillId: 'test:facts-adapt',
    name: '统一事实适配',
    capabilities: ['story.facts_adapt'],
    evidenceRequirements: ['script_text'],
    outputs: { factsEnvelope: { type: 'object', required: true, description: '事实信封' } },
    handler: async (ctx) => {
      track('test:facts-adapt', ctx.inputs, ctx.upstream);
      return succeedResult(factsSkill, { output: { scenes: ['SCN_01', 'SCN_02'] }, evidence: ['script#L1'], confidence: 1 });
    },
  });

  const s1 = makeSkill({
    skillId: 'test:s1-story',
    name: 'S1 完整剧情理解',
    capabilities: ['story.understanding'],
    dependsOn: ['test:facts-adapt'],
    evidenceRequirements: ['script_text'],
    failurePolicy: { onFailure: 'FAILED', onInsufficientEvidence: 'INSUFFICIENT_EVIDENCE', onNeedsReview: 'NEEDS_REVIEW' },
    handler: async (ctx) => {
      track('test:s1-story', ctx.inputs, ctx.upstream);
      if (hooks.s1Status === 'NEEDS_REVIEW') {
        return needsReviewResult(s1, '第 2 场台词存在强歧义，需用户确认情绪方向', { openQuestions: ['q1'] }, ['script#L12'], 0.45);
      }
      return succeedResult(s1, { output: { events: ['EVT_01', 'EVT_02'] }, evidence: ['script#L1-L20'], confidence: 0.9 });
    },
  });

  const s2 = makeSkill({
    skillId: 'test:s2-emotion',
    name: 'S2 情绪弧线分析',
    capabilities: ['story.emotion_arc', 'director.dialogue_edit'],
    dependsOn: ['test:s1-story'],
    handler: async (ctx) => {
      track('test:s2-emotion', ctx.inputs, ctx.upstream);
      return succeedResult(s2, {
        output: { targetScopes: ctx.inputs.targetScopes ?? ['ALL'], emotions: ['suppressed'] },
        evidence: ['EVT_02'],
        confidence: 0.85,
      });
    },
  });

  const s3 = makeSkill({
    skillId: 'test:s3-performance',
    name: 'S3 表演与台词设计',
    capabilities: ['director.performance_design'],
    dependsOn: ['test:s2-emotion'],
    handler: async (ctx) => {
      track('test:s3-performance', ctx.inputs, ctx.upstream);
      return succeedResult(s3, { output: { beats: 3 }, evidence: ['EVT_02'], confidence: 0.85 });
    },
  });

  const s4 = makeSkill({
    skillId: 'test:s4-duration',
    name: 'S4 双层时长分配',
    capabilities: ['director.duration_allocation'],
    dependsOn: ['test:s3-performance'],
    handler: async (ctx) => {
      track('test:s4-duration', ctx.inputs, ctx.upstream);
      return succeedResult(s4, { output: { recommendedSec: 7.5 }, evidence: ['beats:3'], confidence: 0.95 });
    },
  });

  const s5Polish = makeSkill({
    skillId: 'test:s5-compile-polish',
    name: 'S5 视频提示词编译（含润色）',
    capabilities: ['director.video_prompt_compile'],
    dependsOn: ['test:s4-duration'],
    failurePolicy: {
      onFailure: 'FAILED',
      onInsufficientEvidence: 'INSUFFICIENT_EVIDENCE',
      onNeedsReview: 'NEEDS_REVIEW',
      maxRetries: 1,
      fallbackSkillId: 'test:s5-compile-deterministic',
      fallbackOn: ['FAILED', 'INSUFFICIENT_EVIDENCE'],
    },
    handler: async (ctx) => {
      const attempt = track('test:s5-compile-polish', ctx.inputs, ctx.upstream);
      const failLimit = hooks.s5PolishFailuresBeforeSuccess ?? 0;
      if (attempt <= failLimit) {
        return failResult(s5Polish, `模拟润色模型超时（第 ${attempt} 次）`, 'MODEL_TIMEOUT', attempt);
      }
      return succeedResult(s5Polish, { output: { mode: 'polished', prompt: 'ok' }, evidence: ['s4'], confidence: 0.9 });
    },
  });

  const s5Deterministic = makeSkill({
    skillId: 'test:s5-compile-deterministic',
    name: 'S5 确定性视频提示词编译（降级）',
    capabilities: ['director.video_prompt_compile.fallback'],
    dependsOn: ['test:s4-duration'],
    handler: async (ctx) => {
      track('test:s5-compile-deterministic', ctx.inputs, ctx.upstream);
      return succeedResult(s5Deterministic, {
        output: { mode: 'deterministic_fallback', prompt: '【确定性编译正文含原对白】' },
        evidence: ['s4', 's3'],
        confidence: 0.95,
      });
    },
  });

  const audioProsody = makeSkill({
    skillId: 'test:audio-prosody',
    name: '音频韵律分析',
    capabilities: ['reverse.audio_prosody'],
    applicableConditions: ['hasAudio=true'],
    evidenceRequirements: ['audio_track'],
    failurePolicy: { onFailure: 'BLOCKED', onInsufficientEvidence: 'INSUFFICIENT_EVIDENCE', onNeedsReview: 'NEEDS_REVIEW' },
    handler: async (ctx) => {
      track('test:audio-prosody', ctx.inputs, ctx.upstream);
      return succeedResult(audioProsody, { output: { rmsDb: -18 }, evidence: ['audio'], confidence: 0.9 });
    },
  });

  const registry = new SkillRegistry([
    factsSkill,
    s1,
    s2,
    s3,
    s4,
    s5Polish,
    s5Deterministic,
    audioProsody,
  ]);
  return { registry, runCounts, recordedInputs };
}

async function test1_OnlyUnderstandScript(): Promise<void> {
  const { registry, runCounts } = buildMockDirectorRegistry();
  const ctx = buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: 'proj_t1' } });
  const res = await DirectorKernel.executeGoal(
    ctx,
    {
      taskId: 't1_understand_only',
      goalType: 'UNDERSTAND_STORY',
      intent: '请帮我理解这份原始剧本的人物、冲突和剧情结构',
      inputType: 'original_script',
      availableEvidence: ['script_text'],
    },
    { registry },
  );

  const ran = res.run.steps.map((s) => s.skillId);
  const ok =
    res.finalStatus === 'COMPLETED' &&
    ran.length === 2 &&
    ran[0] === 'test:facts-adapt' &&
    ran[1] === 'test:s1-story' &&
    !runCounts.has('test:s2-emotion') &&
    !runCounts.has('test:s3-performance') &&
    !runCounts.has('test:s4-duration') &&
    !runCounts.has('test:s5-compile-polish');
  check('T1 仅理解剧本：只执行事实适配与 S1，不执行 S2–S5', ok, `执行序列=[${ran.join(' -> ')}]`);
}

async function test2_EditScene2DialogueSkipsFresh(): Promise<void> {
  const { registry, runCounts, recordedInputs } = buildMockDirectorRegistry();
  const ctx = buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: 'proj_t2' } });
  const res = await DirectorKernel.executeGoal(
    ctx,
    {
      taskId: 't2_edit_scn2_dialogue',
      goalType: 'EDIT_DIALOGUE',
      intent: '仅修改第 2 场的一句对白，不影响第 1 场',
      inputType: 'original_script',
      availableEvidence: ['script_text'],
      affectedScopes: ['SCN_02'],
      existingArtifacts: [
        { skillId: 'test:facts-adapt', status: 'FRESH', output: { cachedFacts: true } },
        { skillId: 'test:s1-story', status: 'FRESH', output: { cachedStory: true } },
        { skillId: 'test:s2-emotion', scopeKey: 'SCN_01', status: 'FRESH', output: { scn1: 'frozen' } },
        { skillId: 'test:s2-emotion', scopeKey: 'SCN_02', status: 'STALE', output: { scn2: 'old' } },
      ],
    },
    { registry },
  );

  const s2Inputs = recordedInputs.get('test:s2-emotion')?.[0];
  const targetScopes = (s2Inputs?.targetScopes as string[] | undefined) ?? [];
  const preserved = (s2Inputs?.preservedFreshScopes as string[] | undefined) ?? [];
  const ok =
    res.finalStatus === 'COMPLETED' &&
    !runCounts.has('test:facts-adapt') &&
    !runCounts.has('test:s1-story') &&
    runCounts.get('test:s2-emotion') === 1 &&
    targetScopes.length === 1 &&
    targetScopes[0] === 'SCN_02' &&
    preserved.includes('SCN_01') &&
    !targetScopes.includes('SCN_01') &&
    res.skippedSteps.some((s) => s.skillId === 'test:s1-story' && s.artifactStatus === 'FRESH');
  check(
    'T2 仅改第 2 场对白：FRESH 上游跳过，仅重算 SCN_02、不触发 SCN_01',
    ok,
    `targetScopes=[${targetScopes.join(',')}], preserved=[${preserved.join(',')}]`,
  );
}

async function test3_MissingAudioBlocksAudioSkill(): Promise<void> {
  const { registry, runCounts } = buildMockDirectorRegistry();
  const ctx = buildWorkContext({ mode: 'reverse', activeRoot: tmpRoot, subject: { kind: 'reverseItem', id: 'rev_t3' } });
  const res = await DirectorKernel.executeGoal(
    ctx,
    {
      taskId: 't3_missing_audio',
      goalType: 'CUSTOM',
      intent: '尝试分析无音轨素材的韵律',
      inputType: 'reverse_video',
      requiredCapabilities: ['reverse.audio_prosody'],
      availableEvidence: ['video_file', 'video_frames'],
      contextFacts: { hasAudio: false, hasVideo: true },
    },
    { registry },
  );

  const audioBlocked = res.skippedSteps.find((s) => s.skillId === 'test:audio-prosody');
  const ok =
    res.finalStatus === 'BLOCKED' &&
    !runCounts.has('test:audio-prosody') &&
    Boolean(audioBlocked && audioBlocked.status === 'BLOCKED' && (audioBlocked.missingEvidence?.length ?? 0) > 0);
  check(
    'T3 缺少音轨时音频技能被显式阻断，不执行且不假成功',
    ok,
    `finalStatus=${res.finalStatus}, missing=${audioBlocked?.missingEvidence?.join(',')}`,
  );
}

async function test4_S1NeedsReviewBlocksDownstream(): Promise<void> {
  const { registry, runCounts } = buildMockDirectorRegistry({ s1Status: 'NEEDS_REVIEW' });
  const ctx = buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: 'proj_t4' } });
  const res = await DirectorKernel.executeGoal(
    ctx,
    {
      taskId: 't4_s1_needs_review',
      goalType: 'DESIGN_PERFORMANCE',
      intent: '生成第 2 场表演设计',
      inputType: 'original_script',
      availableEvidence: ['script_text'],
    },
    { registry },
  );

  const ok =
    res.finalStatus === 'REVIEW_REQUIRED' &&
    runCounts.get('test:s1-story') === 1 &&
    !runCounts.has('test:s2-emotion') &&
    !runCounts.has('test:s3-performance') &&
    res.replanHistory.some((r) => r.action === 'BLOCK_FOR_REVIEW' && r.skippedSkillIds.includes('test:s2-emotion'));
  check(
    'T4 S1 返回 NEEDS_REVIEW：立即阻断 S2/S3 下游等待人工确认',
    ok,
    `finalStatus=${res.finalStatus}, replanActions=[${res.replanHistory.map((r) => r.action).join(',')}]`,
  );
}

async function test5_S5PolishFailDegradesToDeterministic(): Promise<void> {
  // 让润色技能前 2 次均失败（首次 + 1 次有限重试），触发降级替代确定性编译
  const { registry, runCounts } = buildMockDirectorRegistry({ s5PolishFailuresBeforeSuccess: 5 });
  const ctx = buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: 'proj_t5' } });
  const res = await DirectorKernel.executeGoal(
    ctx,
    {
      taskId: 't5_s5_fallback',
      goalType: 'COMPILE_VIDEO_PROMPT',
      intent: '编译最终视频提示词（模拟润色超时降级）',
      inputType: 'original_script',
      availableEvidence: ['script_text'],
      existingArtifacts: [
        { skillId: 'test:facts-adapt', status: 'FRESH', output: {} },
        { skillId: 'test:s1-story', status: 'FRESH', output: {} },
        { skillId: 'test:s2-emotion', status: 'FRESH', output: {} },
        { skillId: 'test:s3-performance', status: 'FRESH', output: {} },
      ],
    },
    { registry },
  );

  const fallbackOut = res.outputs['test:s5-compile-deterministic'] as { mode?: string } | undefined;
  const fallbackStep = res.run.steps.find((s) => s.skillId === 'test:s5-compile-deterministic');
  const ok =
    res.finalStatus === 'COMPLETED' &&
    runCounts.get('test:s5-compile-polish') === 2 && // 首次 + 1次有限重试
    runCounts.get('test:s5-compile-deterministic') === 1 &&
    fallbackOut?.mode === 'deterministic_fallback' &&
    fallbackStep?.replannedFrom !== undefined &&
    res.replanHistory.some((r) => r.action === 'RETRY') &&
    res.replanHistory.some((r) => r.action === 'REPLACE_FALLBACK' && r.replacedSkillIds[0]?.to === 'test:s5-compile-deterministic');
  check(
    'T5 S5 润色失败：有限重试后自动降级至确定性编译并成功收尾',
    ok,
    `polishRuns=${runCounts.get('test:s5-compile-polish')}, fallbackRuns=${runCounts.get('test:s5-compile-deterministic')}, replans=${res.replanCount}`,
  );
}

async function test6_ReplanCapNeverExceeds5(): Promise<void> {
  const skills: SkillManifest[] = [];
  for (let i = 0; i < 10; i++) {
    const id = `test:step-${i}`;
    skills.push(
      makeSkill({
        skillId: id,
        name: `步骤 ${i}`,
        capabilities: i === 0 ? ['test.cap_chain'] : [],
        handler: async () => succeedResult(skills[i], { output: { i }, evidence: [], confidence: 0.8 }),
      }),
    );
  }
  const registry = new SkillRegistry(skills);
  const ctx = buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: 'proj_t6' } });

  let idx = 1;
  const res = await DirectorKernel.executeGoal(
    ctx,
    {
      taskId: 't6_replan_cap',
      goalType: 'CUSTOM',
      intent: '验证重规划上限永不超过 5',
      inputType: 'original_script',
      requiredCapabilities: ['test.cap_chain'],
      maxReplanCount: 99, // 故意传超限值，必须被钳位到 5
    },
    {
      registry,
      customReplan: () => {
        if (idx < 10) {
          const nextId = `test:step-${idx++}`;
          return {
            add: [{ skillId: nextId, reason: `连续动态追加 ${nextId}`, dependsOn: [] }],
            action: 'ADD_STEPS',
            note: `第 ${idx - 1} 次连续追加`,
          };
        }
        return undefined;
      },
    },
  );

  const ok =
    res.replanCount === MAX_REPLAN_COUNT &&
    res.replanCount <= 5 &&
    res.blockedReasons.some((r) => r.includes('重规划次数已达上限（5）'));
  check(
    'T6 重规划硬上限保护：即便请求 99 次且持续追加，replanCount 严格 <= 5',
    ok,
    `replanCount=${res.replanCount}, stepsExecuted=${res.run.steps.length}`,
  );
}

async function test7_DagReorderCycleAndNoDuplicateRun(): Promise<void> {
  // 7a: 乱序重规划追加（先追加 B 依赖 A，再追加 A）→ 必须按 A -> B 拓扑序执行，且不重复执行已成功的 seed
  const order: string[] = [];
  const counts = new Map<string, number>();
  const mk = (skillId: string, dependsOn: string[] = [], cap?: string): SkillManifest => {
    const m = makeSkill({
      skillId,
      name: skillId,
      capabilities: cap ? [cap] : [],
      dependsOn,
      handler: async () => {
        order.push(skillId);
        counts.set(skillId, (counts.get(skillId) ?? 0) + 1);
        return succeedResult(m, { output: { ok: skillId }, evidence: [], confidence: 0.9 });
      },
    });
    return m;
  };
  const seed = mk('test:seed', [], 'test.dag');
  const nodeA = mk('test:node-a', ['test:seed']);
  const nodeB = mk('test:node-b', ['test:node-a']);
  const registry = new SkillRegistry([seed, nodeA, nodeB]);
  const ctx = buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: 'proj_t7a' } });

  const resA = await DirectorKernel.executeGoal(
    ctx,
    {
      taskId: 't7_reorder_and_dedup',
      goalType: 'CUSTOM',
      intent: '验证重规划后拓扑重排与防重复执行',
      inputType: 'original_script',
      requiredCapabilities: ['test.dag'],
    },
    {
      registry,
      customReplan: (result) => {
        if (result.skillId === 'test:seed') {
          return {
            // 故意乱序：先放 node-b（依赖 node-a），再放 node-a，并故意塞入已成功的 test:seed
            add: [
              { skillId: 'test:node-b', reason: '下游节点 B', dependsOn: ['test:node-a'] },
              { skillId: 'test:node-a', reason: '前置节点 A', dependsOn: ['test:seed'] },
              { skillId: 'test:seed', reason: '尝试重复入队已成功步骤', dependsOn: [] },
            ],
            action: 'ADD_STEPS',
            note: '乱序追加 A/B 并测试重复入队拦截',
          };
        }
        return undefined;
      },
    },
  );
  const orderA = [...order];
  const seedRunsA = counts.get('test:seed') ?? 0;

  // 7b: 依赖环检测（同步单测 + 运行时重规划引入环拦截）
  let sortCaughtCycle = false;
  try {
    sortPlanSteps([
      { skillId: 'cyc:a', reason: 'a', dependsOn: ['cyc:b'] },
      { skillId: 'cyc:b', reason: 'b', dependsOn: ['cyc:a'] },
    ]);
  } catch (err) {
    sortCaughtCycle = err instanceof Error && err.message.includes('成环');
  }

  const resCycle = await runDirectorTask(
    {
      taskId: 't7_cycle_replan',
      itemId: 'proj_t7b',
      taskType: 'custom',
      intent: '重规划引入环检测',
      constraints: [],
      inputs: { activeRoot: tmpRoot },
    },
    {
      registry,
      plan: { rationale: 'test', steps: [{ skillId: 'test:seed', reason: 'start', dependsOn: [] }] },
      onStepComplete: (result) => {
        if (result.skillId === 'test:seed') {
          return {
            add: [
              { skillId: 'cyc:x', reason: 'x', dependsOn: ['cyc:y'] },
              { skillId: 'cyc:y', reason: 'y', dependsOn: ['cyc:x'] },
            ],
            note: '故意注入依赖环',
          };
        }
        return undefined;
      },
    },
  );

  const ok =
    resA.finalStatus === 'COMPLETED' &&
    orderA.join(' -> ') === 'test:seed -> test:node-a -> test:node-b' &&
    seedRunsA === 1 &&
    sortCaughtCycle &&
    resCycle.finalStatus === 'BLOCKED' &&
    resCycle.blockedReasons.some((r) => r.includes('成环'));
  check(
    'T7 依赖图重排、防环检测与防已成功步骤重复执行',
    ok,
    `order=[${orderA.join(' -> ')}], seedRuns=${seedRunsA}, cycleBlocked=${sortCaughtCycle}, cycleStatus=${resCycle.finalStatus}`,
  );
}

async function test8_AuditPreservesFullLineage(): Promise<void> {
  // 直接读取 T5 真实落盘的审计文件，检验 planRationale / selectionReason / stepSeq / replannedFrom / replans
  const loaded = loadAuditTask(tmpRoot, 'proj_t5', 't5_s5_fallback');
  const seqs = loaded.steps.map((s) => s.stepSeq);
  const monotonic = seqs.every((v, idx) => v === idx + 1);
  const allHaveSelectionReason = loaded.steps.every((s) => typeof s.selectionReason === 'string' && s.selectionReason.trim().length > 0);
  const retryStep = loaded.steps.find((s) => s.skillId === 'test:s5-compile-polish' && s.replannedFrom !== undefined);
  const fallbackStep = loaded.steps.find((s) => s.skillId === 'test:s5-compile-deterministic');
  const fallbackReplan = loaded.replans.find((r) => r.action === 'REPLACE_FALLBACK');

  const ok =
    Boolean(loaded.meta.planRationale && loaded.meta.planRationale.includes('COMPILE_VIDEO_PROMPT')) &&
    Array.isArray(loaded.meta.skippedSteps) &&
    loaded.meta.skippedSteps.length >= 4 &&
    loaded.meta.replanCount === loaded.replans.length &&
    loaded.replans.length >= 2 &&
    monotonic &&
    allHaveSelectionReason &&
    Boolean(retryStep && retryStep.replannedFrom === 2) &&
    Boolean(fallbackStep && fallbackStep.replannedFrom === 3) &&
    Boolean(
      fallbackReplan &&
      fallbackReplan.triggeredBySkillId === 'test:s5-compile-polish' &&
      fallbackReplan.replacedSkillIds.some((x) => x.to === 'test:s5-compile-deterministic'),
    );

  check(
    'T8 审计落盘完整保留 planRationale / selectionReason / stepSeq / replannedFrom / replans',
    ok,
    `seqs=[${seqs.join(',')}], replans=${loaded.replans.length}, skipped=${loaded.meta.skippedSteps?.length}`,
  );
}

function test9_CompatibilityGuardrails(): void {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const kernelSrc = fs.readFileSync(path.join(repoRoot, 'server/director/kernel.ts'), 'utf8');
  const kernelImportsSkills = /from\s+'\.\/skills\//.test(kernelSrc);

  const realRegistry = buildRegistry(tmpRoot);
  const defaultReversePlan = planTask(realRegistry, {
    taskId: 'compat_rev_8',
    itemId: 'compat_item',
    taskType: 'reverse_full_analysis',
    intent: '兼容性检查',
    constraints: ['reverse-analysis', 'reverse-full-analysis'],
    inputs: { activeRoot: tmpRoot },
  });
  const ids = defaultReversePlan.steps.map((s) => s.skillId);
  const hasPlotEventInDefault = ids.includes('executable:reverse-plot-event-understanding');
  const hasCoreP0C =
    ids.includes('executable:reverse-dialogue-context-analysis') &&
    ids.includes('executable:reverse-prosody-performance-analysis') &&
    ids.includes('executable:reverse-story-beat-analysis') &&
    ids.includes('executable:reverse-character-continuity-analysis') &&
    ids.includes('executable:reverse-result-synthesis') &&
    ids.includes('executable:reverse-finished-video-analysis');

  const ok = !kernelImportsSkills && ids.length === 8 && !hasPlotEventInDefault && hasCoreP0C;
  check(
    'T9 兼容护栏：默认反推 8 步链不变、未混入剧情事件 Skill、kernel 无 ./skills/ 引用',
    ok,
    `defaultSteps=${ids.length}, plotEventInDefault=${hasPlotEventInDefault}, kernelImportsSkills=${kernelImportsSkills}`,
  );
}

async function main(): Promise<void> {
  await test1_OnlyUnderstandScript();
  await test2_EditScene2DialogueSkipsFresh();
  await test3_MissingAudioBlocksAudioSkill();
  await test4_S1NeedsReviewBlocksDownstream();
  await test5_S5PolishFailDegradesToDeterministic();
  await test6_ReplanCapNeverExceeds5();
  await test7_DagReorderCycleAndNoDuplicateRun();
  await test8_AuditPreservesFullLineage();
  test9_CompatibilityGuardrails();

  const failed = checks.filter(([, ok]) => !ok);
  console.log(`\nStage A1 离线测试汇总：共 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
  console.log(`临时证据目录（保留在系统 tmp，不污染正式库）：${tmpRoot}`);
  if (failed.length > 0) {
    console.error('失败用例：', failed.map(([n]) => n).join('；'));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Stage A1 测试执行异常：', err);
  process.exit(1);
});
