/**
 * 整体导演 · DirectorKernel（唯一统一导演核心入口）。
 *
 * 契约：
 * - 三个业务入口（AI 导演 / 专业工作台 / 爆款反推）只做「适配层」：把各自的业务参数
 *   映射成 `WorkContext`，再调用本模块；不允许各自实现剧情理解。
 * - E1-A 确定性抽取、E1-B 分片理解、WorkModel 读写、导演任务调度在本模块内完成装配，
 *   底层实现仍只有一份（`work-model-deterministic.ts` / `work-model-extract.ts` / `dispatcher.ts`）。
 * - 调用方向固定为：entry → kernel → core。`skills/work-model-extract.skill.ts` 只依赖
 *   core（不 import 本模块），因此 kernel 与技能之间不存在循环调用，也不存在
 *   「skill 再回调 kernel 重跑一遍」的递归。
 * - 落盘一律写 `<lab>/_director_kernel/<auditKey>/`，绝不写入作品目录，也不改 `analysis.json`。
 */

import fs from 'node:fs';
import path from 'node:path';

import { sendPreparedStudioTextRequest } from '../ai-channel.ts';
import { getReverseItem } from '../reverse-lab.ts';
import { resolveReverseLabRootDir } from '../reverse-storage.ts';
import {
  runDirectorTask,
  type DirectorRunOutput,
  type DispatcherStepState,
  type ReplanDecision,
  type RunOptions as DispatchRunOptions,
} from './dispatcher.ts';
import { buildRegistry, type SkillRegistry } from './skill-registry.ts';
import {
  createKernelReplanner,
  planGoal,
  resolveGoalCapabilities,
  type ArtifactStateEntry,
  type DirectorGoalSpec,
  type DirectorGoalType,
  type DirectorInputType,
  type GoalPlanOutput,
} from './kernel-planner.ts';
import {
  ProjectIdentityError,
  ProjectIdentityResolver,
  assertSafeDisplayName,
  type ResolvedWorkIdentity,
  type ResolveWorkOptions,
} from './project-identity.ts';
import {
  diffEnvelopeScopes,
  loadLatestFactsEnvelope,
  persistFactsEnvelope,
  type UnifiedStoryFactsEnvelope,
} from './facts-envelope.ts';
import {
  ProjectFactsAdapter,
  ReverseFactsAdapter,
  mergeScriptAndReverseEnvelopes,
  type ProjectScriptInput,
  type ReverseArtifactsInput,
} from './facts-adapters.ts';
import {
  UserConfirmationLedger,
  evaluateAmbiguitiesForGoal,
  type AmbiguityGateResult,
  type IncomingAnalysisFact,
} from './user-confirmation-ledger.ts';
import type { DirectorPlan, DirectorTask, ReplanRecord, SkippedPlanStep } from './skill-types.ts';
import {
  E1B_BUDGET_BYTES,
  buildChunkPlan,
  readLedger,
  runWorkModelExtract,
  type ChunkLedgerEntry,
  type ExtractChunk,
  type ExtractRunLedger,
} from './work-model-extract.ts';
import {
  assertItemUnchanged,
  extractE1ADeterministicBase,
  fingerprintAnalysisJson,
  fingerprintItemTree,
  writeDeterministicBase,
  type E1ADeterministicBase,
} from './work-model-deterministic.ts';

export const KERNEL_ENTRY = 'server/director/kernel.ts' as const;
export const WORK_MODEL_FORMAT = 'work-model.kernel@1' as const;

// ---- 上下文 ------------------------------------------------------------------

export type WorkMode = 'guided' | 'workbench' | 'reverse';

export type WorkSubject =
  | { kind: 'reverseItem'; id: string; projectDisplayName?: string; workDisplayName?: string }
  | {
      kind: 'project';
      name: string;
      workName?: string;
      projectId?: string;
      workId?: string;
      runId?: string;
    };

export interface WorkContext {
  mode: WorkMode;
  activeRoot: string;
  subject: WorkSubject;
  /** 审计与落盘归属键：reverseItem → 作品 id；ASCII 兼容项目 → 项目名；中文/V2 身份项目 → 稳定 ASCII workId。 */
  auditKey: string;
  /** V2 阶段 A2：解析后的稳定项目/作品/批次身份（支持中文名与重命名不变）。 */
  identity?: ResolvedWorkIdentity;
  objective?: string;
  roleHint?: string;
  params?: Record<string, unknown>;
}

export type KernelErrorCode =
  | 'INVALID_CONTEXT'
  | 'SUBJECT_NOT_FOUND'
  | 'SOURCE_UNAVAILABLE'
  | 'CROSS_WORK_CONTEXT'
  | 'WORK_MODEL_NOT_FOUND';

export class KernelError extends Error {
  readonly code: KernelErrorCode;
  readonly detail?: Record<string, unknown>;
  constructor(code: KernelErrorCode, message: string, detail?: Record<string, unknown>) {
    super(message);
    this.name = 'KernelError';
    this.code = code;
    this.detail = detail;
  }
}

function assertSafeKey(value: string, label: string): string {
  const v = String(value || '').trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(v)) {
    throw new KernelError('INVALID_CONTEXT', `${label} 非法：只允许字母/数字/下划线/短横线（1-128 位）`, { value: v });
  }
  return v;
}

/**
 * 构造上下文。`auditKey` 由 subject 推导，构造后不可改写；三个入口只能各自造自己的上下文。
 * V2 阶段 A2：支持中文项目名/中文目录，经由 ProjectIdentityResolver 分配 ASCII 安全的稳定 projectId/workId，
 * 绝不放松路径穿越与非法字符拦截。
 */
export function buildWorkContext(input: {
  mode: WorkMode;
  activeRoot: string;
  subject: WorkSubject;
  objective?: string;
  roleHint?: string;
  params?: Record<string, unknown>;
}): WorkContext {
  const activeRoot = String(input.activeRoot || '').trim();
  if (!activeRoot) throw new KernelError('INVALID_CONTEXT', 'activeRoot 不能为空');
  const subject = input.subject;
  if (!subject || (subject.kind !== 'reverseItem' && subject.kind !== 'project')) {
    throw new KernelError('INVALID_CONTEXT', 'subject 必须是 reverseItem 或 project');
  }
  if (input.mode === 'reverse' && subject.kind !== 'reverseItem') {
    throw new KernelError('INVALID_CONTEXT', '爆款反推入口只接受 reverseItem 作品上下文');
  }
  if ((input.mode === 'guided' || input.mode === 'workbench') && subject.kind !== 'project') {
    throw new KernelError('INVALID_CONTEXT', `${input.mode} 入口只接受 project 项目上下文`);
  }

  if (subject.kind === 'reverseItem') {
    const auditKey = assertSafeKey(subject.id, '作品 id');
    return {
      mode: input.mode,
      activeRoot,
      subject,
      auditKey,
      objective: input.objective,
      roleHint: input.roleHint,
      params: input.params,
    };
  }

  // project 上下文：先做严格名称与路径安全检查（绝不放行 `..`、斜杠、控制字符）
  let safeDisplayName: string;
  try {
    safeDisplayName = assertSafeDisplayName(subject.name, '项目名');
  } catch (err) {
    if (err instanceof ProjectIdentityError) {
      throw new KernelError('INVALID_CONTEXT', err.message, err.detail);
    }
    throw err;
  }

  const isLegacyAscii =
    /^[A-Za-z0-9_-]{1,128}$/.test(safeDisplayName) &&
    !subject.workName &&
    !subject.projectId &&
    !subject.workId &&
    !subject.runId;

  if (isLegacyAscii) {
    return {
      mode: input.mode,
      activeRoot,
      subject,
      auditKey: safeDisplayName,
      objective: input.objective,
      roleHint: input.roleHint,
      params: input.params,
    };
  }

  try {
    const resolver = new ProjectIdentityResolver(activeRoot);
    const identity = resolver.resolveWork({
      projectId: subject.projectId,
      displayName: safeDisplayName,
      workId: subject.workId,
      workDisplayName: subject.workName || '默认作品',
      workKind: 'original_script',
      runId: subject.runId,
    });
    return {
      mode: input.mode,
      activeRoot,
      subject,
      auditKey: identity.auditKey,
      identity,
      objective: input.objective,
      roleHint: input.roleHint,
      params: input.params,
    };
  } catch (err) {
    if (err instanceof ProjectIdentityError) {
      const code: KernelErrorCode = err.code === 'CROSS_WORK_ACCESS' ? 'CROSS_WORK_CONTEXT' : 'INVALID_CONTEXT';
      throw new KernelError(code, err.message, err.detail);
    }
    throw err;
  }
}

export function assertContext(ctx: WorkContext): void {
  if (!ctx || !ctx.activeRoot || !ctx.auditKey) throw new KernelError('INVALID_CONTEXT', '上下文不完整');
  if (ctx.identity) {
    if (ctx.auditKey !== ctx.identity.auditKey) {
      throw new KernelError('CROSS_WORK_CONTEXT', '审计归属键与已解析作品身份不一致，拒绝跨作品操作', {
        auditKey: ctx.auditKey,
        identityAuditKey: ctx.identity.auditKey,
        projectId: ctx.identity.projectId,
        workId: ctx.identity.workId,
      });
    }
    return;
  }
  const derived = ctx.subject.kind === 'reverseItem' ? ctx.subject.id : ctx.subject.name;
  if (derived !== ctx.auditKey) {
    throw new KernelError('CROSS_WORK_CONTEXT', '审计归属键与作品上下文不一致，拒绝跨作品操作', {
      auditKey: ctx.auditKey,
      subject: ctx.subject,
    });
  }
}

/** 内核私有落盘区（在反推库根下，与作品目录、审计目录并列，互不覆盖）。 */
export function kernelArtifactDir(ctx: WorkContext): string {
  assertContext(ctx);
  const { rootDir } = resolveReverseLabRootDir(ctx.activeRoot);
  return path.join(rootDir, '_director_kernel', ctx.auditKey);
}

// ---- 能力矩阵（缺口登记，供入口设计使用） -------------------------------------

export type CapabilityState =
  | 'READY'
  | 'BLOCKED_SOURCE_UNAVAILABLE'
  | 'BLOCKED_DEPENDENCY'
  | 'NOT_WIRED'
  | 'UNIMPLEMENTED';

export interface EntryCapability {
  mode: WorkMode;
  label: string;
  deterministicFacts: CapabilityState;
  chunkedUnderstanding: CapabilityState;
  workModelRead: CapabilityState;
  skillDispatch: CapabilityState;
  aiChannel: CapabilityState;
  note: string;
}

export const ENTRY_CAPABILITY_MATRIX: Record<WorkMode, EntryCapability> = {
  reverse: {
    mode: 'reverse',
    label: '爆款反推',
    deterministicFacts: 'READY',
    chunkedUnderstanding: 'READY',
    workModelRead: 'READY',
    skillDispatch: 'READY',
    aiChannel: 'READY',
    note: '已接通 Kernel：E1-A/E1-B/WorkModel 读写与局部镜头导演调度均经由 Kernel',
  },
  guided: {
    mode: 'guided',
    label: 'AI 导演',
    deterministicFacts: 'BLOCKED_SOURCE_UNAVAILABLE',
    chunkedUnderstanding: 'BLOCKED_DEPENDENCY',
    workModelRead: 'BLOCKED_DEPENDENCY',
    skillDispatch: 'NOT_WIRED',
    aiChannel: 'READY',
    note: '事实源是剧本/分镜而非 analysis.json，项目事实适配器未实现；当前仍走自己直连 AI 通道。本轮只登记缺口，未接通。',
  },
  workbench: {
    mode: 'workbench',
    label: '专业工作台',
    deterministicFacts: 'BLOCKED_SOURCE_UNAVAILABLE',
    chunkedUnderstanding: 'BLOCKED_DEPENDENCY',
    workModelRead: 'BLOCKED_DEPENDENCY',
    skillDispatch: 'NOT_WIRED',
    aiChannel: 'READY',
    note: '事实源是 S2 剧本/S5 分镜/镜头表，项目事实适配器未实现；7 处 AI 调用仍是直连。本轮只登记缺口，未接通。',
  },
};

export function capabilities(mode?: WorkMode): EntryCapability[] {
  return mode ? [ENTRY_CAPABILITY_MATRIX[mode]] : Object.values(ENTRY_CAPABILITY_MATRIX);
}

// ---- E1-A 确定性事实 ----------------------------------------------------------

export interface FactsRef {
  basePath: string;
  analysisSha256: string;
  treeFingerprint: string;
  cached: boolean;
  base: E1ADeterministicBase;
}

export interface FactsOptions {
  reuse?: boolean;
}

export function ensureFacts(ctx: WorkContext, options: FactsOptions = {}): FactsRef {
  assertContext(ctx);
  if (ctx.subject.kind !== 'reverseItem') {
    throw new KernelError(
      'SOURCE_UNAVAILABLE',
      `${ctx.mode} 入口的确定性事实源不可用：缺少项目事实适配器（剧本/分镜/镜头表 → E1-A）`,
      { mode: ctx.mode, subject: ctx.subject, registeredGap: 'PROJECT_FACTS_ADAPTER' },
    );
  }
  const item = getReverseItem(ctx.activeRoot, ctx.subject.id);
  if (!item) throw new KernelError('SUBJECT_NOT_FOUND', `作品 ${ctx.subject.id} 不在反推库中`);

  const dir = kernelArtifactDir(ctx);
  const basePath = path.join(dir, 'e1a_deterministic_base.json');
  const analysisSha256 = fingerprintAnalysisJson(ctx.activeRoot, ctx.subject.id);
  const tree = fingerprintItemTree(ctx.activeRoot, ctx.subject.id);

  if (options.reuse !== false && fs.existsSync(basePath)) {
    const cached = JSON.parse(fs.readFileSync(basePath, 'utf8')) as E1ADeterministicBase;
    if (cached?.source?.analysisJsonSha256 === analysisSha256) {
      return { basePath, analysisSha256, treeFingerprint: tree.fingerprint, cached: true, base: cached };
    }
  }

  const base = extractE1ADeterministicBase(ctx.activeRoot, ctx.subject.id);
  // 只读保护：抽取前后作品原始数据必须一致
  assertItemUnchanged(ctx.activeRoot, ctx.subject.id, analysisSha256);
  const written = writeDeterministicBase(dir, base);
  return { basePath: written, analysisSha256, treeFingerprint: tree.fingerprint, cached: false, base };
}

// ---- E1-B 分片理解 + WorkModel -----------------------------------------------

export interface KernelWorkModel {
  formatVersion: typeof WORK_MODEL_FORMAT;
  stage: 'E1-B';
  mergeStatus: 'NOT_MERGED_E1C_PENDING';
  auditKey: string;
  subject: WorkSubject;
  generatedAt: string;
  source: {
    e1a: {
      stage: 'E1-A';
      basePath: string;
      analysisSha256: string;
      treeFingerprint: string;
      shotCount: number;
      clipCount: number;
    };
    e1b: {
      ledgerPath: string;
      runId: string;
      budgetBytes: number;
      chunkCount: number;
      succeededChunks: number;
      coveredShotIds: string[];
      modelRefs: string[];
      wholeFilmL2?: ExtractRunLedger['wholeFilmL2'];
    };
  };
  chunks: Array<{
    chunkId: string;
    clipId: string;
    shotIds: string[];
    status: ChunkLedgerEntry['status'];
    outputPath?: string;
    modelRef: string;
    attempts: number;
    requestBytes: number;
  }>;
  coverage: { shotCount: number; expectedShots: number; complete: boolean };
  openQuestionCount: number;
  warningCount: number;
  kernel: { entry: string; mergeImplemented: false; note: string };
}

export interface ExtractWorkModelOptions {
  resume?: boolean;
  /** 覆盖产物目录（离线验证/证据目录用）；默认内核私有目录。 */
  outDir?: string;
  /** 仅执行指定分片（用于单次真实调用自证，不得用于生产全量）。 */
  chunkIds?: string[];
  invoke?: Parameters<typeof runWorkModelExtract>[0]['invoke'];
  log?: (line: string) => void;
}

export interface ExtractWorkModelResult {
  ledger: ExtractRunLedger;
  ledgerPath: string;
  workModel: KernelWorkModel;
  workModelPath: string;
  newlyCalled: number;
}

export async function extractWorkModel(
  ctx: WorkContext,
  options: ExtractWorkModelOptions = {},
): Promise<ExtractWorkModelResult> {
  assertContext(ctx);
  if (ctx.subject.kind !== 'reverseItem') {
    throw new KernelError(
      'SOURCE_UNAVAILABLE',
      `${ctx.mode} 入口暂无法执行 E1-B：项目事实源不可用（依赖 E1-A 项目适配器）`,
      { mode: ctx.mode, registeredGap: 'PROJECT_FACTS_ADAPTER' },
    );
  }

  const facts = ensureFacts(ctx);
  const dir = kernelArtifactDir(ctx);
  const outDir = options.outDir ? path.resolve(options.outDir) : dir;

  let chunkSource: ExtractChunk[] | undefined;
  if (options.chunkIds?.length) {
    const plan = buildChunkPlan(facts.base);
    chunkSource = plan.filter((c) => options.chunkIds?.includes(c.chunkId));
    const missing = options.chunkIds.filter((id) => !plan.some((c) => c.chunkId === id));
    if (missing.length || chunkSource.length === 0) {
      throw new KernelError('INVALID_CONTEXT', `指定的分片不在计划中：${missing.join(', ') || '(空)'}`);
    }
  }

  let calls = 0;
  const baseInvoke = options.invoke ?? sendPreparedStudioTextRequest;
  const countedInvoke: NonNullable<ExtractWorkModelOptions['invoke']> = async (prepared) => {
    calls += 1;
    return baseInvoke(prepared);
  };

  const ledger = await runWorkModelExtract({
    activeRoot: ctx.activeRoot,
    itemId: ctx.auditKey,
    base: facts.base,
    outDir,
    resume: Boolean(options.resume),
    invoke: countedInvoke,
    log: options.log,
    chunkSource,
  });

  const succeeded = ledger.chunks.filter((c) => c.status === 'SUCCEEDED');
  const coveredShotIds = [...new Set(succeeded.flatMap((c) => c.shotIds))].sort();
  const expectedShots = facts.base.shots.map((s) => `S${String(s.shotIndex).padStart(2, '0')}`);
  let openQuestionCount = 0;
  let warningCount = 0;
  for (const chunk of succeeded) {
    if (!chunk.outputPath || !fs.existsSync(chunk.outputPath)) continue;
    try {
      const out = JSON.parse(fs.readFileSync(chunk.outputPath, 'utf8')) as {
        openQuestions?: unknown[];
        warnings?: unknown[];
      };
      openQuestionCount += Array.isArray(out.openQuestions) ? out.openQuestions.length : 0;
      warningCount += Array.isArray(out.warnings) ? out.warnings.length : 0;
    } catch {
      /* 审计以账本为准，解析失败不计入统计 */
    }
  }

  const workModel: KernelWorkModel = {
    formatVersion: WORK_MODEL_FORMAT,
    stage: 'E1-B',
    mergeStatus: 'NOT_MERGED_E1C_PENDING',
    auditKey: ctx.auditKey,
    subject: ctx.subject,
    generatedAt: new Date().toISOString(),
    source: {
      e1a: {
        stage: 'E1-A',
        basePath: facts.basePath,
        analysisSha256: facts.analysisSha256,
        treeFingerprint: facts.treeFingerprint,
        shotCount: facts.base.shots.length,
        clipCount: facts.base.clips.length,
      },
      e1b: {
        ledgerPath: path.join(outDir, 'e1b_run_ledger.json'),
        runId: ledger.runId,
        budgetBytes: ledger.budgetBytes,
        chunkCount: ledger.chunks.length,
        succeededChunks: succeeded.length,
        coveredShotIds,
        modelRefs: [...new Set(succeeded.map((c) => c.modelRef))],
        wholeFilmL2: ledger.wholeFilmL2,
      },
    },
    chunks: ledger.chunks.map((c) => ({
      chunkId: c.chunkId,
      clipId: c.clipId,
      shotIds: c.shotIds,
      status: c.status,
      outputPath: c.outputPath,
      modelRef: c.modelRef,
      attempts: c.attempts,
      requestBytes: c.requestBytes,
    })),
    coverage: {
      shotCount: coveredShotIds.length,
      expectedShots: expectedShots.length,
      complete: expectedShots.every((id) => coveredShotIds.includes(id)),
    },
    openQuestionCount,
    warningCount,
    kernel: {
      entry: KERNEL_ENTRY,
      mergeImplemented: false,
      note: '跨片归并（冲突/OpenQuestion/MergeDecision）属 E1-C，本轮未实现；此处只保存逐片原始结论',
    },
  };

  fs.mkdirSync(outDir, { recursive: true });
  const workModelPath = path.join(outDir, 'work-model.json');
  const tmp = `${workModelPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(workModel, null, 2), 'utf8');
  fs.renameSync(tmp, workModelPath);

  return {
    ledger,
    ledgerPath: workModel.source.e1b.ledgerPath,
    workModel,
    workModelPath,
    newlyCalled: calls,
  };
}

export interface ReadWorkModelResult {
  workModel: KernelWorkModel;
  path: string;
  /** 作品原始数据在 WorkModel 生成后被改动，则标记过期（不自动重算）。 */
  stale: boolean;
  staleReason?: string;
}

export function readWorkModel(ctx: WorkContext): ReadWorkModelResult | null {
  assertContext(ctx);
  if (ctx.subject.kind !== 'reverseItem') {
    throw new KernelError('SOURCE_UNAVAILABLE', `${ctx.mode} 入口暂无 WorkModel：项目事实源不可用`, {
      registeredGap: 'PROJECT_FACTS_ADAPTER',
    });
  }
  const file = path.join(kernelArtifactDir(ctx), 'work-model.json');
  if (!fs.existsSync(file)) return null;
  const workModel = JSON.parse(fs.readFileSync(file, 'utf8')) as KernelWorkModel;
  const currentSha = fingerprintAnalysisJson(ctx.activeRoot, ctx.auditKey);
  const stale = workModel.source.e1a.analysisSha256 !== currentSha;
  return {
    workModel,
    path: file,
    stale,
    staleReason: stale ? `analysis.json 指纹已变化（生成时 ${workModel.source.e1a.analysisSha256} / 当前 ${currentSha}）` : undefined,
  };
}

// ---- 导演任务调度 -------------------------------------------------------------

/**
 * 统一任务入口：强制把 task 绑定到当前上下文作品，拒绝跨作品复用 task。
 */
export async function runTask(
  ctx: WorkContext,
  task: DirectorTask,
  options: DispatchRunOptions = {},
): Promise<DirectorRunOutput> {
  assertContext(ctx);
  if (task.itemId !== ctx.auditKey) {
    throw new KernelError('CROSS_WORK_CONTEXT', '任务绑定的作品与当前上下文不一致，拒绝执行', {
      taskItemId: task.itemId,
      auditKey: ctx.auditKey,
    });
  }
  const scoped: DirectorTask = {
    ...task,
    itemId: ctx.auditKey,
    inputs: { ...task.inputs, activeRoot: ctx.activeRoot },
  };
  return runDirectorTask(scoped, options);
}

/** E1-B 账本只读视图（供入口展示与审计核对）。 */
export function readExtractLedger(ctx: WorkContext): ExtractRunLedger | null {
  assertContext(ctx);
  return readLedger(kernelArtifactDir(ctx));
}

// ---- V2 阶段 A2：项目身份、统一事实与用户确认账本辅助方法 ------------------

/** 解析（或复用）上下文绑定的稳定项目/作品/批次身份。 */
export function resolveContextIdentity(ctx: WorkContext, runId?: string): ResolvedWorkIdentity {
  assertContext(ctx);
  if (ctx.identity && !runId) return ctx.identity;
  const resolver = new ProjectIdentityResolver(ctx.activeRoot);
  if (ctx.identity && runId) {
    return resolver.resolveWork({
      projectId: ctx.identity.projectId,
      workId: ctx.identity.workId,
      runId,
    });
  }
  if (ctx.subject.kind === 'reverseItem') {
    return resolver.resolveReverseItem(ctx.subject.id, {
      projectDisplayName: ctx.subject.projectDisplayName,
      workDisplayName: ctx.subject.workDisplayName,
      runId,
    });
  }
  return resolver.resolveWork({
    projectId: ctx.subject.projectId,
    displayName: ctx.subject.name,
    workId: ctx.subject.workId,
    workDisplayName: ctx.subject.workName || '默认作品',
    workKind: 'original_script',
    runId: runId ?? ctx.subject.runId,
  });
}

/** 获取当前上下文作品专属的用户确认账本。 */
export function getConfirmationLedger(ctx: WorkContext): UserConfirmationLedger {
  const identity = resolveContextIdentity(ctx);
  return new UserConfirmationLedger(identity);
}

/** 适配原始剧本并应用当前作品的用户确认账本。 */
export function adaptProjectFacts(
  ctx: WorkContext,
  input: Omit<ProjectScriptInput, 'identity'>,
): { identity: ResolvedWorkIdentity; envelope: UnifiedStoryFactsEnvelope } {
  const identity = resolveContextIdentity(ctx);
  const adapted = ProjectFactsAdapter.adapt({ ...input, identity });
  const ledger = new UserConfirmationLedger(identity);
  const projected = ledger.applyToEnvelope(adapted.envelope);
  if (input.persist !== false) {
    persistFactsEnvelope(identity, projected.envelope);
  }
  return { identity, envelope: projected.envelope };
}

/** 适配反推作品产物并应用当前作品的用户确认账本（严格只读源作品目录）。 */
export function adaptReverseFacts(
  ctx: WorkContext,
  input: Omit<ReverseArtifactsInput, 'identity' | 'activeRoot'> = { itemId: ctx.auditKey },
): { identity: ResolvedWorkIdentity; envelope: UnifiedStoryFactsEnvelope } {
  const identity = resolveContextIdentity(ctx);
  const itemId = input.itemId || (ctx.subject.kind === 'reverseItem' ? ctx.subject.id : ctx.auditKey);
  const adapted = ReverseFactsAdapter.adapt({
    ...input,
    identity,
    activeRoot: ctx.activeRoot,
    itemId,
  });
  const ledger = new UserConfirmationLedger(identity);
  const projected = ledger.applyToEnvelope(adapted.envelope);
  if (input.persist !== false) {
    persistFactsEnvelope(identity, projected.envelope);
  }
  return { identity, envelope: projected.envelope };
}

// ---- V2 阶段 A1 + A2：动态目标规划、统一事实接入与意图保护执行入口 ------------

export interface ExecuteGoalOptions {
  /** 允许离线测试注入隔离注册表；默认使用当前 activeRoot 的统一注册表。 */
  registry?: SkillRegistry;
  /** 可选自定义重规划策略（优先于默认 failurePolicy 重规划执行）。 */
  customReplan?: (result: import('./skill-types.ts').SkillResult, state: DispatcherStepState) => ReplanDecision | undefined;
  /** 单步骤重试上限（Dispatcher 硬顶 <= 2）。 */
  maxRetriesPerStep?: number;
  /** V2 A2：直接传入已构造的统一事实信封。 */
  factsEnvelope?: UnifiedStoryFactsEnvelope;
  /** V2 A2：自动经由 ProjectFactsAdapter 适配原始剧本输入。 */
  scriptInput?: Omit<ProjectScriptInput, 'identity'>;
  /** V2 A2：自动经由 ReverseFactsAdapter 适配反推视频产物。 */
  reverseInput?: Omit<ReverseArtifactsInput, 'identity' | 'activeRoot' | 'itemId'> & { itemId?: string };
  /** V2 A2：显式指定上一版事实信封用于局部作用域增量比对（缺省自动读取磁盘最近一版）。 */
  previousEnvelope?: UnifiedStoryFactsEnvelope | null;
  /** V2 A2：本轮分析产生的候选写入（将经由 UserConfirmationLedger 拦截低权威覆写）。 */
  incomingAnalysisFacts?: IncomingAnalysisFact[];
  /** V2 A2：是否为每集首次生成（控制核心歧义主动集中提问上限 <= 3）。 */
  isFirstEpisodeGeneration?: boolean;
  /** V2 A2：显式启用统一事实/账本管线（即便未传 scriptInput/reverseInput 也读取已有信封与账本）。 */
  useFactsPipeline?: boolean;
  /** V2 A3：可选模型调用器注入（供离线测试注入可控测试桩；缺省走 AIstudio 统一 callStudioTextAI）。 */
  modelInvoker?: unknown;
  /** V2 A3：长剧本分段理解时每片最大场景数（绝不截断）。 */
  maxScenesPerChunk?: number;
  /** V2 A3：全局因果/人物关系变化时强制触发跨场与全局重评。 */
  forceGlobalReeval?: boolean;
  /** V2 S2：可选情绪弧线模型调用器注入（供离线测试注入可控测试桩；缺省走 AIstudio 统一 callStudioTextAI）。 */
  emotionModelInvoker?: unknown;
  /** V2 S2：长作品情绪节拍分段时每段最大场景数（绝不截断）。 */
  maxScenesPerSegment?: number;
  /** V2 S2：显式传入已就绪的上游 S1 StoryUnderstandingGraph（缺省自动从上游步骤或磁盘加载）。 */
  storyUnderstandingGraph?: unknown;
}

export interface ExecuteGoalOutput {
  goal: DirectorGoalSpec;
  planOutput: GoalPlanOutput;
  plan: DirectorPlan;
  run: DirectorRunOutput;
  finalStatus: DirectorRunOutput['finalStatus'];
  outputs: Record<string, unknown>;
  skippedSteps: SkippedPlanStep[];
  replanCount: number;
  replanHistory: ReplanRecord[];
  blockedReasons: string[];
  auditFilePath?: string;
  /** V2 A2：本次执行绑定的项目/作品/批次身份。 */
  identity?: ResolvedWorkIdentity;
  /** V2 A2：经过确认账本保护与投影后的统一事实信封。 */
  factsEnvelope?: UnifiedStoryFactsEnvelope;
  /** V2 A2：局部增量作用域比对结果。 */
  scopeDiff?: { affectedScopes: string[]; unaffectedScopes: string[]; changedKeys: string[] };
  /** V2 A2：核心/次要歧义门禁评估结果。 */
  ambiguityGate?: AmbiguityGateResult;
  /** V2 A2：用户确认账本生效摘要。 */
  confirmationSummary?: {
    ledgerVersion: number;
    activeCount: number;
    blockedOverridesCount: number;
  };
}

/**
 * 依据当前事实信封的 scopeDigests 刷新调用方传入的 existingArtifacts 有效状态：
 * - 若已有工件携带 hash 且与当前 scopeDigests[scopeKey] 一致 → 保持 FRESH；
 * - 若 hash 不一致或命中 affectedScopes → 自动置为 STALE，触发精准局部重算；
 * - 未受影响作用域保持 FRESH。
 */
function reconcileArtifactFreshnessWithEnvelope(
  artifacts: ArtifactStateEntry[] | undefined,
  envelope: UnifiedStoryFactsEnvelope,
  affectedScopes: string[] | undefined,
): ArtifactStateEntry[] | undefined {
  if (!artifacts || artifacts.length === 0) return artifacts;
  const affectedSet = new Set(affectedScopes ?? []);
  return artifacts.map((art) => {
    const scopeKey = art.scopeKey;
    if (scopeKey && affectedSet.has(scopeKey)) {
      return { ...art, status: 'STALE' };
    }
    if (scopeKey && art.hash && envelope.scopeDigests[scopeKey]) {
      const stillFresh = art.hash === envelope.scopeDigests[scopeKey];
      return { ...art, status: stillFresh ? 'FRESH' : 'STALE' };
    }
    if (!scopeKey && art.hash && envelope.scopeDigests.WORK) {
      const stillFresh = art.hash === envelope.scopeDigests.WORK;
      return { ...art, status: stillFresh ? 'FRESH' : 'STALE' };
    }
    return art;
  });
}

/**
 * DirectorKernel 统一动态目标执行入口（V2 阶段 A1 + A2）。
 *
 * 完整链路：
 *   上下文校验 → 项目/作品/批次身份解析 → 统一事实适配（剧本/反推/双源）
 *   → 用户确认账本保护投影（拦截低权威静默覆写）→ 作用域增量差异计算
 *   → 已有工件有效性判定 → 核心歧义门禁（阻断未确认核心歧义，不猜测）
 *   → A1 动态规划器生成最小 DAG → 纯图执行器 Dispatcher 执行 + 动态重规划 + 审计落盘。
 */
export async function executeGoal(
  ctx: WorkContext,
  goalSpec: DirectorGoalSpec,
  options: ExecuteGoalOptions = {},
): Promise<ExecuteGoalOutput> {
  assertContext(ctx);
  const registry = options.registry ?? buildRegistry(ctx.activeRoot);

  const shouldEngageA2 = Boolean(
    ctx.identity ||
      options.factsEnvelope ||
      options.scriptInput ||
      options.reverseInput ||
      options.incomingAnalysisFacts?.length ||
      options.useFactsPipeline,
  );

  let identity: ResolvedWorkIdentity | undefined;
  let factsEnvelope: UnifiedStoryFactsEnvelope | undefined;
  let scopeDiff: { affectedScopes: string[]; unaffectedScopes: string[]; changedKeys: string[] } | undefined;
  let ambiguityGate: AmbiguityGateResult | undefined;
  let confirmationSummary: ExecuteGoalOutput['confirmationSummary'];
  let effectiveGoalSpec: DirectorGoalSpec = goalSpec;

  if (shouldEngageA2) {
    identity = resolveContextIdentity(ctx);
    const previousEnvelope =
      options.previousEnvelope !== undefined ? options.previousEnvelope : loadLatestFactsEnvelope(identity);

    let rawEnvelope = options.factsEnvelope;
    if (!rawEnvelope) {
      const hasScript = Boolean(options.scriptInput);
      const hasReverse = Boolean(options.reverseInput);
      if (hasScript && hasReverse) {
        const s = ProjectFactsAdapter.adapt({ ...options.scriptInput!, identity, persist: false }).envelope;
        const revItemId =
          options.reverseInput!.itemId ||
          (ctx.subject.kind === 'reverseItem' ? ctx.subject.id : identity.reverseItemId || ctx.auditKey);
        const r = ReverseFactsAdapter.adapt({
          ...options.reverseInput!,
          identity,
          activeRoot: ctx.activeRoot,
          itemId: revItemId,
          persist: false,
        }).envelope;
        rawEnvelope = mergeScriptAndReverseEnvelopes(s, r);
      } else if (hasScript) {
        rawEnvelope = ProjectFactsAdapter.adapt({ ...options.scriptInput!, identity, persist: false }).envelope;
      } else if (hasReverse) {
        const revItemId =
          options.reverseInput!.itemId ||
          (ctx.subject.kind === 'reverseItem' ? ctx.subject.id : identity.reverseItemId || ctx.auditKey);
        rawEnvelope = ReverseFactsAdapter.adapt({
          ...options.reverseInput!,
          identity,
          activeRoot: ctx.activeRoot,
          itemId: revItemId,
          persist: false,
        }).envelope;
      } else if (previousEnvelope) {
        rawEnvelope = previousEnvelope;
      }
    }

    const ledger = new UserConfirmationLedger(identity);
    if (rawEnvelope) {
      const projected = ledger.applyToEnvelope(rawEnvelope, options.incomingAnalysisFacts ?? []);
      factsEnvelope = projected.envelope;
      persistFactsEnvelope(identity, factsEnvelope);

      confirmationSummary = {
        ledgerVersion: ledger.ledgerVersion,
        activeCount: ledger.listActive().length,
        blockedOverridesCount: projected.blockedOverrides.length,
      };

      // 计算与上一版事实信封的局部增量差异
      scopeDiff = diffEnvelopeScopes(previousEnvelope, factsEnvelope);

      // 把用户修改/事实变化转化为最小受影响 scope（不波及未改动场景）
      const derivedAffectedScopes =
        goalSpec.affectedScopes && goalSpec.affectedScopes.length > 0
          ? goalSpec.affectedScopes
          : previousEnvelope && scopeDiff.affectedScopes.length > 0
            ? scopeDiff.affectedScopes
            : undefined;

      const reconciledArtifacts = reconcileArtifactFreshnessWithEnvelope(
        goalSpec.existingArtifacts,
        factsEnvelope,
        derivedAffectedScopes,
      );

      const resolvedCapabilities = resolveGoalCapabilities({ ...goalSpec, factsEnvelope });
      ambiguityGate = evaluateAmbiguitiesForGoal(factsEnvelope, {
        resolvedCapabilities,
        affectedScopes: derivedAffectedScopes,
        isFirstEpisodeGeneration: options.isFirstEpisodeGeneration,
      });

      const resolvedInputType: DirectorInputType =
        goalSpec.inputType ||
        (factsEnvelope.sourceSummary.primaryInputKind === 'reverse_video'
          ? 'reverse_video'
          : factsEnvelope.sourceSummary.primaryInputKind === 'hybrid'
            ? 'hybrid'
            : 'original_script');

      effectiveGoalSpec = {
        ...goalSpec,
        inputType: resolvedInputType,
        ...(derivedAffectedScopes ? { affectedScopes: derivedAffectedScopes } : {}),
        ...(reconciledArtifacts ? { existingArtifacts: reconciledArtifacts } : {}),
        factsEnvelope,
        blockingAmbiguities: ambiguityGate.blockingAmbiguities,
        deferredAmbiguities: ambiguityGate.deferredSecondaryAmbiguities,
      };
    } else {
      confirmationSummary = {
        ledgerVersion: ledger.ledgerVersion,
        activeCount: ledger.listActive().length,
        blockedOverridesCount: 0,
      };
    }
  }

  const planOutput = planGoal(effectiveGoalSpec, registry);

  const taskId = effectiveGoalSpec.taskId || `goal_${effectiveGoalSpec.goalType.toLowerCase()}_${Date.now()}`;
  const task: DirectorTask = {
    taskId,
    itemId: ctx.auditKey,
    taskType: effectiveGoalSpec.goalType,
    intent: effectiveGoalSpec.intent,
    constraints: [...(effectiveGoalSpec.constraints ?? []), ...planOutput.resolvedCapabilities],
    inputs: {
      ...(effectiveGoalSpec.inputs ?? {}),
      activeRoot: ctx.activeRoot,
      goalType: effectiveGoalSpec.goalType,
      inputType: effectiveGoalSpec.inputType,
      ...(effectiveGoalSpec.affectedScopes ? { affectedScopes: effectiveGoalSpec.affectedScopes } : {}),
      ...(identity ? { workIdentity: identity } : {}),
      ...(factsEnvelope ? { factsEnvelope } : {}),
      ...(ambiguityGate ? { ambiguityGate } : {}),
      ...(confirmationSummary ? { confirmationSummary } : {}),
      ...(options.modelInvoker !== undefined ? { modelInvoker: options.modelInvoker } : {}),
      ...(options.maxScenesPerChunk !== undefined ? { maxScenesPerChunk: options.maxScenesPerChunk } : {}),
      ...(options.forceGlobalReeval !== undefined ? { forceGlobalReeval: options.forceGlobalReeval } : {}),
      ...(options.emotionModelInvoker !== undefined ? { emotionModelInvoker: options.emotionModelInvoker } : {}),
      ...(options.maxScenesPerSegment !== undefined ? { maxScenesPerSegment: options.maxScenesPerSegment } : {}),
      ...(options.storyUnderstandingGraph !== undefined
        ? { storyUnderstandingGraph: options.storyUnderstandingGraph }
        : {}),
    },
  };

  const replanner = createKernelReplanner(effectiveGoalSpec, {
    customReplan: options.customReplan,
  });

  const run = await runDirectorTask(task, {
    registry,
    plan: planOutput.plan,
    initialOutputs: planOutput.initialOutputs,
    maxReplanCount: planOutput.maxReplanCount,
    maxRetriesPerStep: options.maxRetriesPerStep,
    onStepComplete: replanner,
  });

  return {
    goal: effectiveGoalSpec,
    planOutput,
    plan: run.plan,
    run,
    finalStatus: run.finalStatus,
    outputs: run.outputs,
    skippedSteps: run.skippedSteps,
    replanCount: run.replanCount,
    replanHistory: run.replanHistory,
    blockedReasons: run.blockedReasons,
    auditFilePath: run.auditFilePath,
    ...(identity ? { identity } : {}),
    ...(factsEnvelope ? { factsEnvelope } : {}),
    ...(scopeDiff ? { scopeDiff } : {}),
    ...(ambiguityGate ? { ambiguityGate } : {}),
    ...(confirmationSummary ? { confirmationSummary } : {}),
  };
}

export const DirectorKernel = {
  buildWorkContext,
  assertContext,
  resolveContextIdentity,
  getConfirmationLedger,
  adaptProjectFacts,
  adaptReverseFacts,
  capabilities,
  ensureFacts,
  extractWorkModel,
  readWorkModel,
  readExtractLedger,
  runTask,
  executeGoal,
} as const;

export type {
  AmbiguityGateResult,
  ArtifactStateEntry,
  DirectorGoalSpec,
  DirectorGoalType,
  DirectorInputType,
  GoalPlanOutput,
  IncomingAnalysisFact,
  ProjectScriptInput,
  ResolveWorkOptions,
  ResolvedWorkIdentity,
  ReverseArtifactsInput,
  UnifiedStoryFactsEnvelope,
};

export const KERNEL_BUDGET_BYTES = E1B_BUDGET_BYTES;
