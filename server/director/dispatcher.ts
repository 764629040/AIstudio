/**
 * AI 导演 · 调度器（阶段 A.3）。
 *
 * 调度链路：
 *  1. 理解任务（taskType/intent/constraints/inputs）。
 *  2. 基于清单声明的 tags 与依赖做能力匹配（不是正文正则撞库、不是固定拼提示词）。
 *  3. 拓扑解析依赖关系。
 *  4. 按序执行：注入上游成功输出；逐步骤依据中间结果决定继续/跳过/重规划。
 *  5. 审计全程落盘；作品上下文隔离。
 *
 * 状态传播规则：
 * - SUCCEEDED：输出进入上游池，供后续技能引用。
 * - NEEDS_REVIEW / INSUFFICIENT_EVIDENCE：下游依赖该技能的步骤阻塞，不得当作结论依据。
 * - FAILED / NOT_FOUND / NOT_IMPLEMENTED：下游依赖阻塞；记录原因。
 */

import { buildRegistry, type SkillRegistry } from './skill-registry.ts';
import { invokeSkill } from './skill-runtime.ts';
import { DirectorAuditStore } from './skill-audit.ts';
import type {
  AuditStepRecord,
  DirectorPlan,
  DirectorTask,
  PlanStep,
  SkillManifest,
  SkillResult,
} from './skill-types.ts';

export interface ReplanDecision {
  /** 追加的步骤。 */
  add: PlanStep[];
  /** 跳过（不执行）的技能 skillId。 */
  skip: string[];
  note?: string;
}

export interface DirectorRunOutput {
  task: DirectorTask;
  plan: DirectorPlan;
  finalStatus: 'COMPLETED' | 'BLOCKED' | 'FAILED' | 'REVIEW_REQUIRED';
  outputs: Record<string, unknown>;
  steps: AuditStepRecord[];
  replanCount: number;
  blockedReasons: string[];
}

/** 任务所需能力标签（由调用方在 constraints 中声明；调度器按清单 tags 覆盖匹配）。 */
function requiredTags(task: DirectorTask): string[] {
  return [task.taskType, ...task.constraints].map((t) => t.toLowerCase());
}

/** 拓扑排序：按 dependsOn 解析执行顺序。 */
function topoSort(manifests: SkillManifest[], selected: Set<string>): SkillManifest[] {
  const byId = new Map(manifests.map((m) => [m.skillId, m]));
  const visited = new Set<string>();
  const order: SkillManifest[] = [];
  const visit = (id: string, stack: string[]): void => {
    if (visited.has(id)) return;
    if (stack.includes(id)) throw new Error(`技能依赖成环：${[...stack, id].join(' -> ')}`);
    const m = byId.get(id);
    if (!m) return;
    for (const dep of m.dependsOn) visit(dep, [...stack, id]);
    // consumes 只保证「已选中时先读后写」，不把下游绑死在上游失败上。
    for (const dep of m.consumes || []) {
      if (selected.has(dep)) visit(dep, [...stack, id]);
    }
    visited.add(id);
    order.push(m);
  };
  for (const id of selected) visit(id, []);
  return order;
}

/** 初始规划：能力匹配 + 依赖展开（依赖技能按拓扑顺序真正进入执行序列）。 */
export function planTask(registry: SkillRegistry, task: DirectorTask): DirectorPlan {
  const wanted = new Set(requiredTags(task));
  const manifests = registry.list((m) => m.status !== 'disabled' && m.enabled !== false);
  const hits = manifests.filter((m) => m.tags.some((t) => wanted.has(t.toLowerCase())));

  const selected = new Set<string>(hits.map((h) => h.skillId));
  // 展开依赖
  let grew = true;
  while (grew) {
    grew = false;
    for (const id of [...selected]) {
      const m = registry.get(id);
      if (!m) continue;
      for (const dep of m.dependsOn) {
        if (!selected.has(dep)) {
          selected.add(dep);
          grew = true;
        }
      }
    }
  }

  // 依赖展开出来的技能必须真正执行，否则「dependsOn」只是清单上的装饰。
  // 顺序由 dependsOn 拓扑决定，命中技能与依赖技能各自保留可解释的选择理由。
  const ordered = topoSort(manifests, selected);
  const hitIds = new Set(hits.map((h) => h.skillId));
  const steps: PlanStep[] = ordered.map((m) => {
    if (hitIds.has(m.skillId)) {
      return {
        skillId: m.skillId,
        reason: `任务能力标签命中：${m.tags.join('、')}`,
        dependsOn: m.dependsOn,
      };
    }
    return {
      skillId: m.skillId,
      reason: `依赖展开：被 ${[...selected].filter((id) => registry.get(id)?.dependsOn.includes(m.skillId)).join('、')} 依赖`,
      dependsOn: m.dependsOn,
    };
  });

  return {
    rationale:
      `任务类型「${task.taskType}」，意图：${task.intent}；` +
      `按清单声明标签匹配 ${hits.length} 项技能，依赖展开 ${steps.length - hits.length} 项，共 ${steps.length} 项。`,
    steps,
  };
}

export interface RunOptions {
  /** 重规划钩子：每步完成后依据中间结果决定追加/跳过。 */
  onStepComplete?: (
    result: SkillResult,
    state: { outputs: Record<string, unknown>; blocked: string[] },
  ) => ReplanDecision;
  registry?: SkillRegistry;
}

/**
 * 执行导演任务。审计写入作品专属目录；不向其他作品上下文回传剧情内容。
 */
export async function runDirectorTask(task: DirectorTask, opts: RunOptions = {}): Promise<DirectorRunOutput> {
  const activeRoot = String(task.inputs.activeRoot ?? '');
  const registry = opts.registry ?? buildRegistry(activeRoot);
  const audit = activeRoot
    ? new DirectorAuditStore(activeRoot, task.itemId, task.taskId)
    : undefined;

  audit?.recordTaskMeta({
    taskId: task.taskId,
    itemId: task.itemId,
    taskType: task.taskType,
    intent: task.intent,
    constraints: task.constraints,
    startedAt: new Date().toISOString(),
  });

  const plan = planTask(registry, task);
  const outputs: Record<string, unknown> = {};
  const steps: AuditStepRecord[] = [];
  const blocked = new Set<string>();
  const blockedReasons: string[] = [];
  let replanCount = 0;

  const pending = [...plan.steps];
  const plannedIds = new Set(plan.steps.map((s) => s.skillId));

  while (pending.length > 0) {
    const step = pending.shift();
    if (!step) break;
    if (plannedIds.has(step.skillId) === false) plannedIds.add(step.skillId);

    // 被重规划/前置阻塞直接跳过（不进入处理器）
    if (blocked.has(step.skillId)) {
      blockedReasons.push(`${step.skillId} 已被阻塞，跳过执行`);
      continue;
    }

    // 前置依赖阻塞检查
    const blockedBy = step.dependsOn.filter((d) => blocked.has(d));
    if (blockedBy.length > 0) {
      blocked.add(step.skillId);
      blockedReasons.push(`${step.skillId} 被依赖 ${blockedBy.join(', ')} 的阻塞状态连带阻塞`);
      continue;
    }

    const manifest = registry.get(step.skillId);
    const result = await invokeSkill(manifest, task.inputs, {
      task,
      upstream: { ...outputs },
      audit,
    });
    steps.push({
      taskId: task.taskId,
      itemId: task.itemId,
      stepSeq: steps.length + 1,
      skillId: step.skillId,
      version: manifest?.version ?? '0.0.0',
      selectionReason: step.reason,
      inputSummary: { keys: [], sources: [] },
      result,
    });

    if (result.status === 'SUCCEEDED') {
      outputs[step.skillId] = result.output;
    } else if (result.status === 'NEEDS_REVIEW') {
      blocked.add(step.skillId);
      blockedReasons.push(`${step.skillId} 结果待人工确认，下游阻塞`);
    } else if (result.status === 'INSUFFICIENT_EVIDENCE') {
      blocked.add(step.skillId);
      blockedReasons.push(`${step.skillId} 证据不足，下游阻塞`);
    } else {
      blocked.add(step.skillId);
      blockedReasons.push(`${step.skillId} 执行未成功（${result.status}）：${result.reason}`);
    }

    // 重规划：中间结果影响后续调度
    const decision = opts.onStepComplete
      ? opts.onStepComplete(result, { outputs: { ...outputs }, blocked: [...blocked] })
      : undefined;
    if (decision) {
      replanCount += 1;
      for (const skip of decision.skip) {
        if (!blocked.has(skip)) {
          blocked.add(skip);
          blockedReasons.push(`重规划跳过 ${skip}：${decision.note ?? ''}`);
        }
      }
      for (const add of decision.add) pending.push(add);
    }
  }

  let finalStatus: DirectorRunOutput['finalStatus'] = 'COMPLETED';
  if (steps.some((s) => s.result.status === 'NEEDS_REVIEW')) finalStatus = 'REVIEW_REQUIRED';
  else if (steps.some((s) => s.result.status === 'FAILED')) finalStatus = 'FAILED';
  else if (blocked.size > 0) finalStatus = 'BLOCKED';

  audit?.finalize(
    finalStatus === 'COMPLETED'
      ? 'COMPLETED'
      : finalStatus === 'REVIEW_REQUIRED'
        ? 'REVIEW_REQUIRED'
        : finalStatus === 'FAILED'
          ? 'FAILED'
          : 'BLOCKED',
  );

  return {
    task,
    plan,
    finalStatus,
    outputs,
    steps,
    replanCount,
    blockedReasons,
  };
}
