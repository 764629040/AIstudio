/**
 * 局部 AI 导演 · 提案记录与安全校验（阶段三批 1 补验收）。
 *
 * 目的：防止客户端随意构造 revisedPrompt 直接写入正式作品。
 * - 提案在生成成功时落盘：记录作品/镜头/目标类型/原始提示词指纹/方案内容/状态。
 * - 应用时必须凭 proposalId 取回服务端记录，逐项核验归属、状态与指纹。
 * - 记录只追加状态流转：pending → applied | rejected；不接受客户端回写成功状态。
 *
 * 隔离：提案文件按作品目录隔离，跨作品读取直接拒绝。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveReverseLabRootDir, assertSafeReverseStorageId } from '../reverse-storage.ts';
import type { ShotRevisionProposal } from './skills/shot-revision.skill.ts';
import type { PromptTarget } from './skills/shot-revision.skill.ts';
import type { BoundaryReport } from './shot-boundary.ts';
import type { ConsistencyReport } from './skills/consistency-core.ts';

export type ProposalStatus =
  | 'pending'
  | 'applying'
  | 'applied'
  | 'rejected'
  | 'blocked'
  | 'failed'
  | 'insufficient_evidence'
  | 'needs_recovery';

/** 应用操作所处阶段，用于崩溃后判断事务推进到哪一步。 */
export type ProposalPhase = 'claimed' | 'written' | 'snapshotted' | 'completed';

export interface ProposalEvidence {
  /** 申领时作品目录下的快照文件数量基线，用于恢复时判断是否新增了 AI 快照。 */
  baselineSnapshotCount: number;
  claimedAt: string;
}

export interface LocalProposalRecord {
  proposalId: string;
  itemId: string;
  shotKey: string;
  target: PromptTarget;
  /** 提案生成时目标提示词的内容指纹（sha256，归一化后）。 */
  originalFingerprint: string;
  /** 提案生成时的目标提示词原文（留痕，不参与应用写入）。 */
  originalPrompt: string;
  proposal: ShotRevisionProposal;
  status: ProposalStatus;
  createdAt: string;
  /** 提案来源：本次修改 / 为消除跨字段冲突而提出的同步修正建议。 */
  origin?: 'revision' | 'crossfield_fix';
  /** 同步修正建议所对应的一次修改提案。 */
  sourceProposalId?: string;
  /** 生成时登记的结构化意图边界（改什么/保留什么/未授权什么）。 */
  intent?: {
    mustChange: string[];
    mustPreserve: string[];
    notAuthorized: string[];
  };
  /** 后端越权校验结果；非 OK 时禁止应用。 */
  boundary?: BoundaryReport;
  /** 修改后跨字段一致性复核结果（只作报告，不驱动写入）。 */
  crossfield?: ConsistencyReport | null;
  decidedAt?: string;
  applyResult?: {
    appliedShotIds: string[];
    skippedConfirmedShotIds: string[];
  };
  failureReason?: string;
  /** 本次应用操作的唯一标识，关联提案/作品/镜头/目标字段。 */
  operationId?: string;
  /** 事务阶段：申领 → 写入 → 快照 → 完成。 */
  phase?: ProposalPhase;
  /** 恢复判断所依据的持久化证据。 */
  evidence?: ProposalEvidence;
  /** 进入待人工恢复状态的原因。 */
  recoveryNote?: string;
}

/** 归一化后取指纹，避免空白差异造成误判。 */
export function fingerprintPrompt(text: string): string {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

function proposalDir(activeRoot: string): string {
  const labRoot = resolveReverseLabRootDir(activeRoot).rootDir;
  const dir = path.join(labRoot, '_director_proposals');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function proposalPath(activeRoot: string, proposalId: string): string {
  assertSafeReverseStorageId(proposalId);
  return path.join(proposalDir(activeRoot), `${proposalId}.json`);
}

/** 提案的额外登记信息（意图边界、越权校验、跨字段复核、来源）。均为留痕用途，不改变应用语义。 */
export interface ProposalExtras {
  origin?: 'revision' | 'crossfield_fix';
  sourceProposalId?: string;
  intent?: { mustChange: string[]; mustPreserve: string[]; notAuthorized: string[] };
  boundary?: BoundaryReport;
  crossfield?: ConsistencyReport | null;
}

export function savePendingProposal(
  activeRoot: string,
  meta: { itemId: string; shotKey: string; target: PromptTarget; originalPrompt: string },
  proposal: ShotRevisionProposal,
  extras?: ProposalExtras,
): string {
  const proposalId = `prop-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const record: LocalProposalRecord = {
    proposalId,
    itemId: assertSafeReverseStorageId(meta.itemId),
    shotKey: meta.shotKey,
    target: meta.target,
    originalFingerprint: fingerprintPrompt(meta.originalPrompt),
    originalPrompt: meta.originalPrompt,
    proposal,
    status: 'pending',
    createdAt: new Date().toISOString(),
    ...(extras?.origin ? { origin: extras.origin } : {}),
    ...(extras?.sourceProposalId ? { sourceProposalId: extras.sourceProposalId } : {}),
    ...(extras?.intent ? { intent: extras.intent } : {}),
    ...(extras?.boundary ? { boundary: extras.boundary } : {}),
    ...(extras?.crossfield !== undefined ? { crossfield: extras.crossfield } : {}),
  };
  fs.writeFileSync(proposalPath(activeRoot, proposalId), JSON.stringify(record, null, 2), 'utf8');
  return proposalId;
}

export function loadProposal(activeRoot: string, proposalId: string): LocalProposalRecord {
  const filePath = proposalPath(activeRoot, proposalId);
  if (!fs.existsSync(filePath)) throw new LocalProposalError('PROPOSAL_NOT_FOUND', '提案不存在或已失效，请重新生成修改建议');
  const record = JSON.parse(fs.readFileSync(filePath, 'utf8')) as LocalProposalRecord;
  if (record.proposalId !== proposalId) {
    throw new LocalProposalError('PROPOSAL_NOT_FOUND', '提案记录与标识不一致');
  }
  return record;
}

function persist(activeRoot: string, record: LocalProposalRecord): void {
  const tmp = `${proposalPath(activeRoot, record.proposalId)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8');
  fs.renameSync(tmp, proposalPath(activeRoot, record.proposalId));
}

export function markProposalApplied(
  activeRoot: string,
  proposalId: string,
  applyResult: { appliedShotIds: string[]; skippedConfirmedShotIds: string[] },
): void {
  const record = loadProposal(activeRoot, proposalId);
  record.status = 'applied';
  record.decidedAt = new Date().toISOString();
  record.applyResult = applyResult;
  persist(activeRoot, record);
}

export function markProposalRejected(activeRoot: string, proposalId: string, reason: string): void {
  const record = loadProposal(activeRoot, proposalId);
  record.status = 'rejected';
  record.decidedAt = new Date().toISOString();
  record.failureReason = reason;
  persist(activeRoot, record);
}

/**
 * 进程内处理中标记集合。
 * 边界说明：这只是单进程内的互斥标记，不是跨进程原子锁；多进程/多实例部署时，
 * 两个进程仍可能同时读到 pending，需要文件锁（flock）或数据库乐观锁兜底。
 */
const inFlightProposalIds = new Set<string>();

export function isProposalInFlight(proposalId: string): boolean {
  return inFlightProposalIds.has(proposalId);
}

export function markProposalInFlight(proposalId: string): void {
  inFlightProposalIds.add(proposalId);
}

export function releaseProposalInFlight(proposalId: string): void {
  inFlightProposalIds.delete(proposalId);
}

/**
 * 应用权申领（CAS 占位）：仅 pending 提案可被申领，原子落盘为 applying。
 * 必须在作品写入之前调用，使后续并发请求读到非 pending 状态而被拒绝，
 * 避免「先通过状态检查、写完作品后才翻转状态」的 TOCTOU 窗口。
 * 同时建立本次操作的 operationId 与阶段证据（申领时快照基线数量）。
 */
export function claimProposalForApply(
  activeRoot: string,
  proposalId: string,
  baselineSnapshotCount: number,
): LocalProposalRecord {
  const record = loadProposal(activeRoot, proposalId);
  if (record.status === 'applied') {
    throw new LocalProposalError('ALREADY_APPLIED', '该提案已应用，请勿重复提交');
  }
  if (record.status === 'rejected') {
    throw new LocalProposalError('REJECTED_PROPOSAL', '该提案已被拒绝，不能再次应用');
  }
  if (record.status === 'applying') {
    throw new LocalProposalError('ALREADY_APPLIED', '该提案正在处理中，请勿重复提交');
  }
  if (record.status === 'needs_recovery') {
    throw new LocalProposalError('NEEDS_RECOVERY', '该提案处于待人工恢复状态，不能再次应用');
  }
  if (record.status !== 'pending') {
    throw new LocalProposalError('INVALID_PROPOSAL', '提案未成功生成，状态不可应用');
  }
  if (!record.proposal?.revisedPrompt?.trim()) {
    throw new LocalProposalError('INVALID_PROPOSAL', '提案内容无效，不能应用');
  }
  record.status = 'applying';
  record.failureReason = undefined;
  record.operationId = `op-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  record.phase = 'claimed';
  record.evidence = { baselineSnapshotCount, claimedAt: new Date().toISOString() };
  persist(activeRoot, record);
  return record;
}

/** 作品与快照持久化完成后、落账前，记录事务阶段。 */
export function markProposalPhaseWritten(activeRoot: string, proposalId: string): void {
  const record = loadProposal(activeRoot, proposalId);
  record.phase = 'written';
  persist(activeRoot, record);
}

/** 无法判定事务结果时进入待人工恢复状态，禁止自动重试。 */
export function markProposalNeedsRecovery(activeRoot: string, proposalId: string, reason: string): void {
  const record = loadProposal(activeRoot, proposalId);
  record.status = 'needs_recovery';
  record.recoveryNote = reason;
  persist(activeRoot, record);
}

/** 申领后、作品写入前校验失败：把占位回滚为 pending，避免提案被永久卡死。 */
export function rollbackClaimToPending(activeRoot: string, proposalId: string, reason: string): void {
  const record = loadProposal(activeRoot, proposalId);
  if (record.status !== 'applying') return;
  record.status = 'pending';
  record.phase = undefined;
  record.failureReason = reason;
  persist(activeRoot, record);
}

/** 列出落盘的全部提案记录（启动恢复扫描用；损坏文件跳过并返回空数组侧的调用方判断）。 */
export function listProposalRecords(activeRoot: string): LocalProposalRecord[] {
  const dir = proposalDir(activeRoot);
  if (!fs.existsSync(dir)) return [];
  const out: LocalProposalRecord[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const record = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as LocalProposalRecord;
      if (record && record.proposalId) out.push(record);
    } catch {
      // 损坏的提案文件跳过，不在恢复阶段抛错中断启动。
    }
  }
  return out;
}

/** 崩溃恢复对账：把已落盘为 applied 的结果补写审计（不回写作品、不新增快照）。 */
export function reconcileMarkApplied(
  activeRoot: string,
  proposalId: string,
  applyResult: { appliedShotIds: string[]; skippedConfirmedShotIds: string[] },
  note?: string,
): void {
  const record = loadProposal(activeRoot, proposalId);
  record.status = 'applied';
  record.phase = 'completed';
  record.decidedAt = new Date().toISOString();
  record.applyResult = applyResult;
  if (note) record.failureReason = note;
  persist(activeRoot, record);
}

/** 应用安全校验失败的结构化错误，路由层据此返回明确状态码。 */
export class LocalProposalError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'LocalProposalError';
    this.code = code;
  }
}
