/**
 * L2 批量流水线（阶段 2 验证用）。
 *
 * 对标注测试集中的每条视频：读取 L1 → 调用 L2 引擎分析并落盘 → 与人工标注比对。
 * 单条失败不中断整批；失败条目在结果中标为 blocked，不伪造成功。
 *
 * 运行：npx tsx tools/l2/run_l2_pipeline.ts
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runL2Analysis } from '../../server/l2/l2-engine.ts';
import { evaluateL2 } from '../../server/l2/l2-evaluate.ts';
import { loadL1Analysis } from '../../server/l2/l1-reader.ts';
import type { L2AnalysisRecord } from '../../server/l2/l2-schema.ts';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ANNOTATION_FILE = path.join(PROJECT_ROOT, 'tools', 'l2', 'testset', 'annotations.json');
const OUTPUT_DIR = path.join(PROJECT_ROOT, 'tools', 'l2', 'output');

function resolveActiveRoot(): string {
  if (process.env.DRAMA_ROOT?.trim()) return path.resolve(process.env.DRAMA_ROOT.trim());
  const primary = '/Volumes/SD/VSCode/豆包/AI 短剧';
  if (fs.existsSync(primary)) return primary;
  return path.resolve(PROJECT_ROOT, 'drama_library');
}

async function main(): Promise<void> {
  const annotations = JSON.parse(fs.readFileSync(ANNOTATION_FILE, 'utf8'));
  const activeRoot = resolveActiveRoot();

  const predictions: Record<string, L2AnalysisRecord> = {};
  const videoStatus: Record<string, { status: 'ok' | 'blocked'; error?: string }> = {};
  const l1ShotPools: Record<string, string[]> = {};

  for (const video of annotations.videos) {
    const id = video.sourceVideoId;
    if (process.env.L2_ONLY && id !== process.env.L2_ONLY) continue;
    try {
      // 先确认 L1 可读
      const l1 = loadL1Analysis(PROJECT_ROOT, id);
      l1ShotPools[id] = l1.shots.map((s) => s.shotId);
      const { record } = await runL2Analysis(activeRoot, id, { persist: true });
      predictions[id] = record;
      videoStatus[id] = { status: 'ok' };
      fs.mkdirSync(path.join(OUTPUT_DIR, id), { recursive: true });
      fs.writeFileSync(path.join(OUTPUT_DIR, id, 'l2.json'), JSON.stringify(record, null, 2), 'utf8');
      console.log(`[OK] ${id}: 段落 ${record.segments.length}，关系 ${record.relations.length}`);
    } catch (e) {
      videoStatus[id] = { status: 'blocked', error: e instanceof Error ? e.message : String(e) };
      console.log(`[BLOCKED] ${id}: ${videoStatus[id].error}`);
    }
  }

  const evaluation = evaluateL2(annotations, predictions, l1ShotPools);
  const report = {
    generatedAt: new Date().toISOString(),
    activeRoot,
    videoStatus,
    overall: evaluation.overall,
    byVideo: evaluation.byVideo,
  };
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUTPUT_DIR, 'accuracy.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log('\n=== 总体 ===');
  console.log(JSON.stringify(evaluation.overall, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
