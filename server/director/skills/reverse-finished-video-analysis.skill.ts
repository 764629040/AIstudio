/**
 * P0-C · 官方内置技能 1/9：全片分析总控。
 *
 * 它不直接做像素分析，负责：
 * - 按 manifest 声明的依赖组织子技能（镜头 → 场景 → 汇总）；
 * - 校验子技能是否真实产出结构化结果；
 * - 汇总各技能状态、证据等级、UNKNOWN 与待确认问题；
 * - 生成导演系统可读取的 finished_video_analysis.json。
 *
 * 依赖由调度器按 dependsOn 拓扑执行，不在业务代码里手写调用顺序。
 */

import fs from 'node:fs';
import path from 'node:path';

import type { SkillExecutionContext, SkillManifest, SkillResult } from '../skill-types.ts';
import { manifestBase, readJson, resolveItemWorkDir, result, upstreamOutput, writeJson } from './reverse-skill-common.ts';
import { REVERSE_DIALOGUE_SKILL_ID } from './reverse-dialogue-context.skill.ts';
import { REVERSE_PROSODY_SKILL_ID } from './reverse-prosody-performance.skill.ts';
import { REVERSE_SCENE_SKILL_ID } from './reverse-scene-segmentation.skill.ts';
import { REVERSE_SHOT_SKILL_ID } from './reverse-shot-boundary.skill.ts';
import { REVERSE_STORY_BEAT_SKILL_ID } from './reverse-story-beat-analysis.skill.ts';
import { REVERSE_CHARACTER_CONTINUITY_SKILL_ID } from './reverse-character-continuity-analysis.skill.ts';
import { REVERSE_SYNTHESIS_SKILL_ID } from './reverse-result-synthesis.skill.ts';

export const REVERSE_FULL_ANALYSIS_SKILL_ID = 'executable:reverse-finished-video-analysis';
const VERSION = '1.0.0';

async function handle(ctx: SkillExecutionContext): Promise<SkillResult> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const base = {
    skillId: REVERSE_FULL_ANALYSIS_SKILL_ID,
    version: VERSION,
    startedAt,
    inputSummary: { keys: ['videoPath', 'outDir'], sources: [String(ctx.inputs.videoPath || '')] },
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
  const synthesis = upstreamOutput(ctx, REVERSE_SYNTHESIS_SKILL_ID);
  const dialogue = upstreamOutput(ctx, REVERSE_DIALOGUE_SKILL_ID);
  const prosody = upstreamOutput(ctx, REVERSE_PROSODY_SKILL_ID);
  const story = upstreamOutput(ctx, REVERSE_STORY_BEAT_SKILL_ID);
  const character = upstreamOutput(ctx, REVERSE_CHARACTER_CONTINUITY_SKILL_ID);
  if (!shot || !scene || !synthesis || !story || !character) {
    return result(manifest, 'INSUFFICIENT_EVIDENCE', '镜头/场景/剧情/汇总子技能产物不完整，总控拒绝宣布完成', {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }
  const resultPath = String(synthesis.resultPath || '');
  if (!resultPath || !fs.existsSync(resultPath)) {
    return result(manifest, 'INSUFFICIENT_EVIDENCE', '汇总结果文件不存在，总控拒绝宣布完成', {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }
  const reverseResult = readJson<Record<string, unknown>>(resultPath);
  if (!reverseResult) {
    return result(manifest, 'INSUFFICIENT_EVIDENCE', '汇总结果无法解析', {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }

  const shotValidation = shot.validation as { pass?: boolean; checks?: Array<{ id: string; pass: boolean }> } | undefined;
  const sceneValidation = scene.validation as { pass?: boolean; checks?: Array<{ id: string; pass: boolean }> } | undefined;
  const resultValidation = reverseResult.validation as Record<string, unknown> | undefined;
  const storyStructure = resultValidation?.storyStructure as Record<string, unknown> | undefined;
  const characterContinuity = resultValidation?.characterContinuity as Record<string, unknown> | undefined;
  const audioAvailable = Boolean(resultValidation?.audioAvailable);
  const audioComplete =
    Boolean(resultValidation?.dialogueShotMapComplete) &&
    Boolean(resultValidation?.dialogueTimeInBounds) &&
    Boolean(resultValidation?.prosodySignalReal);
  const storySemanticStatus = String(storyStructure?.semanticStatus || 'BLOCKED_SEMANTIC_MODEL');
  const characterDetectorAvailable = characterContinuity?.detectorAvailable === true;
  const characterIdentityNeverConfirmed = characterContinuity?.identityNeverConfirmed === true;
  const characterValid =
    Boolean(characterContinuity) &&
    characterDetectorAvailable &&
    characterIdentityNeverConfirmed &&
    characterContinuity?.allInstancesHaveFrameEvidence === true &&
    characterContinuity?.allFramePathsExist === true &&
    characterContinuity?.allFrameHashesValid === true &&
    characterContinuity?.relationsValid === true &&
    characterContinuity?.candidateRefsValid === true &&
    characterContinuity?.evidenceTraceable === true;
  const storyValid =
    Boolean(storyStructure) &&
    Number(storyStructure?.eventCount || 0) > 0 &&
    Number(storyStructure?.beatCount || 0) > 0 &&
    storyStructure?.allEventsHaveEvidence === true &&
    storyStructure?.allEventTimesInBounds === true &&
    storyStructure?.relationsValid === true &&
    storyStructure?.noRelationCycle === true;
  const dialogueAvailable = Boolean(dialogue);
  const prosodyAvailable = Boolean(prosody);
  const gaps = [
    !shotValidation?.pass ? '镜头结构校验未全通过' : null,
    !sceneValidation?.pass ? '场景结构校验未全通过' : null,
    Number(synthesis.unknownShotSceneCount || 0) > 0
      ? `${synthesis.unknownShotSceneCount} 个镜头无 sceneId（UNKNOWN）`
      : null,
    Number(synthesis.speakerUnknownCount || 0) > 0
      ? `${synthesis.speakerUnknownCount} 段对白没有说话人证据（保留 UNKNOWN）`
      : null,
    Number(synthesis.semanticBlockedCount || 0) > 0
      ? `${synthesis.semanticBlockedCount} 段对白的上下文含义/潜台词没有语义模型证据（BLOCKED）`
      : null,
    !dialogueAvailable ? '无对白/ASR 产物（无音轨或 ASR 不可用），对白语义未分析' : null,
    !prosodyAvailable ? '无声学特征产物（音轨不可用或未分析），语速/音高/音量未计算' : null,
    storySemanticStatus === 'BLOCKED_SEMANTIC_MODEL'
      ? '剧情事件语义模型未调用（BLOCKED_SEMANTIC_MODEL），事件/关系/段落只到候选'
      : null,
    Number(storyStructure?.needsReviewEventCount || 0) > 0
      ? `${storyStructure?.needsReviewEventCount} 个剧情事件需要人工复核`
      : null,
    !characterDetectorAvailable ? '人物检测能力不可用（BLOCKED），未生成人物视觉实例' : null,
    characterDetectorAvailable && characterIdentityNeverConfirmed && Number(characterContinuity?.identityCandidateCount || 0) > 0
      ? '人物视觉实例/身份候选只到 CANDIDATE/NEEDS_REVIEW，真实身份与关系未确认（NOT_IMPLEMENTED）'
      : characterDetectorAvailable && characterIdentityNeverConfirmed
        ? '人物视觉实例已生成，但没有可靠身份候选；身份保持 UNKNOWN/未确认（NOT_IMPLEMENTED）'
        : null,
    Number(characterContinuity?.needsReviewIdentityCount || 0) > 0
      ? `${characterContinuity?.needsReviewIdentityCount} 个人物身份候选存在冲突/变化证据，需人工复核`
      : null,
    '人物姓名/社会关系/剧情角色/动机/情绪标签没有独立语义证据，未宣称完成',
  ].filter(Boolean);

  const skillStatuses = [
    { skillId: REVERSE_SHOT_SKILL_ID, role: '子技能', output: shot },
    { skillId: REVERSE_SCENE_SKILL_ID, role: '子技能', output: scene },
    { skillId: REVERSE_DIALOGUE_SKILL_ID, role: '子技能', output: dialogue },
    { skillId: REVERSE_PROSODY_SKILL_ID, role: '子技能', output: prosody },
    { skillId: REVERSE_STORY_BEAT_SKILL_ID, role: '子技能', output: story },
    { skillId: REVERSE_CHARACTER_CONTINUITY_SKILL_ID, role: '子技能', output: character },
    { skillId: REVERSE_SYNTHESIS_SKILL_ID, role: '子技能', output: synthesis },
  ].map((x) => ({
    skillId: x.skillId,
    role: x.role,
    status: x.output ? 'SUCCEEDED' : 'UNAVAILABLE',
    outputKeys: x.output ? Object.keys(x.output) : [],
  }));

  const final = {
    schemaVersion: 'p0c.finished_video_analysis.v1',
    generatedAt: new Date().toISOString(),
    itemId: ctx.itemId,
    taskId: ctx.taskId,
    status:
      !shotValidation?.pass ||
      !sceneValidation?.pass ||
      !storyValid ||
      !characterValid ||
      !audioComplete ||
      storySemanticStatus === 'BLOCKED_SEMANTIC_MODEL' ||
      !characterDetectorAvailable ||
      !characterIdentityNeverConfirmed ||
      Number(storyStructure?.needsReviewEventCount || 0) > 0 ||
      Number(synthesis.speakerUnknownCount || 0) > 0 ||
      Number(synthesis.semanticBlockedCount || 0) > 0
        ? 'NEEDS_REVIEW'
        : 'SUCCEEDED',
    video: {
      videoPath: String(ctx.inputs.videoPath || ''),
      videoRel: reverseResult.source ? (reverseResult.source as Record<string, unknown>).videoRel : undefined,
    },
    selectedSkills: skillStatuses,
    coverage: reverseResult.coverage,
    counts: {
      shots: synthesis.shotCount,
      scenes: synthesis.sceneCount,
      unknownShots: synthesis.unknownShotSceneCount,
      unknownScenes: synthesis.unknownSceneCount,
      dialogues: synthesis.dialogueCount,
      speakerUnknown: synthesis.speakerUnknownCount,
      semanticBlocked: synthesis.semanticBlockedCount,
      prosodyShots: synthesis.prosodyShotCount,
      emotionInference: synthesis.emotionInference,
      storyEvents: Number(storyStructure?.eventCount || 0),
      storyRelations: Number(storyStructure?.relationCount || 0),
      storyBeats: Number(storyStructure?.beatCount || 0),
      storyCandidateEvents: Number(storyStructure?.candidateEventCount || 0),
      storyConfirmedEvents: Number(storyStructure?.confirmedEventCount || 0),
      storyNeedsReviewEvents: Number(storyStructure?.needsReviewEventCount || 0),
      storySemanticStatus,
      characterInstances: Number(characterContinuity?.instanceCount || 0),
      characterIdentityCandidates: Number(characterContinuity?.identityCandidateCount || 0),
      characterRelations: Number(characterContinuity?.relationCount || 0),
      characterIdentityConfirmed: Number(characterContinuity?.identityConfirmedCount || 0),
      characterNeedsReviewIdentities: Number(characterContinuity?.needsReviewIdentityCount || 0),
      characterDetectorAvailable,
      characterDetectorStatus: String(characterContinuity?.detectorStatus || 'UNAVAILABLE'),
      characterIdentitySemanticStatus: String(characterContinuity?.identitySemanticStatus || 'NOT_IMPLEMENTED'),
      audioStatus: String(resultValidation?.audioStatus || (audioAvailable ? 'PARTIAL' : 'UNAVAILABLE')),
    },
    resultPath,
    gaps,
    note: '镜头/场景为真实结构；对白/声学为可选证据；剧情事件/关系/段落只到候选；人物视觉实例/身份候选/连续性关系只到候选，人物姓名/关系/角色/动机未判定。',
  };
  const outDir = path.join(dirs.outDir, 'finished-video-analysis');
  fs.mkdirSync(outDir, { recursive: true });
  const finalPath = path.join(outDir, 'finished_video_analysis.json');
  writeJson(finalPath, final);

  const status: SkillResult['status'] = final.status === 'SUCCEEDED' ? 'SUCCEEDED' : 'NEEDS_REVIEW';
  const out = result(
    manifest,
    status,
    status === 'SUCCEEDED'
      ? `总控完成：${synthesis.shotCount} 镜 / ${synthesis.sceneCount} 场景 / ${Number(storyStructure?.eventCount || 0)} 个剧情事件候选 / ${Number(characterContinuity?.instanceCount || 0)} 个人物视觉实例，已生成导演可读结果`
      : `总控完成但有 ${gaps.length} 项缺口，需人工确认`,
    {
      ...base,
      output: {
        finalPath,
        resultPath,
        status: final.status,
        counts: final.counts,
        gaps,
        selectedSkills: skillStatuses.map((s) => s.skillId),
      },
      evidence: [finalPath, resultPath, String(shot.structurePath || '')].filter(Boolean),
      confidence: status === 'SUCCEEDED' ? 0.85 : 0.55,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    },
  );
  writeJson(path.join(dirs.outDir, 'skill-finished-video-analysis.json'), { final, result: out });
  return out;
}

const manifest = manifestBase({
  skillId: REVERSE_FULL_ANALYSIS_SKILL_ID,
  name: '全片分析总控（技能编排 / 证据汇总）',
  version: VERSION,
  responsibility:
    '根据声明的 dependsOn 组织镜头、场景、对白、声学与汇总子技能；真实读取子技能产物，检查覆盖、对白映射与声学信号，生成导演可读取的全片分析结果，不编造语义/情绪结论。',
  domain: 'reverse-analysis',
  capabilities: ['reverse.full_analysis', 'reverse.orchestration'],
  tags: ['reverse-analysis', 'reverse.full_analysis', 'reverse-full-analysis'],
  dependsOn: [
    REVERSE_SYNTHESIS_SKILL_ID,
    REVERSE_SHOT_SKILL_ID,
    REVERSE_SCENE_SKILL_ID,
    REVERSE_STORY_BEAT_SKILL_ID,
  ],
  consumes: [REVERSE_DIALOGUE_SKILL_ID, REVERSE_PROSODY_SKILL_ID],
  inputs: {
    videoPath: { type: 'string', required: true, description: '当前作品目录内原视频绝对路径' },
    outDir: { type: 'string', required: true, description: '技能输出目录' },
    analysisGoal: { type: 'string', required: false, description: '分析目标（结构/全片）' },
  },
  outputs: {
    finalPath: { type: 'string', required: true, description: 'finished_video_analysis.json 路径' },
    resultPath: { type: 'string', required: true, description: 'reverse_result.json 路径' },
    counts: { type: 'object', required: true, description: '镜头/场景/UNKNOWN 统计' },
    gaps: { type: 'array', required: true, description: '未实现或待确认能力' },
  },
  applicableConditions: ['已有真实视频', '需要一次跑通镜头→场景→剧情事件→汇总的完整反推结构', '对白/声学可选，无音轨时降级但不整体失败'],
  executionMethod: ['读取子技能输出', '校验结构/场景/剧情结构', '汇总 UNKNOWN 与语义阻塞', '写出总控结果'],
  evidenceRequirements: ['子技能产物路径', 'reverse_result.json', '剧情事件 story_beats.json', '音轨/ASR/声学可选', '原视频路径'],
  handler: handle,
  metadata: { official: true, stage: 'P0-C2', orchestrator: true, audioOptional: true, deterministic: true },
});

export function reverseFinishedVideoAnalysisManifest(): SkillManifest {
  return manifest;
}
