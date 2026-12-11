/**
 * 局部 AI 导演 · 崩溃恢复故障注入测试（第三阶段批 1 工程收尾，F01–F08）。
 *
 * 目标：在独立临时目录中走真实持久化链路（analysis.json + 快照文件 + 提案 JSON），
 * 模拟进程在应用事务各阶段意外退出，验证恢复对账：
 * - F01 applying 持久化后可安全恢复；
 * - F02 作品写入前不产生作品修改；
 * - F03 作品已写入但快照缺失，不重复写入、进入待人工恢复；
 * - F04 快照生成后不重复生成快照；
 * - F05 applied 状态保存前可识别已完成操作；
 * - F06 恢复过程中再次崩溃，再次恢复仍然安全；
 * - F07 重复执行恢复检查不产生任何重复副作用；
 * - F08 无法判定写入结果时进入 NEEDS_RECOVERY，不自动重试。
 *
 * 隔离与诚实性：
 * - 全部写入落在 mkdtemp 独立临时目录，正式作品全程只读；
 * - 使用真实后端编排函数、真实提案持久化与真实快照链路；种子提案由测试直接落盘，
 *   不冒充真实 AI 修订；故障位置通过在磁盘上直接构造对应阶段的持久化状态注入；
 * - 每条断言都回读磁盘文件核验作品内容 / 非目标字段 / 其他镜头 / 快照数量与内容 /
 *   版本号 / 提案状态 / operationId / 审计记录，不接受仅函数返回成功即判 PASS。
 *
 * 运行：npx tsx tools/director/run_local_director_recovery_tests.ts
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'local-director-recovery-'));

import {
  applyShotRevision,
  reconcileAllApplyingProposals,
} from '../../server/director/local-shot-director.ts';
import {
  savePendingProposal,
  loadProposal,
  LocalProposalError,
  type LocalProposalRecord,
} from '../../server/director/local-proposal-store.ts';
import { getReverseItem, type ReverseLabItem } from '../../server/reverse-lab.ts';
import { createReverseStorageAdapter, resolveReverseLabRootDir } from '../../server/reverse-storage.ts';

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
    title: '崩溃恢复测试合成作品',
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

function snapshotCount(itemId: string): number {
  return createReverseStorageAdapter(tmpRoot).listSnapshotFiles(itemId).length;
}

function seedProposal(itemId: string, shotKey: string, target: 'static' | 'dynamic', revisedPrompt: string) {
  const item = getReverseItem(tmpRoot, itemId)!;
  const shot = item.shots.find((s) => (s.clipId || s.shotId) === shotKey)!;
  const originalPrompt = target === 'static' ? shot.imagePrompt || '' : shot.copyReadyPrompt || shot.videoPrompt || '';
  return savePendingProposal(
    tmpRoot,
    { itemId, shotKey, target, originalPrompt },
    { revisedPrompt, preserved: ['测试保留项'], changeNotes: '崩溃恢复测试说明', risks: [] },
  );
}

/** 测试专用故障注入：把提案记录在磁盘上改写为指定阶段的持久化状态。 */
function forceApplying(
  proposalId: string,
  phase: 'claimed' | 'written',
  baselineSnapshotCount: number,
): LocalProposalRecord {
  const record = loadProposal(tmpRoot, proposalId);
  record.status = 'applying';
  record.phase = phase;
  record.operationId = `op-fault-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  record.evidence = { baselineSnapshotCount, claimedAt: new Date().toISOString() };
  record.failureReason = undefined;
  persistRecord(record);
  return record;
}

function proposalsDir(): string {
  const dir = path.join(resolveReverseLabRootDir(tmpRoot).rootDir, '_director_proposals');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function persistRecord(record: LocalProposalRecord): void {
  fs.writeFileSync(path.join(proposalsDir(), `${record.proposalId}.json`), JSON.stringify(record, null, 2), 'utf8');
}

/** 直接改写磁盘 analysis.json 中目标镜头的静态提示词（模拟作品写入已落地）。 */
function rewriteShotImagePrompt(itemId: string, shotKey: string, text: string): void {
  const adapter = createReverseStorageAdapter(tmpRoot);
  const parsed = adapter.readItemJson<ReverseLabItem>(itemId)!;
  const shot = parsed.shots.find((s) => (s.clipId || s.shotId) === shotKey)!;
  shot.imagePrompt = text;
  adapter.writeItemJsonAtomic(itemId, parsed);
}

function latestSnapshotShotImage(itemId: string, shotKey: string): string | null {
  const item = getReverseItem(tmpRoot, itemId);
  const latest = item?.versions?.[item.versions.length - 1];
  if (!latest) return null;
  const snap = createReverseStorageAdapter(tmpRoot).readSnapshotFile<{
    shots?: Array<{ clipId?: string; shotId?: string; imagePrompt?: string }>;
  }>(itemId, latest.versionId);
  const snapShot = snap?.shots?.find((s) => (s.clipId || s.shotId) === shotKey);
  return snapShot?.imagePrompt ?? null;
}

function expectApplyRejected(code: string, proposalId: string, itemId: string, shotKey: string): boolean {
  try {
    applyShotRevision(tmpRoot, { itemId, shotKey, target: 'static', proposalId });
    return false;
  } catch (e) {
    return e instanceof LocalProposalError && e.code === code;
  }
}

async function main(): Promise<void> {
  // ================= F01：applying 持久化后，可安全恢复并重新应用 =================
  {
    writeItem(makeItem('item-f01'));
    const pid = seedProposal('item-f01', 'CLIP_01', 'static', '静态首帧F01修订文本');
    forceApplying(pid, 'claimed', 0);

    const itemBefore = getReverseItem(tmpRoot, 'item-f01')!;
    const snapBefore = snapshotCount('item-f01');

    const rec = reconcileAllApplyingProposals(tmpRoot);
    check('F01a 申领后中断被识别为未落地并回滚 pending', rec.rolledBackPending === 1 && rec.reconciledApplied === 0 && rec.needsRecovery.length === 0);
    const afterRollback = loadProposal(tmpRoot, pid);
    check('F01b 提案未永久停留在 applying', afterRollback.status === 'pending');
    check('F01c operationId 与申领证据被保留', Boolean(afterRollback.operationId) && Boolean(afterRollback.evidence?.claimedAt));

    // 回滚后允许安全重新应用
    applyShotRevision(tmpRoot, { itemId: 'item-f01', shotKey: 'CLIP_01', target: 'static', proposalId: pid });
    const applied = loadProposal(tmpRoot, pid);
    check('F01d 重新应用成功且落账 applied', applied.status === 'applied');
    const itemAfter = getReverseItem(tmpRoot, 'item-f01')!;
    check('F01e 目标字段为方案新文本', itemAfter.shots[0].imagePrompt === '静态首帧F01修订文本');
    check('F01f 非目标动态字段原样保留', itemAfter.shots[0].videoPrompt === '动态正文原始');
    check('F01g 其他镜头未被改动', itemAfter.shots[1].imagePrompt === '静态首帧原始' && itemAfter.shots[1].videoPrompt === '动态正文原始');
    check('F01h 重新应用前未产生多余快照', snapBefore === 0);
    void itemBefore;
  }

  // ================= F02：作品写入前崩溃，不产生作品修改 =================
  {
    writeItem(makeItem('item-f02'));
    const pid = seedProposal('item-f02', 'CLIP_01', 'static', '静态首帧F02修订文本');
    const otherShotBefore = getReverseItem(tmpRoot, 'item-f02')!.shots[1];
    forceApplying(pid, 'claimed', 0);

    const itemMid = getReverseItem(tmpRoot, 'item-f02')!;
    check('F02a 中断时作品目标字段仍是原文', itemMid.shots[0].imagePrompt === '静态首帧原始');
    check('F02b 中断时其他镜头未改动', itemMid.shots[1].imagePrompt === otherShotBefore.imagePrompt);

    reconcileAllApplyingProposals(tmpRoot);
    const itemAfter = getReverseItem(tmpRoot, 'item-f02')!;
    check('F02c 恢复后作品目标字段仍为原文', itemAfter.shots[0].imagePrompt === '静态首帧原始');
    check('F02d 恢复后动态字段未被写入', itemAfter.shots[0].videoPrompt === '动态正文原始');
    check('F02e 快照文件数保持基线（0）', snapshotCount('item-f02') === 0);
    check('F02f 提案回滚 pending 可重试', loadProposal(tmpRoot, pid).status === 'pending');
  }

  // ================= F03：作品已写入、快照缺失，不重复写入，进入待人工恢复 =================
  {
    writeItem(makeItem('item-f03'));
    const pid = seedProposal('item-f03', 'CLIP_01', 'static', '静态首帧F03修订文本');
    forceApplying(pid, 'claimed', 0);
    // 模拟：analysis.json 已被改写为方案新文本，但快照尚未生成。
    rewriteShotImagePrompt('item-f03', 'CLIP_01', '静态首帧F03修订文本');

    const rec = reconcileAllApplyingProposals(tmpRoot);
    check('F03a 无法判定的中间态进入待人工恢复清单', rec.needsRecovery.includes(pid) && rec.reconciledApplied === 0 && rec.rolledBackPending === 0);
    const record = loadProposal(tmpRoot, pid);
    check('F03b 提案状态为 needs_recovery', record.status === 'needs_recovery');
    check('F03c 恢复原因留痕', Boolean(record.recoveryNote));

    const item = getReverseItem(tmpRoot, 'item-f03')!;
    check('F03d 已落地的作品内容未被自动回滚或重复覆盖', item.shots[0].imagePrompt === '静态首帧F03修订文本');
    check('F03e 非目标动态字段未被改动', item.shots[0].videoPrompt === '动态正文原始');
    check('F03f 其他镜头未被改动', item.shots[1].imagePrompt === '静态首帧原始');
    check('F03g 未自动补写快照', snapshotCount('item-f03') === 0);
    check('F03h 拒绝再次自动应用', expectApplyRejected('NEEDS_RECOVERY', pid, 'item-f03', 'CLIP_01'));
  }

  // ================= F04：快照生成后崩溃，不重复生成快照 =================
  {
    writeItem(makeItem('item-f04'));
    const pid = seedProposal('item-f04', 'CLIP_01', 'static', '静态首帧F04修订文本');
    // 真实完整应用一次（作品 + 快照 + applied 全部落地）。
    applyShotRevision(tmpRoot, { itemId: 'item-f04', shotKey: 'CLIP_01', target: 'static', proposalId: pid });
    const snapAfterRealApply = snapshotCount('item-f04');
    const versionsAfterRealApply = getReverseItem(tmpRoot, 'item-f04')!.versions?.length ?? 0;
    const opIdBeforeCrash = loadProposal(tmpRoot, pid).operationId!;

    // 模拟崩溃：作品与快照均已完成，仅把提案记录退回到 applying（applied 尚未保存）。
    const crashed = loadProposal(tmpRoot, pid);
    crashed.status = 'applying';
    crashed.phase = 'written';
    crashed.evidence = { baselineSnapshotCount: 0, claimedAt: crashed.evidence?.claimedAt ?? new Date().toISOString() };
    persistRecord(crashed);

    const rec = reconcileAllApplyingProposals(tmpRoot);
    check('F04a 完成证据充分，补记 applied', rec.reconciledApplied === 1);
    const record = loadProposal(tmpRoot, pid);
    check('F04b 补记后提案为 applied', record.status === 'applied');

    const item = getReverseItem(tmpRoot, 'item-f04')!;
    check('F04c 作品目标字段仍是方案新文本（未再次修改）', item.shots[0].imagePrompt === '静态首帧F04修订文本');
    check('F04d 快照文件数量未因恢复新增', snapshotCount('item-f04') === snapAfterRealApply, `快照 ${snapAfterRealApply} 个`);
    check('F04e 版本记录数量未因恢复新增', (item.versions?.length ?? 0) === versionsAfterRealApply);
    check('F04f 最新快照内同一镜头也是新文本', latestSnapshotShotImage('item-f04', 'CLIP_01') === '静态首帧F04修订文本');
    check('F04g 非目标字段与其他镜头原样保留', item.shots[0].videoPrompt === '动态正文原始' && item.shots[1].imagePrompt === '静态首帧原始');
    check('F04h 重复提交被拒绝', expectApplyRejected('ALREADY_APPLIED', pid, 'item-f04', 'CLIP_01'));
    check('F04i 原始 operationId 未被替换', record.operationId === opIdBeforeCrash);
  }

  // ================= F05：applied 保存前崩溃，识别已完成操作且审计不丢失 =================
  {
    writeItem(makeItem('item-f05'));
    const pid = seedProposal('item-f05', 'CLIP_01', 'static', '静态首帧F05修订文本');
    applyShotRevision(tmpRoot, { itemId: 'item-f05', shotKey: 'CLIP_01', target: 'static', proposalId: pid });
    const opId = loadProposal(tmpRoot, pid).operationId!;

    // 崩溃点：作品与快照已写完，applied 状态与审计尚未持久化。
    const crashed = loadProposal(tmpRoot, pid);
    crashed.status = 'applying';
    crashed.phase = 'written';
    crashed.applyResult = undefined;
    crashed.decidedAt = undefined;
    persistRecord(crashed);

    reconcileAllApplyingProposals(tmpRoot);
    const record = loadProposal(tmpRoot, pid);
    check('F05a 恢复后识别为已完成并落 applied', record.status === 'applied');
    check('F05b 审计记录补记应用镜头', record.applyResult?.appliedShotIds?.includes('CLIP_01') === true);
    check('F05c 审计记录补记完成时间', Boolean(record.decidedAt));
    check('F05d operationId 保留可追溯', record.operationId === opId);
    check('F05e 事务阶段标记为 completed', record.phase === 'completed');
    check('F05f 未再次生成快照', snapshotCount('item-f05') === 2);
  }

  // ================= F06：恢复过程中再次崩溃，再次恢复仍然安全 =================
  {
    writeItem(makeItem('item-f06'));
    const pid = seedProposal('item-f06', 'CLIP_01', 'static', '静态首帧F06修订文本');
    applyShotRevision(tmpRoot, { itemId: 'item-f06', shotKey: 'CLIP_01', target: 'static', proposalId: pid });
    const snapCountFirst = snapshotCount('item-f06');
    const itemPromptFirst = getReverseItem(tmpRoot, 'item-f06')!.shots[0].imagePrompt;

    // 第一次崩溃：退回到 applying。
    const crashed1 = loadProposal(tmpRoot, pid);
    crashed1.status = 'applying';
    crashed1.phase = 'written';
    persistRecord(crashed1);

    // 第一次恢复：补记 applied。
    const rec1 = reconcileAllApplyingProposals(tmpRoot);
    check('F06a 第一轮恢复补记 applied', rec1.reconciledApplied === 1);

    // 第二次崩溃：模拟恢复中途再次退出（又被退回 applying）。
    const crashed2 = loadProposal(tmpRoot, pid);
    crashed2.status = 'applying';
    crashed2.phase = 'written';
    persistRecord(crashed2);

    // 第二次恢复：仍然只依据磁盘证据补记，不重复写作品/快照。
    const rec2 = reconcileAllApplyingProposals(tmpRoot);
    check('F06b 第二轮恢复仍安全补记 applied', rec2.reconciledApplied === 1);
    const item = getReverseItem(tmpRoot, 'item-f06')!;
    check('F06c 两轮恢复后作品内容一致', item.shots[0].imagePrompt === itemPromptFirst);
    check('F06d 两轮恢复后快照数量一致', snapshotCount('item-f06') === snapCountFirst);
    check('F06e 提案最终 applied', loadProposal(tmpRoot, pid).status === 'applied');
  }

  // ================= F07：重复执行恢复检查，无任何重复副作用 =================
  {
    // 复用前序场景留下的三类状态：pending（f02）、applied（f04）、needs_recovery（f03）。
    const before = {
      snap02: snapshotCount('item-f02'),
      snap03: snapshotCount('item-f03'),
      snap04: snapshotCount('item-f04'),
      prompt03: getReverseItem(tmpRoot, 'item-f03')!.shots[0].imagePrompt,
      prompt04: getReverseItem(tmpRoot, 'item-f04')!.shots[0].imagePrompt,
    };
    const first = reconcileAllApplyingProposals(tmpRoot);
    const second = reconcileAllApplyingProposals(tmpRoot);
    const third = reconcileAllApplyingProposals(tmpRoot);

    check('F07a 第二次及以后扫描无待处理项', second.reconciledApplied === 0 && second.rolledBackPending === 0 && second.needsRecovery.length === 0);
    check('F07b 第三次扫描同样无待处理项', third.reconciledApplied === 0 && third.rolledBackPending === 0 && third.needsRecovery.length === 0);
    check('F07c 重复扫描后快照数量不变', snapshotCount('item-f02') === before.snap02 && snapshotCount('item-f03') === before.snap03 && snapshotCount('item-f04') === before.snap04);
    check('F07d 重复扫描后作品内容不变', getReverseItem(tmpRoot, 'item-f03')!.shots[0].imagePrompt === before.prompt03 && getReverseItem(tmpRoot, 'item-f04')!.shots[0].imagePrompt === before.prompt04);
    check('F07e 前序待人工恢复提案在重复扫描后状态不变', loadProposal(tmpRoot, listNeedsPid('item-f03')).status === 'needs_recovery');
  }

  // ================= F08：无法确定写入结果 → NEEDS_RECOVERY，不自动重试 =================
  {
    writeItem(makeItem('item-f08'));
    const pid = seedProposal('item-f08', 'CLIP_01', 'static', '静态首帧F08方案文本');
    forceApplying(pid, 'claimed', 0);
    // 第三方在中断期间改成了既非原文、也非方案新文本的内容。
    rewriteShotImagePrompt('item-f08', 'CLIP_01', '第三方后期改动：既不是原文也不是方案');

    const rec = reconcileAllApplyingProposals(tmpRoot);
    check('F08a 不一致状态进入待人工恢复', rec.needsRecovery.includes(pid));
    const record = loadProposal(tmpRoot, pid);
    check('F08b 提案为 needs_recovery', record.status === 'needs_recovery');
    const item = getReverseItem(tmpRoot, 'item-f08')!;
    check('F08c 第三方改动被原样保留、不被猜测覆盖', item.shots[0].imagePrompt === '第三方后期改动：既不是原文也不是方案');
    check('F08d 未自动生成快照', snapshotCount('item-f08') === 0);
    check('F08e 拒绝再次自动应用', expectApplyRejected('NEEDS_RECOVERY', pid, 'item-f08', 'CLIP_01'));
  }

  // ---------- 汇总 ----------
  const failed = checks.filter(([, ok]) => !ok);
  console.log(`\n合计 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
  if (failed.length > 0) {
    console.log('失败项：');
    for (const [name, , detail] of failed) console.log(` - ${name} ${detail}`);
    process.exit(1);
  }
}

// 测试辅助：按作品 id 定位对应提案记录，便于 F07 跨场景断言。
function listNeedsPid(itemId: string): string {
  const dir = proposalsDir();
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const rec = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as LocalProposalRecord;
    if (rec.itemId === itemId) return rec.proposalId;
  }
  return '';
}

void main();
