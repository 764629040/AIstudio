/**
 * AI 导演第二阶段 · 自动化测试（阶段 A/C/D 离线部分）。
 *
 * 覆盖：
 * - 技能注册与发现（四分区、清单字段完整）
 * - 统一执行状态机（NOT_FOUND / NOT_IMPLEMENTED / SUCCEEDED / FAILED / NEEDS_REVIEW / INSUFFICIENT_EVIDENCE / 输入缺失）
 * - 上游输出传递到下游技能
 * - 作品上下文隔离（审计跨作品写入/读取拦截）
 * - 故障恢复（未收尾任务可被枚举）
 * - 动态调度：按标签能力匹配、依赖拓扑、中间结果触发重规划跳过
 * - 生成规划：段落边界优先、对白不拆、超长段落标注
 *
 * 运行：npx tsx tools/director/run_tests.ts
 * 本测试使用临时 REVERSE_LAB_DATA_DIR，不触碰正式剧库与历史 L2 数据。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'director-tests-'));
process.env.REVERSE_LAB_DATA_DIR = tmpRoot;

import { buildRegistry, registerExecutableSkill } from '../../server/director/skill-registry.ts';
import { invokeSkill, succeedResult } from '../../server/director/skill-runtime.ts';
import { DirectorAuditStore, loadAuditTask, recoverPendingTasks } from '../../server/director/skill-audit.ts';
import { runDirectorTask, planTask } from '../../server/director/dispatcher.ts';
import { planGenerationUnits, loadActiveModelProfiles } from '../../server/director/model-profiles.ts';
import { registerBuiltinExecutableSkills } from '../../server/director/register-builtin.ts';
import type {
  DirectorTask,
  SkillManifest,
  SkillResult,
} from '../../server/director/skill-types.ts';

const checks: Array<[string, boolean]> = [];
function check(name: string, ok: boolean): void {
  checks.push([name, ok]);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
}

function baseTask(over: Partial<DirectorTask> = {}): DirectorTask {
  return {
    taskId: 'task-test',
    itemId: 'item-alpha',
    taskType: 'reverse_analysis',
    intent: '测试任务',
    constraints: ['story'],
    inputs: { activeRoot: tmpRoot },
    ...over,
  };
}

// ---- 1. 注册与发现 ------------------------------------------------------------

function testRegistryDiscovery(): void {
  registerBuiltinExecutableSkills();
  const registry = buildRegistry(tmpRoot);

  const manifest: SkillManifest = {
    skillId: 'test:synthetic',
    name: '合成技能',
    version: '1.0.0',
    zone: 'executable',
    responsibility: '测试用',
    tags: ['story'],
    inputs: {},
    outputs: {},
    dependsOn: [],
    status: 'active',
    source: { kind: 'builtin', ref: '' },
    handler: async () =>
      succeedResult(manifest, { output: {}, evidence: [], confidence: 0.5 }),
  };
  registerExecutableSkill(manifest);
  check('注册表可按 ID 取回内置剧情技能', Boolean(registry.get('executable:story-understanding')));
  check('派生技能已注册',
    ['executable:character-analysis', 'executable:dialogue-analysis', 'executable:emotion-continuity', 'executable:synthesis']
      .every((id) => Boolean(registry.get(id))));
  check('资料型技能无可执行处理器', !registry.get('default:doc')?.handler);
}

// ---- 2. 执行状态机 ------------------------------------------------------------

async function testRuntimeStates(): Promise<void> {
  // NOT_FOUND
  const r1 = await invokeSkill(undefined, {}, { task: baseTask(), upstream: {} });
  check('技能不存在 → NOT_FOUND', r1.status === 'NOT_FOUND');

  // NOT_IMPLEMENTED（资料型清单无 handler）
  const readonlyManifest: SkillManifest = {
    skillId: 'default:doc',
    name: '只读资料',
    version: '1.0.0',
    zone: 'default',
    responsibility: '方法论',
    tags: [],
    inputs: {},
    outputs: {},
    dependsOn: [],
    status: 'read_only',
    source: { kind: 'file', ref: 'doc.md' },
  };
  const r2 = await invokeSkill(readonlyManifest, {}, { task: baseTask(), upstream: {} });
  check('资料型技能 → NOT_IMPLEMENTED', r2.status === 'NOT_IMPLEMENTED');

  // SUCCEEDED
  const okManifest: SkillManifest = {
    skillId: 'test:ok',
    name: '成功技能',
    version: '1.0.0',
    zone: 'executable',
    responsibility: '',
    tags: [],
    inputs: { requiredInput: { type: 'string', required: true, description: '' } },
    outputs: {},
    dependsOn: [],
    status: 'active',
    source: { kind: 'builtin', ref: '' },
    handler: async () =>
      succeedResult(okManifest, { output: { hello: 'world' }, evidence: ['frame:x'], confidence: 0.88 }),
  };
  const r3 = await invokeSkill(okManifest, { requiredInput: 'v' }, { task: baseTask(), upstream: {} });
  check('处理器成功 → SUCCEEDED', r3.status === 'SUCCEEDED' && (r3.output as { hello?: string })?.hello === 'world');

  // FAILED：处理器抛异常
  const boomManifest: SkillManifest = {
    skillId: 'test:boom',
    name: '异常技能',
    version: '1.0.0',
    zone: 'executable',
    responsibility: '',
    tags: [],
    inputs: {},
    outputs: {},
    dependsOn: [],
    status: 'active',
    source: { kind: 'builtin', ref: '' },
    handler: async () => {
      throw new Error('boom');
    },
  };
  const r4 = await invokeSkill(boomManifest, {}, { task: baseTask(), upstream: {} });
  check('处理器异常 → FAILED', r4.status === 'FAILED' && r4.error?.message === 'boom');

  // 输入缺失 → FAILED
  const r5 = await invokeSkill(okManifest, {}, { task: baseTask(), upstream: {} });
  check('必填输入缺失 → FAILED(INPUT_MISSING)', r5.status === 'FAILED' && r5.error?.code === 'INPUT_MISSING');

  // NEEDS_REVIEW 透传
  const reviewManifest: SkillManifest = {
    skillId: 'test:review',
    name: '待复核技能',
    version: '1.0.0',
    zone: 'executable',
    responsibility: '',
    tags: [],
    inputs: {},
    outputs: {},
    dependsOn: [],
    status: 'active',
    source: { kind: 'builtin', ref: '' },
    handler: async () => ({
      status: 'NEEDS_REVIEW',
      skillId: 'test:review',
      version: '1.0.0',
      reason: '需人工确认',
      inputSummary: { keys: [], sources: [] },
      evidence: [],
      confidence: 0.5,
      humanReview: { required: true, state: 'pending' },
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 0,
    }),
  };
  const r6 = await invokeSkill(reviewManifest, {}, { task: baseTask(), upstream: {} });
  check('需人工确认 → NEEDS_REVIEW', r6.status === 'NEEDS_REVIEW' && r6.humanReview.required);

  // INSUFFICIENT_EVIDENCE 透传
  const weakManifest: SkillManifest = {
    skillId: 'test:weak',
    name: '证据不足技能',
    version: '1.0.0',
    zone: 'executable',
    responsibility: '',
    tags: [],
    inputs: {},
    outputs: {},
    dependsOn: [],
    status: 'active',
    source: { kind: 'builtin', ref: '' },
    handler: async () => ({
      status: 'INSUFFICIENT_EVIDENCE',
      skillId: 'test:weak',
      version: '1.0.0',
      reason: '画面证据不足',
      inputSummary: { keys: [], sources: [] },
      evidence: [],
      confidence: 0.1,
      humanReview: { required: false, state: 'not_required' },
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 0,
    }),
  };
  const r7 = await invokeSkill(weakManifest, {}, { task: baseTask(), upstream: {} });
  check('证据不足 → INSUFFICIENT_EVIDENCE', r7.status === 'INSUFFICIENT_EVIDENCE');
}

// ---- 3. 审计隔离与恢复 ----------------------------------------------------------

function testAuditIsolation(): void {
  const storeA = new DirectorAuditStore(tmpRoot, 'item-alpha', 'task-a');
  storeA.recordTaskMeta({
    taskId: 'task-a',
    itemId: 'item-alpha',
    taskType: 'reverse_analysis',
    intent: 'A 作品',
    constraints: [],
    startedAt: new Date().toISOString(),
  });
  storeA.recordStep({
    taskId: 'task-a',
    itemId: 'item-alpha',
    stepSeq: 1,
    skillId: 'test:ok',
    version: '1.0.0',
    selectionReason: '测试',
    inputSummary: { keys: [], sources: [] },
    result: {} as SkillResult,
  });

  const storeB = new DirectorAuditStore(tmpRoot, 'item-beta', 'task-b');
  let crossBlocked = false;
  try {
    storeB.recordStep({
      taskId: 'task-b',
      itemId: 'item-alpha', // 跨作品写入尝试
      stepSeq: 1,
      skillId: 'test:ok',
      version: '1.0.0',
      selectionReason: '越权',
      inputSummary: { keys: [], sources: [] },
      result: {} as SkillResult,
    });
  } catch {
    crossBlocked = true;
  }
  check('跨作品审计写入被拦截', crossBlocked);

  let readBlocked = false;
  try {
    loadAuditTask(tmpRoot, 'item-beta', 'task-a');
  } catch {
    readBlocked = true;
  }
  check('跨作品审计读取被拦截', readBlocked);

  const pending = recoverPendingTasks(tmpRoot);
  check('未收尾任务进入恢复清单', pending.some((p) => p.itemId === 'item-alpha' && p.taskId === 'task-a'));
}

// ---- 4. 调度：能力匹配 / 依赖拓扑 / 中间结果影响后续 -----------------------------

async function testDispatcher(): Promise<void> {
  const storyManifest: SkillManifest = {
    skillId: 'test:story',
    name: '剧情',
    version: '1.0.0',
    zone: 'executable',
    responsibility: '',
    tags: ['reverse_analysis', 'story'],
    inputs: {},
    outputs: {},
    dependsOn: [],
    status: 'active',
    source: { kind: 'builtin', ref: '' },
    handler: async () =>
      succeedResult(storyManifest, {
        output: { segments: [{ segmentId: 'S1', emotionalState: '平静' }] },
        evidence: ['e'],
        confidence: 0.3,
      }),
  };
  const emotionManifest: SkillManifest = {
    skillId: 'test:emotion',
    name: '情绪',
    version: '1.0.0',
    zone: 'executable',
    responsibility: '',
    tags: ['reverse_analysis', 'emotion'],
    inputs: {},
    outputs: {},
    dependsOn: ['test:story'],
    status: 'active',
    source: { kind: 'builtin', ref: '' },
    handler: async () =>
      succeedResult(emotionManifest, { output: { continuity: 'continuous' }, evidence: [], confidence: 0.7 }),
  };
  const synthesisManifest: SkillManifest = {
    skillId: 'test:synthesis',
    name: '汇总',
    version: '1.0.0',
    zone: 'executable',
    responsibility: '',
    tags: ['reverse_analysis', 'synthesis'],
    inputs: {},
    outputs: {},
    dependsOn: ['test:story', 'test:emotion'],
    status: 'active',
    source: { kind: 'builtin', ref: '' },
    handler: async (ctx) =>
      succeedResult(synthesisManifest, { output: { upstream: Object.keys(ctx.upstream) }, evidence: [], confidence: 0.7 }),
  };

  const registry = new (await import('../../server/director/skill-registry.ts')).SkillRegistry(
    [storyManifest, emotionManifest, synthesisManifest],
  );
  const plan = planTask(registry, baseTask());
  check('规划仅选中能力匹配技能（3 项）', plan.steps.length === 3);

  const run = await runDirectorTask(baseTask(), {
    registry,
    onStepComplete: (result, state) => {
      if (result.skillId === 'test:story' && result.confidence < 0.5) {
        return { add: [], skip: ['test:emotion'], note: '剧情证据不足，跳过情绪连续性分析' };
      }
      return { add: [], skip: [] };
    },
  });

  const emotionStep = run.steps.find((s) => s.skillId === 'test:emotion');
  check('中间结果（低置信度）触发重规划并跳过下游',
    emotionStep === undefined && run.blockedReasons.some((r) => r.includes('test:emotion')));
  check('调度记录含重规划次数', run.replanCount >= 1);

  // 全成功路径：拓扑顺序 + 上游输出注入下游
  const okStoryManifest: SkillManifest = {
    ...storyManifest,
    handler: async () =>
      succeedResult(storyManifest, {
        output: { segments: [{ segmentId: 'S1', emotionalState: '平静' }] },
        evidence: ['e'],
        confidence: 0.9,
      }),
  };
  const registryOk = new (await import('../../server/director/skill-registry.ts')).SkillRegistry(
    [okStoryManifest, emotionManifest, synthesisManifest],
  );
  const runOk = await runDirectorTask(baseTask(), { registry: registryOk });
  const orderOk = runOk.steps.map((s) => s.skillId);
  check('全成功路径依赖按拓扑顺序执行',
    orderOk.indexOf('test:story') < orderOk.indexOf('test:emotion') &&
    orderOk.indexOf('test:emotion') < orderOk.indexOf('test:synthesis'));
  const synStepOk = runOk.steps.find((s) => s.skillId === 'test:synthesis');
  const upstream = (synStepOk?.result.output as { upstream?: string[] } | undefined)?.upstream;
  check('下游技能可读取上游输出', Array.isArray(upstream) && upstream.includes('test:story'));
}

// ---- 5. 生成规划 ---------------------------------------------------------------

function testPlanning(): void {
  const { units, notes } = planGenerationUnits(
    [
      { segmentId: 'S1', startTime: 0, endTime: 2, relatedShotIds: ['CLIP_1'] },
      { segmentId: 'S2', startTime: 2, endTime: 3.5, relatedShotIds: ['CLIP_2'] },
      { segmentId: 'S3', startTime: 3.5, endTime: 6, dialogue: '你好', relatedShotIds: ['CLIP_3'] },
      { segmentId: 'S4', startTime: 6, endTime: 20, relatedShotIds: ['CLIP_4'] },
    ],
    5,
  );
  check('短段落无对白时可合并为一个单元', units[0].segmentIds.length === 2);
  check('含对白段落不与邻段合并', units[1].segmentIds[0] === 'S3');
  check('超长段落产生拆分标注', notes.some((n) => n.includes('S4')));

  const profiles = loadActiveModelProfiles(tmpRoot);
  check('视频生成模型画像为未接入占位', profiles.some((p) => p.modelName.includes('not-integrated')));
  check('未接入生成 API 的限制已记录', profiles.some((p) => p.otherLimits.some((l) => l.includes('不接入'))));
}

// ---- 汇总 ----------------------------------------------------------------------

async function main(): Promise<void> {
  testRegistryDiscovery();
  await testRuntimeStates();
  testAuditIsolation();
  await testDispatcher();
  testPlanning();

  const failed = checks.filter(([, ok]) => !ok);
  console.log(`\n合计 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
  if (failed.length > 0) {
    console.error('失败用例：', failed.map(([n]) => n).join('；'));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('测试执行异常：', err);
  process.exit(1);
});
