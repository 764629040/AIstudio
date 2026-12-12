/**
 * AI 导演 · 纯图执行引擎（Dispatcher · V2 阶段 A1 改造）。
 *
 * 职责边界：
 * - Dispatcher 是纯 DAG 图执行器，不承担用户意图理解或业务重规划策略；
 * - 支持直接接收 DirectorKernel 生成的最小执行计划（opts.plan）；
 * - 完整保留历史 planTask(registry, task) 兼容路径（保护 P0-C 默认 8 步链与局部导演）；
 * - 强制执行：拓扑排序、环检测、依赖阻塞传播、安全插入/替换/跳过、
 *   已成功步骤防重复执行、有限重试（<=2）、重规划硬上限（maxReplanCount <= 5）；
 * - 统一把 selectionReason / stepSeq / replannedFrom / planRationale / replans 落盘审计。
 */

import { buildRegistry, type SkillRegistry } from './skill-registry.ts';
import { invokeSkill, summarizeInputs } from './skill-runtime.ts';
import { DirectorAuditStore } from './skill-audit.ts';
import type {
  AuditStepRecord,
  DirectorPlan,
  DirectorTask,
  PlanStep,
  ReplanRecord,
  SkillManifest,
  SkillResult,
  SkippedPlanStep,
} from './skill-types.ts';

/** 重规划硬上限：任何调用方都不得突破 5 次。 */
export const MAX_REPLAN_COUNT = 5;

/** 单步骤有限重试硬上限（不含首次执行）。 */
export const MAX_STEP_RETRIES = 2;

export interface ReplanReplacement {
  /** 被替换的技能 ID（可以是刚失败/证据不足的当前步，或队列中待执行的步骤）。 */
  targetSkillId: string;
  /** 用于降级/替代的新步骤。 */
  replacement: PlanStep;
}

export interface ReplanDecision {
  /** 追加的新步骤（将重新校验依赖并拓扑排序）。 */
  add?: PlanStep[];
  /** 跳过的技能 ID。 */
  skip?: string[];
  /** 用替代步骤替换失败/受阻步骤，并同步改写下游待执行步骤的 dependsOn。 */
  replace?: ReplanReplacement[];
  /** 对刚执行失败的当前步骤发起一次有限重试。 */
  retryCurrent?: boolean;
  /** 立即终止所有剩余待执行步骤。 */
  terminate?: boolean;
  /** 重规划动作分类（用于审计）。 */
  action?: ReplanRecord['action'];
  /** 重规划决策理由。 */
  note?: string;
}

export interface DispatcherStepState {
  outputs: Record<string, unknown>;
  blocked: string[];
  succeededSkillIds: string[];
  pendingSteps: PlanStep[];
  currentStep: PlanStep;
  stepSeq: number;
  attemptCount: number;
  replanCount: number;
  maxReplanCount: number;
  registry: SkillRegistry;
}

export interface DirectorRunOutput {
  task: DirectorTask;
  plan: DirectorPlan;
  finalStatus: 'COMPLETED' | 'BLOCKED' | 'FAILED' | 'REVIEW_REQUIRED';
  outputs: Record<string, unknown>;
  steps: AuditStepRecord[];
  replanCount: number;
  replanHistory: ReplanRecord[];
  skippedSteps: SkippedPlanStep[];
  blockedReasons: string[];
  auditFilePath?: string;
}

export interface RunOptions {
  /** Kernel 生成的显式最小执行计划；缺省时回退到兼容 planTask(registry, task)。 */
  plan?: DirectorPlan;
  /** 预填充的只读上游输出（例如规划阶段剔除的 FRESH 缓存工件输出）。 */
  initialOutputs?: Record<string, unknown>;
  /** 重规划上限（自动钳位到 0..5，绝不超过 MAX_REPLAN_COUNT）。 */
  maxReplanCount?: number;
  /** 单步重试上限（自动钳位到 0..2，绝不超过 MAX_STEP_RETRIES）。 */
  maxRetriesPerStep?: number;
  /** 重规划钩子：每步完成后依据中间结果由 Kernel 决定继续/重试/替换/跳过/追加/终止。 */
  onStepComplete?: (
    result: SkillResult,
    state: DispatcherStepState,
  ) => ReplanDecision | undefined;
  registry?: SkillRegistry;
}

/** 任务所需能力标签（兼容路径用）。 */
function requiredTags(task: DirectorTask): string[] {
  return [task.taskType, ...task.constraints].map((t) => t.toLowerCase());
}

/** 拓扑排序（兼容路径：针对 Manifest 集合按 dependsOn/consumes 排序与环检测）。 */
function topoSortManifests(manifests: SkillManifest[], selected: Set<string>): SkillManifest[] {
  const byId = new Map(manifests.map((m) => [m.skillId, m]));
  const state = new Map<string, 'visiting' | 'visited'>();
  const order: SkillManifest[] = [];
  const visit = (id: string, stack: string[]): void => {
    const st = state.get(id);
    if (st === 'visited') return;
    if (st === 'visiting') throw new Error(`技能依赖成环：${[...stack, id].join(' -> ')}`);
    const m = byId.get(id);
    if (!m) return;
    state.set(id, 'visiting');
    for (const dep of m.dependsOn) visit(dep, [...stack, id]);
    for (const dep of m.consumes || []) {
      if (selected.has(dep)) visit(dep, [...stack, id]);
    }
    state.set(id, 'visited');
    order.push(m);
  };
  for (const id of selected) visit(id, []);
  return order;
}

/**
 * 纯图拓扑排序与环检测（针对 PlanStep 列表）。
 * 既用于初始计划校验，也用于每次重规划（add/replace）后的重排，确保：
 * - 不出现依赖环；
 * - 前置依赖一定先于下游执行；
 * - 同一 skillId 不在队列中重复出现。
 */
export function sortPlanSteps(steps: PlanStep[]): PlanStep[] {
  const deduped: PlanStep[] = [];
  const byId = new Map<string, PlanStep>();
  for (const s of steps) {
    if (!byId.has(s.skillId)) {
      byId.set(s.skillId, s);
      deduped.push(s);
    }
  }

  const visitState = new Map<string, 'visiting' | 'visited'>();
  const ordered: PlanStep[] = [];

  const visit = (id: string, stack: string[]): void => {
    const st = visitState.get(id);
    if (st === 'visited') return;
    if (st === 'visiting') {
      throw new Error(`执行计划依赖成环：${[...stack, id].join(' -> ')}`);
    }
    const step = byId.get(id);
    if (!step) return;
    visitState.set(id, 'visiting');
    for (const dep of step.dependsOn) {
      if (byId.has(dep)) visit(dep, [...stack, id]);
    }
    for (const softDep of step.consumes ?? []) {
      if (byId.has(softDep)) visit(softDep, [...stack, id]);
    }
    visitState.set(id, 'visited');
    ordered.push(step);
  };

  for (const s of deduped) {
    visit(s.skillId, []);
  }
  return ordered;
}

/**
 * 历史兼容入口：基于任务标签与清单 dependsOn 生成初始计划。
 * P0-C 默认 8 步链、局部导演与历史测试继续通过此路径保持 100% 兼容。
 */
export function planTask(registry: SkillRegistry, task: DirectorTask): DirectorPlan {
  const wanted = new Set(requiredTags(task));
  const manifests = registry.list((m) => m.status !== 'disabled' && m.enabled !== false);
  const hits = manifests.filter((m) => m.tags.some((t) => wanted.has(t.toLowerCase())));

  const selected = new Set<string>(hits.map((h) => h.skillId));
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

  const ordered = topoSortManifests(manifests, selected);
  const hitIds = new Set(hits.map((h) => h.skillId));
  const steps: PlanStep[] = ordered.map((m) => {
    if (hitIds.has(m.skillId)) {
      return {
        skillId: m.skillId,
        reason: `任务能力标签命中：${m.tags.join('、')}`,
        dependsOn: [...m.dependsOn],
        ...(m.consumes?.length ? { consumes: [...m.consumes] } : {}),
      };
    }
    return {
      skillId: m.skillId,
      reason: `依赖展开：被 ${[...selected].filter((id) => registry.get(id)?.dependsOn.includes(m.skillId)).join('、')} 依赖`,
      dependsOn: [...m.dependsOn],
      ...(m.consumes?.length ? { consumes: [...m.consumes] } : {}),
    };
  });

  return {
    rationale:
      `任务类型「${task.taskType}」，意图：${task.intent}；` +
      `按清单声明标签匹配 ${hits.length} 项技能，依赖展开 ${steps.length - hits.length} 项，共 ${steps.length} 项。`,
    steps,
  };
}

function hasDecisionEffect(decision: ReplanDecision | undefined): decision is ReplanDecision {
  if (!decision) return false;
  return Boolean(
    decision.retryCurrent ||
    decision.terminate ||
    (decision.add && decision.add.length > 0) ||
    (decision.skip && decision.skip.length > 0) ||
    (decision.replace && decision.replace.length > 0),
  );
}

function inferReplanAction(decision: ReplanDecision, triggerStatus: SkillResult['status']): ReplanRecord['action'] {
  if (decision.action) return decision.action;
  if (decision.retryCurrent) return 'RETRY';
  if (decision.replace && decision.replace.length > 0) return 'REPLACE_FALLBACK';
  if (decision.terminate) return 'TERMINATE';
  if (decision.add && decision.add.length > 0) return 'ADD_STEPS';
  if (triggerStatus === 'NEEDS_REVIEW') return 'BLOCK_FOR_REVIEW';
  return 'SKIP_DOWNSTREAM';
}

/**
 * 执行导演任务（纯图执行器）。
 * 审计写入作品专属目录；绝不跨作品共享可变状态。
 */
export async function runDirectorTask(task: DirectorTask, opts: RunOptions = {}): Promise<DirectorRunOutput> {
  const activeRoot = String(task.inputs.activeRoot ?? '');
  const registry = opts.registry ?? buildRegistry(activeRoot);
  const audit = activeRoot
    ? new DirectorAuditStore(activeRoot, task.itemId, task.taskId)
    : undefined;

  const effectiveMaxReplan = Math.min(
    Math.max(0, opts.maxReplanCount ?? MAX_REPLAN_COUNT),
    MAX_REPLAN_COUNT,
  );
  const effectiveMaxRetries = Math.min(
    Math.max(0, opts.maxRetriesPerStep ?? MAX_STEP_RETRIES),
    MAX_STEP_RETRIES,
  );

  const rawPlan = opts.plan ?? planTask(registry, task);
  const sortedInitialSteps = sortPlanSteps(rawPlan.steps);
  const plan: DirectorPlan = {
    ...rawPlan,
    steps: sortedInitialSteps,
    skippedSteps: rawPlan.skippedSteps ? [...rawPlan.skippedSteps] : [],
  };

  audit?.recordTaskMeta({
    taskId: task.taskId,
    itemId: task.itemId,
    taskType: task.taskType,
    intent: task.intent,
    constraints: task.constraints,
    startedAt: new Date().toISOString(),
    planRationale: plan.rationale,
    initialPlanSkillIds: plan.steps.map((s) => s.skillId),
    skippedSteps: plan.skippedSteps,
    replanCount: 0,
  });

  const outputs: Record<string, unknown> = { ...(opts.initialOutputs ?? {}) };
  const steps: AuditStepRecord[] = [];
  const replanHistory: ReplanRecord[] = [];
  const skippedSteps: SkippedPlanStep[] = [...(plan.skippedSteps ?? [])];
  const blocked = new Set<string>();
  const blockedReasons: string[] = [];
  const succeeded = new Set<string>(Object.keys(opts.initialOutputs ?? {}));
  const attemptsBySkill = new Map<string, number>();
  // 记录通过重规划降级替代的映射：原 skillId -> 替代 skillId
  const replacedBy = new Map<string, string>();
  // 记录每个逻辑技能的最终状态（避免已被重试/降级修复的历史失败污染 finalStatus）
  const latestStatusBySkill = new Map<string, SkillResult['status']>();
  let replanCount = 0;

  // 规划阶段已确认因证据缺失/条件不满足被阻断的技能，预先加入阻塞集合并保留审计理由
  for (const sk of skippedSteps) {
    if (sk.status === 'BLOCKED') {
      blocked.add(sk.skillId);
      blockedReasons.push(`${sk.skillId} 规划阶段已阻断：${sk.reason}`);
    }
  }

  let pending: PlanStep[] = sortedInitialSteps.map((s) => ({
    ...s,
    dependsOn: [...s.dependsOn],
    ...(s.consumes ? { consumes: [...s.consumes] } : {}),
  }));

  while (pending.length > 0) {
    const step = pending.shift();
    if (!step) break;

    // 防止已成功步骤被无意义重复执行
    if (succeeded.has(step.skillId)) {
      skippedSteps.push({
        skillId: step.skillId,
        status: 'SKIPPED',
        reason: '该技能在本任务中已执行成功，防止重复执行',
        artifactStatus: 'FRESH',
      });
      continue;
    }

    // 已被重规划/前置阻塞跳过
    if (blocked.has(step.skillId)) {
      blockedReasons.push(`${step.skillId} 已被阻塞，跳过执行`);
      continue;
    }

    // 前置依赖阻塞传播
    const blockedBy = step.dependsOn.filter((d) => blocked.has(d));
    if (blockedBy.length > 0) {
      blocked.add(step.skillId);
      const reason = `${step.skillId} 被依赖 ${blockedBy.join(', ')} 的阻塞状态连带阻塞`;
      blockedReasons.push(reason);
      skippedSteps.push({
        skillId: step.skillId,
        status: 'BLOCKED',
        reason,
      });
      continue;
    }

    const attempt = (attemptsBySkill.get(step.skillId) ?? 0) + 1;
    attemptsBySkill.set(step.skillId, attempt);

    const stepSeq = steps.length + 1;
    const manifest = registry.get(step.skillId);
    const effectiveInputs: Record<string, unknown> = step.stepInputs
      ? { ...task.inputs, ...step.stepInputs }
      : task.inputs;

    const result = await invokeSkill(manifest, effectiveInputs, {
      task,
      upstream: { ...outputs },
      audit,
      selectionReason: step.reason,
      stepSeq,
      replannedFrom: step.replannedFrom,
      deferAuditToDispatcher: true,
    });

    const auditEntry: AuditStepRecord = {
      taskId: task.taskId,
      itemId: task.itemId,
      stepSeq,
      skillId: step.skillId,
      version: manifest?.version ?? '0.0.0',
      selectionReason: step.reason,
      inputSummary: summarizeInputs(effectiveInputs),
      result,
      ...(step.replannedFrom !== undefined ? { replannedFrom: step.replannedFrom } : {}),
    };
    steps.push(auditEntry);
    audit?.recordStep(auditEntry);
    latestStatusBySkill.set(step.skillId, result.status);

    if (result.status === 'SUCCEEDED') {
      outputs[step.skillId] = result.output;
      succeeded.add(step.skillId);
      // 若本步骤是降级替代步骤，把输出同步映射给被替代的逻辑上游键，供下游无缝读取
      if (step.replacesSkillId) {
        outputs[step.replacesSkillId] = result.output;
        blocked.delete(step.replacesSkillId);
      }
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

    // 回调 Kernel 重规划决策
    const decision = opts.onStepComplete
      ? opts.onStepComplete(result, {
          outputs: { ...outputs },
          blocked: [...blocked],
          succeededSkillIds: [...succeeded],
          pendingSteps: pending.map((p) => ({ ...p, dependsOn: [...p.dependsOn] })),
          currentStep: step,
          stepSeq,
          attemptCount: attempt,
          replanCount,
          maxReplanCount: effectiveMaxReplan,
          registry,
        })
      : undefined;

    if (!hasDecisionEffect(decision)) continue;

    // 强制重规划次数上限（绝不超过 5）
    if (replanCount >= effectiveMaxReplan) {
      const capMsg = `重规划次数已达上限（${effectiveMaxReplan}），拒绝继续重规划并停止扩展（触发步 #${stepSeq} ${step.skillId}）`;
      blockedReasons.push(capMsg);
      const capRecord: ReplanRecord = {
        replanSeq: replanCount + 1,
        triggeredByStepSeq: stepSeq,
        triggeredBySkillId: step.skillId,
        triggerStatus: result.status,
        reason: capMsg,
        action: 'TERMINATE',
        originalPlanSkillIds: pending.map((p) => p.skillId),
        newPlanSkillIds: [],
        addedSkillIds: [],
        replacedSkillIds: [],
        skippedSkillIds: pending.map((p) => p.skillId),
        at: new Date().toISOString(),
      };
      // 不突破上限计数，直接清空剩余队列防止死循环
      for (const rem of pending) blocked.add(rem.skillId);
      pending = [];
      audit?.recordReplan?.(capRecord);
      break;
    }

    const originalPendingIds = pending.map((p) => p.skillId);
    const addedSkillIds: string[] = [];
    const replacedSkillIds: Array<{ from: string; to: string }> = [];
    const skippedSkillIds: string[] = [];
    let nextPending = pending.map((p) => ({
      ...p,
      dependsOn: [...p.dependsOn],
      ...(p.consumes ? { consumes: [...p.consumes] } : {}),
    }));

    // 1. 立即终止
    if (decision.terminate) {
      for (const rem of nextPending) {
        blocked.add(rem.skillId);
        skippedSkillIds.push(rem.skillId);
      }
      nextPending = [];
    }

    // 2. 有限重试当前失败步骤
    if (decision.retryCurrent && result.status !== 'SUCCEEDED') {
      if (attempt <= effectiveMaxRetries) {
        blocked.delete(step.skillId);
        const retryStep: PlanStep = {
          ...step,
          reason: `${step.reason}（第 ${attempt} 次重试：${decision.note ?? '瞬态失败重试'}）`,
          replannedFrom: stepSeq,
        };
        nextPending.unshift(retryStep);
        addedSkillIds.push(step.skillId);
      } else {
        blockedReasons.push(`${step.skillId} 重试已达上限（${effectiveMaxRetries} 次），不再重试`);
      }
    }

    // 3. 安全跳过
    for (const skipId of decision.skip ?? []) {
      if (!blocked.has(skipId)) {
        blocked.add(skipId);
        blockedReasons.push(`重规划跳过 ${skipId}：${decision.note ?? ''}`);
      }
      skippedSkillIds.push(skipId);
      skippedSteps.push({
        skillId: skipId,
        status: 'SKIPPED',
        reason: `重规划跳过：${decision.note ?? '中间结果触发跳过'}`,
      });
      nextPending = nextPending.filter((p) => p.skillId !== skipId);
    }

    // 4. 安全降级/替换（改写下游 dependsOn 并解除旧步骤对新链的误阻塞）
    for (const rep of decision.replace ?? []) {
      const { targetSkillId, replacement } = rep;
      if (succeeded.has(replacement.skillId)) {
        skippedSteps.push({
          skillId: replacement.skillId,
          status: 'SKIPPED',
          reason: `替代技能 ${replacement.skillId} 已成功执行，跳过重复入队`,
        });
        continue;
      }
      replacedBy.set(targetSkillId, replacement.skillId);
      // 清除旧步骤对后续待执行步骤的阻塞，并把下游 dependsOn 指向替代技能
      blocked.delete(targetSkillId);
      nextPending = nextPending.filter((p) => p.skillId !== targetSkillId && p.skillId !== replacement.skillId);
      for (const rem of nextPending) {
        rem.dependsOn = rem.dependsOn.map((d) => (d === targetSkillId ? replacement.skillId : d));
      }
      const repStep: PlanStep = {
        ...replacement,
        dependsOn: replacement.dependsOn.filter((d) => d !== targetSkillId),
        replannedFrom: stepSeq,
        replacesSkillId: targetSkillId,
      };
      nextPending.push(repStep);
      replacedSkillIds.push({ from: targetSkillId, to: replacement.skillId });
      addedSkillIds.push(replacement.skillId);
    }

    // 5. 安全追加步骤（过滤已成功步骤与重复步骤）
    for (const addStep of decision.add ?? []) {
      if (succeeded.has(addStep.skillId)) {
        skippedSteps.push({
          skillId: addStep.skillId,
          status: 'SKIPPED',
          reason: `重规划追加步骤 ${addStep.skillId} 已执行成功，防止重复执行`,
        });
        continue;
      }
      if (nextPending.some((p) => p.skillId === addStep.skillId)) continue;
      nextPending.push({
        ...addStep,
        dependsOn: [...addStep.dependsOn],
        replannedFrom: addStep.replannedFrom ?? stepSeq,
      });
      addedSkillIds.push(addStep.skillId);
    }

    // 6. 重规划后必须重新执行拓扑排序与环检测（绝不盲目追加到队列尾部）
    try {
      pending = sortPlanSteps(nextPending);
    } catch (err) {
      const cycleMsg = err instanceof Error ? err.message : '重规划引入依赖环';
      blockedReasons.push(`重规划被拒（${cycleMsg}）`);
      for (const rem of pending) blocked.add(rem.skillId);
      for (const rem of nextPending) blocked.add(rem.skillId);
      pending = [];
      replanCount += 1;
      const failReplan: ReplanRecord = {
        replanSeq: replanCount,
        triggeredByStepSeq: stepSeq,
        triggeredBySkillId: step.skillId,
        triggerStatus: result.status,
        reason: `重规划拒绝：${cycleMsg}`,
        action: 'TERMINATE',
        originalPlanSkillIds: originalPendingIds,
        newPlanSkillIds: [],
        addedSkillIds,
        replacedSkillIds,
        skippedSkillIds: originalPendingIds,
        at: new Date().toISOString(),
      };
      replanHistory.push(failReplan);
      audit?.recordReplan?.(failReplan);
      break;
    }

    replanCount += 1;
    const record: ReplanRecord = {
      replanSeq: replanCount,
      triggeredByStepSeq: stepSeq,
      triggeredBySkillId: step.skillId,
      triggerStatus: result.status,
      reason: decision.note || `步骤 #${stepSeq}（${step.skillId}）返回 ${result.status} 触发动态重规划`,
      action: inferReplanAction(decision, result.status),
      originalPlanSkillIds: originalPendingIds,
      newPlanSkillIds: pending.map((p) => p.skillId),
      addedSkillIds,
      replacedSkillIds,
      skippedSkillIds,
      at: new Date().toISOString(),
    };
    replanHistory.push(record);
    audit?.recordReplan?.(record);
  }

  // 依据每个逻辑技能的有效最终状态判定任务终态：
  // 1) 若存在 NEEDS_REVIEW → REVIEW_REQUIRED；
  // 2) 若存在未通过重试或成功降级替代修复的 FAILED → FAILED；
  // 3) 若存在阻塞项（含规划期缺证据阻断）→ BLOCKED；
  // 4) 否则 → COMPLETED。
  const isRecovered = (skillId: string): boolean => {
    if (succeeded.has(skillId)) return true;
    const fallback = replacedBy.get(skillId);
    return Boolean(fallback && succeeded.has(fallback));
  };

  let hasUnresolvedReview = false;
  let hasUnresolvedFailure = false;
  for (const [skillId, status] of latestStatusBySkill.entries()) {
    if (status === 'NEEDS_REVIEW' && !isRecovered(skillId)) hasUnresolvedReview = true;
    if ((status === 'FAILED' || status === 'NOT_FOUND' || status === 'NOT_IMPLEMENTED') && !isRecovered(skillId)) {
      hasUnresolvedFailure = true;
    }
  }

  let finalStatus: DirectorRunOutput['finalStatus'] = 'COMPLETED';
  if (hasUnresolvedReview) finalStatus = 'REVIEW_REQUIRED';
  else if (hasUnresolvedFailure) finalStatus = 'FAILED';
  else if (blocked.size > 0) finalStatus = 'BLOCKED';

  audit?.finalize(finalStatus, {
    replanCount,
    planRationale: plan.rationale,
    skippedSteps,
  });

  return {
    task,
    plan,
    finalStatus,
    outputs,
    steps,
    replanCount,
    replanHistory,
    skippedSteps,
    blockedReasons,
    auditFilePath: audit?.auditFilePath,
  };
}
