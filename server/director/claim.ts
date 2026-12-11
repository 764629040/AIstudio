/**
 * 整体导演 · E1-C 分配凭据 AllocClaim（B-01 切片 1）。
 *
 * 契约来源：E1C-17（Amd07）§1.3 / §1.3a / §1.3b / §1.4 / §1.5、E1C-09 v6 规则 1–2c。
 *
 * 硬约束：
 * - **内容即凭据，名字只是索引**：进入身份判定的前提是内容完整、可解析、字段齐全、
 *   名内容五项一致、并取得完整 hostId 且与当前主机相同；缺一项即 OWNERSHIP_UNVERIFIABLE。
 * - `hh16` 只作关联键与一致性交叉校验，绝不代替完整 hostId，绝不参与死亡证明。
 * - claim 只增不改：`O_CREAT|O_EXCL` 直接落最终名，单次写全内容，不走 tmp+rename；
 *   任何情况下不得回删、改名、补写。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  hostHash16,
  isIsoMs,
  normalizeHostId,
  parseCompactStamp,
  toCompactStamp,
  type StartPrecision,
} from './proc-identity.ts';

export const CLAIM_SCHEMA = 'alloc-claim/v1' as const;

/** `v<N>.intent.claim.<hh16>.<pid>.<stamp>.<prec>` */
export const CLAIM_NAME_RE =
  /^v([1-9][0-9]{0,9})\.intent\.claim\.([0-9a-f]{16})\.([1-9][0-9]{0,9})\.(\d{8}T\d{9})\.([msu])$/;

export const PRECISION_TO_CHAR: Record<StartPrecision, 'm' | 's' | 'u'> = {
  ms: 'm',
  s: 's',
  unknown: 'u',
};

export const CHAR_TO_PRECISION: Record<'m' | 's' | 'u', StartPrecision> = {
  m: 'ms',
  s: 's',
  u: 'unknown',
};

export interface ClaimContent {
  schema: typeof CLAIM_SCHEMA;
  N: number;
  hostId: string;
  hostIdHash16: string;
  pid: number;
  pidStartTime: string; // ISO ms `Z` 或 'UNKNOWN'
  pidStartPrecision: StartPrecision;
  holderId: string;
  runId: string;
  createdAt: string;
}

export interface ParsedClaimName {
  N: number;
  hh16: string;
  pid: number;
  stamp: string;
  prec: 'm' | 's' | 'u';
}

export type ClaimReason =
  | 'name_invalid'
  | 'content_missing'
  | 'content_unparseable'
  | 'field_missing'
  | 'field_invalid'
  | 'name_mismatch'
  | 'host_unavailable'
  | 'other_host'
  | 'host_hash_mismatch';

export type ClaimVerdict =
  | { ok: true; code: 'IDENTITY_VERIFIED'; claim: ClaimContent; name: ParsedClaimName; normalizedHostId: string }
  | { ok: false; code: 'OWNERSHIP_UNVERIFIABLE'; reason: ClaimReason; detail?: string };

const CONTENT_FIELDS = [
  'schema',
  'N',
  'hostId',
  'hostIdHash16',
  'pid',
  'pidStartTime',
  'pidStartPrecision',
  'holderId',
  'runId',
  'createdAt',
] as const;

export function claimName(N: number, identity: {
  hostId: string;
  pid: number;
  pidStartTime: string;
  pidStartPrecision: StartPrecision;
}): string | null {
  if (!Number.isInteger(N) || N < 1) return null;
  const hh16 = hostHash16(identity.hostId);
  const stamp = toCompactStamp(identity.pidStartTime === 'UNKNOWN' ? 'UNKNOWN' : identity.pidStartTime);
  if (!hh16 || !stamp) return null;
  const prec = PRECISION_TO_CHAR[identity.pidStartPrecision];
  if (!Number.isInteger(identity.pid) || identity.pid < 1) return null;
  const name = `v${N}.intent.claim.${hh16}.${identity.pid}.${stamp}.${prec}`;
  return CLAIM_NAME_RE.test(name) ? name : null;
}

export function parseClaimName(name: string): ParsedClaimName | null {
  const m = CLAIM_NAME_RE.exec(name);
  if (!m) return null;
  return {
    N: Number(m[1]),
    hh16: m[2],
    pid: Number(m[3]),
    stamp: m[4],
    prec: m[5] as 'm' | 's' | 'u',
  };
}

/** 规范化序列化：固定字段顺序、无空白、UTF-8。用于"一次写全"与内容 SHA 复核。 */
export function serializeClaim(claim: ClaimContent): string {
  const ordered: Record<string, unknown> = {};
  for (const key of CONTENT_FIELDS) ordered[key] = claim[key];
  return JSON.stringify(ordered);
}

export function claimContentSha256(claim: ClaimContent): string {
  return crypto.createHash('sha256').update(serializeClaim(claim), 'utf8').digest('hex');
}

function parseContent(raw: string): ClaimContent | ClaimVerdict {
  if (!raw || raw.trim() === '') {
    return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'content_missing' };
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'content_unparseable' };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'content_unparseable' };
  }
  const record = value as Record<string, unknown>;
  for (const key of CONTENT_FIELDS) {
    if (!(key in record) || record[key] === undefined || record[key] === null) {
      return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'field_missing', detail: key };
    }
  }
  const claim = record as unknown as ClaimContent;
  if (claim.schema !== CLAIM_SCHEMA) return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'field_invalid', detail: 'schema' };
  if (!Number.isInteger(claim.N) || claim.N < 1) return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'field_invalid', detail: 'N' };
  if (typeof claim.hostId !== 'string' || !normalizeHostId(claim.hostId)) {
    return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'field_invalid', detail: 'hostId' };
  }
  if (typeof claim.hostIdHash16 !== 'string' || !/^[0-9a-f]{16}$/.test(claim.hostIdHash16)) {
    return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'field_invalid', detail: 'hostIdHash16' };
  }
  if (!Number.isInteger(claim.pid) || claim.pid < 1) return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'field_invalid', detail: 'pid' };
  if (!['ms', 's', 'unknown'].includes(claim.pidStartPrecision)) {
    return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'field_invalid', detail: 'pidStartPrecision' };
  }
  const startOk =
    claim.pidStartTime === 'UNKNOWN'
      ? claim.pidStartPrecision === 'unknown'
      : isIsoMs(claim.pidStartTime) && claim.pidStartPrecision !== 'unknown';
  if (!startOk) return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'field_invalid', detail: 'pidStartTime' };
  if (typeof claim.holderId !== 'string' || !claim.holderId.trim()) {
    return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'field_invalid', detail: 'holderId' };
  }
  if (typeof claim.runId !== 'string' || !claim.runId.trim()) {
    return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'field_invalid', detail: 'runId' };
  }
  if (!isIsoMs(claim.createdAt)) return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'field_invalid', detail: 'createdAt' };
  return claim;
}

/**
 * 名 × 内容 × 本机身份四道闸门（顺序固定，前一道不过立即返回）：
 * ① 内容完整性 → ② 名内容五项一致性 → ③ 取到完整 hostId 并与本机相同 → ④ 时序由调用方另判。
 */
export function verifyClaim(input: {
  name: string;
  raw: string;
  currentHostId: string | null;
}): ClaimVerdict {
  const name = parseClaimName(input.name);
  if (!name) return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'name_invalid' };

  const parsed = parseContent(input.raw);
  if ('ok' in parsed) return parsed;
  const claim = parsed;

  // ② 五项一致：N / hh16 / pid / stamp / prec
  if (claim.N !== name.N) return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'name_mismatch', detail: 'N' };
  if (claim.hostIdHash16 !== name.hh16) {
    return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'name_mismatch', detail: 'hostIdHash16' };
  }
  const recomputed = hostHash16(claim.hostId);
  if (!recomputed || recomputed !== claim.hostIdHash16) {
    return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'host_hash_mismatch' };
  }
  if (claim.pid !== name.pid) return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'name_mismatch', detail: 'pid' };

  const expectedStamp = toCompactStamp(claim.pidStartTime);
  if (!expectedStamp || expectedStamp !== name.stamp) {
    return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'name_mismatch', detail: 'stamp' };
  }
  const parsedStamp = parseCompactStamp(name.stamp);
  if (!parsedStamp) return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'name_mismatch', detail: 'stamp' };
  if (CHAR_TO_PRECISION[name.prec] !== claim.pidStartPrecision) {
    return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'name_mismatch', detail: 'prec' };
  }

  // ③ 同机：只用完整 hostId，`hh16` 不参与
  const current = normalizeHostId(input.currentHostId);
  if (!current) return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'host_unavailable' };
  const claimHost = normalizeHostId(claim.hostId);
  if (!claimHost || claimHost !== current) {
    return { ok: false, code: 'OWNERSHIP_UNVERIFIABLE', reason: 'other_host' };
  }

  return {
    ok: true,
    code: 'IDENTITY_VERIFIED',
    claim,
    name,
    normalizedHostId: current,
  };
}

export interface CreateClaimResult {
  path: string;
  name: string;
  contentSha256: string;
  /** 已存在同编号 claim（只增不改，不覆盖）。 */
  existed: boolean;
}

export type ClaimWriteStage =
  | 'claim_open_failed'
  | 'claim_write_failed'
  | 'claim_file_fsync_failed'
  | 'claim_dir_fsync_failed';

/**
 * claim 写入失败的显式分类。
 * 关键约束：任何失败都**不得 unlink / truncate / rename** 已创建的 claim；
 * `durable` 说明失败时刻的持久化程度，供上层决定"停手"还是"继续观察"。
 */
export class ClaimWriteError extends Error {
  readonly stage: ClaimWriteStage;
  readonly claimPath: string;
  readonly durable: 'nothing' | 'unknown' | 'file_durable';
  readonly detail: string;

  constructor(stage: ClaimWriteStage, claimPath: string, durable: ClaimWriteError['durable'], detail: string) {
    super(`${stage}: ${detail}`);
    this.name = 'ClaimWriteError';
    this.stage = stage;
    this.claimPath = claimPath;
    this.durable = durable;
    this.detail = detail;
  }
}

export interface ClaimWriteHooks {
  /** 仅供受控崩溃注入：在各阶段之间同步回调。 */
  afterOpen?: () => void;
  afterWrite?: () => void;
  afterFileSync?: () => void;
  afterDirSync?: () => void;
}

/**
 * 创建 claim：`O_CREAT|O_EXCL` 落最终名（不走 tmp+rename），单次写全内容，
 * fsync(file) → fsync(dir)。已存在则返回 existed=true 且不改动原文件。
 * 任一阶段失败抛 ClaimWriteError，残留原样保留（内容不完整 → 上层 UNVERIFIABLE）。
 */
export function createClaim(dir: string, claim: ClaimContent, hooks: ClaimWriteHooks = {}): CreateClaimResult {
  const name = claimName(claim.N, {
    hostId: claim.hostId,
    pid: claim.pid,
    pidStartTime: claim.pidStartTime,
    pidStartPrecision: claim.pidStartPrecision,
  });
  if (!name) throw new Error('CLAIM_NAME_INVALID');
  const filePath = path.join(dir, name);

  makeDirs(dir);
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'wx');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return { path: filePath, name, contentSha256: claimContentSha256(claim), existed: true };
    }
    throw new ClaimWriteError('claim_open_failed', filePath, 'nothing', (error as Error).message);
  }

  const payload = serializeClaim(claim);
  try {
    try {
      hooks.afterOpen?.();
      fs.writeSync(fd, payload, 0, 'utf8');
      hooks.afterWrite?.();
    } catch (error) {
      throw new ClaimWriteError('claim_write_failed', filePath, 'unknown', (error as Error).message);
    }
    try {
      fs.fsyncSync(fd);
      hooks.afterFileSync?.();
    } catch (error) {
      throw new ClaimWriteError('claim_file_fsync_failed', filePath, 'unknown', (error as Error).message);
    }
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }

  try {
    fsyncDir(dir);
    hooks.afterDirSync?.();
  } catch (error) {
    throw new ClaimWriteError('claim_dir_fsync_failed', filePath, 'file_durable', (error as Error).message);
  }

  return { path: filePath, name, contentSha256: claimContentSha256(claim), existed: false };
}

function makeDirs(dir: string): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function fsyncDir(dir: string): void {
  const fd = fs.openSync(dir, 'r');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
