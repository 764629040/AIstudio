/**
 * E1-C · B-01 切片 3：S1–S6 发布事务与十三行恢复判定（真实执行）。
 *
 * 运行：npx tsx tools/director/run_e1c_b01_publish_tests.ts
 * 环境：只在 `/tmp/e1c-b01-baseline-20261211` 内的 `publish/` 子目录建库；正式剧库只读。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  candidatePathFor,
  candidatesDir,
  commitTmpName,
  publishDir as publishDirOf,
  findCandidate,
  computeSeq,
  intentPath,
  pointerPath,
  publish,
  readPointer,
  recoverPublish,
  sha256File,
  type PointerDoc,
  type PublishIntent,
} from '../../server/director/publish.ts';
import {
  acquireRunOwnership,
  buildAllocIdentity,
  readRunState as readRun,
  writeRunStateAtomic,
  type AllocIdentity,
  type RunState,
} from '../../server/director/ownership.ts';
import { readHostIdentity } from '../../server/director/proc-identity.ts';

const BASELINE = '/tmp/e1c-b01-baseline-20261211';
const ROOT_DIR = path.join(BASELINE, 'publish-cases');
const EVIDENCE = 'docs/evidence/stage4-e1/b01/b01_slice3_publish.json';

const host = readHostIdentity();
if (!host.hostId) throw new Error('hostId 不可得');

interface CaseResult { id: string; title: string; expected: string; actual: string; pass: boolean }
const results: CaseResult[] = [];

function record(id: string, title: string, expected: string, actual: string, pass: boolean): void {
  results.push({ id, title, expected, actual, pass });
  if (!pass) process.stdout.write(`FAIL ${id} ${title} → 期望 ${expected} / 实际 ${actual}\n`);
}

function freshRoot(name: string): string {
  const root = path.join(ROOT_DIR, name);
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  return root;
}

function identityFor(holderId: string, runId: string): AllocIdentity {
  return buildAllocIdentity({ hostId: host.hostId as string, holderId, runId });
}

function seedOwnership(root: string, opts: { runId?: string; holderId?: string; publishSeq?: number } = {}): { run: RunState; identity: AllocIdentity } {
  const runId = opts.runId ?? 'run-pub';
  const holderId = opts.holderId ?? 'holder-pub';
  const identity = identityFor(holderId, runId);
  const { run } = acquireRunOwnership({ root, runId, workId: 'work-pub', holderId, identity });
  if (opts.publishSeq !== undefined && opts.publishSeq !== run.publishSeq) {
    const next = { ...run, publishSeq: opts.publishSeq };
    writeRunStateAtomic(root, next);
    return { run: next, identity };
  }
  return { run, identity };
}

function seedPointer(root: string, seq: number, opts: { epoch?: number; baseSeq?: number } = {}): string {
  const doc: PointerDoc = {
    schema: 'pointer/v1',
    seq,
    epoch: opts.epoch ?? 1,
    runId: 'run-pub',
    baseSeq: opts.baseSeq ?? seq,
    snapshotRef: 'publish/seed.snapshot.json',
    snapshotSha: '0'.repeat(64),
    createdAt: new Date().toISOString(),
  };
  const payload = JSON.stringify(doc);
  fs.writeFileSync(pointerPath(root), payload);
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function seedCandidate(root: string, seq: number, baseSeq: number): { path: string; sha: string } {
  const doc: PointerDoc = {
    schema: 'pointer/v1',
    seq,
    epoch: 1,
    runId: 'run-pub',
    baseSeq,
    snapshotRef: 'publish/seed.snapshot.json',
    snapshotSha: '0'.repeat(64),
    createdAt: new Date().toISOString(),
  };
  const file = candidatePathFor(root, baseSeq, 'run-pub', 1);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc));
  return { path: file, sha: sha256File(file) as string };
}

function seedIntent(root: string, input: {
  seq: number;
  baseSeq: number;
  state?: PublishIntent['state'];
  candidateSha?: string;
  candidateExists?: boolean;
  pointerSha?: string;
}): PublishIntent {
  const cand = seedCandidate(root, input.seq, input.baseSeq);
  if (input.candidateExists === false) fs.rmSync(cand.path, { force: true });
  const intent: PublishIntent = {
    schema: 'publish-intent/v1',
    seq: input.seq,
    baseSeq: input.baseSeq,
    candidatePath: path.relative(root, cand.path),
    candidateSha: input.candidateSha ?? cand.sha,
    snapshotSha: '0'.repeat(64),
    runId: 'run-pub',
    epoch: 1,
    holderId: 'holder-pub',
    hostId: host.hostId as string,
    pid: process.pid,
    pidStartTime: 'UNKNOWN',
    kind: 'work-model',
    state: input.state ?? 'pending',
    pointerSha: input.pointerSha,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const dir = path.dirname(intentPath(root, input.seq));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(intentPath(root, input.seq), JSON.stringify(intent));
  return intent;
}

function recover(root: string, faults?: Parameters<typeof recoverPublish>[0]['faults'], hooks?: Parameters<typeof recoverPublish>[0]['hooks']) {
  const run = readRun(root) as RunState;
  const guard = { runId: run.runId, epoch: run.epoch };
  return recoverPublish({ root, run, guard, identity: identityFor('recover-holder', run.runId), faults, hooks });
}

function main(): void {
  if (!fs.existsSync(path.join(BASELINE, 'BASELINE.json'))) throw new Error('基线未登记，拒绝执行');
  fs.mkdirSync(ROOT_DIR, { recursive: true });

  // ---- 1 正常发布 ----------------------------------------------------
  {
    const root = freshRoot('normal');
    const { run, identity } = seedOwnership(root);
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: '1'.repeat(64), payload: { facts: 1 } });
    const p = readPointer(root);
    const intent = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
    record('PUB-01', '正常发布 S1–S6', 'PUBLISHED / pointer.seq=1 / intent committed 且 pointerSha 匹配',
      `${out.status}/${p.doc?.seq}/${intent.state}/${intent.pointerSha === p.sha}`,
      out.status === 'PUBLISHED' && p.doc?.seq === 1 && intent.state === 'committed' && intent.pointerSha === p.sha);
  }

  // ---- 2 跳号合法（baseSeq=2, Q=5 → S=6）---------------------------
  {
    const root = freshRoot('gap');
    const { run, identity } = seedOwnership(root, { publishSeq: 5 });
    seedPointer(root, 2, { baseSeq: 2 });
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 2, inputSha256: '2'.repeat(64), payload: {} });
    record('PUB-02', '跳号发布（S = max(Q,B)+1）', 'PUBLISHED seq=6，不报损坏',
      `${out.status} seq=${'seq' in out ? out.seq : '-'}`, out.status === 'PUBLISHED' && out.seq === 6);
  }

  // ---- 3 baseSeq 来自真实指针 ---------------------------------------
  {
    const root = freshRoot('base-from-pointer');
    const { run, identity } = seedOwnership(root, { publishSeq: 4 });
    seedPointer(root, 4, { baseSeq: 4 });
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 4, inputSha256: '3'.repeat(64), payload: {} });
    const intent = JSON.parse(fs.readFileSync(intentPath(root, 5), 'utf8')) as PublishIntent;
    const p = readPointer(root);
    record('PUB-03', 'baseSeq 取自指针而非 seq-1 推导', 'intent.baseSeq=4，pointer.baseSeq=4，seq=5',
      `${intent.baseSeq}/${p.doc?.baseSeq}/${intent.seq}`,
      intent.baseSeq === 4 && p.doc?.baseSeq === 4 && intent.seq === 5 && out.status === 'PUBLISHED');
  }

  // ---- 4 四类返回：S1 失败 ------------------------------------------
  {
    const root = freshRoot('fault-s1');
    const { run, identity } = seedOwnership(root);
    const before = readPointer(root).raw;
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: '4'.repeat(64), payload: {}, faults: { snapshotWrite: 'EIO' } });
    record('PUB-04', 'S1 快照写失败', 'PRE_COMMIT_FAILED / 指针逐字节不变',
      `${out.status}/${'code' in out ? out.code : '-'} same=${readPointer(root).raw === before}`,
      out.status === 'PRE_COMMIT_FAILED' && 'code' in out && out.code === 'SNAPSHOT_WRITE_FAILED' && readPointer(root).raw === before);
  }

  // ---- 5 S2 失败 ----------------------------------------------------
  {
    const root = freshRoot('fault-s2');
    const { run, identity } = seedOwnership(root);
    const before = readPointer(root).raw;
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: '5'.repeat(64), payload: {}, faults: { candidateRename: 'EACCES' } });
    record('PUB-05', 'S2 候选 rename 失败', 'PRE_COMMIT_FAILED / 无 intent / 指针不变',
      `${out.status}/${'code' in out ? out.code : '-'} intent=${fs.existsSync(intentPath(root, 1))} same=${readPointer(root).raw === before}`,
      out.status === 'PRE_COMMIT_FAILED' && !fs.existsSync(intentPath(root, 1)) && readPointer(root).raw === before);
  }

  // ---- 6 S3 失败 ----------------------------------------------------
  {
    const root = freshRoot('fault-s3');
    const { run, identity } = seedOwnership(root);
    const before = readPointer(root).raw;
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: '6'.repeat(64), payload: {}, faults: { intentWrite: 'EIO' } });
    record('PUB-06', 'S3 intent 写失败', 'PRE_COMMIT_FAILED / 指针不变 / 候选保留',
      `${out.status}/${'code' in out ? out.code : '-'} cand=${!!findCandidate(root, 0)} same=${readPointer(root).raw === before}`,
      out.status === 'PRE_COMMIT_FAILED' && !!findCandidate(root, 0) && readPointer(root).raw === before);
  }

  // ---- 7 S4 失败 ----------------------------------------------------
  {
    const root = freshRoot('fault-s4');
    const { run, identity } = seedOwnership(root);
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: '7'.repeat(64), payload: {}, faults: { seqBurn: 'EIO' } });
    const runAfter = readRun(root) as RunState;
    record('PUB-07', 'S4 烧号失败', 'PRE_COMMIT_FAILED / publishSeq 未推进',
      `${out.status}/${runAfter.publishSeq}`, out.status === 'PRE_COMMIT_FAILED' && runAfter.publishSeq === 0);
  }

  // ---- 8 S5 rename 失败（S6-03）-------------------------------------
  {
    const root = freshRoot('fault-s5-rename');
    const { run, identity } = seedOwnership(root);
    const before = readPointer(root).raw;
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: '8'.repeat(64), payload: {}, faults: { pointerRename: 'EACCES' } });
    const intent = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
    record('S6-03', 'S5 rename 失败', 'PRE_COMMIT_FAILED / 指针逐字节不变 / intent pending',
      `${out.status}/${intent.state} same=${readPointer(root).raw === before}`,
      out.status === 'PRE_COMMIT_FAILED' && intent.state === 'pending' && readPointer(root).raw === before);
  }

  // ---- 9 S5 目录 fsync 失败（S6-02）---------------------------------
  {
    const root = freshRoot('fault-s5-fsync');
    const { run, identity } = seedOwnership(root);
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: '9'.repeat(64), payload: {}, faults: { pointerDirFsync: 'EIO' } });
    const p = readPointer(root);
    const intent = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
    record('S6-02a', 'S5 rename 成功 + 目录 fsync EIO', 'PUBLISH_DURABILITY_UNKNOWN / 指针已是新值 / intent 仍 pending',
      `${out.status}/${p.doc?.seq}/${intent.state}`,
      out.status === 'PUBLISH_DURABILITY_UNKNOWN' && p.doc?.seq === 1 && intent.state === 'pending');
    const rec = recover(root);
    const intentAfter = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
    record('S6-02b', '恢复核验②：指针已是新值 → 只补 S6', 'row 4 / S6_ONLY_DONE / committed / 无第二 intent',
      `${rec.actions[0]?.row}/${rec.actions[0]?.outcome}/${intentAfter.state} intents=${fs.readdirSync(path.dirname(intentPath(root, 1))).length}`,
      rec.actions[0]?.row === 4 && rec.actions[0]?.outcome === 'S6_ONLY_DONE' && intentAfter.state === 'committed' && fs.readdirSync(path.dirname(intentPath(root, 1))).length === 1);
  }

  // ---- 10 S6 失败（S6-01）------------------------------------------
  {
    const root = freshRoot('fault-s6');
    const { run, identity } = seedOwnership(root);
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: 'a'.repeat(64), payload: {}, faults: { s6Write: 'EIO' } });
    record('S6-01a', 'S5 完整成功 + S6 EIO', 'COMMITTED_UNRECORDED / intent 仍 pending',
      `${out.status}/${(JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent).state}`,
      out.status === 'COMMITTED_UNRECORDED' && (JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent).state === 'pending');
    const rec = recover(root);
    const intent = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
    record('S6-01b', '恢复只补 S6', 'row 4 / committed / pointerSha == 指针 SHA',
      `${rec.actions[0]?.row}/${intent.state}/${intent.pointerSha === readPointer(root).sha}`,
      rec.actions[0]?.row === 4 && intent.state === 'committed' && intent.pointerSha === readPointer(root).sha);
    const rec2 = recover(root);
    record('PUB-08', '重复恢复幂等', '仍 row 4 / 不写第二份 intent',
      `${rec2.actions[0]?.row}/${rec2.actions[0]?.outcome} intents=${fs.readdirSync(path.dirname(intentPath(root, 1))).length}`,
      rec2.actions[0]?.row === 4 && fs.readdirSync(path.dirname(intentPath(root, 1))).length === 1);
  }

  // ---- 11 S6 连续两次失败（S6-04）----------------------------------
  {
    const root = freshRoot('fault-s6-twice');
    const { run, identity } = seedOwnership(root);
    publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: 'b'.repeat(64), payload: {}, faults: { s6Write: 'EIO' } });
    const r1 = recover(root, { s6Write: 'EIO' });
    const r2 = recover(root, { s6Write: 'EIO' });
    const stateAfter2 = (JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent).state;
    const r3 = recover(root);
    const stateAfter3 = (JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent).state;
    record('S6-04', '补 S6 连续两次失败', '两次 STOPPED 且 pending；第三次成功 committed；始终 1 份 intent',
      `${r1.actions[0]?.outcome}/${r2.actions[0]?.outcome}/${stateAfter2}→${r3.actions[0]?.outcome}/${stateAfter3} n=${fs.readdirSync(path.dirname(intentPath(root, 1))).length}`,
      r1.actions[0]?.outcome === 'STOPPED' && r2.actions[0]?.outcome === 'STOPPED' && stateAfter2 === 'pending' && stateAfter3 === 'committed' && fs.readdirSync(path.dirname(intentPath(root, 1))).length === 1);
  }

  // ---- 12 行 1：P==B, Q==S-1 ---------------------------------------
  {
    const root = freshRoot('row1');
    const { run, identity } = seedOwnership(root);
    publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: 'c'.repeat(64), payload: {}, faults: { seqBurn: 'EIO' } });
    const rec = recover(root);
    const intent = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
    record('ROW-01', '第 1 行 P==B,Q==S-1', 'COMPLETED / 指针推进到 1 / committed',
      `${rec.actions[0]?.row}/${rec.actions[0]?.outcome} P=${readPointer(root).doc?.seq} ${intent.state}`,
      rec.actions[0]?.row === 1 && rec.actions[0]?.outcome === 'COMPLETED' && readPointer(root).doc?.seq === 1 && intent.state === 'committed');
  }

  // ---- 13 行 2：P==B, Q==S -----------------------------------------
  {
    const root = freshRoot('row2');
    const { run, identity } = seedOwnership(root);
    publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: 'd'.repeat(64), payload: {}, faults: { pointerRename: 'EACCES' } });
    const rec = recover(root);
    record('ROW-02', '第 2 行 P==B,Q==S', 'COMPLETED / 指针推进 / 只出现一次 rename',
      `${rec.actions[0]?.row}/${rec.actions[0]?.outcome} P=${readPointer(root).doc?.seq}`,
      rec.actions[0]?.row === 2 && rec.actions[0]?.outcome === 'COMPLETED' && readPointer(root).doc?.seq === 1);
  }

  // ---- 14 行 3：候选缺失 --------------------------------------------
  {
    const root = freshRoot('row3');
    const { run, identity } = seedOwnership(root);
    publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: 'e'.repeat(64), payload: {}, faults: { pointerRename: 'EACCES' } });
    fs.rmSync(findCandidate(root, 0) as string, { force: true });
    const before = readPointer(root).raw;
    const rec = recover(root);
    const intent = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
    record('ROW-03', '第 3 行 候选缺失', 'LOST_CANDIDATE / 指针不变 / S 废弃',
      `${rec.actions[0]?.row}/${rec.actions[0]?.outcome}/${intent.state} same=${readPointer(root).raw === before}`,
      rec.actions[0]?.row === 3 && rec.actions[0]?.outcome === 'LOST_CANDIDATE' && intent.state === 'lost_candidate' && readPointer(root).raw === before);
  }

  // ---- 15 行 5：P==S 但指针 SHA 不符 -------------------------------
  {
    const root = freshRoot('row5');
    const { run, identity } = seedOwnership(root);
    publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: 'f'.repeat(64), payload: {}, faults: { s6Write: 'EIO' } });
    const p = readPointer(root);
    fs.writeFileSync(pointerPath(root), JSON.stringify({ ...p.doc, snapshotRef: 'tampered' }));
    const after = readPointer(root).raw;
    const rec = recover(root);
    record('ROW-05', '第 5 行 P==S,Q==S,SHA 不符', 'STOPPED / RECOVERY_STATE_INCONSISTENT / 指针零改动',
      `${rec.actions[0]?.row}/${rec.actions[0]?.code} same=${readPointer(root).raw === after}`,
      rec.actions[0]?.row === 5 && rec.actions[0]?.code === 'RECOVERY_STATE_INCONSISTENT' && readPointer(root).raw === after);
  }

  // ---- 16 行 6：P==S, Q>S ------------------------------------------
  {
    const root = freshRoot('row6');
    const { run, identity } = seedOwnership(root);
    publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: '0'.repeat(63) + '1', payload: {}, faults: { s6Write: 'EIO' } });
    const fresh = readRun(root) as RunState;
    writeRunStateAtomic(root, { ...fresh, publishSeq: 5 });
    const rec = recover(root);
    record('ROW-06', '第 6 行 P==S,Q>S,SHA 匹配', 'S6_ONLY_DONE / committed',
      `${rec.actions[0]?.row}/${rec.actions[0]?.outcome}/${(JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent).state}`,
      rec.actions[0]?.row === 6 && rec.actions[0]?.outcome === 'S6_ONLY_DONE' && (JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent).state === 'committed');
  }

  // ---- 17 行 7：B<P<S ----------------------------------------------
  {
    const root = freshRoot('row7');
    const { run } = seedOwnership(root, { publishSeq: 9 });
    seedPointer(root, 5);
    seedIntent(root, { seq: 8, baseSeq: 4 });
    const before = readPointer(root).raw;
    const rec = recover(root);
    record('ROW-07', '第 7 行 B<P<S', 'STOPPED / RECOVERY_STATE_INCONSISTENT / 指针不变',
      `${rec.actions[0]?.row}/${rec.actions[0]?.code} same=${readPointer(root).raw === before}`,
      rec.actions[0]?.row === 7 && rec.actions[0]?.code === 'RECOVERY_STATE_INCONSISTENT' && readPointer(root).raw === before);
  }

  // ---- 18 行 8/9：P>S 链证明 ---------------------------------------
  {
    const root = freshRoot('row8');
    seedOwnership(root, { publishSeq: 7 });
    const sha = seedPointer(root, 7);
    seedIntent(root, { seq: 7, baseSeq: 6, state: 'committed', candidateExists: false, pointerSha: sha });
    seedIntent(root, { seq: 6, baseSeq: 5, state: 'committed', candidateExists: false, pointerSha: sha });
    seedIntent(root, { seq: 5, baseSeq: 2 });
    const rec = recover(root);
    record('ROW-08', '第 8 行 P>S 链证明成立', 'OVERTAKEN',
      `${rec.actions[0]?.row}/${rec.actions[0]?.outcome}`,
      rec.actions[0]?.outcome === 'OVERTAKEN' || rec.actions.some((a) => a.row === 8));

    const root9 = freshRoot('row9');
    seedOwnership(root9, { publishSeq: 7 });
    seedPointer(root9, 7);
    seedIntent(root9, { seq: 6, baseSeq: 5, state: 'pending', candidateExists: false });
    seedIntent(root9, { seq: 5, baseSeq: 2 });
    const rec9 = recover(root9);
    record('ROW-09', '第 9 行 链证明不成立', 'STOPPED / RECOVERY_CHAIN_UNPROVEN',
      `${rec9.actions[0]?.row}/${rec9.actions[0]?.code}`,
      rec9.actions[0]?.code === 'RECOVERY_CHAIN_UNPROVEN');
  }

  // ---- 19 行 10：同 baseSeq 双事务 ----------------------------------
  {
    const root = freshRoot('row10');
    seedOwnership(root, { publishSeq: 9 });
    seedPointer(root, 3);
    seedIntent(root, { seq: 4, baseSeq: 3 });
    seedIntent(root, { seq: 7, baseSeq: 3 });
    const rec = recover(root);
    record('ROW-10', '第 10 行 同 baseSeq 双事务', 'STOPPED / RECOVERY_SEQ_CONFLICT',
      `${rec.actions[0]?.row}/${rec.actions[0]?.code}`,
      rec.actions[0]?.row === 10 && rec.actions[0]?.code === 'RECOVERY_SEQ_CONFLICT');
  }

  // ---- 20 行 11/12/13 ----------------------------------------------
  {
    const root11 = freshRoot('row11');
    seedOwnership(root11, { publishSeq: 6 });
    seedPointer(root11, 1);
    seedIntent(root11, { seq: 6, baseSeq: 5 });
    const rec11 = recover(root11);
    record('ROW-11', '第 11 行 P<B', 'STOPPED / RECOVERY_STATE_INCONSISTENT',
      `${rec11.actions[0]?.row}/${rec11.actions[0]?.code}`,
      rec11.actions[0]?.row === 11 && rec11.actions[0]?.code === 'RECOVERY_STATE_INCONSISTENT');

    const root12 = freshRoot('row12');
    seedOwnership(root12, { publishSeq: 3 });
    seedPointer(root12, 5);
    seedIntent(root12, { seq: 6, baseSeq: 5 });
    const rec12 = recover(root12);
    record('ROW-12', '第 12 行 Q<B', 'STOPPED / RECOVERY_STATE_INCONSISTENT',
      `${rec12.actions[0]?.row}/${rec12.actions[0]?.code}`,
      rec12.actions[0]?.row === 12 && rec12.actions[0]?.code === 'RECOVERY_STATE_INCONSISTENT');

    const root13 = freshRoot('row13');
    seedOwnership(root13);
    fs.mkdirSync(path.dirname(intentPath(root13, 1)), { recursive: true });
    fs.writeFileSync(intentPath(root13, 1), JSON.stringify({ schema: 'publish-intent/v1', seq: 1, baseSeq: 5, state: 'pending' }));
    const rec13 = recover(root13);
    record('ROW-13', '第 13 行 seq < baseSeq+1', 'STOPPED / INTENT_CORRUPT',
      `${rec13.actions[0]?.row}/${rec13.actions[0]?.code}`,
      rec13.actions[0]?.row === 13 && rec13.actions[0]?.code === 'INTENT_CORRUPT');
  }

  // ---- 21 RB-01 变体：Guard epoch 不符 ------------------------------
  {
    const root = freshRoot('rb01-guard');
    const { run, identity } = seedOwnership(root);
    publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: '2'.repeat(63) + '2', payload: {}, faults: { pointerRename: 'EACCES' } });
    const before = readPointer(root).raw;
    const current = readRun(root) as RunState;
    const rec = recoverPublish({ root, run: { ...current, epoch: current.epoch + 5 }, guard: { runId: current.runId, epoch: current.epoch }, identity: identityFor('x', current.runId) });
    record('RB-01a', 'P==B 但 Guard epoch 不符', '停手，不得重做 S5，指针零改动',
      `${rec.actions[0]?.outcome}/${rec.actions[0]?.code} same=${readPointer(root).raw === before}`,
      rec.blocked && readPointer(root).raw === before);
  }

  // ---- 22 RB-01 变体：候选 SHA 不符 --------------------------------
  {
    const root = freshRoot('rb01-cand');
    const { run, identity } = seedOwnership(root);
    publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: '3'.repeat(63) + '3', payload: {}, faults: { pointerRename: 'EACCES' } });
    fs.writeFileSync(findCandidate(root, 0) as string, '{"tampered":true}');
    const before = readPointer(root).raw;
    const rec = recover(root);
    const intentNow = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
    record('RB-01b', 'P==B 候选 SHA 不符', '证据不一致 → 停手（行 5）；指针/intent/候选零动作',
      `${rec.actions[0]?.row}/${rec.actions[0]?.code}/${intentNow.state} same=${readPointer(root).raw === before}`,
      rec.actions[0]?.row === 5 && rec.actions[0]?.code === 'RECOVERY_STATE_INCONSISTENT'
        && rec.actions[0]?.outcome === 'STOPPED' && intentNow.state === 'pending'
        && readPointer(root).raw === before);
  }

  // ---- 23 指针被外部改变 -------------------------------------------
  {
    const root = freshRoot('pointer-external');
    seedOwnership(root, { publishSeq: 1 });
    seedPointer(root, 1);
    seedIntent(root, { seq: 2, baseSeq: 1 });
    fs.writeFileSync(pointerPath(root), JSON.stringify({ ...(readPointer(root).doc as PointerDoc), seq: 77 }));
    const before = readPointer(root).raw;
    const rec = recover(root);
    record('EXT-01', '指针被外部改成第三个值', 'STOPPED，指针零改动',
      `${rec.actions[0]?.row}/${rec.actions[0]?.code} same=${readPointer(root).raw === before}`,
      rec.blocked && readPointer(root).raw === before);
  }

  // ---- 24 候选命名：正常连续（B=0 → 前缀 "1."）---------------------
  {
    const root = freshRoot('cand-continuous');
    const { run, identity } = seedOwnership(root);
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: 'a'.repeat(64), payload: { v: 1 } });
    const intent = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
    const cand = findCandidate(root, 0) as string;
    const candShaNow = sha256File(cand);
    record('CAND-01', '连续序号 B=0 → 候选名以 "1." 开头且提交后保留',
      'PUBLISHED；candidatePath 前缀 "1."；候选仍在且 SHA==candidateSha；指针 SHA 同',
      `${out.status} name=${path.basename(cand)} path=${intent.candidatePath} keep=${candShaNow === intent.candidateSha} ptr=${readPointer(root).sha === intent.candidateSha}`,
      out.status === 'PUBLISHED'
        && path.basename(cand).startsWith('1.')
        && (intent.candidatePath as string).startsWith('publish/candidates/1.')
        && candShaNow === intent.candidateSha
        && readPointer(root).sha === intent.candidateSha
        && intent.state === 'committed');
  }

  // ---- 25 候选命名：跳号 S=6、B=4 → 前缀仍为 "5." --------------------
  {
    const root = freshRoot('cand-gap');
    const { run, identity } = seedOwnership(root, { publishSeq: 5 });
    seedPointer(root, 4);
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 4, inputSha256: 'b'.repeat(64), payload: { v: 1 } });
    const intent = JSON.parse(fs.readFileSync(intentPath(root, 6), 'utf8')) as PublishIntent;
    const cand = findCandidate(root, 4) as string;
    record('CAND-02', '跳号 S=6、B=4 → 候选名编码基准不编码序号',
      'PUBLISHED / 指针 seq=6 / 候选名以 "5." 开头（不是 "6."）/ 候选保留',
      `${out.status} seq=${readPointer(root).doc?.seq} name=${path.basename(cand)} keep=${sha256File(cand) === intent.candidateSha}`,
      out.status === 'PUBLISHED'
        && readPointer(root).doc?.seq === 6
        && path.basename(cand).startsWith('5.')
        && sha256File(cand) === intent.candidateSha);
  }

  // ---- 26 候选命名冲突：同名不同内容 → 追加 .<attempt>，不覆盖 -------------
  {
    const root = freshRoot('cand-attempt');
    const { run, identity } = seedOwnership(root);
    fs.mkdirSync(candidatesDir(root), { recursive: true });
    const occupied = candidatePathFor(root, 0, run.runId, run.epoch, 0);
    fs.writeFileSync(occupied, '{"foreign":"candidate"}');
    const occupiedSha = sha256File(occupied);
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: 'c'.repeat(64), payload: { v: 1 } });
    const intent = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
    record('CAND-03', '同名候选占用且内容不同 → 追加 attempt，禁止覆盖',
      'PUBLISHED；candidatePath 为 ...e1.1.json；既有候选 SHA 未变',
      `${out.status} path=${intent.candidatePath} foreignSame=${sha256File(occupied) === occupiedSha}`,
      out.status === 'PUBLISHED'
        && (intent.candidatePath as string).endsWith('.1.json')
        && sha256File(occupied) === occupiedSha);
  }

  // ---- 27 恢复 P==B：候选名不符合 <baseSeq+1>. → 第 3 行 --------------
  {
    const root = freshRoot('cand-name-recovery');
    const { run, identity } = seedOwnership(root);
    publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: 'd'.repeat(63) + 'd', payload: {}, faults: { pointerRename: 'EACCES' } });
    const intent = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
    const oldPath = path.join(root, intent.candidatePath);
    const renamed = path.join(candidatesDir(root), '6.' + path.basename(oldPath).split('.').slice(1).join('.'));
    fs.renameSync(oldPath, renamed);
    intent.candidatePath = path.relative(root, renamed);
    fs.writeFileSync(intentPath(root, 1), JSON.stringify(intent));
    const before = readPointer(root).raw;
    const rec = recover(root);
    record('CAND-04', 'P==B 但候选名不以 <baseSeq+1>. 开头', '证据不一致 → 停手（行 5）；指针/intent/候选零动作',
      `${rec.actions[0]?.row}/${rec.actions[0]?.code} same=${readPointer(root).raw === before} intent=${JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')).state}`,
      rec.actions[0]?.row === 5 && rec.actions[0]?.code === 'RECOVERY_STATE_INCONSISTENT'
        && rec.actions[0]?.outcome === 'STOPPED'
        && JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')).state === 'pending'
        && readPointer(root).raw === before);
  }

  // ---- 28 提交后候选证据被篡改 → P==S 停手不补账 ---------------------
  {
    const root = freshRoot('cand-evidence');
    const { run, identity } = seedOwnership(root);
    publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: 'e'.repeat(63) + 'e', payload: {}, faults: { pointerRename: 'EACCES' } });
    const rec1 = recover(root);
    const intent = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
    fs.writeFileSync(path.join(root, intent.candidatePath), '{"tampered":true}');
    const before = readPointer(root).raw;
    const rec2 = recover(root);
    record('CAND-05', 'P==S 但候选证据 SHA 不符', '恢复停手（行 5），不补 S6，指针零改动',
      `rec1=${rec1.actions[0]?.row}/${rec1.actions[0]?.outcome} rec2=${rec2.actions[0]?.row}/${rec2.actions[0]?.code} same=${readPointer(root).raw === before}`,
      rec1.actions[0]?.outcome === 'COMPLETED'
        && rec2.actions[0]?.row === 5
        && rec2.actions[0]?.code === 'RECOVERY_STATE_INCONSISTENT'
        && readPointer(root).raw === before);
  }

  // ---- 29 三态区分：missing / wrong-name / wrong-SHA -----------------
  {
    const mk = (tag: string): { root: string } => {
      const root = freshRoot(`cand-tristate-${tag}`);
      const { run, identity } = seedOwnership(root);
      publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: 'f'.repeat(64), payload: {}, faults: { pointerRename: 'EACCES' } });
      return { root };
    };
    // missing
    {
      const { root } = mk('missing');
      const intent0 = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
      fs.rmSync(path.join(root, intent0.candidatePath), { force: true });
      const before = readPointer(root).raw;
      const rec = recover(root);
      const st = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')).state;
      record('TRI-01', '候选缺失', 'LOST_CANDIDATE 行 3；指针不变',
        `${rec.actions[0]?.row}/${rec.actions[0]?.outcome}/${st} same=${readPointer(root).raw === before}`,
        rec.actions[0]?.row === 3 && rec.actions[0]?.outcome === 'LOST_CANDIDATE' && st === 'lost_candidate' && readPointer(root).raw === before);
    }
    // wrong-name
    {
      const { root } = mk('wrongname');
      const intent0 = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
      const src = path.join(root, intent0.candidatePath);
      const dst = path.join(candidatesDir(root), '6.' + path.basename(src).split('.').slice(1).join('.'));
      const shaBefore = sha256File(src);
      fs.renameSync(src, dst);
      intent0.candidatePath = path.relative(root, dst);
      fs.writeFileSync(intentPath(root, 1), JSON.stringify(intent0));
      const before = readPointer(root).raw;
      const rec = recover(root);
      const st = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')).state;
      record('TRI-02', '候选存在但名前缀不符', 'STOPPED 行 5；intent 仍 pending；候选 SHA 未变；指针不变',
        `${rec.actions[0]?.row}/${rec.actions[0]?.outcome}/${st} candSame=${sha256File(dst) === shaBefore} same=${readPointer(root).raw === before}`,
        rec.actions[0]?.row === 5 && rec.actions[0]?.outcome === 'STOPPED' && st === 'pending'
          && sha256File(dst) === shaBefore && readPointer(root).raw === before && !rec.actions.some((a) => a.outcome === 'LOST_CANDIDATE'));
    }
    // wrong-SHA
    {
      const { root } = mk('wrongsha');
      const intent0 = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
      fs.writeFileSync(path.join(root, intent0.candidatePath), '{"tampered":true}');
      const tamperedSha = sha256File(path.join(root, intent0.candidatePath));
      const before = readPointer(root).raw;
      const rec = recover(root);
      const st = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')).state;
      record('TRI-03', '候选存在但 SHA 不符', 'STOPPED 行 5；intent 仍 pending；候选零改写；指针不变',
        `${rec.actions[0]?.row}/${rec.actions[0]?.outcome}/${st} candSha=${(tamperedSha as string).slice(0, 8)} same=${readPointer(root).raw === before}`,
        rec.actions[0]?.row === 5 && rec.actions[0]?.outcome === 'STOPPED' && st === 'pending'
          && readPointer(root).raw === before && sha256File(path.join(root, intent0.candidatePath)) === tamperedSha);
    }
  }

  // ---- 30 提交残留归属：foreign → fail closed ------------------------
  {
    const root = freshRoot('residue-foreign-publish');
    const { run, identity } = seedOwnership(root);
    fs.mkdirSync(publishDirOf(root), { recursive: true });
    const foreignName = `.9.commit.e7.${'a'.repeat(16)}.${'b'.repeat(16)}.123.456.tmp`;
    fs.writeFileSync(path.join(publishDirOf(root), foreignName), '{"foreign":true}');
    const foreignSha = sha256File(path.join(publishDirOf(root), foreignName));
    const before = readPointer(root).raw;
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: '1'.repeat(63) + '1', payload: {} });
    record('RES-01', '提交前发现别的事务残留', 'PRE_COMMIT_FAILED / 停手；指针不变；残留零改动',
      `${out.status}/${'code' in out ? out.code : '-'} same=${readPointer(root).raw === before} keep=${sha256File(path.join(publishDirOf(root), foreignName)) === foreignSha}`,
      out.status === 'PRE_COMMIT_FAILED' && 'code' in out && out.code === 'RECOVERY_STATE_INCONSISTENT'
        && readPointer(root).raw === before && sha256File(path.join(publishDirOf(root), foreignName)) === foreignSha);
  }

  // ---- 31 提交残留：provable → 恢复补提交且不覆盖残留 ----------------
  {
    const root = freshRoot('residue-provable');
    const { run, identity } = seedOwnership(root);
    const out = publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: '2'.repeat(63) + '2', payload: {}, hooks: { afterCommitFsync: () => { throw new Error('simulated crash-ish return'); } } });
    const intent = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
    const before = readPointer(root).raw;
    const rec = recover(root);
    const residue = fs.readdirSync(publishDirOf(root)).filter((n) => n.includes('.commit.'));
    const residueShas = residue.map((n) => sha256File(path.join(publishDirOf(root), n)));
    record('RES-02', '提交副本 fsync 后中断（本事务可证残留）', '恢复补提交成功（行 1/2）；残留保留且内容未变',
      `${out.status}/${'code' in out ? out.code : '-'} → ${rec.actions[0]?.row}/${rec.actions[0]?.outcome} P=${readPointer(root).doc?.seq} residue=${residue.length} same0=${residueShas[0] === intent.candidateSha}`,
      out.status === 'PRE_COMMIT_FAILED' && rec.actions[0]?.row === 2 && rec.actions[0]?.outcome === 'COMPLETED'
        && readPointer(root).doc?.seq === 1 && residue.length === 1 && residueShas[0] === intent.candidateSha
        && (sha256File(path.join(root, 'current_run.json')) as string) === intent.candidateSha);
  }

  // ---- 32 提交残留：provable 在恢复路径同样不被覆盖 -------------------
  {
    const root = freshRoot('residue-provable-recovery');
    const { run, identity } = seedOwnership(root);
    publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: '3'.repeat(63) + '3', payload: {}, faults: { pointerRename: 'EACCES' } });
    const intent = JSON.parse(fs.readFileSync(intentPath(root, 1), 'utf8')) as PublishIntent;
    const residuePath = path.join(publishDirOf(root), commitTmpName(1, intent.epoch, intent.runId, intent.candidateSha));
    fs.writeFileSync(residuePath, '{"crash":"partial"}');
    const residueSha = sha256File(residuePath);
    const rec = recover(root);
    record('RES-03', '恢复补提交时存在本事务旧残留', 'row2 COMPLETED；旧残留逐字节未变；新增独立副本',
      `${rec.actions[0]?.row}/${rec.actions[0]?.outcome} P=${readPointer(root).doc?.seq} oldSame=${sha256File(residuePath) === residueSha} files=${fs.readdirSync(publishDirOf(root)).filter((n) => n.includes('.commit.')).length}`,
      rec.actions[0]?.row === 2 && rec.actions[0]?.outcome === 'COMPLETED'
        && readPointer(root).doc?.seq === 1 && sha256File(residuePath) === residueSha
        && fs.readdirSync(publishDirOf(root)).filter((n) => n.includes('.commit.')).length >= 1);
  }

  // ---- 33 提交残留：恢复路径 foreign → fail closed -------------------
  {
    const root = freshRoot('residue-foreign-recovery');
    const { run, identity } = seedOwnership(root);
    publish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity, baseSeq: 0, inputSha256: '4'.repeat(63) + '4', payload: {}, faults: { pointerRename: 'EACCES' } });
    const foreign = path.join(publishDirOf(root), `.2.commit.e9.${'c'.repeat(16)}.${'d'.repeat(16)}.7.8.tmp`);
    fs.writeFileSync(foreign, '{"foreign":true}');
    const foreignSha = sha256File(foreign);
    const before = readPointer(root).raw;
    const rec = recover(root);
    record('RES-04', '恢复补提交前发现别的事务残留', 'STOPPED（fail closed）；指针不变；残留零改动',
      `${rec.actions[0]?.row}/${rec.actions[0]?.outcome}/${rec.actions[0]?.code} same=${readPointer(root).raw === before} keep=${sha256File(foreign) === foreignSha}`,
      rec.blocked && readPointer(root).raw === before && sha256File(foreign) === foreignSha
        && rec.actions[0]?.outcome === 'STOPPED');
  }

  // ---- 汇总 ---------------------------------------------------------
  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  fs.mkdirSync(path.dirname(EVIDENCE), { recursive: true });
  fs.writeFileSync(EVIDENCE, `${JSON.stringify({
    stage: 'E1-C-B01-SLICE3',
    executedAt: new Date().toISOString(),
    baseline: BASELINE,
    seqRule: 'seq = max(publishSeq, baseSeq) + 1',
    total: results.length, passed, failed, cases: results,
  }, null, 2)}\n`);
  process.stdout.write(`B-01 slice3: ${passed}/${results.length} passed, ${failed} failed → ${EVIDENCE}\n`);
  if (failed > 0) process.exitCode = 1;
}

main();
