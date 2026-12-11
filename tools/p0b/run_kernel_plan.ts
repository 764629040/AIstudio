/**
 * P0-B · DirectorKernel 真实消费证据：
 *   把 production_plan.json 作为任务输入交给 kernel.runTask → dispatcher → production-plan-verify。
 *
 * 同时做两个失败探针（证明失败影响可识别，不是只看成功路径）：
 *   - 循环依赖计划 → 必须 FAILED 并列出环；
 *   - 缺人物资产计划 → 必须 FAILED 并列出缺失资产。
 */
import fs from 'node:fs';
import path from 'node:path';

import { runTask, type WorkContext } from '../../server/director/kernel.ts';
import type { ProductionPlan } from '../../server/p0b/types.ts';
import { validateProductionPlan } from '../../server/p0b/production-plan.ts';

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function runOne(ctx: WorkContext, planPath: string, taskType: string, intent: string) {
  const task = {
    taskId: `p0b_${ctx.auditKey}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    itemId: ctx.auditKey,
    taskType,
    intent,
    constraints: ['production_plan', 'plan_verify'],
    inputs: { activeRoot: ctx.activeRoot, planPath },
  };
  const out = await runTask(ctx, task);
  return {
    taskId: task.taskId,
    finalStatus: out.finalStatus,
    plan: out.plan.rationale,
    steps: out.steps.map((s) => ({
      skillId: s.skillId,
      status: s.result.status,
      reason: s.result.reason,
      selection: s.selectionReason,
      evidence: s.result.evidence.slice(0, 5),
    })),
    blockedReasons: out.blockedReasons,
    output: out.outputs,
  };
}

async function main() {
  const sampleDir = path.resolve(arg('sample') || '');
  const sampleId = path.basename(sampleDir);
  const activeRoot = path.dirname(sampleDir); // .p0b_lab 根，内核审计写到它下面的 _director_audit
  const planPath = path.join(sampleDir, 'production_plan.json');
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8')) as ProductionPlan;

  const ctx: WorkContext = {
    mode: 'reverse',
    activeRoot,
    subject: { kind: 'reverseItem', id: `P0B_${sampleId}` },
    auditKey: `P0B_${sampleId}`,
    objective: '验证 ProductionPlan 能否被 DirectorKernel 读取、调度并识别失败',
  };

  const success = await runOne(ctx, planPath, 'production_plan', '校验真实生成计划');

  // 失败探针 1：循环依赖
  const cyclic: ProductionPlan = JSON.parse(JSON.stringify(plan));
  const t1 = cyclic.generationTasks[0];
  const t2 = cyclic.generationTasks[1];
  t1.dependsOn = [...new Set([...t1.dependsOn, t2.taskId])];
  t2.dependsOn = [...new Set([...t2.dependsOn, t1.taskId])];
  cyclic.validation = validateProductionPlan(cyclic);
  const cyclicPath = path.join(sampleDir, 'production_plan_cycle_probe.json');
  fs.writeFileSync(cyclicPath, JSON.stringify(cyclic, null, 2), 'utf8');
  const cycleRun = await runOne(ctx, cyclicPath, 'production_plan', '循环依赖探针');

  // 失败探针 2：缺人物资产
  const missing: ProductionPlan = JSON.parse(JSON.stringify(plan));
  missing.assets = missing.assets.filter((a) => a.kind !== 'character_ref');
  for (const t of missing.generationTasks) t.dependsOn = t.dependsOn.filter((d) => !d.startsWith('A_C'));
  missing.validation = validateProductionPlan(missing);
  const missingPath = path.join(sampleDir, 'production_plan_missing_asset_probe.json');
  fs.writeFileSync(missingPath, JSON.stringify(missing, null, 2), 'utf8');
  const missingRun = await runOne(ctx, missingPath, 'production_plan', '缺人物资产探针');

  const auditPath = path.join(activeRoot, '.director_reverse_lab', '_director_audit', `P0B_${sampleId}`);
  const report = {
    sampleId,
    activeRoot,
    success,
    cycleProbe: cycleRun,
    missingAssetProbe: missingRun,
    auditDir: auditPath,
    generatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(sampleDir, 'kernel_run.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(
    JSON.stringify(
      {
        successStatus: success.finalStatus,
        successSteps: success.steps,
        cycleStatus: cycleRun.finalStatus,
        cycleReasons: cycleRun.steps.map((s) => s.reason),
        missingStatus: missingRun.finalStatus,
        missingReasons: missingRun.steps.map((s) => s.reason),
        auditDir: auditPath,
      },
      null,
      2,
    ),
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
