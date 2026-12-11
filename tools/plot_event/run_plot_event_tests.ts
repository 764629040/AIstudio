/**
 * 剧情事件理解 Skill 自动化验收。
 *
 * 真实项目接口：
 * - buildRegistry / planTask / runReversePlotEventPipeline / DirectorAuditStore
 * - 直接调用官方 manifest.handler，走真实结构/场景/人物/对白证据文件
 *
 * 模型调用全部为 fake invoker，不消耗真实模型额度；真实多模态语义验收
 * 单独保留为 BLOCKED，不能用本测试冒充“真实视频理解通过”。
 */

import fs from 'node:fs';
import path from 'node:path';

import { planTask } from '../../server/director/dispatcher.ts';
import { buildRegistry } from '../../server/director/skill-registry.ts';
import { runReversePlotEventPipeline } from '../../server/director/reverse-skill-pipeline.ts';
import {
  REVERSE_PLOT_EVENT_SKILL_ID,
  readPlotEventUnderstanding,
  reversePlotEventUnderstandingManifest,
  type PlotEventDocument,
  type PlotModelInvoker,
} from '../../server/director/skills/reverse-plot-event-understanding.skill.ts';
import type { SkillExecutionContext, SkillResult } from '../../server/director/skill-types.ts';

const ROOT = path.resolve(process.env.PLOT_EVENT_ROOT || '.p0c3_lab');
const ITEM_ROOT = path.join(ROOT, '.director_reverse_lab');
const A_ITEM = 'P0C3_A';
const A_RUN = 'p0c_1796991032385_umae40';
const B_ITEM = 'P0C3_B2';
const C2_ROOT = path.resolve(process.env.P0C2_ROOT || '.p0c2_lab');
const C2_ITEM = 'P0C2_CN';
const C2_RUN = 'p0c_1796988919033_6bubou';
const OUT_ROOT = path.join(ROOT, 'plot_event_tests');
const EVIDENCE_DIR = path.resolve('docs/evidence/plot-event');

interface Check { id: string; pass: boolean; detail: string; }
const checks: Check[] = [];
function check(id: string, pass: boolean, detail: string): void {
  checks.push({ id, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id} :: ${detail}`);
}
function readJson<T = unknown>(filePath: string): T | null {
  return fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) as T : null;
}

const A_DIR = path.join(ITEM_ROOT, A_ITEM);
const A_STRUCTURE = path.join(A_DIR, 'skills', `run_${A_RUN}`, 'shot-boundary', 'structure.json');
const A_SCENES = path.join(A_DIR, 'skills', `run_${A_RUN}`, 'scene-segmentation', 'scenes.json');
const A_CHARACTER = path.join(A_DIR, 'skills', `run_${A_RUN}`, 'character-continuity', 'character_continuity.json');
const A_VIDEO = path.join(A_DIR, 'source.mp4');
const C2_DIR = path.join(C2_ROOT, '.director_reverse_lab', C2_ITEM);
const C2_STRUCTURE = path.join(C2_DIR, 'skills', `run_${C2_RUN}`, 'shot-boundary', 'structure.json');
const C2_SCENES = path.join(C2_DIR, 'skills', `run_${C2_RUN}`, 'scene-segmentation', 'scenes.json');
const C2_DIALOGUE = path.join(C2_DIR, 'skills', `run_${C2_RUN}`, 'dialogue-context', 'dialogue_context.json');
const C2_VIDEO = path.join(C2_DIR, 'source.mp4');

interface PromptFacts {
  windowId: string;
  shots: Array<{ shotId: string; startSec: number; endSec: number }>;
  actors: Array<{ actorRef: string }>;
  dialogue: Array<{ dialogueRef: string }>;
}

function parsePrompt(prompt: string): PromptFacts {
  const windowId = prompt.match(/分析窗口：([^；]+)/)?.[1] || 'WUNKNOWN';
  const shotsRaw = prompt.match(/窗口镜头：(\[[\s\S]*?\])\n可用人物/)?.[1] || '[]';
  const actorsRaw = prompt.match(/可用人物视觉实例：(\[[\s\S]*?\])\n可用人物身份候选/)?.[1] || '[]';
  const dialogueRaw = prompt.match(/可用对白（ASR 转写，说话人可能是 UNKNOWN）：(\[[\s\S]*?\])\n/)?.[1] || '[]';
  return {
    windowId,
    shots: JSON.parse(shotsRaw),
    actors: JSON.parse(actorsRaw),
    dialogue: JSON.parse(dialogueRaw),
  };
}

function fakeInvoker(mode: 'normal' | 'multi' | 'prohibited' | 'bad-json' | 'throw' | 'invalid-shot' | 'unknown-actor' | 'bad-time' | 'empty' | 'bad-refs' = 'normal'): PlotModelInvoker {
  return async (req) => {
    if (mode === 'throw') throw new Error('FAKE_MODEL_TIMEOUT');
    if (mode === 'bad-json') return { text: 'not a json', engine: 'FAKE_PLOT_MODEL', modality: 'image' };
    const facts = parsePrompt(req.prompt);
    if (mode === 'empty') {
      return { text: JSON.stringify({ events: [] }), engine: 'FAKE_PLOT_MODEL', modality: 'image' };
    }
    if (mode === 'invalid-shot') {
      return {
        text: JSON.stringify({ events: [{ windowId: facts.windowId, shotIds: ['S999'], startSec: 0, endSec: 1, action: 'bad' }] }),
        engine: 'FAKE_PLOT_MODEL',
        modality: 'image',
      };
    }
    const actorsForShot = (shotIndex: number) => {
      const shotId = facts.shots[Math.min(shotIndex, facts.shots.length - 1)].shotId;
      return facts.actors.filter((a) => (a as { shotId?: string }).shotId === shotId);
    };
    const common = (index: number, actorList: Array<Record<string, unknown>>) => {
      const shot = facts.shots[Math.min(index, facts.shots.length - 1)];
      return {
        windowId: facts.windowId,
        eventType: 'VISIBLE_ACTION',
        shotIds: [shot.shotId],
        startSec: shot.startSec,
        endSec: shot.endSec,
        actors: actorList,
        action: index === 0 ? '拿起手机' : '转身',
        object: index === 0 ? '手机' : 'UNKNOWN',
        stateChanges: index === 0 ? ['手机离手'] : [],
        dialogueRefs: facts.dialogue.length > 0 ? [facts.dialogue[0].dialogueRef] : [],
        observedFacts: [index === 0 ? '手臂抬起并握持物体' : '人物身体转向'],
        inferences: [],
        unknowns: [],
        confidence: 0.7,
      };
    };
    const actorListForShot = (index: number) => {
      const matching = actorsForShot(index);
      return matching.length > 0
        ? matching.map((a) => ({ actorRef: a.actorRef, role: 'AGENT' }))
        : [{ actorRef: 'UNKNOWN', role: 'UNKNOWN' }];
    };
    let events: unknown[] = [
      common(0, mode === 'unknown-actor'
        ? [{ actorRef: 'UNKNOWN', role: 'UNKNOWN' }]
        : actorListForShot(0)),
    ];
    if (mode === 'bad-time') {
      events = [{ ...common(0, actorListForShot(0)), startSec: 999, endSec: 1000 }];
    }
    if (mode === 'bad-refs') {
      events = [{
        ...common(0, [{ actorRef: 'VI999', role: 'AGENT' }]),
        dialogueRefs: facts.dialogue.length > 0 ? ['D999'] : ['D999'],
      }];
    }
    if (mode === 'multi') {
      const two = actorsForShot(0).slice(0, 2).map((a) => ({ actorRef: a.actorRef, role: 'AGENT' }));
      events = [
        common(0, two.length > 0 ? two : actorListForShot(0)),
        common(1, actorListForShot(1)),
      ];
    }
    if (mode === 'prohibited') {
      events = [{
        ...common(0, actorListForShot(0)),
        inferences: ['因为想发泄所以摔手机'],
      }];
      return {
        text: JSON.stringify({
          events,
          relations: [{ sourceEventId: 'X', targetEventId: 'Y', relationType: 'CAUSES' }],
        }),
        engine: 'FAKE_PLOT_MODEL',
        modality: 'image',
      };
    }
    return { text: JSON.stringify({ events }), engine: 'FAKE_PLOT_MODEL', modality: 'image' };
  };
}

function makeCtx(params: {
  activeRoot?: string;
  itemId: string;
  videoPath: string;
  structurePath: string;
  scenesPath: string;
  dialoguePath?: string | null;
  characterPath?: string | null;
  runId: string;
  modelInvoker: PlotModelInvoker;
}): SkillExecutionContext {
  const activeRoot = params.activeRoot || ROOT;
  const outDir = path.join(path.resolve(activeRoot), '.director_reverse_lab', params.itemId, 'skills', `run_${params.runId}`);
  fs.mkdirSync(outDir, { recursive: true });
  return {
    activeRoot,
    itemId: params.itemId,
    taskId: `task_${params.runId}`,
    inputs: {
      videoPath: params.videoPath,
      videoRel: path.basename(params.videoPath),
      outDir,
      runId: params.runId,
      structurePath: params.structurePath,
      scenesPath: params.scenesPath,
      ...(params.dialoguePath ? { dialoguePath: params.dialoguePath } : {}),
      ...(params.characterPath ? { characterPath: params.characterPath } : {}),
      modelInvoker: params.modelInvoker,
    },
    upstream: {},
  };
}

async function runDirect(params: {
  activeRoot?: string;
  itemId: string;
  videoPath: string;
  structurePath: string;
  scenesPath: string;
  dialoguePath?: string | null;
  characterPath?: string | null;
  runId: string;
  mode?: Parameters<typeof fakeInvoker>[0];
}): Promise<{ result: SkillResult; doc: PlotEventDocument | null; outDir: string }> {
  const ctx = makeCtx({
    activeRoot: params.activeRoot,
    itemId: params.itemId,
    videoPath: params.videoPath,
    structurePath: params.structurePath,
    scenesPath: params.scenesPath,
    dialoguePath: params.dialoguePath || null,
    characterPath: params.characterPath || null,
    runId: params.runId,
    modelInvoker: fakeInvoker(params.mode || 'normal'),
  });
  const handler = reversePlotEventUnderstandingManifest().handler!;
  const result = await handler(ctx);
  const pathOut = path.join(ctx.inputs.outDir as string, 'plot-event-understanding', 'plot_understanding.json');
  return { result, doc: readJson<PlotEventDocument>(pathOut), outDir: ctx.inputs.outDir as string };
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  const registry = buildRegistry(ROOT);
  const reverseSkills = registry.list((m) => m.domain === 'reverse-analysis');
  const active = reverseSkills.filter((m) => m.status === 'active' && m.enabled !== false);
  const disabled = reverseSkills.filter((m) => m.status === 'disabled');
  check('REGISTRY', Boolean(registry.get(REVERSE_PLOT_EVENT_SKILL_ID)), `官方反推共 ${reverseSkills.length} 项，active ${active.length}，disabled ${disabled.length}`);
  const manifest = registry.get(REVERSE_PLOT_EVENT_SKILL_ID);
  check(
    'MANIFEST',
    Boolean(manifest && manifest.zone === 'executable' && manifest.status === 'active' && typeof manifest.handler === 'function'),
    `id=${manifest?.skillId || '缺失'} zone=${manifest?.zone || ''} status=${manifest?.status || ''} handler=${typeof manifest?.handler}`,
  );

  const plotPlan = planTask(registry, {
    taskId: 'plan_plot',
    itemId: A_ITEM,
    taskType: 'reverse_plot_event_understanding',
    intent: '剧情事件理解',
    constraints: ['reverse.plot_event_understanding', 'reverse.character_continuity'],
    inputs: {},
  });
  const plotPlanIds = plotPlan.steps.map((s) => s.skillId);
  check(
    'DISPATCH_PLAN',
    plotPlanIds.includes(REVERSE_PLOT_EVENT_SKILL_ID) &&
      plotPlanIds.includes('executable:reverse-character-continuity-analysis') &&
      !plotPlanIds.includes('executable:reverse-result-synthesis'),
    `plan=${plotPlanIds.join(' -> ')}`,
  );
  const fullPlan = planTask(registry, {
    taskId: 'plan_full',
    itemId: A_ITEM,
    taskType: 'reverse_full_analysis',
    intent: '默认全链',
    constraints: ['reverse-analysis', 'reverse-full-analysis'],
    inputs: {},
  });
  check(
    'DEFAULT_FULL_CHAIN_UNCHANGED',
    !fullPlan.steps.some((s) => s.skillId === REVERSE_PLOT_EVENT_SKILL_ID),
    `默认全链 ${fullPlan.steps.length} 步，未包含剧情事件技能`,
  );

  const baseRunId = `plot_test_${Date.now()}`;
  const aNormal = await runDirect({
    itemId: A_ITEM,
    videoPath: A_VIDEO,
    structurePath: A_STRUCTURE,
    scenesPath: A_SCENES,
    characterPath: A_CHARACTER,
    runId: `${baseRunId}_a`,
  });
  check(
    'A_NORMAL_NO_AUDIO',
    aNormal.result.status === 'SUCCEEDED' &&
      Boolean(aNormal.doc) &&
      aNormal.doc!.source.hasAudio === false &&
      aNormal.doc!.events.length > 0 &&
      aNormal.doc!.validation.pass === true,
    `status=${aNormal.result.status} events=${aNormal.doc?.events.length} windows=${aNormal.doc?.windows.length} hasAudio=${aNormal.doc?.source.hasAudio} validation=${aNormal.doc?.validation.pass}`,
  );
  const aRead = readPlotEventUnderstanding(ROOT, A_ITEM, `${baseRunId}_a`);
  check(
    'READ_BY_RUN_ID',
    Boolean(aRead) && aRead!.runId === `${baseRunId}_a` && aRead!.events.length === aNormal.doc!.events.length,
    `runId=${aRead?.runId} events=${aRead?.events.length}`,
  );

  const aMulti = await runDirect({
    itemId: A_ITEM,
    videoPath: A_VIDEO,
    structurePath: A_STRUCTURE,
    scenesPath: A_SCENES,
    characterPath: A_CHARACTER,
    runId: `${baseRunId}_multi`,
    mode: 'multi',
  });
  check(
    'MULTI_EVENT_MULTI_ACTOR',
    Boolean(aMulti.doc) &&
      aMulti.doc!.events.length >= 2 &&
      aMulti.doc!.events.some((e) => e.actors.length >= 2) &&
      aMulti.doc!.events.some((e) => e.actors.every((a) => a.actorRef.startsWith('VI') || a.actorRef === 'UNKNOWN')),
    `events=${aMulti.doc?.events.length} actorCounts=${aMulti.doc?.events.map((e) => e.actors.length).join('/')}`,
  );

  const c2Normal = await runDirect({
    activeRoot: C2_ROOT,
    itemId: C2_ITEM,
    videoPath: C2_VIDEO,
    structurePath: C2_STRUCTURE,
    scenesPath: C2_SCENES,
    dialoguePath: C2_DIALOGUE,
    runId: `${baseRunId}_c2`,
  });
  const c2DialogueRefs = c2Normal.doc?.events.flatMap((e) => e.dialogueRefs) || [];
  check(
    'DIALOGUE_BINDING',
    Boolean(c2Normal.doc) &&
      c2Normal.doc!.source.hasAudio === true &&
      c2DialogueRefs.length > 0 &&
      c2DialogueRefs.every((id) => c2Normal.doc!.events.some((e) => e.dialogueRefs.includes(id))),
    `events=${c2Normal.doc?.events.length} dialogueRefs=${c2DialogueRefs.slice(0, 4).join(',')}`,
  );

  const aCc = await runDirect({
    itemId: A_ITEM,
    videoPath: A_VIDEO,
    structurePath: A_STRUCTURE,
    scenesPath: A_SCENES,
    characterPath: A_CHARACTER,
    runId: `${baseRunId}_cc`,
    mode: 'normal',
  });
  check(
    'CHARACTER_INSTANCE_BINDING',
    Boolean(aCc.doc) &&
      aCc.doc!.events.some((e) => e.actors.some((a) => a.actorRef.startsWith('VI') || a.actorRef === 'UNKNOWN')),
    `actors=${aCc.doc?.events.flatMap((e) => e.actors.map((a) => a.actorRef)).slice(0, 6).join(',')}`,
  );

  // 模型把 CC 当 actor 时：只能降为 UNKNOWN + identityRef 候选。
  const ccAsActor = await runDirectWithRaw(
    `${baseRunId}_ccactor`,
    JSON.stringify({
      events: [{
        windowId: 'W01',
        shotIds: ['S01'],
        startSec: 0,
        endSec: 1,
        actors: [{ actorRef: 'CC01', role: 'AGENT' }],
        action: '站立',
      }],
    }),
  );
  check(
    'CC_NOT_PROMOTED',
    Boolean(ccAsActor.doc) &&
      ccAsActor.doc!.events[0].actors[0].actorRef === 'UNKNOWN' &&
      ccAsActor.doc!.events[0].actors[0].identityRef === 'CC01' &&
      ccAsActor.doc!.validation.identityNeverConfirmed === true,
    `actorRef=${ccAsActor.doc?.events[0]?.actors[0]?.actorRef} identityRef=${ccAsActor.doc?.events[0]?.actors[0]?.identityRef}`,
  );

  const prohibited = await runDirect({
    itemId: A_ITEM,
    videoPath: A_VIDEO,
    structurePath: A_STRUCTURE,
    scenesPath: A_SCENES,
    characterPath: A_CHARACTER,
    runId: `${baseRunId}_prohibited`,
    mode: 'prohibited',
  });
  check(
    'NO_CAUSAL_OR_MOTIVE',
    Boolean(prohibited.doc) &&
      prohibited.doc!.relations.every((r) => r.relationType === 'PRECEDES') &&
      prohibited.doc!.events.every((e) => e.inferences.every((t) => !/因为|所以|导致|动机|为了/.test(t))) &&
      prohibited.doc!.validation.noCausalRelations === true,
    `relations=${prohibited.doc?.relations.map((r) => r.relationType).join(',')} issues=${prohibited.doc?.validation.issues.slice(0, 2).join('；')}`,
  );

  const badJson = await runDirect({
    itemId: A_ITEM,
    videoPath: A_VIDEO,
    structurePath: A_STRUCTURE,
    scenesPath: A_SCENES,
    characterPath: A_CHARACTER,
    runId: `${baseRunId}_badjson`,
    mode: 'bad-json',
  });
  check(
    'MODEL_JSON_INVALID',
    badJson.result.status === 'FAILED' || badJson.result.status === 'INSUFFICIENT_EVIDENCE',
    `status=${badJson.result.status} events=${badJson.doc?.events.length} reason=${badJson.result.reason}`,
  );

  const thrown = await runDirect({
    itemId: A_ITEM,
    videoPath: A_VIDEO,
    structurePath: A_STRUCTURE,
    scenesPath: A_SCENES,
    characterPath: A_CHARACTER,
    runId: `${baseRunId}_throw`,
    mode: 'throw',
  });
  check(
    'MODEL_CALL_FAILED',
    thrown.result.status !== 'SUCCEEDED' && thrown.result.status !== 'NEEDS_REVIEW',
    `status=${thrown.result.status} events=${thrown.doc?.events.length} reason=${thrown.result.reason}`,
  );

  const invalidShot = await runDirect({
    itemId: A_ITEM,
    videoPath: A_VIDEO,
    structurePath: A_STRUCTURE,
    scenesPath: A_SCENES,
    characterPath: A_CHARACTER,
    runId: `${baseRunId}_invalidshot`,
    mode: 'invalid-shot',
  });
  check(
    'INVALID_EVIDENCE_REJECTED',
    invalidShot.result.status !== 'SUCCEEDED' &&
      (invalidShot.doc?.events.length || 0) === 0 &&
      (invalidShot.doc?.validation.issues || []).some((i) => i.includes('INVALID_EVENT_SHOT')),
    `status=${invalidShot.result.status} events=${invalidShot.doc?.events.length} issues=${invalidShot.doc?.validation.issues.slice(0, 2).join('；')}`,
  );

  // 真实 Dispatcher + 审计：在 B2 测试副本跑一次，不触碰正式剧库。
  const aUnknown = await runDirect({
    itemId: A_ITEM,
    videoPath: A_VIDEO,
    structurePath: A_STRUCTURE,
    scenesPath: A_SCENES,
    characterPath: A_CHARACTER,
    runId: `${baseRunId}_unknown`,
    mode: 'unknown-actor',
  });
  check(
    'UNKNOWN_ACTOR_PRESERVED',
    Boolean(aUnknown.doc) &&
      aUnknown.doc!.events.length > 0 &&
      aUnknown.doc!.events.every((e) => e.actors.some((a) => a.actorRef === 'UNKNOWN')) &&
      aUnknown.doc!.events.every((e) => e.unknowns.includes('TRUE_IDENTITY')),
    `status=${aUnknown.result.status} events=${aUnknown.doc?.events.length} unknowns=${aUnknown.doc?.events[0]?.unknowns.slice(0, 4).join(',')}`,
  );

  const aBadTime = await runDirect({
    itemId: A_ITEM,
    videoPath: A_VIDEO,
    structurePath: A_STRUCTURE,
    scenesPath: A_SCENES,
    characterPath: A_CHARACTER,
    runId: `${baseRunId}_badtime`,
    mode: 'bad-time',
  });
  check(
    'EVENT_TIME_OUT_OF_BOUNDS_REJECTED',
    aBadTime.result.status !== 'SUCCEEDED' &&
      (aBadTime.doc?.events.length || 0) === 0 &&
      (aBadTime.doc?.validation.issues || []).some((i) => i.includes('EVENT_TIME_OUT_OF_BOUNDS')),
    `status=${aBadTime.result.status} events=${aBadTime.doc?.events.length} issues=${aBadTime.doc?.validation.issues.slice(0, 2).join('；')}`,
  );

  const aEmpty = await runDirect({
    itemId: A_ITEM,
    videoPath: A_VIDEO,
    structurePath: A_STRUCTURE,
    scenesPath: A_SCENES,
    characterPath: A_CHARACTER,
    runId: `${baseRunId}_empty`,
    mode: 'empty',
  });
  check(
    'NO_EVENTS_IS_INSUFFICIENT_NOT_FAKE_SUCCESS',
    aEmpty.result.status === 'INSUFFICIENT_EVIDENCE' &&
      (aEmpty.doc?.events.length || 0) === 0,
    `status=${aEmpty.result.status} events=${aEmpty.doc?.events.length}`,
  );

  const badRefs = await runDirect({
    itemId: A_ITEM,
    videoPath: A_VIDEO,
    structurePath: A_STRUCTURE,
    scenesPath: A_SCENES,
    characterPath: A_CHARACTER,
    runId: `${baseRunId}_badrefs`,
    mode: 'bad-refs',
  });
  check(
    'INVALID_ACTOR_AND_DIALOGUE_REF_REJECTED',
    badRefs.result.status === 'NEEDS_REVIEW' &&
      badRefs.doc!.events.length > 0 &&
      badRefs.doc!.events[0].actors[0].actorRef === 'UNKNOWN' &&
      badRefs.doc!.events[0].dialogueRefs.length === 0 &&
      badRefs.doc!.validation.issues.some((i) => i.includes('UNKNOWN_OR_INVALID_ACTOR')) &&
      badRefs.doc!.validation.issues.some((i) => i.includes('INVALID_DIALOGUE_REF')),
    `status=${badRefs.result.status} actor=${badRefs.doc?.events[0]?.actors[0]?.actorRef} dialogue=${badRefs.doc?.events[0]?.dialogueRefs.length} issues=${badRefs.doc?.validation.issues.slice(0, 3).join('；')}`,
  );

  const pipelineRunId = `${baseRunId}_pipeline`;
  const bDir = path.join(ITEM_ROOT, B_ITEM);
  const bVideo = path.join(bDir, 'source.mp4');
  const pipeline = await runReversePlotEventPipeline(ROOT, {
    itemId: B_ITEM,
    videoPath: bVideo,
    videoRel: 'source.mp4',
    runId: pipelineRunId,
    analysisGoal: 'plot_event_understanding',
    modelInvoker: fakeInvoker('normal'),
  });
  const auditPath = path.join(ROOT, '.director_reverse_lab', '_director_audit', B_ITEM, `task-${pipeline.summary.taskId}.json`);
  const auditDone = fs.existsSync(auditPath);
  check(
    'DISPATCH_EXECUTION_AUDIT',
    pipeline.summary.steps.some((s) => s.skillId === REVERSE_PLOT_EVENT_SKILL_ID && s.status === 'SUCCEEDED') &&
      Boolean(pipeline.plotDocument) &&
      pipeline.summary.plan.steps.some((s) => s.skillId === REVERSE_PLOT_EVENT_SKILL_ID) &&
      auditDone,
    `status=${pipeline.summary.status} steps=${pipeline.summary.steps.map((s) => `${s.skillId}:${s.status}`).join(' -> ')} audit=${auditDone}`,
  );
  const pipelineRead = readPlotEventUnderstanding(ROOT, B_ITEM, pipelineRunId);
  check(
    'PIPELINE_READ_BY_RUN_ID',
    Boolean(pipelineRead) && pipelineRead!.runId === pipelineRunId && pipelineRead!.events.length > 0,
    `runId=${pipelineRead?.runId} events=${pipelineRead?.events.length}`,
  );

  // 证据引用、时间边界、覆盖率的可追溯检查。
  const aDoc = aNormal.doc!;
  check(
    'EVIDENCE_REF_TRACEABLE',
    aDoc.validation.allShotIdsValid &&
      aDoc.validation.allSceneIdsValid &&
      aDoc.validation.allFrameRefsValid &&
      aDoc.validation.allActorRefsValid &&
      aDoc.validation.allEventTimesInBounds &&
      aDoc.validation.allEventsHaveEvidence,
    `refs=${JSON.stringify({
      shot: aDoc.validation.allShotIdsValid,
      scene: aDoc.validation.allSceneIdsValid,
      frame: aDoc.validation.allFrameRefsValid,
      actor: aDoc.validation.allActorRefsValid,
      time: aDoc.validation.allEventTimesInBounds,
      evidence: aDoc.validation.allEventsHaveEvidence,
    })}`,
  );

  const failed = checks.filter((c) => !c.pass);
  const report = {
    generatedAt: new Date().toISOString(),
    root: ROOT,
    total: checks.length,
    passed: checks.length - failed.length,
    failed: failed.length,
    checks,
    samples: {
      a: aNormal.doc?.runId,
      c2: c2Normal.doc?.runId,
      pipeline: pipelineRunId,
      pipelineAudit: auditPath,
      pipelinePlot: pipeline.summary.outputs.plotUnderstandingPath,
    },
    note: '模型为 fake invoker；真实多模态语义验收 BLOCKED，未消耗真实模型额度',
  };
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'plot_event_tests.json'), JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'registry_snapshot.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    activeRoot: ROOT,
    total: reverseSkills.length,
    active: active.length,
    disabled: disabled.length,
    skills: reverseSkills.map((m) => ({ skillId: m.skillId, status: m.status, handler: Boolean(m.handler), tags: m.tags })),
  }, null, 2), 'utf8');

  console.log(`\nRESULT ${checks.length - failed.length}/${checks.length} PASS`);
  if (failed.length > 0) process.exitCode = 1;
}

async function runDirectWithRaw(runId: string, rawText: string): Promise<{ result: SkillResult; doc: PlotEventDocument | null }> {
  const ctx = makeCtx({
    itemId: A_ITEM,
    videoPath: A_VIDEO,
    structurePath: A_STRUCTURE,
    scenesPath: A_SCENES,
    characterPath: A_CHARACTER,
    runId,
    modelInvoker: async () => ({ text: rawText, engine: 'FAKE_PLOT_MODEL', modality: 'image' }),
  });
  const handler = reversePlotEventUnderstandingManifest().handler!;
  const result = await handler(ctx);
  const doc = readJson<PlotEventDocument>(path.join(ctx.inputs.outDir as string, 'plot-event-understanding', 'plot_understanding.json'));
  return { result, doc };
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
