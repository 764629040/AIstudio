/**
 * P0-C · 官方内置技能 2/9：真实镜头边界分析。
 *
 * 执行真实 FFmpeg 检测（scene + scdet 双通道），输出：
 * - 原始视频时间轴全覆盖的镜头起止秒/帧号；
 * - 每个镜头的 keyframe 相对路径；
 * - 确认边界、模糊边界、候选点分开保存；
 * - 合并/短镜标记不丢失。
 *
 * 本技能不调用大模型，也不把「场景变化候选点」直接当作剪辑点。
 */

import fs from 'node:fs';
import path from 'node:path';

import { detectShotStructure } from '../../p0b/shot-structure.ts';
import type { SkillExecutionContext, SkillManifest, SkillResult } from '../skill-types.ts';
import { manifestBase, resolveItemWorkDir, result, writeJson } from './reverse-skill-common.ts';

export const REVERSE_SHOT_SKILL_ID = 'executable:reverse-shot-boundary-analysis';
const VERSION = '1.0.0';

async function handle(ctx: SkillExecutionContext): Promise<SkillResult> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const base = {
    skillId: REVERSE_SHOT_SKILL_ID,
    version: VERSION,
    startedAt,
    inputSummary: {
      keys: ['videoPath', 'outDir', 'videoRel'],
      sources: [String(ctx.inputs.videoPath || ''), String(ctx.inputs.outDir || '')],
    },
  };
  const dirs = resolveItemWorkDir(ctx);
  if (!dirs) {
    return result(manifest, 'FAILED', 'outDir 缺失或越出当前作品目录，拒绝写盘', {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }
  const videoPath = path.resolve(String(ctx.inputs.videoPath || ''));
  if (!videoPath.startsWith(dirs.itemDir + path.sep) || !fs.existsSync(videoPath)) {
    return result(manifest, 'FAILED', `视频不存在或不属于当前作品：${videoPath || '（空）'}`, {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }

  const videoRel = String(ctx.inputs.videoRel || path.relative(dirs.itemDir, videoPath)).replace(/\\/g, '/');
  const shotDir = path.join(dirs.outDir, 'shot-boundary');
  fs.mkdirSync(shotDir, { recursive: true });

  try {
    const { structure, probe } = await detectShotStructure(videoPath, ctx.itemId, shotDir, videoRel);
    const structurePath = path.join(shotDir, 'structure.json');
    const summary = {
      structurePath,
      sampleId: structure.sampleId,
      videoRel,
      durationSec: structure.durationSec,
      fps: structure.fps,
      frameCount: structure.frameCount,
      width: structure.width,
      height: structure.height,
      hasAudio: structure.hasAudio,
      shotCount: structure.shots.length,
      candidateCount: structure.analysis.candidateCount,
      confirmedBoundaryCount: structure.analysis.confirmedBoundaries.length,
      reviewBoundaryCount: structure.analysis.reviewBoundaries.length,
      coverage: structure.coverage,
      validation: structure.validation,
      probe,
    };
    const evidence = [
      videoPath,
      structurePath,
      ...structure.shots.slice(0, 6).flatMap((s) => s.keyframeRels.map((r) => path.join(dirs.itemDir, r))),
    ];
    const failedChecks = structure.validation.checks.filter((c) => !c.pass);
    const status: SkillResult['status'] = failedChecks.length ? 'NEEDS_REVIEW' : 'SUCCEEDED';
    const out = result(
      manifest,
      status,
      failedChecks.length
        ? `镜头结构有 ${failedChecks.length} 项校验未通过：${failedChecks.map((c) => c.id).join('、')}`
        : `已检测 ${structure.shots.length} 个镜头，时间轴覆盖 ${structure.coverage.coveredSec}/${structure.durationSec}s`,
      {
        ...base,
        output: summary,
        evidence,
        confidence: failedChecks.length ? 0.5 : 0.9,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - t0,
      },
    );
    writeJson(path.join(dirs.outDir, 'skill-shot-boundary.json'), { summary, result: out });
    return out;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return result(manifest, 'FAILED', `镜头检测执行失败：${message}`, {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
      error: { message, code: 'SHOT_DETECTION_FAILED', attempts: 1 },
    });
  }
}

const manifest = manifestBase({
  skillId: REVERSE_SHOT_SKILL_ID,
  name: '镜头边界分析（真实切点 / 帧号 / 模糊边界）',
  version: VERSION,
  responsibility:
    '用 FFmpeg scene + scdet 真实检测镜头切点，输出可回溯到原片的镜头起止秒、帧号与关键帧；候选点、确认边界、模糊边界分开；不丢短镜、不强并边界。',
  domain: 'reverse-analysis',
  capabilities: ['reverse.shot_boundary', 'reverse.timeline'],
  tags: ['reverse-analysis', 'reverse.shot_boundary', 'reverse-full-analysis', 'reverse_shots'],
  dependsOn: [],
  inputs: {
    videoPath: { type: 'string', required: true, description: '当前作品目录内的原视频绝对路径' },
    outDir: { type: 'string', required: true, description: '当前作品目录内的技能输出目录' },
    videoRel: { type: 'string', required: false, description: '视频相对当前作品目录的路径' },
  },
  outputs: {
    structurePath: { type: 'string', required: true, description: 'structure.json 绝对路径' },
    shotCount: { type: 'number', required: true, description: '镜头数' },
    coverage: { type: 'object', required: true, description: '时间轴覆盖与短镜统计' },
    validation: { type: 'object', required: true, description: '结构校验结果' },
  },
  applicableConditions: ['输入是当前作品目录内的真实视频文件', '需要真实镜头切点而不是仅语义猜测'],
  executionMethod: ['ffprobe 读取时长/帧率', 'scene 与 scdet 双通道扫描', '候选分类为确认/模糊/运动剔除', '按 0.1s 去重并生成镜头区间', '为每个镜抽取关键帧并计算视觉指纹'],
  evidenceRequirements: ['原视频路径', 'structure.json', '镜头关键帧'],
  handler: handle,
  metadata: { official: true, executor: 'ffmpeg', deterministic: true },
});

export function reverseShotBoundaryManifest(): SkillManifest {
  return manifest;
}
