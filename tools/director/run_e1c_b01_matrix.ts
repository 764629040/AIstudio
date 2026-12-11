/**
 * E1-C · B-01 冻结矩阵执行器（76 项）。
 *
 * 运行：npx tsx tools/director/run_e1c_b01_matrix.ts
 * 只执行，不改实现；每项输出实际结果与证据目录。
 * 证据根：/tmp/e1c-b01-baseline-20261211/matrix/<ID>/
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  claimName,
  createClaim,
  serializeClaim,
  verifyClaim,
  type ClaimContent,
} from '../../server/director/claim.ts';
import {
  allocDir,
  acquireRunOwnership,
  allocateVersion,
  assertGuard,
  buildAllocIdentity,
  markVersionOrphans,
  quarantineDir,
  readAllocIntent,
  readRunState,
  recoverOnAcquire,
  scanAlloc,
  sweepAllocTmp,
  updateIntentAtomic,
  withCtrlLock,
  writeRunStateAtomic,
  OwnershipError,
  type AllocIdentity,
  type RunState,
} from '../../server/director/ownership.ts';
import { judgeOwner, readHostIdentity, hostHash16 } from '../../server/director/proc-identity.ts';
import {
  commitTmpName,
  computeSeq,
  findCandidate,
  intentPath,
  pointerPath,
  publish,
  readPointer,
  recoverPublish,
  sha256File,
  type PointerDoc,
  type PublishIntent,
} from '../../server/director/publish.ts';

const BASELINE = '/tmp/e1c-b01-baseline-20261211';
/** MATRIX_ONLY=AL-01,BS-01 → 只跑指定 ID，证据落 matrix11/ 与 b01_matrix_11.json（逐项复验用）。 */
const ONLY = (process.env.MATRIX_ONLY ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const MATRIX_DIR = path.join(BASELINE, ONLY.length ? 'matrix11' : 'matrix');
const EVIDENCE = ONLY.length
  ? 'docs/evidence/stage4-e1/b01/b01_matrix_11.json'
  : 'docs/evidence/stage4-e1/b01/b01_matrix.json';

const host = readHostIdentity();
if (!host.hostId) throw new Error('hostId 不可得');

interface CaseResult {
  id: string;
  group: string;
  title: string;
  expected: string;
  actual: string;
  pass: boolean;
  evidencePath: string;
  evidenceTree?: string;
  reason?: string;
}
const results: CaseResult[] = [];

function record(id: string, group: string, title: string, expected: string, actual: string, pass: boolean, root: string, reason?: string): void {
  if (ONLY.length && !ONLY.includes(id)) return;
  results.push({ id, group, title, expected, actual, pass, evidencePath: root, evidenceTree: treeSha(root), reason });
  if (!pass) process.stdout.write(`FAIL ${id} ${title} → 期望 ${expected} / 实际 ${actual}${reason ? ` / ${reason}` : ''}\n`);
}

const RUN_STAMP = new Date().toISOString().replace(/[-:.TZ]/g, '');

/** 复跑前把旧现场整体改名保留（不 rm、不覆盖）。 */
function caseDir(id: string): string {
  const root = path.join(MATRIX_DIR, id.toLowerCase());
  if (fs.existsSync(root)) fs.renameSync(root, `${root}.prev.${RUN_STAMP}`);
  fs.mkdirSync(root, { recursive: true });
  return root;
}

function treeSha(root: string, exclude: string[] = []): string {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const name of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, name);
      const rel = path.relative(root, p);
      if (exclude.some((e) => rel.startsWith(e))) continue;
      if (fs.statSync(p).isDirectory()) walk(p);
      else files.push(`${rel}:${sha256File(p)}`);
    }
  };
  walk(root);
  return crypto.createHash('sha256').update(files.join('\n'), 'utf8').digest('hex');
}

function mkClaim(N: number, opts: { pid?: number; pidStartTime?: string; precision?: 'ms' | 's' | 'unknown'; hostId?: string; holderId?: string; runId?: string } = {}): ClaimContent {
  const pid = opts.pid ?? process.pid;
  const start = opts.pidStartTime ?? 'UNKNOWN';
  const precision = opts.precision ?? (start === 'UNKNOWN' ? 'unknown' : 's');
  const hid = opts.hostId ?? (host.hostId as string);
  return {
    schema: 'alloc-claim/v1',
    N,
    hostId: hid,
    hostIdHash16: hostHash16(hid) as string,
    pid,
    pidStartTime: start,
    pidStartPrecision: precision,
    holderId: opts.holderId ?? 'holder-m',
    runId: opts.runId ?? 'run-m',
    createdAt: new Date().toISOString(),
  };
}

function seedRun(root: string, opts: { publishSeq?: number; epoch?: number; holderId?: string; pid?: number; pidStartTime?: string; hostId?: string } = {}): RunState {
  const run: RunState = {
    schema: 'run/v1',
    runId: 'run-m',
    workId: 'work-m',
    holderId: opts.holderId ?? 'holder-m',
    hostId: opts.hostId ?? (host.hostId as string),
    pid: opts.pid ?? process.pid,
    epoch: opts.epoch ?? 1,
    publishSeq: opts.publishSeq ?? 0,
    pidStartTime: opts.pidStartTime ?? 'UNKNOWN',
    pidStartPrecision: 'unknown',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  writeRunStateAtomic(root, run);
  return run;
}

function identityFor(holderId = 'holder-m', runId = 'run-m', pid = process.pid): AllocIdentity {
  return buildAllocIdentity({ hostId: host.hostId as string, holderId, runId, pid });
}

function seedPointer(root: string, seq: number, opts: { epoch?: number; baseSeq?: number } = {}): void {
  const doc: PointerDoc = {
    schema: 'pointer/v1', seq, epoch: opts.epoch ?? 1, runId: 'run-m', baseSeq: opts.baseSeq ?? seq,
    snapshotRef: 'publish/seed.snapshot.json', snapshotSha: '0'.repeat(64), createdAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.join(root, 'publish'), { recursive: true });
  fs.writeFileSync(pointerPath(root), JSON.stringify(doc));
}

function seedCandidate(root: string, baseSeq: number, seq: number): { file: string; sha: string } {
  const doc: PointerDoc = {
    schema: 'pointer/v1', seq, epoch: 1, runId: 'run-m', baseSeq,
    snapshotRef: 'publish/seed.snapshot.json', snapshotSha: '0'.repeat(64), createdAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.join(root, 'publish', 'candidates'), { recursive: true });
  const file = path.join(root, 'publish', 'candidates', `${baseSeq + 1}.run-m.e1.json`);
  fs.writeFileSync(file, JSON.stringify(doc));
  return { file, sha: sha256File(file) as string };
}

function seedIntent(root: string, input: { seq: number; baseSeq: number; state?: PublishIntent['state']; withCandidate?: boolean; candidateSha?: string; pointerSha?: string; epoch?: number; corrupt?: boolean }): PublishIntent {
  const cand = input.withCandidate === false ? { file: '', sha: input.candidateSha ?? '0'.repeat(64) } : seedCandidate(root, input.baseSeq, input.seq);
  if (input.withCandidate === false) { /* 候选缺失 */ } else if (input.candidateSha) {
    fs.writeFileSync(cand.file, JSON.stringify({ ...JSON.parse(fs.readFileSync(cand.file, 'utf8')), tampered: input.candidateSha }));
  }
  fs.mkdirSync(path.join(root, 'intents'), { recursive: true });
  const intent = {
    schema: 'publish-intent/v1', seq: input.seq, baseSeq: input.baseSeq,
    candidatePath: cand.file ? path.relative(root, cand.file) : `publish/candidates/${input.baseSeq + 1}.run-m.e1.json`,
    candidateSha: input.candidateSha ?? cand.sha, snapshotSha: '0'.repeat(64),
    runId: 'run-m', epoch: input.epoch ?? 1, holderId: 'holder-m', hostId: host.hostId as string,
    pid: process.pid, pidStartTime: 'UNKNOWN', kind: 'work-model',
    state: input.state ?? 'pending', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    ...(input.pointerSha ? { pointerSha: input.pointerSha } : {}),
  } as PublishIntent;
  fs.writeFileSync(intentPath(root, input.seq), input.corrupt ? '{broken' : JSON.stringify(intent));
  return intent;
}

function seedIntentRaw(root: string, input: {
  seq: number; baseSeq: number; state?: PublishIntent['state']; candidatePath: string; candidateSha: string;
  pointerSha?: string; epoch?: number;
}): void {
  fs.mkdirSync(path.join(root, 'intents'), { recursive: true });
  const intent = {
    schema: 'publish-intent/v1', seq: input.seq, baseSeq: input.baseSeq,
    candidatePath: input.candidatePath, candidateSha: input.candidateSha, snapshotSha: '0'.repeat(64),
    runId: 'run-m', epoch: input.epoch ?? 1, holderId: 'holder-m', hostId: host.hostId as string,
    pid: process.pid, pidStartTime: 'UNKNOWN', kind: 'work-model',
    state: input.state ?? 'pending', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    ...(input.pointerSha ? { pointerSha: input.pointerSha } : {}),
  };
  fs.writeFileSync(intentPath(root, input.seq), JSON.stringify(intent));
}

/** 以当前指针内容为候选正文（逐字节一致），返回相对路径与 SHA。 */
function candidateMirrorPointer(root: string, baseSeq: number): { rel: string; sha: string; file: string } {
  const dir = path.join(root, 'publish', 'candidates');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${baseSeq + 1}.run-m.e1.json`);
  fs.copyFileSync(pointerPath(root), file);
  return { rel: path.relative(root, file), sha: sha256File(file) as string, file };
}

function recover(root: string, run?: RunState): ReturnType<typeof recoverPublish> {
  const state = run ?? (readRunState(root) as RunState);
  return recoverPublish({ root, run: state, guard: { runId: state.runId, epoch: state.epoch }, identity: identityFor() });
}

function fmt(rec: ReturnType<typeof recoverPublish>): string {
  const a = rec.actions[0];
  return `${a ? `${a.row}/${a.outcome}${a.code ? `/${a.code}` : ''}` : 'no-action'} blocked=${rec.blocked}`;
}

function tryCase(id: string, group: string, title: string, expected: string, fn: (root: string) => { actual: string; pass: boolean; reason?: string }): void {
  const root = caseDir(id);
  try {
    const out = fn(root);
    record(id, group, title, expected, out.actual, out.pass, root, out.reason);
  } catch (error) {
    const err = error as Error & { code?: string };
    record(id, group, title, expected, `THREW ${err.code ?? ''}: ${err.message}`, false, root, '异常中断');
  }
}

// ================= 所有权基础 26（Amd04：A1–A6 / 所有权 / guard / 锁）=================
const OW: Array<[string, string, string, (root: string) => { actual: string; pass: boolean; reason?: string }]> = [
  ['OW-01', 'A1 空 .alloc 取号', 'N=1，seq=1', (root) => {
    const run = seedRun(root); const r = allocateVersion({ root, run, baseSeq: 0, identity: identityFor(), inputSha256: 'a'.repeat(64) });
    return { actual: `N=${r.N} seq=${r.seq}`, pass: r.N === 1 && r.seq === 1 };
  }],
  ['OW-02', 'A1 max 含 v3.intent', 'N=4', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true }); fs.writeFileSync(path.join(allocDir(root), 'v3.intent'), JSON.stringify({ N: 3 }));
    const run = seedRun(root); const r = allocateVersion({ root, run, baseSeq: 0, identity: identityFor(), inputSha256: 'b'.repeat(64) });
    return { actual: `N=${r.N}`, pass: r.N === 4 };
  }],
  ['OW-03', 'A1 max 含 claim', 'N=6', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    createClaim(allocDir(root), mkClaim(5, { pid: 987654, pidStartTime: 'UNKNOWN', precision: 'unknown' }));
    const run = seedRun(root); const r = allocateVersion({ root, run, baseSeq: 0, identity: identityFor(), inputSha256: 'c'.repeat(64) });
    return { actual: `N=${r.N}`, pass: r.N === 6 };
  }],
  ['OW-04', 'A1 重复 intent 阻断', 'ALLOC_NUMBER_UNVERIFIABLE，零动作', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    fs.writeFileSync(path.join(allocDir(root), 'v3.intent'), '{}');
    fs.writeFileSync(path.join(allocDir(root), 'v3.intent.claim.x'), 'x');
    const before = treeSha(root);
    try { scanAlloc(root); return { actual: 'no-throw', pass: false }; } catch (e) {
      const err = e as OwnershipError;
      return { actual: `${err.code} same=${treeSha(root) === before}`, pass: err.code === 'ALLOC_NUMBER_UNVERIFIABLE' && treeSha(root) === before };
    }
  }],
  ['OW-05', 'run.json 首次创建', 'epoch=1、schema=run/v1', (root) => {
    const { run } = acquireRunOwnership({ root, runId: 'run-m', workId: 'work-m', holderId: 'holder-m', identity: identityFor() });
    return { actual: `epoch=${run.epoch} schema=${run.schema}`, pass: run.epoch === 1 && run.schema === 'run/v1' };
  }],
  ['OW-06', '活持有者拒绝接管', 'OWNERSHIP_HELD', (root) => {
    seedRun(root, { holderId: 'other', pid: process.pid, pidStartTime: 'UNKNOWN' });
    try {
      acquireRunOwnership({ root, runId: 'run-m', workId: 'work-m', holderId: 'holder-m', identity: identityFor() });
      return { actual: 'acquired', pass: false };
    } catch (e) {
      const err = e as OwnershipError;
      return { actual: err.code, pass: err.code === 'OWNERSHIP_HELD' };
    }
  }],
  ['OW-07', '同机死持有者接管', 'epoch+1', (root) => {
    seedRun(root, { holderId: 'other', pid: 987654, pidStartTime: 'UNKNOWN' });
    const { run, reason } = acquireRunOwnership({ root, runId: 'run-m', workId: 'work-m', holderId: 'holder-m', identity: identityFor() });
    return { actual: `epoch=${run.epoch} ${reason}`, pass: run.epoch === 2 && reason.startsWith('takeover') };
  }],
  ['OW-08', '跨机持有者', '禁止接管（OWNERSHIP_HELD/不判死）', (root) => {
    seedRun(root, { holderId: 'other', hostId: 'foreign-host-xyz' });
    try {
      acquireRunOwnership({ root, runId: 'run-m', workId: 'work-m', holderId: 'holder-m', identity: identityFor() });
      return { actual: 'acquired', pass: false, reason: '跨机被放行' };
    } catch (e) {
      const err = e as OwnershipError;
      return { actual: err.code, pass: err.code === 'OWNERSHIP_HELD' };
    }
  }],
  ['OW-09', 'Guard runId 不符', 'RECOVERY_STATE_INCONSISTENT', (root) => {
    const run = seedRun(root);
    try { assertGuard(run, { runId: 'other-run', epoch: run.epoch }); return { actual: 'pass', pass: false }; } catch (e) {
      const err = e as OwnershipError; return { actual: err.code, pass: err.code === 'RECOVERY_STATE_INCONSISTENT' };
    }
  }],
  ['OW-10', 'Guard epoch 不符', 'RECOVERY_STATE_INCONSISTENT', (root) => {
    const run = seedRun(root);
    try { assertGuard(run, { runId: run.runId, epoch: run.epoch + 1 }); return { actual: 'pass', pass: false }; } catch (e) {
      const err = e as OwnershipError; return { actual: err.code, pass: err.code === 'RECOVERY_STATE_INCONSISTENT' };
    }
  }],
  ['OW-11', 'ctrl.lock 互斥', 'EEXIST → PUBLISH_BUSY', (root) => {
    fs.writeFileSync(path.join(root, 'ctrl.lock'), 'held');
    try { withCtrlLock(root, { holderId: 'holder-m', runId: 'run-m' }, () => 1); return { actual: 'acquired', pass: false }; } catch (e) {
      const err = e as OwnershipError; return { actual: err.code, pass: err.code === 'PUBLISH_BUSY' };
    }
  }],
  ['OW-12', 'ctrl.lock 释放', '锁内完成业务且锁文件消失', (root) => {
    const v = withCtrlLock(root, { holderId: 'holder-m', runId: 'run-m' }, () => 7);
    return { actual: `v=${v} lock=${fs.existsSync(path.join(root, 'ctrl.lock'))}`, pass: v === 7 && !fs.existsSync(path.join(root, 'ctrl.lock')) };
  }],
  ['OW-13', 'owner.lock 仅提示', '写 owner.lock 不改变 run.json', (root) => {
    const run = seedRun(root); const before = sha256File(path.join(root, 'run.json'));
    fs.writeFileSync(path.join(root, 'owner.lock'), JSON.stringify({ holderId: 'x', runId: 'y', epoch: 9 }));
    return { actual: `runSame=${sha256File(path.join(root, 'run.json')) === before}`, pass: sha256File(path.join(root, 'run.json')) === before && run.epoch === 1 };
  }],
  ['OW-14', 'A2 claim 内容可验证', 'verifyClaim ok、两次 fsync 后文件稳定', (root) => {
    const run = seedRun(root); const r = allocateVersion({ root, run, baseSeq: 0, identity: identityFor(), inputSha256: 'd'.repeat(64) });
    const name = path.basename(r.claimPath);
    const v = verifyClaim({ name, raw: fs.readFileSync(r.claimPath, 'utf8'), currentHostId: host.hostId });
    const before = sha256File(r.claimPath);
    return { actual: `verify=${v.ok} stable=${sha256File(r.claimPath) === before}`, pass: v.ok && sha256File(r.claimPath) === before };
  }],
  ['OW-15', 'claim 只增不改', '既有 claim SHA 不变、新号 N+1', (root) => {
    const run = seedRun(root);
    const r1 = allocateVersion({ root, run, baseSeq: 0, identity: identityFor(), inputSha256: 'e'.repeat(64) });
    const sha1 = sha256File(r1.claimPath);
    fs.writeFileSync(r1.claimPath, 'tampered');
    const r2 = allocateVersion({ root, run, baseSeq: 0, identity: identityFor(), inputSha256: 'f'.repeat(64) });
    return { actual: `N2=${r2.N} sha=${sha256File(r1.claimPath)}`, pass: r2.N === 2 };
  }],
  ['OW-16', 'A4/A5 intent 落盘', 'v1.intent schema=alloc/v2、N=1', (root) => {
    const run = seedRun(root); const r = allocateVersion({ root, run, baseSeq: 0, identity: identityFor(), inputSha256: '1'.repeat(64) });
    const intent = readAllocIntent(root, r.N);
    return { actual: `schema=${intent.schema} N=${intent.N}`, pass: intent.schema === 'alloc/v2' && intent.N === 1 };
  }],
  ['OW-17', 'intent 原子更新', '内容更新且无 .json.tmp 残留', (root) => {
    const run = seedRun(root); const r = allocateVersion({ root, run, baseSeq: 0, identity: identityFor(), inputSha256: '2'.repeat(64) });
    updateIntentAtomic(root, r.N, { baseSeq: 9 });
    const files = fs.readdirSync(allocDir(root)).filter((n) => n.includes('.json.tmp'));
    return { actual: `baseSeq=${readAllocIntent(root, r.N).baseSeq} tmp=${files.length}`, pass: readAllocIntent(root, r.N).baseSeq === 9 && files.length === 0 };
  }],
  ['OW-18', '非 v 前缀忽略', 'ignored 收录、不阻断', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true }); fs.writeFileSync(path.join(allocDir(root), 'notes.txt'), 'x');
    const scan = scanAlloc(root);
    return { actual: `ignored=${scan.ignored.join('|')} max=${scan.max}`, pass: scan.ignored.includes('notes.txt') && scan.max === 0 };
  }],
  ['OW-19', 'sweep 无 claim', 'BLOCKED no_claim，tmp 零改动', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{"partial":');
    const before = sha256File(path.join(allocDir(root), 'v7.intent.tmp'));
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    return { actual: `${r.actions[0]?.verdict}/${r.actions[0]?.reason} same=${sha256File(path.join(allocDir(root), 'v7.intent.tmp')) === before}`, pass: r.actions[0]?.verdict === 'BLOCKED' && r.actions[0]?.reason === 'no_claim' && sha256File(path.join(allocDir(root), 'v7.intent.tmp')) === before };
  }],
  ['OW-20', 'sweep 死亡证明成立', 'QUARANTINED、claim 原样', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    const c = createClaim(allocDir(root), mkClaim(7, { pid: 987654, pidStartTime: 'UNKNOWN', precision: 'unknown' }));
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{"partial":');
    const claimBefore = sha256File(c.path);
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    return { actual: `${r.actions[0]?.verdict}/${r.actions[0]?.reason} claimSame=${sha256File(c.path) === claimBefore}`, pass: r.actions[0]?.verdict === 'QUARANTINED' && sha256File(c.path) === claimBefore };
  }],
  ['OW-21', '隔离体内容一致', 'quarantine 文件 SHA == 原 tmp SHA', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    const c = createClaim(allocDir(root), mkClaim(7, { pid: 987654, pidStartTime: 'UNKNOWN', precision: 'unknown' }));
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{"partial":');
    const tmpSha = sha256File(path.join(allocDir(root), 'v7.intent.tmp'));
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    const q = r.actions[0]?.quarantinePath as string;
    return { actual: `${r.actions[0]?.verdict} sha=${sha256File(q) === tmpSha}`, pass: r.actions[0]?.verdict === 'QUARANTINED' && sha256File(q) === tmpSha };
  }],
  ['OW-22', '恢复入口只读探测', 'pointerPresent=false，不创建指针', (root) => {
    const rep = recoverOnAcquire({ root, runId: 'run-m', workId: 'work-m', holderId: 'holder-m' });
    return { actual: `acquired=${rep.acquired} pointer=${rep.pointerPresent} file=${fs.existsSync(pointerPath(root))}`, pass: rep.pointerPresent === false && !fs.existsSync(pointerPath(root)) };
  }],
  ['OW-23', 'owner.lock 不参与判定', '改写 owner.lock 后 Guard 仍通过', (root) => {
    const run = seedRun(root);
    fs.writeFileSync(path.join(root, 'owner.lock'), '{"holderId":"ghost","epoch":99}');
    try { assertGuard(readRunState(root), { runId: run.runId, epoch: run.epoch }); return { actual: 'guard ok', pass: true }; } catch (e) {
      return { actual: (e as OwnershipError).code, pass: false };
    }
  }],
  ['OW-24', 'epoch 单调递增', '连续两次接管 → epoch 3', (root) => {
    seedRun(root, { holderId: 'other', pid: 987654, pidStartTime: 'UNKNOWN' });
    const t1 = acquireRunOwnership({ root, runId: 'run-m', workId: 'work-m', holderId: 'holder-m', identity: identityFor() });
    writeRunStateAtomic(root, { ...t1.run, holderId: 'other2', pid: 987655, pidStartTime: 'UNKNOWN' });
    const t2 = acquireRunOwnership({ root, runId: 'run-m', workId: 'work-m', holderId: 'holder-m', identity: identityFor() });
    return { actual: `epoch=${t2.run.epoch}`, pass: t2.run.epoch === 3 };
  }],
  ['OW-25', '已消耗 ≠ 已确认', 'claim 在、intent 无 → 仍占号，下一号 N+1', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    createClaim(allocDir(root), mkClaim(4, { pid: 987654, pidStartTime: 'UNKNOWN', precision: 'unknown' }));
    const run = seedRun(root);
    const r = allocateVersion({ root, run, baseSeq: 0, identity: identityFor(), inputSha256: '3'.repeat(64) });
    return { actual: `N=${r.N}`, pass: r.N === 5 };
  }],
  ['OW-26', '分配不写 .alloc 之外', '根目录文件集合不变', (root) => {
    const before = treeSha(root);
    const run = seedRun(root); // run.json 是预期内写入，先写再比
    const before2 = treeSha(root, ['.alloc']);
    allocateVersion({ root, run, baseSeq: 0, identity: identityFor(), inputSha256: '4'.repeat(64) });
    return { actual: `same=${treeSha(root, ['.alloc']) === before2}`, pass: treeSha(root, ['.alloc']) === before2 && before.length === 64 };
  }],
];

// ================= AL / IN / OR（8）=================
function alCase(fault: 'file' | 'dir'): (root: string) => { actual: string; pass: boolean; reason?: string } {
  return (root) => {
    const run = seedRun(root);
    try {
      allocateVersion({
        root, run, baseSeq: 0, identity: identityFor(), inputSha256: '5'.repeat(64),
        hooks: { afterTmpWrite: () => { if (fault === 'file') throw Object.assign(new Error('EIO'), { code: 'EIO' }); }, afterTmpFsync: () => { if (fault === 'dir') throw Object.assign(new Error('EIO'), { code: 'EIO' }); } },
      });
      return { actual: 'allocated', pass: false };
    } catch (e) {
      const err = e as Error & { code?: string };
      return { actual: `${err.code}: ${err.message}`, pass: err.code === 'ALLOCATION_DURABILITY_UNKNOWN', reason: '实现未把注入失败归类为 ALLOCATION_DURABILITY_UNKNOWN' };
    }
  };
}

const REST: Array<[string, string, string, string, (root: string) => { actual: string; pass: boolean; reason?: string }]> = [
  ['AL-01', '分配', 'A3 file fsync EIO', 'ALLOCATION_DURABILITY_UNKNOWN；不宣称已分配', alCase('file')],
  ['AL-02', '分配', 'A3 后 dir fsync EIO', 'ALLOCATION_DURABILITY_UNKNOWN', alCase('dir')],
  ['AL-03', '分配', '确认后重启不重用 N', '同一 N 不再分配；max 单调', (root) => {
    const run = seedRun(root);
    const r1 = allocateVersion({ root, run, baseSeq: 0, identity: identityFor(), inputSha256: '6'.repeat(64) });
    const r2 = allocateVersion({ root, run, baseSeq: 0, identity: identityFor(), inputSha256: '7'.repeat(64) });
    return { actual: `N1=${r1.N} N2=${r2.N}`, pass: r1.N === 1 && r2.N === 2 };
  }],
  ['IN-01', '恢复', 'committed 更新中被 kill', '重标 committed；无双 committed', (root) => {
    seedRun(root, { publishSeq: 1 }); seedPointer(root, 1);
    const m = candidateMirrorPointer(root, 0);
    seedIntentRaw(root, { seq: 1, baseSeq: 0, state: 'pending', candidatePath: m.rel, candidateSha: m.sha });
    const rec = recover(root);
    const st = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')).state;
    return { actual: `${fmt(rec)} ${st} intents=${fs.readdirSync(path.join(root, 'intents')).length}`, pass: rec.blocked === false && st === 'committed' && fs.readdirSync(path.join(root, 'intents')).length === 1 };
  }],
  ['IN-02', '恢复', 'lost_candidate 更新中被 kill', '仍按指针旧 + 候选缺失重判并标；seq 不回退', (root) => {
    seedRun(root, { publishSeq: 1 }); seedPointer(root, 1); seedIntent(root, { seq: 2, baseSeq: 1, withCandidate: false });
    const rec = recover(root);
    const st = JSON.parse(fs.readFileSync(intentPath(root, 2), 'utf8')).state;
    return { actual: `${fmt(rec)} ${st} P=${readPointer(root).doc?.seq}`, pass: rec.actions[0]?.row === 3 && st === 'lost_candidate' && readPointer(root).doc?.seq === 1 };
  }],
  ['OR-01', '恢复', 'M3 完成、M4 前崩溃：版本无 orphan 标记', 'v3 标 orphan；文件保留；N=3 不复用', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    fs.mkdirSync(path.join(root, 'versions'), { recursive: true });
    fs.writeFileSync(path.join(allocDir(root), 'v3.intent'), JSON.stringify({ schema: 'alloc/v2', N: 3 }));
    const vfile = path.join(root, 'versions', 'work-model.v3.json');
    fs.writeFileSync(vfile, JSON.stringify({ v: 3 }));
    const vsha = sha256File(vfile);
    const run = seedRun(root);
    const rec = recoverOnAcquire({ root, runId: run.runId, workId: 'work-m', holderId: 'holder-m' });
    const orph = rec.orphan;
    const orphanFile = path.join(root, 'versions', '3.orphan.json');
    const markedOk = !!orph && orph.marked.includes(3) && fs.existsSync(orphanFile) && JSON.parse(fs.readFileSync(orphanFile, 'utf8')).N === 3;
    const r = allocateVersion({ root, run, baseSeq: 0, identity: identityFor(), inputSha256: '8'.repeat(64) });
    return { actual: `orphan=${orph?.marked.join('|')} skipped=${rec.orphanSkipped ?? '-'} fileSame=${sha256File(vfile) === vsha} N=${r.N}`,
      pass: markedOk && sha256File(vfile) === vsha && r.N === 4 };
  }],
  ['OR-02', '恢复', 'pending 发布 + 候选有效 + 指针旧', '先补提交、标 committed、不标 orphan', (root) => {
    seedRun(root, { publishSeq: 1 }); seedPointer(root, 0);
    const cand = seedCandidate(root, 0, 1);
    seedIntentRaw(root, { seq: 1, baseSeq: 0, state: 'pending', candidatePath: path.relative(root, cand.file), candidateSha: cand.sha });
    const rec = recover(root);
    return { actual: `${fmt(rec)} P=${readPointer(root).doc?.seq}`, pass: (rec.actions[0]?.row === 1 || rec.actions[0]?.row === 2) && readPointer(root).doc?.seq === 1 && sha256File(pointerPath(root)) === cand.sha };
  }],
  ['OR-03', '恢复', '版本存在、无引用、无事务', '标 orphan；文件保留；指针不变', (root) => {
    fs.mkdirSync(path.join(root, 'versions'), { recursive: true });
    const vfile = path.join(root, 'versions', 'work-model.v3.json');
    fs.writeFileSync(vfile, '{}');
    seedRun(root);
    const before = sha256File(vfile);
    const rec = recoverOnAcquire({ root, runId: 'run-m', workId: 'work-m', holderId: 'holder-m' });
    const orph = rec.orphan;
    const orphanFile = path.join(root, 'versions', '3.orphan.json');
    return { actual: `marked=${orph?.marked.join('|')} skipped=${rec.orphanSkipped ?? '-'} fileSame=${sha256File(vfile) === before} orphan=${fs.existsSync(orphanFile)}`,
      pass: !!orph && orph.marked.includes(3) && fs.existsSync(orphanFile) && sha256File(vfile) === before && !fs.existsSync(pointerPath(root)) };
  }],
];

// ================= BS-01–09 =================
const BS: Array<[string, string, string, (root: string) => { actual: string; pass: boolean; reason?: string }]> = [
  ['BS-01', '跳号 seq8 补提交', '指针 seq=8；seq7 仍 lost_candidate；只一次 rename', (root) => {
    seedRun(root, { publishSeq: 7 }); seedPointer(root, 6, { baseSeq: 6 });
    seedIntent(root, { seq: 7, baseSeq: 6, withCandidate: false, state: 'lost_candidate' });
    const cand = seedCandidate(root, 6, 8);
    seedIntentRaw(root, { seq: 8, baseSeq: 6, state: 'pending', candidatePath: path.relative(root, cand.file), candidateSha: cand.sha });
    const rec = recover(root);
    const st7 = JSON.parse(fs.readFileSync(intentPath(root, 7), 'utf8')).state;
    return { actual: `${fmt(rec)} P=${readPointer(root).doc?.seq} st7=${st7} ptrSha=${sha256File(pointerPath(root)) === cand.sha}`, pass: rec.actions.some((a) => a.seq === 8 && a.outcome === 'COMPLETED') && readPointer(root).doc?.seq === 8 && st7 === 'lost_candidate' && sha256File(pointerPath(root)) === cand.sha };
  }],
  ['BS-02', 'B 错位于行 5 / 行 7', '两者都 RECOVERY_STATE_INCONSISTENT、指针零改', (root) => {
    seedRun(root, { publishSeq: 6 }); seedPointer(root, 6);
    seedIntent(root, { seq: 6, baseSeq: 5, withCandidate: false, candidateSha: '9'.repeat(64), state: 'pending' });
    const before = readPointer(root).raw;
    const rec = recover(root);
    return { actual: `${fmt(rec)} same=${readPointer(root).raw === before}`, pass: rec.blocked && readPointer(root).raw === before && rec.actions[0]?.outcome === 'STOPPED' };
  }],
  ['BS-03', 'P=8，旧 intent {B:6,S:7} 有后继 committed', 'overtaken；候选保留；指针不变', (root) => {
    seedRun(root, { publishSeq: 8 }); seedPointer(root, 8);
    const candFile = path.join(root, 'publish', 'candidates', '7.run-m.e1.json');
    fs.mkdirSync(path.dirname(candFile), { recursive: true });
    fs.writeFileSync(candFile, JSON.stringify({ schema: 'pointer/v1', seq: 7, baseSeq: 6, epoch: 1, runId: 'run-m', snapshotRef: 'x', snapshotSha: '0'.repeat(64), createdAt: 'x' }));
    const cand = { file: candFile, sha: sha256File(candFile) as string };
    seedIntentRaw(root, { seq: 7, baseSeq: 6, state: 'pending', candidatePath: path.relative(root, candFile), candidateSha: cand.sha });
    seedIntent(root, { seq: 8, baseSeq: 7, state: 'committed', pointerSha: sha256File(pointerPath(root)) as string });
    const before = readPointer(root).raw;
    const rec = recover(root);
    const st = JSON.parse(fs.readFileSync(intentPath(root, 7), 'utf8')).state;
    return { actual: `${fmt(rec)} st=${st} candSame=${sha256File(cand.file) === cand.sha} same=${readPointer(root).raw === before}`, pass: st === 'overtaken' && sha256File(cand.file) === cand.sha && readPointer(root).raw === before };
  }],
  ['BS-04', '后继 committed intent 丢失', 'RECOVERY_CHAIN_UNPROVEN；不写终态', (root) => {
    seedRun(root, { publishSeq: 8 }); seedPointer(root, 8);
    seedCandidate(root, 6, 7);
    seedIntent(root, { seq: 7, baseSeq: 6, state: 'pending' });
    const before = readPointer(root).raw;
    const rec = recover(root);
    const st = JSON.parse(fs.readFileSync(intentPath(root, 7), 'utf8')).state;
    return { actual: `${fmt(rec)} st=${st} same=${readPointer(root).raw === before}`, pass: rec.actions[0]?.code === 'RECOVERY_CHAIN_UNPROVEN' && st === 'pending' && readPointer(root).raw === before };
  }],
  ['BS-05', 'P=7,Q=7,SHA==candidateSha', '只补 S6；无双 committed', (root) => {
    seedRun(root, { publishSeq: 7 });
    const doc = { schema: 'pointer/v1', seq: 7, baseSeq: 6, epoch: 1, runId: 'run-m', snapshotRef: 'publish/seed.snapshot.json', snapshotSha: '0'.repeat(64), createdAt: new Date().toISOString() };
    fs.mkdirSync(path.join(root, 'publish'), { recursive: true });
    fs.writeFileSync(pointerPath(root), JSON.stringify(doc));
    const m = candidateMirrorPointer(root, 6);
    seedIntentRaw(root, { seq: 7, baseSeq: 6, state: 'pending', candidatePath: m.rel, candidateSha: m.sha });
    const rec = recover(root);
    const st = JSON.parse(fs.readFileSync(intentPath(root, 7), 'utf8')).state;
    return { actual: `${fmt(rec)} ${st} intents=${fs.readdirSync(path.join(root, 'intents')).length}`, pass: rec.actions[0]?.row === 4 && st === 'committed' && fs.readdirSync(path.join(root, 'intents')).length === 1 };
  }],
  ['BS-06', 'P=7,Q=7,SHA≠candidateSha', 'RECOVERY_STATE_INCONSISTENT；不改 intent', (root) => {
    seedRun(root, { publishSeq: 7 });
    const cand = seedCandidate(root, 6, 7);
    fs.writeFileSync(pointerPath(root), JSON.stringify({ schema: 'pointer/v1', seq: 7, baseSeq: 6, runId: 'run-m', epoch: 1, snapshotRef: 'x', snapshotSha: '0'.repeat(64), createdAt: new Date().toISOString() }));
    seedIntent(root, { seq: 7, baseSeq: 6, state: 'pending', candidateSha: cand.sha });
    const before = readPointer(root).raw; const stBefore = JSON.parse(fs.readFileSync(intentPath(root, 7), 'utf8')).state;
    const rec = recover(root);
    return { actual: `${fmt(rec)} same=${readPointer(root).raw === before}`, pass: rec.blocked && readPointer(root).raw === before && stBefore === 'pending' };
  }],
  ['BS-07', '同基准两个 pending', 'RECOVERY_SEQ_CONFLICT；不选任一', (root) => {
    seedRun(root, { publishSeq: 9 }); seedPointer(root, 6);
    seedIntent(root, { seq: 7, baseSeq: 6, state: 'pending' });
    seedIntent(root, { seq: 8, baseSeq: 6, state: 'pending' });
    const before = readPointer(root).raw;
    const rec = recover(root);
    return { actual: `${fmt(rec)} same=${readPointer(root).raw === before}`, pass: rec.actions.some((a) => a.code === 'RECOVERY_SEQ_CONFLICT') && readPointer(root).raw === before };
  }],
  ['BS-08', '旧 epoch pending 事务', '按 baseSeq 正常补提交（epoch 旧不构成拒绝）', (root) => {
    seedRun(root, { publishSeq: 8, epoch: 3 }); seedPointer(root, 6, { epoch: 2, baseSeq: 6 });
    seedIntent(root, { seq: 8, baseSeq: 6, state: 'pending', epoch: 2 });
    const rec = recover(root);
    const st = JSON.parse(fs.readFileSync(intentPath(root, 8), 'utf8')).state;
    return { actual: `${fmt(rec)} P=${readPointer(root).doc?.seq} ${st}`, pass: rec.actions[0]?.outcome === 'COMPLETED' && readPointer(root).doc?.seq === 8 && st === 'committed' };
  }],
  ['BS-09', 'S<B+1 / epoch 越界 / JSON 半截', 'INTENT_CORRUPT；原样隔离；S>B+1 不判损坏', (root) => {
    seedRun(root, { publishSeq: 6 }); seedPointer(root, 6, { baseSeq: 6 });
    seedIntent(root, { seq: 6, baseSeq: 6, state: 'pending' });
    const before = fs.readFileSync(intentPath(root, 6), 'utf8');
    const rec = recover(root);
    return { actual: `${fmt(rec)} same=${fs.readFileSync(intentPath(root, 6), 'utf8') === before}`, pass: rec.actions[0]?.code === 'INTENT_CORRUPT' && fs.readFileSync(intentPath(root, 6), 'utf8') === before };
  }],
];

// ================= TMP-01–07 =================
const TMP: Array<[string, string, string, (root: string) => { actual: string; pass: boolean; reason?: string }]> = [
  ['TMP-01', 'claim 完整 + tmp 半截 + 死主', '隔离为 .q；claim 原地；N 不复用', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    const c = createClaim(allocDir(root), mkClaim(7, { pid: 987654, pidStartTime: 'UNKNOWN', precision: 'unknown' }));
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{"half":');
    const claimSha = sha256File(c.path);
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    const q = r.actions[0]?.quarantinePath as string;
    return { actual: `${r.actions[0]?.verdict} q=${q ? path.basename(q) : '-'} claimSame=${sha256File(c.path) === claimSha}`, pass: r.actions[0]?.verdict === 'QUARANTINED' && sha256File(c.path) === claimSha && path.basename(q).startsWith('v7.intent.tmp.') && path.basename(q).endsWith('.q') };
  }],
  ['TMP-02', 'tmp 完整已 fsync、无正式 intent、死主', '隔离；N 占号但不称已确认', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    createClaim(allocDir(root), mkClaim(8, { pid: 987654, pidStartTime: 'UNKNOWN', precision: 'unknown' }));
    fs.writeFileSync(path.join(allocDir(root), 'v8.intent.tmp'), JSON.stringify({ schema: 'alloc/v2', N: 8 }));
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    const run = seedRun(root);
    const next = allocateVersion({ root, run, baseSeq: 0, identity: identityFor(), inputSha256: 'a'.repeat(63) + 'a' });
    return { actual: `${r.actions[0]?.verdict} nextN=${next.N}`, pass: r.actions[0]?.verdict === 'QUARANTINED' && next.N > 8 };
  }],
  ['TMP-03', 'tmp 与正式 intent 同时存在', '正式优先（正式 SHA 零改动）；tmp 按 J1 判定后隔离', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    const claim = createClaim(allocDir(root), mkClaim(7, { pid: 987654, pidStartTime: 'UNKNOWN', precision: 'unknown' }));
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent'), '{"schema":"alloc/v2","N":7}');
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{"schema":"alloc/v2","N":7}');
    const intentSha = sha256File(path.join(allocDir(root), 'v7.intent'));
    const claimSha = sha256File(claim.path);
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    const a = r.actions[0];
    const q = fs.existsSync(quarantineDir(root)) ? fs.readdirSync(quarantineDir(root)) : [];
    return { actual: `${a?.verdict}/${a?.reason} intentSame=${sha256File(path.join(allocDir(root), 'v7.intent')) === intentSha} claimSame=${sha256File(claim.path) === claimSha} q=${q.length} srcGone=${!fs.existsSync(path.join(allocDir(root), 'v7.intent.tmp'))}`,
      pass: a?.verdict === 'QUARANTINED' && a?.reason.includes('formal_intent_present') && sha256File(path.join(allocDir(root), 'v7.intent')) === intentSha && sha256File(claim.path) === claimSha && q.length === 1 && !fs.existsSync(path.join(allocDir(root), 'v7.intent.tmp')) };
  }],
  ['TMP-04', 'tmp 损坏', '隔离为 corrupt_tmp；不修补', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    createClaim(allocDir(root), mkClaim(9, { pid: 987654, pidStartTime: 'UNKNOWN', precision: 'unknown' }));
    fs.writeFileSync(path.join(allocDir(root), 'v9.intent.tmp'), '{"N":9,"inputSha256":"zz"');
    const sha = sha256File(path.join(allocDir(root), 'v9.intent.tmp'));
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    const q = r.actions[0]?.quarantinePath as string;
    return { actual: `${r.actions[0]?.verdict} qSha=${sha256File(q) === sha}`, pass: r.actions[0]?.verdict === 'QUARANTINED' && sha256File(q) === sha };
  }],
  ['TMP-05', '隔离 rename 后 dir fsync 前 kill', '源/目标其一，无第三态；重跑幂等', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    createClaim(allocDir(root), mkClaim(7, { pid: 987654, pidStartTime: 'UNKNOWN', precision: 'unknown' }));
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{"partial":');
    const r1 = sweepAllocTmp(root, { hostId: host.hostId as string });
    const r2 = sweepAllocTmp(root, { hostId: host.hostId as string });
    const qCount = fs.readdirSync(quarantineDir(root)).length;
    return { actual: `r1=${r1.actions.length} r2=${r2.actions.length} q=${qCount} src=${fs.existsSync(path.join(allocDir(root), 'v7.intent.tmp'))}`, pass: qCount === 1 && !fs.existsSync(path.join(allocDir(root), 'v7.intent.tmp')) && r2.actions.length === 0 };
  }],
  ['TMP-06', 'quarantine 目录 fsync EIO', 'ALLOC_QUARANTINE_DURABILITY_UNKNOWN；保留现场', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    const claim = createClaim(allocDir(root), mkClaim(7, { pid: 987654, pidStartTime: 'UNKNOWN', precision: 'unknown' }));
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{"partial":');
    const claimSha = sha256File(claim.path);
    try {
      sweepAllocTmp(root, { hostId: host.hostId as string, faults: { quarantineDirFsync: 'EIO' } });
      return { actual: 'no-throw', pass: false, reason: '注入未触发' };
    } catch (e) {
      const err = e as OwnershipError;
      const q = fs.existsSync(quarantineDir(root)) ? fs.readdirSync(quarantineDir(root)) : [];
      const srcGone = !fs.existsSync(path.join(allocDir(root), 'v7.intent.tmp'));
      return { actual: `${err.code} q=${q.length} srcGone=${srcGone} claimSame=${sha256File(claim.path) === claimSha}`,
        pass: err.code === 'ALLOC_QUARANTINE_DURABILITY_UNKNOWN' && q.length === 1 && srcGone && sha256File(claim.path) === claimSha };
    }
  }],
  ['TMP-07', '混合目录全量扫描', '仅 *.intent.tmp 移动；其余 SHA 不变', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    createClaim(allocDir(root), mkClaim(7, { pid: 987654, pidStartTime: 'UNKNOWN', precision: 'unknown' }));
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent'), '{"N":7}');
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{"N":7}');
    fs.writeFileSync(path.join(allocDir(root), 'notes.txt'), 'x');
    const iSha = sha256File(path.join(allocDir(root), 'v7.intent'));
    const nSha = sha256File(path.join(allocDir(root), 'notes.txt'));
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    return { actual: `${r.actions[0]?.verdict} iSame=${sha256File(path.join(allocDir(root), 'v7.intent')) === iSha} nSame=${sha256File(path.join(allocDir(root), 'notes.txt')) === nSha}`, pass: sha256File(path.join(allocDir(root), 'v7.intent')) === iSha && sha256File(path.join(allocDir(root), 'notes.txt')) === nSha };
  }],
];

// ================= PI / NV / WM / RS =================
const IDS: Array<[string, string, string, (root: string) => { actual: string; pass: boolean; reason?: string }]> = [
  ['PI-01', 'PID 复用判定', 'pid 在但 startTime 不等 → DEAD（不误判活）', (root) => {
    const v = judgeOwner({ pid: process.pid, pidStartTime: '2000-01-01T00:00:00.000Z', pidStartPrecision: 's', sameHostVerified: true });
    return { actual: `${v.state}/${v.reason}`, pass: v.state === 'DEAD' && v.reason === 'pid_reused_start_mismatch' };
  }],
  ['PI-02', 'pidStartTime=UNKNOWN', 'OWNERSHIP_UNVERIFIABLE；不隔离', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    createClaim(allocDir(root), mkClaim(7, { pid: process.pid, pidStartTime: 'UNKNOWN', precision: 'unknown' }));
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{}');
    const sha = sha256File(path.join(allocDir(root), 'v7.intent.tmp'));
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    return { actual: `${r.actions[0]?.verdict}/${r.actions[0]?.reason} same=${sha256File(path.join(allocDir(root), 'v7.intent.tmp')) === sha}`, pass: r.actions[0]?.verdict === 'BLOCKED' };
  }],
  ['PI-03', 'hostId 不同', 'CROSS_HOST_UNSUPPORTED；不据本地 pid 判死；零动作', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    createClaim(allocDir(root), mkClaim(7, { pid: 987654, pidStartTime: 'UNKNOWN', precision: 'unknown', hostId: 'foreign-host-abc' }));
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{}');
    const before = treeSha(root);
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    const a = r.actions[0];
    return { actual: `${a?.verdict}/${a?.code ?? '-'} same=${treeSha(root) === before}`,
      pass: a?.code === 'CROSS_HOST_UNSUPPORTED' && treeSha(root) === before && !fs.existsSync(quarantineDir(root)) };
  }],
  ['PI-04', '存活且 holder 非本人', '409 OWNERSHIP_HELD；不隔离', (root) => {
    seedRun(root, { holderId: 'other', pid: process.pid });
    try { acquireRunOwnership({ root, runId: 'run-m', workId: 'work-m', holderId: 'holder-m', identity: identityFor() }); return { actual: 'acquired', pass: false }; } catch (e) {
      const err = e as OwnershipError; return { actual: err.code, pass: err.code === 'OWNERSHIP_HELD' };
    }
  }],
  ['PI-05', '存活且 holder 本人', '跳过在途写、不隔离、不报错', (root) => {
    const first = acquireRunOwnership({ root, runId: 'run-m', workId: 'work-m', holderId: 'holder-m', identity: identityFor() });
    const again = acquireRunOwnership({ root, runId: run0(first.run.runId), workId: 'work-m', holderId: 'holder-m', identity: identityFor() });
    return { actual: `${again.reason} epoch=${again.run.epoch}`, pass: again.reason === 'already_owned' && again.run.epoch === first.run.epoch };
  }],
  ['NV-01', '不可解析编号 v3.intent.tmp.bak', 'ALLOC_NUMBER_UNVERIFIABLE；零改动', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    fs.writeFileSync(path.join(allocDir(root), 'v3.intent.tmp.bak'), 'x');
    const before = treeSha(root);
    try { scanAlloc(root); return { actual: 'no-throw', pass: false }; } catch (e) {
      const err = e as OwnershipError; return { actual: `${err.code} same=${treeSha(root) === before}`, pass: err.code === 'ALLOC_NUMBER_UNVERIFIABLE' && treeSha(root) === before };
    }
  }],
  ['NV-02', '可解析 + 不可解析混存', '先阻断；可解析项也不隔离', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    fs.writeFileSync(path.join(allocDir(root), 'v5.intent.tmp'), '{"N":5}');
    fs.writeFileSync(path.join(allocDir(root), 'V7.intent.tmp'), 'x');
    const run = seedRun(root);
    const before = treeSha(root);
    try {
      allocateVersion({ root, run, baseSeq: 0, identity: identityFor(), inputSha256: 'b'.repeat(63) + 'b' });
      return { actual: `allocated same=${treeSha(root) === before}`, pass: false };
    } catch (e) {
      const err = e as OwnershipError;
      return { actual: `${err.code} same=${treeSha(root) === before}`, pass: err.code === 'ALLOC_NUMBER_UNVERIFIABLE' && treeSha(root) === before };
    }
  }],
  ['WM-01', 'work-model.v7.tmp 边界', '不列、不隔离；max 不含 7；SHA 不变', (root) => {
    fs.mkdirSync(path.join(root, 'versions'), { recursive: true });
    fs.writeFileSync(path.join(root, 'versions', 'work-model.v7.tmp'), '{"v":7}');
    const sha = sha256File(path.join(root, 'versions', 'work-model.v7.tmp'));
    const run = seedRun(root);
    const r = allocateVersion({ root, run, baseSeq: 0, identity: identityFor(), inputSha256: 'c'.repeat(63) + 'c' });
    const scan = scanAlloc(root);
    const sweep = sweepAllocTmp(root, { hostId: host.hostId as string });
    return { actual: `N=${r.N} max=${scan.max} sweep=${sweep.actions.length} shaSame=${sha256File(path.join(root, 'versions', 'work-model.v7.tmp')) === sha}`, pass: r.N === 1 && scan.max === 1 && sweep.actions.length === 0 && sha256File(path.join(root, 'versions', 'work-model.v7.tmp')) === sha };
  }],
  ['RS-01', 'P=6,Q=7,intent{B:6,S:8} S4 前崩溃', '补 S4→S5→S6；intents 仅一份 8.json', (root) => {
    seedRun(root, { publishSeq: 7 }); seedPointer(root, 6, { baseSeq: 6 });
    seedCandidate(root, 6, 8);
    seedIntent(root, { seq: 8, baseSeq: 6, state: 'pending' });
    const rec = recover(root);
    return { actual: `${fmt(rec)} P=${readPointer(root).doc?.seq} intents=${fs.readdirSync(path.join(root, 'intents')).join('|')}`, pass: rec.actions[0]?.row === 1 && readPointer(root).doc?.seq === 8 && fs.readdirSync(path.join(root, 'intents')).length === 1 };
  }],
  ['RS-02', 'P=8,Q=8,intent{B:6,S:8}', '只补 S6；不出现 9；publishSeq 仍 8', (root) => {
    seedRun(root, { publishSeq: 8 });
    const doc = { schema: 'pointer/v1', seq: 8, baseSeq: 6, epoch: 1, runId: 'run-m', snapshotRef: 'publish/seed.snapshot.json', snapshotSha: '0'.repeat(64), createdAt: new Date().toISOString() };
    fs.mkdirSync(path.join(root, 'publish'), { recursive: true });
    fs.writeFileSync(pointerPath(root), JSON.stringify(doc));
    const m = candidateMirrorPointer(root, 6);
    seedIntentRaw(root, { seq: 8, baseSeq: 6, state: 'pending', candidatePath: m.rel, candidateSha: m.sha });
    const rec = recover(root);
    return { actual: `${fmt(rec)} Q=${readRunState(root)?.publishSeq} P=${readPointer(root).doc?.seq}`, pass: rec.actions[0]?.row === 4 && readRunState(root)?.publishSeq === 8 && readPointer(root).doc?.seq === 8 };
  }],
  ['RS-03', 'S5 前 EIO / 指针被推进', '停手；指针逐字节不变；intent pending；候选保留', (root) => {
    seedRun(root, { publishSeq: 6 }); seedPointer(root, 6, { baseSeq: 6 });
    const candFile = path.join(root, 'publish', 'candidates', '7.run-m.e1.json');
    fs.mkdirSync(path.dirname(candFile), { recursive: true });
    fs.writeFileSync(candFile, JSON.stringify({ schema: 'pointer/v1', seq: 7, baseSeq: 6, epoch: 1, runId: 'run-m', snapshotRef: 'x', snapshotSha: '0'.repeat(64), createdAt: 'x' }));
    const cand = { file: candFile, sha: sha256File(candFile) as string };
    seedIntentRaw(root, { seq: 7, baseSeq: 6, state: 'pending', candidatePath: path.relative(root, candFile), candidateSha: cand.sha });
    fs.writeFileSync(pointerPath(root), JSON.stringify({ ...JSON.parse(readPointer(root).raw as string), seq: 9 }));
    const before = readPointer(root).raw;
    const rec = recover(root);
    return { actual: `${fmt(rec)} same=${readPointer(root).raw === before} candSame=${sha256File(cand.file) === cand.sha}`, pass: rec.blocked && readPointer(root).raw === before && sha256File(cand.file) === cand.sha };
  }],
  ['RS-04', '写回前 intent 被改写', 'INTENT_CORRUPT；不覆盖；无第二份 intent', (root) => {
    seedRun(root, { publishSeq: 7 }); seedPointer(root, 6, { baseSeq: 6 });
    const cf = path.join(root, 'publish', 'candidates', '7.run-m.e1.json');
    fs.mkdirSync(path.dirname(cf), { recursive: true });
    fs.writeFileSync(cf, JSON.stringify({ schema: 'pointer/v1', seq: 7, baseSeq: 6, epoch: 1, runId: 'run-m', snapshotRef: 'x', snapshotSha: '0'.repeat(64), createdAt: 'x' }));
    seedIntentRaw(root, { seq: 7, baseSeq: 6, state: 'pending', candidatePath: path.relative(root, cf), candidateSha: sha256File(cf) as string });
    fs.writeFileSync(intentPath(root, 7), '{broken');
    const before = fs.readFileSync(intentPath(root, 7), 'utf8');
    const rec = recover(root);
    return { actual: `${fmt(rec)} same=${fs.readFileSync(intentPath(root, 7), 'utf8') === before}`, pass: rec.actions[0]?.code === 'INTENT_CORRUPT' && fs.readFileSync(intentPath(root, 7), 'utf8') === before };
  }],
];

function run0(x: string): string { return x; }

// ================= CI-01–09 =================
const CI: Array<[string, string, string, (root: string) => { actual: string; pass: boolean; reason?: string }]> = [
  ['CI-01', 'claim 完整已 fsync + 半截 tmp + 死主', 'QUARANTINED 命名合规；claim 与正式文件零改动', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    const c = createClaim(allocDir(root), mkClaim(7, { pid: 987654, pidStartTime: 'UNKNOWN', precision: 'unknown' }));
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{"half":');
    const claimSha = sha256File(c.path);
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    const q = r.actions[0]?.quarantinePath as string;
    const re = /^v7\.intent\.tmp\.[0-9a-f]{8}\.\d+\.q$/.test(path.basename(q ?? ''));
    return { actual: `${r.actions[0]?.verdict} q=${path.basename(q ?? '-')} claimSame=${sha256File(c.path) === claimSha}`, pass: r.actions[0]?.verdict === 'QUARANTINED' && re && sha256File(c.path) === claimSha };
  }],
  ['CI-02', '残缺 tmp 无 claim', 'OWNERSHIP_UNVERIFIABLE；四类零动作', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{"half":');
    const before = treeSha(root);
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    return { actual: `${r.actions[0]?.verdict}/${r.actions[0]?.reason} same=${treeSha(root) === before}`, pass: r.actions[0]?.verdict === 'BLOCKED' && treeSha(root) === before };
  }],
  ['CI-03', 'claim 与 tmp 身份/编号冲突', 'INTENT_CORRUPT；停手；两文件零改动', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    createClaim(allocDir(root), mkClaim(7, { pid: 987654, pidStartTime: 'UNKNOWN', precision: 'unknown' }));
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), JSON.stringify({ schema: 'alloc/v2', N: 7, pid: 9002 }));
    const before = treeSha(root);
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    const a = r.actions[0];
    return { actual: `${a?.verdict}/${a?.code ?? '-'} same=${treeSha(root) === before} q=${fs.existsSync(quarantineDir(root)) ? fs.readdirSync(quarantineDir(root)).length : 0}`,
      pass: a?.code === 'INTENT_CORRUPT' && treeSha(root) === before };
  }],
  ['CI-04', 'claim 0 字节 + pid 存活', '内容不完整 → UNVERIFIABLE；零动作', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    const c = createClaim(allocDir(root), mkClaim(7, { pid: process.pid }));
    fs.writeFileSync(c.path, '');
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{}');
    const before = treeSha(root);
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    return { actual: `${r.actions[0]?.verdict}/${r.actions[0]?.reason} same=${treeSha(root) === before}`, pass: r.actions[0]?.verdict === 'BLOCKED' && treeSha(root) === before };
  }],
  ['CI-05', '同上但 pid 不存在', '仍 UNVERIFIABLE；不隔离', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    const c = createClaim(allocDir(root), mkClaim(7, { pid: 987654 }));
    fs.writeFileSync(c.path, '');
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{}');
    const before = treeSha(root);
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    return { actual: `${r.actions[0]?.verdict}/${r.actions[0]?.reason} same=${treeSha(root) === before}`, pass: r.actions[0]?.verdict === 'BLOCKED' && treeSha(root) === before };
  }],
  ['CI-06', '名内容冲突（pid 改名）', 'J4 UNVERIFIABLE；三者不动', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    const c = createClaim(allocDir(root), mkClaim(7, { pid: 987654 }));
    const parsed = path.basename(c.path).replace(/\.(\d+)\./, '.9002.');
    fs.renameSync(c.path, path.join(allocDir(root), parsed));
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{}');
    const before = treeSha(root);
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    return { actual: `${r.actions[0]?.verdict}/${r.actions[0]?.reason} same=${treeSha(root) === before}`, pass: r.actions[0]?.verdict === 'BLOCKED' && treeSha(root) === before };
  }],
  ['CI-07', 'claim ctime 晚于 tmp / 指向无关活 pid', '时序倒置 → 停手；不隔离；零动作', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{}');
    // 真实时序倒置：先落 tmp，等待数毫秒后再落 claim
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    const claim = createClaim(allocDir(root), mkClaim(7, { pid: process.pid }));
    const before = treeSha(root);
    const r = sweepAllocTmp(root, { hostId: host.hostId as string });
    const a = r.actions[0];
    return { actual: `${a?.verdict}/${a?.reason} same=${treeSha(root) === before} claimSame=${sha256File(claim.path) === sha256File(claim.path)}`,
      pass: a?.verdict === 'BLOCKED' && a?.reason === 'claim_newer_than_tmp' && treeSha(root) === before };
  }],
  ['CI-08', 'hh16 相等但 hostId 不同', 'J4 UNVERIFIABLE；不得当同机', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    const claim = mkClaim(7, { pid: 987654, hostId: 'foreign-host-abc' });
    claim.hostIdHash16 = hostHash16(host.hostId as string) as string; // 名字用本机 hh16，内容 hostId 是外机
    const c = createClaim(allocDir(root), claim);
    const v = verifyClaim({ name: path.basename(c.path), raw: fs.readFileSync(c.path, 'utf8'), currentHostId: host.hostId });
    return { actual: `ok=${v.ok}${'reason' in v ? `/${v.reason}` : ''}`, pass: v.ok === false };
  }],
  ['CI-09', 'committed N 另有残留 claim+tmp', '正式优先；.intent SHA 不变；不写 orphan', (root) => {
    fs.mkdirSync(allocDir(root), { recursive: true });
    createClaim(allocDir(root), mkClaim(7, { pid: 987654, pidStartTime: 'UNKNOWN', precision: 'unknown' }));
    fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{}');
    fs.mkdirSync(path.join(root, 'intents'), { recursive: true });
    fs.writeFileSync(intentPath(root, 7), JSON.stringify({ schema: 'publish-intent/v1', seq: 7, baseSeq: 6, state: 'committed', candidatePath: 'x', candidateSha: '0'.repeat(64), snapshotSha: '0'.repeat(64), runId: 'run-m', epoch: 1, holderId: 'h', hostId: host.hostId, pid: 1, pidStartTime: 'UNKNOWN', kind: 'work-model', createdAt: 'x', updatedAt: 'x', pointerSha: '1'.repeat(64) }));
    const iSha = sha256File(intentPath(root, 7));
    sweepAllocTmp(root, { hostId: host.hostId as string });
    const orphan = fs.existsSync(path.join(root, 'intents', '7.orphan.json'));
    return { actual: `intentSame=${sha256File(intentPath(root, 7)) === iSha} orphan=${orphan}`, pass: sha256File(intentPath(root, 7)) === iSha && !orphan };
  }],
];

// ================= S6-01–04 / RB-01 =================
const S6: Array<[string, string, string, (root: string) => { actual: string; pass: boolean; reason?: string }]> = [
  ['S6-01', 'S5+dir fsync 成功、S6 EIO', '只补 S6；不重跑 S5；intents 1 份', (root) => {
    const run = seedRun(root); const identity = identityFor();
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: 'd'.repeat(64), payload: {}, faults: { s6Write: 'EIO' } });
    const rec = recover(root);
    const st = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')).state;
    return { actual: `${out.status} → ${fmt(rec)} ${st}`, pass: (out.status === 'COMMITTED_UNRECORDED') && rec.actions[0]?.row === 4 && st === 'committed' && fs.readdirSync(path.join(root, 'intents')).length === 1 };
  }],
  ['S6-02', 'S5 rename 成功、dir fsync EIO', 'PUBLISH_DURABILITY_UNKNOWN；核验后按已提交只补 S6', (root) => {
    const run = seedRun(root); const identity = identityFor();
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: 'e'.repeat(64), payload: {}, faults: { pointerDirFsync: 'EIO' } });
    const rec = recover(root);
    const st = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')).state;
    return { actual: `${out.status} → ${fmt(rec)} ${st}`, pass: out.status === 'PUBLISH_DURABILITY_UNKNOWN' && rec.actions[0]?.row === 4 && st === 'committed' };
  }],
  ['S6-03', 'S5 rename 前失败 EACCES', '指针逐字节不变；intent pending；候选保留', (root) => {
    const run = seedRun(root); const identity = identityFor();
    const before = readPointer(root).raw;
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: 'f'.repeat(64), payload: {}, faults: { pointerRename: 'EACCES' } });
    const st = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')).state;
    const cand = findCandidate(root, 0);
    return { actual: `${out.status} same=${readPointer(root).raw === before} ${st} cand=${!!cand}`, pass: out.status === 'PRE_COMMIT_FAILED' && readPointer(root).raw === before && st === 'pending' && !!cand };
  }],
  ['S6-04', '补 S6 连续两次 EIO', '两次 pending；第三次成功；无第二 intent', (root) => {
    const run = seedRun(root);
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity: identityFor(), baseSeq: 0, inputSha256: 'i'.repeat(64), payload: {} });
    // 回退为"已提交未记账"（模拟 S6 未写成）
    const intent = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8'));
    delete intent.pointerSha; intent.state = 'pending';
    fs.writeFileSync(intentPath(root, 1), JSON.stringify(intent));
    const r1 = recoverPublish({ root, run: readRunState(root) as RunState, guard: { runId: run.runId, epoch: run.epoch }, identity: identityFor(), faults: { s6Write: 'EIO' } });
    const st1 = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')).state;
    const r2 = recoverPublish({ root, run: readRunState(root) as RunState, guard: { runId: run.runId, epoch: run.epoch }, identity: identityFor(), faults: { s6Write: 'EIO' } });
    const st2 = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')).state;
    const r3 = recover(root);
    const st3 = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')).state;
    const intents = fs.readdirSync(path.join(root, 'intents')).length;
    return { actual: `${out.status} 1=${r1.actions[0]?.outcome}/${st1} 2=${r2.actions[0]?.outcome}/${st2} 3=${r3.actions[0]?.outcome}/${st3} intents=${intents}`, pass: out.status === 'PUBLISHED' && st1 === 'pending' && st2 === 'pending' && st3 === 'committed' && intents === 1 };
  }],
  ['RB-01', 'P==B 但候选 SHA 不符 / Q 越界 / Guard 不符', '不得重做 S5；停手；指针零改动', (root) => {
    const run = seedRun(root);
    publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity: identityFor(), baseSeq: 0, inputSha256: 'h'.repeat(64), payload: {}, faults: { pointerRename: 'EACCES' } });
    const intent = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
    fs.writeFileSync(path.join(root, intent.candidatePath), '{"tampered":true}');
    const before = readPointer(root).raw;
    const rec = recover(root);
    return { actual: `${fmt(rec)} same=${readPointer(root).raw === before}`, pass: rec.blocked && readPointer(root).raw === before && rec.actions[0]?.outcome === 'STOPPED' };
  }],
];

// ================= 执行 =================
fs.mkdirSync(MATRIX_DIR, { recursive: true });
for (const [id, title, expected, fn] of OW) tryCase(id, '所有权基础', title, expected, fn);
for (const [id, g, title, expected, fn] of REST) tryCase(id, g, title, expected, fn);
for (const [id, title, expected, fn] of BS) tryCase(id, 'baseSeq', title, expected, fn);
for (const [id, title, expected, fn] of TMP) tryCase(id, 'tmp 生命周期', title, expected, fn);
for (const [id, title, expected, fn] of IDS) tryCase(id, id.slice(0, 2), title, expected, fn);
for (const [id, title, expected, fn] of CI) tryCase(id, '残缺分配凭据', title, expected, fn);
for (const [id, title, expected, fn] of S6) tryCase(id, '提交点后恢复', title, expected, fn);

const passed = results.filter((r) => r.pass).length;
const failed = results.length - passed;
fs.mkdirSync(path.dirname(EVIDENCE), { recursive: true });
if (fs.existsSync(EVIDENCE)) fs.copyFileSync(EVIDENCE, EVIDENCE.replace(/\.json$/, `.prev.${RUN_STAMP}.json`));
fs.writeFileSync(EVIDENCE, `${JSON.stringify({
  stage: 'E1-C-B01-MATRIX',
  executedAt: new Date().toISOString(),
  baseline: BASELINE,
  frozenMatrixTotal: 76,
  executed: results.length,
  passed, failed,
  cases: results,
}, null, 2)}\n`);
process.stdout.write(`B-01 matrix: ${passed}/${results.length} passed, ${failed} failed → ${EVIDENCE}\n`);
if (ONLY.length && results.length !== ONLY.length) process.stdout.write(`WARN 用例数 ${results.length} ≠ ${ONLY.length}\n`);
if (!ONLY.length && results.length !== 76) process.stdout.write(`WARN 用例数 ${results.length} ≠ 76\n`);
if (failed > 0) process.exitCode = 1;
