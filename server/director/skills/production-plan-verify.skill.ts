/**
 * P0-B · ProductionPlan 校验技能（可执行，只读）。
 *
 * 这是「反推结果 → 生成计划 → 导演内核」的接入点：
 * - 读取真实落盘的 production_plan.json；
 * - 校验 storyOrder / generationOrder / DAG / 资产 / 验收标准 / 失败影响；
 * - 只读，不生成图片/视频，不修改计划文件。
 */

import fs from 'node:fs';
import path from 'node:path';

import { validateProductionPlan, maxParallelism } from '../../p0b/production-plan.ts';
import type { ProductionPlan } from '../../p0b/types.ts';
import type { SkillExecutionContext, SkillManifest, SkillResult } from '../skill-types.ts';

export const PRODUCTION_PLAN_VERIFY_ID = 'executable:production-plan-verify';
const VERSION = '1.0.0';

function envelope(status: SkillResult['status'], reason: string, extra: Partial<SkillResult> = {}): SkillResult {
  return {
    status,
    skillId: PRODUCTION_PLAN_VERIFY_ID,
    version: VERSION,
    reason,
    inputSummary: { keys: ['planPath'], sources: ['ProductionPlan 落盘文件'] },
    evidence: [],
    confidence: 0,
    humanReview: { required: false, state: 'not_required' },
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 0,
    ...extra,
  };
}

async function handle(ctx: SkillExecutionContext): Promise<SkillResult> {
  const planPath = String(ctx.inputs.planPath || '');
  if (!planPath || !fs.existsSync(planPath)) {
    return envelope('FAILED', `找不到 ProductionPlan：${planPath || '（未提供 planPath）'}`);
  }
  let plan: ProductionPlan;
  try {
    plan = JSON.parse(fs.readFileSync(planPath, 'utf8')) as ProductionPlan;
  } catch (err) {
    return envelope('FAILED', `ProductionPlan 无法解析：${err instanceof Error ? err.message : String(err)}`);
  }

  const validation = validateProductionPlan(plan);
  const labDir = path.dirname(planPath);
  // 帧路径有两种合法基准：计划所在样本目录，或实验室根目录（sampleId/... 前缀）
  const frameRoots = [labDir, path.dirname(labDir)];
  const missingFrames = plan.storyShots.flatMap((s) =>
    s.evidence.frameRels
      .filter((rel) => !frameRoots.some((root) => fs.existsSync(path.join(root, rel))))
      .map((rel) => `${s.generatedShotId}:${rel}`),
  );
  const parallel = maxParallelism(plan);

  const checks = [
    ...validation.checks,
    {
      id: 'evidence_files_exist',
      pass: missingFrames.length === 0,
      detail: missingFrames.length ? `关键帧缺失：${missingFrames.slice(0, 5).join('、')}` : '所有引用的关键帧都真实存在',
    },
    {
      id: 'parallel_width',
      pass: parallel > 1,
      detail: `最大并行宽度 ${parallel}（>1 说明不是把所有镜头串成一条线）`,
    },
  ];

  const failed = checks.filter((c) => !c.pass);
  const critical = validation.cycles.length > 0 || validation.missingAssets.length > 0 || validation.missingInputs.length > 0;
  const status: SkillResult['status'] = critical ? 'FAILED' : failed.length ? 'NEEDS_REVIEW' : 'SUCCEEDED';

  const report = {
    planId: plan.planId,
    sampleId: plan.sampleId,
    pass: validation.pass && failed.length === 0,
    checks,
    cycles: validation.cycles,
    missingAssets: validation.missingAssets,
    missingInputs: validation.missingInputs,
    storyOrder: plan.storyOrder,
    generationOrder: plan.generationOrder,
    metrics: { ...plan.metrics, maxParallelWidth: parallel },
    gaps: plan.gaps,
  };

  return {
    status,
    skillId: PRODUCTION_PLAN_VERIFY_ID,
    version: VERSION,
    reason: status === 'SUCCEEDED' ? '生成计划结构完整，可进入调度' : `计划存在 ${failed.length} 项未通过：${failed.map((f) => f.id).join('、')}`,
    inputSummary: { keys: ['planPath', 'activeRoot'], sources: ['ProductionPlan 文件', '导演上下文'] },
    output: report,
    evidence: [planPath, ...plan.storyShots.slice(0, 3).flatMap((s) => s.evidence.frameRels)],
    confidence: status === 'SUCCEEDED' ? 0.85 : 0.4,
    humanReview: status === 'SUCCEEDED' ? { required: false, state: 'not_required' } : { required: true, state: 'pending', note: '计划未通过自动校验，需要人工确认' },
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 0,
  };
}

export function productionPlanVerifyManifest(): SkillManifest {
  return {
    skillId: PRODUCTION_PLAN_VERIFY_ID,
    name: '生成计划校验（storyOrder / generationOrder / DAG）',
    version: VERSION,
    zone: 'executable',
    responsibility: '只读校验 ProductionPlan 的叙事顺序、生产顺序、依赖 DAG、资产完整性与验收标准，不生成任何素材。',
    tags: ['production_plan', 'plan_verify', 'p0b'],
    inputs: {
      planPath: { type: 'string', required: true, description: 'production_plan.json 绝对路径' },
    },
    outputs: {
      report: { type: 'object', required: true, description: '计划校验报告' },
    },
    dependsOn: [],
    status: 'active',
    source: { kind: 'builtin', ref: 'server/director/skills/production-plan-verify.skill.ts' },
    handler: handle,
  };
}
