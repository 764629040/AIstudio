/**
 * AI 导演 · Skills 统一类型与状态机（阶段 A）。
 *
 * 本文件定义注册表、运行时、调度器共用的唯一描述模型与结果信封。
 * 原则：
 * - 技能是可执行单元；Markdown 方法论只是 default 区的只读资料，不等同于已实现技能。
 * - 调用成功不等于分析正确：结果信封必须携带证据、置信度与人工确认状态。
 * - 所有运行时记录必须绑定作品（itemId），作品上下文严格隔离。
 */

/** 技能来源分区：官方只读 / 自学习（隔离可回退）/ 独立配方 / 进程内可执行实现。 */
export type SkillZone = 'default' | 'learned' | 'independent' | 'executable';

/** 技能状态：active 可调度；disabled 停用；read_only 仅资料不可执行。 */
export type SkillStatus = 'active' | 'disabled' | 'read_only';

/** 输入/输出字段规格。 */
export interface SkillFieldSpec {
  type: 'string' | 'number' | 'boolean' | 'array' | 'object';
  required: boolean;
  description: string;
}

/** 技能执行上下文：由调度器在调用时注入，绝不跨作品共享可变状态。 */
export interface SkillExecutionContext {
  /** 当前业务根目录（反推库/项目根）。 */
  activeRoot: string;
  /** 当前作品标识；所有落盘与上下文读取必须校验属于该作品。 */
  itemId: string;
  /** 当前任务标识。 */
  taskId: string;
  /** 本步骤显式输入。 */
  inputs: Record<string, unknown>;
  /** 上游技能输出快照（调度器按依赖关系注入）。 */
  upstream: Record<string, unknown>;
  /** 审计写入通道（运行时注入；离线测试可为空）。 */
  audit?: SkillAuditSink;
}

/** 统一执行处理器签名。 */
export type SkillHandler = (ctx: SkillExecutionContext) => Promise<SkillResult>;

/**
 * 技能清单（注册表条目）。
 * handler 缺失表示该技能仅为资料/未实现，运行时必须返回 NOT_IMPLEMENTED，
 * 禁止把 Markdown 文本拼接冒充可执行技能。
 */
export interface SkillManifest {
  /** 唯一标识（zone 内稳定，建议 <zone>:<slug>）。 */
  skillId: string;
  /** 人类可读名称。 */
  name: string;
  /** 语义化版本。 */
  version: string;
  zone: SkillZone;
  /** 职责一句话说明。 */
  responsibility: string;
  /** 能力标签：调度器据此做能力匹配，不做正则关键词撞库式选技。 */
  tags: string[];
  inputs: Record<string, SkillFieldSpec>;
  outputs: Record<string, SkillFieldSpec>;
  /** 依赖的其他技能 skillId（拓扑排序解析；失败会阻塞下游）。 */
  dependsOn: string[];
  /** 需要读取其输出但不构成失败阻塞的排序依赖（已选中时先执行）。 */
  consumes?: string[];
  status: SkillStatus;
  source: { kind: 'builtin' | 'file' | 'record' | 'external'; ref: string };
  /** 来源追溯（自学习技能必填：学习任务、原始材料、版本历史）。 */
  provenance?: {
    originTaskId?: string;
    materialRef?: string;
    previousVersion?: string;
    retired?: boolean;
  };
  handler?: SkillHandler;
  // ---- P0-C 统一技能契约的扩展字段（全部可选，旧技能无需回填） ----
  /** 业务域：reverse-analysis / director-execution / learning 等。 */
  domain?: string;
  /** 声明式能力标签（用于任务匹配的补充说明，不参与正文正则撞库）。 */
  capabilities?: string[];
  /** 适用条件：技能何时可被选中的自然语言约束。 */
  applicableConditions?: string[];
  /** 执行方法的只读说明（真正执行由 handler 完成，不能只靠这段文字）。 */
  executionMethod?: string[];
  /** 证据要求：缺什么证据时必须降级。 */
  evidenceRequirements?: string[];
  /** 失败/证据不足/待确认时的策略。 */
  failurePolicy?: {
    onFailure: 'BLOCKED' | 'FAILED' | 'NEEDS_REVIEW';
    onInsufficientEvidence: 'INSUFFICIENT_EVIDENCE';
    onNeedsReview: 'NEEDS_REVIEW';
    /** 允许的有限重试次数（不含首次；Dispatcher 会限制硬上限 <= 2）。 */
    maxRetries?: number;
    /** 失败或证据不足时的降级替代技能 ID。 */
    fallbackSkillId?: string;
    /** 允许触发降级替代的状态（默认 ['FAILED', 'INSUFFICIENT_EVIDENCE']）。 */
    fallbackOn?: Array<'FAILED' | 'INSUFFICIENT_EVIDENCE'>;
    /** 允许失败/缺证据时仅跳过当前步骤而不终止整条无关任务。 */
    allowSkipOnFailure?: boolean;
  };
  /** 是否启用（与 status 双保险，默认 true）。 */
  enabled?: boolean;
  /** 任意机器可读元数据（来源、阶段、实现方式等）。 */
  metadata?: Record<string, unknown>;
}

/**
 * 执行结果状态机。
 * 注意：SUCCEEDED 只代表执行链路成功，不代表结论正确；
 * 结论可靠性由 evidence / confidence / humanReview 共同表达。
 */
export type SkillOutcomeStatus =
  | 'NOT_FOUND' // 注册表中无此技能
  | 'NOT_IMPLEMENTED' // 技能存在但无可执行处理器（仅资料）
  | 'RUNNING' // 执行中（审计快照用）
  | 'SUCCEEDED' // 执行成功
  | 'FAILED' // 执行失败（异常/校验不通过/通道错误）
  | 'NEEDS_REVIEW' // 结果需要人工确认
  | 'INSUFFICIENT_EVIDENCE' // 证据不足，不得作为下游结论依据
  | 'SKIPPED' // 规划或重规划阶段明确跳过（如 FRESH 缓存命中或非阻断跳过）
  | 'BLOCKED'; // 前置证据缺失或上游阻塞，未执行且不得伪造成功

export interface SkillError {
  message: string;
  code?: string;
  attempts: number;
}

export interface HumanReviewState {
  required: boolean;
  state: 'pending' | 'confirmed' | 'rejected' | 'not_required';
  note?: string;
}

/** 统一结果信封。 */
export interface SkillResult {
  status: SkillOutcomeStatus;
  skillId: string;
  version: string;
  /** 状态说明/失败原因。 */
  reason: string;
  /** 输入摘要：键名与来源，不落大段剧情原文到审计主记录。 */
  inputSummary: { keys: string[]; sources: string[] };
  /** 结构化输出（成功时）。 */
  output?: unknown;
  /** 证据条目（原始镜头/帧/对白/文件引用，可回溯）。 */
  evidence: string[];
  /** 0..1；证据不足时必须降低并标注 INSUFFICIENT_EVIDENCE。 */
  confidence: number;
  error?: SkillError;
  /** 本次实际使用的模型标识（通道返回的 engine，如 `xxx (hy4flash-free)`）；无模型调用时缺省。 */
  modelRef?: string;
  humanReview: HumanReviewState;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
}

/** 规划阶段因 FRESH 缓存或证据/条件不满足被跳过或阻塞的技能记录。 */
export interface SkippedPlanStep {
  skillId: string;
  status: 'SKIPPED' | 'BLOCKED';
  reason: string;
  missingEvidence?: string[];
  unmetConditions?: string[];
  artifactStatus?: 'FRESH' | 'STALE' | 'MISSING';
}

/** 动态重规划审计记录。 */
export interface ReplanRecord {
  replanSeq: number;
  triggeredByStepSeq: number;
  triggeredBySkillId: string;
  triggerStatus: SkillOutcomeStatus;
  reason: string;
  action: 'RETRY' | 'REPLACE_FALLBACK' | 'SKIP_DOWNSTREAM' | 'BLOCK_FOR_REVIEW' | 'ADD_STEPS' | 'TERMINATE';
  originalPlanSkillIds: string[];
  newPlanSkillIds: string[];
  addedSkillIds: string[];
  replacedSkillIds: Array<{ from: string; to: string }>;
  skippedSkillIds: string[];
  at: string;
}

/** 审计写入通道接口。 */
export interface SkillAuditSink {
  recordStep(entry: AuditStepRecord): void;
  recordTaskMeta(meta: TaskMeta): void;
  recordReplan?(entry: ReplanRecord): void;
}

export interface TaskMeta {
  taskId: string;
  itemId: string;
  taskType: string;
  intent: string;
  constraints: string[];
  startedAt: string;
  finishedAt?: string;
  finalStatus?: 'COMPLETED' | 'BLOCKED' | 'FAILED' | 'REVIEW_REQUIRED';
  /** 初始执行计划的决策依据（Kernel 规划原因）。 */
  planRationale?: string;
  /** 初始执行计划包含的技能序列。 */
  initialPlanSkillIds?: string[];
  /** 规划阶段即被跳过或阻塞的技能明细。 */
  skippedSteps?: SkippedPlanStep[];
  /** 任务结束时累计重规划次数。 */
  replanCount?: number;
}

export interface AuditStepRecord {
  taskId: string;
  itemId: string;
  stepSeq: number;
  skillId: string;
  version: string;
  /** 调度器选择该技能的原因（能力匹配/依赖/中间结果触发）。 */
  selectionReason: string;
  inputSummary: { keys: string[]; sources: string[] };
  result: SkillResult;
  replannedFrom?: number;
}

/** 调度计划步骤。 */
export interface PlanStep {
  skillId: string;
  reason: string;
  dependsOn: string[];
  /** 软依赖（已选中时先执行，但不阻塞下游）。 */
  consumes?: string[];
  /** 规划器为本步骤注入的局部输入覆写（例如受影响的场景子集）。 */
  stepInputs?: Record<string, unknown>;
  /** 若由重规划引入，记录触发重规划的步骤序号（1-indexed）。 */
  replannedFrom?: number;
  /** 若为降级替代步骤，记录被替代的原技能 ID。 */
  replacesSkillId?: string;
}

export interface DirectorPlan {
  rationale: string;
  steps: PlanStep[];
  /** 规划阶段跳过/阻塞的技能明细，用于审计与解释。 */
  skippedSteps?: SkippedPlanStep[];
  /** 规划目标摘要。 */
  goalSummary?: string;
}

export interface DirectorTask {
  taskId: string;
  itemId: string;
  taskType: string;
  intent: string;
  constraints: string[];
  inputs: Record<string, unknown>;
}

/** 构造成功结果的辅助类型。 */
export interface SuccessInput {
  output: unknown;
  evidence: string[];
  confidence: number;
  reason?: string;
  humanReview?: Partial<HumanReviewState>;
}
