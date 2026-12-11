/**
 * 整体导演 · E1-C 运行所有权与版本分配（B-01 切片 2）。
 *
 * 契约来源：E1C-13（Amd03 四级权威）、E1C-14（Amd04 A1–A6 / R1–R6）、
 * E1C-15（Amd05 baseSeq / tmp 生命周期）、E1C-17（Amd07 claim 与 C0–C5）。
 *
 * 权威划分（不得互换）：
 * - `run.json`：唯一运行所有权权威（runId / holderId / epoch / publishSeq）。
 * - `current_run.json`：唯一发布权威（本切片不读写，只在 recover 报告里只读探测）。
 * - `owner.lock`：仅提示，不参与任何判定。
 * - `ctrl.lock`：仅互斥令牌，`O_EXCL` 创建；存在即 PUBLISH_BUSY，不按锁龄抢占。
 * - Guard = `{runId, epoch}`，不含 gen。
 *
 * 硬约束：任何 `OWNERSHIP_UNVERIFIABLE` / `ALLOC_NUMBER_UNVERIFIABLE` 路径一律零动作；
 * 不得以 mtime / ctime / 年龄 / 锁龄 / 心跳推断死亡；max 含 claim，不含 `work-model.v*.tmp`。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  CLAIM_NAME_RE,
  createClaim,
  verifyClaim,
  type ClaimContent,
  type ClaimWriteHooks,
} from './claim.ts';
import {
  hostHash16,
  judgeOwner,
  normalizeHostId,
  readHostIdentity,
  readPidStartTime,
  type StartPrecision,
} from './proc-identity.ts';

export const RUN_SCHEMA = 'run/v1' as const;
export const ALLOC_INTENT_SCHEMA = 'alloc/v2' as const;
export const ALLOC_DIR_NAME = '.alloc' as const;
export const INTENT_NAME_RE = /^v([1-9][0-9]{0,9})\.intent$/;
export const TMP_NAME_RE = /^v([1-9][0-9]{0,9})\.intent\.tmp$/;

export type OwnershipErrorCode =
  | 'ALLOC_NUMBER_UNVERIFIABLE'
  | 'OWNERSHIP_UNVERIFIABLE'
  | 'OWNERSHIP_HELD'
  | 'PUBLISH_BUSY'
  | 'RECOVERY_STATE_INCONSISTENT'
  | 'INTENT_CORRUPT'
  | 'ALLOCATION_DURABILITY_UNKNOWN'
  | 'ALLOC_QUARANTINE_DURABILITY_UNKNOWN'
  | 'CROSS_HOST_UNSUPPORTED';

export class OwnershipError extends Error {
  readonly code: OwnershipErrorCode;
  readonly detail: string;
  constructor(code: OwnershipErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'OwnershipError';
    this.code = code;
    this.detail = detail;
  }
}

export interface RunGuard {
  runId: string;
  epoch: number;
}

export interface RunState {
  schema: typeof RUN_SCHEMA;
  runId: string;
  workId: string;
  holderId: string;
  hostId: string;
  pid: number;
  epoch: number;
  publishSeq: number;
  pidStartTime: string;
  pidStartPrecision: StartPrecision;
  createdAt: string;
  updatedAt: string;
}

export interface AllocIdentity {
  hostId: string;
  pid: number;
  pidStartTime: string;
  pidStartPrecision: StartPrecision;
  holderId: string;
  runId: string;
}

export interface AllocIntent {
  schema: typeof ALLOC_INTENT_SCHEMA;
  N: number;
  runId: string;
  inputSha256: string;
  baseSeq: number;
  holderId: string;
  hostId: string;
  pid: number;
  pidStartTime: string;
  pidStartPrecision: StartPrecision;
  createdAt: string;
}

// ---- 基础 ---------------------------------------------------------------

export function allocDir(root: string): string {
  return path.join(root, ALLOC_DIR_NAME);
}

export function quarantineDir(root: string): string {
  return path.join(root, 'quarantine');
}

function ensureDir(dir: string): void {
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

function sha8(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 8);
}

function nowIso(): string {
  return new Date().toISOString();
}

export function buildAllocIdentity(input: {
  hostId: string;
  holderId: string;
  runId: string;
  pid?: number;
}): AllocIdentity {
  const pid = input.pid ?? process.pid;
  const start = readPidStartTime(pid);
  return {
    hostId: input.hostId,
    pid,
    pidStartTime: start.iso === 'UNKNOWN' ? 'UNKNOWN' : start.iso,
    pidStartPrecision: start.precision,
    holderId: input.holderId,
    runId: input.runId,
  };
}

// ---- run.json（唯一所有权权威） -----------------------------------------

export function readRunState(root: string): RunState | null {
  const file = path.join(root, 'run.json');
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as RunState;
  } catch {
    throw new OwnershipError('RECOVERY_STATE_INCONSISTENT', 'run.json 无法解析');
  }
}

/** 原子替换：写 `run.json.tmp` → fsync(file) → rename → fsync(dir)。 */
export function writeRunStateAtomic(root: string, state: RunState): void {
  ensureDir(root);
  const target = path.join(root, 'run.json');
  const tmp = path.join(root, `run.json.${process.pid}.${Date.now()}.tmp`);
  const payload = JSON.stringify({ ...state, updatedAt: nowIso() });
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, payload, 0, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, target);
  fsyncDir(root);
}

export function assertGuard(run: RunState | null, guard: RunGuard): void {
  if (!run) throw new OwnershipError('RECOVERY_STATE_INCONSISTENT', '缺少 run.json，无所有权权威');
  if (run.runId !== guard.runId) throw new OwnershipError('RECOVERY_STATE_INCONSISTENT', 'runId 不匹配');
  if (run.epoch !== guard.epoch) throw new OwnershipError('RECOVERY_STATE_INCONSISTENT', 'epoch 不匹配');
}

/**
 * 取得运行所有权。已有 run.json 且持有人活着/不可判 → OWNERSHIP_HELD；
 * 只有"同机 + 死亡证明成立"才允许 epoch+1 接管。
 */
export function acquireRunOwnership(input: {
  root: string;
  runId: string;
  workId: string;
  holderId: string;
  identity: { hostId: string; pid: number; pidStartTime: string; pidStartPrecision: StartPrecision };
}): { run: RunState; acquired: boolean; reason: string } {
  const existing = readRunState(input.root);
  if (!existing) {
    const created: RunState = {
      schema: RUN_SCHEMA,
      runId: input.runId,
      workId: input.workId,
      holderId: input.holderId,
      hostId: input.identity.hostId,
      pid: input.identity.pid,
      epoch: 1,
      publishSeq: 0,
      pidStartTime: input.identity.pidStartTime,
      pidStartPrecision: input.identity.pidStartPrecision,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    writeRunStateAtomic(input.root, created);
    return { run: created, acquired: true, reason: 'created' };
  }

  if (existing.holderId === input.holderId && existing.runId === input.runId) {
    return { run: existing, acquired: true, reason: 'already_owned' };
  }

  const sameHost =
    normalizeHostId(existing.hostId) !== null &&
    normalizeHostId(existing.hostId) === normalizeHostId(input.identity.hostId);
  if (!sameHost) {
    throw new OwnershipError('OWNERSHIP_HELD', '不同主机的持有人，禁止接管');
  }

  const verdict = judgeOwner({
    pid: existing.pid,
    pidStartTime: existing.pidStartTime,
    pidStartPrecision: existing.pidStartPrecision,
    sameHostVerified: true,
  });
  if (verdict.state !== 'DEAD') {
    throw new OwnershipError('OWNERSHIP_HELD', `持有人未证明死亡：${verdict.state}/${verdict.reason}`);
  }

  const taken = {
    ...existing,
    runId: input.runId,
    holderId: input.holderId,
    hostId: input.identity.hostId,
    pid: input.identity.pid,
    epoch: existing.epoch + 1,
    updatedAt: nowIso(),
  };
  writeRunStateAtomic(input.root, taken);
  return { run: taken, acquired: true, reason: `takeover_epoch_${taken.epoch}` };
}

// ---- 锁 -------------------------------------------------------------

export function withCtrlLock<T>(root: string, holder: { holderId: string; runId: string }, fn: () => T): T {
  ensureDir(root);
  const lockPath = path.join(root, 'ctrl.lock');
  let fd: number;
  try {
    fd = fs.openSync(lockPath, 'wx');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new OwnershipError('PUBLISH_BUSY', 'ctrl.lock 已存在（不按锁龄抢占）');
    }
    throw error;
  }
  try {
    const payload = JSON.stringify({ holderId: holder.holderId, runId: holder.runId, pid: process.pid, at: nowIso() });
    fs.writeSync(fd, payload, 0, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fsyncDir(root);
    return fn();
  } finally {
    try {
      fs.unlinkSync(lockPath);
    } catch {
      /* 释放失败不影响业务结果，下一次 acquire 会再次遇到锁 */
    }
  }
}

/** 仅提示文件：任何判定都不得读它。 */
export function writeOwnerLockHint(root: string, hint: { holderId: string; runId: string; epoch: number }): void {
  try {
    fs.writeFileSync(path.join(root, 'owner.lock'), `${JSON.stringify({ ...hint, at: nowIso() })}\n`);
  } catch {
    /* 提示文件写失败不阻断 */
  }
}

// ---- 分配扫描 ---------------------------------------------------------

export interface AllocScan {
  max: number;
  claims: Map<number, string[]>;
  intents: Map<number, string>;
  tmps: Map<number, string>;
  ignored: string[];
}

/**
 * 扫描 `.alloc`。任何形如 `v*` 但不匹配两类合法名（claim / intent / tmp）的文件
 * → ALLOC_NUMBER_UNVERIFIABLE，阻断整轮分配（不猜编号、不隔离）。
 * `work-model.v*.tmp` 明确排除：不参与 max、不参与判定。
 */
export function scanAlloc(root: string): AllocScan {
  const dir = allocDir(root);
  const scan: AllocScan = { max: 0, claims: new Map(), intents: new Map(), tmps: new Map(), ignored: [] };
  if (!fs.existsSync(dir)) return scan;

  for (const entry of fs.readdirSync(dir)) {
    // 只有完全不以 v/V 开头的文件才被忽略；大小写不改变"这是否是一条分配残留"的判定。
    if (!/^[vV]/.test(entry)) {
      scan.ignored.push(entry);
      continue;
    }
    if (/^work-model\.v[0-9]+\.tmp$/.test(entry)) {
      scan.ignored.push(entry);
      continue;
    }
    const claim = CLAIM_NAME_RE.exec(entry);
    if (claim) {
      const n = Number(claim[1]);
      scan.claims.set(n, [...(scan.claims.get(n) ?? []), entry]);
      scan.max = Math.max(scan.max, n);
      continue;
    }
    const intent = INTENT_NAME_RE.exec(entry);
    if (intent) {
      const n = Number(intent[1]);
      if (scan.intents.has(n)) throw new OwnershipError('ALLOC_NUMBER_UNVERIFIABLE', `重复 intent v${n}`);
      scan.intents.set(n, entry);
      scan.max = Math.max(scan.max, n);
      continue;
    }
    const tmp = TMP_NAME_RE.exec(entry);
    if (tmp) {
      const n = Number(tmp[1]);
      if (scan.tmps.has(n)) throw new OwnershipError('ALLOC_NUMBER_UNVERIFIABLE', `重复 tmp v${n}`);
      scan.tmps.set(n, entry);
      scan.max = Math.max(scan.max, n);
      continue;
    }
    throw new OwnershipError('ALLOC_NUMBER_UNVERIFIABLE', `不可解析的分配残留：${entry}`);
  }
  return scan;
}

// ---- 分配状态机 A0–A5 ------------------------------------------------

export interface AllocHooks {
  /** 崩溃注入seam：在指定阶段同步回调（生产调用不传）。 */
  afterClaimCreated?: ClaimWriteHooks;
  beforeTmpWrite?: () => void;
  afterTmpWrite?: () => void;
  afterTmpFsync?: () => void;
  afterIntentRename?: () => void;
}

export interface AllocResult {
  N: number;
  seq: number;
  claimPath: string;
  intentPath: string;
  reused: boolean;
}

/**
 * A0 扫描 → A1 取号 → A2 claim → A3 tmp → A4 rename 为 intent → A5 返回。
 * 注意：`seq` 只是本次分配的发布候选序号（`max(publishSeq, baseSeq)+1`），
 * 分配确认仍以 intent 落盘为准；编号已消耗 ≠ 分配已确认。
 */
export function allocateVersion(input: {
  root: string;
  run: RunState;
  baseSeq: number;
  identity: AllocIdentity;
  inputSha256: string;
  hooks?: AllocHooks;
}): AllocResult {
  const dir = allocDir(input.root);
  ensureDir(dir);
  const scan = scanAlloc(input.root);

  const claim: ClaimContent = {
    schema: 'alloc-claim/v1',
    N: scan.max + 1,
    hostId: input.identity.hostId,
    hostIdHash16: hostHash16(input.identity.hostId) as string,
    pid: input.identity.pid,
    pidStartTime: input.identity.pidStartTime,
    pidStartPrecision: input.identity.pidStartPrecision,
    holderId: input.identity.holderId,
    runId: input.identity.runId,
    createdAt: nowIso(),
  };
  if (!claim.hostIdHash16) throw new OwnershipError('OWNERSHIP_UNVERIFIABLE', 'hostId 不可规范化');

  const created = createClaim(dir, claim, input.hooks?.afterClaimCreated);
  if (created.existed) {
    // 同编号已有 claim：只可能是同身份重试；内容不一致则停手，绝不覆盖。
    const verify = verifyClaim({
      name: created.name,
      raw: fs.readFileSync(created.path, 'utf8'),
      currentHostId: input.identity.hostId,
    });
    if (!verify.ok || verify.claim.pid !== input.identity.pid) {
      throw new OwnershipError('OWNERSHIP_UNVERIFIABLE', 'claim 已存在且身份不一致，禁止复用编号');
    }
  }

  const N = claim.N;
  const intent: AllocIntent = {
    schema: ALLOC_INTENT_SCHEMA,
    N,
    runId: input.identity.runId,
    inputSha256: input.inputSha256,
    baseSeq: input.baseSeq,
    holderId: input.identity.holderId,
    hostId: input.identity.hostId,
    pid: input.identity.pid,
    pidStartTime: input.identity.pidStartTime,
    pidStartPrecision: input.identity.pidStartPrecision,
    createdAt: nowIso(),
  };

  const intentPath = path.join(dir, `v${N}.intent`);
  if (scan.intents.has(N)) {
    return {
      N,
      seq: Math.max(input.run.publishSeq, input.baseSeq) + 1,
      claimPath: created.path,
      intentPath,
      reused: true,
    };
  }

  const tmpPath = path.join(dir, `v${N}.intent.tmp`);
  const payload = JSON.stringify(intent);
  // A3/A4 任一 I/O 失败：claim 已落盘、号已消耗，但持久化程度不可证 → ALLOCATION_DURABILITY_UNKNOWN。
  // 不回删 claim、不写 intent、不改 run.json、不宣称"已分配"。
  try {
    const fd = fs.openSync(tmpPath, 'wx');
    try {
      input.hooks?.beforeTmpWrite?.();
      fs.writeSync(fd, payload, 0, 'utf8');
      input.hooks?.afterTmpWrite?.();
      fs.fsyncSync(fd);
      input.hooks?.afterTmpFsync?.();
    } finally {
      fs.closeSync(fd);
    }
    fsyncDir(dir);
    fs.renameSync(tmpPath, intentPath);
    fsyncDir(dir);
    input.hooks?.afterIntentRename?.();
  } catch (error) {
    if (error instanceof OwnershipError) throw error;
    throw new OwnershipError(
      'ALLOCATION_DURABILITY_UNKNOWN',
      `A3/A4 写入或 fsync 失败（号 ${N} 已消耗，持久化未知）：${(error as Error).message}`,
    );
  }

  return {
    N,
    seq: Math.max(input.run.publishSeq, input.baseSeq) + 1,
    claimPath: created.path,
    intentPath,
    reused: false,
  };
}

export function readAllocIntent(root: string, N: number): AllocIntent {
  const file = path.join(allocDir(root), `v${N}.intent`);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as AllocIntent;
    if (parsed.schema !== ALLOC_INTENT_SCHEMA || parsed.N !== N) {
      throw new OwnershipError('INTENT_CORRUPT', `v${N}.intent schema/N 不符`);
    }
    return parsed;
  } catch (error) {
    if (error instanceof OwnershipError) throw error;
    throw new OwnershipError('INTENT_CORRUPT', `v${N}.intent 无法解析`);
  }
}

/** intent 原子更新：写 `v<N>.intent.json.tmp` → fsync → rename → fsync(dir)。 */
export function updateIntentAtomic(root: string, N: number, patch: Partial<AllocIntent>): AllocIntent {
  const current = readAllocIntent(root, N);
  const next: AllocIntent = { ...current, ...patch, N };
  const dir = allocDir(root);
  const tmp = path.join(dir, `v${N}.intent.json.tmp`);
  const payload = JSON.stringify(next);
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, payload, 0, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, path.join(dir, `v${N}.intent`));
  fsyncDir(dir);
  return next;
}

// ---- sweep / quarantine ---------------------------------------------

export type SweepVerdict = 'QUARANTINED' | 'BLOCKED' | 'FORMAL_WINS';

export interface SweepAction {
  N: number;
  tmpName: string;
  verdict: SweepVerdict;
  reason: string;
  code?: OwnershipErrorCode;
  quarantinePath?: string;
  claimPath?: string;
  intentPath?: string;
}

export interface SweepFaults {
  /** 目录 fsync 故障注入：rename 完成后在 fsync(quarantine 目录) 处抛出 EIO。 */
  quarantineDirFsync?: 'EIO';
}

interface SweepOptions {
  hostId: string;
  faults?: SweepFaults;
  /** 仅测试用：替换 birthtime 探针；返回 null 表示该文件拿不到创建时间证据。 */
  statBirthNs?: (file: string) => bigint | null;
}

/**
 * 扫描并处理 `.intent.tmp`。判定顺序固定，全部 fail closed：
 *
 * 1. 同号已有正式 `v<N>.intent` → 正式优先，tmp 属该事务残留，**零动作**（FORMAL_WINS）。
 * 2. 无 claim / 多 claim → BLOCKED。
 * 3. claim 四闸门不过：跨机 → `CROSS_HOST_UNSUPPORTED`；其余 → BLOCKED。
 * 4. tmp 可解析但身份字段（N / pid / hostId / runId）与 claim 冲突 → `INTENT_CORRUPT`，零动作。
 * 5. claim 创建时间晚于 tmp 创建时间（时序倒置）→ BLOCKED `claim_newer_than_tmp`，零动作。
 * 6. 死亡证明 DEAD → 隔离；隔离目录 fsync 失败 → `ALLOC_QUARANTINE_DURABILITY_UNKNOWN`。
 *
 * 任何一步不成立都不得移动、改写、删除 tmp 或 claim。
 */
export function sweepAllocTmp(root: string, ctx: SweepOptions): { actions: SweepAction[]; blocked: boolean } {
  const dir = allocDir(root);
  const qdir = quarantineDir(root);
  const actions: SweepAction[] = [];
  if (!fs.existsSync(dir)) return { actions, blocked: false };

  const scan = scanAlloc(root);
  for (const [N, tmpName] of scan.tmps) {
    const tmpPath = path.join(dir, tmpName);
    // 同号已有正式 v<N>.intent：正式文件绝对优先且零改动；tmp 按 J1（claim 四闸门 + 死亡证明）判定，
    // 成立则隔离（Amd05 TMP-03 / Amd07 J3 "正式文件优先；tmp 按 J1 判定"）。
    const formalIntent = scan.intents.get(N);

    const claimNames = scan.claims.get(N) ?? [];
    if (claimNames.length === 0) {
      actions.push({ N, tmpName, verdict: 'BLOCKED', reason: 'no_claim' });
      continue;
    }
    if (claimNames.length > 1) {
      actions.push({ N, tmpName, verdict: 'BLOCKED', reason: 'multiple_claims' });
      continue;
    }
    const claimPath = path.join(dir, claimNames[0]);
    const verify = verifyClaim({
      name: claimNames[0],
      raw: fs.readFileSync(claimPath, 'utf8'),
      currentHostId: ctx.hostId,
    });
    if (!verify.ok) {
      if (verify.reason === 'other_host') {
        actions.push({ N, tmpName, verdict: 'BLOCKED', code: 'CROSS_HOST_UNSUPPORTED', reason: 'CROSS_HOST_UNSUPPORTED', claimPath });
        continue;
      }
      actions.push({ N, tmpName, verdict: 'BLOCKED', reason: `claim_${verify.reason}`, claimPath });
      continue;
    }

    // 内容交叉校验：tmp 可解析时，其身份字段必须与 claim 一致；不一致即证据冲突，零动作。
    const conflict = tmpIdentityConflict(tmpPath, N, verify.claim);
    if (conflict) {
      actions.push({ N, tmpName, verdict: 'BLOCKED', code: 'INTENT_CORRUPT', reason: 'INTENT_CORRUPT', claimPath, ...(conflict ? { detail: conflict } as object : {}) });
      continue;
    }

    // 时序：claim 必须先于 tmp 落盘，且必须由"创建时间"证明（birthtime，ns 精度）。
    // ctime / mtime 会随 rename、chmod 变化，不能作为创建顺序证据；取不到 birthtime → 无法证明 → 停手。
    const claimBirth = birthEvidence(claimPath, ctx.statBirthNs);
    const tmpBirth = birthEvidence(tmpPath, ctx.statBirthNs);
    if (claimBirth.ns === null || tmpBirth.ns === null) {
      actions.push({ N, tmpName, verdict: 'BLOCKED', reason: 'time_evidence_unavailable', claimPath });
      continue;
    }
    if (claimBirth.ns > tmpBirth.ns) {
      actions.push({ N, tmpName, verdict: 'BLOCKED', reason: 'claim_newer_than_tmp', claimPath });
      continue;
    }
    if (claimBirth.ns === tmpBirth.ns) {
      actions.push({ N, tmpName, verdict: 'BLOCKED', reason: 'time_order_unprovable', claimPath });
      continue;
    }

    const verdict = judgeOwner({
      pid: verify.claim.pid,
      pidStartTime: verify.claim.pidStartTime,
      pidStartPrecision: verify.claim.pidStartPrecision,
      sameHostVerified: true,
    });
    if (verdict.state !== 'DEAD') {
      actions.push({ N, tmpName, verdict: 'BLOCKED', reason: `owner_${verdict.state}/${verdict.reason}`, claimPath });
      continue;
    }

    ensureDir(qdir);
    const target = path.join(qdir, `${tmpName}.${sha8(tmpPath)}.${Date.now()}.q`);
    fs.renameSync(tmpPath, target);
    try {
      if (ctx.faults?.quarantineDirFsync) throw ioError('quarantine dir fsync injected', ctx.faults.quarantineDirFsync);
      fsyncDir(qdir);
      fsyncDir(dir);
    } catch (error) {
      // rename 已完成、目录 fsync 未证：隔离体可能与源同名/不可证，保留现场（源已不在、目标在），不自动回滚。
      throw new OwnershipError(
        'ALLOC_QUARANTINE_DURABILITY_UNKNOWN',
        `隔离 ${tmpName} 后目录 fsync 失败：${(error as Error).message}`,
      );
    }
    actions.push({ N, tmpName, verdict: 'QUARANTINED', reason: formalIntent ? 'dead_owner_proven;formal_intent_present' : 'dead_owner_proven', quarantinePath: target, claimPath, ...(formalIntent ? { intentPath: path.join(dir, formalIntent) } : {}) });
  }

  return { actions, blocked: actions.some((a) => a.verdict === 'BLOCKED') };
}

function ioError(message: string, code: string): NodeJS.ErrnoException {
  const error = new Error(message) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

/**
 * 创建时间证据：只用 birthtime（`birthtimeNs`），不退化到 ctime —— ctime 会被 rename/chmod 改写，
 * 不能证明"谁先创建"。拿不到（文件系统不支持 / stat 失败）→ null = 证据不可得。
 */
function birthEvidence(file: string, probe?: (f: string) => bigint | null): { ns: bigint | null } {
  if (probe) return { ns: probe(file) };
  try {
    const st = fs.statSync(file, { bigint: true });
    const ns = st.birthtimeNs;
    return { ns: ns && ns > 0n ? ns : null };
  } catch {
    return { ns: null };
  }
}

/** tmp 可解析时返回首个冲突字段；不可解析（半截/损坏）不算冲突，交给隔离路径。 */
function tmpIdentityConflict(tmpPath: string, N: number, claim: ClaimContent): string | null {
  let parsed: Record<string, unknown>;
  try {
    const value = JSON.parse(fs.readFileSync(tmpPath, 'utf8')) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return 'tmp_not_object';
    parsed = value as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof parsed.N === 'number' && parsed.N !== N) return `tmp_N_${parsed.N}`;
  if (typeof parsed.pid === 'number' && parsed.pid !== claim.pid) return `tmp_pid_${parsed.pid}`;
  if (typeof parsed.runId === 'string' && parsed.runId !== claim.runId) return 'tmp_runId';
  if (typeof parsed.hostId === 'string') {
    const tmpHost = normalizeHostId(parsed.hostId);
    if (tmpHost && tmpHost !== normalizeHostId(claim.hostId)) return 'tmp_hostId';
  }
  return null;
}

// ---- R4–R6 版本孤儿标记 ---------------------------------------------

/**
 * 指针里的版本身份（合同 E1C-12 v5 §5 / E1C-14 §3.2 R5）：
 * `workModelRef`（版本文件名）+ `workModelSha`（该文件内容 SHA-256）。
 * 只认这两个字段判活；`seq` 相同不构成 live 证据。
 */
export interface VersionPointer {
  seq: number | null;
  workModelRef: string | null;
  workModelSha: string | null;
}

export interface VersionOrphanInput {
  root: string;
  runId: string;
  /** 当前指针身份；null = 无指针（不存在 current_run.json）。 */
  pointer: VersionPointer | null;
  /** 可见的发布事务（用于 R5 判活）。 */
  publishIntents?: Array<{ seq: number; baseSeq: number; state: string }>;
  faults?: { orphanDirFsync?: 'EIO' };
}

export interface VersionOrphanResult {
  marked: number[];
  skipped: Array<{ N: number; reason: string }>;
  failed: Array<{ N: number; error: string }>;
  /** 身份不可完整验证 / 证据自相矛盾 → true，此时零动作。 */
  blocked: boolean;
  blockedReason: string | null;
}

const VERSION_NAME = /^work-model\.v([1-9][0-9]{0,9})\.json$/;

function sha256OfFile(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/**
 * R4–R6：对 `versions/work-model.v<N>.json` 中"未被当前指针引用、无有效待完成事务"的版本标 orphan。
 *
 * live 判据只认合同身份字段，不认裸 seq：
 * - `pointer.workModelRef` 必须能唯一解析到 `versions/` 内的版本文件；
 * - 该文件必须就是被检查版本（文件名一致）；
 * - `pointer.workModelSha` 必须等于该文件内容 SHA-256。
 * 任一无法验证（字段缺失、ref 不可解析、指向 versions 之外、SHA 不符、版本文件不可解析）
 * → 整批 fail closed：不标记、不删除、不改写任何文件，返回明确 blocked 原因。
 *
 * - 存在 pending/committed 发布事务（seq === N 或 baseSeq === N）→ 先恢复，不标；
 * - 写入 `versions/<N>.orphan.json.tmp` → fsync(file) → rename → fsync(目录)，版本文件永不删除、N 永不复用；
 * - 失败即失败，保留现场等下次重试；已有 orphan 文件不覆盖。
 */
export function markVersionOrphans(input: VersionOrphanInput): VersionOrphanResult {
  const vdir = path.join(input.root, 'versions');
  const result: VersionOrphanResult = { marked: [], skipped: [], failed: [], blocked: false, blockedReason: null };
  if (!fs.existsSync(vdir)) return result;

  const blocked = (reason: string): VersionOrphanResult => ({
    marked: [], skipped: [], failed: [], blocked: true, blockedReason: reason,
  });

  // R4：列出并解析版本文件（不可解析即证据不足，整批停手）
  const versions: Array<{ N: number; file: string }> = [];
  for (const entry of fs.readdirSync(vdir)) {
    const m = VERSION_NAME.exec(entry);
    if (!m) continue;
    const N = Number(m[1]);
    const file = path.join(vdir, entry);
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      if (parsed === null || typeof parsed !== 'object') return blocked(`version_unparseable:${N}`);
    } catch {
      return blocked(`version_unparseable:${N}`);
    }
    versions.push({ N, file });
  }

  // R5：指针身份校验（无指针时不存在"被引用"，可直接进入 R6）
  let liveName: string | null = null;
  if (input.pointer) {
    const ref = input.pointer.workModelRef;
    const sha = input.pointer.workModelSha;
    if (!ref || !sha) return blocked('pointer_identity_missing');
    if (!/^[0-9a-f]{64}$/.test(sha)) return blocked('pointer_identity_incomplete:workModelSha');
    const parts = ref.replace(/^[.][/]/, '').split('/');
    if (parts.length > 2 || (parts.length === 2 && parts[0] !== 'versions')) return blocked('pointer_ref_unresolvable');
    const base = parts[parts.length - 1];
    if (!VERSION_NAME.test(base)) return blocked('pointer_ref_unresolvable');
    const refFile = path.join(vdir, base);
    if (!fs.existsSync(refFile)) return blocked('pointer_ref_unresolvable');
    const refSha = sha256OfFile(refFile);
    if (refSha !== sha) return blocked('version_sha_mismatch');
    liveName = base;
  }

  const pendingRefs = new Set<number>();
  for (const intent of input.publishIntents ?? []) {
    if (intent.state === 'pending' || intent.state === 'committed') {
      pendingRefs.add(intent.seq);
      pendingRefs.add(intent.baseSeq);
    }
  }

  for (const { N } of versions) {
    if (liveName === `work-model.v${N}.json`) {
      result.skipped.push({ N, reason: 'pointer_live' });
      continue;
    }
    if (pendingRefs.has(N)) {
      result.skipped.push({ N, reason: 'pending_transaction' });
      continue;
    }
    const orphan = path.join(vdir, `${N}.orphan.json`);
    if (fs.existsSync(orphan)) {
      result.skipped.push({ N, reason: 'already_marked' });
      continue;
    }
    const tmp = path.join(vdir, `${N}.orphan.json.tmp`);
    try {
      const fd = fs.openSync(tmp, 'w');
      try {
        fs.writeSync(fd, JSON.stringify({ schema: 'orphan/v1', N, runId: input.runId, reason: 'unreferenced_no_transaction', markedAt: nowIso() }), 0, 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, orphan);
      if (input.faults?.orphanDirFsync) throw ioError('orphan dir fsync injected', input.faults.orphanDirFsync);
      fsyncDir(vdir);
      result.marked.push(N);
    } catch (error) {
      result.failed.push({ N, error: (error as Error).message });
    }
  }
  return result;
}

// ---- 接管恢复 ---------------------------------------------------------

export interface RecoverReport {
  run: RunState;
  acquired: boolean;
  reason: string;
  sweep: SweepAction[];
  blocked: boolean;
  intents: AllocIntent[];
  /** 只读探测：发布权威是否存在，不解析、不修改。 */
  pointerPresent: boolean;
  /** R4–R6：版本 orphan 标记结果；null = 本轮按协议跳过（未证前提）。 */
  orphan: VersionOrphanResult | null;
  /** 跳过 orphan 标记的原因（契约前提不成立时必须说明）。 */
  orphanSkipped: string | null;
}

/**
 * 接管时恢复：取所有权 → sweep tmp → 列出 intent。
 * 任何 BLOCKED 都会把整轮标记为 blocked（调用方必须停手，不得继续分配或发布）。
 */
/**
 * R1–R6 只读前提探测：指针 seq 与可见发布事务。
 * 任一不可解析/不可读 → ok:false。orphan 标记在前提不可证时一律跳过（fail closed，零动作）。
 */
function probePublishState(root: string):
  | { ok: true; pointer: VersionPointer | null; intents: Array<{ seq: number; baseSeq: number; state: string }> }
  | { ok: false; detail: string } {
  const pfile = path.join(root, 'current_run.json');
  let pointer: VersionPointer | null = null;
  if (fs.existsSync(pfile)) {
    try {
      const doc = JSON.parse(fs.readFileSync(pfile, 'utf8')) as {
        seq?: unknown; schema?: unknown; workModelRef?: unknown; workModelSha?: unknown;
      };
      if (typeof doc?.seq !== 'number' || !Number.isInteger(doc.seq) || doc.seq < 0) return { ok: false, detail: '指针 seq 非整数' };
      if (doc.schema !== 'pointer/v1') return { ok: false, detail: '指针 schema 不符' };
      if (doc.workModelRef !== undefined && typeof doc.workModelRef !== 'string') return { ok: false, detail: 'workModelRef 类型不符' };
      if (doc.workModelSha !== undefined && typeof doc.workModelSha !== 'string') return { ok: false, detail: 'workModelSha 类型不符' };
      pointer = {
        seq: doc.seq,
        workModelRef: typeof doc.workModelRef === 'string' ? doc.workModelRef : null,
        workModelSha: typeof doc.workModelSha === 'string' ? doc.workModelSha : null,
      };
    } catch {
      return { ok: false, detail: '指针不可解析' };
    }
  }

  const idir = path.join(root, 'intents');
  const intents: Array<{ seq: number; baseSeq: number; state: string }> = [];
  if (fs.existsSync(idir)) {
    for (const name of fs.readdirSync(idir).sort()) {
      const m = /^([1-9][0-9]{0,9})\.json$/.exec(name);
      if (!m) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(idir, name), 'utf8')) as { seq?: unknown; baseSeq?: unknown; state?: unknown };
        if (typeof parsed?.seq !== 'number' || typeof parsed?.baseSeq !== 'number' || typeof parsed?.state !== 'string') {
          return { ok: false, detail: `intent ${name} 字段不全` };
        }
        intents.push({ seq: parsed.seq, baseSeq: parsed.baseSeq, state: parsed.state });
      } catch {
        return { ok: false, detail: `intent ${name} 不可解析` };
      }
    }
  }
  return { ok: true, pointer, intents };
}

/**
 * R4–R6 已接入接管流程。顺序固定：取所有权 → sweep（J1–J3）→ 列出 alloc intent →
 * 只读探测指针与发布事务 →（无 pending 事务时）标 orphan。
 *
 * 跳过 orphan 标记的前提（任一成立即跳过，零动作、blocked=true，由调用方先完成发布恢复）：
 * - 指针或发布事务不可解析；
 * - 存在 pending 发布事务（R3 未处理完，R5 规定"先恢复，不标 orphan"）。
 */
export function recoverOnAcquire(input: {
  root: string;
  runId: string;
  workId: string;
  holderId: string;
}): RecoverReport {
  const host = buildAllocIdentity({ hostId: readHostIdentity().hostId ?? '', holderId: input.holderId, runId: input.runId });
  if (!host.hostId) throw new OwnershipError('OWNERSHIP_UNVERIFIABLE', '本机 hostId 不可得');

  const acquired = acquireRunOwnership({
    root: input.root,
    runId: input.runId,
    workId: input.workId,
    holderId: input.holderId,
    identity: host,
  });

  const sweep = sweepAllocTmp(input.root, { hostId: host.hostId });
  let intents: AllocIntent[] = [];
  let scanBlocked = false;
  try {
    const scan = scanAlloc(input.root);
    intents = [...scan.intents.keys()].sort((a, b) => a - b).map((n) => readAllocIntent(input.root, n));
  } catch (error) {
    if (error instanceof OwnershipError && error.code === 'ALLOC_NUMBER_UNVERIFIABLE') scanBlocked = true;
    else throw error;
  }

  const probe = probePublishState(input.root);
  let orphan: VersionOrphanResult | null = null;
  let orphanSkipped: string | null = null;
  if (!probe.ok) {
    orphanSkipped = `publish_state_unreadable:${probe.detail}`;
  } else if (probe.intents.some((i) => i.state === 'pending')) {
    orphanSkipped = 'pending_transaction_visible';
  } else {
    orphan = markVersionOrphans({
      root: input.root,
      runId: acquired.run.runId,
      pointer: probe.pointer,
      publishIntents: probe.intents,
    });
    // 身份不可证 / 证据矛盾：整批 fail closed，不标记任何版本。
    if (orphan.blocked) orphanSkipped = `version_identity:${orphan.blockedReason ?? 'unknown'}`;
  }

  return {
    run: acquired.run,
    acquired: acquired.acquired,
    reason: acquired.reason,
    sweep: sweep.actions,
    blocked: sweep.blocked || scanBlocked || orphanSkipped !== null,
    intents,
    pointerPresent: fs.existsSync(path.join(input.root, 'current_run.json')),
    orphan,
    orphanSkipped,
  };
}
