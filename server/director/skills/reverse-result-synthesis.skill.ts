/**
 * P0-C · 官方内置技能 9/9：反推结果汇总。
 *
 * 把镜头结构、场景结构合并成一份可被导演系统读取的结构化结果：
 * - 每个 shot 都有秒/帧/关键帧/sceneId；
 * - 每个 scene 都有起止、shotIds、状态与置信度；
 * - 明确证据等级与 UNKNOWN，不把推断写成事实；
 * - 不覆盖上游文件，只新增 reverse_result.json。
 */

import fs from 'node:fs';
import path from 'node:path';

import type { SceneStructure, ShotStructure } from '../../p0b/types.ts';
import type { SkillExecutionContext, SkillManifest, SkillResult } from '../skill-types.ts';
import { manifestBase, readJson, resolveItemWorkDir, result, upstreamOutput, writeJson } from './reverse-skill-common.ts';
import { REVERSE_DIALOGUE_SKILL_ID } from './reverse-dialogue-context.skill.ts';
import { REVERSE_PROSODY_SKILL_ID } from './reverse-prosody-performance.skill.ts';
import { REVERSE_STORY_BEAT_SKILL_ID } from './reverse-story-beat-analysis.skill.ts';
import { REVERSE_CHARACTER_CONTINUITY_SKILL_ID } from './reverse-character-continuity-analysis.skill.ts';
import { REVERSE_SCENE_SKILL_ID } from './reverse-scene-segmentation.skill.ts';
import { REVERSE_SHOT_SKILL_ID } from './reverse-shot-boundary.skill.ts';

export const REVERSE_SYNTHESIS_SKILL_ID = 'executable:reverse-result-synthesis';
const VERSION = '1.0.0';

async function handle(ctx: SkillExecutionContext): Promise<SkillResult> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const base = {
    skillId: REVERSE_SYNTHESIS_SKILL_ID,
    version: VERSION,
    startedAt,
    inputSummary: { keys: ['shot', 'scene', 'story', 'character', 'dialogue?', 'prosody?'], sources: [String(ctx.inputs.outDir || '')] },
  };
  const dirs = resolveItemWorkDir(ctx);
  if (!dirs) {
    return result(manifest, 'FAILED', 'outDir 缺失或越出当前作品目录', {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }
  const shot = upstreamOutput(ctx, REVERSE_SHOT_SKILL_ID);
  const scene = upstreamOutput(ctx, REVERSE_SCENE_SKILL_ID);
  const dialogue = upstreamOutput(ctx, REVERSE_DIALOGUE_SKILL_ID);
  const prosody = upstreamOutput(ctx, REVERSE_PROSODY_SKILL_ID);
  const story = upstreamOutput(ctx, REVERSE_STORY_BEAT_SKILL_ID);
  const character = upstreamOutput(ctx, REVERSE_CHARACTER_CONTINUITY_SKILL_ID);
  const structurePath = String(shot?.structurePath || '');
  const scenesPath = String(scene?.scenesPath || '');
  const mappedPath = String(scene?.mappedStructurePath || '');
  const dialoguePath = String(dialogue?.dialoguePath || '');
  const prosodyPath = String(prosody?.prosodyPath || '');
  const storyPath = String(story?.storyPath || '');
  const characterPath = String(character?.characterPath || '');
  if (
    !structurePath ||
    !scenesPath ||
    !storyPath ||
    !fs.existsSync(structurePath) ||
    !fs.existsSync(scenesPath) ||
    !fs.existsSync(storyPath)
  ) {
    return result(manifest, 'INSUFFICIENT_EVIDENCE', '缺少镜头/场景/剧情事件中的有效产物，拒绝生成完整汇总', {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }
  const structure = readJson<ShotStructure>(structurePath);
  const scenes = readJson<SceneStructure>(scenesPath);
  const dialogueDoc = dialoguePath && fs.existsSync(dialoguePath) ? readJson<{
    dialogue: Array<{
      dialogueId: string;
      startSec: number;
      endSec: number;
      text: string;
      speakerId: string | null;
      speakerStatus: string;
      linkedShotIds: string[];
      linkedSceneId: string | null;
      literalMeaning: string;
      contextualMeaning: string | null;
      inferredSubtext: string | null;
      status: string;
      timeBounds: string;
      evidenceRefs: string[];
    }>;
    summary?: Record<string, unknown>;
    semantic?: Record<string, unknown>;
  }>(dialoguePath) : null;
  const prosodyDoc = prosodyPath && fs.existsSync(prosodyPath) ? readJson<{
    shots: Array<{ shotId: string; rmsDb: number; f0MedianHz: number | null; silenceRatio: number; speechRate: number | null }>;
    dialogue: Array<{ dialogueId: string; status: string; signal: Record<string, unknown>; performance: Record<string, unknown> }>;
    evidenceLevel?: Record<string, unknown>;
    emotionInference?: Record<string, unknown>;
  }>(prosodyPath) : null;
  const characterDoc = characterPath && fs.existsSync(characterPath) ? readJson<{
    status?: string;
    schemaVersion?: string;
    instances?: Array<Record<string, unknown>>;
    identityCandidates?: Array<Record<string, unknown>>;
    relations?: Array<Record<string, unknown>>;
    appearanceStates?: Array<Record<string, unknown>>;
    validation?: Record<string, unknown>;
    unknowns?: Record<string, unknown>;
    capability?: Record<string, unknown>;
    source?: Record<string, unknown>;
    semantic?: Record<string, unknown>;
  }>(characterPath) : null;
  const storyDoc = readJson<{
    status?: string;
    events?: Array<Record<string, unknown>>;
    relations?: Array<Record<string, unknown>>;
    beats?: Array<Record<string, unknown>>;
    validation?: Record<string, unknown>;
    unknowns?: Record<string, unknown>;
    semantic?: Record<string, unknown>;
    source?: Record<string, unknown>;
  }>(storyPath);
  if (!structure || !scenes || !storyDoc || !Array.isArray(storyDoc.events) || !Array.isArray(storyDoc.relations) || !Array.isArray(storyDoc.beats)) {
    return result(manifest, 'INSUFFICIENT_EVIDENCE', '镜头/场景/剧情事件 JSON 无法解析，拒绝汇总', {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }

  const mappedShots = structure.shots.map((s) => {
    const sceneRecord = scenes.scenes.find((x) => x.shotIds.includes(s.shotId));
    return {
      shotId: s.shotId,
      startSec: s.startSec,
      endSec: s.endSec,
      startFrame: s.startFrame,
      endFrame: s.endFrame,
      durationSec: s.durationSec,
      sceneId: sceneRecord?.sceneId ?? 'UNKNOWN',
      keyframeRels: s.keyframeRels,
      flags: s.flags,
    };
  });
  const unknownShots = mappedShots.filter((s) => s.sceneId === 'UNKNOWN').length;
  const sceneMapComplete = unknownShots === 0 && mappedShots.length === structure.shots.length;
  const sceneShotSum = scenes.scenes.reduce((n, s) => n + s.shotIds.length, 0);
  const shotIdSet = new Set(structure.shots.map((s) => s.shotId));
  const dialogueLines = dialogueDoc?.dialogue || [];
  const dialogueAvailable = Boolean(dialogueDoc && dialogueLines.length > 0);
  const dialogueShotMapComplete = !dialogueAvailable || dialogueLines.every(
    (d) => d.linkedShotIds.length > 0 && d.linkedShotIds.every((id) => shotIdSet.has(id)),
  );
  const dialogueTimeInBounds = !dialogueAvailable || dialogueLines.every(
    (d) =>
      Number.isFinite(d.startSec) &&
      Number.isFinite(d.endSec) &&
      d.startSec >= 0 &&
      d.endSec <= structure.durationSec + 0.01 &&
      d.endSec > d.startSec &&
      d.timeBounds === 'IN_BOUNDS',
  );
  const dialogueSpeakerUnknownCount = dialogueLines.filter((d) => d.speakerStatus === 'UNKNOWN' || !d.speakerId).length;
  const dialogueSemanticBlockedCount = dialogueLines.filter(
    (d) => d.contextualMeaning === null && d.inferredSubtext === null,
  ).length;
  const prosodySignalReal = Boolean(prosodyDoc && prosodyDoc.shots.length > 0 && prosodyDoc.dialogue.some((d) => d.status === 'REAL_SIGNAL'));
  const emotionNotClaimed =
    Boolean(prosodyDoc) &&
    String(prosodyDoc?.emotionInference?.status || '') === 'NOT_CLAIMED' &&
    prosodyDoc!.dialogue.every((d) => d.status === 'REAL_SIGNAL');
  const audioAvailable = Boolean(dialogueDoc && prosodyDoc);
  const audioComplete = audioAvailable && dialogueShotMapComplete && dialogueTimeInBounds && prosodySignalReal;
  const audioStatus = audioAvailable ? (audioComplete ? 'COMPLETE' : 'PARTIAL') : 'UNAVAILABLE';
  const storyEvents = storyDoc?.events || [];
  const storyRelations = storyDoc?.relations || [];
  const storyBeats = storyDoc?.beats || [];
  const storyValidation = storyDoc?.validation || {};
  const storyUnknowns = storyDoc?.unknowns || {};
  const characterInstances = Array.isArray(characterDoc?.instances) ? characterDoc!.instances! : [];
  const characterIdentityCandidates = Array.isArray(characterDoc?.identityCandidates) ? characterDoc!.identityCandidates! : [];
  const characterRelations = Array.isArray(characterDoc?.relations) ? characterDoc!.relations! : [];
  const characterAppearanceStates = Array.isArray(characterDoc?.appearanceStates) ? characterDoc!.appearanceStates! : [];
  const characterValidation = characterDoc?.validation || {};
  const characterUnknowns = characterDoc?.unknowns || {};
  const characterCapability = characterDoc?.capability || {};
  const characterStatus = String(characterDoc?.status || 'UNAVAILABLE');
  const characterComplete =
    Boolean(characterDoc) &&
    characterValidation.detectorAvailable === true &&
    characterValidation.allInstancesHaveFrameEvidence === true &&
    characterValidation.allFramePathsExist === true &&
    characterValidation.allFrameHashesValid === true &&
    characterValidation.allInstanceTimesInBounds === true &&
    characterValidation.identityNeverConfirmed === true &&
    characterValidation.relationsValid === true &&
    characterValidation.candidateRefsValid === true &&
    characterValidation.evidenceTraceable === true;
  const characterContinuity = {
    status: characterStatus,
    path: characterPath || null,
    instanceCount: characterInstances.length,
    appearanceStateCount: characterAppearanceStates.length,
    identityCandidateCount: characterIdentityCandidates.length,
    relationCount: characterRelations.length,
    identityConfirmedCount: characterIdentityCandidates.filter((c) => String((c as Record<string, unknown>).status || '') === 'CONFIRMED').length,
    candidateIdentityCount: characterIdentityCandidates.filter((c) => String((c as Record<string, unknown>).status || '') === 'CANDIDATE').length,
    needsReviewIdentityCount: characterIdentityCandidates.filter((c) => String((c as Record<string, unknown>).status || '') === 'NEEDS_REVIEW').length,
    unknownIdentityCount: characterIdentityCandidates.filter((c) => String((c as Record<string, unknown>).status || '') === 'UNKNOWN').length,
    detectorAvailable: characterValidation.detectorAvailable === true,
    detectorEngine: String(characterCapability.engine || 'UNAVAILABLE'),
    detectorStatus: String(characterCapability.status || 'UNAVAILABLE'),
    frameEvidencePassRate: Number(characterValidation.frameEvidencePassRate || 0),
    allInstancesHaveFrameEvidence: characterValidation.allInstancesHaveFrameEvidence === true,
    allFramePathsExist: characterValidation.allFramePathsExist === true,
    allFrameHashesValid: characterValidation.allFrameHashesValid === true,
    allInstanceTimesInBounds: characterValidation.allInstanceTimesInBounds === true,
    identityNeverConfirmed: characterValidation.identityNeverConfirmed === true,
    relationsValid: characterValidation.relationsValid === true,
    candidateRefsValid: characterValidation.candidateRefsValid === true,
    evidenceTraceable: characterValidation.evidenceTraceable === true,
    identitySemanticStatus: String((characterDoc?.semantic as Record<string, unknown> | undefined)?.status || 'NOT_IMPLEMENTED'),
    note: '人物视觉实例是检测候选；身份候选/外观状态/连续性关系分开保存，没有真实人脸识别或人工确认时不升级为 CONFIRMED。',
  };
  const storyComplete =
    storyEvents.length > 0 &&
    storyBeats.length > 0 &&
    storyValidation.allEventsHaveEvidence === true &&
    storyValidation.allEventTimesInBounds === true &&
    storyValidation.relationsValid === true &&
    storyValidation.noRelationCycle === true &&
    storyValidation.beatsCandidateOnly === true;
  const storyStructure = {
    status: String(storyDoc?.status || 'UNKNOWN'),
    path: storyPath,
    eventCount: storyEvents.length,
    relationCount: storyRelations.length,
    beatCount: storyBeats.length,
    dialogueEventCount: Number(storyValidation.dialogueEventCount || 0),
    visualEventCount: Number(storyValidation.visualEventCount || 0),
    candidateEventCount: Number(storyValidation.candidateEventCount || 0),
    confirmedEventCount: Number(storyValidation.confirmedEventCount || 0),
    needsReviewEventCount: Number(storyValidation.needsReviewEventCount || 0),
    allEventsHaveEvidence: storyValidation.allEventsHaveEvidence === true,
    allEventTimesInBounds: storyValidation.allEventTimesInBounds === true,
    evidenceRefsValid: storyValidation.evidenceRefsValid === true,
    relationsValid: storyValidation.relationsValid === true,
    noRelationCycle: storyValidation.noRelationCycle === true,
    beatsCandidateOnly: storyValidation.beatsCandidateOnly === true,
    semanticStatus: String(storyValidation.semanticStatus || 'BLOCKED_SEMANTIC_MODEL'),
  };

  const reverseResult = {
    schemaVersion: 'p0c.reverse_result.v1',
    generatedAt: new Date().toISOString(),
    itemId: ctx.itemId,
    taskId: ctx.taskId,
    source: {
      videoRel: structure.sourceRel,
      durationSec: structure.durationSec,
      fps: structure.fps,
      frameCount: structure.frameCount,
      width: structure.width,
      height: structure.height,
      hasAudio: structure.hasAudio,
      evidenceGrade: 'DETERMINISTIC_MEDIA_ANALYSIS',
    },
    coverage: structure.coverage,
    analysis: {
      candidateCount: structure.analysis.candidateCount,
      confirmedBoundaryCount: structure.analysis.confirmedBoundaries.length,
      reviewBoundaryCount: structure.analysis.reviewBoundaries.length,
      rejectedMotionCount: structure.analysis.rejectedMotionCount,
      dialogue: {
        status: dialogueAvailable ? 'REAL_ASR_WITH_REVIEW' : 'UNAVAILABLE',
        path: dialoguePath || null,
        count: dialogueLines.length,
        speakerUnknownCount: dialogueSpeakerUnknownCount,
        semanticBlockedCount: dialogueSemanticBlockedCount,
        audioSha256: String(dialogue?.audioSha256 || ''),
        asrEngine: String(dialogue?.asrEngine || ''),
      },
      prosody: {
        status: prosodySignalReal ? 'REAL_SIGNAL' : 'UNAVAILABLE',
        path: prosodyPath || null,
        shotCount: prosodyDoc?.shots.length || 0,
        dialogueCount: prosodyDoc?.dialogue.length || 0,
        emotionInference: String(prosodyDoc?.emotionInference?.status || 'NOT_CLAIMED'),
      },
      story: {
        status: String(storyDoc?.status || 'UNKNOWN'),
        path: storyPath,
        eventCount: storyEvents.length,
        relationCount: storyRelations.length,
        beatCount: storyBeats.length,
        semanticStatus: String(storyValidation.semanticStatus || 'BLOCKED_SEMANTIC_MODEL'),
      },
      storyEvents,
      storyRelations,
      storyBeats,
      character: characterContinuity,
      characterVisualInstances: characterInstances,
      characterIdentityCandidates: characterIdentityCandidates,
      characterContinuityRelations: characterRelations,
      characterAppearanceStates: characterAppearanceStates,
    },
    scenes: scenes.scenes.map((s) => ({
      sceneId: s.sceneId,
      startSec: s.startSec,
      endSec: s.endSec,
      shotIds: s.shotIds,
      location: s.location,
      timeOfDay: s.timeOfDay,
      characters: s.characters,
      content: s.content,
      transitionIn: s.transitionIn,
      confidence: s.confidence,
      status: s.status,
      questions: s.questions,
    })),
    shots: mappedShots,
    validation: {
      shotStructure: structure.validation,
      sceneStructure: scenes.validation,
      sceneMapComplete,
      sceneShotSum,
      mappedShotCount: mappedShots.length,
      dialogueAvailable,
      dialogueShotMapComplete,
      dialogueTimeInBounds,
      prosodySignalReal,
      emotionNotClaimed,
      audioAvailable,
      audioComplete,
      audioStatus,
      storyStructure,
      characterContinuity,
    },
    unknowns: {
      unknownShotSceneCount: unknownShots,
      unknownSceneCount: scenes.scenes.filter((s) => s.status === 'UNKNOWN').length,
      needsReviewSceneCount: scenes.scenes.filter((s) => s.status === 'NEEDS_REVIEW').length,
      dialogueCount: dialogueLines.length,
      speakerUnknownCount: dialogueSpeakerUnknownCount,
      semanticBlockedCount: dialogueSemanticBlockedCount,
      prosodyShotCount: prosodyDoc?.shots.length || 0,
      emotionInference: String(prosodyDoc?.emotionInference?.status || 'NOT_CLAIMED'),
      storyStructure: {
        eventCount: storyEvents.length,
        candidateEventCount: Number(storyValidation.candidateEventCount || 0),
        confirmedEventCount: Number(storyValidation.confirmedEventCount || 0),
        needsReviewEventCount: Number(storyValidation.needsReviewEventCount || 0),
        candidateBeatCount: Number(storyUnknowns.candidateBeatCount || storyBeats.length),
        semanticStatus: String(storyValidation.semanticStatus || 'BLOCKED_SEMANTIC_MODEL'),
        note: '剧情事件/关系/段落均为证据候选；语义模型未调用，不得把候选升级为确认剧情事实。',
      },
      characterContinuity: {
        ...characterUnknowns,
        status: characterStatus,
        identityConfirmedCount: characterContinuity.identityConfirmedCount,
        note: '人物实例/身份候选/外观状态/连续性关系未升级为身份事实；姓名/关系/角色/动机仍 NOT_IMPLEMENTED。',
      },
      note: '地点/时间/人物/语义内容未由视觉模型确认时保留 UNKNOWN；说话人/潜台词/情绪没有被证据支持时不得当成事实。',
    },
    evidence: {
      structurePath,
      mappedStructurePath: mappedPath,
      scenesPath,
      dialoguePath: dialoguePath || null,
      prosodyPath: prosodyPath || null,
      storyPath,
      characterPath: characterPath || null,
      videoPath: String(ctx.inputs.videoPath || ''),
    },
  };
  const resultDir = path.join(dirs.outDir, 'reverse-result');
  fs.mkdirSync(resultDir, { recursive: true });
  const resultPath = path.join(resultDir, 'reverse_result.json');
  writeJson(resultPath, reverseResult);

  const summary = {
    resultPath,
    shotCount: mappedShots.length,
    sceneCount: scenes.scenes.length,
    sceneShotSum,
    unknownShotSceneCount: unknownShots,
    unknownSceneCount: reverseResult.unknowns.unknownSceneCount,
    dialogueCount: dialogueLines.length,
    speakerUnknownCount: dialogueSpeakerUnknownCount,
    semanticBlockedCount: dialogueSemanticBlockedCount,
    prosodyShotCount: prosodyDoc?.shots.length || 0,
    emotionInference: String(prosodyDoc?.emotionInference?.status || 'NOT_CLAIMED'),
    storyEventCount: storyEvents.length,
    storyRelationCount: storyRelations.length,
    storyBeatCount: storyBeats.length,
    storySemanticStatus: String(storyValidation.semanticStatus || 'BLOCKED_SEMANTIC_MODEL'),
    characterInstanceCount: characterInstances.length,
    characterIdentityCandidateCount: characterIdentityCandidates.length,
    characterRelationCount: characterRelations.length,
    characterStatus,
    characterDetectorAvailable: characterValidation.detectorAvailable === true,
    characterIdentityConfirmedCount: characterContinuity.identityConfirmedCount,
    audioStatus,
    coverage: structure.coverage,
    validation: reverseResult.validation,
  };
  const complete = sceneMapComplete && storyComplete && characterComplete && (!audioAvailable || audioComplete);
  const status: SkillResult['status'] = complete ? 'SUCCEEDED' : 'NEEDS_REVIEW';
  const out = result(
    manifest,
    status,
    complete
      ? `已汇总 ${mappedShots.length} 镜 / ${scenes.scenes.length} 场 / ${storyEvents.length} 个剧情事件候选 / ${characterInstances.length} 个人物视觉实例；对白/声学=${audioStatus}，人物身份语义=${characterContinuity.identitySemanticStatus}`
      : `汇总不完整：镜头映射=${sceneMapComplete}，剧情结构=${storyComplete}，人物连续性=${characterComplete}，对白镜头映射=${dialogueShotMapComplete}，时间窗=${dialogueTimeInBounds}，声学=${prosodySignalReal}`,
    {
      ...base,
      output: summary,
      evidence: [resultPath, structurePath, scenesPath, storyPath, ...(characterPath ? [characterPath] : []), ...(dialoguePath ? [dialoguePath] : []), ...(prosodyPath ? [prosodyPath] : [])],
      confidence: complete ? 0.8 : 0.45,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    },
  );
  writeJson(path.join(dirs.outDir, 'skill-reverse-result-synthesis.json'), { summary, result: out });
  return out;
}

const manifest = manifestBase({
  skillId: REVERSE_SYNTHESIS_SKILL_ID,
  name: '反推结果汇总（shot ↔ scene ↔ 证据）',
  version: VERSION,
  responsibility:
    '把真实镜头结构与场景结构汇总为导演可读取的 reverse_result.json，建立 shot/scene 映射，保留帧号、关键帧、覆盖率和 UNKNOWN 状态。',
  domain: 'reverse-analysis',
  capabilities: ['reverse.result_synthesis', 'reverse.director_handoff'],
  tags: ['reverse-analysis', 'reverse.result_synthesis', 'reverse-full-analysis'],
  dependsOn: [REVERSE_SHOT_SKILL_ID, REVERSE_SCENE_SKILL_ID, REVERSE_STORY_BEAT_SKILL_ID, REVERSE_CHARACTER_CONTINUITY_SKILL_ID],
  consumes: [REVERSE_DIALOGUE_SKILL_ID, REVERSE_PROSODY_SKILL_ID],
  inputs: {
    outDir: { type: 'string', required: true, description: '当前作品目录内的技能输出目录' },
  },
  outputs: {
    resultPath: { type: 'string', required: true, description: 'reverse_result.json 绝对路径' },
    shotCount: { type: 'number', required: true, description: '镜头数' },
    sceneCount: { type: 'number', required: true, description: '场景数' },
  },
  applicableConditions: ['镜头、场景与剧情事件技能均已成功', '对白/声学可选', '需要给导演系统提供统一结构化结果'],
  executionMethod: ['读取 shots/scenes/story 产物', '逐 shot 绑定 sceneId', '保留剧情事件/关系/段落候选与语义阻塞', '统计覆盖率与 UNKNOWN', '写出 reverse_result.json'],
  evidenceRequirements: ['镜头 structure.json', '场景 scenes.json', '剧情事件 story_beats.json', '对白/声学可选'],
  handler: handle,
  metadata: { official: true, stage: 'P0-C3', executor: 'deterministic-merge', audioOptional: true, characterOptionalInHistoricalReads: true, deterministic: true },
});

export function reverseResultSynthesisManifest(): SkillManifest {
  return manifest;
}
