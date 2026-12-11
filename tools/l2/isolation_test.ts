/**
 * L2 持久化隔离与版本恢复确定性测试（阶段 2）。
 *
 * 覆盖：
 * - 不同 sourceVideoId 数据完全隔离；
 * - 历史版本永久保留，可读取旧版；
 * - L1 指纹变化时旧记录标记 stale；
 * - 落盘后丢弃内存、重新从磁盘加载（模拟服务重启恢复）。
 *
 * 运行：npx tsx tools/l2/isolation_test.ts
 * 注意：使用临时 REVERSE_LAB_DATA_DIR，不触碰正式剧库与 analysis.json。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  saveL2Analysis,
  listL2Analyses,
  loadL2Analysis,
  latestL2Analysis,
  isStale,
  listL2SourceVideoIds,
} from '../../server/l2/l2-store.ts';
import type { L2AnalysisRecord } from '../../server/l2/l2-schema.ts';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'l2-isolation-'));
process.env.REVERSE_LAB_DATA_DIR = tmpRoot;

function makeRecord(sourceVideoId: string, version: number, fingerprint: string): L2AnalysisRecord {
  return {
    analysisId: `L2_${sourceVideoId}_v${version}`,
    sourceVideoId,
    l1Fingerprint: fingerprint,
    l1SnapshotVersion: '1.0',
    segments: [],
    relations: [],
    overallStorySummary: `summary-${sourceVideoId}-v${version}`,
    unresolvedQuestions: [],
    warnings: [],
    modelInfo: { engine: 'test' },
    createdAt: new Date().toISOString(),
    version,
  };
}

const checks: Array<[string, boolean]> = [];
function check(name: string, ok: boolean) {
  checks.push([name, ok]);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
}

// 1. 隔离：A/B 两条记录互不串读
saveL2Analysis(tmpRoot, makeRecord('video_alpha', 1, 'fp-a'));
saveL2Analysis(tmpRoot, makeRecord('video_beta', 1, 'fp-b'));
const ids = listL2SourceVideoIds(tmpRoot);
check('不同作品目录相互隔离', ids.includes('video_alpha') && ids.includes('video_beta'));
const alphaOnly = listL2Analyses(tmpRoot, 'video_alpha');
const betaOnly = listL2Analyses(tmpRoot, 'video_beta');
check('A 目录不出现 B 的版本', alphaOnly.length === 1 && betaOnly.length === 1 && alphaOnly[0].sourceVideoId === 'video_alpha');

// 2. 版本保留：A 追加 v2，旧 v1 仍可读
saveL2Analysis(tmpRoot, makeRecord('video_alpha', 2, 'fp-a'));
const alphaHistory = listL2Analyses(tmpRoot, 'video_alpha');
check('历史版本不被覆盖（v1+v2）', alphaHistory.length === 2);
const v1 = loadL2Analysis(tmpRoot, 'video_alpha', 'L2_video_alpha_v1');
const latest = latestL2Analysis(tmpRoot, 'video_alpha');
check('旧版本 v1 可读取', v1?.version === 1);
check('最新版本为 v2', latest?.version === 2);

// 3. 过期判定：指纹变化 → stale；一致 → 未过期
const stale = isStale(makeRecord('video_alpha', 2, 'fp-old'), 'fp-new');
const fresh = isStale(makeRecord('video_alpha', 2, 'fp-new'), 'fp-new');
check('L1 变更后旧 L2 识别为过期', stale === true && fresh === false);

// 4. 重启恢复：清空内存引用，重新从磁盘加载
const reloaded = loadL2Analysis(tmpRoot, 'video_beta', 'L2_video_beta_v1');
check('服务重启后记录可从磁盘恢复', reloaded?.overallStorySummary === 'summary-video_beta-v1');

// 5. 路径安全：非法 sourceVideoId 必须被拒绝
let rejected = false;
try {
  saveL2Analysis(tmpRoot, makeRecord('../evil', 1, 'fp'));
} catch {
  rejected = true;
}
check('非法 sourceVideoId 被拒绝', rejected);

const failed = checks.filter(([, ok]) => !ok);
console.log(`\n${checks.length - failed.length}/${checks.length} 通过`);
if (failed.length > 0) process.exit(1);
