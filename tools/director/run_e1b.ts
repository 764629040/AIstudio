/**
 * 整体导演 · E1-B 验收驱动。
 *
 * 两段：
 *  A. 离线自证（不花模型额度）：预算判据、超预算不调用、按镜头再分片、拆不动报错、
 *     输出归一化校验、可重试判定、断点恢复。
 *  B. 真实分片调用：对现存同源副本逐片真实调用网关，落逐片审计账本。
 *
 * 运行：npm run test:e1b
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  prepareStudioTextRequest,
  sendPreparedStudioTextRequest,
  utf8Bytes,
} from '../../server/ai-channel.ts';
import {
  E1B_BUDGET_BYTES,
  E1B_SKILL_VERSION,
  buildChunkPlan,
  isRetryable,
  normalizeChunkExtraction,
  prepareChunkRequest,
  readLedger,
  runWorkModelExtract,
  splitChunkByShots,
  type ExtractChunk,
} from '../../server/director/work-model-extract.ts';
import type { E1ADeterministicBase } from '../../server/director/work-model-deterministic.ts';
import { buildWorkContext, extractWorkModel } from '../../server/director/kernel.ts';

const ACTIVE_ROOT = '/Volumes/SD/VSCode/豆包/AI 短剧';
const ITEM_ID = 'rev_mxhfdaal_r091';
const BASE_PATH = path.resolve('docs/evidence/stage4-e1/e1a_deterministic_base.json');
const OUT_DIR = path.resolve('docs/evidence/stage4-e1/e1b');

const checks: Array<[string, boolean, string]> = [];
function check(name: string, ok: boolean, detail = ''): void {
  checks.push([name, ok, detail]);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const base = JSON.parse(fs.readFileSync(BASE_PATH, 'utf8')) as E1ADeterministicBase;
const plan = buildChunkPlan(base);

/** 从 prompt 里取回分片事实 JSON，供 mock 通道按 shotIds 回包。 */
function parseChunkFromPrompt(prompt: string): ExtractChunk | null {
  const m = prompt.match(/分片事实 JSON：\n([\s\S]*?)\n请只针对上述分片输出理解 JSON。/);
  if (!m) return null;
  const payload = JSON.parse(m[1]) as { clipId: string; shots: { shotId: string }[] };
  return {
    chunkId: 'mock',
    clipId: payload.clipId,
    shotIds: payload.shots.map((s) => s.shotId),
    shotIndexes: [],
    payload,
  };
}

function mockInvoke(counter: { calls: number }) {
  return async (prepared: { body: string | null; bodyBytes: number }) => {
    counter.calls += 1;
    const body = JSON.parse(prepared.body as string) as { messages: { role: string; content: string }[] };
    const prompt = body.messages[1].content;
    const chunk = parseChunkFromPrompt(prompt);
    const shots = (chunk?.shotIds ?? []).map((id) => ({
      shotId: id,
      observedFacts: [{ claim: '画面中人物站立不动', evidence: `shot ${id} 画面中心人物姿态` }],
      characters: [{ name: '男性主角', appearance: '短发、深色外套', confidence: 0.7, evidence: `shot ${id} 人物外形` }],
      scene: { location: '户外街口', timeOfDay: '黄昏', keyProps: [{ prop: '旧背包', confidence: 0.6, evidence: `shot ${id} 肩部轮廓` }] },
      actions: ['站立', '回头'],
      emotionalBeat: '压抑',
      confidence: 0.7,
    }));
    return {
      text: JSON.stringify({ shots, continuity: [], openQuestions: [], warnings: [] }),
      engine: 'mock-channel (hy4flash-free)',
    };
  };
}

function syntheticChunk(shotCount: number, perShotPad: number, sharedPad = 0): ExtractChunk {
  const shots = Array.from({ length: shotCount }, (_, i) => ({
    shotId: `S${String(i + 1).padStart(2, '0')}`,
    shotIndex: i + 1,
    pad: '填'.repeat(perShotPad),
  }));
  return {
    chunkId: 'CH_SYN',
    clipId: 'CLIP_SYN',
    shotIndexes: shots.map((s) => s.shotIndex),
    shotIds: shots.map((s) => s.shotId),
    payload: { clipId: 'CLIP_SYN', note: '说'.repeat(sharedPad), shots },
  };
}

async function main(): Promise<void> {
  // ---------- B-01 预算判据 = 实际 body 字节 ----------
  {
    const prepared = prepareChunkRequest(ACTIVE_ROOT, plan[0]);
    const rebuilt = prepareStudioTextRequest({
      activeRoot: ACTIVE_ROOT,
      systemInstruction: prepared.systemInstruction,
      prompt: prepared.prompt,
      jsonMode: true,
    });
    const sumOk = prepared.breakdown.system + prepared.breakdown.user + prepared.breakdown.model + prepared.breakdown.framing === prepared.breakdown.total;
    const contains = !!prepared.body && /"model"|"stream":false|"role":"system"|"role":"user"/.test(prepared.body);
    check(
      'B-01 预算判据 = 实际 HTTP body 的 UTF-8 字节',
      prepared.bodyBytes === utf8Bytes(prepared.body as string) &&
        prepared.bodyBytes === rebuilt.bodyBytes &&
        prepared.bodySha256 === crypto.createHash('sha256').update(rebuilt.body as string, 'utf8').digest('hex') &&
        sumOk &&
        contains,
      `${prepared.chunk.chunkId} ${prepared.bodyBytes} 字节；字段系统 ${prepared.breakdown.system}/用户 ${prepared.breakdown.user}/模型 ${prepared.breakdown.model}/框架 ${prepared.breakdown.framing}`,
    );
  }

  // ---------- B-02 超预算不调用 + 按镜头再分片 ----------
  {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e1b-split-'));
    const counter = { calls: 0 };
    const big = syntheticChunk(3, 1400); // 共享字段不大，每镜 1200 字 → 整片超预算，单镜不超
    const prepared = prepareChunkRequest(ACTIVE_ROOT, big);
    check('B-02 合成分片确实超预算', prepared.overBudget && prepared.bodyBytes > E1B_BUDGET_BYTES, `${prepared.bodyBytes} 字节`);
    const subs = splitChunkByShots(big);
    const subAllFit = subs.length === 3 && subs.every((c) => !prepareChunkRequest(ACTIVE_ROOT, c).overBudget);
    check('B-02b 按完整镜头边界拆分后每片都在预算内', subAllFit, `${subs.length} 片`);

    const ledger = await runWorkModelExtract({
      activeRoot: ACTIVE_ROOT,
      itemId: ITEM_ID,
      base,
      outDir,
      invoke: mockInvoke(counter),
      chunkSource: [big],
    });
    const callsMatchSubs = counter.calls === 3;
    const noOversizeCall = ledger.chunks.every((c) => c.requestBytes <= E1B_BUDGET_BYTES || c.status !== 'SUCCEEDED');
    check(
      'B-02c 超预算的那一片本身不发起调用，只调用拆出的子片',
      callsMatchSubs && noOversizeCall && ledger.chunks.length === 3,
      `调用 ${counter.calls} 次，账本 ${ledger.chunks.length} 条`,
    );
  }

  // ---------- B-03 单镜头边界仍超 → UNABLE_TO_CHUNK_SAFELY ----------
  {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e1b-unable-'));
    const counter = { calls: 0 };
    const huge = syntheticChunk(3, 100, 20000); // 共享字段 20000 字 → 拆到单镜仍超
    const ledger = await runWorkModelExtract({
      activeRoot: ACTIVE_ROOT,
      itemId: ITEM_ID,
      base,
      outDir,
      invoke: mockInvoke(counter),
      chunkSource: [huge],
    });
    check(
      'B-03 拆不动时返回 UNABLE_TO_CHUNK_SAFELY 且零调用',
      counter.calls === 0 &&
        ledger.chunks.length === 3 &&
        ledger.chunks.every((c) => c.status === 'UNABLE_TO_CHUNK_SAFELY') &&
        ledger.chunks.every((c) => (c.error ?? '').includes('UNABLE_TO_CHUNK_SAFELY')),
      `${ledger.chunks.length} 条，最大请求 ${Math.max(...ledger.chunks.map((c) => c.requestBytes))} 字节`,
    );
  }

  // ---------- B-04 输出归一化：非法 shotId / 缺证据 ----------
  {
    const chunk = syntheticChunk(2, 0);
    const bad = normalizeChunkExtraction(
      {
        shots: [
          { shotId: 'S09', observedFacts: [{ claim: '人物走出画面', evidence: ['shot S09 画面右侧'] }], confidence: 0.8 },
          { shotId: 'S01', observedFacts: [{ claim: '人物站在门口' }], characters: [{ name: '主角' }], scene: { keyProps: [{ prop: '伞' }] }, confidence: 1.2 },
        ],
        openQuestions: [{ question: '门口的人是否为同一人', why: '两镜衣着色差' }],
      },
      chunk,
    );
    const hasForeign = bad.validation.issues.some((i) => i.includes('非法 shotId'));
    const hasNoEvidence = bad.validation.issues.filter((i) => i.includes('缺证据')).length >= 3;
    const confClamped = bad.output.shots[0].confidence <= 1;
    check(
      'B-04 非法 shotId 与无证据结论被确定性拦下',
      !bad.validation.ok && hasForeign && hasNoEvidence && confClamped,
      `${bad.validation.issues.length} 条问题：${bad.validation.issues[0]}`,
    );
  }

  // ---------- B-05 可重试判定 ----------
  {
    const cases: [string, boolean][] = [
      ['调试网关 HTTP 503', true],
      ['GEMINI_CALL_TIMEOUT 超过 185s 未响应', true],
      ["'utf-8' codec can't decode byte 0xe? in position 65535", true],
      ['调试网关 HTTP 400：model not found', false],
      ['模型输出不是可解析 JSON', false],
    ];
    const ok = cases.every(([msg, want]) => isRetryable(new Error(msg)) === want);
    check('B-05 只有超时/5xx/解码错误可重试', ok, '5 例判定一致');
  }

  // ---------- B-06 断点恢复与增量补片 ----------
  {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e1b-resume-'));
    const c1 = { calls: 0 };
    const first = await runWorkModelExtract({
      activeRoot: ACTIVE_ROOT,
      itemId: ITEM_ID,
      base,
      outDir,
      invoke: mockInvoke(c1),
    });
    const c2 = { calls: 0 };
    const second = await runWorkModelExtract({
      activeRoot: ACTIVE_ROOT,
      itemId: ITEM_ID,
      base,
      outDir,
      resume: true,
      invoke: mockInvoke(c2),
    });
    check(
      'B-06 断点恢复不重复调用已成功分片',
      first.chunks.filter((c) => c.status === 'SUCCEEDED').length === plan.length &&
        c2.calls === 0 &&
        second.chunks.every((c) => c.resumed === true),
      `首轮 ${c1.calls} 次调用；续跑 ${c2.calls} 次`,
    );
  }

  // ---------- B-07 整片 L2：只测字节，绝不截断后强行调用 ----------
  {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e1b-whole-'));
    const counter = { calls: 0 };
    const ledgerReal = await runWorkModelExtract({
      activeRoot: ACTIVE_ROOT,
      itemId: ITEM_ID,
      base,
      outDir,
      invoke: mockInvoke(counter),
    });
    const wf = ledgerReal.wholeFilmL2;
    check(
      'B-07 真实作品整片 L2 请求只测字节、未调用',
      !!wf && wf.status === 'measured' && wf.requestBytes <= E1B_BUDGET_BYTES && counter.calls === plan.length,
      wf ? `整片请求 ${wf.requestBytes} 字节（预算 ${E1B_BUDGET_BYTES}），分片调用 ${counter.calls} 次` : '无记录',
    );

    const fatBase = {
      ...base,
      clips: base.clips.map((c) => ({
        ...c,
        prompts: { ...c.prompts, videoPrompt: `${c.prompts.videoPrompt}${'填'.repeat(3000)}` },
      })),
    } as typeof base;
    const outDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'e1b-whole-fat-'));
    const counter2 = { calls: 0 };
    const ledgerFat = await runWorkModelExtract({
      activeRoot: ACTIVE_ROOT,
      itemId: ITEM_ID,
      base: fatBase,
      outDir: outDir2,
      invoke: mockInvoke(counter2),
    });
    check(
      'B-07b 整片超预算时记 skipped(too_large)，不截断不调用',
      !!ledgerFat.wholeFilmL2 &&
        ledgerFat.wholeFilmL2.status === 'skipped(too_large)' &&
        ledgerFat.wholeFilmL2.requestBytes > E1B_BUDGET_BYTES,
      ledgerFat.wholeFilmL2 ? `${ledgerFat.wholeFilmL2.requestBytes} 字节` : '无记录',
    );
  }

  // ---------- B-08 真实分片调用 ----------
  {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const startedAt = Date.now();
    const reuse = process.env.E1B_REUSE === '1';
    const ctx = buildWorkContext({
      mode: 'reverse',
      activeRoot: ACTIVE_ROOT,
      subject: { kind: 'reverseItem', id: ITEM_ID },
    });
    // 生产路径：工具脚本不再直接调用核心，统一经 DirectorKernel
    const ledger = reuse
      ? (readLedger(OUT_DIR) as NonNullable<ReturnType<typeof readLedger>>)
      : (
          await extractWorkModel(ctx, {
            outDir: OUT_DIR,
            resume: false,
            log: (l) => console.log(`  · ${l}`),
          })
        ).ledger;
    if (reuse) console.log('  · E1B_REUSE=1：复用已落盘的真实账本，不发起新调用');
    const chunks = ledger.chunks;
    const okChunks = chunks.filter((c) => c.status === 'SUCCEEDED');
    const allOk = okChunks.length === chunks.length && chunks.length >= plan.length;
    const auditFieldsOk = okChunks.every(
      (c) =>
        c.skillId === 'work-model-extract' &&
        c.skillVersion === E1B_SKILL_VERSION &&
        !!c.modelRef &&
        c.attempts >= 1 &&
        c.durationMs >= 0 &&
        c.requestBytes > 0 &&
        /^[0-9a-f]{64}$/.test(c.requestBodySha256),
    );
    const withinBudget = chunks.every((c) => c.requestBytes <= E1B_BUDGET_BYTES);
    const coveredShots = new Set(chunks.filter((c) => c.status === 'SUCCEEDED').flatMap((c) => c.shotIds));
    const allShots = plan.flatMap((c) => c.shotIds);
    const coverageOk = allShots.every((id) => coveredShots.has(id));
    check(
      'B-08 真实分片全部成功（失败片按镜头降级后补齐）',
      allOk && coverageOk,
      `${okChunks.length}/${chunks.length} 片成功；覆盖镜头 ${coveredShots.size}/${allShots.length}；总耗时 ${Math.round((Date.now() - startedAt) / 1000)}s`,
    );
    check('B-08b 每片审计字段齐全（技能版本/模型/尝试/耗时/字节/body 指纹）', auditFieldsOk, chunks.map((c) => `${c.chunkId}:${c.modelRef}#${c.attempts}`).join(' '));
    check('B-08c 每片请求体 <= 12288 字节', withinBudget, chunks.map((c) => `${c.chunkId}:${c.requestBytes}`).join(' '));
    check('B-08d 每片有独立产物文件', okChunks.every((c) => !!c.outputPath && fs.existsSync(c.outputPath)), `${okChunks.length} 个产物`);
    check('B-08e 成功分片输出通过结构校验', okChunks.every((c) => c.validation.ok), okChunks.map((c) => `${c.chunkId}:${c.validation.issues.length}`).join(' '));
    check('B-08f 归并为 E1-C 留出输入（未在本阶段做跨片归并）', ledger.stage === 'E1-B', '账本 stage=E1-B');
    check('B-08g 真实账本与失败片归档已落盘', !!readLedger(OUT_DIR) && fs.existsSync(path.join(OUT_DIR, 'e1b_failed_chunks.json')), 'e1b_run_ledger.json + e1b_failed_chunks.json');

    // 真实续跑：在账本副本上验证，绝不覆盖真实证据目录
    const resumeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e1b-resume-real-'));
    fs.copyFileSync(path.join(OUT_DIR, 'e1b_run_ledger.json'), path.join(resumeDir, 'e1b_run_ledger.json'));
    const beforeLedger = fs.readFileSync(path.join(OUT_DIR, 'e1b_run_ledger.json'), 'utf8');
    const resumeLedger = (
      await extractWorkModel(ctx, {
        outDir: resumeDir,
        resume: true,
        invoke: async () => {
          throw new Error('不应发起新调用');
        },
      })
    ).ledger;
    const noFailure = resumeLedger.chunks.every((c) => c.status !== 'FAILED');
    const allResumed = resumeLedger.chunks.every((c) => c.resumed === true);
    const planResolved = plan.every((p) =>
      resumeLedger.chunks.some((c) => c.chunkId === p.chunkId && (c.status === 'SUCCEEDED' || c.status === 'SKIPPED')),
    );
    check(
      'B-08h 真实续跑：无新调用、无新失败，已成功片全部断点恢复',
      noFailure && allResumed && planResolved && beforeLedger.length > 0,
      `${resumeLedger.chunks.filter((c) => c.resumed).length} 片恢复/跳过，0 次新调用`,
    );
  }

  // ---------- 汇总 ----------
  const failed = checks.filter(([, ok]) => !ok);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(OUT_DIR, 'e1b_tests.json'),
    JSON.stringify(
      {
        stage: 'E1-B',
        itemId: ITEM_ID,
        finishedAt: new Date().toISOString(),
        budgetBytes: E1B_BUDGET_BYTES,
        plan: plan.map((c) => ({ chunkId: c.chunkId, clipId: c.clipId, shotIds: c.shotIds })),
        total: checks.length,
        passed: checks.length - failed.length,
        failed: failed.length,
        cases: checks.map(([name, ok, detail]) => ({ name, ok, detail })),
      },
      null,
      2,
    ),
    'utf8',
  );
  console.log(`\n合计 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
  if (failed.length) process.exit(1);
}

void main();
