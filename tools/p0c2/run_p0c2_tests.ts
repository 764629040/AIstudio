/**
 * P0-C2 自动化验收：剧情事件技能注册、真实 handler、Dispatcher 调度、
 * 证据候选、关系校验、段落边界、无音轨降级、汇总持久化与真实素材验证。
 *
 * 所有测试素材/产物都在 P0C2_LAB 独立目录，不写正式剧库。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { runDirectorTask } from '../../server/director/dispatcher.ts';
import { registerBuiltinExecutableSkills } from '../../server/director/register-builtin.ts';
import { runReverseSkillPipeline } from '../../server/director/reverse-skill-pipeline.ts';
import { buildRegistry } from '../../server/director/skill-registry.ts';
import { REVERSE_CHARACTER_CONTINUITY_SKILL_ID } from '../../server/director/skills/reverse-character-continuity-analysis.skill.ts';
import { REVERSE_DIALOGUE_SKILL_ID } from '../../server/director/skills/reverse-dialogue-context.skill.ts';
import { REVERSE_FULL_ANALYSIS_SKILL_ID } from '../../server/director/skills/reverse-finished-video-analysis.skill.ts';
import { REVERSE_PROSODY_SKILL_ID } from '../../server/director/skills/reverse-prosody-performance.skill.ts';
import { REVERSE_SYNTHESIS_SKILL_ID as REVERSE_RESULT_SYNTHESIS_SKILL_ID, reverseResultSynthesisManifest } from '../../server/director/skills/reverse-result-synthesis.skill.ts';
import { REVERSE_SCENE_SKILL_ID } from '../../server/director/skills/reverse-scene-segmentation.skill.ts';
import { REVERSE_SHOT_SKILL_ID } from '../../server/director/skills/reverse-shot-boundary.skill.ts';
import {
  REVERSE_STORY_BEAT_SKILL_ID,
  validateStoryGraph,
} from '../../server/director/skills/reverse-story-beat-analysis.skill.ts';

const activeRoot = path.resolve(process.env.P0C2_LAB || '.p0c2_lab');
const realSource = process.env.P0C2_SOURCE || '/Volumes/SD/VSCode/豆包/AI 短剧/.director_reverse_lab/rev_mxhfdaal_r091/2026-11-25_ATing微电影_当时的我意气风发听不见劝阻， 命运真是待我不薄，错过也是命运_7712040941637859688.mp4';

interface Check { id: string; pass: boolean; detail: string; }
const checks: Check[] = [];
function check(id: string, pass: boolean, detail: string): void {
  checks.push({ id, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id} :: ${detail}`);
}
function readJson(p: string): any {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}
function itemDirOf(itemId: string): string {
  return path.join(activeRoot, '.director_reverse_lab', itemId);
}
function sha256(p: string): string {
  return execFileSync('shasum', ['-a', '256', p], { encoding: 'utf8' }).split(/\s+/)[0];
}

if (!fs.existsSync(realSource)) throw new Error(`缺少真实测试素材：${realSource}`);
fs.mkdirSync(activeRoot, { recursive: true });
const tinyVideo = path.join(activeRoot, 'tiny_2s.mp4');
if (!fs.existsSync(tinyVideo)) {
  execFileSync('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', 'color=c=0x202020:s=320x180:d=2', '-r', '25',
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', tinyVideo,
  ], { stdio: 'ignore' });
}
registerBuiltinExecutableSkills();
const registry = buildRegistry(activeRoot);

// 0) 注册 / 契约 / 调度静态检查
const official = registry.list((m) => m.domain === 'reverse-analysis');
const active = official.filter((m) => m.status !== 'disabled' && m.enabled !== false);
check('p0c2.official.catalog.10.9.1', official.length === 10 && active.length === 9 && official.length - active.length === 1,
  `official=${official.length} active=${active.length} disabled=${official.length - active.length}`);
const storyManifest = registry.get(REVERSE_STORY_BEAT_SKILL_ID);
check('p0c2.story.manifest', Boolean(storyManifest) &&
  storyManifest?.domain === 'reverse-analysis' &&
  storyManifest?.source?.kind === 'builtin' &&
  storyManifest?.metadata?.official === true &&
  storyManifest?.status === 'active' &&
  storyManifest?.enabled === true &&
  typeof storyManifest?.handler === 'function',
  `${storyManifest?.status}/${storyManifest?.metadata?.official}/${typeof storyManifest?.handler}`);
check('p0c2.story.contract', Boolean(storyManifest?.inputs && storyManifest?.outputs && storyManifest?.evidenceRequirements && storyManifest?.failurePolicy && storyManifest?.consumes?.length),
  JSON.stringify({ inputs: Object.keys(storyManifest?.inputs || {}), outputs: Object.keys(storyManifest?.outputs || {}), consumes: storyManifest?.consumes }));
const { planTask } = await import('../../server/director/dispatcher.ts');
const plan = planTask(registry, {
  taskId: 'p0c2_plan_probe',
  itemId: 'P0C2_PLAN',
  taskType: 'reverse_story_probe',
  intent: 'plan probe',
  constraints: ['reverse.story_beat'],
  inputs: { activeRoot },
} as any);
const planOrder = plan.steps.map((s) => s.skillId);
const idx = (id: string) => planOrder.indexOf(id);
check('p0c2.plan.order', idx(REVERSE_SHOT_SKILL_ID) >= 0 && idx(REVERSE_SCENE_SKILL_ID) >= 0 && idx(REVERSE_STORY_BEAT_SKILL_ID) > idx(REVERSE_SCENE_SKILL_ID),
  planOrder.join(' -> '));

// 1) 合成边界 fixtures：真实经过 Dispatcher（镜头/场景依赖仍真实执行）
function shot(opts: { shotId: string; startSec: number; endSec: number; index: number; durationSec: number }) {
  return {
    shotId: opts.shotId,
    index: opts.index,
    startSec: opts.startSec,
    endSec: opts.endSec,
    durationSec: Math.round((opts.endSec - opts.startSec) * 1000) / 1000,
    startFrame: Math.round(opts.startSec * 25),
    endFrame: Math.round(opts.endSec * 25),
    inBoundary: opts.index === 0 ? 'start' : 'hard_cut',
    outBoundary: opts.endSec >= opts.durationSec ? 'end' : 'hard_cut',
    sceneId: null,
    flags: [],
    visualSignature: Array(10).fill(0),
    keyframeRels: [],
    absorbedCandidateIndexes: [],
    mergeNotes: [],
  };
}
function sceneRecord(sceneId: string, startSec: number, endSec: number, shotIds: string[]) {
  return {
    sceneId, startSec, endSec, shotIds,
    location: { value: 'UNKNOWN', source: 'unknown', confidence: 0 },
    timeOfDay: { value: 'UNKNOWN', source: 'unknown', confidence: 0 },
    characters: { value: [], source: 'unknown', confidence: 0 },
    content: 'UNKNOWN',
    transitionIn: { basis: 'film_start', score: 0 },
    confidence: 0.5,
    status: 'UNKNOWN',
    questions: ['地点/时间/人物未确认'],
  };
}
function writeFixture(itemId: string, opts: {
  durationSec: number;
  shots: Array<{ shotId: string; startSec: number; endSec: number }>;
  scenes: Array<{ sceneId: string; startSec: number; endSec: number; shotIds: string[] }>;
  dialogue?: Array<Record<string, unknown>>;
}) {
  const dir = itemDirOf(itemId);
  fs.mkdirSync(dir, { recursive: true });
  const video = path.join(dir, 'source.mp4');
  if (!fs.existsSync(video)) fs.copyFileSync(tinyVideo, video);
  const durationSec = opts.durationSec;
  const structure = {
    sampleId: itemId,
    sourceRel: `${itemId}/source.mp4`,
    durationSec,
    fps: 25,
    frameCount: Math.round(durationSec * 25),
    width: 320,
    height: 180,
    hasAudio: Boolean(opts.dialogue),
    analysis: {
      generatedAt: new Date().toISOString(),
      candidateCount: 0,
      confirmedCutCount: Math.max(0, opts.shots.length - 1),
      needsReviewCount: 0,
      rejectedMotionCount: 0,
      candidates: [],
      confirmedBoundaries: opts.shots.slice(1).map((s) => s.startSec),
      reviewBoundaries: [],
    },
    shots: opts.shots.map((s, i) => shot({ ...s, index: i, durationSec })),
    coverage: {
      coveredSec: durationSec, durationSec, gapSec: 0, overlapSec: 0,
      coversFullTimeline: true, veryShortShotCount: 0,
      minShotSec: Math.min(...opts.shots.map((s) => s.endSec - s.startSec)),
      maxShotSec: Math.max(...opts.shots.map((s) => s.endSec - s.startSec)),
      avgShotSec: durationSec / opts.shots.length,
    },
    validation: { pass: true, checks: [] },
  };
  const scenes = {
    sampleId: itemId,
    scenes: opts.scenes.map((s) => sceneRecord(s.sceneId, s.startSec, s.endSec, s.shotIds)),
    method: 'P0C2_TEST_FIXTURE',
    thresholds: { sameSceneDistance: 0.35, reviewDistance: 0.6 },
    validation: { pass: true, singleLocationOverSplit: 0, crossLocationMerged: 0, unknownSceneCount: opts.scenes.length, checks: [] },
  };
  fs.writeFileSync(path.join(dir, 'structure.json'), JSON.stringify(structure, null, 2));
  fs.writeFileSync(path.join(dir, 'scenes.json'), JSON.stringify(scenes, null, 2));
  const dialoguePath = path.join(dir, 'dialogue_context.json');
  if (opts.dialogue) {
    const dialogue = {
      schemaVersion: 'p0c1.dialogue_context.v1',
      dialogue: opts.dialogue,
      summary: { count: opts.dialogue.length },
      asr: { available: true, engine: 'P0C2_FIXTURE' },
      audio: { sha256: 'fixture' },
      semantic: { status: 'BLOCKED_SEMANTIC_MODEL' },
    };
    fs.writeFileSync(dialoguePath, JSON.stringify(dialogue, null, 2));
  }
  return {
    itemId, dir, video,
    structurePath: path.join(dir, 'structure.json'),
    scenesPath: path.join(dir, 'scenes.json'),
    dialoguePath: opts.dialogue ? dialoguePath : '',
  };
}
function dialogueRecord(id: string, startSec: number, endSec: number, text: string, linkedShotIds: string[], linkedSceneId: string | null = null) {
  return {
    dialogueId: id, startSec, endSec, text,
    speakerId: null, speakerConfidence: 0, speakerStatus: 'UNKNOWN',
    linkedShotIds, linkedSceneId,
    literalMeaning: text, contextualMeaning: null, inferredSubtext: null,
    evidenceRefs: [`dialogue:${id}`], confidence: 0.45,
    status: 'NEEDS_REVIEW', semanticStatus: 'BLOCKED_SEMANTIC_MODEL', timeBounds: 'IN_BOUNDS',
  };
}
async function runFixture(fixture: ReturnType<typeof writeFixture>, taskId: string) {
  const outDir = path.join(fixture.dir, 'skills', `run_${taskId}`);
  const run = await runDirectorTask({
    taskId,
    itemId: fixture.itemId,
    taskType: 'p0c2_story_fixture',
    intent: 'verify story beat deterministic evidence layer',
    constraints: ['reverse.story_beat'],
    inputs: {
      activeRoot,
      videoPath: fixture.video,
      videoRel: `${fixture.itemId}/source.mp4`,
      outDir,
      structurePath: fixture.structurePath,
      scenesPath: fixture.scenesPath,
      ...(fixture.dialoguePath ? { dialoguePath: fixture.dialoguePath } : {}),
    },
  } as any);
  const step = run.steps.find((s: any) => s.skillId === REVERSE_STORY_BEAT_SKILL_ID)?.result as any;
  const storyPath = String(step?.output?.storyPath || '');
  return { run, step, story: storyPath && fs.existsSync(storyPath) ? readJson(storyPath) : null, outDir };
}

// 1 单场景多个事件
const single = writeFixture('P0C2_SINGLE_MULTI', {
  durationSec: 9,
  shots: [
    { shotId: 'S01', startSec: 0, endSec: 2 }, { shotId: 'S02', startSec: 2, endSec: 4 },
    { shotId: 'S03', startSec: 4, endSec: 6 }, { shotId: 'S04', startSec: 6, endSec: 7.5 },
    { shotId: 'S05', startSec: 7.5, endSec: 9 },
  ],
  scenes: [{ sceneId: 'SC01', startSec: 0, endSec: 9, shotIds: ['S01', 'S02', 'S03', 'S04', 'S05'] }],
  dialogue: [
    dialogueRecord('D01', 0, 4, '你到底想要什么？', ['S01', 'S02'], 'SC01'),
    dialogueRecord('D02', 4, 8, '我不想再解释了。', ['S03', 'S04'], 'SC01'),
  ],
});
const singleRun = await runFixture(single, 'p0c2_single');
check('p0c2.single_scene_multi_event', singleRun.step?.status === 'SUCCEEDED' && singleRun.story?.validation.eventCount === 2 && singleRun.story?.validation.beatCount === 1 && singleRun.story?.beats?.[0]?.eventIds?.length === 2,
  `${singleRun.step?.status} events=${singleRun.story?.validation?.eventCount} beats=${singleRun.story?.validation?.beatCount}`);

// 2 跨场景事件
const cross = writeFixture('P0C2_CROSS_SCENE', {
  durationSec: 9,
  shots: [
    { shotId: 'S01', startSec: 0, endSec: 3 }, { shotId: 'S02', startSec: 3, endSec: 4.5 },
    { shotId: 'S03', startSec: 4.5, endSec: 6 }, { shotId: 'S04', startSec: 6, endSec: 9 },
  ],
  scenes: [
    { sceneId: 'SC01', startSec: 0, endSec: 4.5, shotIds: ['S01', 'S02'] },
    { sceneId: 'SC02', startSec: 4.5, endSec: 9, shotIds: ['S03', 'S04'] },
  ],
  dialogue: [dialogueRecord('D01', 3.5, 5.5, '其实我早就知道了。', ['S02', 'S03'], null)],
});
const crossRun = await runFixture(cross, 'p0c2_cross');
check('p0c2.event_crosses_scenes', crossRun.story?.events?.[0]?.sceneIds?.length === 2 && crossRun.story?.beats?.length === 2 && crossRun.story?.beats?.every((b: any) => b.eventIds.includes('E01')) && crossRun.story?.beats?.every((b: any) => b.containsCrossSceneEvent === true),
  `sceneIds=${crossRun.story?.events?.[0]?.sceneIds} beats=${crossRun.story?.beats?.length}`);

// 3 多镜头共同支持一个事件
const multiShot = writeFixture('P0C2_MULTI_SHOT', {
  durationSec: 9,
  shots: [
    { shotId: 'S01', startSec: 0, endSec: 3 }, { shotId: 'S02', startSec: 3, endSec: 6 }, { shotId: 'S03', startSec: 6, endSec: 9 },
  ],
  scenes: [{ sceneId: 'SC01', startSec: 0, endSec: 9, shotIds: ['S01', 'S02', 'S03'] }],
  dialogue: [dialogueRecord('D01', 1, 7, '我会把这件事处理完。', ['S01', 'S02', 'S03'], 'SC01')],
});
const multiShotRun = await runFixture(multiShot, 'p0c2_multishot');
check('p0c2.multi_shot_support_event', multiShotRun.story?.events?.[0]?.shotIds?.length === 3 && multiShotRun.story?.beats?.[0]?.eventIds?.length === 1,
  `shotIds=${multiShotRun.story?.events?.[0]?.shotIds}`);

// 4 一个镜头为多个事件提供不同证据
const oneShotMulti = writeFixture('P0C2_SHOT_MULTI_EVENT', {
  durationSec: 9,
  shots: [{ shotId: 'S01', startSec: 0, endSec: 9 }],
  scenes: [{ sceneId: 'SC01', startSec: 0, endSec: 9, shotIds: ['S01'] }],
  dialogue: [
    dialogueRecord('D01', 0, 3, '你为什么不说话？', ['S01'], 'SC01'),
    dialogueRecord('D02', 3, 6, '我答应你。', ['S01'], 'SC01'),
  ],
});
const oneShotMultiRun = await runFixture(oneShotMulti, 'p0c2_shotmulti');
check('p0c2.one_shot_multi_event_evidence', oneShotMultiRun.story?.validation.eventCount === 2 && oneShotMultiRun.story?.events?.every((e: any) => e.shotIds.length === 1 && e.shotIds[0] === 'S01') && oneShotMultiRun.story?.relations?.some((r: any) => r.relationType === 'BEFORE'),
  `events=${oneShotMultiRun.story?.validation.eventCount} relations=${oneShotMultiRun.story?.relations?.map((r: any) => r.relationType)}`);

// 5 时间先后存在，但不能确认因果
check('p0c2.before_not_causes', singleRun.story?.relations?.some((r: any) => r.relationType === 'BEFORE') && singleRun.story?.relations?.every((r: any) => r.relationType !== 'CAUSES') && singleRun.story?.events?.every((e: any) => e.consequences.length === 0),
  `types=${singleRun.story?.relations?.map((r: any) => r.relationType)}`);

// 6 有对白但上下文不足
check('p0c2.dialogue_context_insufficient', singleRun.story?.events?.every((e: any) => e.participants.length === 0 && e.unknowns.includes('SPEAKER_IDENTITY') && e.unknowns.includes('INTENT') && e.unknowns.includes('SUBTEXT')),
  `unknowns=${singleRun.story?.events?.[0]?.unknowns}`);

// 7 无音轨：画面事件候选（fixture 只验证无对白结构）
const visual = writeFixture('P0C2_NOAUDIO', {
  durationSec: 9,
  shots: [
    { shotId: 'S01', startSec: 0, endSec: 3 }, { shotId: 'S02', startSec: 3, endSec: 4.5 },
    { shotId: 'S03', startSec: 4.5, endSec: 6 }, { shotId: 'S04', startSec: 6, endSec: 9 },
  ],
  scenes: [
    { sceneId: 'SC01', startSec: 0, endSec: 4.5, shotIds: ['S01', 'S02'] },
    { sceneId: 'SC02', startSec: 4.5, endSec: 6, shotIds: ['S03'] },
    { sceneId: 'SC03', startSec: 6, endSec: 9, shotIds: ['S04'] },
  ],
});
const visualRun = await runFixture(visual, 'p0c2_visual');
check('p0c2.no_audio_visual_candidates', visualRun.step?.status === 'SUCCEEDED' && visualRun.story?.validation.visualEventCount >= 2 && visualRun.story?.validation.dialogueEventCount === 0,
  `${visualRun.step?.status} visual=${visualRun.story?.validation?.visualEventCount}`);

// 8 无对白不伪造对白事件
check('p0c2.no_dialogue_no_fake', visualRun.story?.events?.every((e: any) => e.dialogueIds.length === 0 && e.eventType.startsWith('VISUAL_')),
  `types=${visualRun.story?.events?.map((e: any) => e.eventType)}`);

// 9 模型不可用时确定性层仍运行
check('p0c2.deterministic_when_model_unavailable', visualRun.story?.semantic?.modelCalled === false && visualRun.story?.validation.eventCount >= 2 && visualRun.story?.validation.beatsCandidateOnly === true,
  `modelCalled=${visualRun.story?.semantic?.modelCalled} events=${visualRun.story?.validation?.eventCount}`);

// 10 语义明确 BLOCKED
check('p0c2.semantic_blocked', singleRun.story?.validation.semanticStatus === 'BLOCKED_SEMANTIC_MODEL' && singleRun.story?.semantic?.status === 'BLOCKED_SEMANTIC_MODEL' && singleRun.story?.validation.confirmedEventCount === 0,
  `${singleRun.story?.validation?.semanticStatus} confirmed=${singleRun.story?.validation?.confirmedEventCount}`);

// 11 无效证据引用：拒绝确认
const invalid = writeFixture('P0C2_INVALID_EVIDENCE', {
  durationSec: 9,
  shots: [{ shotId: 'S01', startSec: 0, endSec: 9 }],
  scenes: [{ sceneId: 'SC01', startSec: 0, endSec: 9, shotIds: ['S01'] }],
  dialogue: [dialogueRecord('D01', 0, 4, '你听见了吗？', ['S99'], 'SC99')],
});
const invalidRun = await runFixture(invalid, 'p0c2_invalidev');
check('p0c2.invalid_evidence_rejected', invalidRun.story?.validation.evidenceRefsValid === false && invalidRun.story?.events?.[0]?.status === 'NEEDS_REVIEW' && invalidRun.story?.events?.[0]?.invalidEvidenceRefs?.includes('shot:S99') && invalidRun.story?.validation.confirmedEventCount === 0,
  `valid=${invalidRun.story?.validation?.evidenceRefsValid} status=${invalidRun.story?.events?.[0]?.status} invalid=${invalidRun.story?.events?.[0]?.invalidEvidenceRefs}`);

// 12 事件时间越界
const outOfBounds = writeFixture('P0C2_TIME_OUT', {
  durationSec: 9,
  shots: [{ shotId: 'S01', startSec: 0, endSec: 9 }],
  scenes: [{ sceneId: 'SC01', startSec: 0, endSec: 9, shotIds: ['S01'] }],
  dialogue: [dialogueRecord('D01', 0, 12, '这段话超出了视频结尾。', ['S01'], 'SC01')],
});
const outOfBoundsRun = await runFixture(outOfBounds, 'p0c2_timeout');
check('p0c2.event_time_out_of_bounds', outOfBoundsRun.story?.validation.allEventTimesInBounds === false && outOfBoundsRun.story?.events?.[0]?.timeBounds === 'OUT_OF_BOUNDS' && outOfBoundsRun.story?.events?.[0]?.endTime === 9 && outOfBoundsRun.story?.events?.[0]?.status === 'NEEDS_REVIEW',
  `bounds=${outOfBoundsRun.story?.events?.[0]?.timeBounds} end=${outOfBoundsRun.story?.events?.[0]?.endTime}`);

// 13/14 关系非法引用、循环、重复 — 导出纯函数边界校验
const relEvents = [{ eventId: 'E01' }, { eventId: 'E02' }];
const illegalRelation = validateStoryGraph(relEvents, [{
  relationId: 'R01', sourceEventId: 'E01', targetEventId: 'E99', relationType: 'UNKNOWN', evidenceRefs: [], confidence: 0, status: 'UNKNOWN',
}]);
const cycleRelation = validateStoryGraph(relEvents, [
  { relationId: 'R01', sourceEventId: 'E01', targetEventId: 'E02', relationType: 'BEFORE', evidenceRefs: [], confidence: 0, status: 'CONFIRMED' },
  { relationId: 'R02', sourceEventId: 'E02', targetEventId: 'E01', relationType: 'BEFORE', evidenceRefs: [], confidence: 0, status: 'CONFIRMED' },
]);
const duplicateRelation = validateStoryGraph(relEvents, [
  { relationId: 'R01', sourceEventId: 'E01', targetEventId: 'E02', relationType: 'BEFORE', evidenceRefs: [], confidence: 0, status: 'CONFIRMED' },
  { relationId: 'R02', sourceEventId: 'E01', targetEventId: 'E02', relationType: 'BEFORE', evidenceRefs: [], confidence: 0, status: 'CONFIRMED' },
]);
check('p0c2.relation_illegal_reference', illegalRelation.pass === false && illegalRelation.issues.some((x) => x.startsWith('MISSING_TARGET')), illegalRelation.issues.join('|'));
check('p0c2.relation_cycle', cycleRelation.pass === false && cycleRelation.issues.some((x) => x.startsWith('RELATION_CYCLE')), cycleRelation.issues.join('|'));
check('p0c2.relation_duplicate', duplicateRelation.pass === false && duplicateRelation.issues.some((x) => x.startsWith('DUPLICATE_RELATION')), duplicateRelation.issues.join('|'));

// 15 段落边界缺证据时保留候选
check('p0c2.beat_boundary_candidate', singleRun.story?.beats?.every((b: any) => b.status === 'CANDIDATE' && b.narrativeFunction === 'UNKNOWN' && b.turningPoint === 'UNKNOWN' && b.boundaryBasis === 'SCENE_BOUNDARY_ONLY' && b.unknowns.includes('PARAGRAPH_BOUNDARY_EVIDENCE')),
  JSON.stringify(singleRun.story?.beats?.[0] && { status: singleRun.story.beats[0].status, basis: singleRun.story.beats[0].boundaryBasis }));

// 16 证据冲突：同一对白 ID 多个候选
const conflict = writeFixture('P0C2_CONFLICT', {
  durationSec: 9,
  shots: [{ shotId: 'S01', startSec: 0, endSec: 9 }],
  scenes: [{ sceneId: 'SC01', startSec: 0, endSec: 9, shotIds: ['S01'] }],
  dialogue: [
    dialogueRecord('D01', 0, 3, '我答应你。', ['S01'], 'SC01'),
    dialogueRecord('D01', 3, 6, '我不会答应。', ['S01'], 'SC01'),
  ],
});
const conflictRun = await runFixture(conflict, 'p0c2_conflict');
check('p0c2.evidence_conflict', conflictRun.story?.relations?.some((r: any) => r.relationType === 'CONTRADICTS' && r.status === 'NEEDS_REVIEW') && conflictRun.story?.events?.every((e: any) => e.status === 'NEEDS_REVIEW' && e.unknowns.includes('EVIDENCE_CONFLICT')) && conflictRun.story?.unknowns?.duplicateDialogueIds?.includes('D01'),
  `types=${conflictRun.story?.relations?.map((r: any) => r.relationType)} statuses=${conflictRun.story?.events?.map((e: any) => e.status)}`);

// 17 空视频 / 无有效镜头 / 损坏素材
const empty = writeFixture('P0C2_EMPTY', {
  durationSec: 9,
  shots: [],
  scenes: [{ sceneId: 'SC01', startSec: 0, endSec: 9, shotIds: [] }],
});
// Dispatcher 会先被场景技能阻断，因此额外直接调用真实 handler，确认技能自身失败策略。
const emptyHandler = await storyManifest!.handler!({
  activeRoot, itemId: empty.itemId, taskId: 'p0c2_empty_handler',
  inputs: { videoPath: empty.video, videoRel: `${empty.itemId}/source.mp4`, outDir: path.join(empty.dir, 'skills', 'direct'), structurePath: empty.structurePath, scenesPath: empty.scenesPath },
  upstream: {},
} as any);
check('p0c2.empty_or_no_shots_failed', emptyHandler.status === 'FAILED' && String(emptyHandler.reason).includes('没有有效镜头'),
  `${emptyHandler.status} ${emptyHandler.reason}`);

const corruptDir = itemDirOf('P0C2_CORRUPT');
fs.mkdirSync(corruptDir, { recursive: true });
const corruptVideo = path.join(corruptDir, 'source.mp4');
if (!fs.existsSync(corruptVideo)) fs.writeFileSync(corruptVideo, 'NOT_A_VIDEO');
const corruptRun = await runReverseSkillPipeline(activeRoot, {
  itemId: 'P0C2_CORRUPT', videoPath: corruptVideo, videoRel: 'P0C2_CORRUPT/source.mp4', analysisGoal: 'full_film_structure',
});
check('p0c2.corrupt_material_failed', ['FAILED', 'BLOCKED', 'REVIEW_REQUIRED'].includes(corruptRun.summary.status) && !corruptRun.summary.outputs.storyPath,
  `status=${corruptRun.summary.status} story=${corruptRun.summary.outputs.storyPath || 'none'}`);

// 18 与 P0-C / P0-C1 兼容：旧证据可读、旧技能 ID 仍注册、汇总依赖升级
const oldSummaryPath = path.resolve('docs/evidence/p0c1/p0c1_run_summary.json');
const oldSummary = fs.existsSync(oldSummaryPath) ? readJson(oldSummaryPath) : null;
const oldIds = [REVERSE_SHOT_SKILL_ID, REVERSE_SCENE_SKILL_ID, REVERSE_DIALOGUE_SKILL_ID, REVERSE_PROSODY_SKILL_ID, REVERSE_RESULT_SYNTHESIS_SKILL_ID, REVERSE_FULL_ANALYSIS_SKILL_ID].every((id) => Boolean(registry.get(id)));
const synthesisManifest = reverseResultSynthesisManifest();
check('p0c2.p0c1_compatibility', oldIds && Boolean(oldSummary) && Array.isArray(oldSummary?.steps) && oldSummary.steps.length === 6 && synthesisManifest.dependsOn.includes(REVERSE_STORY_BEAT_SKILL_ID) && Boolean(synthesisManifest.consumes?.includes(REVERSE_DIALOGUE_SKILL_ID)),
  `oldSteps=${oldSummary?.steps?.length} oldIds=${oldIds} synthDeps=${synthesisManifest.dependsOn.join(',')}`);

// 19/20 真实中文对白素材：8 步全链（含 ASR/声学/人物连续性）
const realId = 'P0C2_CN';
const realDir = itemDirOf(realId);
fs.mkdirSync(realDir, { recursive: true });
const realVideo = path.join(realDir, 'source.mp4');
if (!fs.existsSync(realVideo)) fs.copyFileSync(realSource, realVideo);
const realRun = await runReverseSkillPipeline(activeRoot, {
  itemId: realId, videoPath: realVideo, videoRel: `${realId}/source.mp4`, analysisGoal: 'full_film_structure',
});
const realOut = realRun.summary.outDir;
const realSteps = realRun.summary.steps;
const stepOf = (id: string) => realSteps.find((s) => s.skillId === id);
const realStoryPath = String(realRun.summary.outputs.storyPath || '');
const realStory = realStoryPath && fs.existsSync(realStoryPath) ? readJson(realStoryPath) : null;
const realResultPath = String(realRun.summary.outputs.resultPath || '');
const realResult = realResultPath && fs.existsSync(realResultPath) ? readJson(realResultPath) : null;
const realFinalPath = String(realRun.summary.outputs.finalPath || '');
const realFinal = realFinalPath && fs.existsSync(realFinalPath) ? readJson(realFinalPath) : null;
const realDialogue = String(realRun.summary.outputs.dialoguePath || '') && fs.existsSync(String(realRun.summary.outputs.dialoguePath)) ? readJson(String(realRun.summary.outputs.dialoguePath)) : null;
const realChainIds = [
  REVERSE_SHOT_SKILL_ID, REVERSE_SCENE_SKILL_ID, REVERSE_DIALOGUE_SKILL_ID,
  REVERSE_PROSODY_SKILL_ID, REVERSE_STORY_BEAT_SKILL_ID, REVERSE_CHARACTER_CONTINUITY_SKILL_ID,
  REVERSE_RESULT_SYNTHESIS_SKILL_ID, REVERSE_FULL_ANALYSIS_SKILL_ID,
];
check('p0c2.real.chain.8steps', realChainIds.every((id) => Boolean(stepOf(id))) && realRun.summary.steps.length === 8,
  realRun.summary.steps.map((s) => `${s.skillId}:${s.status}`).join(' -> '));
check('p0c2.real.story.dispatched', stepOf(REVERSE_STORY_BEAT_SKILL_ID)?.status === 'SUCCEEDED' && Boolean(realStory),
  `${stepOf(REVERSE_STORY_BEAT_SKILL_ID)?.status} ${realStoryPath}`);
check('p0c2.real.dialogue.events', realStory?.validation?.dialogueEventCount >= 5 && realStory?.validation?.eventCount >= 5 && realStory?.validation?.beatCount >= 3,
  `dialogueEvents=${realStory?.validation?.dialogueEventCount} events=${realStory?.validation?.eventCount} beats=${realStory?.validation?.beatCount}`);
check('p0c2.real.event.evidence', realStory?.events?.every((e: any) => e.evidenceRefs.length > 0 && e.shotIds.length > 0 && e.status !== 'CONFIRMED') && realStory?.validation?.allEventsHaveEvidence === true,
  `evidenceAll=${realStory?.validation?.allEventsHaveEvidence} confirmed=${realStory?.validation?.confirmedEventCount}`);
check('p0c2.real.synthesis.consumed.story', realResult?.analysis?.storyEvents?.length === realStory?.events?.length && realResult?.analysis?.storyRelations?.length === realStory?.relations?.length && realResult?.analysis?.storyBeats?.length === realStory?.beats?.length && realResult?.validation?.storyStructure?.path === realStoryPath,
  `events=${realResult?.analysis?.storyEvents?.length} relations=${realResult?.analysis?.storyRelations?.length} beats=${realResult?.analysis?.storyBeats?.length}`);
check('p0c2.real.controller.reads.story', realFinal?.counts?.storyEvents === realStory?.events?.length && realFinal?.counts?.storySemanticStatus === 'BLOCKED_SEMANTIC_MODEL' && realFinal?.status === 'NEEDS_REVIEW',
  `final=${realFinal?.status} count=${realFinal?.counts?.storyEvents}`);
check('p0c2.real.video.sha256', realStory?.source?.videoSha256 === sha256(realVideo) && /^[0-9a-f]{64}$/.test(String(realStory?.source?.videoSha256 || '')),
  String(realStory?.source?.videoSha256 || ''));
if (realDialogue) {
  check('p0c2.real.asr.real', realDialogue.asr?.available === true && realDialogue.asr?.segmentCount >= 1 && /^[0-9a-f]{64}$/.test(String(realDialogue.audio?.sha256 || '')),
    `${realDialogue.asr?.engine} segments=${realDialogue.asr?.segmentCount}`);
}
const auditPath = path.join(realRun.summary.auditDir, `task-${realRun.summary.taskId}.json`);
const realAudit = fs.existsSync(auditPath) ? readJson(auditPath) : null;
check('p0c2.real.audit.8steps', Array.isArray(realAudit?.steps) && realAudit.steps.length === 8,
  `steps=${realAudit?.steps?.length}`);

// 21 真实无音轨素材：画面事件仍运行，汇总/总控不整体失败
const noAudioId = 'P0C2_NOAUDIO_REAL';
const noAudioDir = itemDirOf(noAudioId);
fs.mkdirSync(noAudioDir, { recursive: true });
const noAudioVideo = path.join(noAudioDir, 'source.mp4');
if (!fs.existsSync(noAudioVideo)) {
  execFileSync('ffmpeg', ['-y', '-i', realVideo, '-an', '-c', 'copy', noAudioVideo], { stdio: 'ignore' });
}
const noAudioRun = await runReverseSkillPipeline(activeRoot, {
  itemId: noAudioId, videoPath: noAudioVideo, videoRel: `${noAudioId}/source.mp4`, analysisGoal: 'full_film_structure',
});
const noAudioStoryPath = String(noAudioRun.summary.outputs.storyPath || '');
const noAudioStory = noAudioStoryPath && fs.existsSync(noAudioStoryPath) ? readJson(noAudioStoryPath) : null;
const noAudioResultPath = String(noAudioRun.summary.outputs.resultPath || '');
const noAudioResult = noAudioResultPath && fs.existsSync(noAudioResultPath) ? readJson(noAudioResultPath) : null;
const noAudioFinalPath = String(noAudioRun.summary.outputs.finalPath || '');
const noAudioFinal = noAudioFinalPath && fs.existsSync(noAudioFinalPath) ? readJson(noAudioFinalPath) : null;
check('p0c2.noaudio.real.story.visual', noAudioRun.summary.steps.find((s) => s.skillId === REVERSE_STORY_BEAT_SKILL_ID)?.status === 'SUCCEEDED' && noAudioStory?.validation?.visualEventCount >= 2 && noAudioStory?.validation?.dialogueEventCount === 0,
  `story=${noAudioRun.summary.steps.find((s) => s.skillId === REVERSE_STORY_BEAT_SKILL_ID)?.status} visual=${noAudioStory?.validation?.visualEventCount}`);
check('p0c2.noaudio.real.no.fake.dialogue', noAudioStory?.events?.every((e: any) => e.dialogueIds.length === 0) && noAudioStory?.events?.every((e: any) => !e.eventType.startsWith('DIALOGUE_')),
  `types=${noAudioStory?.events?.map((e: any) => e.eventType)}`);
check('p0c2.noaudio.real.synthesis.story', noAudioResult?.analysis?.storyEvents?.length === noAudioStory?.events?.length && String(noAudioResult?.validation?.audioStatus) === 'UNAVAILABLE',
  `events=${noAudioResult?.analysis?.storyEvents?.length} audio=${noAudioResult?.validation?.audioStatus}`);
check('p0c2.noaudio.real.controller.review', noAudioFinal?.status === 'NEEDS_REVIEW' && noAudioFinal?.counts?.storyEvents === noAudioStory?.events?.length && noAudioRun.summary.status === 'REVIEW_REQUIRED',
  `final=${noAudioFinal?.status} run=${noAudioRun.summary.status}`);

// 汇总证据
const summary = {
  schemaVersion: 'p0c2.tests.v1',
  generatedAt: new Date().toISOString(),
  projectRoot: process.cwd(),
  activeRoot,
  realSource,
  realSourceSha256: sha256(realSource),
  runs: {
    real: { runId: realRun.summary.runId, taskId: realRun.summary.taskId, status: realRun.summary.status, outDir: realOut, outputs: realRun.summary.outputs },
    noAudio: { runId: noAudioRun.summary.runId, taskId: noAudioRun.summary.taskId, status: noAudioRun.summary.status, outDir: noAudioRun.summary.outDir, outputs: noAudioRun.summary.outputs },
  },
  checks,
  total: checks.length,
  passed: checks.filter((c) => c.pass).length,
  failed: checks.filter((c) => !c.pass).length,
};
const evidenceDir = path.resolve('docs/evidence/p0c2');
fs.mkdirSync(evidenceDir, { recursive: true });
fs.writeFileSync(path.join(evidenceDir, 'p0c2_tests.json'), JSON.stringify(summary, null, 2));
fs.writeFileSync(path.join(evidenceDir, 'p0c2_run_summary.json'), JSON.stringify({
  real: realRun.summary,
  noAudio: noAudioRun.summary,
  corrupt: corruptRun.summary,
}, null, 2));
console.log(`SUMMARY ${summary.passed}/${summary.total} passed`);
if (summary.failed > 0) process.exitCode = 1;
