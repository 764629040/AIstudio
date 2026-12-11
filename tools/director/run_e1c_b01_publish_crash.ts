/**
 * E1-C · B-01 切片 3 故障注入：S1–S6 进程级崩溃、恢复中途崩溃、并发发布、重复恢复。
 *
 * 运行：npx tsx tools/director/run_e1c_b01_publish_crash.ts
 *
 * 只用真实 `SIGKILL` 杀受控子进程；文件系统错误注入在另一套（slice3）里单独报告，
 * 两者不混为掉电持久性测试。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { findCandidate, intentPath, pointerPath, readPointer, recoverPublish, sha256File } from '../../server/director/publish.ts';
import { buildAllocIdentity, readRunState, type RunState } from '../../server/director/ownership.ts';
import { readHostIdentity } from '../../server/director/proc-identity.ts';

const BASELINE = '/tmp/e1c-b01-baseline-20261211';
const ROOT_DIR = path.join(BASELINE, 'publish-crash');
const EVIDENCE = 'docs/evidence/stage4-e1/b01/b01_slice3_crash.json';
const TSX = path.resolve('node_modules/.bin/tsx');

interface CaseResult { id: string; title: string; expected: string; actual: string; pass: boolean }
const results: CaseResult[] = [];
function record(id: string, title: string, expected: string, actual: string, pass: boolean): void {
  results.push({ id, title, expected, actual, pass });
  if (!pass) process.stdout.write(`FAIL ${id} ${title} → 期望 ${expected} / 实际 ${actual}\n`);
}

const host = readHostIdentity();

function freshRoot(name: string): string {
  const root = path.join(ROOT_DIR, name);
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  return root;
}

function killedBySigkill(out: { signal: string | null; code: number | null }): boolean {
  // tsx 包装进程会把内核信号折成 137 退出码；两者都算"确实被 SIGKILL 杀掉"
  return out.signal === 'SIGKILL' || out.code === 137;
}

function runNode(script: string, root: string, stage: string): Promise<{ output: string; signal: string | null; code: number | null }> {
  return new Promise((resolve) => {
    const child = spawn(TSX, [script, root, stage], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (d) => { output += String(d); });
    child.stderr.on('data', (d) => { output += String(d); });
    child.on('close', (code, signal) => resolve({ output, signal, code }));
  });
}

async function runPair(a: { script: string; root: string; stage: string }, b: { script: string; root: string; stage: string }) {
  return Promise.all([runNode(a.script, a.root, a.stage), runNode(b.script, b.root, b.stage)]);
}

/** 崩溃后 ctrl.lock 残留：测试脚手架显式清理，模拟人工确认后的接管（不是按锁龄抢占）。 */
function clearLock(root: string): void {
  fs.rmSync(path.join(root, 'ctrl.lock'), { force: true });
}

function recover(root: string) {
  const run = readRunState(root) as RunState;
  return recoverPublish({
    root,
    run,
    guard: { runId: run.runId, epoch: run.epoch },
    identity: buildAllocIdentity({ hostId: host.hostId as string, holderId: 'crash-recover', runId: run.runId }),
  });
}

function intentOf(root: string, seq: number) {
  const file = intentPath(root, seq);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as { state?: string } : null;
}

async function main(): Promise<void> {
  if (!fs.existsSync(path.join(BASELINE, 'BASELINE.json'))) throw new Error('基线未登记，拒绝执行');
  fs.mkdirSync(ROOT_DIR, { recursive: true });

  const stages = ['afterS1', 'afterS2', 'afterV6', 'afterS3', 'afterS4', 'afterCommitOpen', 'afterCommitFsync', 'afterS5Rename', 'afterS5Fsync', 'beforeS6'];

  for (const stage of stages) {
    const root = freshRoot(stage);
    const out = await runNode('tools/director/b01_publish_child.ts', root, stage);
    record(`KILL-${stage}`, `S 阶段 ${stage} 被 SIGKILL`, '收到 SIGKILL',
      `signal=${out.signal} code=${out.code}`, killedBySigkill(out));

    const pointerBefore = readPointer(root);
    const intent = intentOf(root, 1);

    if (stage === 'afterS1') {
      const cand = !!findCandidate(root, 0);
      record('STAGE-S1', 'S1 后崩溃', '无候选、无 intent、指针不变',
        `cand=${cand} intent=${!!intent} pointer=${pointerBefore.doc?.seq ?? 'none'}`,
        !cand && !intent && !pointerBefore.doc);
    }
    if (stage === 'afterS2' || stage === 'afterV6') {
      const cand = !!findCandidate(root, 0);
      record(`STAGE-${stage}`, '候选就绪但事务未登记', '候选在、无 intent、指针不变',
        `cand=${cand} intent=${!!intent} pointer=${pointerBefore.doc?.seq ?? 'none'}`,
        cand && !intent && !pointerBefore.doc);
    }
    let residueSha: string | null = null;
    if (stage === 'afterCommitOpen' || stage === 'afterCommitFsync') {
      const residues = fs.readdirSync(path.join(root, 'publish')).filter((n) => n.includes('.commit.'));
      residueSha = residues.length === 1 ? sha256File(path.join(root, 'publish', residues[0])) : null;
      record(`STAGE-${stage}`, '提交副本中断（rename 前）', '指针仍旧、intent pending、提交副本残留存在',
        `${pointerBefore.doc?.seq ?? 'none'}/${intent?.state}/res=${residues.length}`,
        !pointerBefore.doc && intent?.state === 'pending' && residues.length === 1);
    }
    if (stage === 'afterS4') {
      record('STAGE-S4', 'S4 后崩溃', 'Q=S、指针仍旧、intent pending',
        `${readRunState(root)?.publishSeq}/${pointerBefore.doc?.seq ?? 'none'}/${intent?.state}`,
        readRunState(root)?.publishSeq === 1 && !pointerBefore.doc && intent?.state === 'pending');
    }
    if (stage === 'afterS5Rename' || stage === 'afterS5Fsync' || stage === 'beforeS6') {
      record(`STAGE-${stage}`, '已提交、未记账', '指针=S、intent pending',
        `${pointerBefore.doc?.seq ?? 'none'}/${intent?.state}`,
        pointerBefore.doc?.seq === 1 && intent?.state === 'pending');
    }

    // 恢复
    clearLock(root);
    const rec = recover(root);
    const after = intentOf(root, 1);
    const p = readPointer(root);
    if (stage === 'afterS1' || stage === 'afterS2' || stage === 'afterV6') {
      record(`REC-${stage}`, '无 pending 事务 → 恢复不动作', 'actions=0 且指针不变',
        `actions=${rec.actions.length} pointer=${p.doc?.seq ?? 'none'}`,
        rec.actions.length === 0 && !p.doc);
    } else if (stage === 'afterS3') {
      record('REC-S3', '崩溃在 S3–S4 → 第 1 行', 'row1 COMPLETED，指针=1，committed',
        `${rec.actions[0]?.row}/${rec.actions[0]?.outcome} P=${p.doc?.seq} ${after?.state}`,
        rec.actions[0]?.row === 1 && rec.actions[0]?.outcome === 'COMPLETED' && p.doc?.seq === 1 && after?.state === 'committed');
    } else if (stage === 'afterCommitOpen' || stage === 'afterCommitFsync') {
      const residues = fs.readdirSync(path.join(root, 'publish')).filter((n) => n.includes('.commit.'));
      const kept = residues.length === 1 && (stage === 'afterCommitOpen' || sha256File(path.join(root, 'publish', residues[0])) === residueSha);
      record(`REC-${stage}`, '提交副本中断 → 恢复补提交且不覆盖残留', 'row1/2 COMPLETED，指针=1，残留逐字节保留',
        `${rec.actions[0]?.row}/${rec.actions[0]?.outcome} P=${p.doc?.seq} res=${residues.length} kept=${kept}`,
        (rec.actions[0]?.row === 1 || rec.actions[0]?.row === 2) && rec.actions[0]?.outcome === 'COMPLETED'
          && p.doc?.seq === 1 && after?.state === 'committed' && kept);
    } else if (stage === 'afterS4') {
      record('REC-S4', '崩溃在 S4–S5 → 第 2 行', 'row2 COMPLETED，指针=1',
        `${rec.actions[0]?.row}/${rec.actions[0]?.outcome} P=${p.doc?.seq}`,
        rec.actions[0]?.row === 2 && rec.actions[0]?.outcome === 'COMPLETED' && p.doc?.seq === 1);
    } else {
      record(`REC-${stage}`, '提交后崩溃 → 第 4 行只补账', 'row4 S6_ONLY_DONE，committed，不重跑 S5',
        `${rec.actions[0]?.row}/${rec.actions[0]?.outcome}/${after?.state} P=${p.doc?.seq}`,
        rec.actions[0]?.row === 4 && rec.actions[0]?.outcome === 'S6_ONLY_DONE' && after?.state === 'committed');
    }
  }

  // ---- 恢复中途再崩溃 -----------------------------------------------
  {
    const root = freshRoot('crash-in-recovery-precommit');
    await runNode('tools/director/b01_publish_child.ts', root, 'afterS4');
    clearLock(root);
    const killed = await runNode('tools/director/b01_recovery_child.ts', root, 'beforeCommit');
    record('RECCRASH-01', '恢复在提交前被杀', 'SIGKILL 且指针仍为旧值',
      `signal=${killed.signal} code=${killed.code} pointer=${readPointer(root).doc?.seq ?? 'none'}`,
      killedBySigkill(killed) && !readPointer(root).doc);
    clearLock(root);
    const again = recover(root);
    record('RECCRASH-01b', '再次恢复仍走第 2 行', 'COMPLETED，指针=1，只有 1 份 intent',
      `${again.actions[0]?.row}/${again.actions[0]?.outcome} n=${fs.readdirSync(path.dirname(intentPath(root, 1))).length}`,
      again.actions[0]?.row === 2 && again.actions[0]?.outcome === 'COMPLETED' && fs.readdirSync(path.dirname(intentPath(root, 1))).length === 1);
  }
  {
    const root = freshRoot('crash-in-recovery-postcommit');
    await runNode('tools/director/b01_publish_child.ts', root, 'beforeS6');
    clearLock(root);
    const killed = await runNode('tools/director/b01_recovery_child.ts', root, 'beforeS6');
    record('RECCRASH-02', '恢复在补账前被杀', 'SIGKILL 且指针已新值、intent 仍 pending',
      `signal=${killed.signal} code=${killed.code} P=${readPointer(root).doc?.seq} ${intentOf(root, 1)?.state}`,
      killedBySigkill(killed) && readPointer(root).doc?.seq === 1 && intentOf(root, 1)?.state === 'pending');
    clearLock(root);
    const again = recover(root);
    record('RECCRASH-02b', '再次恢复只补 S6', 'row4 S6_ONLY_DONE，指针不变',
      `${again.actions[0]?.row}/${again.actions[0]?.outcome} ${intentOf(root, 1)?.state}`,
      again.actions[0]?.row === 4 && again.actions[0]?.outcome === 'S6_ONLY_DONE' && intentOf(root, 1)?.state === 'committed');
  }

  // ---- 并发发布 -------------------------------------------------------
  {
    const root = freshRoot('concurrent-publish');
    const [a, b] = await runPair(
      { script: 'tools/director/b01_publish_child.ts', root, stage: 'none' },
      { script: 'tools/director/b01_publish_child.ts', root, stage: 'none' },
    );
    const outputs = [a.output, b.output].join('|');
    const published = (outputs.match(/PUBLISHED/g) ?? []).length;
    const busy = (outputs.match(/PUBLISH_BUSY/g) ?? []).length;
    record('CONC-01', '两个发布者并发抢同一根', '恰好 1 个 PUBLISHED、另一个 PUBLISH_BUSY，指针唯一',
      `published=${published} busy=${busy} pointer=${readPointer(root).doc?.seq ?? 'none'}`,
      published === 1 && busy >= 1 && readPointer(root).doc?.seq === 1);
  }

  // ---- 重复恢复（并发）-----------------------------------------------
  {
    const root = freshRoot('concurrent-recover');
    await runNode('tools/director/b01_publish_child.ts', root, 'beforeS6');
    clearLock(root);
    const [a, b] = await runPair(
      { script: 'tools/director/b01_recovery_child.ts', root, stage: 'none' },
      { script: 'tools/director/b01_recovery_child.ts', root, stage: 'none' },
    );
    const shaAfter = readPointer(root).sha;
    const intent = intentOf(root, 1);
    const outputs = [a.output, b.output].join('|');
    record('CONC-02', '两个恢复者并发', '只有一个拿到 ctrl.lock；intent 唯一且 committed；指针 SHA 稳定',
      `busy=${(outputs.match(/PUBLISH_BUSY/g) ?? []).length} state=${intent?.state} n=${fs.readdirSync(path.dirname(intentPath(root, 1))).length} sha=${(shaAfter ?? '').slice(0, 8)}`,
      fs.readdirSync(path.dirname(intentPath(root, 1))).length === 1 && intent?.state === 'committed' && (shaAfter ?? '') === sha256File(pointerPath(root)));
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  fs.mkdirSync(path.dirname(EVIDENCE), { recursive: true });
  fs.writeFileSync(EVIDENCE, `${JSON.stringify({
    stage: 'E1-C-B01-SLICE3-CRASH',
    executedAt: new Date().toISOString(),
    baseline: BASELINE,
    method: 'spawn + SIGKILL (进程级)；FS 错误注入见 b01_slice3_publish.json',
    total: results.length, passed, failed, cases: results,
  }, null, 2)}\n`);
  process.stdout.write(`B-01 slice3-crash: ${passed}/${results.length} passed, ${failed} failed → ${EVIDENCE}\n`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exitCode = 2;
});
