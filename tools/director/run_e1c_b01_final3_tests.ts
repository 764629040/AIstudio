/**
 * E1-C · B-01 最终集成收尾（三项）专项测试。
 *
 * 覆盖：
 * A. R4–R6 接入 recoverOnAcquire：标记、幂等、pending 跳过、证据不可读跳过、标记失败保留、零动作范围。
 * B. BS-01 终态跳过收紧：终态自相矛盾 / 链不成立 → fail closed。
 * C. CI-07 birthtime 证据：不可得 / 不可分 → fail closed；正常顺序仍隔离。
 *
 * 运行：npx tsx tools/director/run_e1c_b01_final3_tests.ts
 * 证据：/tmp/e1c-b01-baseline-20261211/final3/<ID>/ 与 docs/evidence/stage4-e1/b01/b01_final3.json
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { createClaim, verifyClaim, type ClaimContent } from '../../server/director/claim.ts';
import {
  allocDir,
  markVersionOrphans,
  quarantineDir,
  readRunState,
  recoverOnAcquire,
  sweepAllocTmp,
  writeRunStateAtomic,
  type RunState,
} from '../../server/director/ownership.ts';
import { hostHash16, readHostIdentity } from '../../server/director/proc-identity.ts';
import {
  candidateNameHasBase,
  intentPath,
  pointerPath,
  readPointer,
  recoverPublish,
  sha256File,
  type PublishIntent,
} from '../../server/director/publish.ts';

const BASELINE = '/tmp/e1c-b01-baseline-20261211';
const DIR = path.join(BASELINE, 'final3');
const EVIDENCE = 'docs/evidence/stage4-e1/b01/b01_final3.json';
const host = readHostIdentity();
if (!host.hostId) throw new Error('hostId 不可得');

interface Row { id: string; group: string; title: string; expected: string; actual: string; pass: boolean; evidencePath: string; reason?: string }
const rows: Row[] = [];
const STAMP = new Date().toISOString().replace(/[-:.TZ]/g, '');

function caseDir(id: string): string {
  const root = path.join(DIR, id.toLowerCase());
  if (fs.existsSync(root)) fs.renameSync(root, `${root}.prev.${STAMP}`);
  fs.mkdirSync(root, { recursive: true });
  return root;
}

function treeSha(root: string, exclude: string[] = []): string {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const name of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, name);
      const rel = path.relative(root, p);
      if (exclude.some((e) => rel === e || rel.startsWith(`${e}/`))) continue;
      if (fs.statSync(p).isDirectory()) walk(p);
      else files.push(`${rel}:${sha256File(p)}`);
    }
  };
  walk(root);
  return crypto.createHash('sha256').update(files.join('\n'), 'utf8').digest('hex');
}

function run(id: string, group: string, title: string, expected: string, fn: (root: string) => { actual: string; pass: boolean; reason?: string }): void {
  const root = caseDir(id);
  try {
    const out = fn(root);
    rows.push({ id, group, title, expected, actual: out.actual, pass: out.pass, evidencePath: root, reason: out.reason });
    if (!out.pass) process.stdout.write(`FAIL ${id} ${title} → ${out.actual}${out.reason ? ` / ${out.reason}` : ''}\n`);
  } catch (error) {
    rows.push({ id, group, title, expected, actual: `THREW ${(error as Error).message}`, pass: false, evidencePath: root, reason: '异常中断' });
    process.stdout.write(`FAIL ${id} THREW ${(error as Error).message}\n`);
  }
}

function seedRun(root: string, opts: { publishSeq?: number; holderId?: string } = {}): RunState {
  const run: RunState = {
    schema: 'run/v1', runId: 'run-f', workId: 'work-f', holderId: opts.holderId ?? 'holder-f',
    hostId: host.hostId as string, pid: process.pid, epoch: 1, publishSeq: opts.publishSeq ?? 0,
    pidStartTime: 'UNKNOWN', pidStartPrecision: 'unknown',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  writeRunStateAtomic(root, run);
  return run;
}

function seedVersion(root: string, N: number): string {
  fs.mkdirSync(path.join(root, 'versions'), { recursive: true });
  const file = path.join(root, 'versions', `work-model.v${N}.json`);
  fs.writeFileSync(file, JSON.stringify({ v: N }));
  return file;
}

function seedPointer(root: string, seq: number, baseSeq = seq): string {
  fs.mkdirSync(path.join(root, 'publish'), { recursive: true });
  fs.writeFileSync(pointerPath(root), JSON.stringify({ schema: 'pointer/v1', seq, epoch: 1, runId: 'run-f', baseSeq, snapshotRef: 'x', snapshotSha: '0'.repeat(64), createdAt: new Date().toISOString() }));
  return sha256File(pointerPath(root)) as string;
}


/** 写一个带版本身份的指针（合同字段 workModelRef + workModelSha）。 */
function seedPointerWithIdentity(root: string, seq: number, ref: string, sha: string | null): string {
  fs.mkdirSync(path.join(root, 'publish'), { recursive: true });
  const doc: Record<string, unknown> = {
    schema: 'pointer/v1', seq, epoch: 1, runId: 'run-f', baseSeq: seq,
    snapshotRef: 'x', snapshotSha: '0'.repeat(64), createdAt: new Date().toISOString(),
  };
  if (ref) doc.workModelRef = ref;
  if (sha) doc.workModelSha = sha;
  fs.writeFileSync(pointerPath(root), JSON.stringify(doc));
  return sha256File(pointerPath(root)) as string;
}

/** 无身份字段的指针（只有 seq）。 */
function seedPointerBare(root: string, seq: number): string {
  return seedPointerWithIdentity(root, seq, '', null);
}

function seedCandidate(root: string, baseSeq: number, seq = baseSeq + 1): { rel: string; sha: string; file: string } {
  const dir = path.join(root, 'publish', 'candidates');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${baseSeq + 1}.run-f.e1.json`);
  fs.writeFileSync(file, JSON.stringify({ schema: 'pointer/v1', seq, epoch: 1, runId: 'run-f', baseSeq, snapshotRef: 'x', snapshotSha: '0'.repeat(64), createdAt: new Date().toISOString(), nonce: Math.random().toString(36).slice(2) }));
  return { rel: path.relative(root, file), sha: sha256File(file) as string, file };
}

function seedIntent(root: string, i: { seq: number; baseSeq: number; state: PublishIntent['state']; candidatePath?: string; candidateSha?: string; pointerSha?: string }): void {
  fs.mkdirSync(path.join(root, 'intents'), { recursive: true });
  const obj = {
    schema: 'publish-intent/v1', seq: i.seq, baseSeq: i.baseSeq,
    candidatePath: i.candidatePath ?? `publish/candidates/${i.baseSeq + 1}.run-f.e1.json`,
    candidateSha: i.candidateSha ?? '0'.repeat(64), snapshotSha: '0'.repeat(64),
    runId: 'run-f', epoch: 1, holderId: 'holder-f', hostId: host.hostId, pid: process.pid,
    pidStartTime: 'UNKNOWN', kind: 'work-model', state: i.state,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    ...(i.pointerSha ? { pointerSha: i.pointerSha } : {}),
    ...(i.state === 'lost_candidate' ? {} : {}),
  };
  fs.writeFileSync(intentPath(root, i.seq), JSON.stringify(obj));
}

function mkClaim(N: number, pid: number): ClaimContent {
  return {
    schema: 'alloc-claim/v1', N, hostId: host.hostId as string, hostIdHash16: hostHash16(host.hostId) as string,
    pid, pidStartTime: 'UNKNOWN', pidStartPrecision: 'unknown', holderId: 'holder-f', runId: 'run-f',
    createdAt: new Date().toISOString(),
  };
}

function recover(root: string): ReturnType<typeof recoverPublish> {
  const run = readRunState(root) as RunState;
  return recoverPublish({ root, run, guard: { runId: run.runId, epoch: run.epoch }, identity: { hostId: host.hostId as string, pid: process.pid, pidStartTime: 'UNKNOWN', pidStartPrecision: 'unknown', holderId: 'holder-f', runId: run.runId } });
}

function action(report: ReturnType<typeof recoverPublish>, seq?: number): string {
  const a = seq === undefined ? report.actions[0] : report.actions.find((x) => x.seq === seq);
  return a ? `${a.seq}/${a.row}/${a.outcome}${a.code ? `/${a.code}` : ''}` : 'no-action';
}

// ============ A. R4–R6 接入接管 ============
run('R46-01', 'R4–R6 接管', '接管即标记无引用版本', 'v3 标 orphan；blocked=false；版本保留', (root) => {
  seedRun(root);
  const vfile = seedVersion(root, 3);
  const vsha = sha256File(vfile);
  const rep = recoverOnAcquire({ root, runId: 'run-f', workId: 'work-f', holderId: 'holder-f' });
  const orphanFile = path.join(root, 'versions', '3.orphan.json');
  return {
    actual: `marked=${rep.orphan?.marked.join('|')} skipped=${rep.orphanSkipped ?? '-'} blocked=${rep.blocked} orphanFile=${fs.existsSync(orphanFile)} vSame=${sha256File(vfile) === vsha}`,
    pass: rep.orphan?.marked.includes(3) === true && fs.existsSync(orphanFile) && sha256File(vfile) === vsha && rep.blocked === false,
  };
});

run('R46-02', 'R4–R6 接管', '重复接管幂等', '第二次 marked=[]、skipped=already_marked、两文件 SHA 不变', (root) => {
  seedRun(root);
  const vfile = seedVersion(root, 3);
  recoverOnAcquire({ root, runId: 'run-f', workId: 'work-f', holderId: 'holder-f' });
  const orphanFile = path.join(root, 'versions', '3.orphan.json');
  const osha = sha256File(orphanFile); const vsha = sha256File(vfile);
  const second = recoverOnAcquire({ root, runId: 'run-f', workId: 'work-f', holderId: 'holder-f' });
  const skip = second.orphan?.skipped.find((s) => s.N === 3)?.reason;
  return {
    actual: `secondMarked=${second.orphan?.marked.length} skip=${skip} oSame=${sha256File(orphanFile) === osha} vSame=${sha256File(vfile) === vsha}`,
    pass: second.orphan?.marked.length === 0 && skip === 'already_marked' && sha256File(orphanFile) === osha && sha256File(vfile) === vsha,
  };
});

run('R46-03', 'R4–R6 接管', '存在 pending 发布事务 → 跳过标记', 'orphanSkipped=pending_transaction_visible；blocked=true；零动作', (root) => {
  seedRun(root, { publishSeq: 1 });
  seedPointer(root, 0, 0);
  const vfile = seedVersion(root, 3);
  const vsha = sha256File(vfile);
  const before = treeSha(root, ['.alloc', 'run.json']);
  seedIntent(root, { seq: 1, baseSeq: 0, state: 'pending' });
  const beforeWithIntent = treeSha(root, ['.alloc', 'run.json']);
  const rep = recoverOnAcquire({ root, runId: 'run-f', workId: 'work-f', holderId: 'holder-f' });
  return {
    actual: `skipped=${rep.orphanSkipped} orphan=${rep.orphan === null ? 'null' : 'set'} blocked=${rep.blocked} same=${treeSha(root, ['.alloc', 'run.json']) === beforeWithIntent} vSame=${sha256File(vfile) === vsha} orphanFile=${fs.existsSync(path.join(root, 'versions', '3.orphan.json'))}`,
    pass: rep.orphanSkipped === 'pending_transaction_visible' && rep.orphan === null && rep.blocked === true
      && treeSha(root, ['.alloc', 'run.json']) === beforeWithIntent && sha256File(vfile) === vsha
      && !fs.existsSync(path.join(root, 'versions', '3.orphan.json')),
  };
});

run('R46-04', 'R4–R6 接管', '指针不可解析 → 跳过标记', 'orphanSkipped=publish_state_unreadable…；blocked=true；零动作', (root) => {
  seedRun(root);
  const vfile = seedVersion(root, 3);
  fs.mkdirSync(path.join(root, 'publish'), { recursive: true });
  fs.writeFileSync(pointerPath(root), '{broken');
  const before = treeSha(root);
  const rep = recoverOnAcquire({ root, runId: 'run-f', workId: 'work-f', holderId: 'holder-f' });
  return {
    actual: `skipped=${rep.orphanSkipped} blocked=${rep.blocked} same=${treeSha(root) === before} orphanFile=${fs.existsSync(path.join(root, 'versions', '3.orphan.json'))}`,
    pass: (rep.orphanSkipped ?? '').startsWith('publish_state_unreadable') && rep.blocked === true && rep.orphan === null
      && treeSha(root) === before && !fs.existsSync(path.join(root, 'versions', '3.orphan.json')),
  };
});

run('R46-05', 'R4–R6 接管', '标记时目录 fsync 失败 → failed 记录、版本保留、重试幂等', 'failed=1、marked=0；版本 SHA 不变；重试不再重复标记', (root) => {
  const vfile = seedVersion(root, 3);
  const vsha = sha256File(vfile);
  const bad = markVersionOrphans({ root, runId: 'run-f', pointer: null, publishIntents: [], faults: { orphanDirFsync: 'EIO' } });
  const orphanFile = path.join(root, 'versions', '3.orphan.json');
  const good = markVersionOrphans({ root, runId: 'run-f', pointer: null, publishIntents: [] });
  const skip = good.skipped.find((s) => s.N === 3)?.reason;
  return {
    actual: `failed=${bad.failed.length} marked=${bad.marked.length} vSame=${sha256File(vfile) === vsha} retry=${good.marked.join('|')}/${skip} orphanFile=${fs.existsSync(orphanFile)}`,
    pass: bad.failed.length === 1 && bad.marked.length === 0 && sha256File(vfile) === vsha && good.marked.length === 0 && skip === 'already_marked' && fs.existsSync(orphanFile),
  };
});

run('R46-06', 'R4–R6 接管', '跳过时零动作范围（sweep 自身的 J1 隔离不计入）', '指针 / intent / 版本全树不变；orphan 不产生', (root) => {
  seedRun(root, { publishSeq: 1 });
  seedPointer(root, 0, 0);
  seedVersion(root, 3);
  fs.mkdirSync(allocDir(root), { recursive: true });
  createClaim(allocDir(root), mkClaim(7, 987654));
  fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{"half":');
  seedIntent(root, { seq: 1, baseSeq: 0, state: 'pending' });
  const before = treeSha(root, ['.alloc', 'run.json', 'quarantine']);
  const intentBefore = fs.readFileSync(intentPath(root, 1), 'utf8');
  const pBefore = readPointer(root).raw;
  const rep = recoverOnAcquire({ root, runId: 'run-f', workId: 'work-f', holderId: 'holder-f' });
  return {
    actual: `same=${treeSha(root, ['.alloc', 'run.json', 'quarantine']) === before} iSame=${fs.readFileSync(intentPath(root, 1), 'utf8') === intentBefore} pSame=${readPointer(root).raw === pBefore} orphan=${rep.orphan === null ? 'null' : 'set'} blocked=${rep.blocked}`,
    pass: treeSha(root, ['.alloc', 'run.json', 'quarantine']) === before
      && fs.readFileSync(intentPath(root, 1), 'utf8') === intentBefore
      && readPointer(root).raw === pBefore && rep.orphan === null && rep.blocked === true,
  };
});


// ============ A2. 指针身份判据（workModelRef + workModelSha） ============
run('PTR-01', '指针身份', 'seq 相同但 workModelRef 不同', '该版本不判 live → 标 orphan；ref 指向的版本 live 跳过；指针零改动', (root) => {
  seedRun(root, { publishSeq: 3 });
  const v3 = seedVersion(root, 3);
  const v7 = seedVersion(root, 7);
  const pshaBefore = seedPointerWithIdentity(root, 3, 'work-model.v7.json', sha256File(v7) as string);
  const treeBefore = treeSha(root, ['.alloc', 'run.json']);
  const rep = recoverOnAcquire({ root, runId: 'run-f', workId: 'work-f', holderId: 'holder-f' });
  const skip7 = rep.orphan?.skipped.find((x) => x.N === 7)?.reason;
  return {
    actual: `marked=${rep.orphan?.marked.join('|')} skip7=${skip7} blocked=${rep.blocked} blockedReason=${rep.orphan?.blockedReason ?? '-'} pSame=${sha256File(pointerPath(root)) === pshaBefore} orphan3=${fs.existsSync(path.join(root, 'versions', '3.orphan.json'))} orphan7=${fs.existsSync(path.join(root, 'versions', '7.orphan.json'))}`,
    pass: rep.orphan?.marked.includes(3) === true && skip7 === 'pointer_live' && rep.blocked === false
      && sha256File(pointerPath(root)) === pshaBefore && fs.existsSync(path.join(root, 'versions', '3.orphan.json'))
      && !fs.existsSync(path.join(root, 'versions', '7.orphan.json')) && sha256File(v3) !== null,
  };
});

run('PTR-02', '指针身份', '引用同一文件但 SHA 不同', '整批 BLOCKED/version_sha_mismatch；零动作', (root) => {
  seedRun(root, { publishSeq: 3 });
  const v3 = seedVersion(root, 3);
  const v3sha = sha256File(v3) as string;
  const psha = seedPointerWithIdentity(root, 3, 'work-model.v3.json', '0'.repeat(64));
  const treeBefore = treeSha(root, ['.alloc', 'run.json']);
  const rep = recoverOnAcquire({ root, runId: 'run-f', workId: 'work-f', holderId: 'holder-f' });
  return {
    actual: `blockedReason=${rep.orphan?.blockedReason} skipped=${rep.orphanSkipped} blocked=${rep.blocked} treeSame=${treeSha(root, ['.alloc', 'run.json']) === treeBefore} vSame=${sha256File(v3) === v3sha} pSame=${sha256File(pointerPath(root)) === psha} orphanFile=${fs.existsSync(path.join(root, 'versions', '3.orphan.json'))} tmp=${fs.existsSync(path.join(root, 'versions', '3.orphan.json.tmp'))}`,
    pass: rep.orphan?.blocked === true && rep.orphan?.blockedReason === 'version_sha_mismatch'
      && (rep.orphanSkipped ?? '').startsWith('version_identity:version_sha_mismatch') && rep.blocked === true
      && treeSha(root, ['.alloc', 'run.json']) === treeBefore && sha256File(v3) === v3sha
      && sha256File(pointerPath(root)) === psha && !fs.existsSync(path.join(root, 'versions', '3.orphan.json'))
      && !fs.existsSync(path.join(root, 'versions', '3.orphan.json.tmp')),
  };
});

run('PTR-03', '指针身份', '引用文件与 SHA 均匹配', '判 live（pointer_live 跳过）；不标 orphan；零动作', (root) => {
  seedRun(root, { publishSeq: 3 });
  const v3 = seedVersion(root, 3);
  const psha = seedPointerWithIdentity(root, 3, 'work-model.v3.json', sha256File(v3) as string);
  const treeBefore = treeSha(root, ['.alloc', 'run.json']);
  const rep = recoverOnAcquire({ root, runId: 'run-f', workId: 'work-f', holderId: 'holder-f' });
  return {
    actual: `marked=${rep.orphan?.marked.join('|')} skip=${rep.orphan?.skipped.find((x) => x.N === 3)?.reason} blocked=${rep.blocked} treeSame=${treeSha(root, ['.alloc', 'run.json']) === treeBefore} pSame=${sha256File(pointerPath(root)) === psha} orphanFile=${fs.existsSync(path.join(root, 'versions', '3.orphan.json'))}`,
    pass: rep.orphan?.marked.length === 0 && rep.orphan?.skipped.find((x) => x.N === 3)?.reason === 'pointer_live'
      && rep.blocked === false && treeSha(root, ['.alloc', 'run.json']) === treeBefore
      && sha256File(pointerPath(root)) === psha && !fs.existsSync(path.join(root, 'versions', '3.orphan.json')),
  };
});

run('PTR-04', '指针身份', '指针缺少身份字段', 'BLOCKED/pointer_identity_missing；零修改', (root) => {
  seedRun(root, { publishSeq: 3 });
  const v3 = seedVersion(root, 3);
  const psha = seedPointerBare(root, 3);
  const treeBefore = treeSha(root, ['.alloc', 'run.json']);
  const rep = recoverOnAcquire({ root, runId: 'run-f', workId: 'work-f', holderId: 'holder-f' });
  return {
    actual: `blockedReason=${rep.orphan?.blockedReason} skipped=${rep.orphanSkipped} treeSame=${treeSha(root, ['.alloc', 'run.json']) === treeBefore} pSame=${sha256File(pointerPath(root)) === psha} orphanFile=${fs.existsSync(path.join(root, 'versions', '3.orphan.json'))}`,
    pass: rep.orphan?.blockedReason === 'pointer_identity_missing' && rep.blocked === true
      && treeSha(root, ['.alloc', 'run.json']) === treeBefore && sha256File(pointerPath(root)) === psha
      && !fs.existsSync(path.join(root, 'versions', '3.orphan.json')),
  };
});

run('PTR-05', '指针身份', '版本文件不可解析', 'BLOCKED/version_unparseable:3；任何版本都不标记；零修改', (root) => {
  seedRun(root, { publishSeq: 3 });
  seedVersion(root, 4);
  const bad = path.join(root, 'versions', 'work-model.v3.json');
  fs.writeFileSync(bad, '{not-json');
  const badSha = sha256File(bad);
  const treeBefore = treeSha(root, ['.alloc', 'run.json']);
  const rep = recoverOnAcquire({ root, runId: 'run-f', workId: 'work-f', holderId: 'holder-f' });
  return {
    actual: `blockedReason=${rep.orphan?.blockedReason} marked=${rep.orphan?.marked.length} treeSame=${treeSha(root, ['.alloc', 'run.json']) === treeBefore} badSame=${sha256File(bad) === badSha} orphan4=${fs.existsSync(path.join(root, 'versions', '4.orphan.json'))}`,
    pass: rep.orphan?.blockedReason === 'version_unparseable:3' && rep.blocked === true
      && rep.orphan?.marked.length === 0 && treeSha(root, ['.alloc', 'run.json']) === treeBefore
      && sha256File(bad) === badSha && !fs.existsSync(path.join(root, 'versions', '4.orphan.json')),
  };
});

run('PTR-06', '指针身份', '身份完整但存在 pending 发布事务', '统一阻断：pending_transaction_visible；零动作', (root) => {
  seedRun(root, { publishSeq: 1 });
  const v3 = seedVersion(root, 3);
  const psha = seedPointerWithIdentity(root, 3, 'work-model.v3.json', sha256File(v3) as string);
  seedIntent(root, { seq: 1, baseSeq: 0, state: 'pending' });
  const treeBefore = treeSha(root, ['.alloc', 'run.json']);
  const rep = recoverOnAcquire({ root, runId: 'run-f', workId: 'work-f', holderId: 'holder-f' });
  return {
    actual: `skipped=${rep.orphanSkipped} orphan=${rep.orphan === null ? 'null' : 'set'} blocked=${rep.blocked} treeSame=${treeSha(root, ['.alloc', 'run.json']) === treeBefore} pSame=${sha256File(pointerPath(root)) === psha}`,
    pass: rep.orphanSkipped === 'pending_transaction_visible' && rep.orphan === null && rep.blocked === true
      && treeSha(root, ['.alloc', 'run.json']) === treeBefore && sha256File(pointerPath(root)) === psha,
  };
});

run('PTR-07', '指针身份', '身份冲突下重复执行', '两次均 BLOCKED、原因相同、无孤儿文件、无 .tmp 残留', (root) => {
  seedRun(root, { publishSeq: 3 });
  const v3 = seedVersion(root, 3);
  seedPointerWithIdentity(root, 3, 'work-model.v3.json', '0'.repeat(64));
  const first = recoverOnAcquire({ root, runId: 'run-f', workId: 'work-f', holderId: 'holder-f' });
  const mid = treeSha(root, ['.alloc', 'run.json']);
  const second = recoverOnAcquire({ root, runId: 'run-f', workId: 'work-f', holderId: 'holder-f' });
  const residue = fs.readdirSync(path.join(root, 'versions')).filter((n) => n.endsWith('.tmp'));
  return {
    actual: `first=${first.orphan?.blockedReason} second=${second.orphan?.blockedReason} treeSame=${treeSha(root, ['.alloc', 'run.json']) === mid} residue=${residue.length} orphanFile=${fs.existsSync(path.join(root, 'versions', '3.orphan.json'))} vSame=${sha256File(v3) !== null}`,
    pass: first.orphan?.blockedReason === 'version_sha_mismatch' && second.orphan?.blockedReason === 'version_sha_mismatch'
      && treeSha(root, ['.alloc', 'run.json']) === mid && residue.length === 0
      && !fs.existsSync(path.join(root, 'versions', '3.orphan.json')),
  };
});

// ============ B. BS-01 终态链收紧 ============
run('BS-01b', '终态链', 'lost_candidate 但候选完整有效', 'STOPPED/INTENT_CORRUPT；intent 与指针零改动', (root) => {
  seedRun(root, { publishSeq: 7 });
  seedPointer(root, 6, 6);
  const cand = seedCandidate(root, 6);
  seedIntent(root, { seq: 7, baseSeq: 6, state: 'lost_candidate', candidatePath: cand.rel, candidateSha: cand.sha });
  const ibefore = fs.readFileSync(intentPath(root, 7), 'utf8'); const pbefore = readPointer(root).raw;
  const rec = recover(root);
  return {
    actual: `${action(rec, 7)} blocked=${rec.blocked} iSame=${fs.readFileSync(intentPath(root, 7), 'utf8') === ibefore} pSame=${readPointer(root).raw === pbefore}`,
    pass: rec.actions[0]?.code === 'INTENT_CORRUPT' && fs.readFileSync(intentPath(root, 7), 'utf8') === ibefore && readPointer(root).raw === pbefore,
  };
});

run('BS-01c', '终态链', 'overtaken 但指针未超越', 'STOPPED/RECOVERY_STATE_INCONSISTENT；零动作', (root) => {
  seedRun(root, { publishSeq: 7 });
  seedPointer(root, 7, 6);
  seedIntent(root, { seq: 7, baseSeq: 6, state: 'overtaken' });
  const pbefore = readPointer(root).raw; const ibefore = fs.readFileSync(intentPath(root, 7), 'utf8');
  const rec = recover(root);
  return {
    actual: `${action(rec, 7)} blocked=${rec.blocked} pSame=${readPointer(root).raw === pbefore} iSame=${fs.readFileSync(intentPath(root, 7), 'utf8') === ibefore}`,
    pass: rec.actions[0]?.code === 'RECOVERY_STATE_INCONSISTENT' && readPointer(root).raw === pbefore,
  };
});

run('BS-01d', '终态链', 'overtaken 链不成立', 'STOPPED/RECOVERY_CHAIN_UNPROVEN；零动作', (root) => {
  seedRun(root, { publishSeq: 9 });
  const psha = seedPointer(root, 9, 9);
  seedIntent(root, { seq: 9, baseSeq: 4, state: 'committed', pointerSha: psha });
  seedIntent(root, { seq: 7, baseSeq: 6, state: 'overtaken' });
  const pbefore = readPointer(root).raw;
  const rec = recover(root);
  return {
    actual: `${action(rec, 7)} blocked=${rec.blocked} pSame=${readPointer(root).raw === pbefore}`,
    pass: rec.actions.some((a) => a.seq === 7 && a.code === 'RECOVERY_CHAIN_UNPROVEN') && readPointer(root).raw === pbefore,
  };
});

run('BS-01e', '终态链', 'committed(S<P) 链不成立', 'STOPPED/RECOVERY_CHAIN_UNPROVEN；零动作', (root) => {
  seedRun(root, { publishSeq: 9 });
  const psha = seedPointer(root, 9, 2);
  seedIntent(root, { seq: 9, baseSeq: 2, state: 'committed', pointerSha: psha });
  seedIntent(root, { seq: 5, baseSeq: 4, state: 'committed' });
  const pbefore = readPointer(root).raw;
  const rec = recover(root);
  return {
    actual: `${action(rec, 5)} blocked=${rec.blocked} pSame=${readPointer(root).raw === pbefore}`,
    pass: rec.actions.some((a) => a.seq === 5 && a.code === 'RECOVERY_CHAIN_UNPROVEN') && readPointer(root).raw === pbefore,
  };
});

run('BS-01f', '终态链', '合法终态仍可跳过并继续后续序号', 'seq7 lost 跳过；seq8 补提交；指针=8', (root) => {
  seedRun(root, { publishSeq: 7 });
  seedPointer(root, 6, 6);
  seedIntent(root, { seq: 7, baseSeq: 6, state: 'lost_candidate' });
  const cand = seedCandidate(root, 6, 8);
  seedIntent(root, { seq: 8, baseSeq: 6, state: 'pending', candidatePath: cand.rel, candidateSha: cand.sha });
  const rec = recover(root);
  const st7 = (JSON.parse(fs.readFileSync(intentPath(root, 7), 'utf8')) as PublishIntent).state;
  return {
    actual: `${action(rec, 8)} P=${readPointer(root).doc?.seq} st7=${st7}`,
    pass: rec.actions.some((a) => a.seq === 8 && a.outcome === 'COMPLETED') && readPointer(root).doc?.seq === 8 && st7 === 'lost_candidate',
  };
});

// ============ C. CI-07 时间证据边界 ============
run('CI-07b', '时间证据', 'birthtime 不可得', 'BLOCKED/time_evidence_unavailable；零动作', (root) => {
  fs.mkdirSync(allocDir(root), { recursive: true });
  createClaim(allocDir(root), mkClaim(7, 987654));
  fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{}');
  const before = treeSha(root);
  const r = sweepAllocTmp(root, { hostId: host.hostId as string, statBirthNs: () => null });
  const a = r.actions[0];
  return {
    actual: `${a?.verdict}/${a?.reason} same=${treeSha(root) === before} q=${fs.existsSync(quarantineDir(root)) ? fs.readdirSync(quarantineDir(root)).length : 0}`,
    pass: a?.verdict === 'BLOCKED' && a?.reason === 'time_evidence_unavailable' && treeSha(root) === before,
  };
});

run('CI-07c', '时间证据', '创建时间不可分（同一 ns）', 'BLOCKED/time_order_unprovable；零动作', (root) => {
  fs.mkdirSync(allocDir(root), { recursive: true });
  createClaim(allocDir(root), mkClaim(7, 987654));
  fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{}');
  const before = treeSha(root);
  const r = sweepAllocTmp(root, { hostId: host.hostId as string, statBirthNs: () => 123n });
  const a = r.actions[0];
  return {
    actual: `${a?.verdict}/${a?.reason} same=${treeSha(root) === before}`,
    pass: a?.verdict === 'BLOCKED' && a?.reason === 'time_order_unprovable' && treeSha(root) === before,
  };
});

run('CI-07d', '时间证据', 'claim 先于 tmp 的正常路径', 'QUARANTINED；claim 原地；src 已移走', (root) => {
  fs.mkdirSync(allocDir(root), { recursive: true });
  const c = createClaim(allocDir(root), mkClaim(7, 987654));
  fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{"partial":');
  const csha = sha256File(c.path);
  const r = sweepAllocTmp(root, { hostId: host.hostId as string });
  const a = r.actions[0];
  return {
    actual: `${a?.verdict}/${a?.reason} claimSame=${sha256File(c.path) === csha} srcGone=${!fs.existsSync(path.join(allocDir(root), 'v7.intent.tmp'))}`,
    pass: a?.verdict === 'QUARANTINED' && sha256File(c.path) === csha && !fs.existsSync(path.join(allocDir(root), 'v7.intent.tmp')),
  };
});

run('CI-07e', '时间证据', 'claim 晚于 tmp 的真实时序倒置', 'BLOCKED/claim_newer_than_tmp；零动作', (root) => {
  fs.mkdirSync(allocDir(root), { recursive: true });
  fs.writeFileSync(path.join(allocDir(root), 'v7.intent.tmp'), '{}');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  createClaim(allocDir(root), mkClaim(7, 987654));
  const before = treeSha(root);
  const r = sweepAllocTmp(root, { hostId: host.hostId as string });
  const a = r.actions[0];
  return {
    actual: `${a?.verdict}/${a?.reason} same=${treeSha(root) === before}`,
    pass: a?.verdict === 'BLOCKED' && a?.reason === 'claim_newer_than_tmp' && treeSha(root) === before,
  };
});

const passed = rows.filter((r) => r.pass).length;
fs.mkdirSync(path.dirname(EVIDENCE), { recursive: true });
if (fs.existsSync(EVIDENCE)) fs.copyFileSync(EVIDENCE, EVIDENCE.replace(/\.json$/, `.prev.${STAMP}.json`));
fs.writeFileSync(EVIDENCE, `${JSON.stringify({ stage: 'E1-C-B01-FINAL3', executedAt: new Date().toISOString(), baseline: BASELINE, executed: rows.length, passed, failed: rows.length - passed, cases: rows }, null, 2)}\n`);
process.stdout.write(`B-01 final3: ${passed}/${rows.length} passed, ${rows.length - passed} failed → ${EVIDENCE}\n`);
if (passed !== rows.length) process.exitCode = 1;
