/**
 * 局部 AI 导演 · 同一提案并发应用专项测试（阶段三批 1 最后一项工程安全补验收）。
 *
 * 目标：两个请求几乎同时应用同一个 proposalId，验证不会发生重复写入 / 重复快照。
 *
 * 隔离与诚实性说明：
 * - 全部写入落在独立临时目录（mkdtemp），不触碰正式作品库。
 * - 使用真实后端编排函数、真实提案持久化与真实快照链路；种子提案由测试直接落盘，
 *   不冒充真实 AI 修订。
 * - 运行环境为 Node 单进程，且应用链路当前为同步执行，事件循环不会在函数内部抢占；
 *   本测试覆盖：进程内互斥标记、提案 CAS 占位（pending → applying → applied）、
 *   状态机拒绝与持久化结果计数。跨进程并发不在本轮证明范围（见交付报告边界说明）。
 *
 * 运行：npx tsx tools/director/run_local_director_concurrency_tests.ts
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'local-director-concurrency-'));

import { applyShotRevision } from '../../server/director/local-shot-director.ts';
import {
  savePendingProposal,
  loadProposal,
  markProposalInFlight,
  releaseProposalInFlight,
  LocalProposalError,
} from '../../server/director/local-proposal-store.ts';
import { getReverseItem, type ReverseLabItem } from '../../server/reverse-lab.ts';
import { createReverseStorageAdapter } from '../../server/reverse-storage.ts';

const checks: Array<[string, boolean, string]> = [];
function check(name: string, ok: boolean, detail = ''): void {
  checks.push([name, ok, detail]);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

function makeShot(clipId: string) {
  return {
    shotId: clipId,
    timeRange: '00:00–05:00',
    dialogue: '',
    cameraAndLight: '',
    videoPrompt: '动态正文原始',
    sceneDescription: '画面描述原始',
    characterAndSceneReq: '人物场景要求原始',
    imagePrompt: '静态首帧原始',
    audioAndSfx: '',
    continuityNote: '',
    clipId,
    generationMode: 'multi_shot_merge' as const,
    generateDurationSec: 5,
    copyReadyPrompt: '【生成参数】画幅：16:9｜时长：5秒｜规格：1080p 30fps｜模式：单镜直出\n【画面提示词】动态正文原始',
  };
}

function makeItem(id: string): ReverseLabItem {
  return {
    id,
    title: '并发测试合成作品',
    author: 'tester',
    sourceUrl: '',
    createdAt: new Date().toISOString(),
    styleTag: 'test',
    probe: { width: 1920, height: 1080, duration: 10, fps: 30, shotCount: 2, avgShotLen: 5, shotDurs: [5, 5] },
    dimensions: [],
    reusableFormula: { name: '测试公式', summary: '', bestFor: [], beats: [], antiDriftRules: [] },
    shots: [makeShot('CLIP_01'), makeShot('CLIP_02')],
  };
}

function writeItem(item: ReverseLabItem): void {
  const adapter = createReverseStorageAdapter(tmpRoot);
  const dir = adapter.getItemDir(item.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'analysis.json'), JSON.stringify(item, null, 2), 'utf8');
}

function snapshotFileCount(itemId: string): number {
  const adapter = createReverseStorageAdapter(tmpRoot);
  const dir = path.join(adapter.getItemDir(itemId), 'snapshots');
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir).filter((n) => n.endsWith('.json')).length;
}

function seedProposal(itemId: string, shotKey: string, target: 'static' | 'dynamic', revisedPrompt: string) {
  const item = getReverseItem(tmpRoot, itemId)!;
  const shot = item.shots.find((s) => (s.clipId || s.shotId) === shotKey)!;
  const originalPrompt = target === 'static' ? shot.imagePrompt || '' : shot.copyReadyPrompt || shot.videoPrompt || '';
  return savePendingProposal(
    tmpRoot,
    { itemId, shotKey, target, originalPrompt },
    { revisedPrompt, preserved: ['测试保留项'], changeNotes: '并发测试说明', risks: [] },
  );
}

async function main(): Promise<void> {
  // ---------- 准备隔离作品与 pending 提案 ----------
  writeItem(makeItem('item-race'));
  const proposalId = seedProposal('item-race', 'CLIP_01', 'static', '静态首帧并发修订文本');

  const beforeItem = getReverseItem(tmpRoot, 'item-race')!;
  const beforeVersionCount = beforeItem.versions?.length ?? 0;
  const beforeSnapshotFiles = snapshotFileCount('item-race');
  const beforeOtherShot = beforeItem.shots[1];

  // ---------- C01 模拟两个并发观察者在申领前都读到 pending（旧模型下的 TOCTOU 起点） ----------
  const viewA = loadProposal(tmpRoot, proposalId);
  const viewB = loadProposal(tmpRoot, proposalId);
  check('C01 两路并发观察者初始均读到 pending', viewA.status === 'pending' && viewB.status === 'pending');

  // ---------- C02 同时调度 8 个指向同一 proposalId 的真实应用请求 ----------
  const params = { itemId: 'item-race', shotKey: 'CLIP_01', target: 'static' as const, proposalId };
  const tasks = Array.from({ length: 8 }, () => {
    // 用 Promise + microtask 包装：8 个请求在同一轮事件循环中同时排队进入应用流程；
    // 内部调用真实后端 applyShotRevision + 真实持久化链路。
    return new Promise<{ ok: true }>((resolve, reject) => {
      queueMicrotask(() => {
        try {
          applyShotRevision(tmpRoot, params);
          resolve({ ok: true });
        } catch (e) {
          reject(e);
        }
      });
    });
  });
  const outcomes = await Promise.allSettled(tasks);

  const fulfilled = outcomes.filter((r) => r.status === 'fulfilled');
  const rejected = outcomes.filter((r) => r.status === 'rejected');
  const rejectCodes = rejected.map((r) => (r.reason instanceof LocalProposalError ? r.reason.code : 'NON_LOCAL_ERROR'));

  check('C02 并发应用中成功请求数只能为 1', fulfilled.length === 1, `成功=${fulfilled.length}`);
  check(
    'C03 其余并发请求全部被拒绝',
    rejected.length === 7 && rejectCodes.every((c) => ['ALREADY_APPLIED', 'INVALID_PROPOSAL'].includes(c)),
    `拒绝=${rejected.length} 码=${rejectCodes.join(',')}`,
  );

  // ---------- C04 作品写入与快照计数 ----------
  const after = getReverseItem(tmpRoot, 'item-race')!;
  const afterVersionCount = after.versions?.length ?? 0;
  const afterSnapshotFiles = snapshotFileCount('item-race');
  const shot1 = after.shots[0];
  const shot2 = after.shots[1];

  check('C04 静态目标字段只被写入一次', shot1.imagePrompt === '静态首帧并发修订文本');
  check('C05 动态字段未被并发改动', shot1.videoPrompt === '动态正文原始' && (shot1.copyReadyPrompt || '').includes('动态正文原始'));
  check('C06 其他镜头未发生变化', shot2.imagePrompt === beforeOtherShot.imagePrompt && shot2.videoPrompt === beforeOtherShot.videoPrompt);
  check('C07 有效版本快照只新增 1 条', afterVersionCount - beforeVersionCount === 1, `版本 ${beforeVersionCount}→${afterVersionCount}`);
  // 磁盘快照文件与版本记录一一对应；首版初始快照在首次落盘时补写，不计入本次应用新增。
  check('C08 磁盘快照文件与版本记录一一对应、无多余快照', afterSnapshotFiles === afterVersionCount, `文件=${afterSnapshotFiles} 版本=${afterVersionCount}`);

  // ---------- C09 提案最终状态 ----------
  const finalRecord = loadProposal(tmpRoot, proposalId);
  check('C09 提案最终状态为 applied', finalRecord.status === 'applied');
  const auditOk = Boolean(finalRecord.applyResult?.appliedShotIds?.includes('CLIP_01')) && Boolean(finalRecord.decidedAt);
  check('C10 审计记录含应用镜头与应用时间', auditOk);

  // ---------- C11 进程内互斥标记：正在处理中的提案不能被第二次进入 ----------
  {
    writeItem(makeItem('item-race-2'));
    const pid2 = seedProposal('item-race-2', 'CLIP_01', 'static', '互斥守卫测试文本');
    markProposalInFlight(pid2);
    let guarded = false;
    try {
      applyShotRevision(tmpRoot, { itemId: 'item-race-2', shotKey: 'CLIP_01', target: 'static', proposalId: pid2 });
    } catch (e) {
      guarded = e instanceof LocalProposalError && e.code === 'ALREADY_APPLIED';
    } finally {
      releaseProposalInFlight(pid2);
    }
    const item2 = getReverseItem(tmpRoot, 'item-race-2')!;
    check('C11 处理中第二次进入被进程内互斥守卫拒绝', guarded);
    check('C11b 互斥拦截未产生作品写入', (item2.shots[0].imagePrompt || '') === '静态首帧原始');
  }

  // ---------- C12 串行重复应用回归：已应用提案再次提交仍被拒绝 ----------
  let repeatRejected = false;
  try {
    applyShotRevision(tmpRoot, params);
  } catch (e) {
    repeatRejected = e instanceof LocalProposalError && e.code === 'ALREADY_APPLIED';
  }
  check('C12 串行重复应用被拒绝', repeatRejected);

  // ---------- 汇总 ----------
  const failed = checks.filter(([, ok]) => !ok);
  console.log(`\n合计 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
  if (failed.length > 0) {
    console.log('失败项：');
    for (const [name, , detail] of failed) console.log(` - ${name} ${detail}`);
    process.exit(1);
  }
}

void main();
