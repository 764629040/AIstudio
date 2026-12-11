/**
 * E1-C · B-01 切片 2：分配状态机、扫描隔离、接管恢复与真实进程崩溃注入。
 *
 * 运行：npx tsx tools/director/run_e1c_b01_crash_tests.ts
 *
 * 环境：只在 `/tmp/e1c-b01-baseline-20261211` 内建目录；正式剧库只读；不使用 AI、不 git 写。
 * 崩溃手段：受控子进程 + 真实 `SIGKILL`（不是模拟抛错）。
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  ALLOC_INTENT_SCHEMA,
  OwnershipError,
  acquireRunOwnership,
  allocateVersion,
  allocDir,
  buildAllocIdentity,
  readAllocIntent,
  readRunState,
  recoverOnAcquire,
  scanAlloc,
  sweepAllocTmp,
  updateIntentAtomic,
  withCtrlLock,
  writeOwnerLockHint,
} from '../../server/director/ownership.ts';
import { readHostIdentity } from '../../server/director/proc-identity.ts';

const BASELINE = '/tmp/e1c-b01-baseline-20261211';
const CRASH_ROOT = path.join(BASELINE, 'crash');
const EVIDENCE = 'docs/evidence/stage4-e1/b01/b01_slice2_crash.json';
const CHILD = 'tools/director/b01_alloc_child.ts';

interface CaseResult { id: string; title: string; expected: string; actual: string; pass: boolean }
const results: CaseResult[] = [];

function record(id: string, title: string, expected: string, actual: string, pass: boolean): void {
  results.push({ id, title, expected, actual, pass });
  if (!pass) process.stdout.write(`FAIL ${id} ${title} → 期望 ${expected} / 实际 ${actual}\n`);
}

function sha256File(file: string): string | null {
  return fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;
}

const CRASH_STAGES = [
  'claim_after_open',
  'claim_after_write',
  'claim_after_file_sync',
  'claim_after_dir_sync',
  'tmp_before_write',
  'tmp_after_write',
  'tmp_after_fsync',
  'intent_after_rename',
];

function freshRoot(name: string): string {
  const root = path.join(CRASH_ROOT, name);
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  return root;
}

function runChild(root: string, stage: string): { killed: boolean; signal: string | null; status: number | null } {
  // 直接执行 tsx，避免 npx 包装进程把 SIGKILL 变成 137 退出码，掩盖真实信号
  const bin = path.resolve('node_modules/.bin/tsx');
  const out = spawnSync(bin, [CHILD, root, stage, '0'], { encoding: 'utf8', timeout: 60_000 });
  const killed = out.signal !== null || out.status === 137;
  return { killed, signal: out.signal ?? (out.status === 137 ? 'SIGKILL(137)' : null), status: out.status };
}

function main(): void {
  if (!fs.existsSync(path.join(BASELINE, 'BASELINE.json'))) throw new Error('基线未登记，拒绝执行');
  fs.mkdirSync(CRASH_ROOT, { recursive: true });
  const host = readHostIdentity();
  if (!host.hostId) throw new Error('hostId 不可得');

  // ---- 崩溃注入（C0–C5 窗口）----------------------------------------
  for (const stage of CRASH_STAGES) {
    const root = freshRoot(stage);
    const run = runChild(root, stage);
    record(`CRASH-${stage}`, `子进程在 ${stage} 被 SIGKILL`, 'killed=true / signal=SIGKILL',
      `killed=${run.killed} / signal=${run.signal}`, run.killed);

    const dir = allocDir(root);
    const files = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    const claimFile = files.find((f) => f.includes('.intent.claim.'));
    const tmpFile = files.find((f) => f.endsWith('.intent.tmp'));
    const intentFile = files.find((f) => /\.intent$/.test(f));

    if (stage === 'claim_after_open') {
      record('CRASH-C1', 'claim 已创建未写内容', 'claim 存在且 0 字节；无 tmp/intent',
        `claim=${claimFile ?? 'none'} size=${claimFile ? fs.statSync(path.join(dir, claimFile)).size : -1} tmp=${tmpFile ?? 'none'} intent=${intentFile ?? 'none'}`,
        !!claimFile && fs.statSync(path.join(dir, claimFile)).size === 0 && !tmpFile && !intentFile);
    }

    if (stage === 'claim_after_write' || stage === 'claim_after_file_sync' || stage === 'claim_after_dir_sync') {
      const size = claimFile ? fs.statSync(path.join(dir, claimFile)).size : -1;
      record(`CRASH-C2/${stage}`, 'claim 内容已完整落盘、无 tmp', 'claim 存在且非 0 字节；无 tmp/intent',
        `claim=${claimFile ?? 'none'} size=${size} tmp=${tmpFile ?? 'none'}`,
        !!claimFile && size > 0 && !tmpFile && !intentFile);
    }

    if (stage === 'tmp_before_write' || stage === 'tmp_after_write' || stage === 'tmp_after_fsync') {
      const tmpSize = tmpFile ? fs.statSync(path.join(dir, tmpFile)).size : -1;
      record(`CRASH-C4/${stage}`, 'tmp 存在、intent 未落盘', 'claim 完整 + tmp 存在 + 无 intent',
        `claim=${claimFile ? 'yes' : 'none'} tmp=${tmpFile ?? 'none'} size=${tmpSize} intent=${intentFile ?? 'none'}`,
        !!claimFile && !!tmpFile && !intentFile);
    }

    if (stage === 'intent_after_rename') {
      record('CRASH-C5', 'rename 完成、tmp 消失', 'intent 存在且无 tmp',
        `intent=${intentFile ?? 'none'} tmp=${tmpFile ?? 'none'}`,
        !!intentFile && !tmpFile);
    }

    // 恢复：接管 + sweep，断言零误动作与编号不复用
    const claimPathBefore = claimFile ? path.join(dir, claimFile) : null;
    const tmpShaBefore = tmpFile ? sha256File(path.join(dir, tmpFile)) : null;
    const claimShaBefore = claimPathBefore ? sha256File(claimPathBefore) : null;

    const report = recoverOnAcquire({ root, runId: 'run-b01-crash', workId: 'work-b01-crash', holderId: `parent-${process.pid}` });
    record(`RECOVER-${stage}`, '接管恢复成功且未越权', 'acquired=true 且 epoch≥2',
      `acquired=${report.acquired} reason=${report.reason} epoch=${report.run.epoch}`,
      report.acquired && report.run.epoch >= 2);

    if (tmpFile) {
      const target = report.sweep.find((a) => a.N === Number(tmpFile.match(/v(\d+)/)?.[1]));
      const qOk = !!target?.quarantinePath && fs.existsSync(target.quarantinePath);
      record(`QUAR-${stage}`, '死亡证明成立后隔离 tmp', 'QUARANTINED 且隔离文件存在、claim SHA 不变',
        `${target?.verdict ?? 'none'}/${target?.reason ?? '-'} q=${qOk} claimSame=${claimShaBefore === (claimPathBefore ? sha256File(claimPathBefore) : null)}`,
        target?.verdict === 'QUARANTINED' && qOk && claimShaBefore === (claimPathBefore ? sha256File(claimPathBefore) : null) && !fs.existsSync(path.join(dir, tmpFile)));
      void tmpShaBefore;
    } else {
      record(`NOACTION-${stage}`, '无 tmp 时不产生任何隔离动作', 'sweep 动作数 0',
        `actions=${report.sweep.length}`, report.sweep.length === 0);
    }

    // 编号不得复用：再分配必须是 N+1
    const scan = scanAlloc(root);
    const run2 = readRunState(root);
    if (!run2) throw new Error('run.json 丢失');
    const identity = buildAllocIdentity({ hostId: host.hostId, holderId: `parent-${process.pid}`, runId: 'run-b01-crash' });
    const next = allocateVersion({ root, run: run2, baseSeq: 0, identity, inputSha256: 'b'.repeat(64) });
    record(`NORESUSE-${stage}`, '崩溃后编号不复用', `新分配号 = ${scan.max + 1}`,
      `N=${next.N} (scan.max=${scan.max})`, next.N === scan.max + 1);
  }

  // ---- 静态规则 -----------------------------------------------------
  const staticRoot = freshRoot('static');
  const dir0 = allocDir(staticRoot);
  fs.mkdirSync(dir0, { recursive: true });

  // S1 max 不含 work-model.v*.tmp
  fs.writeFileSync(path.join(dir0, 'work-model.v99.tmp'), 'x');
  record('S1', 'max 排除 work-model.v*.tmp', 'max=0', `max=${scanAlloc(staticRoot).max}`, scanAlloc(staticRoot).max === 0);

  // S2 不可解析残留 → ALLOC_NUMBER_UNVERIFIABLE
  fs.writeFileSync(path.join(dir0, 'vabc.intent.tmp'), 'x');
  let code = 'NONE';
  try { scanAlloc(staticRoot); } catch (error) { code = error instanceof OwnershipError ? error.code : 'OTHER'; }
  record('S2', '不可解析编号立即阻断', 'ALLOC_NUMBER_UNVERIFIABLE', code, code === 'ALLOC_NUMBER_UNVERIFIABLE');
  fs.rmSync(path.join(dir0, 'vabc.intent.tmp'));

  // S3 无 claim 的 tmp → BLOCKED 零动作
  const orphan = path.join(dir0, 'v3.intent.tmp');
  fs.writeFileSync(orphan, '{"halted":true}');
  const orphanSha = sha256File(orphan);
  const sweepS3 = sweepAllocTmp(staticRoot, { hostId: host.hostId });
  record('S3', '无 claim 的 tmp', 'BLOCKED/no_claim 且文件零改动',
    `${sweepS3.actions[0]?.verdict}/${sweepS3.actions[0]?.reason} shaSame=${sha256File(orphan) === orphanSha}`,
    sweepS3.actions[0]?.verdict === 'BLOCKED' && sweepS3.actions[0]?.reason === 'no_claim' && sha256File(orphan) === orphanSha);

  // S4 0 字节 claim + tmp → BLOCKED 零动作
  const emptyClaim = path.join(dir0, 'v3.intent.claim.0000000000000000.1.20260101T000000000.m');
  fs.writeFileSync(emptyClaim, '');
  const eSha = sha256File(emptyClaim);
  const sweepS4 = sweepAllocTmp(staticRoot, { hostId: host.hostId });
  record('S4', 'claim 内容不完整 + tmp', 'BLOCKED/claim_content_missing 且 claim/tmp 零改动',
    `${sweepS4.actions[0]?.verdict}/${sweepS4.actions[0]?.reason} claimSame=${sha256File(emptyClaim) === eSha} tmpSame=${sha256File(orphan) === orphanSha}`,
    sweepS4.actions[0]?.verdict === 'BLOCKED' && sha256File(emptyClaim) === eSha && sha256File(orphan) === orphanSha);

  // S5 ctrl.lock 已存在 → PUBLISH_BUSY（不按锁龄抢占）
  fs.writeFileSync(path.join(staticRoot, 'ctrl.lock'), 'held');
  let lockCode = 'NONE';
  try { withCtrlLock(staticRoot, { holderId: 'p', runId: 'r' }, () => 1); } catch (error) { lockCode = error instanceof OwnershipError ? error.code : 'OTHER'; }
  record('S5', 'ctrl.lock 占用', 'PUBLISH_BUSY', lockCode, lockCode === 'PUBLISH_BUSY');
  fs.rmSync(path.join(staticRoot, 'ctrl.lock'));

  // S6 owner.lock 仅提示：存在也不影响接管判定
  const s6Root = freshRoot('static-owner-lock');
  const ident6 = buildAllocIdentity({ hostId: host.hostId, holderId: 'h6', runId: 'run-s6' });
  writeOwnerLockHint(s6Root, { holderId: 'ghost', runId: 'run-s6', epoch: 9 });
  const acq6 = acquireRunOwnership({ root: s6Root, runId: 'run-s6', workId: 'w6', holderId: 'h6', identity: ident6 });
  record('S6', 'owner.lock 不参与判定', '仍成功取得所有权（reason=created）',
    `acquired=${acq6.acquired} reason=${acq6.reason}`, acq6.acquired && acq6.reason === 'created');

  // S7 持有人存活 → 不得接管
  const s7Root = freshRoot('static-held');
  const ident7 = buildAllocIdentity({ hostId: host.hostId, holderId: 'holder-alive', runId: 'run-s7' });
  acquireRunOwnership({ root: s7Root, runId: 'run-s7', workId: 'w7', holderId: 'holder-alive', identity: ident7 });
  let heldCode = 'NONE';
  try {
    acquireRunOwnership({ root: s7Root, runId: 'run-s7', workId: 'w7', holderId: 'intruder', identity: buildAllocIdentity({ hostId: host.hostId, holderId: 'intruder', runId: 'run-s7' }) });
  } catch (error) { heldCode = error instanceof OwnershipError ? error.code : 'OTHER'; }
  record('S7', '活着的持有人不能被接管', 'OWNERSHIP_HELD', heldCode, heldCode === 'OWNERSHIP_HELD');

  // S8 intent 原子更新：无 .tmp 残留、N 不变
  const s8Root = freshRoot('static-intent');
  const ident8 = buildAllocIdentity({ hostId: host.hostId, holderId: 'h8', runId: 'run-s8' });
  const run8 = acquireRunOwnership({ root: s8Root, runId: 'run-s8', workId: 'w8', holderId: 'h8', identity: ident8 }).run;
  const alloc8 = allocateVersion({ root: s8Root, run: run8, baseSeq: 0, identity: ident8, inputSha256: 'c'.repeat(64) });
  updateIntentAtomic(s8Root, alloc8.N, { baseSeq: 3 });
  const leftovers = fs.readdirSync(allocDir(s8Root)).filter((f) => f.endsWith('.json.tmp'));
  const intent8 = readAllocIntent(s8Root, alloc8.N);
  record('S8', 'intent 原子更新', 'baseSeq=3、无 .json.tmp 残留、schema 不变',
    `baseSeq=${intent8.baseSeq} tmp=${leftovers.length} schema=${intent8.schema}`,
    intent8.baseSeq === 3 && leftovers.length === 0 && intent8.schema === ALLOC_INTENT_SCHEMA);

  // S9 已终结序号不复用：intent 已存在 → 下一个号必须跳过
  const next9 = allocateVersion({ root: s8Root, run: readRunState(s8Root)!, baseSeq: 3, identity: ident8, inputSha256: 'd'.repeat(64) });
  record('S9', '已终结序号不重新分配', `N=${alloc8.N + 1}`, `N=${next9.N}`, next9.N === alloc8.N + 1);

  // ---- 汇总 ---------------------------------------------------------
  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  const evidence = {
    stage: 'E1-C-B01-SLICE2',
    executedAt: new Date().toISOString(),
    baseline: { id: 'b01-baseline-20261211', path: BASELINE },
    crashInjection: { method: 'spawn + SIGKILL', stages: CRASH_STAGES },
    total: results.length,
    passed,
    failed,
    cases: results,
  };
  fs.mkdirSync(path.dirname(EVIDENCE), { recursive: true });
  fs.writeFileSync(EVIDENCE, `${JSON.stringify(evidence, null, 2)}\n`);
  process.stdout.write(`B-01 slice2: ${passed}/${results.length} passed, ${failed} failed → ${EVIDENCE}\n`);
  if (failed > 0) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exitCode = 2;
}
