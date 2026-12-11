/**
 * P0-C · 官方内置技能 3/9：场景连续性与切换分析。
 *
 * 输入是 shot-boundary 技能产出的 structure.json；只依据可复核的视觉指纹与时间连续性
 * 做「同址 / 换景」初判。地点、时间、人物无法从画面确认时一律 UNKNOWN，
 * 不把「看起来像同一间屋子」写成事实。
 */

import fs from 'node:fs';
import path from 'node:path';

import { buildScenes } from '../../p0b/scene-structure.ts';
import type { SceneStructure, ShotStructure } from '../../p0b/types.ts';
import type { SkillExecutionContext, SkillManifest, SkillResult } from '../skill-types.ts';
import { manifestBase, readJson, resolveItemWorkDir, result, upstreamOutput, writeJson } from './reverse-skill-common.ts';
import { REVERSE_SHOT_SKILL_ID } from './reverse-shot-boundary.skill.ts';

export const REVERSE_SCENE_SKILL_ID = 'executable:reverse-scene-segmentation';
const VERSION = '1.0.0';

async function handle(ctx: SkillExecutionContext): Promise<SkillResult> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const base = {
    skillId: REVERSE_SCENE_SKILL_ID,
    version: VERSION,
    startedAt,
    inputSummary: { keys: ['structurePath'], sources: [String(ctx.inputs.structurePath || '')] },
  };
  const dirs = resolveItemWorkDir(ctx);
  if (!dirs) {
    return result(manifest, 'FAILED', 'outDir 缺失或越出当前作品目录', {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }
  const upstream = upstreamOutput(ctx, REVERSE_SHOT_SKILL_ID);
  const structurePath = String(ctx.inputs.structurePath || upstream?.structurePath || '');
  if (!structurePath || !fs.existsSync(structurePath)) {
    return result(manifest, 'INSUFFICIENT_EVIDENCE', '缺少上游镜头结构 structure.json，场景分析不得凭空开始', {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }
  const structure = readJson<ShotStructure>(structurePath);
  if (!structure || !Array.isArray(structure.shots) || structure.shots.length === 0) {
    return result(manifest, 'INSUFFICIENT_EVIDENCE', 'structure.json 无法读取或没有镜头，场景分析被阻断', {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
    });
  }

  try {
    const scenes: SceneStructure = buildScenes(structure);
    const sceneDir = path.join(dirs.outDir, 'scene-segmentation');
    fs.mkdirSync(sceneDir, { recursive: true });
    const scenesPath = path.join(sceneDir, 'scenes.json');
    writeJson(scenesPath, scenes);

    // 回填 sceneId；只在技能输出目录内写一份带 sceneId 的结构副本，不覆盖上游 structure.json。
    const structureWithScenes: ShotStructure = {
      ...structure,
      shots: structure.shots.map((s) => {
        const scene = scenes.scenes.find((x) => x.shotIds.includes(s.shotId));
        return { ...s, sceneId: scene?.sceneId ?? null };
      }),
    };
    const mappedPath = path.join(sceneDir, 'structure_with_scenes.json');
    writeJson(mappedPath, structureWithScenes);

    const unknown = scenes.scenes.filter((s) => s.status === 'UNKNOWN').length;
    const review = scenes.scenes.filter((s) => s.status === 'NEEDS_REVIEW').length;
    const summary = {
      scenesPath,
      mappedStructurePath: mappedPath,
      sceneCount: scenes.scenes.length,
      shotCount: structure.shots.length,
      unknownSceneCount: unknown,
      needsReviewSceneCount: review,
      thresholds: scenes.thresholds,
      validation: scenes.validation,
      method: scenes.method,
      // 只输出前 8 个场景的边界证据，完整结果在 scenes.json。
      preview: scenes.scenes.slice(0, 8).map((s) => ({
        sceneId: s.sceneId,
        startSec: s.startSec,
        endSec: s.endSec,
        shotCount: s.shotIds.length,
        status: s.status,
        confidence: s.confidence,
        transitionIn: s.transitionIn,
      })),
    };

    const checks = scenes.validation.checks.filter((c) => !c.pass);
    const status: SkillResult['status'] = checks.length ? 'NEEDS_REVIEW' : 'SUCCEEDED';
    const out = result(
      manifest,
      status,
      checks.length
        ? `场景校验有 ${checks.length} 项未通过：${checks.map((c) => c.id).join('、')}`
        : `已归并 ${scenes.scenes.length} 个场景（${unknown} 个 UNKNOWN，${review} 个 NEEDS_REVIEW）`,
      {
        ...base,
        output: summary,
        evidence: [scenesPath, mappedPath, ...structure.shots.slice(0, 4).flatMap((s) => s.keyframeRels.map((r) => path.join(dirs.itemDir, r)))],
        confidence: checks.length ? 0.55 : 0.75,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - t0,
      },
    );
    writeJson(path.join(dirs.outDir, 'skill-scene-segmentation.json'), { summary, result: out });
    return out;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return result(manifest, 'FAILED', `场景分析执行失败：${message}`, {
      ...base,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
      error: { message, code: 'SCENE_SEGMENTATION_FAILED', attempts: 1 },
    });
  }
}

const manifest = manifestBase({
  skillId: REVERSE_SCENE_SKILL_ID,
  name: '场景划分（连续性 / 切换 / UNKNOWN）',
  version: VERSION,
  responsibility:
    '用镜头级视觉指纹与时间连续性判断同址或换景，建立 shot→scene 层级；无法命名的地点/时间/人物保留 UNKNOWN，不用画面相似冒充事实。',
  domain: 'reverse-analysis',
  capabilities: ['reverse.scene_segmentation', 'reverse.scene_mapping'],
  tags: ['reverse-analysis', 'reverse.scene_segmentation', 'reverse-full-analysis'],
  dependsOn: [REVERSE_SHOT_SKILL_ID],
  inputs: {
    structurePath: { type: 'string', required: false, description: '上游镜头结构路径；缺省读上游输出' },
  },
  outputs: {
    scenesPath: { type: 'string', required: true, description: 'scenes.json 绝对路径' },
    sceneCount: { type: 'number', required: true, description: '场景数' },
    validation: { type: 'object', required: true, description: '场景校验结果' },
  },
  applicableConditions: ['上游镜头结构已成功产出', '需要场景层级而不是单镜头列表'],
  executionMethod: ['读取 structure.json 的镜头视觉指纹', '阈值 0.10 判同址 / 0.22 判需复核', '过短场景向更近一侧归并，两侧都远则保留', '场景首尾差异 >0.30 时按最大跳变拆开', '回填每个镜头的 sceneId'],
  evidenceRequirements: ['上游 structure.json', '场景文件', '镜头关键帧'],
  handler: handle,
  metadata: { official: true, executor: 'visual-signature', deterministic: true },
});

export function reverseSceneSegmentationManifest(): SkillManifest {
  return manifest;
}
