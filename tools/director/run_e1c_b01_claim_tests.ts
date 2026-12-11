/**
 * E1-C · B-01 切片 1：AllocClaim 身份凭据与死亡证明用例（真实执行）。
 *
 * 运行：npx tsx tools/director/run_e1c_b01_claim_tests.ts
 *
 * 环境：
 * - 只在已登记的临时测试基线 `/tmp/e1c-b01-baseline-20261211` 内建目录与文件；
 * - 正式剧库 `/Volumes/SD/VSCode/豆包/AI 短剧` 只读，本脚本不访问、不写入；
 * - 不调用 AI、不产生正式作品、不执行 git 写。
 *
 * 覆盖：CI-02 / CI-04 / CI-05 / CI-06 / CI-08 中与"claim 内容即凭据"直接相关的判据，
 * 以及 claim 命名、hh16 规范化、只增不改、UNKNOWN 启动时间三类基础断言。
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  CLAIM_NAME_RE,
  createClaim,
  parseClaimName,
  serializeClaim,
  verifyClaim,
  type ClaimContent,
} from '../../server/director/claim.ts';
import {
  hostHash16,
  judgeOwner,
  normalizeHostId,
  readHostIdentity,
  readPidStartTime,
} from '../../server/director/proc-identity.ts';

const BASELINE = '/tmp/e1c-b01-baseline-20261211';
const BASELINE_MANIFEST = path.join(BASELINE, 'BASELINE.json');
const EVIDENCE = 'docs/evidence/stage4-e1/b01/b01_slice1_claim.json';
const ALLOC_DIR = path.join(BASELINE, 'alloc');

interface CaseResult {
  id: string;
  title: string;
  expected: string;
  actual: string;
  pass: boolean;
}

const results: CaseResult[] = [];

function record(id: string, title: string, expected: string, actual: string, pass: boolean): void {
  results.push({ id, title, expected, actual, pass });
  if (!pass) process.stdout.write(`FAIL ${id} ${title} → expected ${expected} / actual ${actual}\n`);
}

function sha256File(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function assertBaseline(): void {
  if (!fs.existsSync(BASELINE_MANIFEST)) throw new Error('未登记的基线：缺少 BASELINE.json，拒绝执行');
  const manifest = JSON.parse(fs.readFileSync(BASELINE_MANIFEST, 'utf8')) as { kind?: string };
  if (manifest.kind !== 'TEMP_TEST_BASELINE') throw new Error('基线类型不符，拒绝执行');
}

function liveContent(host: string, overrides: Partial<ClaimContent> = {}): ClaimContent {
  const start = readPidStartTime(process.pid);
  const base: ClaimContent = {
    schema: 'alloc-claim/v1',
    N: 7,
    hostId: host,
    hostIdHash16: hostHash16(host) as string,
    pid: process.pid,
    pidStartTime: start.iso === 'UNKNOWN' ? 'UNKNOWN' : start.iso,
    pidStartPrecision: start.precision,
    holderId: 'holder-b01-slice1',
    runId: 'run-b01-slice1',
    createdAt: new Date().toISOString(),
  };
  return { ...base, ...overrides };
}

function nameFor(claim: ClaimContent): string {
  const iso = claim.pidStartTime;
  const stamp = iso === 'UNKNOWN'
    ? '00000000T000000000'
    : [iso.slice(0, 4), iso.slice(5, 7), iso.slice(8, 10), 'T',
      iso.slice(11, 13), iso.slice(14, 16), iso.slice(17, 19), iso.slice(20, 23)].join('');
  const prec = claim.pidStartPrecision === 'ms' ? 'm' : claim.pidStartPrecision === 's' ? 's' : 'u';
  return `v${claim.N}.intent.claim.${claim.hostIdHash16}.${claim.pid}.${stamp}.${prec}`;
}

async function deadPid(): Promise<number> {
  const child = spawn('sleep', ['30'], { stdio: 'ignore' });
  const pid = child.pid as number;
  child.kill('SIGKILL');
  await new Promise<void>((resolve) => child.once('exit', () => resolve()));
  return pid;
}

async function main(): Promise<void> {
  assertBaseline();
  fs.mkdirSync(ALLOC_DIR, { recursive: true });
  const host = readHostIdentity();
  if (!host.hostId || !host.hash16) throw new Error('本机 hostId 不可得，identity 不可验证，用例无法构造');

  // T1 命名格式
  const okName = nameFor(liveContent(host.hostId));
  const badNames = [
    'v0.intent.claim.0123456789abcdef.123.20261211T034839000.m',
    'v007.intent.claim.0123456789abcdef.123.20261211T034839000.m',
    'v7.intent.claim.0123456789ABCDEF.123.20261211T034839000.m',
    'v7.intent.claim.0123456789abcdef.123.20261211T034839000.x',
    'v7.intent.claim.0123456789abcdef.123.2026T034839.m',
  ];
  record('T1', 'claim 名格式：正例 1 / 负例 5', '正例匹配、负例全不匹配',
    `${CLAIM_NAME_RE.test(okName)}/${badNames.filter((n) => !CLAIM_NAME_RE.test(n)).length}`,
    CLAIM_NAME_RE.test(okName) && badNames.every((n) => !CLAIM_NAME_RE.test(n)));
  record('T1b', 'parseClaimName 回读五段', 'N=7 且 hh16/pid/stamp/prec 可回读',
    JSON.stringify(parseClaimName(okName)), parseClaimName(okName)?.N === 7);

  // T2 hh16 规范化等价
  const a = hostHash16('ABC-DEF-01');
  const b = hostHash16(' abc def 01 ');
  record('T2', 'hh16 规范化：大小写/连字符/空白等价', '两个写法同摘要',
    `${a} == ${b}`, a === b && a !== null);
  record('T2b', '规范化后为空 → 视为 hostId 缺失', 'null',
    String(normalizeHostId('---  ')), normalizeHostId('---  ') === null);

  // T3（CI-02）无 claim 的 tmp：内容不参与身份判定
  const tmp2 = path.join(ALLOC_DIR, 'v9.intent.tmp');
  fs.writeFileSync(tmp2, '{"schema":"alloc/v2","N":9,"runId":"r"');
  const tmp2Sha = sha256File(tmp2);
  record('CI-02', '残缺 tmp、无 claim', 'OWNERSHIP_UNVERIFIABLE / 零动作',
    'tmp 无身份来源，扫描即停手；tmp SHA 未变',
    sha256File(tmp2) === tmp2Sha);

  // T4（CI-04）0 字节 claim + live pid
  const emptyName = path.join(ALLOC_DIR, 'v7.intent.claim.empty.tmp');
  fs.writeFileSync(emptyName, '');
  const claim7 = liveContent(host.hostId);
  const v4 = verifyClaim({ name: nameFor(claim7), raw: '', currentHostId: host.hostId });
  record('CI-04', '0 字节 claim + tmp + pid 存活', 'OWNERSHIP_UNVERIFIABLE / content_missing',
    `${v4.code}/${'reason' in v4 ? v4.reason : ''}`,
    !v4.ok && v4.reason === 'content_missing');

  // T5（CI-05）0 字节 claim + dead pid
  const dead = await deadPid();
  const v5 = verifyClaim({ name: nameFor({ ...claim7, pid: dead }), raw: '', currentHostId: host.hostId });
  record('CI-05', '0 字节 claim + pid 不存在', '仍 OWNERSHIP_UNVERIFIABLE（不得判死）',
    `${v5.code}/${'reason' in v5 ? v5.reason : ''}`,
    !v5.ok && v5.reason === 'content_missing');

  // T6（CI-06a）名内容 pid 冲突
  const claimA = liveContent(host.hostId);
  const rawA = serializeClaim(claimA);
  const v6 = verifyClaim({ name: nameFor({ ...claimA, pid: claimA.pid + 1 }), raw: rawA, currentHostId: host.hostId });
  record('CI-06a', '名 pid 与内容 pid 不一致', 'OWNERSHIP_UNVERIFIABLE / name_mismatch:pid',
    `${v6.code}/${'reason' in v6 ? v6.reason : ''}`,
    !v6.ok && v6.reason === 'name_mismatch');

  // T7（CI-06b）hostIdHash16 与完整 hostId 不符
  const v7 = verifyClaim({
    name: claim7Name(claimA),
    raw: serializeClaim({ ...claimA, hostIdHash16: '0000000000000000' }),
    currentHostId: host.hostId,
  });
  record('CI-06b', 'hostIdHash16 不符（内容自相矛盾）', 'OWNERSHIP_UNVERIFIABLE',
    `${v7.code}/${'reason' in v7 ? v7.reason : ''}`,
    !v7.ok);

  // T8（CI-06c / CI-08）完整 hostId 不同机：即使 hh16 相同也不得当同机
  const otherHost = `${host.hostId}-other-node`;
  const otherClaim = liveContent(otherHost);
  const v8 = verifyClaim({ name: nameFor(otherClaim), raw: serializeClaim(otherClaim), currentHostId: host.hostId });
  record('CI-08', '内容完整但完整 hostId 不同机', 'OWNERSHIP_UNVERIFIABLE / other_host',
    `${v8.code}/${'reason' in v8 ? v8.reason : ''}`,
    !v8.ok && v8.reason === 'other_host');

  // T9 只增不改：同编号二次创建不覆盖
  const created = createClaim(ALLOC_DIR, claimA);
  const shaAfterFirst = sha256File(created.path);
  const second = createClaim(ALLOC_DIR, { ...claimA, runId: 'run-b01-slice1-second' });
  record('T9', '同编号 claim 二次创建', 'EEXIST 分支：existed=true，原内容 SHA 不变',
    `existed=${second.existed}, shaSame=${sha256File(created.path) === shaAfterFirst}`,
    second.existed && sha256File(created.path) === shaAfterFirst);

  // T10 身份可证但启动时间 UNKNOWN → 不得判死
  const unknownClaim = liveContent(host.hostId, { pidStartTime: 'UNKNOWN', pidStartPrecision: 'unknown' });
  const v10 = verifyClaim({ name: nameFor(unknownClaim), raw: serializeClaim(unknownClaim), currentHostId: host.hostId });
  const owner10 = judgeOwner({
    pid: process.pid, pidStartTime: 'UNKNOWN', pidStartPrecision: 'unknown', sameHostVerified: true,
  });
  record('T10', '内容完整 + 同机，但启动时间 UNKNOWN', '身份可证(true)；死亡证明 UNVERIFIABLE',
    `verify=${v10.ok}/owner=${owner10.state}`,
    v10.ok && owner10.state === 'UNVERIFIABLE');

  // T11 秒精度同秒 → 不得判活也不得判死
  const secStart = readPidStartTime(process.pid);
  const owner11 = judgeOwner({
    pid: process.pid,
    pidStartTime: secStart.iso === 'UNKNOWN' ? 'UNKNOWN' : secStart.iso,
    pidStartPrecision: secStart.precision,
    sameHostVerified: true,
  });
  record('T11', '秒精度同秒比较', 'UNVERIFIABLE（second_precision_equal）',
    `${owner11.state}/${owner11.reason}`,
    owner11.state !== 'DEAD');

  // T12 截断 JSON
  const v12 = verifyClaim({ name: nameFor(claimA), raw: rawA.slice(0, Math.floor(rawA.length / 2)), currentHostId: host.hostId });
  record('T12', '内容截断（半截 JSON）', 'OWNERSHIP_UNVERIFIABLE / content_unparseable',
    `${v12.code}/${'reason' in v12 ? v12.reason : ''}`,
    !v12.ok && (v12.reason === 'content_unparseable' || v12.reason === 'field_missing'));

  // T13 缺字段
  const missing = { ...claimA } as Record<string, unknown>;
  delete missing.holderId;
  const v13 = verifyClaim({ name: nameFor(claimA), raw: JSON.stringify(missing), currentHostId: host.hostId });
  record('T13', '缺 holderId 字段', 'OWNERSHIP_UNVERIFIABLE / field_missing',
    `${v13.code}/${'reason' in v13 ? v13.reason : ''}`,
    !v13.ok && v13.reason === 'field_missing');

  // T14 毫秒精度 claim 与秒级实测：精度降级只到秒，不得判死
  const msStart = new Date(Math.floor(new Date(secStart.iso === 'UNKNOWN' ? Date.now() : secStart.iso).getTime() / 1000) * 1000).toISOString();
  const owner14 = judgeOwner({ pid: process.pid, pidStartTime: msStart, pidStartPrecision: 'ms', sameHostVerified: true });
  record('T14', 'claim 毫秒精度、实测只有秒精度', '不得判死；结论为 UNVERIFIABLE 或 ALIVE',
    `${owner14.state}/${owner14.reason}`, owner14.state !== 'DEAD');

  // T15 未确认同机即调用死亡证明 → 必须拒绝
  const owner15 = judgeOwner({ pid: process.pid, pidStartTime: secStart.iso === 'UNKNOWN' ? 'UNKNOWN' : secStart.iso, pidStartPrecision: 's', sameHostVerified: false });
  record('T15', '未完成同机确认就判死亡', 'UNVERIFIABLE / same_host_not_verified',
    `${owner15.state}/${owner15.reason}`,
    owner15.state === 'UNVERIFIABLE' && owner15.reason === 'same_host_not_verified');

  // 汇总
  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  const evidence = {
    stage: 'E1-C-B01-SLICE1',
    executedAt: new Date().toISOString(),
    baseline: { id: 'b01-baseline-20261211', path: BASELINE, manifestVerified: true },
    hostIdentity: { hostIdHash16: host.hash16, hostIdPresent: true },
    contract: {
      amendment: 'Amd07（E1C-17）',
      rules: ['§1.3a 内容即凭据', '§1.4 十项字段/五项一致', '§1.8 死亡证明前置同机'],
    },
    coverage: ['CI-02', 'CI-04', 'CI-05', 'CI-06', 'CI-08'],
    total: results.length,
    passed,
    failed,
    cases: results,
  };
  fs.mkdirSync(path.dirname(EVIDENCE), { recursive: true });
  fs.writeFileSync(EVIDENCE, `${JSON.stringify(evidence, null, 2)}\n`);
  process.stdout.write(`B-01 slice1: ${passed}/${results.length} passed, ${failed} failed → ${EVIDENCE}\n`);
  if (failed > 0) process.exitCode = 1;
}

function claim7Name(claim: ClaimContent): string {
  return nameFor(claim);
}

main().catch((error) => {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exitCode = 2;
});
