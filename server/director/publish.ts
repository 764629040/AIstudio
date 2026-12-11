/**
 * 整体导演 · E1-C 发布事务（S1–S6）与恢复判定（B-01 切片 3）。
 *
 * 契约来源：
 * - E1C-12 v5 §5（R1–R3、十三行判定表、不可变项、按提交点分段）
 * - E1C-15（Amd05 baseSeq、`seq = max(publishSeq, baseSeq) + 1`、跳号合法）
 * - E1C-17（Amd07 §2 提交点定义、三段失败语义、§2.4a `P==B` 六条、§2.5 只补 S6）
 *
 * 提交点 = S5 的 rename 到 `current_run.json` 成功且 `fsync(pointer dir)` 成功。
 * 候选文件（`publish/candidates/<baseSeq+1>.<runId>.e<epoch>[.<attempt>].json`）为提交证据永久保留；
 * S5 提交用与候选逐字节同一的副本（`publish/.<seq>.commit.tmp`），不消耗候选本体。
 * 四类返回结果：
 * - `PUBLISHED`：S6 成功，intent → committed。
 * - `PRE_COMMIT_FAILED`：提交点之前失败，指针逐字节不变。
 * - `PUBLISH_DURABILITY_UNKNOWN`：rename 成功、目录 fsync 失败；禁止回滚、禁止重发。
 * - `COMMITTED_UNRECORDED`：已提交、S6 未完成；只补账。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { AllocIdentity } from './ownership.ts';
import {
  readRunState,
  writeRunStateAtomic,
  type RunGuard,
  type RunState,
} from './ownership.ts';

export const POINTER_SCHEMA = 'pointer/v1' as const;
export const SNAPSHOT_SCHEMA = 'snapshot/v1' as const;
export const PUBLISH_INTENT_SCHEMA = 'publish-intent/v1' as const;

export type IntentState = 'pending' | 'committed' | 'lost_candidate' | 'overtaken';

export interface PublishIntent {
  schema: typeof PUBLISH_INTENT_SCHEMA;
  seq: number;
  baseSeq: number;
  candidatePath: string;
  candidateSha: string;
  snapshotSha: string;
  runId: string;
  epoch: number;
  holderId: string;
  hostId: string;
  pid: number;
  pidStartTime: string;
  kind: 'work-model';
  state: IntentState;
  pointerSha?: string;
  createdAt: string;
  updatedAt: string;
  /** 解析失败标记，交给判定表第 13 行。 */
  corrupt?: boolean;
}

export interface PointerDoc {
  schema: typeof POINTER_SCHEMA;
  seq: number;
  epoch: number;
  runId: string;
  baseSeq: number;
  snapshotRef: string;
  snapshotSha: string;
  createdAt: string;
}

export type PublishFailureCode =
  | 'V1_OWNERSHIP_MISMATCH'
  | 'V2_POINTER_MISMATCH'
  | 'V3_CANDIDATE_INVALID'
  | 'V4_CROSS_FS'
  | 'V5_SNAPSHOT_INVALID'
  | 'V6_SEQ_CONFLICT'
  | 'ATOMIC_RENAME_UNSUPPORTED'
  | 'SNAPSHOT_WRITE_FAILED'
  | 'CANDIDATE_WRITE_FAILED'
  | 'INTENT_WRITE_FAILED'
  | 'SEQ_BURN_FAILED'
  | 'RENAME_FAILED'
  | 'RECOVERY_STATE_INCONSISTENT'
  | 'S6_WRITE_FAILED';

export type PublishResult =
  | { status: 'PUBLISHED'; seq: number; pointerSha: string; intentPath: string }
  | { status: 'PRE_COMMIT_FAILED'; seq: number; code: PublishFailureCode; detail: string }
  | { status: 'PUBLISH_DURABILITY_UNKNOWN'; seq: number; detail: string }
  | { status: 'COMMITTED_UNRECORDED'; seq: number; pointerSha: string; detail: string };

export interface Faults {
  /** 文件系统错误注入（不是掉电测试）：在指定步骤抛出带 code 的 IO 错误。 */
  snapshotWrite?: 'EIO';
  candidateRename?: 'EACCES' | 'ENOENT';
  intentWrite?: 'EIO';
  seqBurn?: 'EIO';
  pointerDirFsync?: 'EIO';
  pointerRename?: 'EACCES' | 'ENOENT' | 'EXDEV';
  s6Write?: 'EIO';
}

export interface PublishHooks {
  /** 崩溃注入 seam（SIGKILL 由子进程自己发）。 */
  afterS1?: () => void;
  afterS2?: () => void;
  afterV6?: () => void;
  afterS3?: () => void;
  afterS4?: () => void;
  afterS5Rename?: () => void;
  afterS5Fsync?: () => void;
  /** S5 提交副本内部：打开临时文件后（写入可能被中断）/ fsync 后 rename 前 */
  afterCommitOpen?: () => void;
  afterCommitFsync?: () => void;
  beforeS6?: () => void;
  /** 恢复路径的注入点。 */
  duringRecovery?: (step: 'scan' | 'beforeCommit' | 'afterCommit' | 'beforeS6') => void;
}

function ioError(message: string, code: string): NodeJS.ErrnoException {
  const error = new Error(message) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

export function sha256File(file: string): string | null {
  return fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;
}

export function publishDir(root: string): string {
  return path.join(root, 'publish');
}

export function intentsDir(root: string): string {
  return path.join(root, 'intents');
}

export function pointerPath(root: string): string {
  return path.join(root, 'current_run.json');
}

export function intentPath(root: string, seq: number): string {
  return path.join(intentsDir(root), `${seq}.json`);
}

/**
 * 冻结合同（Amd05 §1.3）：`publish/candidates/<baseSeq+1>.<runId>.e<epoch>[.<attempt>].json`
 * 名字只编码基准，不编码最终序号；同一基准下候选唯一，冲突时追加单调 attempt，禁止覆盖既有候选。
 */
export function candidatesDir(root: string): string {
  return path.join(publishDir(root), 'candidates');
}

const RUN_ID_SAFE = /^[A-Za-z0-9_-]{1,64}$/;

function encodeRunId(runId: string): string {
  return RUN_ID_SAFE.test(runId) ? runId : runId.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64);
}

export function candidateNameFor(baseSeq: number, runId: string, epoch: number, attempt = 0): string {
  return `${baseSeq + 1}.${encodeRunId(runId)}.e${epoch}${attempt === 0 ? '' : `.${attempt}`}.json`;
}

export function candidatePathFor(root: string, baseSeq: number, runId: string, epoch: number, attempt = 0): string {
  return path.join(candidatesDir(root), candidateNameFor(baseSeq, runId, epoch, attempt));
}

export function candidateNameHasBase(file: string, baseSeq: number): boolean {
  return path.basename(file).startsWith(`${baseSeq + 1}.`);
}

/** 按 "<baseSeq+1>." 前缀查找候选（attempt 小者优先），找不到返回 null。 */
export function findCandidate(root: string, baseSeq: number): string | null {
  const dir = candidatesDir(root);
  if (!fs.existsSync(dir)) return null;
  const hits = fs
    .readdirSync(dir)
    .filter((n) => n.startsWith(`${baseSeq + 1}.`) && n.endsWith('.json'))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  return hits.length ? path.join(dir, hits[0]) : null;
}

export function snapshotPath(root: string, seq: number): string {
  return path.join(publishDir(root), `${seq}.snapshot.json`);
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

function writeAtomic(file: string, payload: string): void {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, payload, 0, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  fsyncDir(path.dirname(file));
}

/**
 * S5 提交：候选文件永久保留为提交证据，提交使用与候选逐字节同一的副本。
 *
 * 提交临时文件命名 `. <seq>.commit.e<epoch>.<runIdHash16>.<candidateSha16>.<pid>.<ms>.tmp`：
 * 名字本身即可证明归属（seq/epoch/runId 哈希/candidateSha 前缀），且文件名唯一 → 永不覆盖既有残留。
 */
const COMMIT_TMP_RE = /\.([1-9][0-9]{0,9})\.commit\.e(\d{1,9})\.([0-9a-f]{16})\.([0-9a-f]{16})\.(\d{1,12})\.(\d{1,16})\.tmp$/;

export function runIdHash16(runId: string): string {
  return crypto.createHash('sha256').update(runId, 'utf8').digest('hex').slice(0, 16);
}

export function commitTmpName(seq: number, epoch: number, runId: string, candidateSha: string): string {
  return `.${seq}.commit.e${epoch}.${runIdHash16(runId)}.${candidateSha.slice(0, 16)}.${process.pid}.${Date.now()}.tmp`;
}

export interface CommitResidueScan {
  /** 名字可证明属于本事务的残留（本事务自己崩溃留下的），不会被消费，仅记录 */
  provable: string[];
  /** 名字指向别的事务/别的内容 → 证据冲突，必须 fail closed */
  foreign: string[];
}

export function scanCommitResidues(root: string, intent: { seq: number; epoch: number; runId: string; candidateSha: string }): CommitResidueScan {
  const dir = publishDir(root);
  if (!fs.existsSync(dir)) return { provable: [], foreign: [] };
  const provable: string[] = [];
  const foreign: string[] = [];
  for (const name of fs.readdirSync(dir)) {
    const m = COMMIT_TMP_RE.exec(name);
    if (!m) continue;
    const okSeq = Number(m[1]) === intent.seq;
    const okEpoch = Number(m[2]) === intent.epoch;
    const okRun = m[3] === runIdHash16(intent.runId);
    const okSha = m[4] === intent.candidateSha.slice(0, 16);
    if (okSeq && okEpoch && okRun && okSha) provable.push(name);
    else foreign.push(name);
  }
  return { provable, foreign };
}

function commitCandidateToPointer(
  root: string,
  intent: { seq: number; epoch: number; runId: string; candidateSha: string },
  candFile: string,
  hooks: PublishHooks = {},
): void {
  const raw = fs.readFileSync(candFile, 'utf8');
  const sha = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
  if (sha !== intent.candidateSha) throw new Error('候选内容与 candidateSha 不符，拒绝提交');
  const tmp = path.join(publishDir(root), commitTmpName(intent.seq, intent.epoch, intent.runId, intent.candidateSha));
  const fd = fs.openSync(tmp, 'w');
  hooks.afterCommitOpen?.();
  try {
    fs.writeSync(fd, raw, 0, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  const wrote = sha256File(tmp);
  if (wrote !== intent.candidateSha) throw new Error('提交副本落盘 SHA 不符，拒绝 rename');
  hooks.afterCommitFsync?.();
  fs.renameSync(tmp, pointerPath(root));
}

export function readPointer(root: string): { doc: PointerDoc | null; sha: string | null; raw: string | null } {
  const file = pointerPath(root);
  if (!fs.existsSync(file)) return { doc: null, sha: null, raw: null };
  const raw = fs.readFileSync(file, 'utf8');
  let doc: PointerDoc | null = null;
  try {
    doc = JSON.parse(raw) as PointerDoc;
  } catch {
    doc = null;
  }
  return { doc, sha: crypto.createHash('sha256').update(raw).digest('hex'), raw };
}

export function readIntents(root: string): PublishIntent[] {
  const dir = intentsDir(root);
  if (!fs.existsSync(dir)) return [];
  const out: PublishIntent[] = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const m = /^([1-9][0-9]{0,9})\.json$/.exec(name);
    if (!m) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as PublishIntent;
      out.push({ ...parsed, corrupt: false });
    } catch {
      out.push({ seq: Number(m[1]), corrupt: true } as PublishIntent);
    }
  }
  return out.sort((a, b) => a.seq - b.seq);
}

export function computeSeq(publishSeq: number, baseSeq: number): number {
  return Math.max(publishSeq, baseSeq) + 1;
}

function guardMatches(run: RunState, guard: RunGuard): boolean {
  return run.runId === guard.runId && run.epoch === guard.epoch;
}

export interface PublishOptions {
  root: string;
  run: RunState;
  guard: RunGuard;
  identity: AllocIdentity;
  baseSeq: number;
  inputSha256: string;
  payload: unknown;
  faults?: Faults;
  hooks?: PublishHooks;
}

/**
 * S1–S6 全流程。返回四类结果之一，绝不把提交点之后的失败打包成"普通失败"。
 */
export function publish(options: PublishOptions): PublishResult {
  const { root, run, guard, identity, faults = {}, hooks = {} } = options;
  const seq = computeSeq(run.publishSeq, options.baseSeq);
  const pdir = publishDir(root);
  const idir = intentsDir(root);
  ensureDir(pdir);
  ensureDir(idir);

  // ---- S1 发布前快照 -------------------------------------------------
  const snapshot: Record<string, unknown> = {
    schema: SNAPSHOT_SCHEMA,
    seq,
    baseSeq: options.baseSeq,
    runId: run.runId,
    epoch: run.epoch,
    inputSha256: options.inputSha256,
    payload: options.payload,
    createdAt: new Date().toISOString(),
  };
  const snapPath = snapshotPath(root, seq);
  try {
    if (faults.snapshotWrite) throw ioError('snapshot write injected failure', faults.snapshotWrite);
    writeAtomic(snapPath, JSON.stringify(snapshot));
  } catch (error) {
    return { status: 'PRE_COMMIT_FAILED', seq, code: 'SNAPSHOT_WRITE_FAILED', detail: (error as Error).message };
  }
  const snapshotSha = sha256File(snapPath) as string;
  hooks.afterS1?.();

  // ---- S2 候选：tmp → fsync → rename → fsync(candidates dir) --------
  // 冻结命名：publish/candidates/<baseSeq+1>.<runId>.e<epoch>[.<attempt>].json
  const pointerCandidate: PointerDoc = {
    schema: POINTER_SCHEMA,
    seq,
    epoch: run.epoch,
    runId: run.runId,
    baseSeq: options.baseSeq,
    snapshotRef: path.relative(root, snapPath),
    snapshotSha,
    createdAt: new Date().toISOString(),
  };
  ensureDir(candidatesDir(root));
  const candTmp = path.join(candidatesDir(root), `.${process.pid}.${Date.now()}.candidate.tmp`);
  const candPayload = JSON.stringify(pointerCandidate);
  let candidateSha = crypto.createHash('sha256').update(candPayload).digest('hex');
  try {
    const fd = fs.openSync(candTmp, 'w');
    try {
      fs.writeSync(fd, candPayload, 0, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    return { status: 'PRE_COMMIT_FAILED', seq, code: 'CANDIDATE_WRITE_FAILED', detail: (error as Error).message };
  }
  let candPath = '';
  try {
    let attempt = 0;
    for (;;) {
      const probe = candidatePathFor(root, options.baseSeq, run.runId, run.epoch, attempt);
      if (!fs.existsSync(probe)) {
        candPath = probe;
        break;
      }
      if (sha256File(probe) === candidateSha) {
        // 同名候选内容逐字节一致：直接复用，不覆盖既有文件
        candPath = probe;
        fs.rmSync(candTmp, { force: true });
        break;
      }
      attempt += 1;
      if (attempt > 99) throw new Error('候选 attempt 用尽（同名不同内容）');
    }
    if (fs.existsSync(candTmp)) {
      if (faults.candidateRename) throw ioError('candidate rename injected failure', faults.candidateRename);
      fs.renameSync(candTmp, candPath);
    }
    fsyncDir(candidatesDir(root));
  } catch (error) {
    return { status: 'PRE_COMMIT_FAILED', seq, code: 'CANDIDATE_WRITE_FAILED', detail: (error as Error).message };
  }
  const candShaOnDisk = sha256File(candPath);
  if (candShaOnDisk === null) {
    return { status: 'PRE_COMMIT_FAILED', seq, code: 'CANDIDATE_WRITE_FAILED', detail: '候选文件未落盘' };
  }
  candidateSha = candShaOnDisk;
  hooks.afterS2?.();

  // ---- V1–V6 --------------------------------------------------------
  const currentRun = readRunState(root);
  if (!currentRun || !guardMatches(currentRun, guard)) {
    return { status: 'PRE_COMMIT_FAILED', seq, code: 'V1_OWNERSHIP_MISMATCH', detail: 'run.json 或 Guard 不一致' };
  }
  const pointer = readPointer(root);
  if ((pointer.doc?.seq ?? 0) !== options.baseSeq) {
    return { status: 'PRE_COMMIT_FAILED', seq, code: 'V2_POINTER_MISMATCH', detail: `pointer.seq=${pointer.doc?.seq ?? 0} ≠ baseSeq=${options.baseSeq}` };
  }
  const candDoc = JSON.parse(fs.readFileSync(candPath, 'utf8')) as PointerDoc;
  if (candDoc.baseSeq !== options.baseSeq || candDoc.seq !== seq) {
    return { status: 'PRE_COMMIT_FAILED', seq, code: 'V3_CANDIDATE_INVALID', detail: '候选 payload 的 baseSeq/seq 不符' };
  }
  if (!candidateNameHasBase(candPath, options.baseSeq)) {
    return { status: 'PRE_COMMIT_FAILED', seq, code: 'V3_CANDIDATE_INVALID', detail: '候选名不以 <baseSeq+1>. 开头' };
  }
  try {
    const devCand = fs.statSync(pdir).dev;
    const devPointer = fs.statSync(root).dev;
    if (devCand !== devPointer) {
      return { status: 'PRE_COMMIT_FAILED', seq, code: 'V4_CROSS_FS', detail: '候选与指针不在同一文件系统' };
    }
  } catch (error) {
    return { status: 'PRE_COMMIT_FAILED', seq, code: 'V4_CROSS_FS', detail: (error as Error).message };
  }
  if (!fs.existsSync(snapPath) || sha256File(snapPath) !== snapshotSha) {
    return { status: 'PRE_COMMIT_FAILED', seq, code: 'V5_SNAPSHOT_INVALID', detail: '快照缺失或 SHA 不符' };
  }
  if (seq < options.baseSeq + 1 || fs.existsSync(intentPath(root, seq))) {
    return { status: 'PRE_COMMIT_FAILED', seq, code: 'V6_SEQ_CONFLICT', detail: `seq=${seq} 越界或已有 intent` };
  }
  hooks.afterV6?.();

  // ---- S3 pending intent --------------------------------------------
  const intent: PublishIntent = {
    schema: PUBLISH_INTENT_SCHEMA,
    seq,
    baseSeq: options.baseSeq,
    candidatePath: path.relative(root, candPath),
    candidateSha,
    snapshotSha,
    runId: run.runId,
    epoch: run.epoch,
    holderId: identity.holderId,
    hostId: identity.hostId,
    pid: identity.pid,
    pidStartTime: identity.pidStartTime,
    kind: 'work-model',
    state: 'pending',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  try {
    if (faults.intentWrite) throw ioError('intent write injected failure', faults.intentWrite);
    writeAtomic(intentPath(root, seq), JSON.stringify(intent));
  } catch (error) {
    return { status: 'PRE_COMMIT_FAILED', seq, code: 'INTENT_WRITE_FAILED', detail: (error as Error).message };
  }
  hooks.afterS3?.();

  // ---- S4 烧 publishSeq（仅当 Q == S-1）------------------------------
  const freshRun = readRunState(root) as RunState;
  if (freshRun.publishSeq !== seq - 1) {
    return {
      status: 'PRE_COMMIT_FAILED',
      seq,
      code: 'V6_SEQ_CONFLICT',
      detail: `Q=${freshRun.publishSeq} 不等于 S-1=${seq - 1}`,
    };
  }
  try {
    if (faults.seqBurn) throw ioError('seq burn injected failure', faults.seqBurn);
    writeRunStateAtomic(root, { ...freshRun, publishSeq: seq });
  } catch (error) {
    return { status: 'PRE_COMMIT_FAILED', seq, code: 'SEQ_BURN_FAILED', detail: (error as Error).message };
  }
  hooks.afterS4?.();

  // ---- 锁内再读指针仍 == baseSeq（Amd06 §4 复核项） -----------------
  const recheck = readPointer(root);
  if ((recheck.doc?.seq ?? 0) !== options.baseSeq) {
    return { status: 'PRE_COMMIT_FAILED', seq, code: 'V2_POINTER_MISMATCH', detail: 'S5 前指针已变化' };
  }

  // ---- S5 唯一提交点：候选保留（提交证据），提交用逐字节同一副本 ----
  // 提交前先核残留：名字证明属于别的事务 → fail closed，不覆盖、不改指针
  const residue = scanCommitResidues(root, { seq, epoch: run.epoch, runId: run.runId, candidateSha });
  if (residue.foreign.length > 0) {
    return {
      status: 'PRE_COMMIT_FAILED', seq, code: 'RECOVERY_STATE_INCONSISTENT',
      detail: `提交残留归属冲突：${residue.foreign.join(',')}`,
    };
  }
  try {
    if (faults.pointerRename) throw ioError('pointer rename injected failure', faults.pointerRename);
    commitCandidateToPointer(root, { seq, epoch: run.epoch, runId: run.runId, candidateSha }, candPath, hooks);
  } catch (error) {
    return { status: 'PRE_COMMIT_FAILED', seq, code: 'RENAME_FAILED', detail: (error as Error).message };
  }
  hooks.afterS5Rename?.();

  try {
    if (faults.pointerDirFsync) throw ioError('pointer dir fsync injected failure', faults.pointerDirFsync);
    fsyncDir(root);
  } catch (error) {
    return { status: 'PUBLISH_DURABILITY_UNKNOWN', seq, detail: (error as Error).message };
  }
  const pointerSha = sha256File(pointerPath(root)) as string;
  if (pointerSha !== candidateSha) {
    return { status: 'PUBLISH_DURABILITY_UNKNOWN', seq, detail: '指针 SHA 与 candidateSha 不一致（提交内容异常）' };
  }
  hooks.afterS5Fsync?.();

  // ---- S6 记账 ------------------------------------------------------
  hooks.beforeS6?.();
  try {
    if (faults.s6Write) throw ioError('s6 write injected failure', faults.s6Write);
    writeAtomic(
      intentPath(root, seq),
      JSON.stringify({ ...intent, state: 'committed', pointerSha, updatedAt: new Date().toISOString() }),
    );
  } catch (error) {
    return { status: 'COMMITTED_UNRECORDED', seq, pointerSha, detail: (error as Error).message };
  }

  return { status: 'PUBLISHED', seq, pointerSha, intentPath: intentPath(root, seq) };
}

// ---- 恢复判定 ---------------------------------------------------------

export type RecoveryOutcome =
  | 'COMPLETED'          // 第 1/2 行：补提交后已 committed
  | 'S6_ONLY_DONE'       // 第 4/6 行：只补账
  | 'LOST_CANDIDATE'     // 第 3 行
  | 'OVERTAKEN'          // 第 8 行
  | 'STOPPED';           // 5/7/9/10/11/12/13 行

export interface RecoveryAction {
  seq: number;
  row: number;
  outcome: RecoveryOutcome;
  code?: string;
  detail?: string;
  pointerShaBefore: string | null;
  pointerShaAfter: string | null;
}

export interface RecoveryReport {
  actions: RecoveryAction[];
  blocked: boolean;
  pointerShaBefore: string | null;
  pointerShaAfter: string | null;
}

function chainProven(root: string, intents: PublishIntent[], fromSeq: number, targetSeq: number, pointerSha: string): boolean {
  let cur = fromSeq;
  let guard = 0;
  while (cur !== targetSeq) {
    const hit = intents.find((i) => i.seq === cur && i.state === 'committed');
    if (!hit || guard > intents.length + 1) return false;
    cur = hit.baseSeq;
    guard += 1;
    if (cur < targetSeq) return false;
  }
  const top = intents.find((i) => i.seq === fromSeq);
  return !!top && top.pointerSha === pointerSha;
}

/**
 * 终态跳过前置校验（BS-01 收紧）：
 * - 终态自身必须自洽：lost_candidate 不得是"候选完整有效"的状态，overtaken 必须已被指针超越；
 * - 序号链必须可证：overtaken / committed(S<P) 需要用逐跳 committed 链证明 S→P，证明不成立即停手。
 * 返回 ok 才允许跳过；否则 fail closed。
 */
function terminalSkipCheck(input: {
  root: string;
  intent: PublishIntent;
  pointerSeq: number;
  pointerSha: string | null;
  intents: PublishIntent[];
}): { ok: true } | { ok: false; code: string; detail: string } {
  const { root, intent, pointerSeq, pointerSha, intents } = input;
  const S = intent.seq;

  if (intent.state === 'lost_candidate') {
    // 自身自洽：候选若完整有效（名字合规 + SHA 与 intent 记录一致），就不可能是 lost_candidate
    const cand = intent.candidatePath ? path.join(root, intent.candidatePath) : '';
    if (cand && fs.existsSync(cand) && candidateNameHasBase(intent.candidatePath as string, intent.baseSeq) && sha256File(cand) === intent.candidateSha) {
      return { ok: false, code: 'INTENT_CORRUPT', detail: 'lost_candidate 但候选完整有效（终态自相矛盾）' };
    }
    if (pointerSeq === S) return { ok: false, code: 'INTENT_CORRUPT', detail: 'lost_candidate 但指针已指向该 seq' };
    if (pointerSeq < S) return { ok: true };
    // 指针已越过：必须有一个从更早 base 越过 S 的 committed 后继，否则链不自洽
    const later = intents.find((i) => i.seq === pointerSeq && i.state === 'committed' && i.baseSeq < S);
    if (later) return { ok: true };
    if (pointerSha && chainProven(root, intents, pointerSeq, S, pointerSha)) return { ok: true };
    return { ok: false, code: 'RECOVERY_CHAIN_UNPROVEN', detail: `lost_candidate 上方指针链未证明越过 S=${S}` };
  }

  if (intent.state === 'overtaken') {
    if (pointerSeq <= S) return { ok: false, code: 'RECOVERY_STATE_INCONSISTENT', detail: `overtaken 但指针 ${pointerSeq} 未超越 S=${S}` };
    if (!pointerSha || !chainProven(root, intents, pointerSeq, S, pointerSha)) {
      return { ok: false, code: 'RECOVERY_CHAIN_UNPROVEN', detail: `overtaken 链 ${pointerSeq}→${S} 不成立` };
    }
    return { ok: true };
  }

  // committed 且 S < P
  if (!pointerSha || !chainProven(root, intents, pointerSeq, S, pointerSha)) {
    return { ok: false, code: 'RECOVERY_CHAIN_UNPROVEN', detail: `committed 链 ${pointerSeq}→${S} 不成立` };
  }
  return { ok: true };
}

function sixChecksPass(input: {
  root: string;
  intent: PublishIntent;
  run: RunState;
  guard: RunGuard;
  pointerSeq: number;
}): { ok: boolean; code?: string; detail?: string } {
  const { root, intent, run, guard, pointerSeq } = input;
  if (intent.state !== 'pending') return { ok: false, code: 'RECOVERY_STATE_INCONSISTENT', detail: 'intent 非 pending' };
  if (intent.baseSeq !== pointerSeq) return { ok: false, code: 'RECOVERY_STATE_INCONSISTENT', detail: 'baseSeq ≠ 指针' };
  if (intent.seq < intent.baseSeq + 1) return { ok: false, code: 'INTENT_CORRUPT', detail: 'seq 越界' };
  if (run.publishSeq !== intent.seq - 1 && run.publishSeq !== intent.seq) {
    return { ok: false, code: 'RECOVERY_SEQ_CONFLICT', detail: `Q=${run.publishSeq} 不在 {S-1,S}` };
  }
  if (!guardMatches(run, guard)) return { ok: false, code: 'RECOVERY_STATE_INCONSISTENT', detail: 'Guard 不一致' };
  const cand = path.join(root, intent.candidatePath ?? '');
  const exists = !!intent.candidatePath && fs.existsSync(cand);
  if (!exists) return { ok: false, code: 'CANDIDATE_MISSING', detail: '候选缺失（可转 lost_candidate）' };
  if (!candidateNameHasBase(intent.candidatePath as string, intent.baseSeq)) {
    return { ok: false, code: 'CANDIDATE_NAME_INVALID', detail: '候选名不以 <baseSeq+1>. 开头（证据不一致，停手）' };
  }
  const sha = sha256File(cand);
  if (sha !== intent.candidateSha) return { ok: false, code: 'CANDIDATE_SHA_MISMATCH', detail: '候选 SHA 不符（证据不一致，停手）' };
  try {
    if (fs.statSync(path.dirname(cand)).dev !== fs.statSync(root).dev) {
      return { ok: false, code: 'CROSS_FS_UNSUPPORTED', detail: '候选与指针跨 FS' };
    }
  } catch (error) {
    return { ok: false, code: 'RECOVERY_STATE_INCONSISTENT', detail: (error as Error).message };
  }
  return { ok: true };
}

/**
 * 恢复：只做"原事务的校验与继续提交"，不重新 prepare、不重算 seq、不建第二份 intent。
 */
export function recoverPublish(input: {
  root: string;
  run: RunState;
  guard: RunGuard;
  identity: AllocIdentity;
  faults?: Faults;
  hooks?: PublishHooks;
}): RecoveryReport {
  const { root, run, guard, faults = {}, hooks = {} } = input;
  const pointer = readPointer(root);
  const pointerShaBefore = pointer.sha;
  const intents = readIntents(root);
  hooks.duringRecovery?.('scan');

  const actions: RecoveryAction[] = [];
  const P = pointer.doc?.seq ?? 0;
  const Q = run.publishSeq;

  for (const intent of intents) {
    const S = intent.seq;
    const B = intent.baseSeq;
    const stateBefore = intent.state;
    if ((intent as PublishIntent & { corrupt?: boolean }).corrupt || !stateBefore) {
      actions.push({ seq: S ?? -1, row: 13, outcome: 'STOPPED', code: 'INTENT_CORRUPT', detail: 'intent 不可解析', pointerShaBefore, pointerShaAfter: pointerShaBefore });
      break;
    }

    // 第 13 行：损坏
    if (typeof B !== 'number' || typeof S !== 'number' || S < B + 1) {
      actions.push({ seq: S ?? -1, row: 13, outcome: 'STOPPED', code: 'INTENT_CORRUPT', detail: 'intent 损坏或 seq < baseSeq+1', pointerShaBefore, pointerShaAfter: pointerShaBefore });
      break;
    }
    // 第 11 行 / 第 12 行
    if (P < B) {
      actions.push({ seq: S, row: 11, outcome: 'STOPPED', code: 'RECOVERY_STATE_INCONSISTENT', detail: `P(${P}) < B(${B})`, pointerShaBefore, pointerShaAfter: pointerShaBefore });
      break;
    }
    if (Q < B) {
      actions.push({ seq: S, row: 12, outcome: 'STOPPED', code: 'RECOVERY_STATE_INCONSISTENT', detail: `Q(${Q}) < B(${B})`, pointerShaBefore, pointerShaAfter: pointerShaBefore });
      break;
    }
    // 合法终态：先校验"该终态自身"与"序号链完整性"，通过后才允许跳过；链矛盾一律 fail closed。
    if (stateBefore === 'lost_candidate' || stateBefore === 'overtaken' || (stateBefore === 'committed' && S < P)) {
      const verdict = terminalSkipCheck({ root, intent, pointerSeq: P, pointerSha: pointer.sha, intents });
      if (!verdict.ok) {
        actions.push({ seq: S, row: verdict.code === 'INTENT_CORRUPT' ? 13 : 9, outcome: 'STOPPED', code: verdict.code, detail: verdict.detail, pointerShaBefore, pointerShaAfter: pointerShaBefore });
        break;
      }
      continue;
    }
    // 第 4/5/6 行：P == S
    if (P === S) {
      const shaNow = pointer.sha;
      // 提交后候选本应作为提交证据常驻；存在但不符视为证据损坏，停手不补账
      const evidence = path.join(root, intent.candidatePath ?? '');
      const evidenceSha = intent.candidatePath ? sha256File(evidence) : null;
      const evidenceNote = evidenceSha === null ? 'candidate_evidence_missing' : evidenceSha !== intent.candidateSha ? 'candidate_sha_mismatch' : undefined;
      if (intent.candidatePath && evidenceSha !== null && !candidateNameHasBase(intent.candidatePath, B)) {
        actions.push({ seq: S, row: 5, outcome: 'STOPPED', code: 'RECOVERY_STATE_INCONSISTENT', detail: '候选证据名不以 <baseSeq+1>. 开头', pointerShaBefore, pointerShaAfter: shaNow });
        break;
      }
      if (evidenceNote === 'candidate_sha_mismatch') {
        actions.push({ seq: S, row: 5, outcome: 'STOPPED', code: 'RECOVERY_STATE_INCONSISTENT', detail: '候选证据 SHA 不符', pointerShaBefore, pointerShaAfter: shaNow });
        break;
      }
      if (Q === S) {
        if (shaNow !== intent.candidateSha) {
          actions.push({ seq: S, row: 5, outcome: 'STOPPED', code: 'RECOVERY_STATE_INCONSISTENT', detail: '指针 SHA ≠ candidateSha', pointerShaBefore, pointerShaAfter: shaNow });
          break;
        }
        if (stateBefore === 'pending') {
          hooks.duringRecovery?.('beforeS6');
          try {
            if (faults.s6Write) throw ioError('s6 injected', faults.s6Write);
            writeAtomic(intentPath(root, S), JSON.stringify({ ...intent, state: 'committed', pointerSha: shaNow, updatedAt: new Date().toISOString() }));
            actions.push({ seq: S, row: 4, outcome: 'S6_ONLY_DONE', detail: evidenceNote, pointerShaBefore, pointerShaAfter: shaNow });
          } catch (error) {
            actions.push({ seq: S, row: 4, outcome: 'STOPPED', code: 'S6_WRITE_FAILED', detail: (error as Error).message, pointerShaBefore, pointerShaAfter: shaNow });
            break;
          }
        } else {
          actions.push({ seq: S, row: 4, outcome: 'S6_ONLY_DONE', detail: `已是 ${stateBefore}${evidenceNote ? `; ${evidenceNote}` : ''}`, pointerShaBefore, pointerShaAfter: shaNow });
        }
        continue;
      }
      if (Q > S) {
        if (shaNow !== intent.candidateSha) {
          actions.push({ seq: S, row: 5, outcome: 'STOPPED', code: 'RECOVERY_STATE_INCONSISTENT', detail: 'Q>S 但指针 SHA 不符', pointerShaBefore, pointerShaAfter: shaNow });
          break;
        }
        if (stateBefore === 'pending') {
          writeAtomic(intentPath(root, S), JSON.stringify({ ...intent, state: 'committed', pointerSha: shaNow, updatedAt: new Date().toISOString() }));
        }
        actions.push({ seq: S, row: 6, outcome: 'S6_ONLY_DONE', detail: evidenceNote, pointerShaBefore, pointerShaAfter: shaNow });
        continue;
      }
    }
    // 第 7 行：B < P < S
    if (P > B && P < S) {
      actions.push({ seq: S, row: 7, outcome: 'STOPPED', code: 'RECOVERY_STATE_INCONSISTENT', detail: `B(${B}) < P(${P}) < S(${S})`, pointerShaBefore, pointerShaAfter: pointerShaBefore });
      break;
    }
    // 第 8/9 行：P > S
    if (P > S) {
      const proven = chainProven(root, intents, P, S, pointer.sha ?? '');
      if (!proven) {
        actions.push({ seq: S, row: 9, outcome: 'STOPPED', code: 'RECOVERY_CHAIN_UNPROVEN', detail: '逐跳链证明不成立', pointerShaBefore, pointerShaAfter: pointerShaBefore });
        break;
      }
      if (stateBefore === 'pending') {
        writeAtomic(intentPath(root, S), JSON.stringify({ ...intent, state: 'overtaken', updatedAt: new Date().toISOString() }));
      }
      actions.push({ seq: S, row: 8, outcome: 'OVERTAKEN', pointerShaBefore, pointerShaAfter: pointerShaBefore });
      continue;
    }
    // 第 10 行：P == B 且 Q > S
    if (P === B && Q > S) {
      const laterVisible = intents.some((i) => i.seq > S && i.baseSeq === B && i.state === 'pending');
      actions.push({
        seq: S, row: 10, outcome: 'STOPPED',
        code: laterVisible ? 'RECOVERY_SEQ_CONFLICT' : 'RECOVERY_STATE_INCONSISTENT',
        detail: laterVisible ? '同 baseSeq 下更晚事务可见' : '同 baseSeq 下不可见冲突',
        pointerShaBefore, pointerShaAfter: pointerShaBefore,
      });
      break;
    }
    // 第 1/2/3 行：P == B
    if (P === B) {
      const checks = sixChecksPass({ root, intent, run, guard, pointerSeq: P });
      if (!checks.ok) {
        if (checks.code === 'CANDIDATE_MISSING' || checks.code === 'CROSS_FS_UNSUPPORTED') {
          if (stateBefore === 'pending') {
            writeAtomic(intentPath(root, S), JSON.stringify({ ...intent, state: 'lost_candidate', updatedAt: new Date().toISOString() }));
          }
          actions.push({ seq: S, row: 3, outcome: 'LOST_CANDIDATE', code: checks.code, detail: checks.detail, pointerShaBefore, pointerShaAfter: pointer.sha });
          continue;
        }
        if (checks.code === 'CANDIDATE_NAME_INVALID' || checks.code === 'CANDIDATE_SHA_MISMATCH') {
          // 证据不一致：指针、intent、序号、候选全部零动作，整轮停手
          actions.push({ seq: S, row: 5, outcome: 'STOPPED', code: 'RECOVERY_STATE_INCONSISTENT', detail: checks.detail, pointerShaBefore, pointerShaAfter: pointerShaBefore });
          break;
        }
        actions.push({ seq: S, row: checks.code === 'INTENT_CORRUPT' ? 13 : 7, outcome: 'STOPPED', code: checks.code, detail: checks.detail, pointerShaBefore, pointerShaAfter: pointerShaBefore });
        break;
      }
      if (Q === S - 1) {
        // 第 1 行：补 S4
        try {
          if (faults.seqBurn) throw ioError('s4 injected', faults.seqBurn);
          writeRunStateAtomic(root, { ...(readRunState(root) as RunState), publishSeq: S });
        } catch (error) {
          actions.push({ seq: S, row: 1, outcome: 'STOPPED', code: 'SEQ_BURN_FAILED', detail: (error as Error).message, pointerShaBefore, pointerShaAfter: pointerShaBefore });
          break;
        }
      }
      hooks.duringRecovery?.('beforeCommit');
      // 第 1/2 行的 S5 + S6：复用 publish 的提交段语义
      const pointerRecheck = readPointer(root);
      if ((pointerRecheck.doc?.seq ?? 0) !== B) {
        actions.push({ seq: S, row: 7, outcome: 'STOPPED', code: 'RECOVERY_STATE_INCONSISTENT', detail: 'S5 前指针已变化', pointerShaBefore, pointerShaAfter: pointerRecheck.sha });
        break;
      }
      const cand = path.join(root, intent.candidatePath);
      const residue = scanCommitResidues(root, intent);
      if (residue.foreign.length > 0) {
        actions.push({ seq: S, row: 7, outcome: 'STOPPED', code: 'RECOVERY_STATE_INCONSISTENT', detail: `提交残留归属冲突：${residue.foreign.join(',')}`, pointerShaBefore, pointerShaAfter: pointer.sha });
        break;
      }
      try {
        if (fs.statSync(path.dirname(cand)).dev !== fs.statSync(root).dev) throw ioError('cross fs', 'EXDEV');
        commitCandidateToPointer(root, intent, cand);
      } catch (error) {
        actions.push({ seq: S, row: 1, outcome: 'STOPPED', code: 'RENAME_FAILED', detail: (error as Error).message, pointerShaBefore, pointerShaAfter: pointerShaBefore });
        break;
      }
      hooks.duringRecovery?.('afterCommit');
      try {
        fsyncDir(root);
      } catch (error) {
        actions.push({ seq: S, row: 1, outcome: 'STOPPED', code: 'PUBLISH_DURABILITY_UNKNOWN', detail: (error as Error).message, pointerShaBefore, pointerShaAfter: sha256File(pointerPath(root)) });
        break;
      }
      const newSha = sha256File(pointerPath(root)) as string;
      hooks.duringRecovery?.('beforeS6');
      try {
        if (faults.s6Write) throw ioError('s6 injected', faults.s6Write);
        writeAtomic(intentPath(root, S), JSON.stringify({ ...intent, state: 'committed', pointerSha: newSha, updatedAt: new Date().toISOString() }));
      } catch (error) {
        actions.push({ seq: S, row: 2, outcome: 'STOPPED', code: 'S6_WRITE_FAILED', detail: (error as Error).message, pointerShaBefore, pointerShaAfter: newSha });
        break;
      }
      actions.push({ seq: S, row: Q === S - 1 ? 1 : 2, outcome: 'COMPLETED', pointerShaBefore, pointerShaAfter: newSha });
      continue;
    }
    // 其余未覆盖组合 → 停手
    actions.push({ seq: S, row: 7, outcome: 'STOPPED', code: 'RECOVERY_STATE_INCONSISTENT', detail: '未覆盖的 (P,B,S,Q) 组合', pointerShaBefore, pointerShaAfter: pointerShaBefore });
    break;
  }

  const blocked = actions.some((a) => a.outcome === 'STOPPED');
  return { actions, blocked, pointerShaBefore, pointerShaAfter: sha256File(pointerPath(root)) };
}

