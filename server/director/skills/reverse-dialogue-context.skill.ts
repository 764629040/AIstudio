/**
 * P0-C1 · 官方内置技能：对白与上下文分析。
 *
 * 真实执行链：
 *   原视频 → P0-B prepareAudio/buildAudioEvidence → SenseVoice ASR
 *   → 按镜头/场景时间轴映射 → 结构化 dialogue_context.json
 *
 * 明确边界：
 * - 说话人没有 diarization/人脸证据时保持 UNKNOWN，不用音色猜身份；
 * - 语义模型不可用时 contextualMeaning / inferredSubtext 返回 null 并标 BLOCKED；
 * - 对白文本与时间窗来自真实 ASR，不把历史缓存写成当前结果。
 */

import fs from 'node:fs';
import path from 'node:path';

import { buildAudioEvidence } from '../../p0b/audio-evidence.ts';
import type { AudioEvidence, SceneStructure, ShotStructure } from '../../p0b/types.ts';
import type { SkillExecutionContext, SkillManifest, SkillResult } from '../skill-types.ts';
import { manifestBase, readJson, result, upstreamOutput, writeJson } from './reverse-skill-common.ts';
import { assertVideoInItem, ensureOutDir, resolveAsrChannelRoot } from './reverse-audio-common.ts';
import { REVERSE_SCENE_SKILL_ID } from './reverse-scene-segmentation.skill.ts';
import { REVERSE_SHOT_SKILL_ID } from './reverse-shot-boundary.skill.ts';

export const REVERSE_DIALOGUE_SKILL_ID = 'executable:reverse-dialogue-context-analysis';
const VERSION = '1.0.0';

interface DialogueRecord {
  dialogueId: string;
  startSec: number;
  endSec: number;
  text: string;
  speakerId: string | null;
  speakerConfidence: number;
  speakerStatus: 'UNKNOWN' | 'CONFIRMED';
  speakerHypothesis: {
    method: 'none' | 'f0_cluster';
    cluster: 'LOW_F0' | 'MID_F0' | 'HIGH_F0' | 'UNKNOWN';
    confidence: number;
    note: string;
  };
  linkedShotIds: string[];
  linkedSceneId: string | null;
  linkedSceneIds: string[];
  literalMeaning: string;
  contextualMeaning: string | null;
  inferredSubtext: string | null;
  contextRelation: {
    previousDialogueId: string | null;
    nextDialogueId: string | null;
    gapBeforeSec: number | null;
    gapAfterSec: number | null;
    relation: 'ADJACENT_DIALOGUE' | 'ISOLATED';
  };
  evidenceRefs: string[];
  confidence: number;
  status: 'NEEDS_REVIEW' | 'INSUFFICIENT_EVIDENCE';
  semanticStatus: 'BLOCKED_SEMANTIC_MODEL' | 'NOT_INFERRED';
  timeBounds: 'IN_BOUNDS' | 'OUT_OF_BOUNDS';
}

function f0Cluster(f0: number | null): 'LOW_F0' | 'MID_F0' | 'HIGH_F0' | 'UNKNOWN' {
  if (f0 === null) return 'UNKNOWN';
  if (f0 < 165) return 'LOW_F0';
  if (f0 > 190) return 'HIGH_F0';
  return 'MID_F0';
}

function textChars(text: string): number {
  return text.replace(/[^\p{Script=Han}\p{L}\d]/gu, '').length;
}

async function handle(ctx: SkillExecutionContext): Promise<SkillResult> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const base = {
    skillId: REVERSE_DIALOGUE_SKILL_ID,
    version: VERSION,
    startedAt,
    inputSummary: { keys: ['video', 'shots', 'scenes'], sources: [String(ctx.inputs.outDir || '')] },
  };
  const dirs = ensureOutDir(ctx);
  if (!dirs) {
    return result(manifest, 'FAILED', 'outDir 缺失或越出当前作品目录', {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }
  let videoPath: string;
  try {
    videoPath = assertVideoInItem(dirs.itemDir, String(ctx.inputs.videoPath || ''));
  } catch (err) {
    return result(manifest, 'FAILED', err instanceof Error ? err.message : String(err), {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }

  const shot = upstreamOutput(ctx, REVERSE_SHOT_SKILL_ID);
  const scene = upstreamOutput(ctx, REVERSE_SCENE_SKILL_ID);
  const structurePath = String(ctx.inputs.structurePath || shot?.structurePath || '');
  const scenesPath = String(ctx.inputs.scenesPath || scene?.scenesPath || '');
  const structure = structurePath ? readJson<ShotStructure>(structurePath) : null;
  if (!structure) {
    return result(manifest, 'INSUFFICIENT_EVIDENCE', '缺少可读的镜头结构，无法把对白映射到镜头', {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }
  const scenes = scenesPath ? readJson<SceneStructure>(scenesPath) : null;

  const dialogueDir = path.join(dirs.outDir, 'dialogue-context');
  fs.mkdirSync(dialogueDir, { recursive: true });
  const audioEvidence = await buildAudioEvidence({
    sampleId: ctx.itemId,
    videoPath,
    outDir: dialogueDir,
    durationSec: structure.durationSec,
    shots: structure.shots,
    hasAudio: structure.hasAudio,
    channelRoot: resolveAsrChannelRoot(ctx.activeRoot),
  });
  const audioEvidencePath = path.join(dialogueDir, 'audio_evidence.json');
  const audioMp3Path = path.join(dialogueDir, 'audio_track.mp3');
  const audioWavPath = path.join(dialogueDir, 'audio_track_16k.wav');
  const dialoguePath = path.join(dialogueDir, 'dialogue_context.json');

  const failureBase = {
    schemaVersion: 'p0c.dialogue_context.v1',
    generatedAt: new Date().toISOString(),
    itemId: ctx.itemId,
    taskId: ctx.taskId,
    source: {
      videoPath,
      videoRel: String(ctx.inputs.videoRel || path.basename(videoPath)),
      structurePath,
      scenesPath: scenesPath || null,
      durationSec: structure.durationSec,
    },
    audio: {
      available: false,
      mp3Path: fs.existsSync(audioMp3Path) ? audioMp3Path : null,
      wavPath: fs.existsSync(audioWavPath) ? audioWavPath : null,
      sha256: audioEvidence.audioSha256,
      bytes: audioEvidence.audioBytes,
      hasAudioStream: structure.hasAudio,
    },
    asr: {
      available: false,
      engine: audioEvidence.asr.engine,
      timestampSource: audioEvidence.asr.timestampSource,
      failureReason: audioEvidence.asr.failureReason || (structure.hasAudio ? 'ASR 不可用' : '视频无音轨'),
    },
    dialogue: [],
    summary: { count: 0, linkedShotCount: 0, linkedSceneCount: 0, unknownSpeakerCount: 0, outOfBoundsCount: 0 },
    semantic: {
      contextualMeaning: 'BLOCKED_SEMANTIC_MODEL',
      inferredSubtext: 'BLOCKED_SEMANTIC_MODEL',
      reason: '未调用语义模型；不得用规则或常识补写潜台词',
    },
    evidence: { audioEvidencePath, structurePath, scenesPath: scenesPath || null },
  };
  if (!structure.hasAudio) {
    writeJson(dialoguePath, { ...failureBase, status: 'INSUFFICIENT_EVIDENCE', failure: 'NO_AUDIO' });
    return result(manifest, 'INSUFFICIENT_EVIDENCE', '视频没有音轨，无法做对白分析', {
      ...base,
      output: { dialoguePath, audioEvidencePath, dialogueCount: 0 },
      evidence: [dialoguePath, audioEvidencePath, structurePath],
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }
  if (!audioEvidence.asr.available || audioEvidence.asr.segments.length === 0) {
    writeJson(dialoguePath, {
      ...failureBase,
      status: 'INSUFFICIENT_EVIDENCE',
      failure: 'ASR_UNAVAILABLE_OR_EMPTY',
      audio: {
        ...failureBase.audio,
        available: audioEvidence.audioSha256.length > 0,
      },
    });
    return result(manifest, 'INSUFFICIENT_EVIDENCE', `ASR 无真实转写：${audioEvidence.asr.failureReason || '空结果'}`, {
      ...base,
      output: { dialoguePath, audioEvidencePath, dialogueCount: 0 },
      evidence: [dialoguePath, audioEvidencePath, structurePath],
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }

  const sceneByShot = new Map<string, string>();
  for (const scene of scenes?.scenes || []) {
    for (const shotId of scene.shotIds) sceneByShot.set(shotId, scene.sceneId);
  }
  const asrSegments = audioEvidence.asr.segments;
  const records: DialogueRecord[] = asrSegments.map((seg, index) => {
    const rawStart = seg.startSec;
    const rawEnd = seg.endSec;
    const outOfBounds =
      !Number.isFinite(rawStart) ||
      !Number.isFinite(rawEnd) ||
      rawStart < -0.01 ||
      rawEnd > structure.durationSec + 0.01 ||
      rawEnd <= rawStart;
    const startSec = Math.max(0, Math.min(structure.durationSec, rawStart));
    const endSec = Math.max(startSec + 0.01, Math.min(structure.durationSec, rawEnd));
    const linkedShots = structure.shots.filter((s) => Math.min(endSec, s.endSec) - Math.max(startSec, s.startSec) > 0.05);
    const linkedShotIds = linkedShots.map((s) => s.shotId);
    const linkedSceneIds = [...new Set(linkedShotIds.map((id) => sceneByShot.get(id)).filter((v): v is string => Boolean(v)))];
    const linkedSceneId = linkedSceneIds.length === 1 ? linkedSceneIds[0] : null;
    const prev = index > 0 ? recordsPrev(asrSegments, index, startSec) : null;
    const next = index + 1 < asrSegments.length ? asrSegments[index + 1] : null;
    const gapBeforeSec = prev ? Math.round((startSec - prev.endSec) * 1000) / 1000 : null;
    const gapAfterSec = next ? Math.round((next.startSec - endSec) * 1000) / 1000 : null;
    const adjacent =
      (gapBeforeSec !== null && gapBeforeSec >= -0.01 && gapBeforeSec <= 1.5) ||
      (gapAfterSec !== null && gapAfterSec >= -0.01 && gapAfterSec <= 1.5);

    return {
      dialogueId: `D${String(index + 1).padStart(2, '0')}`,
      startSec: Math.round(startSec * 1000) / 1000,
      endSec: Math.round(endSec * 1000) / 1000,
      text: seg.text,
      speakerId: null,
      speakerConfidence: 0,
      speakerStatus: 'UNKNOWN',
      speakerHypothesis: {
        method: 'none',
        cluster: f0Cluster(null),
        confidence: 0,
        note: '没有说话人分离/人脸/声纹证据，不按音色强行归属',
      },
      linkedShotIds,
      linkedSceneId,
      linkedSceneIds,
      literalMeaning: seg.text,
      contextualMeaning: null,
      inferredSubtext: null,
      contextRelation: {
        previousDialogueId: prev ? `D${String(index).padStart(2, '0')}` : null,
        nextDialogueId: next ? `D${String(index + 2).padStart(2, '0')}` : null,
        gapBeforeSec,
        gapAfterSec,
        relation: adjacent ? 'ADJACENT_DIALOGUE' : 'ISOLATED',
      },
      evidenceRefs: [
        `audio:sha256:${audioEvidence.audioSha256}`,
        `audio:${path.basename(audioMp3Path)}`,
        `structure:${path.basename(structurePath)}`,
        ...linkedShotIds.map((id) => `shot:${id}`),
        ...(linkedSceneId ? [`scene:${linkedSceneId}`] : []),
      ],
      confidence: textChars(seg.text) >= 4 ? 0.82 : 0.62,
      status: 'NEEDS_REVIEW',
      semanticStatus: 'BLOCKED_SEMANTIC_MODEL',
      timeBounds: outOfBounds ? 'OUT_OF_BOUNDS' : 'IN_BOUNDS',
    };
  });

  // 用已抽取的 16k WAV 给“音色簇”补一个低置信度假说；它只用于聚类，不是身份。
  if (fs.existsSync(audioWavPath)) {
    const { readWavPcm, analyzePcmRange } = await import('../../p0b/audio-evidence.ts');
    const wav = readWavPcm(audioWavPath);
    for (const record of records) {
      const vs = analyzePcmRange(wav, record.startSec, record.endSec, record.text);
      record.speakerHypothesis = {
        method: 'f0_cluster',
        cluster: f0Cluster(vs.f0MedianHz),
        confidence: vs.status === 'REAL_SIGNAL' ? 0.35 : 0.05,
        note: 'F0 聚类只是声学簇，不能当作人物身份；speakerId 仍为 null',
      };
    }
  }

  const out = {
    schemaVersion: 'p0c.dialogue_context.v1',
    generatedAt: new Date().toISOString(),
    itemId: ctx.itemId,
    taskId: ctx.taskId,
    status: 'SUCCEEDED_WITH_REVIEW',
    source: {
      videoPath,
      videoRel: String(ctx.inputs.videoRel || path.basename(videoPath)),
      structurePath,
      scenesPath: scenesPath || null,
      durationSec: structure.durationSec,
    },
    audio: {
      available: true,
      mp3Path: audioMp3Path,
      wavPath: audioWavPath,
      sha256: audioEvidence.audioSha256,
      bytes: audioEvidence.audioBytes,
      hasAudioStream: structure.hasAudio,
      sampleRate: 16000,
      channels: 1,
    },
    asr: {
      available: true,
      engine: audioEvidence.asr.engine,
      timestampSource: audioEvidence.asr.timestampSource,
      text: audioEvidence.asr.segments.map((s) => s.text).join(' '),
      segmentCount: audioEvidence.asr.segments.length,
    },
    dialogue: records,
    summary: {
      count: records.length,
      linkedShotCount: records.filter((r) => r.linkedShotIds.length > 0).length,
      linkedSceneCount: records.filter((r) => r.linkedSceneId).length,
      unknownSpeakerCount: records.filter((r) => r.speakerStatus === 'UNKNOWN').length,
      outOfBoundsCount: records.filter((r) => r.timeBounds === 'OUT_OF_BOUNDS').length,
      semanticBlockedCount: records.filter((r) => r.semanticStatus === 'BLOCKED_SEMANTIC_MODEL').length,
    },
    semantic: {
      contextualMeaning: 'BLOCKED_SEMANTIC_MODEL',
      inferredSubtext: 'BLOCKED_SEMANTIC_MODEL',
      reason: '本轮没有可用语义模型；literalMeaning 为 ASR 原文，contextualMeaning/inferredSubtext 不填造',
    },
    evidence: {
      audioEvidencePath,
      audioEvidenceSha256: audioEvidence.audioSha256,
      structurePath,
      scenesPath: scenesPath || null,
      videoPath,
    },
  };
  writeJson(dialoguePath, out);

  const allMapped = records.every((r) => r.linkedShotIds.length > 0 && r.timeBounds === 'IN_BOUNDS');
  const summary = {
    dialoguePath,
    audioEvidencePath,
    audioWavPath,
    audioMp3Path,
    dialogueCount: records.length,
    linkedShotCount: out.summary.linkedShotCount,
    linkedSceneCount: out.summary.linkedSceneCount,
    unknownSpeakerCount: out.summary.unknownSpeakerCount,
    outOfBoundsCount: out.summary.outOfBoundsCount,
    semanticStatus: out.semantic.contextualMeaning,
    audioSha256: audioEvidence.audioSha256,
    asrEngine: audioEvidence.asr.engine,
  };
  const skillResult = result(
    manifest,
    'SUCCEEDED',
    `已用 ${audioEvidence.asr.engine} 转写 ${records.length} 段对白；说话人保留 UNKNOWN，潜台词未推断`,
    {
      ...base,
      output: summary,
      evidence: [dialoguePath, audioEvidencePath, audioMp3Path, audioWavPath, structurePath].filter((p) => fs.existsSync(p)),
      confidence: allMapped ? 0.78 : 0.55,
      humanReview: {
        required: true,
        state: 'pending',
        note: '说话人身份与潜台词需要人工/语义模型复核；本轮未强行归属',
      },
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    },
  );
  writeJson(path.join(dialogueDir, 'skill-dialogue-context.json'), { summary, result: skillResult });
  return skillResult;
}

function recordsPrev(
  segments: Array<{ startSec: number; endSec: number }>,
  index: number,
  startSec: number,
): { startSec: number; endSec: number } | null {
  const prev = segments[index - 1];
  return prev && prev.endSec <= startSec ? prev : prev;
}

const manifest = manifestBase({
  skillId: REVERSE_DIALOGUE_SKILL_ID,
  name: '对白与上下文分析（真实 ASR / 镜头映射 / 说话人保留 UNKNOWN）',
  version: VERSION,
  responsibility:
    '抽取真实音轨并调用 SenseVoice ASR，按镜头/场景时间轴建立对白记录；说话人无证据时保留 UNKNOWN，语义解释不可用时明确 BLOCKED。',
  domain: 'reverse-analysis',
  capabilities: ['reverse.dialogue_context', 'reverse.asr', 'reverse.speaker_uncertainty'],
  tags: ['reverse-analysis', 'reverse.dialogue_context', 'reverse-full-analysis'],
  dependsOn: [REVERSE_SHOT_SKILL_ID, REVERSE_SCENE_SKILL_ID],
  inputs: {
    videoPath: { type: 'string', required: true, description: '当前作品目录内的原视频路径' },
    outDir: { type: 'string', required: true, description: '当前作品目录内的输出目录' },
    structurePath: { type: 'string', required: false, description: '可显式传入镜头结构；默认取上游' },
    scenesPath: { type: 'string', required: false, description: '可显式传入场景结构；默认取上游' },
  },
  outputs: {
    dialoguePath: { type: 'string', required: true, description: 'dialogue_context.json 路径' },
    audioEvidencePath: { type: 'string', required: true, description: 'audio_evidence.json 路径' },
    audioSha256: { type: 'string', required: true, description: '原始音轨 SHA-256' },
    dialogueCount: { type: 'number', required: true, description: '对白段数' },
  },
  applicableConditions: ['视频有音轨', '本地 SenseVoice 可用', '已有镜头/场景结构'],
  executionMethod: [
    'ffmpeg 抽取 mp3 + 16k mono WAV',
    'SenseVoice 逐窗转写',
    '按镜头时间轴映射 linkedShotIds/sceneId',
    '说话人无证据保持 UNKNOWN',
    '输出结构化 dialogue_context.json',
  ],
  evidenceRequirements: ['原始音轨 SHA-256', 'ASR 引擎与时间窗', '镜头/场景结构', '逐段音频证据'],
  handler: handle,
  metadata: {
    official: true,
    stage: 'P0-C1',
    executor: 'ffmpeg+sensevoice+deterministic-mapping',
    deterministic: false,
    semanticInference: 'BLOCKED_WHEN_MODEL_UNAVAILABLE',
  },
});

export function reverseDialogueContextManifest(): SkillManifest {
  return manifest;
}
