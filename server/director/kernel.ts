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
  type RunOptions as DispatchRunOptions,
} from './dispatcher.ts';
import type { DirectorTask } from './skill-types.ts';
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
  | { kind: 'reverseItem'; id: string }
  | { kind: 'project'; name: string };

export interface WorkContext {
  mode: WorkMode;
  activeRoot: string;
  subject: WorkSubject;
  /** 审计与落盘归属键：reverseItem → 作品 id；project → 项目名。 */
  auditKey: string;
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
  const auditKey = subject.kind === 'reverseItem' ? assertSafeKey(subject.id, '作品 id') : assertSafeKey(subject.name, '项目名');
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

export function assertContext(ctx: WorkContext): void {
  if (!ctx || !ctx.activeRoot || !ctx.auditKey) throw new KernelError('INVALID_CONTEXT', '上下文不完整');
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

export const KERNEL_BUDGET_BYTES = E1B_BUDGET_BYTES;
