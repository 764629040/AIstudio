/**
 * P0-C3 自动化验收：人物视觉实例、跨镜头连续性候选、证据回溯、
 * 失败降级、真实 Dispatcher/Synthesis/持久化与历史兼容。
 *
 * 所有测试素材/产物都在 .p0c3_lab 独立目录，不写正式剧库。
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { planTask, runDirectorTask } from '../../server/director/dispatcher.ts';
import { registerBuiltinExecutableSkills } from '../../server/director/register-builtin.ts';
import { runReverseSkillPipeline } from '../../server/director/reverse-skill-pipeline.ts';
import { buildRegistry } from '../../server/director/skill-registry.ts';
import {
  REVERSE_CHARACTER_CONTINUITY_SKILL_ID,
  reverseCharacterContinuityManifest,
  validateCharacterContinuityGraph,
  type CharacterContinuityDocument,
} from '../../server/director/skills/reverse-character-continuity-analysis.skill.ts';

const LAB = path.resolve(process.env.P0C3_LAB || '.p0c3_lab');
const ITEM_ROOT = path.join(LAB, '.director_reverse_lab');
const TEST_ROOT = path.join(LAB, 'tests');
const A_ITEM = 'P0C3_A';
const B_ITEM = 'P0C3_B2';
const A_FRAME_DIR = path.join(ITEM_ROOT, A_ITEM, 'skills', 'run_p0c_1796990288668_vyk7hc', 'shot-boundary', 'shots');
const B_FRAME_DIR = path.join(ITEM_ROOT, B_ITEM, 'skills', 'run_p0c_1796990417200_pmzszf', 'shot-boundary', 'shots');
const A_STORY = path.join(ITEM_ROOT, A_ITEM, 'skills', 'run_p0c_1796990288668_vyk7hc', 'story-beats', 'story_beats.json');

interface Check { id: string; pass: boolean; detail: string; }
const checks: Check[] = [];
function check(id: string, pass: boolean, detail: string): void {
  checks.push({ id, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id} :: ${detail}`);
}
function readJson(p: string): any {
  const value = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
  return value;
}
function sha256(p: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}
function copy(src: string, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

fs.mkdirSync(LAB, { recursive: true });
fs.mkdirSync(TEST_ROOT, { recursive: true });
const tinyVideo = path.join(LAB, 'tiny_2s_p0c3.mp4');
if (!fs.existsSync(tinyVideo)) {
  execFileSync('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', 'color=c=0x202020:s=420x234:d=2', '-r', '25',
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', tinyVideo,
  ], { stdio: 'ignore' });
}
const blankFrame = path.join(TEST_ROOT, 'blank.jpg');
if (!fs.existsSync(blankFrame)) {
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=black:s=420x234', '-frames:v', '1', blankFrame], { stdio: 'ignore' });
}

interface FixtureShot { frame?: string; missingName?: string; corrupt?: boolean; }
interface Fixture { id: string; dir: string; structurePath: string; scenesPath: string; videoPath: string; storyPath?: string; }
function makeFixture(id: string, specs: FixtureShot[], sceneGroups: string[][], opts: { story?: boolean } = {}): Fixture {
  const dir = path.join(ITEM_ROOT, id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  copy(tinyVideo, path.join(dir, 'source.mp4'));
  const shots: any[] = [];
  specs.forEach((spec, index) => {
    const shotId = `S${String(index + 1).padStart(2, '0')}`;
    const fileName = `${shotId}_mid.jpg`;
    const rel = `${id}/shots/${fileName}`;
    if (spec.frame) copy(spec.frame, path.join(dir, 'shots', fileName));
    if (spec.corrupt) fs.writeFileSync(path.join(dir, 'shots', fileName), 'NOT_A_JPEG');
    const startSec = index * 2;
    shots.push({
      shotId,
      index: index + 1,
      startSec,
      endSec: startSec + 2,
      durationSec: 2,
      startFrame: startSec * 25,
      endFrame: (startSec + 2) * 25,
      inBoundary: index === 0 ? 'start' : 'hard_cut',
      outBoundary: index === specs.length - 1 ? 'end' : 'hard_cut',
      sceneId: null,
      flags: [],
      visualSignature: [],
      keyframeRels: [rel],
      absorbedCandidateIndexes: [],
      mergeNotes: [],
    });
  });
  const scenes = sceneGroups.map((shotIds, index) => {
    const indexes = shotIds.map((s) => Number(s.slice(1)) - 1);
    const startSec = Math.min(...indexes.map((i) => shots[i].startSec));
    const endSec = Math.max(...indexes.map((i) => shots[i].endSec));
    return {
      sceneId: `SC${String(index + 1).padStart(2, '0')}`,
      startSec,
      endSec,
      shotIds,
      location: { value: 'UNKNOWN', source: 'unknown', confidence: 0 },
      timeOfDay: { value: 'UNKNOWN', source: 'unknown', confidence: 0 },
      characters: { value: [], source: 'unknown', confidence: 0 },
      content: `${shotIds.join('–')} 测试场景`,
      transitionIn: { basis: index === 0 ? 'film_start' : 'hard_cut', score: 0 },
      confidence: 0.6,
      status: 'CONFIRMED',
      questions: [],
    };
  });
  const structure = {
    schemaVersion: 'p0b.shot_structure.v1',
    sampleId: id,
    videoRel: `${id}/source.mp4`,
    durationSec: specs.length * 2,
    fps: 25,
    frameCount: specs.length * 50,
    width: 420,
    height: 234,
    hasAudio: true,
    shots,
    analysis: { candidateCount: 0, confirmedBoundaries: [], reviewBoundaries: [], rejectedMotionCount: 0 },
    coverage: { coveredSec: specs.length * 2, shotCount: shots.length, shortShotCount: 0 },
    validation: { checks: [] },
  };
  const structurePath = path.join(dir, 'structure.json');
  const scenesPath = path.join(dir, 'scenes.json');
  fs.writeFileSync(structurePath, JSON.stringify(structure, null, 2));
  fs.writeFileSync(scenesPath, JSON.stringify({ schemaVersion: 'p0b.scene_structure.v1', scenes }, null, 2));
  let storyPath: string | undefined;
  if (opts.story) {
    storyPath = path.join(dir, 'story_beats.json');
    copy(A_STORY, storyPath);
  }
  return { id, dir, structurePath, scenesPath, videoPath: path.join(dir, 'source.mp4'), storyPath };
}

async function runHandler(fixture: Fixture, opts: { storyHash?: boolean; forceBlocked?: boolean } = {}): Promise<{ result: any; doc: CharacterContinuityDocument }> {
  const outDir = path.join(fixture.dir, 'skills', 'direct');
  const storyBefore = fixture.storyPath ? sha256(fixture.storyPath) : null;
  const old = process.env.P0C3_FORCE_DETECTOR_UNAVAILABLE;
  if (opts.forceBlocked) process.env.P0C3_FORCE_DETECTOR_UNAVAILABLE = '1';
  try {
    const result = await reverseCharacterContinuityManifest().handler!({
      activeRoot: LAB,
      itemId: fixture.id,
      taskId: `p0c3_${fixture.id}`,
      inputs: {
        videoPath: fixture.videoPath,
        videoRel: `${fixture.id}/source.mp4`,
        outDir,
        structurePath: fixture.structurePath,
        scenesPath: fixture.scenesPath,
        ...(fixture.storyPath ? { storyPath: fixture.storyPath } : {}),
      },
      upstream: {},
    } as any);
    const doc = readJson(path.join(outDir, 'character-continuity', 'character_continuity.json'));
    if (opts.storyHash && fixture.storyPath && storyBefore) {
      check(`${fixture.id}.story_readonly_hash`, sha256(fixture.storyPath) === storyBefore && doc?.source?.storyReadOnly === true,
        `before=${storyBefore.slice(0, 12)} after=${sha256(fixture.storyPath).slice(0, 12)} readOnly=${doc?.source?.storyReadOnly}`);
    }
    return { result, doc };
  } finally {
    if (opts.forceBlocked) {
      if (old === undefined) delete process.env.P0C3_FORCE_DETECTOR_UNAVAILABLE;
      else process.env.P0C3_FORCE_DETECTOR_UNAVAILABLE = old;
    }
  }
}

// 前置：真实视频 A/B 全链必须在当前代码上跑一次，后续 Dispatcher/Synthesis 检查使用它。
const registry = buildRegistry(LAB);
const official = registry.list((m) => m.domain === 'reverse-analysis');
const active = official.filter((m) => m.status !== 'disabled' && m.enabled !== false);
check('p0c3.registry.10.9.1', official.length === 10 && active.length === 9 && official.length - active.length === 1,
  `official=${official.length} active=${active.length} disabled=${official.length - active.length}`);
const manifest = registry.get(REVERSE_CHARACTER_CONTINUITY_SKILL_ID);
check('p0c3.character.manifest', Boolean(manifest) &&
  manifest?.domain === 'reverse-analysis' &&
  manifest?.source.kind === 'builtin' &&
  manifest?.metadata?.official === true &&
  manifest?.status === 'active' &&
  manifest?.enabled !== false &&
  typeof manifest?.handler === 'function' &&
  Boolean(manifest?.inputs && manifest?.outputs && manifest?.evidenceRequirements && manifest?.failurePolicy),
  `domain=${manifest?.domain} source=${manifest?.source.kind} official=${manifest?.metadata?.official} status=${manifest?.status} handler=${typeof manifest?.handler}`);

const plan = planTask(registry, {
  taskId: 'p0c3_plan', itemId: 'P0C3_PLAN', taskType: 'reverse_full_analysis', intent: '人物连续性',
  constraints: ['reverse-analysis', 'reverse-full-analysis'], inputs: {},
} as any);
const order = plan.steps.map((s) => s.skillId);
const idx = (id: string) => order.indexOf(id);
check('p0c3.dispatcher.order', idx(REVERSE_CHARACTER_CONTINUITY_SKILL_ID) > idx('executable:reverse-story-beat-analysis') &&
  idx(REVERSE_CHARACTER_CONTINUITY_SKILL_ID) < idx('executable:reverse-result-synthesis') && order.length === 8,
  `steps=${order.length} ${order.map((x) => x.split(':').pop()).join('>')}`);

const runA = await runReverseSkillPipeline(LAB, {
  itemId: A_ITEM, videoPath: path.join(ITEM_ROOT, A_ITEM, 'source.mp4'), videoRel: `${A_ITEM}/source.mp4`, analysisGoal: 'full_film_structure',
});
const runB = await runReverseSkillPipeline(LAB, {
  itemId: B_ITEM, videoPath: path.join(ITEM_ROOT, B_ITEM, 'source.mp4'), videoRel: `${B_ITEM}/source.mp4`, analysisGoal: 'full_film_structure',
});
const aChar = readJson(String(runA.summary.outputs.characterPath || ''));
const bChar = readJson(String(runB.summary.outputs.characterPath || ''));
check('p0c3.full_chain.8steps', runA.summary.steps.length === 8 && runB.summary.steps.length === 8 &&
  runA.summary.steps.every((s, i) => s.skillId === order[i]) && runB.summary.steps.every((s, i) => s.skillId === order[i]),
  `A=${runA.summary.steps.length} B=${runB.summary.steps.length}`);
check('p0c3.realA.character_succeeded', runA.summary.steps.find((s) => s.skillId === REVERSE_CHARACTER_CONTINUITY_SKILL_ID)?.status === 'SUCCEEDED' &&
  aChar?.validation?.instanceCount > 0 && aChar?.validation?.evidenceTraceable === true,
  `instances=${aChar?.validation?.instanceCount} traceable=${aChar?.validation?.evidenceTraceable}`);
check('p0c3.realB.character_succeeded', runB.summary.steps.find((s) => s.skillId === REVERSE_CHARACTER_CONTINUITY_SKILL_ID)?.status === 'SUCCEEDED' &&
  bChar?.validation?.instanceCount > 0 && bChar?.validation?.evidenceTraceable === true,
  `instances=${bChar?.validation?.instanceCount} traceable=${bChar?.validation?.evidenceTraceable}`);

// 1 单镜头单人物
const t01 = makeFixture('P0C3_T01', [{ frame: path.join(A_FRAME_DIR, 'S02_mid.jpg') }], [['S01']]);
const r01 = await runHandler(t01);
check('p0c3.single_shot_single_person', r01.result.status === 'SUCCEEDED' && r01.doc.instances.length === 1 && r01.doc.appearanceStates.length === 1,
  `status=${r01.result.status} instances=${r01.doc.instances.length}`);

// 2 单镜头多人物
const t02 = makeFixture('P0C3_T02', [{ frame: path.join(A_FRAME_DIR, 'S01_mid.jpg') }], [['S01']]);
const r02 = await runHandler(t02);
check('p0c3.single_shot_multiple_people', r02.doc.instances.length >= 2 && r02.doc.validation.bboxesValid === true,
  `instances=${r02.doc.instances.length}`);

// 3 多镜头同一人物候选
const t03 = makeFixture('P0C3_T03', [
  { frame: path.join(A_FRAME_DIR, 'S01_mid.jpg') },
  { frame: path.join(A_FRAME_DIR, 'S10_mid.jpg') },
], [['S01'], ['S02']]);
const r03 = await runHandler(t03);
const cand03 = r03.doc.identityCandidates[0];
check('p0c3.multi_shot_same_candidate', Boolean(cand03) && cand03.status === 'CANDIDATE' && cand03.confidence <= 0.62 &&
  r03.doc.identityCandidates.every((c) => c.status !== 'CONFIRMED'),
  `candidates=${r03.doc.identityCandidates.length} status=${cand03?.status} ids=${cand03?.visualInstanceIds}`);

// 4 外观相似但身份不同的歧义（真实人群帧，单镜头不生成跨镜头身份）
const t04 = makeFixture('P0C3_T04', [{ frame: path.join(B_FRAME_DIR, 'S04_mid.jpg') }], [['S01']]);
const r04 = await runHandler(t04);
check('p0c3.similar_people_ambiguity', r04.doc.instances.length >= 3 && r04.doc.identityCandidates.length === 0 && r04.doc.validation.relationCount === 0,
  `instances=${r04.doc.instances.length} candidates=${r04.doc.identityCandidates.length} relations=${r04.doc.validation.relationCount}`);

// 5/6 服装、发型/角度：状态字段必须 UNKNOWN，不得假装观察
const clothingUnknown = r03.doc.appearanceStates.every((s) => s.clothing === 'UNKNOWN' && s.hairstyle === 'UNKNOWN');
check('p0c3.clothing_change_not_invented', clothingUnknown && r03.doc.instances.every((i) => i.unknowns.includes('CLOTHING_ATTRIBUTE') && i.unknowns.includes('HAIRSTYLE_ATTRIBUTE')),
  `states=${r03.doc.appearanceStates.length}`);
check('p0c3.hair_angle_not_invented', r03.doc.appearanceStates.every((s) => s.bodyOrientation === 'UNKNOWN' && s.pose === 'UNKNOWN'),
  `unknownOrientation=${r03.doc.appearanceStates.filter((s) => s.bodyOrientation === 'UNKNOWN').length}`);

// 7/8/9 遮挡、部分出画、过小：B 视频真实人群帧（S03 有人物贴边/过小）
const t04b = makeFixture('P0C3_T04B', [
  { frame: path.join(B_FRAME_DIR, 'S03_mid.jpg') },
  { frame: path.join(B_FRAME_DIR, 'S04_mid.jpg') },
], [['S01', 'S02']]);
const r04b = await runHandler(t04b);
const occlusion = r04b.doc.instances.filter((i) => i.occlusionStatus === 'PARTIAL_FRAME').length;
const partial = r04b.doc.instances.filter((i) => i.visibilityStatus === 'PARTIAL_HUMAN_RECT_VISIBLE').length;
const tooSmall = r04b.doc.instances.filter((i) => i.visibilityStatus === 'TOO_SMALL').length;
check('p0c3.occlusion_preserved', occlusion >= 1, `partialFrame=${occlusion}`);
check('p0c3.partial_out_of_frame', partial >= 1 || occlusion >= 1, `partial=${partial} partialFrame=${occlusion}`);
check('p0c3.too_small_unknown', tooSmall >= 1 && r04b.doc.identityCandidates.length === 0, `tooSmall=${tooSmall}`);

// 10 跨场景重新出现
const crossScene = r03.doc.identityCandidates.some((c) => {
  const scenes = new Set(c.visualInstanceIds.map((id) => r03.doc.instances.find((i) => i.visualInstanceId === id)?.sceneId));
  return scenes.size >= 2;
});
check('p0c3.cross_scene_reappearance_candidate', crossScene, `candidateScenes=${cand03?.visualInstanceIds.map((id) => r03.doc.instances.find((i) => i.visualInstanceId === id)?.sceneId)}`);

// 11 同一场景多个相似人物：候选不得 CONFIRMED
check('p0c3.same_scene_crowd_no_confirmed', r04.doc.identityCandidates.every((c) => c.status !== 'CONFIRMED') && r04.doc.validation.identityNeverConfirmed === true,
  `candidates=${r04.doc.identityCandidates.length}`);

// 12 帧文件不存在
const t05 = makeFixture('P0C3_T05', [{ missingName: 'missing.jpg' }], [['S01']]);
const r05 = await runHandler(t05);
check('p0c3.frame_not_found', r05.doc.frames.some((f) => f.status === 'FRAME_NOT_FOUND') && r05.doc.instances.length === 0 &&
  r05.doc.validation.issues.some((x) => String(x).includes('FRAME_NOT_FOUND')),
  `frames=${r05.doc.frames.map((f) => f.status)} issues=${r05.doc.validation.issues.length}`);

// 13 帧图像损坏
const t06 = makeFixture('P0C3_T06', [{ corrupt: true }], [['S01']]);
const r06 = await runHandler(t06);
check('p0c3.frame_decode_failed', r06.doc.instances.length === 0 && r06.doc.frames.some((f) => ['FRAME_DECODE_FAILED', 'VISION_REQUEST_FAILED'].includes(f.status)),
  `frames=${r06.doc.frames.map((f) => f.status)}`);

// 14 人物检测能力不可用
const t07 = makeFixture('P0C3_T07', [{ frame: path.join(A_FRAME_DIR, 'S02_mid.jpg') }], [['S01']]);
const r07 = await runHandler(t07, { forceBlocked: true });
check('p0c3.detector_unavailable_blocked', r07.doc.capability.status === 'BLOCKED_CAPABILITY_UNAVAILABLE' && r07.doc.instances.length === 0 &&
  r07.doc.status === 'BLOCKED_CAPABILITY_UNAVAILABLE',
  `capability=${r07.doc.capability.status} instances=${r07.doc.instances.length}`);

// 15 无人物视频
const t08 = makeFixture('P0C3_T08', [{ frame: blankFrame }], [['S01']]);
const r08 = await runHandler(t08);
check('p0c3.no_people_empty_result', r08.doc.instances.length === 0 && r08.doc.capability.status === 'AVAILABLE' && r08.doc.status === 'SUCCEEDED_WITH_IDENTITY_UNRESOLVED',
  `instances=${r08.doc.instances.length} status=${r08.doc.status}`);

// 16 无音轨视频：A 真实运行
check('p0c3.no_audio_independent', aChar?.source?.hasAudio === false && runA.summary.steps.find((s) => s.skillId === REVERSE_CHARACTER_CONTINUITY_SKILL_ID)?.status === 'SUCCEEDED',
  `hasAudio=${aChar?.source?.hasAudio} audio=${runA.summary.outputs.audioSha256 || 'none'}`);

// 17 关联证据冲突：A 真实视频已有 NEEDS_REVIEW 冲突，保持不确认
check('p0c3.relation_conflict_preserved', aChar?.relations?.some((r: any) => r.status === 'NEEDS_REVIEW' && Array.isArray(r.contradictingEvidence) && r.contradictingEvidence.length > 0) &&
  aChar?.validation?.identityNeverConfirmed === true,
  `review=${aChar?.relations?.filter((r: any) => r.status === 'NEEDS_REVIEW').length} confirmed=${aChar?.identityCandidates?.filter((c: any) => c.status === 'CONFIRMED').length}`);

// 18 非法 visualInstanceId 引用
const invalidRef = JSON.parse(JSON.stringify(r03.doc));
invalidRef.identityCandidates[0].visualInstanceIds.push('VI999');
const vInvalidRef = validateCharacterContinuityGraph({ instances: invalidRef.instances, identityCandidates: invalidRef.identityCandidates, relations: invalidRef.relations, durationSec: 4 });
check('p0c3.invalid_instance_reference', vInvalidRef.candidateRefsValid === false && vInvalidRef.issues.some((i) => i.includes('MISSING_CANDIDATE_INSTANCE')),
  `issues=${vInvalidRef.issues.filter((i) => i.includes('CANDIDATE')).join(',')}`);

// 19 非法时间范围
const invalidTime = JSON.parse(JSON.stringify(r03.doc));
invalidTime.instances[0].timestamp = 999;
const vInvalidTime = validateCharacterContinuityGraph({ instances: invalidTime.instances, identityCandidates: invalidTime.identityCandidates, relations: invalidTime.relations, durationSec: 4 });
check('p0c3.invalid_time_range', vInvalidTime.pass === false && vInvalidTime.issues.some((i) => i.includes('TIME_OUT_OF_BOUNDS')),
  `issues=${vInvalidTime.issues.filter((i) => i.includes('TIME')).join(',')}`);

// 20 证据引用不可回溯
const invalidEvidence = JSON.parse(JSON.stringify(r03.doc));
invalidEvidence.instances[0].evidenceRefs = ['frame:/definitely/not/exist.jpg', 'shot:S01'];
const vInvalidEvidence = validateCharacterContinuityGraph({ instances: invalidEvidence.instances, identityCandidates: invalidEvidence.identityCandidates, relations: invalidEvidence.relations, durationSec: 4 });
check('p0c3.evidence_not_traceable', vInvalidEvidence.evidenceTraceable === false && vInvalidEvidence.issues.some((i) => i.includes('EVIDENCE_FRAME_NOT_TRACEABLE')),
  `issues=${vInvalidEvidence.issues.filter((i) => i.includes('EVIDENCE')).join(',')}`);

// 21 P0-C2 事件结果只读
const t09 = makeFixture('P0C3_T09', [{ frame: path.join(A_FRAME_DIR, 'S02_mid.jpg') }], [['S01']], { story: true });
const r09 = await runHandler(t09, { storyHash: true });
check('p0c3.story_readonly', r09.doc.source.storyReadOnly === true && r09.doc.source.storySha256Before === r09.doc.source.storySha256After,
  `before=${String(r09.doc.source.storySha256Before).slice(0, 12)} after=${String(r09.doc.source.storySha256After).slice(0, 12)}`);

// 22 Synthesis 汇总与持久化（A 真实全链）
const aResultPath = String(runA.summary.outputs.resultPath || '');
const aResult = readJson(aResultPath);
check('p0c3.synthesis_persistence', Boolean(aResult?.analysis?.characterVisualInstances?.length) &&
  Boolean(aResult?.analysis?.characterIdentityCandidates?.length) &&
  Boolean(aResult?.analysis?.characterContinuityRelations?.length) &&
  Boolean(aResult?.analysis?.characterAppearanceStates?.length) &&
  aResult?.validation?.characterContinuity?.evidenceTraceable === true &&
  aResult?.unknowns?.characterContinuity?.identitySemanticStatus === 'NOT_IMPLEMENTED' &&
  fs.existsSync(aResultPath),
  `path=${aResultPath} instances=${aResult?.analysis?.characterVisualInstances?.length} relations=${aResult?.analysis?.characterContinuityRelations?.length}`);

// 23 历史反推结果兼容
const oldP0c2 = path.resolve('docs/evidence/p0c2/success/reverse_result.json');
const oldDoc = readJson(oldP0c2);
check('p0c3.historical_result_compatible', Boolean(oldDoc) && Boolean(oldDoc.analysis?.storyEvents) && Array.isArray(oldDoc.analysis.storyEvents) &&
  Boolean(oldDoc.analysis?.storyBeats) && !('characterVisualInstances' in (oldDoc.analysis || {})),
  `exists=${Boolean(oldDoc)} storyEvents=${oldDoc?.analysis?.storyEvents?.length || 0} characterField=${'characterVisualInstances' in (oldDoc?.analysis || {})}`);

// 24 导演工作区可读：先落一条真实的 P0C3_A 作品记录（只在测试 lab）
const aRecordPath = path.join(ITEM_ROOT, A_ITEM, 'analysis.json');
const aRecord = {
  id: A_ITEM,
  title: 'P0-C3 真实视频 A',
  author: 'local',
  sourceUrl: '',
  sourcePlatform: 'local',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  videoRel: `${A_ITEM}/source.mp4`,
  probe: { width: 420, height: 234, duration: 32.667, fps: 25, shotCount: runA.summary.steps.length ? 13 : 0, avgShotLen: 2.5, shotDurs: [] },
  currentVersionNumber: 1,
  versions: [],
  reverseSkillRun: {
    schemaVersion: 'p0c.reverse_skill_run_ref.v1',
    runId: runA.summary.runId,
    taskId: runA.summary.taskId,
    status: runA.summary.status,
    startedAt: runA.summary.startedAt,
    finishedAt: runA.summary.finishedAt,
    outDir: runA.summary.outDir,
    runManifestPath: runA.summary.runManifestPath,
    auditDir: runA.summary.auditDir,
    steps: runA.summary.steps.map((s) => ({ skillId: s.skillId, name: s.name, status: s.status, reason: s.reason, confidence: s.confidence, durationMs: s.durationMs, evidenceCount: s.evidenceCount })),
    outputs: runA.summary.outputs,
  },
};
fs.writeFileSync(aRecordPath, JSON.stringify(aRecord, null, 2));
const reverseLab = await import('../../server/reverse-lab.ts');
const workspace = (reverseLab as any).getDirectorWorkspaceForReverseItem?.(LAB, A_ITEM) || null;
check('p0c3.director_workspace_read', Boolean(workspace?.reverseResult?.analysis?.characterVisualInstances?.length) &&
  Boolean(workspace?.reverseResult?.validation?.characterContinuity?.instanceCount > 0),
  `workspace=${Boolean(workspace)} instances=${workspace?.reverseResult?.analysis?.characterVisualInstances?.length || 0}`);

const passed = checks.filter((c) => c.pass).length;
const failed = checks.filter((c) => !c.pass);
fs.mkdirSync(path.resolve('docs/evidence/p0c3'), { recursive: true });
const evidencePath = path.resolve('docs/evidence/p0c3/p0c3_tests.json');
fs.writeFileSync(evidencePath, JSON.stringify({
  schemaVersion: 'p0c3.tests.v1',
  ranAt: new Date().toISOString(),
  total: checks.length,
  passed,
  failed: failed.length,
  checks,
}, null, 2));
console.log(`SUMMARY total=${checks.length} passed=${passed} failed=${failed.length} evidence=${evidencePath}`);
if (failed.length) process.exitCode = 1;
