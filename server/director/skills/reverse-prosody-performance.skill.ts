/**
 * P0-C1 · 官方内置技能：韵律/表演声学分析。
 *
 * 真实执行：
 *   16k mono PCM → RMS / F0 / 静音区间 / 语速 / 趋势
 *   → 按镜头与对白时间轴对齐 → 结构化 prosody_performance.json
 *
 * 三层严格分开：
 *   A. 声学信号事实（RMS dB、F0 Hz、voicedRatio、silenceRatio、pause）；
 *   B. 由信号直接计算的表演特征（语速、停顿模式、音高/音量趋势）；
 *   C. 情绪推断：没有训练好的情绪模型/人工标注时 NOT_CLAIMED。
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  analyzePcmRange,
  computeShotProsody,
  prepareAudio,
  readWavPcm,
} from '../../p0b/audio-evidence.ts';
import type { AsrSegmentEvidence, ShotStructure } from '../../p0b/types.ts';
import type { SkillExecutionContext, SkillManifest, SkillResult } from '../skill-types.ts';
import { manifestBase, readJson, result, upstreamOutput, writeJson } from './reverse-skill-common.ts';
import { assertVideoInItem, ensureOutDir } from './reverse-audio-common.ts';
import { REVERSE_DIALOGUE_SKILL_ID } from './reverse-dialogue-context.skill.ts';
import { REVERSE_SHOT_SKILL_ID } from './reverse-shot-boundary.skill.ts';

export const REVERSE_PROSODY_SKILL_ID = 'executable:reverse-prosody-performance-analysis';
const VERSION = '1.0.0';

interface DialogueLite {
  dialogueId: string;
  startSec: number;
  endSec: number;
  text: string;
  linkedShotIds: string[];
}

function label(value: number | null, unit: string): string {
  return value === null ? 'UNKNOWN' : `${value}${unit}`;
}

async function handle(ctx: SkillExecutionContext): Promise<SkillResult> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const base = {
    skillId: REVERSE_PROSODY_SKILL_ID,
    version: VERSION,
    startedAt,
    inputSummary: { keys: ['video', 'shots', 'dialogue?'], sources: [String(ctx.inputs.outDir || '')] },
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
  const structurePath = String(ctx.inputs.structurePath || shot?.structurePath || '');
  const structure = structurePath ? readJson<ShotStructure>(structurePath) : null;
  if (!structure) {
    return result(manifest, 'INSUFFICIENT_EVIDENCE', '缺少镜头结构，无法做声学结果与镜头的对应', {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }

  const dialogueUpstream = upstreamOutput(ctx, REVERSE_DIALOGUE_SKILL_ID);
  const dialoguePath = String(ctx.inputs.dialoguePath || dialogueUpstream?.dialoguePath || '');
  const dialogueDoc = dialoguePath ? readJson<{ dialogue?: DialogueLite[] }>(dialoguePath) : null;
  const dialogues: DialogueLite[] = Array.isArray(dialogueDoc?.dialogue) ? dialogueDoc!.dialogue : [];

  const prosodyDir = path.join(dirs.outDir, 'prosody-performance');
  fs.mkdirSync(prosodyDir, { recursive: true });
  let wavPath = String(ctx.inputs.audioWavPath || dialogueUpstream?.audioWavPath || '');
  let audioMp3Path = String(ctx.inputs.audioMp3Path || dialogueUpstream?.audioMp3Path || '');
  let audioSha256 = String(ctx.inputs.audioSha256 || dialogueUpstream?.audioSha256 || '');
  if (!wavPath || !fs.existsSync(wavPath)) {
    const prep = await prepareAudio(videoPath, prosodyDir);
    if (!prep) {
      const failurePath = path.join(prosodyDir, 'prosody_performance.json');
      writeJson(failurePath, {
        schemaVersion: 'p0c.prosody_performance.v1',
        generatedAt: new Date().toISOString(),
        itemId: ctx.itemId,
        taskId: ctx.taskId,
        status: 'INSUFFICIENT_EVIDENCE',
        failure: structure.hasAudio ? 'AUDIO_EXTRACT_FAILED' : 'NO_AUDIO',
        evidence: { structurePath, videoPath },
      });
      return result(manifest, 'INSUFFICIENT_EVIDENCE', structure.hasAudio ? '音轨抽取失败，无法做声学分析' : '视频无音轨', {
        ...base,
        output: { prosodyPath: failurePath, audioWavPath: null },
        evidence: [failurePath, structurePath],
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - t0,
      });
    }
    wavPath = prep.wavAbs;
    audioMp3Path = prep.audioAbs;
    audioSha256 = prep.sha256;
  }

  let wav;
  try {
    wav = readWavPcm(wavPath);
  } catch (err) {
    const failurePath = path.join(prosodyDir, 'prosody_performance.json');
    writeJson(failurePath, {
      schemaVersion: 'p0c.prosody_performance.v1',
      generatedAt: new Date().toISOString(),
      itemId: ctx.itemId,
      taskId: ctx.taskId,
      status: 'FAILED',
      failure: 'WAV_DECODE_FAILED',
      error: err instanceof Error ? err.message : String(err),
      evidence: { wavPath, structurePath },
    });
    return result(manifest, 'FAILED', '16k WAV 无法解码，声学分析失败', {
      ...base,
      output: { prosodyPath: failurePath, audioWavPath: wavPath },
      evidence: [failurePath, wavPath],
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }

  const asrSegments: AsrSegmentEvidence[] = dialogues.map((d, i) => ({
    id: d.dialogueId || `D${String(i + 1).padStart(2, '0')}`,
    startSec: d.startSec,
    endSec: d.endSec,
    text: d.text,
    timestampSource: 'vad-window',
    shotIds: d.linkedShotIds,
  }));
  const shotFeatures = computeShotProsody(wav, structure.shots, asrSegments);
  const dialogueFeatures = dialogues.map((d) => {
    const vs = analyzePcmRange(wav, d.startSec, d.endSec, d.text);
    return {
      dialogueId: d.dialogueId,
      startSec: d.startSec,
      endSec: d.endSec,
      linkedShotIds: d.linkedShotIds,
      signal: {
        rmsDb: vs.rmsDb,
        f0MedianHz: vs.f0MedianHz,
        f0StdHz: vs.f0StdHz,
        voicedRatio: vs.voicedRatio,
        silenceRatio: vs.silenceRatio,
        pauseCount: vs.pauseCount,
        silenceIntervals: vs.silenceIntervals,
      },
      performance: {
        speechRate: vs.speechRate,
        pitchTrend: vs.pitchTrend,
        volumeTrend: vs.volumeTrend,
      },
      emotion: {
        status: 'NOT_CLAIMED',
        reason: '没有训练好的情绪识别模型或人工情绪标注；F0/RMS 只是声学信号，不等于情绪结论',
      },
      status: vs.status,
      evidenceRefs: [
        `audio:sha256:${audioSha256}`,
        `dialogue:${d.dialogueId}`,
        ...d.linkedShotIds.map((id) => `shot:${id}`),
      ],
      confidence: vs.status === 'REAL_SIGNAL' ? 0.75 : 0.2,
    };
  });

  const overallText = dialogues.map((d) => d.text).join('，');
  const overall = analyzePcmRange(wav, 0, structure.durationSec, overallText);
  const realDialogue = dialogueFeatures.filter((d) => d.status === 'REAL_SIGNAL').length;
  const noEmotion = dialogueFeatures.every((d) => d.emotion.status === 'NOT_CLAIMED');
  const prosodyPath = path.join(prosodyDir, 'prosody_performance.json');
  const document = {
    schemaVersion: 'p0c.prosody_performance.v1',
    generatedAt: new Date().toISOString(),
    itemId: ctx.itemId,
    taskId: ctx.taskId,
    status: dialogueFeatures.length > 0 && realDialogue > 0 ? 'SUCCEEDED_WITH_EMOTION_NOT_CLAIMED' : 'SUCCEEDED_SIGNAL_ONLY',
    source: {
      videoPath,
      structurePath,
      durationSec: structure.durationSec,
      sampleRate: wav.sampleRate,
      channels: 1,
    },
    audio: {
      wavPath,
      mp3Path: audioMp3Path || null,
      sha256: audioSha256,
      bytes: fs.existsSync(wavPath) ? fs.statSync(wavPath).size : 0,
      source: dialogueUpstream?.audioWavPath ? 'dialogue-context-upstream' : 'prosody-self-extracted',
    },
    evidenceLevel: {
      acousticSignal: 'REAL',
      performanceInterpretation: 'DERIVED_FROM_SIGNAL',
      emotionInference: 'NOT_CLAIMED',
    },
    overall: {
      rmsDb: overall.rmsDb,
      f0MedianHz: overall.f0MedianHz,
      f0StdHz: overall.f0StdHz,
      voicedRatio: overall.voicedRatio,
      silenceRatio: overall.silenceRatio,
      pauseCount: overall.pauseCount,
      speechRate: overall.speechRate,
      pitchTrend: overall.pitchTrend,
      volumeTrend: overall.volumeTrend,
      status: overall.status,
    },
    dialogueAlignment: dialogues.length
      ? {
          status: 'AVAILABLE',
          dialoguePath,
          count: dialogues.length,
        }
      : {
          status: 'NOT_AVAILABLE',
          dialoguePath: null,
          reason: '没有上游对白结果；只按镜头做声学对齐，不伪造对白',
        },
    shots: shotFeatures,
    dialogue: dialogueFeatures,
    performanceSummary: {
      shotCount: shotFeatures.length,
      dialogueCount: dialogueFeatures.length,
      realSignalDialogueCount: realDialogue,
      avgSpeechRate:
        dialogueFeatures.length
          ? Math.round(
              (dialogueFeatures.reduce((s, d) => s + (d.performance.speechRate || 0), 0) / dialogueFeatures.length) * 100,
            ) / 100
          : null,
      note: '语速/停顿/趋势属于基于声学信号的特征判断，不是情绪结论',
    },
    emotionInference: {
      status: 'NOT_CLAIMED',
      reason: 'F0/RMS 不足以识别情绪；没有外部情绪模型或人工标注时不得输出情绪标签',
      perDialogue: noEmotion,
    },
    evidence: {
      wavPath,
      mp3Path: audioMp3Path || null,
      structurePath,
      dialoguePath: dialoguePath || null,
    },
  };
  writeJson(prosodyPath, document);

  const summary = {
    prosodyPath,
    audioWavPath: wavPath,
    audioMp3Path: audioMp3Path || null,
    audioSha256,
    shotCount: shotFeatures.length,
    dialogueCount: dialogueFeatures.length,
    realSignalDialogueCount: realDialogue,
    overallRmsDb: overall.rmsDb,
    overallF0MedianHz: overall.f0MedianHz,
    overallSilenceRatio: overall.silenceRatio,
    emotionInference: 'NOT_CLAIMED',
  };
  const skillResult = result(
    manifest,
    'SUCCEEDED',
    `已完成 ${shotFeatures.length} 个镜头与 ${dialogueFeatures.length} 段对白的声学特征；情绪推断 NOT_CLAIMED`,
    {
      ...base,
      output: summary,
      evidence: [prosodyPath, wavPath, structurePath, dialoguePath].filter((p) => p && fs.existsSync(p)),
      confidence: realDialogue > 0 ? 0.72 : 0.35,
      humanReview: {
        required: true,
        state: 'pending',
        note: '声学信号可信；表演解释与情绪需人工/标注复核，未宣称情绪识别',
      },
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    },
  );
  writeJson(path.join(prosodyDir, 'skill-prosody-performance.json'), { summary, result: skillResult });
  return skillResult;
}

const manifest = manifestBase({
  skillId: REVERSE_PROSODY_SKILL_ID,
  name: '韵律与表演声学分析（RMS/F0/静音/语速，情绪不推断）',
  version: VERSION,
  responsibility:
    '对真实 16k PCM 计算 RMS、F0、静音区间、停顿、语速与音高/音量趋势，并与镜头、对白时间轴对齐；情绪推断必须单独声明且无证据时 NOT_CLAIMED。',
  domain: 'reverse-analysis',
  capabilities: ['reverse.prosody', 'reverse.audio_signal', 'reverse.performance'],
  tags: ['reverse-analysis', 'reverse.prosody', 'reverse-full-analysis'],
  dependsOn: [REVERSE_SHOT_SKILL_ID],
  inputs: {
    videoPath: { type: 'string', required: true, description: '当前作品目录内的原视频路径' },
    outDir: { type: 'string', required: true, description: '当前作品目录内的输出目录' },
    structurePath: { type: 'string', required: false, description: '可显式传入镜头结构；默认取上游' },
    audioWavPath: { type: 'string', required: false, description: '可复用对白技能抽出的 16k WAV' },
  },
  outputs: {
    prosodyPath: { type: 'string', required: true, description: 'prosody_performance.json 路径' },
    audioWavPath: { type: 'string', required: true, description: '16k mono WAV 路径' },
    audioSha256: { type: 'string', required: true, description: '音轨 SHA-256' },
    dialogueCount: { type: 'number', required: true, description: '对齐到的对白段数' },
  },
  applicableConditions: ['视频有音轨', '已抽取 16k mono PCM', '有镜头结构'],
  executionMethod: [
    '复用对白技能已有 WAV，或 ffmpeg 自抽取',
    '自相关基频 + RMS + 静音/停顿检测',
    '按镜头/对白时间轴计算特征',
    '情绪推断显式 NOT_CLAIMED',
  ],
  evidenceRequirements: ['原始音轨 SHA-256', '16k PCM', '逐镜头/逐对白特征值', 'F0/RMS 原始指标'],
  handler: handle,
  metadata: {
    official: true,
    stage: 'P0-C1',
    executor: 'pcm-rms-autocorrelation',
    deterministic: true,
    emotionInference: 'NOT_CLAIMED',
  },
});

export function reverseProsodyPerformanceManifest(): SkillManifest {
  return manifest;
}
