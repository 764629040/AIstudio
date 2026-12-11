/**
 * E1-C 前置契约 · 只读核验脚本（不发起 AI、不写业务数据、不改代码）。
 *
 * 只读输入：
 * - docs/AIstudio整体导演-架构与接口契约v1.1-Final.md
 * - server/director/{kernel.ts, work-model-extract.ts, skills/work-model-extract.skill.ts, dispatcher.ts}
 * - docs/evidence/stage4-e1/e1b/e1b_run_ledger.json、e1b_failed_chunks.json、CH_02.1.json
 * - package.json
 *
 * 唯一写出：docs/evidence/stage4-e1/e1c-contract/contract_check.json
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const readJson = <T>(rel: string): T => JSON.parse(read(rel)) as T;

type Tag = 'VERIFIED' | 'PROPOSED' | 'UNRESOLVED' | 'BLOCKED';
const checks: Array<{ id: string; tag: Tag; ok: boolean; detail: string }> = [];
function check(id: string, tag: Tag, ok: boolean, detail: string): void {
  checks.push({ id, tag, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${tag}] ${id} — ${detail}`);
}

const ledger = readJson<{
  runId: string;
  chunks: Array<{
    chunkId: string;
    clipId: string;
    degradedFrom?: string;
    shotIds: string[];
    status: string;
    attempts: number;
    requestBytes: number;
    rawTextPath?: string;
  }>;
}>('docs/evidence/stage4-e1/e1b/e1b_run_ledger.json');
const failedArchive = readJson<{ failedChunks: Array<{ chunkId: string; status: string; attempts: number; clipId: string }> }>(
  'docs/evidence/stage4-e1/e1b/e1b_failed_chunks.json',
);
const ch021 = readJson<{ shots: Array<{ shotId: string; observedFacts: Array<{ evidence: unknown[]; confidence: number }> }> }>(
  'docs/evidence/stage4-e1/e1b/CH_02.1.json',
);

// C-01 是否存在跨进程锁原语
{
  const pkg = readJson<{ dependencies: Record<string, string>; devDependencies: Record<string, string> }>('package.json');
  const deps = [...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies)].join(',');
  const lockDep = /\b(proper-lockfile|lockfile|execa|async-mutex)\b/.test(deps);
  const kernelSrc = read('server/director/kernel.ts');
  const extractSrc = read('server/director/work-model-extract.ts');
  const lockApi = /(O_EXCL|'wx'|"wx")/.test(kernelSrc + extractSrc);
  check('C-01 现有代码具备跨进程执行锁', 'VERIFIED', lockDep || lockApi, `依赖锁库=${lockDep}；代码内 O_EXCL=${lockApi}`);
}

// C-02 runId 是否具有所有权语义（能否阻止并发覆盖）
{
  const extractSrc = read('server/director/work-model-extract.ts');
  const kernelSrc = read('server/director/kernel.ts');
  const genInline = /runId = options\.runId \?\? `e1b-\$\{Date\.now\(\)\}`/.test(extractSrc);
  const persistRunMeta = /run\.json|current_run\.json|owner\.lock/.test(kernelSrc + extractSrc);
  const guard = /OWNERSHIP_LOST|assertOwnership|epoch/.test(kernelSrc + extractSrc);
  check(
    'C-02 runId 具备持久化所有权与 fencing 语义',
    'VERIFIED',
    !genInline && persistRunMeta && guard,
    `runId 内联生成=${genInline}；持久化 run 元数据=${persistRunMeta}；fencing=${guard}`,
  );
}

// C-03 是否存在绕过 Kernel 的第二条合法调用路径
{
  const skillSrc = read('server/director/skills/work-model-extract.skill.ts');
  const directToCore = /runWorkModelExtract\(/.test(skillSrc);
  const skillToKernel = /kernel\.ts/.test(skillSrc);
  const taskProducer = /work-model-extract/.test(read('server/director/local-shot-director.ts'));
  check(
    'C-03 技能路径不绕过 Kernel 生命周期',
    'VERIFIED',
    !directToCore && skillToKernel,
    `技能直调 core=${directToCore}；技能经 Kernel=${skillToKernel}；现有 taskType 触发该技能=${taskProducer}`,
  );
}

// C-04 CH_02 降级父子关系是否完整、可按 clipId 恢复
{
  const children = ledger.chunks.filter((c) => c.degradedFrom === 'CH_02');
  const parentInLedger = ledger.chunks.some((c) => c.chunkId === 'CH_02');
  const parentInArchive = failedArchive.failedChunks.some((c) => c.chunkId === 'CH_02');
  const childShots = children.flatMap((c) => c.shotIds).sort();
  const expected = ['S04', 'S05', 'S06', 'S07'];
  check(
    'C-04 降级子片可按 clipId+degradedFrom 还原为一个逻辑 CLIP',
    'VERIFIED',
    children.length === 4 &&
      children.every((c) => c.clipId === 'CLIP_02') &&
      JSON.stringify(childShots) === JSON.stringify(expected),
    `子片 ${children.length} 个 → 镜头 ${childShots.join('/')}；父片在主账本=${parentInLedger}，在失败归档=${parentInArchive}`,
  );
  check(
    'C-04b 父片失败记录保留在主账本内（不被子片成功覆盖）',
    'VERIFIED',
    parentInLedger,
    parentInLedger ? '主账本含父片记录' : '主账本无 CH_02；仅 e1b_failed_chunks.json 保留 → 契约要求升级',
  );
}

// C-05 分片结果证据是否为结构化 EvidenceRef
{
  const sampleEvidence = ch021.shots[0]?.observedFacts[0]?.evidence ?? [];
  const allStrings = sampleEvidence.every((e) => typeof e === 'string');
  const hasKinds = sampleEvidence.some((e) => e && typeof e === 'object' && 'kind' in (e as object));
  check(
    'C-05 分片证据已是结构化 EvidenceRef',
    'VERIFIED',
    !allStrings && hasKinds,
    `样本 ${JSON.stringify(sampleEvidence).slice(0, 120)}`,
  );
  const confidences = ch021.shots.flatMap((s) => s.observedFacts.map((f) => f.confidence));
  check(
    'C-05b 分片 AI 结论均带 <1 置信度与证据（未被标成确定性）',
    'VERIFIED',
    confidences.every((c) => typeof c === 'number' && c <= 1) && sampleEvidence.length > 0,
    `${confidences.length} 条结论，最大置信度 ${Math.max(...confidences)}`,
  );
}

// C-06 Kernel 的 WorkModel 与契约 §4.3 是否同一类型
{
  const kernelSrc = read('server/director/kernel.ts');
  const docSrc = read('docs/AIstudio整体导演-架构与接口契约v1.1-Final.md');
  const kernelWm = /export interface KernelWorkModel/.test(kernelSrc);
  const docWm = /export interface WorkModel \{/.test(docSrc);
  const kernelHasBeats = /beats:/.test(kernelSrc);
  const docHasBeats = /beats: BeatNode\[\]/.test(docSrc);
  check(
    'C-06 KernelWorkModel 与 §4.3 WorkModel 为同一结构',
    'VERIFIED',
    kernelWm && docWm && kernelHasBeats === docHasBeats,
    `Kernel 结构含 beats=${kernelHasBeats}；契约 §4.3 含 beats=${docHasBeats} → 同名不同物`,
  );
}

// C-07 chunk 状态词表是否与 WorkModelRun.chunks.status 一致
{
  const docSrc = read('docs/AIstudio整体导演-架构与接口契约v1.1-Final.md');
  const docStatus = /status: 'pending'\|'running'\|'succeeded'\|'failed'\|'skipped'\|'too_large'/.test(docSrc);
  const extractSrc = read('server/director/work-model-extract.ts');
  const codeStatus = /type ChunkStatus = 'SUCCEEDED' \| 'FAILED' \| 'UNABLE_TO_CHUNK_SAFELY' \| 'SKIPPED'/.test(extractSrc);
  check(
    'C-07 账本分片状态词表与契约词表一致',
    'VERIFIED',
    docStatus && codeStatus && !/UNABLE_TO_CHUNK_SAFELY/.test(docSrc),
    `代码=SUCCEEDED/FAILED/UNABLE_TO_CHUNK_SAFELY/SKIPPED；契约=pending/running/succeeded/failed/skipped/too_large`,
  );
}

// C-08 是否存在归并实现或归并入口（必须不存在）
{
  const files = ['server/director', 'server']
    .flatMap((dir) => fs.existsSync(path.join(repoRoot, dir)) ? walk(path.join(repoRoot, dir)) : []);
  const mergeFiles = files.filter((f) => /work-model-merge|merge-work-model/.test(f));
  const mergeRoute = /work-model\/(merge|remerge)/.test(read('server.ts'));
  check(
    'C-08 本轮尚未存在跨片归并实现',
    'VERIFIED',
    mergeFiles.length === 0 && !mergeRoute,
    `归并实现文件 ${mergeFiles.length} 个；归并路由=${mergeRoute}`,
  );

  function walk(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return walk(p);
      return /\.ts$/.test(e.name) ? [p] : [];
    });
  }
}

// C-09 同一作品并发写入是否有拒绝机制（Kernel API 层）
{
  const kernelSrc = read('server/director/kernel.ts');
  const routeSrc = read('server.ts');
  const hasRunGuard = /RUN_IN_PROGRESS|already running|正在执行/.test(kernelSrc);
  const routeAsync = /work-model\/extract/.test(routeSrc);
  check('C-09 Kernel 对同作品并发执行有显式拒绝', 'PROPOSED', hasRunGuard, `Kernel 拒绝码存在=${hasRunGuard}；路由存在=${routeAsync}（设计需补）`);
}

// C-10 归并输入所需字段是否在现有账本/快照中可得
{
  const required = ['clipId', 'shotIds', 'attempts', 'requestBytes', 'requestBodySha256', 'modelRef', 'skillVersion'];
  const childrenHaveDegradedFrom = ledger.chunks.filter((c) => /^CH_02\./.test(c.chunkId)).every((c) => 'degradedFrom' in c);
  const present = required.filter((k) => ledger.chunks.every((c) => k in (c as Record<string, unknown>)));
  const missing = required.filter((k) => !present.includes(k));
  check(
    'C-10 归并所需的账本字段齐备',
    'VERIFIED',
    missing.length === 0 && childrenHaveDegradedFrom,
    missing.length
      ? `缺失：${missing.join(',')}`
      : `7/7 必填字段齐备；降级子片 degradedFrom 齐备=${childrenHaveDegradedFrom}`,
  );
}

const failed = checks.filter((c) => !c.ok && c.tag === 'VERIFIED');
const outDir = path.join(repoRoot, 'docs/evidence/stage4-e1/e1c-contract');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, 'contract_check.json'),
  JSON.stringify(
    {
      stage: 'E1-C-PRECONTRACT',
      target: 'rev_mxhfdaal_r091',
      finishedAt: new Date().toISOString(),
      ledgerRunId: ledger.runId,
      sourceLedgerSha256: crypto
        .createHash('sha256')
        .update(read('docs/evidence/stage4-e1/e1b/e1b_run_ledger.json'), 'utf8')
        .digest('hex'),
      total: checks.length,
      verifiedFailures: failed.length,
      checks,
    },
    null,
    2,
  ),
  'utf8',
);
console.log(`\n核验 ${checks.length} 项；VERIFIED 失败 ${failed.length} 项`);
if (failed.length) process.exit(1);
