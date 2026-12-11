/**
 * AI 导演 · 技能运行时（阶段 A.2）。
 *
 * 统一调用入口：
 * - 不存在 → NOT_FOUND
 * - 停用 → FAILED（disabled）
 * - 仅资料/无处理器 → NOT_IMPLEMENTED
 * - 执行中 → RUNNING（审计快照）
 * - 成功 → SUCCEEDED（不等于结论正确，由 evidence/confidence/humanReview 表达可靠性）
 * - 异常/校验失败/通道错误 → FAILED
 * - 处理器显式声明需人工确认 → NEEDS_REVIEW
 * - 处理器显式声明证据不足 → INSUFFICIENT_EVIDENCE
 *
 * 运行时不重试业务语义；重试由调度器按审计记录决定（最多有限次）。
 */

import type {
  DirectorTask,
  HumanReviewState,
  SkillAuditSink,
  SkillExecutionContext,
  SkillManifest,
  SkillResult,
  SkillOutcomeStatus,
  SuccessInput,
} from './skill-types.ts';

const ISO = () => new Date().toISOString();

function baseResult(
  manifest: SkillManifest | undefined,
  status: SkillOutcomeStatus,
  reason: string,
  startedAt: string,
): SkillResult {
  return {
    status,
    skillId: manifest?.skillId ?? '<unknown>',
    version: manifest?.version ?? '0.0.0',
    reason,
    inputSummary: { keys: [], sources: [] },
    evidence: [],
    confidence: 0,
    humanReview: { required: false, state: 'not_required' },
    startedAt,
    finishedAt: ISO(),
    durationMs: 0,
  };
}

export function summarizeInputs(inputs: Record<string, unknown>): {
  keys: string[];
  sources: string[];
} {
  return {
    keys: Object.keys(inputs),
    sources: Object.entries(inputs)
      .filter(([, v]) => typeof v === 'string')
      .map(([k, v]) => `${k}:${String(v).slice(0, 60)}`),
  };
}

/** 成功结果构造器。 */
export function succeedResult(manifest: SkillManifest, input: SuccessInput): SkillResult {
  return {
    status: 'SUCCEEDED',
    skillId: manifest.skillId,
    version: manifest.version,
    reason: input.reason ?? '执行成功',
    inputSummary: { keys: [], sources: [] },
    output: input.output,
    evidence: input.evidence,
    confidence: Math.min(1, Math.max(0, input.confidence)),
    humanReview: {
      required: input.humanReview?.required ?? false,
      state: input.humanReview?.state ?? 'not_required',
      note: input.humanReview?.note,
    },
    startedAt: ISO(),
    finishedAt: ISO(),
    durationMs: 0,
  };
}

export function failResult(
  manifest: SkillManifest | undefined,
  message: string,
  code: string | undefined,
  attempts: number,
): SkillResult {
  const r = baseResult(manifest, 'FAILED', message, ISO());
  r.error = { message, code, attempts };
  return r;
}

export function insufficientEvidenceResult(
  manifest: SkillManifest,
  reason: string,
  evidence: string[],
  confidence: number,
): SkillResult {
  const r = baseResult(manifest, 'INSUFFICIENT_EVIDENCE', reason, ISO());
  r.evidence = evidence;
  r.confidence = Math.min(1, Math.max(0, confidence));
  return r;
}

export function needsReviewResult(
  manifest: SkillManifest,
  reason: string,
  output: unknown,
  evidence: string[],
  confidence: number,
): SkillResult {
  const r = baseResult(manifest, 'NEEDS_REVIEW', reason, ISO());
  r.output = output;
  r.evidence = evidence;
  r.confidence = Math.min(1, Math.max(0, confidence));
  r.humanReview = { required: true, state: 'pending', note: reason };
  return r;
}

/** 校验处理器返回信封的最小完整性，缺字段时补齐，不篡改结论状态。 */
function normalizeResult(manifest: SkillManifest, result: SkillResult): SkillResult {
  const review: HumanReviewState = result.humanReview ?? {
    required: false,
    state: 'not_required',
  };
  return {
    ...result,
    skillId: manifest.skillId,
    version: manifest.version,
    evidence: Array.isArray(result.evidence) ? result.evidence : [],
    confidence: Math.min(1, Math.max(0, result.confidence ?? 0)),
    humanReview: review,
    finishedAt: result.finishedAt ?? ISO(),
    durationMs: result.durationMs ?? 0,
  };
}

export interface InvokeOptions {
  task: DirectorTask;
  upstream: Record<string, unknown>;
  audit?: SkillAuditSink;
}

/**
 * 统一调用技能。
 * @param manifest 注册表清单；undefined 表示技能不存在。
 */
export async function invokeSkill(
  manifest: SkillManifest | undefined,
  ctxInputs: Record<string, unknown>,
  opts: InvokeOptions,
): Promise<SkillResult> {
  const startedAt = ISO();
  const { task, upstream, audit } = opts;

  if (!manifest) {
    const r = baseResult(undefined, 'NOT_FOUND', '注册表中不存在该技能', startedAt);
    audit?.recordStep({
      taskId: task.taskId,
      itemId: task.itemId,
      stepSeq: 0,
      skillId: '<unknown>',
      version: '0.0.0',
      selectionReason: '调度器引用了不存在的技能',
      inputSummary: summarizeInputs(ctxInputs),
      result: r,
    });
    return r;
  }

  if (manifest.status === 'disabled') {
    const r = failResult(manifest, '技能已停用，禁止调度', 'SKILL_DISABLED', 1);
    audit?.recordStep({
      taskId: task.taskId,
      itemId: task.itemId,
      stepSeq: 0,
      skillId: manifest.skillId,
      version: manifest.version,
      selectionReason: '命中停用清单',
      inputSummary: summarizeInputs(ctxInputs),
      result: r,
    });
    return r;
  }

  if (!manifest.handler) {
    const r = baseResult(manifest, 'NOT_IMPLEMENTED', '该技能为只读资料/方法论，尚无进程内执行处理器', startedAt);
    audit?.recordStep({
      taskId: task.taskId,
      itemId: task.itemId,
      stepSeq: 0,
      skillId: manifest.skillId,
      version: manifest.version,
      selectionReason: '仅资料，不可执行',
      inputSummary: summarizeInputs(ctxInputs),
      result: r,
    });
    return r;
  }

  // 输入规格校验：必填字段缺失 → FAILED，不进入处理器。
  const missing = Object.entries(manifest.inputs)
    .filter(([, spec]) => spec.required)
    .filter(([k]) => ctxInputs[k] === undefined && upstream[k] === undefined)
    .map(([k]) => k);
  if (missing.length > 0) {
    const r = failResult(manifest, `缺少必填输入：${missing.join(', ')}`, 'INPUT_MISSING', 1);
    audit?.recordStep({
      taskId: task.taskId,
      itemId: task.itemId,
      stepSeq: 0,
      skillId: manifest.skillId,
      version: manifest.version,
      selectionReason: '输入校验未通过',
      inputSummary: summarizeInputs(ctxInputs),
      result: r,
    });
    return r;
  }

  const ctx: SkillExecutionContext = {
    activeRoot: task.inputs.activeRoot as string,
    itemId: task.itemId,
    taskId: task.taskId,
    inputs: ctxInputs,
    upstream,
    audit,
  };

  const t0 = Date.now();
  try {
    const raw = await manifest.handler(ctx);
    const result = normalizeResult(manifest, raw);
    result.durationMs = Date.now() - t0;
    audit?.recordStep({
      taskId: task.taskId,
      itemId: task.itemId,
      stepSeq: 0,
      skillId: manifest.skillId,
      version: manifest.version,
      selectionReason: '',
      inputSummary: summarizeInputs(ctxInputs),
      result,
    });
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const r = failResult(manifest, message, 'HANDLER_EXCEPTION', 1);
    r.durationMs = Date.now() - t0;
    audit?.recordStep({
      taskId: task.taskId,
      itemId: task.itemId,
      stepSeq: 0,
      skillId: manifest.skillId,
      version: manifest.version,
      selectionReason: '处理器抛异常',
      inputSummary: summarizeInputs(ctxInputs),
      result: r,
    });
    return r;
  }
}
