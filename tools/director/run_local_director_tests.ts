/**
 * 局部 AI 导演 · 专项测试（阶段三批 1 补验收，T01–T15）。
 *
 * 覆盖：字段隔离、提案真实性、人工确认、过期保护、越权防护、重复提交、
 * 历史快照与版本恢复、并发不覆盖。
 *
 * 说明：
 * - 全部写入落在独立临时目录（mkdtemp），不触碰正式作品库。
 * - AI 通道不可用，因此不触发真实模型生成；安全逻辑用服务端真实函数与
 *   真实持久化链路验证。种子提案由测试直接写入提案记录，不冒充真实 AI 修订。
 *
 * 运行：npx tsx tools/director/run_local_director_tests.ts
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'local-director-tests-'));

import {
  applyShotRevision,
  proposeShotRevision,
} from '../../server/director/local-shot-director.ts';
import {
  savePendingProposal,
  loadProposal,
  markProposalRejected,
  fingerprintPrompt,
  LocalProposalError,
} from '../../server/director/local-proposal-store.ts';
import {
  getReverseItem,
  restoreReverseItemVersion,
  type ReverseLabItem,
} from '../../server/reverse-lab.ts';
import { createReverseStorageAdapter } from '../../server/reverse-storage.ts';
import { resolveReverseLabRootDir } from '../../server/reverse-storage.ts';

const checks: Array<[string, boolean, string]> = [];
function check(name: string, ok: boolean, detail = ''): void {
  checks.push([name, ok, detail]);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

function makeShot(clipId: string, over: Partial<Record<string, string>> = {}) {
  return {
    shotId: clipId,
    timeRange: '00:00–05:00',
    dialogue: '',
    cameraAndLight: '',
    videoPrompt: over.videoPrompt ?? '动态正文原始',
    sceneDescription: '画面描述原始',
    characterAndSceneReq: '人物场景要求原始',
    imagePrompt: over.imagePrompt ?? '静态首帧原始',
    audioAndSfx: '',
    continuityNote: '',
    clipId,
    generationMode: 'multi_shot_merge' as const,
    generateDurationSec: 5,
    copyReadyPrompt: over.copyReadyPrompt ?? '【生成参数】画幅：16:9｜时长：5秒｜规格：1080p 30fps｜模式：单镜直出\n【画面提示词】动态正文原始',
  };
}

function makeItem(id: string): ReverseLabItem {
  return {
    id,
    title: '专项测试合成作品',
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

function seedProposal(itemId: string, shotKey: string, target: 'static' | 'dynamic', revisedPrompt: string) {
  const item = getReverseItem(tmpRoot, itemId);
  const shot = item!.shots.find((s) => (s.clipId || s.shotId) === shotKey)!;
  const originalPrompt = target === 'static' ? shot.imagePrompt || '' : shot.copyReadyPrompt || shot.videoPrompt || '';
  return savePendingProposal(
    tmpRoot,
    { itemId, shotKey, target, originalPrompt },
    { revisedPrompt, preserved: ['测试保留项'], changeNotes: '测试说明', risks: [] },
  );
}

function expectError(code: string, fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch (e) {
    return e instanceof LocalProposalError && e.code === code;
  }
}

// ---------- 准备两个隔离作品 ----------
writeItem(makeItem('item-alpha'));
writeItem(makeItem('item-beta'));

// ---------- T01 静态修改：只改变静态目标字段 ----------
{
  const proposalId = seedProposal('item-alpha', 'CLIP_01', 'static', '静态首帧修订后的新文本');
  const before = getReverseItem(tmpRoot, 'item-alpha')!.shots[0];
  applyShotRevision(tmpRoot, { itemId: 'item-alpha', shotKey: 'CLIP_01', target: 'static', proposalId });
  const after = getReverseItem(tmpRoot, 'item-alpha')!.shots[0];
  check('T01 静态修改只改变静态目标字段', after.imagePrompt === '静态首帧修订后的新文本' && before.imagePrompt !== after.imagePrompt);
}

// ---------- T03 静态修改保护动态字段 ----------
{
  const after = getReverseItem(tmpRoot, 'item-alpha')!.shots[0];
  const shot2 = getReverseItem(tmpRoot, 'item-alpha')!.shots[1];
  const dynamicKept =
    after.videoPrompt === '动态正文原始' && (after.copyReadyPrompt || '').includes('动态正文原始');
  check('T03 静态修改后动态内容不变', dynamicKept, `video=${after.videoPrompt.slice(0, 12)}`);
  check('T11 静态修改不影响其他镜头', shot2.imagePrompt === '静态首帧原始' && shot2.videoPrompt === '动态正文原始');
}

// ---------- T02 动态修改：只改变动态目标字段 ----------
{
  const proposalId = seedProposal('item-alpha', 'CLIP_01', 'dynamic', '动态提示词修订后的新文本');
  applyShotRevision(tmpRoot, { itemId: 'item-alpha', shotKey: 'CLIP_01', target: 'dynamic', proposalId });
  const after = getReverseItem(tmpRoot, 'item-alpha')!.shots[0];
  check(
    'T02 动态修改只改变动态目标字段',
    after.videoPrompt === '动态提示词修订后的新文本' && (after.copyReadyPrompt || '') === '动态提示词修订后的新文本',
  );
}

// ---------- T04 动态修改保护静态字段 ----------
{
  const after = getReverseItem(tmpRoot, 'item-alpha')!.shots[0];
  check('T04 动态修改后静态内容不变', after.imagePrompt === '静态首帧修订后的新文本');
}

// ---------- T05 提案生成不写入正式作品 ----------
{
  const beforeHash = fingerprintPrompt(JSON.stringify(getReverseItem(tmpRoot, 'item-beta')!.shots));
  const result = await proposeShotRevision(tmpRoot, {
    itemId: 'item-beta',
    shotKey: 'CLIP_01',
    target: 'dynamic',
    requestText: '表情再压抑一点',
  });
  const afterHash = fingerprintPrompt(JSON.stringify(getReverseItem(tmpRoot, 'item-beta')!.shots));
  check('T05 提案生成阶段不写入作品', beforeHash === afterHash, `status=${result.status}`);
  check('T05b 通道不可用不产出提案', result.proposal === null && result.proposalId === null);
}

// ---------- T06 拒绝提案不发生写入 ----------
{
  const proposalId = seedProposal('item-alpha', 'CLIP_02', 'dynamic', '不应被写入的动态文本');
  markProposalRejected(tmpRoot, proposalId, '用户放弃');
  const rejected = expectError('REJECTED_PROPOSAL', () =>
    applyShotRevision(tmpRoot, { itemId: 'item-alpha', shotKey: 'CLIP_02', target: 'dynamic', proposalId }),
  );
  const shot = getReverseItem(tmpRoot, 'item-alpha')!.shots[1];
  check('T06 被拒绝提案后端拒绝应用', rejected && (shot.copyReadyPrompt || '').includes('动态正文原始'));
}

// ---------- T07 无效提案应用被拒 ----------
{
  const proposalId = savePendingProposal(
    tmpRoot,
    { itemId: 'item-alpha', shotKey: 'CLIP_02', target: 'static', originalPrompt: '静态首帧原始' },
    { revisedPrompt: '   ', preserved: [], changeNotes: '', risks: [] },
  );
  check(
    'T07 空内容提案被拒绝',
    expectError('INVALID_PROPOSAL', () =>
      applyShotRevision(tmpRoot, { itemId: 'item-alpha', shotKey: 'CLIP_02', target: 'static', proposalId }),
    ),
  );
}

// ---------- T08 BLOCKED / FAILED / 证据不足的提案不能应用 ----------
{
  const blockedId = seedProposal('item-alpha', 'CLIP_02', 'static', '被阻断方案文本');
  // 直接将落盘记录置为未成功状态，模拟 BLOCKED 提案流到应用环节
  const labRoot = resolveReverseLabRootDir(tmpRoot).rootDir;
  const blockedPath = path.join(labRoot, '_director_proposals', `${blockedId}.json`);
  const blockedRecord = JSON.parse(fs.readFileSync(blockedPath, 'utf8'));
  blockedRecord.status = 'blocked';
  fs.writeFileSync(blockedPath, JSON.stringify(blockedRecord, null, 2), 'utf8');
  const blockedRejected = expectError('INVALID_PROPOSAL', () =>
    applyShotRevision(tmpRoot, { itemId: 'item-alpha', shotKey: 'CLIP_02', target: 'static', proposalId: blockedId }),
  );
  const blockedShot = getReverseItem(tmpRoot, 'item-alpha')!.shots[1];
  check('T08 BLOCKED 状态提案应用被拒绝', blockedRejected && blockedShot.imagePrompt === '静态首帧原始');

  // 不存在的伪造提案同样被拒绝
  check(
    'T08c 不存在的提案应用被拒绝',
    expectError('PROPOSAL_NOT_FOUND', () =>
      applyShotRevision(tmpRoot, { itemId: 'item-alpha', shotKey: 'CLIP_02', target: 'static', proposalId: 'prop-not-exist' }),
    ),
  );
}

// ---------- T09 过期提案应用被拒 ----------
{
  const proposalId = seedProposal('item-alpha', 'CLIP_02', 'dynamic', '过期方案文本');
  // 外部操作先改掉当前提示词
  const item = getReverseItem(tmpRoot, 'item-alpha')!;
  item.shots[1].copyReadyPrompt = '用户手动改过的动态词';
  item.shots[1].videoPrompt = '用户手动改过的动态词';
  const adapter = createReverseStorageAdapter(tmpRoot);
  fs.writeFileSync(path.join(adapter.getItemDir(item.id), 'analysis.json'), JSON.stringify(item, null, 2));
  check(
    'T09 原提示词变更后旧提案过期拒绝',
    expectError('STALE_PROPOSAL', () =>
      applyShotRevision(tmpRoot, { itemId: 'item-alpha', shotKey: 'CLIP_02', target: 'dynamic', proposalId }),
    ),
  );
  const shot = getReverseItem(tmpRoot, 'item-alpha')!.shots[1];
  check('T09b 过期提案未覆盖新内容', shot.copyReadyPrompt === '用户手动改过的动态词');
}

// ---------- T10 重复应用不重复写入 ----------
{
  const proposalId = seedProposal('item-alpha', 'CLIP_02', 'static', '重复应用测试静态词');
  const first = applyShotRevision(tmpRoot, { itemId: 'item-alpha', shotKey: 'CLIP_02', target: 'static', proposalId });
  const versionCountAfterFirst = (getReverseItem(tmpRoot, 'item-alpha')!.versions || []).length;
  const secondRejected = expectError('ALREADY_APPLIED', () =>
    applyShotRevision(tmpRoot, { itemId: 'item-alpha', shotKey: 'CLIP_02', target: 'static', proposalId }),
  );
  const versionCountAfterSecond = (getReverseItem(tmpRoot, 'item-alpha')!.versions || []).length;
  check('T10 重复提交返回已应用冲突', secondRejected);
  check('T10b 未产生重复快照', versionCountAfterFirst === versionCountAfterSecond, `versions=${versionCountAfterSecond}`);
  check('T10c 首次应用确实落盘', first.appliedShotIds.includes('CLIP_02'));
}

// ---------- T12 跨作品修改被拒 ----------
{
  const proposalId = seedProposal('item-alpha', 'CLIP_01', 'static', '跨作品越权文本');
  check(
    'T12 跨作品应用被拒绝',
    expectError('ITEM_MISMATCH', () =>
      applyShotRevision(tmpRoot, { itemId: 'item-beta', shotKey: 'CLIP_01', target: 'static', proposalId }),
    ),
  );
  const beta = getReverseItem(tmpRoot, 'item-beta')!.shots[0];
  check('T12b 目标作品内容未被改动', beta.imagePrompt === '静态首帧原始');
}

// ---------- T11b 跨镜头 / 跨类型越权被拒 ----------
{
  const proposalId = seedProposal('item-alpha', 'CLIP_01', 'static', '跨镜头越权文本');
  check(
    'T11b 提案指向其他镜头时被拒绝',
    expectError('SHOT_MISMATCH', () =>
      applyShotRevision(tmpRoot, { itemId: 'item-alpha', shotKey: 'CLIP_02', target: 'static', proposalId }),
    ),
  );
  check(
    'T11c 提案指向另一提示词类型时被拒绝',
    expectError('TARGET_MISMATCH', () =>
      applyShotRevision(tmpRoot, { itemId: 'item-alpha', shotKey: 'CLIP_01', target: 'dynamic', proposalId }),
    ),
  );
}

// ---------- T13 历史快照完整保留修改前数据 ----------
{
  const item = getReverseItem(tmpRoot, 'item-alpha')!;
  const snapshots = item.versions || [];
  const initial = snapshots.find((v) => v.source === 'initial' || v.versionNumber === 1);
  check('T13 存在初始版本快照', Boolean(initial));
  const initialShot = initial?.shots?.find((s) => (s.clipId || s.shotId) === 'CLIP_01');
  check('T13b 快照保存了修改前静态词', initialShot?.imagePrompt === '静态首帧原始');
}

// ---------- T14 版本恢复到修改前内容 ----------
{
  const item = getReverseItem(tmpRoot, 'item-alpha')!;
  const initial = (item.versions || []).find((v) => v.source === 'initial' || v.versionNumber === 1)!;
  const restored = restoreReverseItemVersion(tmpRoot, 'item-alpha', initial.versionId);
  const shot1 = restored.shots[0];
  check('T14 恢复后静态词回到修改前', shot1.imagePrompt === '静态首帧原始');
  check('T14b 恢复后动态词回到修改前', (shot1.copyReadyPrompt || '').includes('动态正文原始'));
}

// ---------- T15 并发修改不覆盖其他操作新数据 ----------
{
  const proposalId = seedProposal('item-beta', 'CLIP_01', 'dynamic', '并发覆盖尝试文本');
  // 另一路操作同时改了同一镜头的动态提示词
  const item = getReverseItem(tmpRoot, 'item-beta')!;
  item.shots[0].copyReadyPrompt = '并发外部写入的动态词';
  item.shots[0].videoPrompt = '并发外部写入的动态词';
  const adapter = createReverseStorageAdapter(tmpRoot);
  fs.writeFileSync(path.join(adapter.getItemDir(item.id), 'analysis.json'), JSON.stringify(item, null, 2));
  check(
    'T15 并发变更下提案过期拒绝',
    expectError('STALE_PROPOSAL', () =>
      applyShotRevision(tmpRoot, { itemId: 'item-beta', shotKey: 'CLIP_01', target: 'dynamic', proposalId }),
    ),
  );
  const after = getReverseItem(tmpRoot, 'item-beta')!.shots[0];
  check('T15b 外部并发写入被保留', after.copyReadyPrompt === '并发外部写入的动态词');
}

// ---------- 汇总 ----------
const failed = checks.filter(([, ok]) => !ok);
console.log(`\n合计 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
if (failed.length > 0) {
  console.log('失败项：');
  for (const [name, , detail] of failed) console.log(` - ${name} ${detail}`);
  process.exit(1);
}
